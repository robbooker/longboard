import { gainersAuthorized } from "@/lib/chatGainers";
import { CHAT_MESSAGE_MAX_LENGTH } from "@/lib/chatMessageLimit";

export const OPTIONS_ROOM_SLUG = "options-alerts" as const;
export const OPTIONS_BOT_SLUG = "options" as const;
export const OPTIONS_AUTHOR_LABEL = "The Options Guy";
export const OPTIONS_ALERT_MAX_LENGTH = CHAT_MESSAGE_MAX_LENGTH;

export type OptionsAlert = {
  sourceChannelId: string;
  sourceMessageId: number;
  postedAt: string;
  body: string;
};

export type OptionsAlertParseResult =
  | { ok: true; alert: OptionsAlert }
  | { ok: false; error: "invalid_alert" | "text_required" | "body_too_long"; message?: string };

/** Reuses the Gainers constant-time bearer comparison helper. */
export const optionsAuthorized = gainersAuthorized;

/**
 * Validates an incoming Telegram alert for The Options Guy Alerts.
 * Uses the exact same JSON shape as the Gainers relay:
 * `{ sourceChannelId, sourceMessageId, postedAt, body }`.
 * Text up to 10,000 characters; empty or media-only messages are refused with a clear error.
 */
export function parseOptionsAlertResult(
  value: unknown,
  channel: string,
  start: string,
  now = Date.now(),
): OptionsAlertParseResult {
  if (!value || typeof value !== "object" || Array.isArray(value))
    return { ok: false, error: "invalid_alert" };
  const p = value as Record<string, unknown>;
  if (Object.keys(p).some((key) => !["sourceChannelId", "sourceMessageId", "postedAt", "body"].includes(key)))
    return { ok: false, error: "invalid_alert" };
  if (
    typeof p.sourceChannelId !== "string" ||
    !/^-?\d+$/.test(p.sourceChannelId) ||
    p.sourceChannelId !== channel
  )
    return { ok: false, error: "invalid_alert" };
  if (!Number.isSafeInteger(p.sourceMessageId) || Number(p.sourceMessageId) <= 0)
    return { ok: false, error: "invalid_alert" };
  if (typeof p.postedAt !== "string" || !/^\d{4}-\d{2}-\d{2}T.*(?:Z|[+-]\d{2}:\d{2})$/.test(p.postedAt))
    return { ok: false, error: "invalid_alert" };
  const at = Date.parse(p.postedAt),
    since = Date.parse(start);
  if (!Number.isFinite(at) || !Number.isFinite(since) || at < since || at > now + 300_000)
    return { ok: false, error: "invalid_alert" };
  if (typeof p.body !== "string" || !p.body.trim())
    return {
      ok: false,
      error: "text_required",
      message: "The Options Guy Alerts accepts non-empty plain text messages only.",
    };
  if (p.body.includes("\0")) return { ok: false, error: "invalid_alert" };
  if (Array.from(p.body).length > OPTIONS_ALERT_MAX_LENGTH)
    return {
      ok: false,
      error: "body_too_long",
      message: `Message exceeds the ${OPTIONS_ALERT_MAX_LENGTH.toLocaleString("en-US")}-character limit.`,
    };
  return {
    ok: true,
    alert: {
      sourceChannelId: p.sourceChannelId,
      sourceMessageId: p.sourceMessageId as number,
      postedAt: new Date(at).toISOString(),
      body: p.body,
    },
  };
}

export function parseOptionsAlert(
  value: unknown,
  channel: string,
  start: string,
  now = Date.now(),
): OptionsAlert | null {
  const result = parseOptionsAlertResult(value, channel, start, now);
  return result.ok ? result.alert : null;
}
