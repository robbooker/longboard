export type ChatHelperClientErrorCode = "busy" | "busy_today" | "limit" | "unavailable";

export type ChatHelperErrorKind =
  | ChatHelperClientErrorCode
  | "network"
  | "timeout"
  | "http";

export const CHAT_HELPER_CLIENT_TIMEOUT_MS = 35_000;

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
  | { kind: "timeout" }
  | { kind: "response"; status: number; errorCode?: unknown };

export type ChatHelperFailureInfo = {
  code: ChatHelperErrorKind;
  text: string;
  retryable: boolean;
};

const KNOWN_ERROR_CODES = new Set<string>(["busy", "busy_today", "limit", "unavailable"]);

/**
 * Returns true when retrying the same Helper question can help:
 * - Not retryable: any 4xx status other than 429, plus per-member "limit" and daily cap "busy_today".
 * - Retryable: network failure, client timeout, 5xx, non-JSON/unexpected responses, "busy",
 *   and retryable "unavailable" (e.g. 503).
 */
export function isHelperErrorRetryable(
  code: ChatHelperErrorKind | string | null | undefined,
  status?: number,
): boolean {
  if (typeof status === "number" && status >= 400 && status < 500 && status !== 429) {
    return false;
  }
  if (code === "limit" || code === "busy_today") return false;
  return true;
}

/** Plain-English error message for a Booker Bot error code (no em dashes). */
export function helperErrorTextFor(code: ChatHelperErrorKind | string | null | undefined): string {
  if (code === "busy") return "Booker Bot is busy right now. Please try again in a moment.";
  if (code === "busy_today") return "Booker Bot is very busy today. Please try again tomorrow.";
  if (code === "limit") return "You have reached the Booker Bot limit for now. Please try again later.";
  if (code === "timeout") return "That took too long.";
  return "Booker Bot could not answer just now.";
}

/** Classifies a failed Helper request (network error, 35s client timeout, or HTTP response). */
export function classifyHelperFailure(failure: ChatHelperFailureInput): ChatHelperFailureInfo {
  if (failure.kind === "timeout") {
    return {
      code: "timeout",
      text: helperErrorTextFor("timeout"),
      retryable: isHelperErrorRetryable("timeout"),
    };
  }
  if (failure.kind === "network") {
    return {
      code: "network",
      text: helperErrorTextFor("network"),
      retryable: isHelperErrorRetryable("network"),
    };
  }

  const { status, errorCode } = failure;
  const code: ChatHelperErrorKind =
    typeof errorCode === "string" && KNOWN_ERROR_CODES.has(errorCode)
      ? (errorCode as ChatHelperClientErrorCode)
      : "http";

  if (status >= 400 && status < 500 && status !== 429) {
    if (status === 401) {
      return {
        code,
        text: "You are signed out. Sign in again to use Booker Bot.",
        retryable: false,
      };
    }
    if (status === 403) {
      return {
        code,
        text: "Booker Bot is not available for this account.",
        retryable: false,
      };
    }
    if (status === 400) {
      return {
        code,
        text: "I could not send that. Please try asking again in different words.",
        retryable: false,
      };
    }
    return {
      code,
      text: helperErrorTextFor("unavailable"),
      retryable: false,
    };
  }

  return {
    code,
    text: helperErrorTextFor(code),
    retryable: isHelperErrorRetryable(code, status),
  };
}

/**
 * Only return focus to the Helper input after a reply arrives if the member is still
 * inside the Helper panel or had focus on the Try again button. Never steal focus from
 * the main chat composer or anywhere outside the panel.
 */
export function shouldRefocusHelperInput({
  activeInsidePanel,
  wasOnRetryButton,
}: {
  activeInsidePanel: boolean;
  wasOnRetryButton: boolean;
}): boolean {
  return activeInsidePanel || wasOnRetryButton;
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
