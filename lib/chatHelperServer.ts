import { NextRequest, NextResponse } from "next/server";
import { allowedChatRooms, canUseChatAi } from "@/lib/chatAccess";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { isChatAdmin } from "@/lib/chatRole";
import { TOAST_KINDS, type ToastKind } from "@/lib/chatToasts";
import { canAccessSuperstarShorts } from "@/lib/superstarShortsServer";
import {
  helperAllowedFor,
  helperAudience,
  type ChatHelperAudience,
} from "@/lib/chatHelperAudience";
import {
  buildHelperTools,
  OFFER_CHOICES_TOOL_NAME,
  stripEmDashes,
  validateHelperAction,
  validateHelperChoices,
  type HelperChoice,
  type HelperProposal,
  type HelperValidationOptions,
} from "@/lib/chatHelperActions";
import {
  ChatHelperModelError,
  claudeChatHelperModel,
  type ChatHelperMessage,
  type ChatHelperModel,
  type ChatHelperModelResponse,
} from "@/lib/chatHelperModel";
import {
  defaultDbChatHelperRateLimiter,
  type AnyChatHelperRateLimiter,
} from "@/lib/chatHelperRateLimit";

export const CHAT_HELPER_MAX_MESSAGES = 12;
export const CHAT_HELPER_MAX_MESSAGE_LENGTH = 500;
export const CHAT_HELPER_MAX_BODY_BYTES = 16_384;
const MAX_PROPOSALS = 4;

export const CHAT_HELPER_SYSTEM_PROMPT = [
  "You are a compact in-app helper for Rob Booker Chat.",
  "Your only job is to explain how to use this chat app and offer safe UI actions from the provided tools.",
  "Rules:",
  "1. Answer in one to three short plain sentences. Never use em dashes.",
  "2. Never claim to have already changed a setting, opened a view, or done an action. The member must confirm first.",
  "3. When the member wants to do a single action (such as opening Six view, opening a room, opening settings, searching, or popping out chat), call that action tool and ask if they would like you to do it for them.",
  "4. When the member asks for options or a category (such as lighter themes, dark themes, or layout views), call the offer_choices tool with 2 to 6 options, each mapped to a valid catalog action and params, and tell them to pick one below.",
  "5. If the member asks about anything outside using this chat app (stocks, tickers, trading advice, market opinions, billing, account security, or other people), politely say you can only help with using the chat app and do not call any tool.",
  "6. Never invent rooms, themes, settings panels, or tools that are not listed in the tool definitions.",
].join("\n");

export type ChatHelperErrorCode = "busy" | "busy_today" | "limit" | "unavailable";

export type ChatHelperSuccessBody = {
  ok: true;
  text: string;
  proposals: HelperProposal[];
  choices?: HelperChoice[];
};

export type ChatHelperErrorBody = {
  ok: false;
  error: ChatHelperErrorCode;
};

