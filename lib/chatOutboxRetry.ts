/**
 * Pure retry policy for the chat offline outbox (rooms and DMs).
 *
 * Defines the backoff schedule, retry eligibility gates, temporary vs permanent
 * failure classification, and HTTP Retry-After parsing.
 */
import { DM_UNRECOGNISED_ERROR } from "./chatDirectMessages";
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

/**
 * - "temporary": keep the message on the device and retry it.
 * - "auth": signed out (401). Keep every message stored, stop trying, offer "Try again".
 * - "permanent": the server refused this message. Keep it as "Not sent" until the member deletes it.
 * - "delivered": the server already has a message with this client id, so the original arrived.
 */
export type SendFailureKind = "temporary" | "auth" | "permanent" | "delivered";

/** Shown under "Not sent" while the member is signed out. */
export const SIGNED_OUT_REASON = "Sign in again to send.";

/** A send request that has had no answer for this long is given up as a temporary failure. */
export const SEND_TIMEOUT_MS = 30_000;

/**
 * Runs one send request with a time limit, so a request that hangs cannot hold a message "in
 * flight" for ever. `run` must finish reading the answer before it returns.
 */
export async function withSendTimeout<T>(
  run: (signal: AbortSignal) => Promise<T>,
  ms: number = SEND_TIMEOUT_MS,
): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ms);
  try {
    return await run(controller.signal);
  } catch (error) {
    if (controller.signal.aborted)
      throw Object.assign(new Error("The chat service took too long to answer."), { name: "TimeoutError" });
    throw error;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * An OK answer that is not the JSON the chat sends: a sign-in page reached by a redirect counts
 * as signed out (401); any other page (a proxy or captive portal) as a temporary failure.
 */
export function unreadableAnswerError(response: { redirected?: boolean; url?: string }): Error {
  let signIn = false;
  try {
    signIn = Boolean(response.redirected && response.url && /^\/(login|sign-?in)\b/i.test(new URL(response.url).pathname));
  } catch {
    signIn = false;
  }
  return Object.assign(
    new Error("The chat service did not respond. Try again."),
    signIn ? { status: 401 } : { temporary: true },
  );
}

export type SendFailureClassification = {
  kind: SendFailureKind;
  status: number | null;
  /** True exactly when `kind` is "auth" (HTTP 401, signed out): offers "Try again". */
  authRequired: boolean;
  /** Parsed 429 Retry-After wait in ms (capped at 120s), or null. */
  retryAfterMs: number | null;
  /** Plain-English reason suitable for display under "Not sent". */
  reason: string;
  /**
   * The DM route's catch-all 409 (a database error it does not recognise): kept waiting, but not
   * for ever. After UNSURE_ATTEMPT_LIMIT such answers in a row the message becomes "Not sent".
   */
  unsure?: boolean;
};

/** How many "unsure" answers in a row a message gets before it stops and stays as "Not sent". */
export const UNSURE_ATTEMPT_LIMIT = 10;
/** Shown on a waiting row while its room is paused (423). */
export const PAUSED_ROOM_NOTE = "This room is paused. Your message will send when it reopens.";

const RAW_CODE_REASONS: Record<string, string> = {
  unauthenticated: SIGNED_OUT_REASON,
  invalid_token: SIGNED_OUT_REASON,
  invalid_message: "This message could not be sent.",
  invalid_room: "This room is no longer available.",
  room_forbidden: "You are not allowed to post in this room.",
  origin_not_allowed: "You are not allowed to post here.",
  direct_messages_unavailable: "Direct messages are not available for this account.",
  conversation_not_found: "This conversation is no longer available.",
  member_required: "Choose your member chat name first.",
  chat_paused: "Chat is temporarily paused. History remains available below.",
  invalid_client_id: "This message could not be sent.",
  invalid_target: "This conversation is no longer available.",
};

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

/**
 * HTTP status codes that represent temporary failures and should be retried. 423 is a paused room:
 * the message waits until the room is open again.
 */
export function isTemporaryHttpStatus(status: number): boolean {
  return (
    status === 408 || status === 423 || status === 425 || status === 429 || (status >= 500 && status <= 599)
  );
}

/**
 * Answers (409) that mean a message with this client id is already stored with other content: the
 * original send arrived, so there is nothing left to send. Rooms say "send_conflict", DMs
 * "invalid_client_id" (a 400 with that code is a malformed id, which is a refusal).
 */
const ALREADY_DELIVERED_CODES = new Set(["send_conflict", "invalid_client_id"]);

function extractCode(error: unknown): string | null {
  if (!error || typeof error !== "object") return null;
  const code = (error as { code?: unknown }).code;
  if (typeof code === "string" && code) return code;
  const message = (error as { message?: unknown }).message;
  return typeof message === "string" && /^[a-z0-9_]+$/.test(message) ? message : null;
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
  if (status === 401) return SIGNED_OUT_REASON;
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

  if (status === 409 && ALREADY_DELIVERED_CODES.has(extractCode(error) ?? "")) {
    return { kind: "delivered", status, authRequired: false, retryAfterMs: null, reason: "" };
  }
  if (error && typeof error === "object" && (error as { temporary?: unknown }).temporary === true) {
    return { kind: "temporary", status, authRequired: false, retryAfterMs: null, reason: "Waiting for connection." };
  }
  if (status === 401) {
    return { kind: "auth", status, authRequired: true, retryAfterMs: null, reason: SIGNED_OUT_REASON };
  }
  // The DM route answers 409 both for a refusal it can name and for a database error it does not
  // recognise; only the first is a refusal.
  if (status === 409 && error instanceof Error && error.message === DM_UNRECOGNISED_ERROR) {
    return { kind: "temporary", status, authRequired: false, retryAfterMs: null, reason: "Waiting for connection.", unsure: true };
  }
  // A refusal is only a refusal when the chat itself said so. An answer whose body is not the
  // chat's own error (the sender marks it `appError: false`) may be a page put in front of it.
  if (
    status !== null &&
    !isTemporaryHttpStatus(status) &&
    (error as { appError?: unknown } | null)?.appError === false
  ) {
    return { kind: "temporary", status, authRequired: false, retryAfterMs: null, reason: "Waiting for connection." };
  }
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
      authRequired: false,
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

  // No answer we can read as a refusal: when unsure, keep the message and try again later.
  return {
    kind: "temporary",
    status: null,
    authRequired: false,
    retryAfterMs: null,
    reason: "Waiting for connection.",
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
