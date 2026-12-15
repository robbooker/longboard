import { describe, expect, it } from "vitest";
import {
  buildHelperPayloadMessages,
  CHAT_HELPER_CLIENT_TIMEOUT_MS,
  classifyHelperFailure,
  helperErrorTextFor,
  isHelperErrorRetryable,
  shouldRefocusHelperInput,
} from "@/lib/chatHelperRetry";
import {
  CHAT_HELPER_MAX_MESSAGE_LENGTH,
  CHAT_HELPER_MAX_MESSAGES,
  validateHelperMessages,
  type ChatHelperErrorCode,
} from "@/lib/chatHelperServer";

describe("isHelperErrorRetryable", () => {
  it("marks busy, unavailable, network, timeout, and unexpected http errors as retryable", () => {
    expect(isHelperErrorRetryable("busy")).toBe(true);
    expect(isHelperErrorRetryable("unavailable")).toBe(true);
    expect(isHelperErrorRetryable("network")).toBe(true);
    expect(isHelperErrorRetryable("timeout")).toBe(true);
    expect(isHelperErrorRetryable("http")).toBe(true);
    expect(isHelperErrorRetryable(undefined)).toBe(true);
    expect(isHelperErrorRetryable(null)).toBe(true);
    expect(isHelperErrorRetryable("unexpected_code")).toBe(true);
  });

  it("marks per-member limit, daily total cap, and 4xx other than 429 as not retryable", () => {
    expect(isHelperErrorRetryable("limit")).toBe(false);
    expect(isHelperErrorRetryable("busy_today")).toBe(false);
    expect(isHelperErrorRetryable("unavailable", 400)).toBe(false);
    expect(isHelperErrorRetryable("unavailable", 401)).toBe(false);
    expect(isHelperErrorRetryable("unavailable", 403)).toBe(false);
    expect(isHelperErrorRetryable("http", 404)).toBe(false);
    expect(isHelperErrorRetryable("busy", 429)).toBe(true);
    expect(isHelperErrorRetryable("limit", 429)).toBe(false);
    expect(isHelperErrorRetryable("busy_today", 429)).toBe(false);
  });

  it("covers every server ChatHelperErrorCode explicitly", () => {
    const expectedByCode: Record<ChatHelperErrorCode, boolean> = {
      busy: true,
      unavailable: true,
      limit: false,
      busy_today: false,
    };
    for (const [code, expected] of Object.entries(expectedByCode)) {
      expect(isHelperErrorRetryable(code)).toBe(expected);
    }
  });
});

describe("helperErrorTextFor", () => {
  it("returns plain-English messages with no em dashes and avoids 'try again later' on retryable unavailable", () => {
    const cases: Array<[string | null | undefined, string]> = [
      ["busy", "Booker Bot is busy right now. Please try again in a moment."],
      ["busy_today", "Booker Bot is very busy today. Please try again tomorrow."],
      ["limit", "You have reached the Booker Bot limit for now. Please try again later."],
      ["timeout", "That took too long."],
      ["unavailable", "Booker Bot could not answer just now."],
      ["network", "Booker Bot could not answer just now."],
      ["http", "Booker Bot could not answer just now."],
      [undefined, "Booker Bot could not answer just now."],
      [null, "Booker Bot could not answer just now."],
    ];
    for (const [code, expected] of cases) {
      const text = helperErrorTextFor(code);
      expect(text).toBe(expected);
      expect(text).not.toContain("\u2014");
    }
    expect(helperErrorTextFor("unavailable").toLowerCase()).not.toContain("try again later");
  });
});

describe("classifyHelperFailure", () => {
  it("classifies 400, 401, 403, and other non-429 4xx as not retryable with clear wording", () => {
    expect(classifyHelperFailure({ kind: "response", status: 400, errorCode: "unavailable" })).toEqual({
      code: "unavailable",
      text: "I could not send that. Please try asking again in different words.",
      retryable: false,
    });
    expect(classifyHelperFailure({ kind: "response", status: 401, errorCode: "unavailable" })).toEqual({
      code: "unavailable",
      text: "You are signed out. Sign in again to use Booker Bot.",
      retryable: false,
    });
    expect(classifyHelperFailure({ kind: "response", status: 403, errorCode: "unavailable" })).toEqual({
      code: "unavailable",
      text: "Booker Bot is not available for this account.",
      retryable: false,
    });
    expect(classifyHelperFailure({ kind: "response", status: 404 })).toEqual({
      code: "http",
      text: "Booker Bot could not answer just now.",
      retryable: false,
    });
  });

  it("classifies 429 according to each server error code", () => {
    expect(classifyHelperFailure({ kind: "response", status: 429, errorCode: "limit" })).toEqual({
      code: "limit",
      text: "You have reached the Booker Bot limit for now. Please try again later.",
      retryable: false,
    });
    expect(classifyHelperFailure({ kind: "response", status: 429, errorCode: "busy_today" })).toEqual({
      code: "busy_today",
      text: "Booker Bot is very busy today. Please try again tomorrow.",
      retryable: false,
    });
    expect(classifyHelperFailure({ kind: "response", status: 429, errorCode: "busy" })).toEqual({
      code: "busy",
      text: "Booker Bot is busy right now. Please try again in a moment.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 429, errorCode: "unavailable" })).toEqual({
      code: "unavailable",
      text: "Booker Bot could not answer just now.",
      retryable: true,
    });
  });

  it("classifies 500, 503, non-JSON, network, and 35s client timeout as retryable", () => {
    expect(CHAT_HELPER_CLIENT_TIMEOUT_MS).toBe(35_000);

    expect(classifyHelperFailure({ kind: "response", status: 500 })).toEqual({
      code: "http",
      text: "Booker Bot could not answer just now.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 503, errorCode: "busy" })).toEqual({
      code: "busy",
      text: "Booker Bot is busy right now. Please try again in a moment.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 503, errorCode: "unavailable" })).toEqual({
      code: "unavailable",
      text: "Booker Bot could not answer just now.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 502, errorCode: undefined })).toEqual({
      code: "http",
      text: "Booker Bot could not answer just now.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 200, errorCode: null })).toEqual({
      code: "http",
      text: "Booker Bot could not answer just now.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "network" })).toEqual({
      code: "network",
      text: "Booker Bot could not answer just now.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "timeout" })).toEqual({
      code: "timeout",
      text: "That took too long.",
      retryable: true,
    });
  });
});

