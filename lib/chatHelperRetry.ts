export type ChatHelperClientErrorCode = "busy" | "busy_today" | "limit" | "unavailable";

export type ChatHelperErrorKind = ChatHelperClientErrorCode | "network" | "http";

export type ChatHelperRequestMessage = {
  role: "user" | "assistant";
  text: string;
};

export type ChatHelperHistoryTurn = {
  role: "user" | "assistant";
  text: string;
  failed?: boolean;
};

export type ChatHelperFailureInput =
  | { kind: "network" }
  | { kind: "response"; status: number; errorCode?: unknown };

export type ChatHelperFailureInfo = {
  code: ChatHelperErrorKind;
  text: string;
  retryable: boolean;
};

const KNOWN_ERROR_CODES = new Set<string>(["busy", "busy_today", "limit", "unavailable"]);

/**
 * Returns true when retrying the same Helper question can help:
 * - Retryable: network failure, "busy", "unavailable", unexpected non-JSON or 5xx responses.
 * - Not retryable: per-member "limit" and daily total cap "busy_today".
 */
export function isHelperErrorRetryable(code: ChatHelperErrorKind | string | null | undefined): boolean {
  if (code === "limit" || code === "busy_today") return false;
  return true;
}

/** Plain-English error message for a Helper error code (no em dashes). */
export function helperErrorTextFor(code: ChatHelperErrorKind | string | null | undefined): string {
  if (code === "busy") return "The helper is busy right now. Please try again in a moment.";
  if (code === "busy_today") return "The Helper is very busy today. Please try again tomorrow.";
  if (code === "limit") return "You have reached the helper limit for now. Please try again later.";
  return "The helper is unavailable right now. Please try again later.";
}

/** Classifies a failed Helper request (thrown fetch or non-ok/malformed response). */
export function classifyHelperFailure(failure: ChatHelperFailureInput): ChatHelperFailureInfo {
  if (failure.kind === "network") {
    return {
      code: "network",
      text: helperErrorTextFor("network"),
      retryable: isHelperErrorRetryable("network"),
    };
  }
  const code: ChatHelperErrorKind =
    typeof failure.errorCode === "string" && KNOWN_ERROR_CODES.has(failure.errorCode)
      ? (failure.errorCode as ChatHelperClientErrorCode)
      : "http";
  return {
    code,
    text: helperErrorTextFor(code),
    retryable: isHelperErrorRetryable(code),
  };
}

/**
 * Builds the conversation history sent to /api/chat/helper, excluding any earlier failed
 * attempts so failed questions are never duplicated or leaked into later requests.
 */
export function buildHelperPayloadMessages(
  turns: readonly ChatHelperHistoryTurn[],
  maxMessages = 12,
  maxLength = 500,
): ChatHelperRequestMessage[] {
  return turns
    .filter((turn) => !turn.failed)
    .slice(-maxMessages)
    .map((turn) => ({
      role: turn.role,
      text: turn.text.slice(0, maxLength),
    }));
}
