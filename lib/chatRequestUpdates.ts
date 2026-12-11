// #618: status replies under requests in the private Admins room, posted from the command line
// (scripts/request-update.ts) as "Request Updates" (bot_slug 'request-updates') through
// public.post_chat_request_update. Each (parentMessageId, ticketNumber, status) gets a stable id
// derived with uuidFrom so retrying the same update posts nothing new.
import type { SupabaseClient } from "@supabase/supabase-js";
import { uuidFrom } from "./chatLongboardBot";
import { REQUEST_UPDATES_AUTHOR, REQUEST_UPDATES_BOT } from "./publicChat";

export { REQUEST_UPDATES_AUTHOR, REQUEST_UPDATES_BOT };

export const REQUEST_STATUSES = ["added", "working", "done", "declined"] as const;
export type RequestStatus = (typeof REQUEST_STATUSES)[number];
export const REQUEST_UPDATE_REASON_MAX = 500;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export type RequestUpdateBodyResult = { ok: true; value: string } | { ok: false; error: string };

export type RequestUpdate = {
  parentMessageId: string;
  messageId: string;
  ticketNumber: number;
  status: RequestStatus;
  reason?: string;
  body: string;
};

export type RequestUpdateParse =
  | { ok: true; value: RequestUpdate }
  | { ok: false; error: string };

export type RequestUpdateError = "parent_not_found" | "id_taken" | "invalid" | "post_failed";

export type RequestUpdateResult = {
  status: "posted" | "duplicate" | "failed";
  messageId: string;
  error?: RequestUpdateError;
};

function isRequestStatus(value: unknown): value is RequestStatus {
  return typeof value === "string" && (REQUEST_STATUSES as readonly string[]).includes(value);
}

function isPositiveTicket(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0;
}

function normalizeReason(reason: unknown): { ok: true; value: string } | { ok: false; error: string } {
  if (typeof reason !== "string") return { ok: false, error: "reason_required" };
  const cleaned = reason.replace(/\s+/g, " ").trim();
  if (!cleaned) return { ok: false, error: "reason_required" };
  if (cleaned.length > REQUEST_UPDATE_REASON_MAX) return { ok: false, error: "reason_too_long" };
  return { ok: true, value: cleaned };
}

/** Formats the reply body for a request status update, enforcing the declined reason rules. */
export function requestUpdateBody(
  status: RequestStatus,
  ticketNumber: number,
  reason?: string,
): RequestUpdateBodyResult {
  if (!isPositiveTicket(ticketNumber)) return { ok: false, error: "invalid_ticket" };
  switch (status) {
    case "added":
      return { ok: true, value: `Added to the list as #${ticketNumber}.` };
    case "working":
      return { ok: true, value: `#${ticketNumber} is being worked on.` };
    case "done":
      return { ok: true, value: `#${ticketNumber} is done and live.` };
    case "declined": {
      const normalized = normalizeReason(reason);
      if (!normalized.ok) return normalized;
      return { ok: true, value: `#${ticketNumber} can't be done: ${normalized.value}` };
    }
    default:
      return { ok: false, error: "invalid_status" };
  }
}

/** Stable UUID for one status update on one ticket under one Admins message. */
export function requestUpdateMessageId(
  parentMessageId: string,
  ticketNumber: number,
  status: RequestStatus,
): string {
  return uuidFrom(`chat-request-update:${parentMessageId.toLowerCase()}:${ticketNumber}:${status}`);
}

/** { messageId, ticketNumber, status, reason? } → validated reply payload with deterministic messageId. */
export function parseRequestUpdate(input: unknown): RequestUpdateParse {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, error: "invalid_request" };
  const { messageId, ticketNumber, status, reason } = input as Record<string, unknown>;
  if (typeof messageId !== "string" || !UUID.test(messageId))
    return { ok: false, error: "invalid_message_id" };
  if (!isPositiveTicket(ticketNumber)) return { ok: false, error: "invalid_ticket" };
  if (!isRequestStatus(status)) return { ok: false, error: "invalid_status" };
  if (reason !== undefined && typeof reason !== "string") return { ok: false, error: "invalid_reason" };

  const bodyResult = requestUpdateBody(status, ticketNumber, reason);
  if (!bodyResult.ok) return bodyResult;

  const parentMessageId = messageId.toLowerCase();
  const normalizedReason = status === "declined" ? normalizeReason(reason) : undefined;
  return {
    ok: true,
    value: {
      parentMessageId,
      messageId: requestUpdateMessageId(parentMessageId, ticketNumber, status),
      ticketNumber,
      status,
      ...(normalizedReason?.ok ? { reason: normalizedReason.value } : {}),
      body: bodyResult.value,
    },
  };
}

function postError(message: string): RequestUpdateError {
  if (message.includes("request_update_parent_not_found")) return "parent_not_found";
  if (message.includes("request_update_id_taken")) return "id_taken";
  if (message.includes("invalid_request_update")) return "invalid";
  return "post_failed";
}

/** Posts one status reply under an Admins message via public.post_chat_request_update. */
export async function postRequestUpdate(
  db: SupabaseClient,
  value: RequestUpdate,
): Promise<RequestUpdateResult> {
  try {
    const { data, error } = await db.rpc("post_chat_request_update", {
      p_id: value.messageId,
      p_reply_to: value.parentMessageId,
      p_body: value.body,
    });
    if (error) {
      return { status: "failed", messageId: value.messageId, error: postError(error.message ?? "") };
    }
    return {
      status: (data as { posted?: boolean } | null)?.posted ? "posted" : "duplicate",
      messageId: value.messageId,
    };
  } catch {
    return { status: "failed", messageId: value.messageId, error: "post_failed" };
  }
}