describe("shouldRefocusHelperInput", () => {
  it("refocuses only when active focus is inside the panel or was on the Try again button", () => {
    expect(shouldRefocusHelperInput({ activeInsidePanel: true, wasOnRetryButton: false })).toBe(true);
    expect(shouldRefocusHelperInput({ activeInsidePanel: false, wasOnRetryButton: true })).toBe(true);
    expect(shouldRefocusHelperInput({ activeInsidePanel: true, wasOnRetryButton: true })).toBe(true);
    expect(shouldRefocusHelperInput({ activeInsidePanel: false, wasOnRetryButton: false })).toBe(false);
  });
});

describe("buildHelperPayloadMessages validated by server validateHelperMessages", () => {
  it("produces a valid server payload for a normal conversation", () => {
    const messages = buildHelperPayloadMessages([
      { role: "user", text: "How do I switch themes?" },
      { role: "assistant", text: "You can pick a theme from settings." },
      { role: "user", text: "Switch to light" },
    ]);
    expect(messages).toEqual([
      { role: "user", text: "How do I switch themes?" },
      { role: "assistant", text: "You can pick a theme from settings." },
      { role: "user", text: "Switch to light" },
    ]);
    expect(validateHelperMessages({ messages })).toEqual({ ok: true, messages });
  });

  it("drops a failed turn in the middle and produces a valid server payload", () => {
    const messages = buildHelperPayloadMessages([
      { role: "user", text: "How do I change theme?" },
      { role: "assistant", text: "Pick a theme below." },
      { role: "user", text: "Open Six view", failed: true },
      { role: "user", text: "Open Gainers" },
    ]);
    expect(messages).toEqual([
      { role: "user", text: "How do I change theme?" },
      { role: "assistant", text: "Pick a theme below." },
      { role: "user", text: "Open Gainers" },
    ]);
    expect(validateHelperMessages({ messages })).toEqual({ ok: true, messages });
  });

  it("produces a valid server payload at the maximum message count", () => {
    const turns = Array.from({ length: CHAT_HELPER_MAX_MESSAGES + 4 }, (_, index) => ({
      role: (index % 2 === 0 ? "assistant" : "user") as "user" | "assistant",
      text: `Message ${index + 1}`,
    }));
    const messages = buildHelperPayloadMessages(
      turns,
      CHAT_HELPER_MAX_MESSAGES,
      CHAT_HELPER_MAX_MESSAGE_LENGTH,
    );
    expect(messages).toHaveLength(CHAT_HELPER_MAX_MESSAGES);
    expect(messages[messages.length - 1].role).toBe("user");
    expect(validateHelperMessages({ messages })).toEqual({ ok: true, messages });
  });

  it("truncates over-length text to CHAT_HELPER_MAX_MESSAGE_LENGTH and passes server validation", () => {
    const messages = buildHelperPayloadMessages(
      [
        { role: "user", text: "a".repeat(CHAT_HELPER_MAX_MESSAGE_LENGTH + 150), failed: false },
        { role: "assistant", text: "b".repeat(CHAT_HELPER_MAX_MESSAGE_LENGTH + 50) },
        { role: "user", text: "c".repeat(CHAT_HELPER_MAX_MESSAGE_LENGTH + 200) },
      ],
      CHAT_HELPER_MAX_MESSAGES,
      CHAT_HELPER_MAX_MESSAGE_LENGTH,
    );
    expect(messages.every((m) => m.text.length === CHAT_HELPER_MAX_MESSAGE_LENGTH)).toBe(true);
    expect(validateHelperMessages({ messages })).toEqual({ ok: true, messages });
  });
});
