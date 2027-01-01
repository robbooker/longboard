import { readFileSync } from "node:fs";
import { join } from "node:path";
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";

// Booker Stock Club apps (Dec 18): Free Willy Indicator, The $5,000 Project and Big Trades Newsletter,
// in the chat's Apps section: Free Willy and the $5,000 Project for club buyers, Longboard, Mastermind and
// admins (one rule, Liz 12-21), Big Trades
// for Inner Circle members, Longboard, ShortScout Mastermind and admins (not the lower ShortScout tiers).
const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));

import { GET as freeWillyRoute } from "@/app/api/chat/free-willy/route";
import { allowedChatRooms, canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { CHAT_APPS, chatAppsIn, isPageApp, sidebarAppsIn } from "@/lib/chatApps";
import { chatAppsFor } from "@/lib/chatApps.server";
import { CARD_DEFINITIONS, quadKeyToCard, validateCardLayout, type CardOptions } from "@/lib/chatCards";
import { quadChoices, validateQuadLayout } from "@/lib/chatQuad";
import * as COPY from "@/content/bscOfferCopy";
import { BIG_TRADES, FREE_WILLY, PROJECT_5K } from "@/content/bscOfferCopy";
import { CLUB_APP_IDS, isClubAppId } from "@/lib/clubApps";
import { canUseClubApps, canUseFreeWilly, canUseInnerCircleApps } from "@/lib/clubAppsAccess";
import { FREE_WILLY_CODE } from "@/lib/freeWillyCode";

const MAIN_LOWER_SS_ROOMS = ["social", "gainers", "whats-new", "developers", "lb-review", "runner-watch", "club", "webinars", "club-recordings", "public-webinar"];
const access = (extra: Partial<ChatEntitlements>): ChatEntitlements => ({ longboard: false, shortscout: false, admin: false, ...extra });
const clubAppsOf = async (a: ChatEntitlements, role: "user" | "admin" = "user") =>
  (await chatAppsFor({ user: { id: "acct-club-apps", role }, access: a })).filter(isClubAppId);

const CLUB_ONLY: Array<[string, ChatEntitlements]> = [
  ["Booker Stock Club buyer (club-room)", access({ member: ["club-room"] })],
  ["Booker Stock Club buyer (all three keys)", access({ member: ["gainers", "reader", "club-room"] })],
  ["Gainers entitlement", access({ member: ["gainers"] })],
  ["IC + club", access({ member: ["ic", "club-room"] })],
];
const INNER_CIRCLE: Array<[string, ChatEntitlements]> = [
  ["Booker Stock Club + Inner Circle", access({ member: ["gainers", "reader", "club-room", "bsc-inner-circle"] })],
];
const BROAD: Array<[string, ChatEntitlements]> = [
  ["Longboard Boardroom", access({ longboard: true, boardroom: true })],
  ["Longboard basic", access({ longboard: true })],
  ["Longboard admin", access({ longboard: true, boardroom: true, admin: true })],
  ["ShortScout Mastermind", access({ shortscout: true })],
  ["ShortScout other tier", access({ shortscoutMember: true })],
];
// The three apps are narrower than the club room (Rob and Liz 12-21): the lower paid ShortScout tier still
// opens the club room, but has none of them through ShortScout alone.
const LOWER_SS: Array<[string, ChatEntitlements]> = [["ShortScout other tier", access({ shortscoutMember: true })]];
const MEMBERS = [...CLUB_ONLY, ...INNER_CIRCLE, ...BROAD];
const FW_MEMBERS = MEMBERS.filter(([label]) => label !== "ShortScout other tier");
const NOT_MEMBERS: Array<[string, ChatEntitlements]> = [
  ["Reader-only", access({ member: ["reader"] })],
  ["IC-only", access({ member: ["ic"] })],
  ["Rockwell-only", access({ member: ["rockwell"] })],
  ["BSC Inner Circle key alone", access({ member: ["bsc-inner-circle"] })],
  ["public webinar guest", access({ member: ["public-webinar"] })],
  ["no access", access({})],
  ["bot in club", access({ botRooms: ["club"] })],
  ["bot with Longboard flags", access({ longboard: true, botRooms: ["social", "main"] })],
];

describe("Booker Stock Club apps: who has them", () => {
  it("are three apps, each with its own Apps row and /chat?page=<id> link, after the others", () => {
    expect(CLUB_APP_IDS).toEqual(["free-willy", "project-5k", "big-trades"]);
    const apps = chatAppsIn([...CLUB_APP_IDS]);
    expect(apps.map((a) => [a.id, a.label, a.initials])).toEqual([
      ["free-willy", "Free Willy Indicator", "FW"],
      ["project-5k", "The $5,000 Project", "5K"],
      ["big-trades", "Big Trades Newsletter", "BT"],
    ]);
    expect(apps.some(isPageApp)).toBe(false);
    expect(sidebarAppsIn([...CLUB_APP_IDS]).map((a) => a.id)).toEqual([...CLUB_APP_IDS]);
    expect(CHAT_APPS.slice(-3).map((a) => a.id)).toEqual([...CLUB_APP_IDS]);
    expect(isClubAppId("free-willy")).toBe(true);
    expect(isClubAppId("reader")).toBe(false);
    expect(isClubAppId(undefined)).toBe(false);
  });

  it("The $5,000 Project follows the Free Willy rule: not the lower ShortScout tier on its own", async () => {
    for (const [label, a] of FW_MEMBERS) {
      expect(canUseClubApps(a), label).toBe(true);
      expect(await clubAppsOf(a, a.admin ? "admin" : "user"), label).toContain("project-5k");
    }
    for (const [label, a] of [...LOWER_SS, ...NOT_MEMBERS]) {
      expect(canUseClubApps(a), label).toBe(false);
      expect(await clubAppsOf(a), label).not.toContain("project-5k");
    }
  });

  it("Free Willy: club buyers, Longboard, Mastermind and admins; not the lower ShortScout tier, IC-only, Rockwell-only", async () => {
    for (const [label, a] of [...FW_MEMBERS, ["admin only", access({ admin: true })] as [string, ChatEntitlements]]) {
      expect(canUseFreeWilly(a), label).toBe(true);
      expect(await clubAppsOf(a, a.admin ? "admin" : "user"), label).toContain("free-willy");
    }
    for (const [label, a] of [...LOWER_SS, ...NOT_MEMBERS]) {
      expect(canUseFreeWilly(a), label).toBe(false);
      expect(await clubAppsOf(a), label).not.toContain("free-willy");
    }
    expect(await clubAppsOf(access({ shortscoutMember: true }))).toEqual([]);
    expect(canUseFreeWilly(access({ longboard: true, botRooms: ["club"] }))).toBe(false);
    expect(canUseFreeWilly(null)).toBe(false);
  });

  it("Big Trades: Inner Circle, Longboard, Mastermind and admins; not $1 club members or the lower ShortScout tier", async () => {
    const broad = BROAD.filter(([label]) => label !== "ShortScout other tier");
    for (const [label, a] of [...INNER_CIRCLE, ...broad, ["admin only", access({ admin: true })] as [string, ChatEntitlements]]) {
      expect(canUseInnerCircleApps(a), label).toBe(true);
      expect(await clubAppsOf(a, a.admin ? "admin" : "user"), label).toContain("big-trades");
    }
    for (const [label, a] of broad) expect(await clubAppsOf(a, a.admin ? "admin" : "user"), label).toEqual([...CLUB_APP_IDS]);
    // The lower paid ShortScout tier: no Big Trades, even alongside a $1 club purchase; with the Inner Circle, yes.
    for (const [label, a] of LOWER_SS) {
      expect(canUseInnerCircleApps(a), label).toBe(false);
      expect(await clubAppsOf(a), label).not.toContain("big-trades");
    }
    expect(canUseInnerCircleApps(access({ shortscoutMember: true, member: ["club-room"] }))).toBe(false);
    expect(canUseInnerCircleApps(access({ shortscoutMember: true, member: ["bsc-inner-circle"] }))).toBe(true);
    for (const [label, a] of CLUB_ONLY) {
      expect(canUseInnerCircleApps(a), label).toBe(false);
      expect(await clubAppsOf(a), label).toEqual(a.member?.some((k) => k === "club-room" || k === "gainers") ? ["free-willy", "project-5k"] : []);
    }
    // The Inner Circle key alone (no club purchase) opens Big Trades only; bots never.
    expect(await clubAppsOf(access({ member: ["bsc-inner-circle"] }))).toEqual(["big-trades"]);
    expect(canUseInnerCircleApps(access({ longboard: true, botRooms: ["club"] }))).toBe(false);
    expect(canUseInnerCircleApps(null)).toBe(false);
  });

  it("go to no one else: reader-only, IC-only, Rockwell-only, guests, no access, bots", async () => {
    for (const [label, a] of NOT_MEMBERS) {
      expect(canUseClubApps(a), label).toBe(false);
      if (!a.member?.includes("bsc-inner-circle")) expect(await clubAppsOf(a), label).toEqual([]);
    }
    expect(canUseClubApps(null)).toBe(false);
  });

  it("Free Willy and The $5,000 Project share one rule", () => {
    for (const [label, a] of [...MEMBERS, ...NOT_MEMBERS]) expect(canUseClubApps(a), label).toBe(canUseFreeWilly(a));
  });

  // Liz 12-21: every active membership is checked, so memberships add up.
  const BSC = ["gainers", "reader", "club-room"];
  const SCENARIOS: Array<[string, ChatEntitlements, string[]]> = [
    ["lower ShortScout only", access({ shortscoutMember: true }), []],
    ["lower ShortScout + BSC", access({ shortscoutMember: true, member: BSC }), ["free-willy", "project-5k"]],
    ["lower ShortScout + BSC + Inner Circle", access({ shortscoutMember: true, member: [...BSC, "bsc-inner-circle"] }), ["free-willy", "project-5k", "big-trades"]],
    // The Inner Circle key without a club purchase: Big Trades (the Inner Circle's own benefit) and nothing
    // else, because Free Willy and the $5,000 Project come with the club purchase, which this account lacks.
    ["lower ShortScout + Inner Circle, no BSC", access({ shortscoutMember: true, member: ["bsc-inner-circle"] }), ["big-trades"]],
    ["ShortScout Mastermind only", access({ shortscout: true }), ["free-willy", "project-5k", "big-trades"]],
    ["Longboard only", access({ longboard: true }), ["free-willy", "project-5k", "big-trades"]],
    ["BSC only", access({ member: BSC }), ["free-willy", "project-5k"]],
    ["BSC + Inner Circle", access({ member: [...BSC, "bsc-inner-circle"] }), ["free-willy", "project-5k", "big-trades"]],
    ["IC Short Sellers only", access({ member: ["ic"] }), []],
    ["Rockwell only", access({ member: ["rockwell"] }), []],
    ["admin", access({ admin: true }), ["free-willy", "project-5k", "big-trades"]],
    ["bot", access({ longboard: true, shortscout: true, member: [...BSC, "bsc-inner-circle"], botRooms: ["club"] }), []],
  ];
  it.each(SCENARIOS)("overlapping memberships: %s", async (_label, a, expected) => {
    expect(await clubAppsOf(a, a.admin ? "admin" : "user")).toEqual(expected);
    expect([canUseFreeWilly(a), canUseClubApps(a), canUseInnerCircleApps(a)]).toEqual(["free-willy", "project-5k", "big-trades"].map((id) => expected.includes(id)));
  });

  it("the lower ShortScout tier keeps exactly main's rooms and other apps", async () => {
    // Recorded from main (lib/chatAccess.ts is the same file there): the club room, Gainers, Social and the rest stay.
    const lower = access({ shortscoutMember: true });
    expect(allowedChatRooms(lower)).toEqual(MAIN_LOWER_SS_ROOMS);
    expect(await chatAppsFor({ user: { id: "acct-club-apps", role: "user" }, access: lower })).toEqual(["reader", "balloons", "superstar", "crossword", "calendar"]);
    for (const room of ["club", "gainers", "social"] as const) expect(canAccessChatRoom(lower, room), room).toBe(true);
  });

  it("can be put on a Six card and a Quad pane by a member who has them, and are emptied for one who doesn't", async () => {
    const apps = await chatAppsFor({ user: { id: "acct-buyer", role: "user" }, access: access({ member: ["club-room"] }) });
    const options: CardOptions = { rooms: ["club"], conversations: [], gainersTable: false, apps };
    expect(CARD_DEFINITIONS.app.sources(options).filter((s) => isClubAppId(s.source))).toEqual([
      { source: "free-willy", label: "Free Willy Indicator" },
      { source: "project-5k", label: "The $5,000 Project" },
    ]);
    expect(validateCardLayout([{ type: "app", source: "big-trades" }], options)[0]).toBeNull();
    const card = { type: "app" as const, source: "free-willy" };
    expect(validateCardLayout([card], options)[0]).toEqual(card);
    expect(quadKeyToCard("app:big-trades")).toEqual({ type: "app", source: "big-trades" });
    expect(validateQuadLayout(["app:project-5k", ""], quadChoices(["club"], [], apps), 2)).toEqual(["app:project-5k", ""]);

    const readerOnly = await chatAppsFor({ user: { id: "acct-reader", role: "user" }, access: access({ member: ["reader"] }) });
    const none: CardOptions = { rooms: [], conversations: [], gainersTable: false, apps: readerOnly };
    expect(validateCardLayout([card], none)[0]).toBeNull();
    expect(validateQuadLayout(["app:free-willy", ""], quadChoices([], [], readerOnly), 2)).toEqual(["", ""]);
  });
});

describe("Booker Stock Club apps: what members read", () => {
  const allText = (value: unknown): string[] =>
    typeof value === "string" ? [value] : Array.isArray(value) ? value.flatMap(allText) : value && typeof value === "object" ? Object.values(value).flatMap(allText) : [];
  const words = allText(COPY);

  it("has no em dashes, never says live, and makes no claim that the signals work or make money", () => {
    expect(words.length).toBeGreaterThan(40);
    for (const text of words) {
      expect(text, text).not.toMatch(/—/);
      expect(text, text).not.toMatch(/\blive\b/i);
      expect(text, text).not.toMatch(/profit|win rate|winning|guarantee|accurate|proven|make money|10x|predict/i);
    }
  });

  it("says when each upcoming item starts", () => {
    expect(PROJECT_5K.kicker).toBe("Starts January 10");
    expect(PROJECT_5K.when).toContain("January 10, after the holidays");
    expect(BIG_TRADES.lede).toMatch(/Inner Circle/);
    expect(PROJECT_5K.lede).toContain("real $5,000 account");
    expect(BIG_TRADES.kicker).toBe("Coming in January");
    expect(BIG_TRADES.when).toContain("in January.");
  });

  it("gives the steps to add Free Willy to a TradingView chart, and calls it education only", () => {
    expect(FREE_WILLY.steps.join(" ")).toMatch(/Pine Editor.*Paste.*Add to chart.*extended hours/);
    expect(FREE_WILLY.note).toMatch(/not a buy or sell system/);
    expect(FREE_WILLY.note).toMatch(/education only/i);
  });
});

describe("Booker Stock Club apps: one place for the words", () => {
  it("the Apps rows, the pages and the TV band read their words from content/bscOfferCopy.ts", () => {
    const root = join(__dirname, "..", "..");
    expect(chatAppsIn([...CLUB_APP_IDS]).map((a) => [a.label, a.description])).toEqual(CLUB_APP_IDS.map((id) => [COPY.CLUB_APP_ROWS[id].label, COPY.CLUB_APP_ROWS[id].description]));
    for (const file of ["components/chat/clubApps/ClubAppPage.tsx", "components/chat/clubApps/BigTrades.tsx", "components/tv/TvTraining.tsx"]) {
      const src = readFileSync(join(root, file), "utf8");
      expect(src, file).toContain('from "@/content/bscOfferCopy"');
      // No sentence typed into the component itself: text between tags is only {expressions}.
      expect(src.match(/(?<!=)>\s*[A-Za-z][^<{]*</g) ?? [], file).toEqual([]);
    }
  });
});

describe("/api/chat/free-willy", () => {
  beforeEach(() => auth.mockReset());
  const get = () => freeWillyRoute(new NextRequest("https://chat.test/api/chat/free-willy"));

  it("gives a club member the indicator's code, not cached", async () => {
    auth.mockResolvedValue({ ok: true, user: { id: "acct-club", role: "user" }, access: access({ member: ["club-room"] }) });
    const res = await get();
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ code: FREE_WILLY_CODE });
  });

  it("refuses everyone without the club apps, and anyone signed out", async () => {
    for (const [label, a] of [...LOWER_SS, ...NOT_MEMBERS]) {
      auth.mockResolvedValue({ ok: true, user: { id: "acct-x", role: "user" }, access: a });
      const res = await get();
      expect(res.status, label).toBe(403);
      expect(JSON.stringify(await res.json()), label).not.toContain("indicator(");
    }
    auth.mockResolvedValue({ ok: false, error: "unauthorized", status: 401 });
    expect((await get()).status).toBe(401);
  });

  it("serves Rob's Pine Script exactly as written: v6, the Willy indicator, its signals and alerts", () => {
    expect(FREE_WILLY_CODE.startsWith("//@version=6\n")).toBe(true);
    expect(FREE_WILLY_CODE).toContain('indicator("Willy · Rob Booker", shorttitle = "Willy", overlay = false, precision = 1)');
    for (const name of ["Willy: Free Willy (Class A)", "Willy: Free Willy (any)", "Willy: Splash", "Willy: Big Splash"]) expect(FREE_WILLY_CODE).toContain(name);
    expect(FREE_WILLY_CODE.split("\n")).toHaveLength(228);
    expect(FREE_WILLY_CODE.endsWith(")\n")).toBe(true);
  });

  it("never reaches the browser: only the route imports the code", () => {
    const root = join(__dirname, "..", "..");
    const page = readFileSync(join(root, "components/chat/clubApps/ClubAppPage.tsx"), "utf8");
    expect(page).not.toMatch(/freeWillyCode/);
    expect(page).toContain('fetch("/api/chat/free-willy"');
  });
});