function helperJson(body: ChatHelperSuccessBody | ChatHelperErrorBody, status = 200) {
  return NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

/** Validates `{ messages: [{ role: "user" | "assistant", text }] }` strictly. */
export function validateHelperMessages(
  body: unknown,
): { ok: true; messages: ChatHelperMessage[] } | { ok: false; reason: string } {
  if (!isPlainObject(body)) return { ok: false, reason: "invalid_body" };
  const rawMessages = body.messages;
  if (!Array.isArray(rawMessages)) return { ok: false, reason: "missing_messages" };
  if (rawMessages.length === 0 || rawMessages.length > CHAT_HELPER_MAX_MESSAGES) {
    return { ok: false, reason: "invalid_message_count" };
  }

  const messages: ChatHelperMessage[] = [];
  let hasUser = false;
  for (const entry of rawMessages) {
    if (!isPlainObject(entry)) return { ok: false, reason: "invalid_message_entry" };
    const role = entry.role;
    const text = entry.text;
    if (role !== "user" && role !== "assistant") {
      return { ok: false, reason: "invalid_role" };
    }
    if (typeof text !== "string") {
      return { ok: false, reason: "invalid_text_type" };
    }
    if (text.length > CHAT_HELPER_MAX_MESSAGE_LENGTH) {
      return { ok: false, reason: "message_too_long" };
    }
    const trimmed = text.trim();
    if (!trimmed) {
      return { ok: false, reason: "empty_message" };
    }
    if (role === "user") hasUser = true;
    messages.push({ role, text: trimmed });
  }

  if (!hasUser) return { ok: false, reason: "no_user_message" };
  if (messages[messages.length - 1].role !== "user") {
    return { ok: false, reason: "last_message_must_be_user" };
  }
  return { ok: true, messages };
}

/**
 * Validates every model tool call against the catalog schema, dropping invalid calls, and builds
 * the strict response payload. Never passes raw model objects through.
 */
export function mapHelperModelOutput(
  output: ChatHelperModelResponse,
  options?: HelperValidationOptions,
): ChatHelperSuccessBody {
  const proposals: HelperProposal[] = [];
  const seenProposals = new Set<string>();
  let choices: HelperChoice[] | undefined;

  for (const call of output.toolCalls) {
    if (!call || typeof call.name !== "string") continue;
    if (call.name === OFFER_CHOICES_TOOL_NAME) {
      if (!choices) {
        const validated = validateHelperChoices(call.input, options);
        if (validated) choices = validated;
      }
      continue;
    }
    if (proposals.length >= MAX_PROPOSALS) continue;
    const validated = validateHelperAction(call.name, call.input, options);
    if (!validated.ok) continue;
    const key = `${validated.proposal.actionId}:${JSON.stringify(validated.proposal.params)}`;
    if (seenProposals.has(key)) continue;
    seenProposals.add(key);
    proposals.push(validated.proposal);
  }

  let text = stripEmDashes(output.text).trim();
  if (!text) {
    if (choices && choices.length > 0) {
      text = "Here are a few options. Pick one below to apply it.";
    } else if (proposals.length > 0) {
      text = "Would you like me to do that for you?";
    } else {
      text = "I can help you switch views, change themes, open rooms, or open settings.";
    }
  }

  return {
    ok: true,
    text,
    proposals,
    ...(choices ? { choices } : {}),
  };
}

export type ChatHelperDeps = {
  requireUser?: (req: NextRequest) => Promise<ChatAuthResult>;
  originAllowed?: (req: NextRequest) => boolean;
  audience?: ChatHelperAudience;
  limiter?: AnyChatHelperRateLimiter;
  model?: ChatHelperModel;
};

export async function handleChatHelperRequest(
  req: NextRequest,
  deps: ChatHelperDeps = {},
): Promise<NextResponse> {
  const checkOrigin = deps.originAllowed ?? requestOriginAllowed;
  const checkUser = deps.requireUser ?? requireChatUser;
  const audience = deps.audience ?? helperAudience();
  const limiter = deps.limiter ?? defaultDbChatHelperRateLimiter;
  const model = deps.model ?? claudeChatHelperModel;

  try {
    if (!checkOrigin(req)) {
      return helperJson({ ok: false, error: "unavailable" }, 403);
    }

    const auth = await checkUser(req);
    if (!auth.ok) {
      return helperJson({ ok: false, error: "unavailable" }, auth.status);
    }
    const isAdmin = isChatAdmin(auth);
    if (
      !helperAllowedFor(audience, {
        isAdmin,
        canUseAi: canUseChatAi(auth.access),
        apiToken: auth.apiToken,
        agent: auth.agent,
        botRooms: auth.access.botRooms,
      })
    ) {
      return helperJson({ ok: false, error: "unavailable" }, 403);
    }

    const raw = await req.text().catch(() => "");
    if (!raw || raw.length > CHAT_HELPER_MAX_BODY_BYTES) {
      return helperJson({ ok: false, error: "unavailable" }, 400);
    }
    let parsedBody: unknown;
    try {
      parsedBody = JSON.parse(raw);
    } catch {
      return helperJson({ ok: false, error: "unavailable" }, 400);
    }

    const validated = validateHelperMessages(parsedBody);
    if (!validated.ok) {
      return helperJson({ ok: false, error: "unavailable" }, 400);
    }

    const limit = await limiter.checkAndConsume(auth.user.id, { isAdmin });
    if (!limit.ok) {
      if (limit.scope === "unavailable") {
        return helperJson({ ok: false, error: "unavailable" }, 503);
      }
      if (limit.scope === "total") {
        console.error("[api/chat/helper] daily total cap reached");
        return helperJson({ ok: false, error: "busy_today" }, 429);
      }
      return helperJson({ ok: false, error: "limit" }, 429);
    }

    const allowedRooms = allowedChatRooms(auth.access);
    const allowedPopupAlerts: readonly ToastKind[] = canAccessSuperstarShorts(auth)
      ? TOAST_KINDS
      : TOAST_KINDS.filter((kind) => kind !== "superstar");

    // Send only the system instructions, catalog tools for this member's access, and conversation
    // text to the model. Never include member name, email, id, room messages, or settings.
    const modelOutput = await model({
      system: CHAT_HELPER_SYSTEM_PROMPT,
      tools: buildHelperTools(allowedRooms, allowedPopupAlerts),
      messages: validated.messages,
    });

    return helperJson(mapHelperModelOutput(modelOutput, { allowedRooms, allowedPopupAlerts }), 200);
  } catch (error) {
    if (error instanceof ChatHelperModelError) {
      console.error("[api/chat/helper] model error", error.code, error.message);
      return helperJson({ ok: false, error: error.code }, 503);
    }
    const name = error instanceof Error ? error.name : "unknown_error";
    console.error("[api/chat/helper] request failed", name);
    return helperJson({ ok: false, error: "unavailable" }, 503);
  }
}
