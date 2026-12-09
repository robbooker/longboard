import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { authMock, loadDeskStripMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
  loadDeskStripMock: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: authMock }));
vi.mock("@/lib/deskStripServer", () => ({ loadDeskStrip: loadDeskStripMock }));

import { GET } from "@/app/api/chat/desk-strip/route";
import { CHAT_OWNER_ENV, isChatAdminBrowser } from "@/lib/chatOwner";
import type { GainersTableDbRow } from "@/lib/chatGainersFacts";
import type { GainersSnapshot } from "@/lib/chatGainersQuotes";
import type { TradeZeroFeed } from "@/lib/tradeZeroFeed";
import {
  centralDayBounds,
  DESK_STRIP_STALE_MS,
  formatCountdown,
  formatFeedAge,
  gainerMoveDirection,
  shapeChatActivity,
  shapeDeskPnl,
  shapeDeskStripUsage,
  shapeNewMembers,
  shapeOnAir,
  shapeShortSellingNews,
  shapeTopGainers,
  visibleDeskStripTiles,
  type DeskStripPayload,
  type RawChatMemberRow,
  type RawChatMessageRow,
} from "@/lib/deskStrip";
import type { WebinarDateRecord, WebinarSeriesRecord } from "@/lib/webinarCalendar/ics";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER_ADMIN = "6ad10d99-0000-4000-8000-0000000000bb";
const MEMBER_ID = "88b3e210-0000-4000-8000-0000000000cc";
const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };
const robAuth = {
  ok: true as const,
  user: { id: ROB, email: "rob@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
};

const EMPTY_PAYLOAD: DeskStripPayload = {
  serverNow: "2026-12-02T16:42:07.000Z",
  tiles: {
    pnl: { ok: true, data: { status: "none", dayPnl: null, openPnl: null, dayRealized: null, openPositions: 0, updatedAt: null, ageMs: null, accountType: null, href: "/chat?page=trading-desk" } },
    gainers: { ok: true, data: { day: "2026-12-02", rows: [], href: "/chat?room=gainers" } },
    online: { ok: true, data: { count: 0, names: [], moreCount: 0, windowMinutes: 15, href: "/chat?room=main" } },
    active: { ok: true, data: { top: [], totalToday: 0, truncated: false, href: "/chat?room=social" } },
    onAir: { ok: true, data: { kind: "none", href: "/chat/calendar" } },
    members: { ok: true, data: { newToday: 0, newThisWeek: 0, postedThisWeek: 0, href: "/chat?room=social" } },
    news: { ok: true, data: { hasReport: false, headline: null, dateKey: null, href: "/chat/short-selling-news" } },
    usage: { ok: true, data: { day: "2026-12-02", top: [], totalMembersToday: 0, href: "/admin/usage" } },
  },
};

function makeFeed(overrides: Partial<TradeZeroFeed> & { updatedAt?: string } = {}): TradeZeroFeed {
  return {
    sample: false,
    account: {
      accountStatus: "Active",
      accountType: "Live",
      availableCash: 40000,
      buyingPower: 160000,
      equity: 52000,
      leverage: 4,
      overnightBp: 80000,
      totalLocateCosts: 0,
      sharesTraded: 2000,
    },
    positions: [
      { positionId: "p1", symbol: "ZQXA", shares: 1000, side: "Short", priceAvg: 4.5 },
      { positionId: "p2", symbol: "KLMN", shares: 500, side: "Long", priceAvg: 10.0 },
    ],
    pnl: {
      accountValue: 53420,
      exposure: 9500,
      dayPnl: 1420.5,
      dayUnrealized: 610.25,
      totalUnrealized: 610.25,
      pnl: [
        { positionId: "p1", unrealizedPnL: 410.25, exposure: 4090, dayPnl: 410.25 },
        { positionId: "p2", unrealizedPnL: 200, exposure: 5200, dayPnl: 200 },
      ],
    },
    orders: [],
    bridge: {
      updatedAt: overrides.updatedAt ?? "2026-12-02T16:41:55.000Z",
      source: "home computer",
      automation: "running",
      positions: {},
      activity: [],
    },
    ...overrides,
  };
}

describe("NEON-589 desk strip guard (GET /api/chat/desk-strip)", () => {
  beforeEach(() => {
    vi.stubEnv(CHAT_OWNER_ENV, ROB);
    loadDeskStripMock.mockResolvedValue(EMPTY_PAYLOAD);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    authMock.mockReset();
    loadDeskStripMock.mockReset();
  });

  it("returns 200 with Cache-Control: private, no-store for the configured owner", async () => {
    authMock.mockResolvedValue(robAuth);
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual(EMPTY_PAYLOAD);
    expect(loadDeskStripMock).toHaveBeenCalledTimes(1);
  });

  it("refuses signed-out, other admins, members, bots, API tokens, and agent tokens with 404 not_found", async () => {
    for (const caller of [
      { ok: false, status: 401, error: "unauthenticated" },
      { ...robAuth, user: { ...robAuth.user, id: OTHER_ADMIN } },
      { ok: true, user: { id: MEMBER_ID, email: "m@example.test", role: "user" }, access: memberAccess, serverSession: false },
      { ...robAuth, access: { ...adminAccess, botRooms: ["developers"] } },
      { ...robAuth, apiToken: true },
      { ...robAuth, agent: { id: "agent-1" } },
    ]) {
      authMock.mockResolvedValue(caller);
      const res = await GET();
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual({ error: "not_found" });
    }
    expect(loadDeskStripMock).not.toHaveBeenCalled();
  });

  it("fails closed with 404 when CHAT_OWNER_ACCOUNT_ID is unset", async () => {
    vi.stubEnv(CHAT_OWNER_ENV, "");
    authMock.mockResolvedValue(robAuth);
    const res = await GET();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(loadDeskStripMock).not.toHaveBeenCalled();
  });

  it("#617 stays owner-only: still returns 404 for a non-owner admin browser sign-in", async () => {
    const otherAdmin = { ...robAuth, user: { ...robAuth.user, id: OTHER_ADMIN } };
    expect(isChatAdminBrowser(otherAdmin)).toBe(true);
    authMock.mockResolvedValue(otherAdmin);
    const res = await GET();
    expect(res.status).toBe(404);
    expect(await res.json()).toEqual({ error: "not_found" });
    expect(loadDeskStripMock).not.toHaveBeenCalled();
  });
});

describe("NEON-589 Central day & week boundaries", () => {
  it("keeps late-evening Central time on the Central calendar day even when UTC is already tomorrow", () => {
    // 2026-12-03T03:30:00Z is 2026-12-02 21:30 CST (Wednesday)
    const bounds = centralDayBounds(new Date("2026-12-03T03:30:00Z"));
    expect(bounds.dayKey).toBe("2026-12-02");
    expect(bounds.dayStartUtc.toISOString()).toBe("2026-12-02T06:00:00.000Z"); // midnight CST = 06:00Z
    expect(bounds.weekStartKey).toBe("2026-11-30"); // Monday
    expect(bounds.weekStartUtc.toISOString()).toBe("2026-11-30T06:00:00.000Z");
  });

  it("handles CDT (UTC-5) in summer accurately", () => {
    // 2026-07-08T15:00:00Z is 2026-07-08 10:00 CDT (Wednesday)
    const bounds = centralDayBounds(new Date("2026-07-08T15:00:00Z"));
    expect(bounds.dayKey).toBe("2026-07-08");
    expect(bounds.dayStartUtc.toISOString()).toBe("2026-07-08T05:00:00.000Z"); // midnight CDT = 05:00Z
    expect(bounds.weekStartKey).toBe("2026-07-06"); // Monday
  });

  it("computes Monday as weekStartKey when today is Sunday", () => {
    // 2026-12-06 12:00 CST (Sunday)
    const bounds = centralDayBounds(new Date("2026-12-06T18:00:00Z"));
    expect(bounds.dayKey).toBe("2026-12-06");
    expect(bounds.weekStartKey).toBe("2026-11-30");
  });
});

describe("NEON-589 Trading Desk P&L shaping & stale states", () => {
  const now = new Date("2026-12-02T16:42:07.000Z");

  it("returns no feed today when snapshot is null", () => {
    const pnl = shapeDeskPnl(null, now);
    expect(pnl.status).toBe("none");
    expect(pnl.dayPnl).toBeNull();
    expect(pnl.openPositions).toBe(0);
  });

  it("marks snapshot <= 2 min old as fresh with day, open, realized P&L and open positions", () => {
    const feed = makeFeed({ updatedAt: new Date(now.getTime() - 12_000).toISOString() });
    const pnl = shapeDeskPnl({ feed, receivedAt: now.toISOString() }, now);
    expect(pnl.status).toBe("fresh");
    expect(pnl.dayPnl).toBe(1420.5);
    expect(pnl.openPnl).toBe(610.25);
    expect(pnl.dayRealized).toBe(810.25);
    expect(pnl.openPositions).toBe(2);
    expect(pnl.ageMs).toBe(12_000);
    expect(formatFeedAge(pnl.ageMs!)).toBe("feed 12 s ago");
  });

  it("marks same-day snapshot older than 2 minutes as stale", () => {
    const feed = makeFeed({ updatedAt: new Date(now.getTime() - DESK_STRIP_STALE_MS - 5_000).toISOString() });
    const pnl = shapeDeskPnl({ feed, receivedAt: now.toISOString() }, now);
    expect(pnl.status).toBe("stale");
    expect(pnl.dayPnl).toBe(1420.5);
    expect(formatFeedAge(pnl.ageMs!)).toBe("feed 2 min ago");
  });

  it("treats a snapshot from a previous trading day as no feed today", () => {
    const feed = makeFeed({ updatedAt: "2026-12-01T21:00:00.000Z" });
    const pnl = shapeDeskPnl({ feed, receivedAt: "2026-12-01T21:00:01.000Z" }, now);
    expect(pnl.status).toBe("none");
    expect(pnl.dayPnl).toBeNull();
  });
});

describe("NEON-589 Top gainers shaping & poll-delta markers", () => {
  const dbRow = (ticker: string, lastAlertAt: string, extra: Partial<GainersTableDbRow> = {}): GainersTableDbRow => ({
    ticker,
    last_alert_at: lastAlertAt,
    alerts: 2,
    country: "United States",
    country_checked_at: null,
    cash_usd: null,
    cash_months_left: null,
    cash_flow_positive: false,
    cash_checked_at: null,
    inst_own_pct: null,
    inst_own_checked_at: null,
    not_found: false,
    checked_at: null,
    last_after_hours: false,
    any_not_after_hours: true,
    after_hours_high: null,
    ...extra,
  });

  it("sorts by % gain descending, drops after-hours rows below prevClose, and takes top 5", () => {
    const rows = [
      dbRow("AAA", "2026-12-02T14:00:00Z"),
      dbRow("BBB", "2026-12-02T14:05:00Z"),
      dbRow("CCC", "2026-12-02T14:10:00Z"),
      dbRow("DDD", "2026-12-02T14:15:00Z"),
      dbRow("EEE", "2026-12-02T14:20:00Z"),
      dbRow("FFF", "2026-12-02T14:25:00Z"),
      dbRow("AHLO", "2026-12-02T21:10:00Z", { any_not_after_hours: false, after_hours_high: 4.0 }),
    ];
    const snaps = new Map<string, GainersSnapshot>([
      ["AAA", { quote: { price: 3.2, changePct: 45.2, volume: 2_000_000 }, prevClose: 2.2 }],
      ["BBB", { quote: { price: 8.5, changePct: 112.4, volume: 5_000_000 }, prevClose: 4.0 }],
      ["CCC", { quote: { price: 1.45, changePct: 68.1, volume: 1_500_000 }, prevClose: 0.86 }],
      ["DDD", { quote: { price: 5.1, changePct: 22.0, volume: 900_000 }, prevClose: 4.18 }],
      ["EEE", { quote: { price: 12.0, changePct: 88.9, volume: 3_000_000 }, prevClose: 6.35 }],
      ["FFF", { quote: { price: 2.0, changePct: 54.0, volume: 1_100_000 }, prevClose: 1.3 }],
      ["AHLO", { quote: { price: 4.0, changePct: 200.0, volume: 500_000 }, prevClose: 5.0 }],
    ]);

    const res = shapeTopGainers("2026-12-02", rows, snaps);
    expect(res.rows.map((r) => r.ticker)).toEqual(["BBB", "EEE", "CCC", "FFF", "AAA"]);
    expect(res.rows[0].changePct).toBe(112.4);
    expect(res.rows[0].price).toBe(8.5);
  });

  it("computes up/down/flat markers against previous poll", () => {
    expect(gainerMoveDirection(45.2, 46.0)).toBe("up");
    expect(gainerMoveDirection(45.2, 44.1)).toBe("down");
    expect(gainerMoveDirection(45.21, 45.24)).toBe("flat");
    expect(gainerMoveDirection(undefined, 45.2)).toBe("flat");
    expect(gainerMoveDirection(45.2, null)).toBe("flat");
  });
});

describe("NEON-589 chat activity ranking, bot/admin exclusions & Central-day boundary", () => {
  it("excludes bots, agents, deleted/removed messages, respects Central day, and excludes admins from online names only", () => {
    const now = new Date("2026-12-02T16:40:00Z"); // 10:40 AM CST
    const bounds = centralDayBounds(now);

    const members: RawChatMemberRow[] = [
      { id: "m-admin", user_id: "u-admin", display_name: "Rob" },
      { id: "m-bot", user_id: "u-bot", display_name: "Wren" },
      ...Array.from({ length: 14 }, (_, i) => ({
        id: `m-${i + 1}`,
        user_id: `u-${i + 1}`,
        display_name: `Trader ${String(i + 1).padStart(2, "0")}`,
      })),
    ];

    const membersById = new Map(members.map((m) => [m.id, m]));
    const membersByUserId = new Map(members.map((m) => [m.user_id, m]));
    const botIds = new Set(["u-bot"]);
    const adminIds = new Set(["u-admin"]);

    const msg = (overrides: Partial<RawChatMessageRow>): RawChatMessageRow => ({
      member_id: "m-1",
      author_label: "Trader 01",
      created_at: "2026-12-02T16:35:00Z", // 5 min ago (active + today)
      bot_slug: null,
      agent_id: null,
      removed: false,
      deleted_at: null,
      ...overrides,
    });

    const messages: RawChatMessageRow[] = [
      // Admin active 2 min ago (counts in online.count, excluded from online.names, included in active today)
      msg({ member_id: "m-admin", author_label: "Rob", created_at: "2026-12-02T16:38:00Z" }),
      // Bot account message: excluded everywhere
      msg({ member_id: "m-bot", author_label: "Wren", created_at: "2026-12-02T16:39:00Z" }),
      // System bot & agent messages: excluded everywhere
      msg({ member_id: null, author_label: "Buddy", bot_slug: "buddy", created_at: "2026-12-02T16:39:00Z" }),
      msg({ member_id: "m-1", author_label: "Agent", agent_id: "ag-1", created_at: "2026-12-02T16:39:00Z" }),
      // Deleted & removed messages: excluded everywhere
      msg({ member_id: "m-1", deleted_at: "2026-12-02T16:36:00Z" }),
      msg({ member_id: "m-1", removed: true }),
      // Yesterday in Central time (2026-12-02T05:59:00Z is 2026-12-01 23:59 CST): counts in week, NOT today
      msg({ member_id: "m-14", author_label: "Trader 14", created_at: "2026-12-02T05:59:00Z" }),
      // 13 distinct active non-admin traders in last 15 min
      ...Array.from({ length: 13 }, (_, i) =>
        msg({
          member_id: `m-${i + 1}`,
          author_label: `Trader ${String(i + 1).padStart(2, "0")}`,
          created_at: new Date(now.getTime() - (i + 1) * 30_000).toISOString(),
        }),
      ),
      // Extra messages today for ranking
      msg({ member_id: "m-3", author_label: "Trader 03", created_at: "2026-12-02T14:00:00Z" }),
      msg({ member_id: "m-3", author_label: "Trader 03", created_at: "2026-12-02T14:01:00Z" }),
      msg({ member_id: "m-2", author_label: "Trader 02", created_at: "2026-12-02T14:05:00Z" }),
    ];

    const summary = shapeChatActivity({
      messages,
      liveWatchers: [
        // Watcher not in recent messages: adds 1 to online count & names
        { notice_id: "n-1", account_id: "u-14", display_name: "Trader 14", is_admin: false, active_joined_at: "2026-12-02T16:30:00Z" },
        // Bot watcher: excluded
        { notice_id: "n-1", account_id: "u-bot", display_name: "Wren", is_admin: false, active_joined_at: "2026-12-02T16:30:00Z" },
      ],
      membersById,
      membersByUserId,
      botAccountIds: botIds,
      adminAccountIds: adminIds,
      now,
      dayStartUtc: bounds.dayStartUtc,
      weekStartUtc: bounds.weekStartUtc,
    });

    // 13 active traders + 1 watcher (Trader 14) + 1 admin (Rob) = 15 total (Wren excluded)
    expect(summary.online.count).toBe(15);
    // Names exclude Rob (admin) and Wren (bot): 14 non-admin names -> 12 shown + "+2 more"
    expect(summary.online.names).toHaveLength(12);
    expect(summary.online.names).not.toContain("Rob");
    expect(summary.online.names).not.toContain("Wren");
    expect(summary.online.moreCount).toBe(2);

    // Most active today: Trader 03 (3), Trader 02 (2), then alphabetical 1-msg posters; top 6
    expect(summary.active.top).toHaveLength(6);
    expect(summary.active.top[0]).toEqual({ name: "Trader 03", count: 3 });
    expect(summary.active.top[1]).toEqual({ name: "Trader 02", count: 2 });
    // Total human messages today = 1 (Rob) + 13 + 3 extra = 17 (excludes Trader 14's 23:59 CST yesterday msg)
    expect(summary.active.totalToday).toBe(17);
    // Posted this week = Rob + Trader 01..14 = 15
    expect(summary.postedThisWeek).toBe(15);
  });
});

describe("NEON-589 On air / next webinar picker", () => {
  const now = new Date("2026-12-02T16:00:00Z"); // Wed Dec 2, 2026 10:00 AM CST

  const series: WebinarSeriesRecord[] = [
    {
      id: "s-1",
      room_slug: "shortscout",
      title: "Mastermind Live Trading",
      weekdays: [1, 2, 3], // Mon-Wed
      start_time: "07:15:00",
      duration_minutes: 60,
      timezone: "America/Chicago",
      starts_on: "2026-11-01",
      ends_on: null,
      active: true,
      updated_at: "2026-11-01T00:00:00Z",
    },
    {
      id: "s-2",
      room_slug: "public-webinar",
      title: "Short Selling Private Group",
      weekdays: [4], // Thu
      start_time: "07:15:00",
      duration_minutes: 60,
      timezone: "America/Chicago",
      starts_on: "2026-11-01",
      ends_on: null,
      active: true,
      updated_at: "2026-11-01T00:00:00Z",
    },
  ];

  it("prefers a live broadcast over the schedule, showing room, elapsed min, and viewers", () => {
    const res = shapeOnAir({
      openBroadcasts: [
        { notice_id: "n-1", room_slug: "shortscout", started_at: "2026-12-02T15:37:00Z" },
      ],
      viewerCountByNotice: new Map([["n-1", 42]]),
      series,
      dates: [],
      now,
    });
    expect(res.kind).toBe("live");
    if (res.kind === "live") {
      expect(res.roomLabel).toBe("SS");
      expect(res.elapsedMinutes).toBe(23);
      expect(res.viewers).toBe(42);
      expect(res.href).toBe("/chat?room=shortscout&stage=1");
    }
  });

  it("picks the earliest upcoming occurrence across all rooms, honoring cancellations and extra dates", () => {
    const dates: WebinarDateRecord[] = [
      // Cancel Thu Dec 3 regular webinar
      {
        id: "d-cancel",
        series_id: "s-2",
        room_slug: "public-webinar",
        kind: "cancelled",
        on_date: "2026-12-03",
        start_time: null,
        duration_minutes: null,
        title: null,
        note: null,
      },
      // Add a special webinar today at 12:14 PM CST (2 h 14 min from 10:00 AM CST)
      {
        id: "d-extra",
        series_id: null,
        room_slug: "club",
        kind: "extra",
        on_date: "2026-12-02",
        start_time: "12:14:00",
        duration_minutes: 45,
        title: "Midday Market Review",
        note: null,
      },
    ];
    const res = shapeOnAir({
      openBroadcasts: [],
      viewerCountByNotice: null,
      series,
      dates,
      now,
    });
    expect(res.kind).toBe("next");
    if (res.kind === "next") {
      expect(res.title).toBe("Midday Market Review");
      expect(res.countdown).toBe("2 h 14 min");
      expect(res.whenCentral).toContain("12:14 PM Central time");
      expect(res.href).toBe("/chat?room=club");
    }
  });

  it("formats countdowns cleanly across minutes, hours, and days", () => {
    expect(formatCountdown(20_000)).toBe("< 1 min");
    expect(formatCountdown(45 * 60_000)).toBe("45 min");
    expect(formatCountdown((2 * 60 + 14) * 60_000)).toBe("2 h 14 min");
    expect(formatCountdown((27 * 60 + 30) * 60_000)).toBe("1 d 3 h");
  });
});

describe("NEON-589 Members, Short Selling News & tile priority dropping", () => {
  it("counts new non-merged, non-bot members today and this week", () => {
    const now = new Date("2026-12-02T16:40:00Z");
    const bounds = centralDayBounds(now);
    const counts = shapeNewMembers(
      [
        { id: "1", user_id: "u1", created_at: "2026-12-02T12:00:00Z", merged_into: null }, // today
        { id: "2", user_id: "u2", created_at: "2026-12-01T15:00:00Z", merged_into: null }, // this week
        { id: "3", user_id: "u3", created_at: "2026-12-02T13:00:00Z", merged_into: "1" }, // merged -> excluded
        { id: "4", user_id: "ubot", created_at: "2026-12-02T14:00:00Z", merged_into: null }, // bot -> excluded
        { id: "5", user_id: "u5", created_at: "2026-11-28T14:00:00Z", merged_into: null }, // last week -> excluded
      ],
      new Set(["ubot"]),
      bounds.dayStartUtc,
      bounds.weekStartUtc,
    );
    expect(counts).toEqual({ newToday: 1, newThisWeek: 2 });
  });

  it("returns today's Short Selling News headline or hasReport: false", () => {
    const reports = [
      { dateKey: "2026-12-02", headline: "Fresh short report hits ACME" },
      { dateKey: "2026-12-01", headline: "Yesterday headline" },
    ];
    expect(shapeShortSellingNews(reports, "2026-12-02")).toEqual({
      hasReport: true,
      headline: "Fresh short report hits ACME",
      dateKey: "2026-12-02",
      href: "/chat/short-selling-news",
    });
    expect(shapeShortSellingNews(reports.slice(1), "2026-12-02")).toEqual({
      hasReport: false,
      headline: null,
      dateKey: null,
      href: "/chat/short-selling-news",
    });
  });

  it("drops lowest-priority tiles as viewport narrows without reordering (usage drops first)", () => {
    expect(visibleDeskStripTiles(2100)).toEqual(["pnl", "gainers", "online", "active", "onAir", "members", "news", "usage"]);
    expect(visibleDeskStripTiles(1550)).toEqual(["pnl", "gainers", "online", "active", "onAir", "members", "news"]);
    expect(visibleDeskStripTiles(1400)).toEqual(["pnl", "gainers", "online", "active", "onAir", "members"]);
    expect(visibleDeskStripTiles(1300)).toEqual(["pnl", "gainers", "online", "active", "onAir"]);
    expect(visibleDeskStripTiles(1100)).toEqual(["pnl", "gainers", "online", "active"]);
  });

  it("shapes DB-aggregated top features and preserves members count on device-only days", () => {
    const shaped = shapeDeskStripUsage(
      [
        { feature: "gainer-balloons", members: "2", opens: "4" },
        { feature: "room:main", members: 3, opens: 8 },
      ],
      14,
      "2026-12-02",
    );
    expect(shaped.href).toBe("/admin/usage");
    expect(shaped.totalMembersToday).toBe(14);
    expect(shaped.top).toEqual([
      { feature: "room:main", label: "LB chat", members: 3 },
      { feature: "gainer-balloons", label: "Gainer Balloons", members: 2 },
    ]);

    // Device-only member: top list is empty, totalMembersToday stays 1 (never 0).
    const deviceOnly = shapeDeskStripUsage([], 1, "2026-12-01");
    expect(deviceOnly).toEqual({
      day: "2026-12-01",
      top: [],
      totalMembersToday: 1,
      href: "/admin/usage",
    });
  });
});
