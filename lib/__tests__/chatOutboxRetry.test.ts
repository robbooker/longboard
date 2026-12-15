import { describe, expect, it } from "vitest";
import {
  MAX_RETRY_AFTER_MS,
  RETRY_DELAYS_MS,
  canRetryNow,
  classifySendFailure,
  isTemporaryHttpStatus,
  isTimeoutError,
  nextRetryDelayMs,
  parseRetryAfterMs,
  retryDelayForFailureMs,
  SIGNED_OUT_REASON,
  UNSURE_ATTEMPT_LIMIT,
  unreadableAnswerError,
  withSendTimeout,
} from "@/lib/chatOutboxRetry";
import { DM_UNRECOGNISED_ERROR } from "@/lib/chatDirectMessages";

describe("nextRetryDelayMs", () => {
  it("follows the 3s, 8s, 20s, 45s, 60s schedule with zero jitter", () => {
    const zero = () => 0;
    expect(nextRetryDelayMs(0, zero)).toBe(3_000);
    expect(nextRetryDelayMs(1, zero)).toBe(8_000);
    expect(nextRetryDelayMs(2, zero)).toBe(20_000);
    expect(nextRetryDelayMs(3, zero)).toBe(45_000);
    expect(nextRetryDelayMs(4, zero)).toBe(60_000);
    expect(nextRetryDelayMs(5, zero)).toBe(60_000);
    expect(nextRetryDelayMs(20, zero)).toBe(60_000);
  });

  it("adds up to 20% jitter at every step and stays within [base, base * 1.2]", () => {
    for (let attempt = 0; attempt < RETRY_DELAYS_MS.length + 3; attempt++) {
      const base = RETRY_DELAYS_MS[Math.min(attempt, RETRY_DELAYS_MS.length - 1)];
      expect(nextRetryDelayMs(attempt, () => 0)).toBe(base);
      expect(nextRetryDelayMs(attempt, () => 0.5)).toBe(Math.round(base * 1.1));
      expect(nextRetryDelayMs(attempt, () => 1)).toBe(Math.round(base * 1.2));
      for (const r of [-0.5, 0, 0.25, 0.75, 0.999, 1, 2]) {
        const delay = nextRetryDelayMs(attempt, () => r);
        expect(delay).toBeGreaterThanOrEqual(base);
        expect(delay).toBeLessThanOrEqual(Math.round(base * 1.2));
      }
    }
  });

  it("clamps negative and non-finite attempts to step 0", () => {
    expect(nextRetryDelayMs(-3, () => 0)).toBe(3_000);
    expect(nextRetryDelayMs(Number.NaN, () => 0)).toBe(3_000);
    expect(nextRetryDelayMs(Number.POSITIVE_INFINITY, () => 0)).toBe(3_000);
  });
});

describe("canRetryNow", () => {
  it("checks all 8 combinations of online, hidden, and inFlight", () => {
    const cases: Array<[{ online: boolean; hidden: boolean; inFlight: boolean }, boolean]> = [
      [{ online: true, hidden: false, inFlight: false }, true],
      [{ online: true, hidden: false, inFlight: true }, false],
      [{ online: true, hidden: true, inFlight: false }, false],
      [{ online: true, hidden: true, inFlight: true }, false],
      [{ online: false, hidden: false, inFlight: false }, false],
      [{ online: false, hidden: false, inFlight: true }, false],
      [{ online: false, hidden: true, inFlight: false }, false],
      [{ online: false, hidden: true, inFlight: true }, false],
    ];
    for (const [input, expected] of cases) {
      expect(canRetryNow(input)).toBe(expected);
    }
  });
});

describe("parseRetryAfterMs", () => {
  const NOW = Date.parse("2026-10-15T12:00:00Z");

  it("parses delay-seconds and caps at 120s", () => {
    expect(parseRetryAfterMs("0", NOW)).toBe(0);
    expect(parseRetryAfterMs("5", NOW)).toBe(5_000);
    expect(parseRetryAfterMs(" 42 ", NOW)).toBe(42_000);
    expect(parseRetryAfterMs("120", NOW)).toBe(120_000);
    expect(parseRetryAfterMs("121", NOW)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs("9999", NOW)).toBe(MAX_RETRY_AFTER_MS);
  });

  it("parses HTTP-date values, clamps past dates to 0, and caps future dates at 120s", () => {
    expect(parseRetryAfterMs("Thu, 15 Oct 2026 12:00:15 GMT", NOW)).toBe(15_000);
    expect(parseRetryAfterMs("Thu, 15 Oct 2026 12:05:00 GMT", NOW)).toBe(MAX_RETRY_AFTER_MS);
    expect(parseRetryAfterMs("Thu, 15 Oct 2026 11:59:00 GMT", NOW)).toBe(0);
  });

  it("returns null for absent or invalid headers", () => {
    expect(parseRetryAfterMs(null, NOW)).toBeNull();
    expect(parseRetryAfterMs(undefined, NOW)).toBeNull();
    expect(parseRetryAfterMs("", NOW)).toBeNull();
    expect(parseRetryAfterMs("   ", NOW)).toBeNull();
    expect(parseRetryAfterMs("-5", NOW)).toBeNull();
    expect(parseRetryAfterMs("not-a-date", NOW)).toBeNull();
  });
});

