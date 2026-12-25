import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { chatAccessNotice, CHAT_NO_ACCESS_BODY, CHAT_TROUBLE_BODY } from "@/lib/chatAccessNotice";
import { SEND_WAIT_NO_ANSWER, SEND_WAIT_OFFLINE, sendWaitText } from "@/lib/chatSendWaitText";
import { CHAT_TROUBLE_AFTER_MS, CHAT_TROUBLE_MAX_GAP_MS, CHAT_TROUBLE_MIN_FAILURES, CHAT_TROUBLE_NOTICE, createChatServiceTrouble } from "@/lib/chatServiceTrouble";
import { apiErrorText } from "@/lib/apiErrorText";
import { ChatUpdateCoordinator } from "@/lib/chatUpdateCoordinator";

const MEMBER_WORDS = [CHAT_TROUBLE_BODY, CHAT_NO_ACCESS_BODY, SEND_WAIT_NO_ANSWER, SEND_WAIT_OFFLINE, CHAT_TROUBLE_NOTICE, chatAccessNotice(503).title, chatAccessNotice(503, "reader").title];

describe("what a chat page says when the sign-in check does not let the member in", () => {
  it("says the trouble is ours when we could not check (503), and never blames the account", () => {
    expect(chatAccessNotice(503)).toEqual({
      title: "The chat is having trouble",
      body: "This is a problem on our side. Your account is fine. Please try again in a few minutes.",
      trouble: true,
    });
    expect(chatAccessNotice(503, "reader").title).toBe("The Reader is having trouble");
    expect(chatAccessNotice(503).body).not.toMatch(/could not be verified|support/i);
  });

  it("keeps the no-access wording for a real refusal", () => {
    for (const status of [403, 401, 500, 200])
      expect(chatAccessNotice(status)).toEqual({
        title: "Chat access unavailable",
        body: "Your account could not be verified. Please contact Rob Booker support.",
        trouble: false,
      });
    expect(chatAccessNotice(403, "reader").title).toBe("Reader unavailable");
  });

  it("is words only: every page still stops at the same check, and only 401 goes to the sign-in page", () => {
    for (const page of ["app/chat/page.tsx", "app/chat/dual/page.tsx", "app/chat/quad/page.tsx", "app/chat/six/page.tsx", "app/gainers/[date]/page.tsx", "app/reader/[bookId]/page.tsx", "app/runner-watch/[id]/page.tsx"]) {
      const source = readFileSync(page, "utf8");
      const refused = source.slice(source.indexOf("if (!auth.ok) {"));
      expect(source.indexOf("if (!auth.ok) {"), page).toBeGreaterThan(-1);
      // Inside the refusal: the sign-in redirect for 401, then the notice is returned. Nothing else.
      expect(refused, page).toMatch(/^if \(!auth\.ok\) \{\s*(\/\/[^\n]*\n\s*)*if \(auth\.status === 401\)\s*redirect\(/);
      expect(refused, page).toMatch(/const notice = chatAccessNotice\(auth\.status(, "reader")?\);\s*return /);
      expect(source, page).not.toContain("Your account could not be verified");
    }
  });
});

describe("the line under a message that is waiting to send", () => {
  it("names the connection only when the browser has none", () => {
    expect(sendWaitText(true)).toBe("Waiting for connection. It will send when you’re back online.");
    expect(sendWaitText(false)).toBe("Waiting to send. Your message is saved and will go by itself when the chat answers.");
    expect(sendWaitText(false)).not.toMatch(/connection|online/i);
  });

  it("is the one wording rooms and DMs both show", () => {
    for (const file of ["components/chat/RoomMessageRow.tsx", "components/chat/DirectInbox.tsx"]) {
      const source = readFileSync(file, "utf8");
      expect(source, file).toContain("<SendWaitText />");
      expect(source, file).not.toContain("Waiting for connection. It will send");
    }
  });
});

describe("member-facing outage wording", () => {
  it("uses plain punctuation and does not call anything live", () => {
    for (const words of MEMBER_WORDS) {
      expect(words).not.toMatch(/[—–]/);
      expect(words).not.toMatch(/\blive\b/i);
    }
  });
});

describe("the chat-is-having-trouble notice", () => {
  it("stays quiet for a few failures, or for a short spell", () => {
    let at = 0;
    const trouble = createChatServiceTrouble({ now: () => at });
    for (let i = 0; i < CHAT_TROUBLE_MIN_FAILURES + 5; i++) {
      trouble.record(false);
      at += 2_000;
    }
    // 8 failures in 14 seconds: many, but not for long enough.
    expect(trouble.current()).toBe(false);
    const slow = createChatServiceTrouble({ now: () => at });
    slow.record(false);
    at += CHAT_TROUBLE_AFTER_MS + 5_000;
    slow.record(false);
    // Long enough, but only two.
    expect(slow.current()).toBe(false);
  });

  it("starts again when failures are far apart: an old one and two quick ones do not add up", () => {
    let at = 0;
    const trouble = createChatServiceTrouble({ now: () => at });
    trouble.record(false);
    at += CHAT_TROUBLE_MAX_GAP_MS + 1;
    trouble.record(false);
    at += 1_000;
    trouble.record(false);
    expect(trouble.current()).toBe(false);
    at += 1_000;
    trouble.record(false);
    // Four in all, three of them close together, but those three span two seconds.
    expect(trouble.current()).toBe(false);
    // Kept up from here, with no long gap, it does show.
    for (let i = 0; i < 3; i++) {
      at += 20_000;
      trouble.record(false);
    }
    expect(trouble.current()).toBe(true);
    // A gap while showing: the next failure is a fresh start, and the notice goes.
    at += CHAT_TROUBLE_MAX_GAP_MS + 1;
    trouble.record(false);
    expect(trouble.current()).toBe(false);
  });

  it("starts again when the tab comes back into view", () => {
    let at = 0;
    const trouble = createChatServiceTrouble({ now: () => at });
    const seen: boolean[] = [];
    trouble.subscribe(() => seen.push(trouble.current()));
    trouble.record(false);
    at += 50_000;
    trouble.record(false);
    trouble.reset();
    at += 1_000;
    trouble.record(false);
    at += 1_000;
    trouble.record(false);
    at += 1_000;
    trouble.record(false);
    expect(trouble.current()).toBe(false);
    expect(seen).toEqual([]);
    at += CHAT_TROUBLE_AFTER_MS;
    trouble.record(false);
    expect(trouble.current()).toBe(true);
    trouble.reset();
    expect(trouble.current()).toBe(false);
    expect(seen).toEqual([true, false]);
    const provider = readFileSync("components/chat/ChatUpdates.tsx", "utf8");
    expect(provider).toMatch(/if \(!document\.hidden\) trouble\.reset\(\);\s*\};\s*document\.addEventListener\("visibilitychange", shown\);/);
  });

  it("shows once reads have failed in a row for long enough, and clears on the first good read", () => {
    let at = 1_000;
    const trouble = createChatServiceTrouble({ now: () => at });
    const seen: boolean[] = [];
    const stop = trouble.subscribe(() => seen.push(trouble.current()));
    trouble.record(false);
    at += 15_000;
    trouble.record(false);
    at += 15_000;
    trouble.record(false);
    expect(trouble.current()).toBe(false);
    at += 15_000;
    trouble.record(false);
    expect(trouble.current()).toBe(true);
    at += 15_000;
    trouble.record(false);
    trouble.record(true);
    expect(trouble.current()).toBe(false);
    expect(seen).toEqual([true, false]);
    // A good read in the middle starts the count again.
    trouble.record(false);
    at += CHAT_TROUBLE_AFTER_MS;
    trouble.record(true);
    trouble.record(false);
    trouble.record(false);
    trouble.record(false);
    expect(trouble.current()).toBe(false);
    stop();
    at += CHAT_TROUBLE_AFTER_MS;
    trouble.record(false);
    expect(trouble.current()).toBe(true);
    expect(seen).toEqual([true, false]);
    expect(CHAT_TROUBLE_AFTER_MS).toBeLessThan(CHAT_TROUBLE_MAX_GAP_MS);
  });
});

describe("background reads report how they went", () => {
  const coordinators: ChatUpdateCoordinator[] = [];
  const reply = (paths: string[]) => Response.json({ results: paths.map((path) => ({ path, status: 200, data: {} })) });
  function setup(transport: (url: unknown, init?: RequestInit) => Promise<Response>) {
    const batch = vi.fn();
    const unauthorized = vi.fn();
    const c = new ChatUpdateCoordinator({ fetch: transport as typeof fetch, active: () => true, now: () => Date.now(), batch, unauthorized });
    coordinators.push(c);
    c.start();
    return { c, batch, unauthorized };
  }
  const read = async (c: ChatUpdateCoordinator) => {
    const pending = c.read("/api/chat/activity").then(
      (response) => response.status,
      (error: Error) => error.name,
    );
    await vi.advanceTimersByTimeAsync(25);
    return pending;
  };
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
  });
  afterEach(() => {
    coordinators.forEach((c) => c.stop());
    coordinators.length = 0;
    vi.useRealTimers();
  });

  it("a good answer counts as good", async () => {
    const { c, batch } = setup(async (_url, init) => reply(JSON.parse(init!.body as string).paths));
    expect(await read(c)).toBe(200);
    expect(batch.mock.calls).toEqual([[true]]);
  });

  it("a 5xx answer counts as failed, readable or not", async () => {
    const down = setup(async () => Response.json({ error: "chat_unavailable" }, { status: 503 }));
    expect(await read(down.c)).toBe(503);
    expect(down.batch.mock.calls).toEqual([[false]]);
    const page = setup(async () => new Response("<html>Bad gateway</html>", { status: 502 }));
    expect(await read(page.c)).toBe("ChatReadUnavailable");
    expect(page.batch.mock.calls).toEqual([[false]]);
  });

  it("no answer at all, or a page that is not the chat's, is not counted: it may be the member's own connection", async () => {
    // Dead Wi-Fi with the browser still saying it is online.
    const dead = setup(async () => {
      throw new TypeError("Failed to fetch");
    });
    expect(await read(dead.c)).toBe("ChatReadUnavailable");
    expect(dead.batch).not.toHaveBeenCalled();
    // A hotel or airport sign-in page answering 200 in place of the chat.
    const portal = setup(async () => new Response("<html>Sign in to Wi-Fi</html>", { status: 200 }));
    expect(await read(portal.c)).toBe("ChatReadUnavailable");
    expect(portal.batch).not.toHaveBeenCalled();
  });

  it("a request that hangs until its 15 second limit is not counted either, and fails as before", async () => {
    const { c, batch } = setup((_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const pending = c.read("/api/chat/activity").catch(() => "failed");
    await vi.advanceTimersByTimeAsync(14_000);
    expect(batch).not.toHaveBeenCalled();
    await vi.advanceTimersByTimeAsync(1_500);
    expect(await pending).toBe("failed");
    expect(batch).not.toHaveBeenCalled();
  });

  it("signed out, not allowed and slow-down answers are real answers: not counted, and handled as before", async () => {
    for (const status of [401, 403, 429]) {
      const { c, batch, unauthorized } = setup(async () => Response.json({ error: "x" }, { status }));
      expect(await read(c)).toBe(status);
      expect(batch).not.toHaveBeenCalled();
      expect(unauthorized).toHaveBeenCalledTimes(status === 429 ? 0 : 1);
    }
  });

  it("a read cancelled because the chat was closed is not counted", async () => {
    const { c, batch } = setup((_url, init) => new Promise((_resolve, reject) => init!.signal!.addEventListener("abort", () => reject(new DOMException("aborted", "AbortError")))));
    const pending = c.read("/api/chat/activity").catch(() => "cancelled");
    await vi.advanceTimersByTimeAsync(25);
    c.stop();
    await vi.advanceTimersByTimeAsync(25);
    expect(await pending).toBe("cancelled");
    expect(batch).not.toHaveBeenCalled();
  });
});

describe("the old order pages show words, not a code, when sign-in could not be checked", () => {
  it("shows the plain sentence for that one answer and the error as before for every other", () => {
    const message = "Sign-in is having trouble. This is a problem on our side. Your account is fine. Please try again in a few minutes.";
    expect(apiErrorText({ error: "sign_in_unavailable", message })).toBe(message);
    expect(apiErrorText({ error: "sign_in_unavailable" })).toBe("sign_in_unavailable");
    expect(apiErrorText({ error: "Order rejected", message: "other words" })).toBe("Order rejected");
    expect(new Error(apiErrorText({ error: "unauthorized" })).message).toBe(new Error("unauthorized").message);
    for (const page of ["app/alpaca/page.tsx", "app/tradezero/page.tsx"]) {
      const source = readFileSync(page, "utf8");
      expect(source, page).not.toMatch(/throw new Error\((acctData|data)\.error\)/);
      expect(source, page).toContain("throw new Error(apiErrorText(");
    }
  });
});
