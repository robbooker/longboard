import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({
  auth: vi.fn(),
  admin: vi.fn(),
  rpc: vi.fn(),
  supabaseServer: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: mock.admin,
  requestOriginAllowed: (req: NextRequest) =>
    !req.headers.get("origin") || req.headers.get("origin") === "https://longboard.test",
}));
vi.mock("@/lib/supabase/server", () => ({
  createClient: mock.supabaseServer,
}));

import {
  CHAT_USAGE_FIXED_FEATURES,
  CHAT_USAGE_RATE_LIMIT_KEYS,
  CHAT_USAGE_RATE_LIMIT_WINDOW_MS,
  ChatUsageRateLimit,
  centralUsageDay,
  centralUsageWindow,
  chatUsageFeatureLabel,
  featureKeyForChatPage,
  filterValidUsageFeatures,
  parseChatUsageBody,
  shapeDbFeatureTotals,
  shapeDbRoomTotals,
  shapeDbWebinarTotals,
} from "@/lib/chatUsageKeys";
import { createChatUsageTracker } from "@/lib/chatUsage";
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";

const lbMember: ChatEntitlements = {
  longboard: true,
  boardroom: true,
  shortscout: false,
  admin: false,
};

const ssMember: ChatEntitlements = {
  longboard: false,
  boardroom: false,
  shortscout: true,
  admin: false,
};

const adminAccess: ChatEntitlements = {
  longboard: true,
  boardroom: true,
  shortscout: true,
  admin: true,
};

describe("NEON-595 key validation & page mapping", () => {
  it("fixed list has 20..45 keys, all lower-case valid format", () => {
    expect(CHAT_USAGE_FIXED_FEATURES.length).toBeGreaterThanOrEqual(20);
    expect(CHAT_USAGE_FIXED_FEATURES.length).toBeLessThanOrEqual(45);
    for (const entry of CHAT_USAGE_FIXED_FEATURES) {
      expect(entry.key).toMatch(/^(device:(phone|desktop)|[a-z0-9-]{2,40})$/);
      expect(entry.label.length).toBeGreaterThan(0);
    }
  });

  it("parses valid batches of 1..10 strings and rejects bad shapes or extra keys", () => {
    expect(parseChatUsageBody(JSON.stringify({ features: ["search", "room:main"] }))).toEqual([
      "search",
      "room:main",
    ]);
    expect(parseChatUsageBody(JSON.stringify({ features: [] }))).toBeNull();
    expect(
      parseChatUsageBody(JSON.stringify({ features: Array.from({ length: 11 }, () => "search") })),
    ).toBeNull();
    expect(parseChatUsageBody(JSON.stringify({ features: ["search"], url: "https://x" }))).toBeNull();
    expect(parseChatUsageBody("not json")).toBeNull();
  });

  it("accepts fixed keys and accessible rooms, drops unknown keys and forbidden rooms silently", () => {
    const valid = filterValidUsageFeatures(
      [
        "gainer-balloons",
        "room:main",
        "room:shortscout", // lbMember cannot open shortscout
        "room:admins", // non-admin cannot open admins
        "room:not-a-real-room",
        "unknown-key",
        "UPPERCASE",
        "room:main", // duplicate
        "device:phone",
      ],
      (room) => canAccessChatRoom(lbMember, room),
    );
    expect(valid).toEqual(["gainer-balloons", "room:main", "device:phone"]);

    const ssValid = filterValidUsageFeatures(
      ["room:main", "room:shortscout", "room:ai-insights"],
      (room) => canAccessChatRoom(ssMember, room),
    );
    expect(ssValid).toEqual(["room:shortscout", "room:ai-insights"]);

    const adminValid = filterValidUsageFeatures(
      ["room:admins", "room:main"],
      (room) => canAccessChatRoom(adminAccess, room),
    );
    expect(adminValid).toEqual(["room:admins", "room:main"]);
  });

  it("maps sidebar pages and apps to fixed keys and returns plain labels", () => {
    expect(featureKeyForChatPage("balloons", null)).toBe("gainer-balloons");
    expect(featureKeyForChatPage("gainers-table", null)).toBe("gainers-table");
    expect(featureKeyForChatPage("faq", null)).toBe("faq");
    expect(featureKeyForChatPage("reader", null)).toBe("reader");
    expect(featureKeyForChatPage("new", null)).toBeNull();
    expect(featureKeyForChatPage("p1", { slug: "market-dashboard", kind: "embed" })).toBe("market-dashboard");
    expect(featureKeyForChatPage("p2", { slug: "trader-links", kind: "links" })).toBe("trader-links");
    expect(featureKeyForChatPage("p3", { slug: "my-links", kind: "my-links" })).toBe("my-links");
    expect(featureKeyForChatPage("p4", { slug: "booker-tube", kind: "video-picks" })).toBe("booker-tube");
    expect(featureKeyForChatPage("p5", { slug: "calendar-of-events", kind: "webinar-calendar" })).toBe(
      "calendar-of-events",
    );
    expect(featureKeyForChatPage("p6", { slug: "custom-wiki", kind: "links" })).toBe("custom-page");

    expect(chatUsageFeatureLabel("room:main")).toBe("LB chat");
    expect(chatUsageFeatureLabel("gainer-balloons")).toBe("Gainer Balloons");
    expect(chatUsageFeatureLabel("six-layout")).toBe("Six layout");
  });
});

