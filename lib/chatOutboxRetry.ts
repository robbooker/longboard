/**
 * Pure retry policy for the chat offline outbox (rooms and DMs).
 *
 * Defines the backoff schedule, retry eligibility gates, temporary vs permanent
 * failure classification, and HTTP Retry-After parsing.
 */
import { isNetworkError } from "./chatOutbox";

/** Base backoff steps in milliseconds: 3s, 8s, 20s, 45s, then every 60s. */
export const RETRY_DELAYS_MS = [3_000, 8_000, 20_000, 45_000, 60_000] as const;

/** Up to 20% additive random jitter on each scheduled retry delay. */
export const RETRY_JITTER_RATIO = 0.2;

/** Maximum Retry-After wait honoured for HTTP 429 responses (120 seconds). */
export const MAX_RETRY_AFTER_MS = 120_000;

export type RetryGateInput = {
  online: boolean;
  hidden: boolean;
  inFlight: boolean;
};

export type SendFailureKind = "temporary" | "permanent";

export type SendFailureClassification = {
  kind: SendFailureKind;
  status: number | null;
  /** True for HTTP 401 (signed out): permanent (no auto-retry), offers manual "Try again". */
  authRequired: boolean;
  /** Parsed 429 Retry-After wait in ms (capped at 120s), or null. */
  retryAfterMs: number | null;
  /** Plain-English reason suitable for display under "Not sent". */
  reason: string;
};

const RAW_CODE_REASONS: Record<string, string> = {
  unauthenticated: "You were signed out. Sign back in, then try again.",
  invalid_token: "You were signed out. Sign back in, then try again.",
  invalid_message: "This message could not be sent.",
  invalid_room: "This room is no longer available.",
  room_forbidden: "You are not allowed to post in this room.",
  origin_not_allowed: "You are not allowed to post here.",
  direct_messages_unavailable: "Direct messages are not available for this account.",
  conversation_not_found: "This conversation is no longer available.",
  member_required: "Choose your member chat name first.",
  send_conflict: "This message could not be sent.",
  chat_paused: "Chat is temporarily paused. History remains available below.",
  invalid_client_id: "This message could not be sent.",
  invalid_target: "This conversation is no longer available.",
};

const GENERIC_AUTH_FALLBACKS = new Set([
  "",
  "unauthenticated",
  "invalid_token",
  "The chat service did not respond. Try again.",
  "Your inbox could not load. Please try again.",
  "That message was not sent.",
  "Your message could not be sent.",
]);

/**
 * Computes the next backoff delay in milliseconds for 0-indexed `attempt`.
 * Steps: 3s, 8s, 20s, 45s, then 60s plateau, plus up to 20% random jitter.
 */
export function nextRetryDelayMs(attempt: number, random: () => number = Math.random): number {
  const safeAttempt = Number.isFinite(attempt) ? Math.max(0, Math.floor(attempt)) : 0;
  const index = Math.min(safeAttempt, RETRY_DELAYS_MS.length - 1);
  const base = RETRY_DELAYS_MS[index];
  const rawRandom = random();
  const factor = Number.isFinite(rawRandom) ? Math.min(1, Math.max(0, rawRandom)) : 0;
  return base + Math.round(base * RETRY_JITTER_RATIO * factor);
}

/**
 * Whether an automatic retry may start right now.
 * Never retries while offline, while the page is hidden, or while an attempt is already in flight.
 */
export function canRetryNow({ online, hidden, inFlight }: RetryGateInput): boolean {
  return online && !hidden && !inFlight;
}

/**
 * Parses an HTTP Retry-After header (delay-seconds or HTTP-date) into milliseconds,
 * capped at MAX_RETRY_AFTER_MS (120s). Returns null when absent or invalid.
 */
export function parseRetryAfterMs(header: string | null | undefined, now = Date.now()): number | null {
  if (typeof header !== "string") return null;
  const trimmed = header.trim();
  if (!trimmed) return null;

  if (/^\d+(?:\.\d+)?$/.test(trimmed)) {
    const seconds = Number(trimmed);
    if (!Number.isFinite(seconds) || seconds < 0) return null;
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(seconds * 1_000));
  }

  // Negative numeric strings are invalid delay-seconds (avoid Date.parse treating "-5" as a year).
  if (/^-\d+(?:\.\d+)?$/.test(trimmed)) return null;

  const at = Date.parse(trimmed);
  if (!Number.isFinite(at)) return null;
  return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, at - now));
}

