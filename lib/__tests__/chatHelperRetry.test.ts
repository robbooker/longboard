import { describe, expect, it } from "vitest";
import {
  buildHelperPayloadMessages,
  classifyHelperFailure,
  helperErrorTextFor,
  isHelperErrorRetryable,
} from "@/lib/chatHelperRetry";
import type { ChatHelperErrorCode } from "@/lib/chatHelperServer";

describe("isHelperErrorRetryable", () => {
  it("marks busy, unavailable, network, and unexpected http errors as retryable", () => {
    expect(isHelperErrorRetryable("busy")).toBe(true);
    expect(isHelperErrorRetryable("unavailable")).toBe(true);
    expect(isHelperErrorRetryable("network")).toBe(true);
    expect(isHelperErrorRetryable("http")).toBe(true);
    expect(isHelperErrorRetryable(undefined)).toBe(true);
    expect(isHelperErrorRetryable(null)).toBe(true);
    expect(isHelperErrorRetryable("unexpected_code")).toBe(true);
  });

  it("marks per-member limit and daily total cap as not retryable", () => {
    expect(isHelperErrorRetryable("limit")).toBe(false);
    expect(isHelperErrorRetryable("busy_today")).toBe(false);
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
  it("returns plain-English messages with no em dashes for every error code", () => {
    const cases: Array<[string | null | undefined, string]> = [
      ["busy", "The helper is busy right now. Please try again in a moment."],
      ["busy_today", "The Helper is very busy today. Please try again tomorrow."],
      ["limit", "You have reached the helper limit for now. Please try again later."],
      ["unavailable", "The helper is unavailable right now. Please try again later."],
      ["network", "The helper is unavailable right now. Please try again later."],
      ["http", "The helper is unavailable right now. Please try again later."],
      [undefined, "The helper is unavailable right now. Please try again later."],
      [null, "The helper is unavailable right now. Please try again later."],
    ];
    for (const [code, expected] of cases) {
      const text = helperErrorTextFor(code);
      expect(text).toBe(expected);
      expect(text).not.toContain("\u2014");
    }
  });
});

describe("classifyHelperFailure", () => {
  it("treats thrown network failures as retryable", () => {
    expect(classifyHelperFailure({ kind: "network" })).toEqual({
      code: "network",
      text: "The helper is unavailable right now. Please try again later.",
      retryable: true,
    });
  });

  it("classifies known server error codes with exact retryability", () => {
    expect(classifyHelperFailure({ kind: "response", status: 503, errorCode: "busy" })).toEqual({
      code: "busy",
      text: "The helper is busy right now. Please try again in a moment.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 503, errorCode: "unavailable" })).toEqual({
      code: "unavailable",
      text: "The helper is unavailable right now. Please try again later.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 429, errorCode: "limit" })).toEqual({
      code: "limit",
      text: "You have reached the helper limit for now. Please try again later.",
      retryable: false,
    });
    expect(classifyHelperFailure({ kind: "response", status: 429, errorCode: "busy_today" })).toEqual({
      code: "busy_today",
      text: "The Helper is very busy today. Please try again tomorrow.",
      retryable: false,
    });
  });

  it("treats unexpected non-JSON or 5xx responses without a known code as retryable", () => {
    expect(classifyHelperFailure({ kind: "response", status: 502 })).toEqual({
      code: "http",
      text: "The helper is unavailable right now. Please try again later.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 500, errorCode: null })).toEqual({
      code: "http",
      text: "The helper is unavailable right now. Please try again later.",
      retryable: true,
    });
    expect(classifyHelperFailure({ kind: "response", status: 504, errorCode: "gateway_timeout" })).toEqual({
      code: "http",
      text: "The helper is unavailable right now. Please try again later.",
      retryable: true,
    });
  });
});

describe("buildHelperPayloadMessages", () => {
  it("drops earlier failed attempts so failed turns are not sent in later history", () => {
    const payload = buildHelperPayloadMessages([
      { role: "user", text: "How do I change theme?" },
      { role: "assistant", text: "Pick a theme below." },
      { role: "user", text: "Open Six view", failed: true },
      { role: "user", text: "Open Gainers" },
    ]);
    expect(payload).toEqual([
      { role: "user", text: "How do I change theme?" },
      { role: "assistant", text: "Pick a theme below." },
      { role: "user", text: "Open Gainers" },
    ]);
  });

  it("keeps a retried turn once failed is cleared and enforces maxMessages and maxLength", () => {
    const turns = [
      { role: "user" as const, text: "First question", failed: false },
      { role: "assistant" as const, text: "First reply" },
      { role: "user" as const, text: "x".repeat(600) },
    ];
    const payload = buildHelperPayloadMessages(turns, 2, 10);
    expect(payload).toEqual([
      { role: "assistant", text: "First repl" },
      { role: "user", text: "xxxxxxxxxx" },
    ]);
  });
});
