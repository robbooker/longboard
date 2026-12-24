// Outbound direct messages from Booker Bot via public.send_chat_bot_dm (service role only).
// Mirrors lib/chatLongboardBot.ts: deterministic per-recipient client IDs make retries idempotent.
import type { SupabaseClient } from "@supabase/supabase-js";
import { uuidFrom } from "./chatLongboardBot";
import { CHAT_MESSAGE_MAX_LENGTH } from "./chatMessageLimit";
import { publishDmSignal } from "./chatRealtimeDmPublish";

export const BOOKER_BOT_NAME = "Booker Bot";
export const BOT_DM_MAX_LENGTH = CHAT_MESSAGE_MAX_LENGTH;

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BATCH_LABEL = /^[A-Za-z0-9][A-Za-z0-9._:-]{2,99}$/;

export type BotDmRequest = { recipients: string[]; body: string; clientId: string };
export type BotDmParse = { ok: true; value: BotDmRequest } | { ok: false; error: string };

/** Without a clientId the note's own text identifies the batch, so retries send nothing twice. */
export function botDmBatchId(body: string): string {
  return uuidFrom(`booker-bot-dm:${body.trim()}`);
}

/** Stable client_id for one recipient in one batch (sender_id, client_id is unique per DM). */
export function botDmRecipientClientId(batchId: string, recipientMemberId: string): string {
  return uuidFrom(`booker-bot-dm:${batchId.toLowerCase()}:${recipientMemberId.toLowerCase()}`);
}

/** Validates { recipients: memberId[], body, clientId? }. Members are addressed by member id only. */
export function parseBotDmRequest(input: unknown): BotDmParse {
  if (!input || typeof input !== "object" || Array.isArray(input))
    return { ok: false, error: "invalid_request" };
  const { recipients, body, clientId } = input as Record<string, unknown>;
  if (typeof body !== "string" || !body.trim()) return { ok: false, error: "body_required" };
  const text = body.trim();
  if (text.length > BOT_DM_MAX_LENGTH) return { ok: false, error: "body_too_long" };
  if (!Array.isArray(recipients) || recipients.length === 0)
    return { ok: false, error: "recipients_required" };
  const seen = new Set<string>();
  const picked: string[] = [];
  for (const item of recipients) {
    if (typeof item !== "string") return { ok: false, error: "invalid_recipient_id" };
    const value = item.trim().toLowerCase();
    if (!UUID.test(value)) return { ok: false, error: "invalid_recipient_id" };
    if (!seen.has(value)) {
      seen.add(value);
      picked.push(value);
    }
  }
  // --id is a uuid, or a short label such as signups-2027-01-04T15 (hashed into a stable uuid), so
  // a scheduled job can name each run without generating uuids.
  if (clientId !== undefined && (typeof clientId !== "string" || !(UUID.test(clientId) || BATCH_LABEL.test(clientId))))
    return { ok: false, error: "invalid_client_id" };
  const named = clientId as string | undefined;
  return {
    ok: true,
    value: {
      recipients: picked,
      body: text,
      clientId: named === undefined ? botDmBatchId(text) : UUID.test(named) ? named.toLowerCase() : uuidFrom(`booker-bot-dm-label:${named}`),
    },
  };
}

export type BotDmStatus = "sent" | "duplicate" | "blocked" | "not found" | "failed";

export type BotDmRecipientResult = {
  recipient: string;
  status: BotDmStatus;
  clientId: string;
  conversationId?: string | null;
  messageId?: string | null;
  error?: string;
};

function mapBotDmError(message: string): { status: "not found" | "failed"; code: string } {
  if (message.includes("target_not_found")) return { status: "not found", code: "target_not_found" };
  if (message.includes("target_merged")) return { status: "not found", code: "target_merged" };
  if (message.includes("target_no_dm_access")) return { status: "failed", code: "target_no_dm_access" };
  if (message.includes("target_is_bot")) return { status: "failed", code: "target_is_bot" };
  if (message.includes("bot_dm_not_allowed")) return { status: "failed", code: "bot_dm_not_allowed" };
  if (message.includes("invalid_client_id")) return { status: "failed", code: "invalid_client_id" };
  if (message.includes("invalid_message")) return { status: "failed", code: "invalid_message" };
  if (message.includes("invalid_recipient")) return { status: "failed", code: "invalid_recipient" };
  return { status: "failed", code: "send_failed" };
}

/** Resolves Booker Bot's active member id from chat_bot_accounts (can_dm = true). */
export async function findBookerBotMemberId(db: SupabaseClient): Promise<string | null> {
  const bots = await db.from("chat_bot_accounts").select("account_id").eq("can_dm", true);
  if (bots.error) throw new Error("bot_lookup_failed");
  const accountIds = ((bots.data ?? []) as Array<{ account_id: string }>).map((row) => row.account_id);
  if (!accountIds.length) return null;
  const members = await db
    .from("longboard_chat_members")
    .select("id")
    .in("user_id", accountIds)
    .eq("display_name", BOOKER_BOT_NAME)
    .is("merged_into", null)
    .maybeSingle();
  if (members.error) throw new Error("bot_lookup_failed");
  return (members.data as { id?: string } | null)?.id ?? null;
}

/** Sends one bot DM to each recipient in order; one recipient failing does not stop the rest. */
export async function sendBotDms(db: SupabaseClient, botMemberId: string, request: BotDmRequest): Promise<BotDmRecipientResult[]> {
  const results: BotDmRecipientResult[] = [];
  // Live DMs: each member who was sent the note is told their inbox changed (no text). Best-effort.
  const signals: Promise<void>[] = [];
  for (const recipient of request.recipients) {
    const clientId = botDmRecipientClientId(request.clientId, recipient);
    try {
      const { data, error } = await db.rpc("send_chat_bot_dm", {
        p_bot_member: botMemberId,
        p_target_member: recipient,
        p_body: request.body,
        p_client_id: clientId,
      });
      if (error) {
        const mapped = mapBotDmError(error.message ?? "");
        results.push({ recipient, status: mapped.status, clientId, error: mapped.code });
        continue;
      }
      const payload = data as { status?: string; conversationId?: string | null; message?: { id?: string } | null } | null;
      const status = payload?.status;
      if (status === "sent" || status === "duplicate" || status === "blocked") {
        if (status === "sent" && typeof payload?.conversationId === "string")
          signals.push(publishDmSignal([recipient], payload.conversationId, "message"));
        results.push({
          recipient,
          status,
          clientId,
          conversationId: payload?.conversationId ?? null,
          messageId: payload?.message?.id ?? null,
        });
      } else {
        results.push({ recipient, status: "failed", clientId, error: "unexpected_response" });
      }
    } catch {
      results.push({ recipient, status: "failed", clientId, error: "send_failed" });
    }
  }
  await Promise.all(signals);
  return results;
}