/** HTTP status codes that represent temporary failures and should be retried. */
export function isTemporaryHttpStatus(status: number): boolean {
  return status === 408 || status === 425 || status === 429 || (status >= 500 && status <= 599);
}

/** Detects client-side request timeout / abort errors. */
export function isTimeoutError(error: unknown): boolean {
  if (!error || typeof error !== "object") return false;
  const candidate = error as { name?: unknown; message?: unknown };
  if (candidate.name === "TimeoutError" || candidate.name === "AbortError") return true;
  return typeof candidate.message === "string" && /\b(timeout|timed out)\b/i.test(candidate.message);
}

function extractStatus(error: unknown): number | null {
  if (!error || typeof error !== "object") return null;
  const raw = (error as { status?: unknown }).status;
  return typeof raw === "number" && Number.isInteger(raw) && raw >= 100 && raw <= 599 ? raw : null;
}

function extractRetryAfterMs(error: unknown, now: number): number | null {
  if (!error || typeof error !== "object") return null;
  const record = error as { retryAfter?: unknown; retryAfterMs?: unknown };
  if (typeof record.retryAfterMs === "number" && Number.isFinite(record.retryAfterMs) && record.retryAfterMs >= 0) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.round(record.retryAfterMs));
  }
  if (typeof record.retryAfter === "string") {
    return parseRetryAfterMs(record.retryAfter, now);
  }
  return null;
}

function plainFailureReason(error: unknown, status: number | null): string {
  const rawMessage = error instanceof Error ? error.message.trim() : "";
  if (status === 401) {
    if (GENERIC_AUTH_FALLBACKS.has(rawMessage)) {
      return RAW_CODE_REASONS.unauthenticated;
    }
    return rawMessage;
  }
  if (rawMessage && rawMessage in RAW_CODE_REASONS) {
    return RAW_CODE_REASONS[rawMessage];
  }
  // The server's error code, when the sender kept it beside its own wording (rooms do).
  const code = error && typeof error === "object" ? (error as { code?: unknown }).code : undefined;
  if (typeof code === "string" && Object.hasOwn(RAW_CODE_REASONS, code)) return RAW_CODE_REASONS[code];
  if (rawMessage) return rawMessage;
  return "That message was not sent.";
}

/**
 * Classifies a failed send attempt into temporary (keep waiting and retry) vs
 * permanent (stop retrying, show "Not sent", and move on to later queued messages).
 */
export function classifySendFailure(
  error: unknown,
  options: { online?: boolean; now?: number } = {},
): SendFailureClassification {
  const online = options.online ?? (typeof navigator === "undefined" || navigator.onLine);
  const now = options.now ?? Date.now();
  const status = extractStatus(error);
  const retryAfterMs = status === 429 ? extractRetryAfterMs(error, now) : null;

  if (status !== null) {
    if (isTemporaryHttpStatus(status)) {
      return {
        kind: "temporary",
        status,
        authRequired: false,
        retryAfterMs,
        reason: plainFailureReason(error, status),
      };
    }
    return {
      kind: "permanent",
      status,
      authRequired: status === 401,
      retryAfterMs: null,
      reason: plainFailureReason(error, status),
    };
  }

  if (isNetworkError(error, online) || isTimeoutError(error)) {
    return {
      kind: "temporary",
      status: null,
      authRequired: false,
      retryAfterMs: null,
      reason: "Waiting for connection.",
    };
  }

  return {
    kind: "permanent",
    status: null,
    authRequired: false,
    retryAfterMs: null,
    reason: plainFailureReason(error, null),
  };
}

/**
 * Chooses the delay before the next automatic retry after a temporary failure.
 * Honours 429 Retry-After (already capped at 120s) when present; otherwise uses backoff.
 */
export function retryDelayForFailureMs(
  attempt: number,
  failure: Pick<SendFailureClassification, "status" | "retryAfterMs">,
  random: () => number = Math.random,
): number {
  if (failure.status === 429 && failure.retryAfterMs !== null) {
    return Math.min(MAX_RETRY_AFTER_MS, Math.max(0, failure.retryAfterMs));
  }
  return nextRetryDelayMs(attempt, random);
}