describe("temporary vs permanent failure classification", () => {
  const NOW = Date.parse("2026-10-15T12:00:00Z");

  it("classifies temporary HTTP status codes (408, 425, 429, 500-599)", () => {
    const temporaryStatuses = [408, 425, 429, 500, 502, 503, 504, 520, 599];
    for (const status of temporaryStatuses) {
      expect(isTemporaryHttpStatus(status)).toBe(true);
      const result = classifySendFailure(Object.assign(new Error(`HTTP ${status}`), { status }), {
        online: true,
        now: NOW,
      });
      expect(result.kind).toBe("temporary");
      expect(result.status).toBe(status);
      expect(result.authRequired).toBe(false);
    }
  });

  it("classifies refusals (other 4xx) as permanent", () => {
    const permanentStatuses = [400, 403, 404, 405, 409, 410, 413, 422];
    for (const status of permanentStatuses) {
      expect(isTemporaryHttpStatus(status)).toBe(false);
      const result = classifySendFailure(Object.assign(new Error("Server refused"), { status }), {
        online: true,
        now: NOW,
      });
      expect(result.kind).toBe("permanent");
      expect(result.status).toBe(status);
      expect(result.authRequired).toBe(false);
      expect(result.retryAfterMs).toBeNull();
    }
  });

  it("a 403 or 404 that is not the chat's own answer (a firewall page, a deploy glitch) waits", () => {
    for (const status of [400, 403, 404, 409]) {
      const page = classifySendFailure(
        Object.assign(new Error("The chat service did not respond. Try again."), { status, appError: false }),
        { online: true },
      );
      expect(page.kind).toBe("temporary");
      expect(page.unsure).toBeUndefined();
      const own = classifySendFailure(
        Object.assign(new Error("Booker Stock Club is a read-only channel."), { status, appError: true }),
        { online: true },
      );
      expect(own.kind).toBe("permanent");
      expect(own.unsure).toBeUndefined();
    }
    // Only the DM route's catch-all is "unsure" (it stops after ten in a row); a page in front of
    // the chat is waited out for as long as the message is kept.
    expect(classifySendFailure(Object.assign(new Error(DM_UNRECOGNISED_ERROR), { status: 409 })).unsure).toBe(true);
    // A real outage is not: it is retried for as long as the message is kept.
    expect(classifySendFailure(Object.assign(new Error("x"), { status: 503, appError: false })).unsure).toBeUndefined();
    expect(UNSURE_ATTEMPT_LIMIT).toBe(10);
  });

  it("signed out (401) is its own kind: never permanent, never retried by the timer", () => {
    for (const message of ["unauthenticated", "invalid_token", "The chat service did not respond. Try again.", ""]) {
      const result = classifySendFailure(Object.assign(new Error(message), { status: 401 }), { online: true });
      expect(result.kind).toBe("auth");
      expect(result.authRequired).toBe(true);
      expect(result.reason).toBe(SIGNED_OUT_REASON);
    }
    expect(SIGNED_OUT_REASON).toBe("Sign in again to send.");
  });

  it("a paused room (423) and the DM route's catch-all 409 keep the message waiting", () => {
    expect(isTemporaryHttpStatus(423)).toBe(true);
    const paused = classifySendFailure(
      Object.assign(new Error("Chat is temporarily paused. History remains available below."), {
        status: 423,
        code: "chat_paused",
      }),
      { online: true },
    );
    expect(paused.kind).toBe("temporary");

    const catchAll = classifySendFailure(Object.assign(new Error(DM_UNRECOGNISED_ERROR), { status: 409 }), {
      online: true,
    });
    expect(catchAll.kind).toBe("temporary");
    // A 409 the DM route can name is a refusal.
    const named = classifySendFailure(
      Object.assign(new Error("Messaging is unavailable for this conversation."), { status: 409 }),
      { online: true },
    );
    expect(named.kind).toBe("permanent");
    expect(named.reason).toBe("Messaging is unavailable for this conversation.");
  });

  it("a client id the server already holds with other content means the original was delivered", () => {
    const room = classifySendFailure(
      Object.assign(new Error("The chat service did not respond. Try again."), { status: 409, code: "send_conflict" }),
      { online: true },
    );
    expect(room.kind).toBe("delivered");
    const dm = classifySendFailure(Object.assign(new Error("invalid_client_id"), { status: 409 }), { online: true });
    expect(dm.kind).toBe("delivered");
    // A malformed client id (400) is a refusal, not a delivery.
    const malformed = classifySendFailure(Object.assign(new Error("invalid_client_id"), { status: 400 }), {
      online: true,
    });
    expect(malformed.kind).toBe("permanent");
    expect(malformed.reason).toBe("This message could not be sent.");
  });

  it("an OK answer that is not the chat's JSON: sign-in page counts as signed out, anything else waits", () => {
    const signIn = classifySendFailure(
      unreadableAnswerError({ redirected: true, url: "https://example.test/login?next=%2Fchat" }),
      { online: true },
    );
    expect(signIn.kind).toBe("auth");
    const proxy = classifySendFailure(unreadableAnswerError({ redirected: false, url: "https://example.test/api/chat" }), {
      online: true,
    });
    expect(proxy.kind).toBe("temporary");
    const portal = classifySendFailure(
      unreadableAnswerError({ redirected: true, url: "https://portal.example/welcome" }),
      { online: true },
    );
    expect(portal.kind).toBe("temporary");
  });

  it("gives up a send that has no answer in time, as a temporary failure", async () => {
    let aborted = false;
    const hung = withSendTimeout(
      (signal) =>
        new Promise<never>((_resolve, reject) => {
          signal.addEventListener("abort", () => {
            aborted = true;
            reject(new DOMException("The operation was aborted.", "AbortError"));
          });
        }),
      20,
    );
    const error = await hung.catch((caught: unknown) => caught);
    expect(aborted).toBe(true);
    expect((error as Error).name).toBe("TimeoutError");
    expect(classifySendFailure(error, { online: true }).kind).toBe("temporary");
    // An answer in time passes through, and its own failure is not turned into a timeout.
    await expect(withSendTimeout(async () => "ok", 1_000)).resolves.toBe("ok");
    const refused = Object.assign(new Error("refused"), { status: 403 });
    await expect(withSendTimeout(async () => Promise.reject(refused), 1_000)).rejects.toBe(refused);
  });

  it("classifies network errors, timeouts and anything it cannot read as a refusal as temporary", () => {
    expect(classifySendFailure(new TypeError("Failed to fetch"), { online: true }).kind).toBe("temporary");
    expect(classifySendFailure(new Error("anything"), { online: false }).kind).toBe("temporary");

    const abortErr = Object.assign(new Error("The operation was aborted"), { name: "AbortError" });
    const timeoutErr = Object.assign(new Error("signal timed out"), { name: "TimeoutError" });
    const timedOutMsg = new Error("Request timed out");
    expect(isTimeoutError(abortErr)).toBe(true);
    expect(isTimeoutError(timeoutErr)).toBe(true);
    expect(isTimeoutError(timedOutMsg)).toBe(true);
    expect(classifySendFailure(abortErr, { online: true }).kind).toBe("temporary");
    expect(classifySendFailure(timeoutErr, { online: true }).kind).toBe("temporary");
    expect(classifySendFailure(timedOutMsg, { online: true }).kind).toBe("temporary");

    // When unsure, keep the message: an error with no status is never treated as a refusal.
    const unknown = classifySendFailure(new Error("That message was not sent."), { online: true });
    expect(unknown.kind).toBe("temporary");
    expect(unknown.authRequired).toBe(false);
  });

  it("uses Retry-After on 429 (capped at 120s) and falls back to backoff when absent", () => {
    const rateLimited = classifySendFailure(
      Object.assign(new Error("Slow down"), { status: 429, retryAfter: "17" }),
      { online: true, now: NOW },
    );
    expect(rateLimited.kind).toBe("temporary");
    expect(rateLimited.retryAfterMs).toBe(17_000);
    expect(retryDelayForFailureMs(0, rateLimited, () => 0)).toBe(17_000);

    const hugeRetryAfter = classifySendFailure(
      Object.assign(new Error("Slow down"), { status: 429, retryAfter: "600" }),
      { online: true, now: NOW },
    );
    expect(hugeRetryAfter.retryAfterMs).toBe(120_000);
    expect(retryDelayForFailureMs(0, hugeRetryAfter, () => 0)).toBe(120_000);

    const noHeader = classifySendFailure(Object.assign(new Error("Slow down"), { status: 429 }), {
      online: true,
      now: NOW,
    });
    expect(noHeader.retryAfterMs).toBeNull();
    expect(retryDelayForFailureMs(1, noHeader, () => 0)).toBe(8_000);

    // Retry-After is ignored for non-429 temporary failures (e.g. 503 uses standard backoff).
    const unavailable = classifySendFailure(
      Object.assign(new Error("Busy"), { status: 503, retryAfter: "30" }),
      { online: true, now: NOW },
    );
    expect(unavailable.retryAfterMs).toBeNull();
    expect(retryDelayForFailureMs(0, unavailable, () => 0)).toBe(3_000);
  });

  it("provides plain-English reasons for signed-out (401) and raw server error codes", () => {
    const authGeneric = classifySendFailure(
      Object.assign(new Error("The chat service did not respond. Try again."), { status: 401 }),
      { online: true },
    );
    expect(authGeneric.authRequired).toBe(true);
    expect(authGeneric.reason).toBe("Sign in again to send.");

    const rawCode = classifySendFailure(Object.assign(new Error("room_forbidden"), { status: 403 }), {
      online: true,
    });
    expect(rawCode.reason).toBe("You are not allowed to post in this room.");

    const plainServer = classifySendFailure(
      Object.assign(new Error("Booker Stock Club is a read-only channel."), { status: 403 }),
      { online: true },
    );
    expect(plainServer.reason).toBe("Booker Stock Club is a read-only channel.");
  });
});