describe("NEON-595 Central-day boundary", () => {
  it("rolls over at US Central midnight in CST (winter) and CDT (summer)", () => {
    // Winter (CST = UTC-6): 2026-12-03 05:59 UTC is still 2026-12-02 23:59 Central
    expect(centralUsageDay(new Date("2026-12-03T05:59:59Z"))).toBe("2026-12-02");
    expect(centralUsageDay(new Date("2026-12-03T06:00:00Z"))).toBe("2026-12-03");

    // Summer (CDT = UTC-5): 2026-07-15 04:59 UTC is still 2026-07-14 23:59 Central
    expect(centralUsageDay(new Date("2026-07-15T04:59:59Z"))).toBe("2026-07-14");
    expect(centralUsageDay(new Date("2026-07-15T05:00:00Z"))).toBe("2026-07-15");
  });

  it("computes inclusive 7-day and 30-day windows", () => {
    const now = new Date("2026-12-15T18:00:00Z"); // 2026-12-15 12:00 CST
    const w7 = centralUsageWindow(7, now);
    expect(w7.endDay).toBe("2026-12-15");
    expect(w7.startDay).toBe("2026-12-09");
    expect(w7.startUtc.toISOString()).toBe("2026-12-09T06:00:00.000Z");

    const w30 = centralUsageWindow(30, now);
    expect(w30.endDay).toBe("2026-12-15");
    expect(w30.startDay).toBe("2026-11-16");
  });
});

describe("NEON-595 client tracker (lib/chatUsage.ts)", () => {
  it("merges repeats inside one batch, batches for 5 seconds, and leaves counting to the database", async () => {
    let scheduledFn: (() => void) | null = null;
    const beacons: Array<{ url: string; body: string }> = [];
    const tracker = createChatUsageTracker({
      isHidden: () => false,
      setTimer: (fn) => {
        scheduledFn = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      sendBeacon: (url, data) => {
        beacons.push({ url, body: typeof data === "string" ? data : "" });
        if (data instanceof Blob) {
          void data.text().then((t) => {
            beacons[beacons.length - 1].body = t;
          });
        }
        return true;
      },
    });

    tracker.note("room:main");
    tracker.note("room:main"); // same batch -> sent once
    tracker.note("search");
    expect(beacons).toHaveLength(0); // still batched
    expect(scheduledFn).not.toBeNull();

    scheduledFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(beacons).toHaveLength(1);
    expect(beacons[0].url).toBe("/api/chat/usage");
    expect(JSON.parse(beacons[0].body)).toEqual({ features: ["room:main", "search"] });

    // The browser keeps no half-hour memory: a reopen one minute later is sent again, and the
    // database decides whether it counts. (This is what lets a failed send be retried.)
    expect(scheduledFn).toBeNull();
    tracker.note("room:main");
    expect(scheduledFn).not.toBeNull();
    scheduledFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(beacons).toHaveLength(2);
    expect(JSON.parse(beacons[1].body)).toEqual({ features: ["room:main"] });
  });

  it("a failed send does not stop the same page from trying again a minute later", async () => {
    let scheduledFn: (() => void) | null = null;
    let sends = 0;
    const tracker = createChatUsageTracker({
      isHidden: () => false,
      setTimer: (fn) => {
        scheduledFn = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      sendBeacon: () => {
        sends += 1;
        return false; // the browser refused to queue it
      },
      fetch: async () => {
        throw new Error("offline");
      },
    });
    tracker.note("calendar-of-events");
    scheduledFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(sends).toBe(1);

    tracker.note("calendar-of-events"); // the member opens it again
    expect(scheduledFn).not.toBeNull();
    scheduledFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(sends).toBe(2);
  });

  it("never reads or writes localStorage across notes, visibility changes, flushes, or reloads", () => {
    const getItem = vi.fn(() => null);
    const setItem = vi.fn();
    const removeItem = vi.fn();
    const clear = vi.fn();
    const fakeStorage = { getItem, setItem, removeItem, clear } as unknown as Storage;

    const prevGlobalStorage = Object.getOwnPropertyDescriptor(globalThis, "localStorage");
    const prevWindow = Object.getOwnPropertyDescriptor(globalThis, "window");
    Object.defineProperty(globalThis, "localStorage", { value: fakeStorage, configurable: true });
    Object.defineProperty(globalThis, "window", {
      value: { localStorage: fakeStorage },
      configurable: true,
    });

    try {
      let hidden = false;
      const tracker1 = createChatUsageTracker({
        isHidden: () => hidden,
        sendBeacon: () => true,
        setTimer: (fn) => {
          fn();
          return 1 as unknown as ReturnType<typeof setTimeout>;
        },
      });
      tracker1.note("room:main");
      tracker1.note("search");
      hidden = true;
      tracker1.note("faq");
      tracker1.flush();
      hidden = false;
      tracker1.onVisible();
      tracker1.reset();

      // Fresh tracker (simulating another page load) also never touches storage.
      const tracker2 = createChatUsageTracker({
        isHidden: () => false,
        sendBeacon: () => true,
        setTimer: (fn) => {
          fn();
          return 1 as unknown as ReturnType<typeof setTimeout>;
        },
      });
      tracker2.note("room:main");

      expect(getItem).not.toHaveBeenCalled();
      expect(setItem).not.toHaveBeenCalled();
      expect(removeItem).not.toHaveBeenCalled();
      expect(clear).not.toHaveBeenCalled();
    } finally {
      if (prevGlobalStorage) Object.defineProperty(globalThis, "localStorage", prevGlobalStorage);
      else Reflect.deleteProperty(globalThis, "localStorage");
      if (prevWindow) Object.defineProperty(globalThis, "window", prevWindow);
      else Reflect.deleteProperty(globalThis, "window");
    }
  });

  it("flushes keys noted while visible immediately once when the tab hides", async () => {
    let hidden = false;
    let scheduledFn: (() => void) | null = null;
    const beacons: string[] = [];
    const tracker = createChatUsageTracker({
      isHidden: () => hidden,
      setTimer: (fn) => {
        scheduledFn = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      sendBeacon: (_url, data) => {
        if (typeof data === "string") beacons.push(data);
        else if (data instanceof Blob) void data.text().then((t) => beacons.push(t));
        return true;
      },
    });

    // Noted while visible -> sits in the 5-second batch.
    tracker.note("room:main");
    tracker.note("gainer-balloons");
    expect(scheduledFn).not.toBeNull();
    expect(beacons).toHaveLength(0);

    // Tab hides before 5s -> visibilitychange/pagehide calls flush() -> sent immediately once.
    hidden = true;
    tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(scheduledFn).toBeNull();
    expect(beacons).toHaveLength(1);
    expect(JSON.parse(beacons[0])).toEqual({ features: ["room:main", "gainer-balloons"] });

    // A second flush (e.g. pagehide after visibilitychange) does not double-send.
    tracker.flush();
    await new Promise((r) => setTimeout(r, 10));
    expect(beacons).toHaveLength(1);
  });

  it("queues keys noted while hidden, sends nothing if never shown, and sends once when becoming visible", async () => {
    let hidden = true;
    let scheduledFn: (() => void) | null = null;
    const beacons: string[] = [];
    const tracker = createChatUsageTracker({
      isHidden: () => hidden,
      setTimer: (fn) => {
        scheduledFn = fn;
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
      clearTimer: () => {
        scheduledFn = null;
      },
      sendBeacon: (_url, data) => {
        if (typeof data === "string") beacons.push(data);
        else if (data instanceof Blob) void data.text().then((t) => beacons.push(t));
        return true;
      },
    });

    // Noted while hidden -> queued, NOT sent even if flush/pagehide fires while hidden.
    tracker.note("calendar-of-events");
    tracker.flush();
    expect(scheduledFn).toBeNull();
    expect(beacons).toHaveLength(0);

    // Tab becomes visible -> queued key moves to normal 5s batch and sends once.
    hidden = false;
    tracker.onVisible();
    expect(scheduledFn).not.toBeNull();
    scheduledFn!();
    await new Promise((r) => setTimeout(r, 10));
    expect(beacons).toHaveLength(1);
    expect(JSON.parse(beacons[0])).toEqual({ features: ["calendar-of-events"] });

    // Becoming visible again does not re-send.
    tracker.onVisible();
    expect(scheduledFn).toBeNull();
  });

  it("leaves nothing recorded client-side after a failed send so a later page load retries cleanly", async () => {
    const failedFetch = vi.fn().mockRejectedValue(new Error("network offline"));
    const page1 = createChatUsageTracker({
      isHidden: () => false,
      sendBeacon: () => false,
      fetch: failedFetch,
      setTimer: (fn) => {
        fn();
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
    });

    page1.note("room:main");
    await new Promise((r) => setTimeout(r, 10));
    expect(failedFetch).toHaveBeenCalledTimes(1);

    // Next page load starts with a clean in-memory tracker and sends the same key immediately.
    const sent: string[][] = [];
    const page2 = createChatUsageTracker({
      isHidden: () => false,
      sendBeacon: (_url, data) => {
        if (typeof data === "string") sent.push(JSON.parse(data).features);
        else if (data instanceof Blob) void data.text().then((t) => sent.push(JSON.parse(t).features));
        return true;
      },
      setTimer: (fn) => {
        fn();
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
    });

    page2.note("room:main");
    await new Promise((r) => setTimeout(r, 10));
    expect(sent).toEqual([["room:main"]]);
  });

  it("falls back to fetch keepalive when sendBeacon is absent or returns false, and never throws", async () => {
    const fetchMock = vi.fn().mockRejectedValue(new Error("offline"));
    const tracker = createChatUsageTracker({
      isHidden: () => false,
      sendBeacon: () => false,
      fetch: fetchMock,
      setTimer: (fn) => {
        fn();
        return 1 as unknown as ReturnType<typeof setTimeout>;
      },
    });

    expect(() => tracker.note("gainers-table")).not.toThrow();
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock.mock.calls[0][0]).toBe("/api/chat/usage");
    expect(fetchMock.mock.calls[0][1]).toMatchObject({ method: "POST", keepalive: true });

    // Throwing sendBeacon never escapes
    const badTracker = createChatUsageTracker({
      isHidden: () => false,
      sendBeacon: () => {
        throw new Error("boom");
      },
    });
    expect(() => {
      badTracker.note("search");
      badTracker.flush();
    }).not.toThrow();
  });
});

describe("NEON-595 rate limit", () => {
  it("allows up to 120 keys per account per 5 minutes and resets after the window", () => {
    const limiter = new ChatUsageRateLimit(CHAT_USAGE_RATE_LIMIT_KEYS, CHAT_USAGE_RATE_LIMIT_WINDOW_MS);
    let now = 10_000;
    for (let i = 0; i < 12; i++) {
      expect(limiter.take("acct-1", 10, now)).toBe(10);
    }
    expect(limiter.take("acct-1", 10, now)).toBe(0);
    expect(limiter.take("acct-2", 5, now)).toBe(5);
    now += CHAT_USAGE_RATE_LIMIT_WINDOW_MS;
    expect(limiter.take("acct-1", 4, now)).toBe(4);
  });
});

describe("NEON-595 POST /api/chat/usage route", () => {
  let reqSeq = 0;
  function makeReq(body: unknown, origin = "https://longboard.test") {
    return new NextRequest(`https://longboard.test/api/chat/usage?s=${++reqSeq}`, {
      method: "POST",
      headers: { "Content-Type": "text/plain;charset=UTF-8", origin },
      body: typeof body === "string" ? body : JSON.stringify(body),
    });
  }

  beforeEach(() => {
    vi.resetModules();
    vi.clearAllMocks();
    mock.rpc.mockResolvedValue({ data: 1, error: null });
    mock.admin.mockReturnValue({ rpc: mock.rpc });
    mock.auth.mockResolvedValue({
      ok: true,
      user: { id: "00000000-0000-4000-8000-000000000010", email: "m@example.test", role: "user" },
      access: lbMember,
      serverSession: false,
    });
  });

  it("rejects foreign origin with 403", async () => {
    const { POST } = await import("@/app/api/chat/usage/route");
    const res = await POST(makeReq({ features: ["search"] }, "https://evil.test"));
    expect(res.status).toBe(403);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("records validated features for a signed-in browser member and drops forbidden/unknown keys", async () => {
    const { POST } = await import("@/app/api/chat/usage/route");
    const res = await POST(
      makeReq({ features: ["room:main", "room:admins", "gainer-balloons", "bogus-key"] }),
    );
    expect(res.status).toBe(204);
    expect(mock.rpc).toHaveBeenCalledTimes(1);
    expect(mock.rpc).toHaveBeenCalledWith("record_chat_feature_usage", {
      p_account_id: "00000000-0000-4000-8000-000000000010",
      p_features: ["room:main", "gainer-balloons"],
      p_day: expect.stringMatching(/^\d{4}-\d{2}-\d{2}$/),
    });
  });

  it("silently ignores bots, agent tokens, and personal API tokens with 204", async () => {
    const { POST } = await import("@/app/api/chat/usage/route");

    // Personal API token
    mock.auth.mockResolvedValueOnce({
      ok: true,
      user: { id: "u-api", email: "a@example.test", role: "user" },
      access: lbMember,
      serverSession: false,
      apiToken: true,
    });
    expect((await POST(makeReq({ features: ["search"] }))).status).toBe(204);

    // Agent token
    mock.auth.mockResolvedValueOnce({
      ok: true,
      user: { id: "u-agent", email: "a@example.test", role: "user" },
      access: { ...lbMember, botRooms: ["developers"] },
      serverSession: false,
      apiToken: true,
      agent: { id: "ag-1", name: "Bot", ownerId: "u-agent", readRooms: ["developers"] },
    });
    expect((await POST(makeReq({ features: ["room:developers"] }))).status).toBe(204);

    // Bot account
    mock.auth.mockResolvedValueOnce({
      ok: true,
      user: { id: "u-bot", email: "bot@example.test", role: "user" },
      access: { longboard: false, shortscout: false, admin: false, botRooms: ["developers"] },
      serverSession: false,
    });
    expect((await POST(makeReq({ features: ["room:developers"] }))).status).toBe(204);

    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("enforces per-account rate limit (120 keys / 5 min)", async () => {
    const { POST } = await import("@/app/api/chat/usage/route");
    const ten = [
      "search",
      "reply-panel",
      "activity-bell",
      "member-list",
      "settings-theme",
      "faq",
      "gainers-table",
      "news-feed",
      "booker-tube",
      "trader-links",
    ];
    for (let i = 0; i < 15; i++) {
      expect((await POST(makeReq({ features: ten }))).status).toBe(204);
    }
    expect(mock.rpc).toHaveBeenCalledTimes(12);
  });
});

describe("NEON-595 DB-aggregate shaping helpers & loader isolation", () => {
  it("shapes DB feature totals ranked by members then opens with plain labels", () => {
    const features = shapeDbFeatureTotals([
      { feature: "gainer-balloons", members: "1", opens: "8" },
      { feature: "room:main", members: 2, opens: 3 },
      { feature: "search", members: 0, opens: 0 },
    ]);
    expect(features).toEqual([
      { feature: "room:main", label: "LB chat", members: 2, opens: 3 },
      { feature: "gainer-balloons", label: "Gainer Balloons", members: 1, opens: 8 },
    ]);
  });

  it("combines DB room opens with DB room message/poster/bot totals", () => {
    const rooms = shapeDbRoomTotals(
      [
        { feature: "room:main", members: 25, opens: 60 },
        { feature: "search", members: 10, opens: 20 },
      ],
      [
        { room_slug: "main", posters: "12", messages: "14000", bot_messages: "5" },
        { room_slug: "developers", posters: 0, messages: 0, bot_messages: 3 },
      ],
    );
    expect(rooms).toEqual([
      { slug: "main", label: "LB chat", openedBy: 25, posters: 12, messages: 14000, botPosts: 5 },
      { slug: "developers", label: "Developers", openedBy: 0, posters: 0, messages: 0, botPosts: 3 },
    ]);
  });

  it("shapes DB webinar totals rounding average minutes and keeping null for empty/0-viewer rooms", () => {
    const rows = shapeDbWebinarTotals([
      { room_slug: "webinars", sessions: "2", viewers: "19", avg_minutes: "20.4" },
      { room_slug: "club", sessions: "1", viewers: "0", avg_minutes: null },
    ]);
    expect(rows).toEqual([
      { slug: "webinars", label: "Webinars", sessions: 2, viewers: 19, avgMinutes: 20 },
      { slug: "club", label: "Booker Stock Club", sessions: 1, viewers: 0, avgMinutes: null },
    ]);
  });

  it("leaves the private Mgmt chat room's broadcasts out of the webinar totals every admin reads", () => {
    const rows = shapeDbWebinarTotals([
      { room_slug: "mgmt", sessions: "3", viewers: "2", avg_minutes: "12" },
      { room_slug: "club", sessions: "1", viewers: "5", avg_minutes: "30" },
    ]);
    expect(rows).toEqual([{ slug: "club", label: "Booker Stock Club", sessions: 1, viewers: 5, avgMinutes: 30 }]);
    expect(shapeDbWebinarTotals([{ room_slug: "mgmt", sessions: "1", viewers: "1", avg_minutes: "5" }])).toEqual([]);
  });

  it("queries 7d and 30d independently in Postgres and isolates a failed/timed-out section cleanly", async () => {
    const { loadChatUsageAdmin } = await import("@/lib/chatUsageAdmin");
    const calls: Array<{ fn: string; params: Record<string, unknown> }> = [];
    const fakeDb = {
      from: () => ({
        select: () => ({
          order: () => ({
            limit: () => ({
              abortSignal: async () => ({ data: [{ day: "2026-11-15" }], error: null }),
            }),
          }),
        }),
      }),
      rpc: (fn: string, params: Record<string, unknown>) => {
        calls.push({ fn, params });
        return {
          abortSignal: async () => {
            if (fn === "chat_usage_webinar_totals") {
              throw new Error("AbortError: statement timeout");
            }
            if (fn === "chat_usage_summary") {
              const is30 = params.p_from === "2026-11-03";
              return {
                data: [
                  {
                    members_with_profile: 50,
                    members_who_posted: is30 ? 30 : 12,
                    members_who_opened: is30 ? 45 : 20,
                    dms_sent: is30 ? 100 : 25,
                    reactions_given: is30 ? 300 : 80,
                  },
                ],
                error: null,
              };
            }
            if (fn === "chat_usage_feature_totals") {
              return { data: [{ feature: "room:main", members: 15, opens: 40 }], error: null };
            }
            if (fn === "chat_usage_room_totals") {
              return {
                data: [{ room_slug: "main", posters: 8, messages: 15000, bot_messages: 4 }],
                error: null,
              };
            }
            return { data: [], error: null };
          },
        };
      },
    };

    const res = await loadChatUsageAdmin(fakeDb as never, new Date("2026-12-02T18:00:00Z"), 2_000);
    expect(res.ok).toBe(true);
    if (!res.ok) return;

    // 4 RPCs called twice each: once for 7d, once for 30d (never derived in JS).
    expect(calls.filter((c) => c.fn === "chat_usage_feature_totals")).toHaveLength(2);
    expect(calls.filter((c) => c.fn === "chat_usage_summary")).toHaveLength(2);
    expect(calls.filter((c) => c.fn === "chat_usage_room_totals")).toHaveLength(2);
    expect(calls.filter((c) => c.fn === "chat_usage_webinar_totals")).toHaveLength(2);

    expect(res.firstCountedDay).toBe("2026-11-15");
    expect(res.window7.summary).toEqual({
      ok: true,
      data: {
        membersWithProfile: 50,
        membersWhoPosted: 12,
        membersWhoOpenedAnything: 20,
        dmsSent: 25,
        reactionsGiven: 80,
      },
    });
    expect(res.window30.summary).toEqual({
      ok: true,
      data: {
        membersWithProfile: 50,
        membersWhoPosted: 30,
        membersWhoOpenedAnything: 45,
        dmsSent: 100,
        reactionsGiven: 300,
      },
    });
    expect(res.window7.features.ok).toBe(true);
    expect(res.window7.rooms.ok).toBe(true);
    // Timed-out webinars call fails only the webinars section ("Could not load"), never partial numbers.
    expect(res.window7.webinars).toEqual({ ok: false });
    expect(res.window30.webinars).toEqual({ ok: false });
  });
});

describe("NEON-595 /admin/usage guard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("redirects signed-out users to /login, non-admins to /, and allows admins", async () => {
    const { requireUsageAdmin } = await import("@/lib/chatUsageAdmin");

    mock.supabaseServer.mockResolvedValueOnce({
      auth: { getUser: async () => ({ data: { user: null } }) },
    });
    expect(await requireUsageAdmin()).toEqual({ ok: false, redirectTo: "/login" });

    mock.supabaseServer.mockResolvedValueOnce({
      auth: { getUser: async () => ({ data: { user: { id: "u-member" } } }) },
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "user" } }) }) }),
      }),
    });
    expect(await requireUsageAdmin()).toEqual({ ok: false, redirectTo: "/" });

    mock.supabaseServer.mockResolvedValueOnce({
      auth: { getUser: async () => ({ data: { user: { id: "u-admin" } } }) },
      from: () => ({
        select: () => ({ eq: () => ({ maybeSingle: async () => ({ data: { role: "admin" } }) }) }),
      }),
    });
    expect(await requireUsageAdmin()).toEqual({ ok: true, userId: "u-admin" });
  });
});
