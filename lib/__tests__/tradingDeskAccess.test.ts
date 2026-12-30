import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
const { auth } = vi.hoisted(() => ({ auth: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
import { GET } from "@/app/api/chat/trading-desk/route";
import { CHAT_OWNER_ENV, chatOwnerAccountId, isChatAdminBrowser, isChatOwner } from "@/lib/chatOwner";
import { chatAppsFor } from "@/lib/chatApps.server";
import { isClubAppId } from "@/lib/clubApps";

// #468/#617 The owner rule (isChatOwner) stays Rob's alone; the Trading Desk is open to Rob and
// any admin on their own signed-in browser (isChatAdminBrowser).
const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const JAMMIE = "6ad10d99-0000-4000-8000-0000000000bb";
const admin = { longboard: true, boardroom: true, shortscout: false, admin: true };
const member = { longboard: true, boardroom: true, shortscout: false, admin: false };
const rob = { ok: true as const, user: { id: ROB, email: "rob@example.test", role: "admin" as const }, access: admin, serverSession: false };
const otherAdmin = { ok: true as const, user: { id: JAMMIE, email: "jammie@example.test", role: "admin" as const }, access: admin, serverSession: false };
const plainMember = { ok: true as const, user: { id: "acct-member", email: "member@example.test", role: "user" as const }, access: member, serverSession: false };
const env = { [CHAT_OWNER_ENV]: ROB };

describe("#468 owner rule", () => {
  it("reads the owner account id, and fails closed when it is missing or malformed", () => {
    expect(chatOwnerAccountId(env)).toBe(ROB);
    expect(chatOwnerAccountId({ [CHAT_OWNER_ENV]: `  ${ROB.toUpperCase()} ` })).toBe(ROB);
    expect(chatOwnerAccountId({})).toBeNull();
    expect(chatOwnerAccountId({ [CHAT_OWNER_ENV]: "" })).toBeNull();
    expect(chatOwnerAccountId({ [CHAT_OWNER_ENV]: "rob" })).toBeNull();
    expect(chatOwnerAccountId({ [CHAT_OWNER_ENV]: `${ROB},${JAMMIE}` })).toBeNull();
    expect(isChatOwner(rob, {})).toBe(false);
  });

  it("is the owner's own signed-in browser only", () => {
    expect(isChatOwner(rob, env)).toBe(true);
    expect(isChatOwner({ ...rob, user: { id: ROB.toUpperCase() } }, env)).toBe(true);
  });

  it("refuses other admins (including chat control owners), members, bots and tokens", () => {
    expect(isChatOwner({ ...rob, user: { id: JAMMIE } }, env)).toBe(false);
    expect(isChatOwner({ ...rob, access: member }, env)).toBe(false);
    expect(isChatOwner({ ...rob, access: { ...admin, botRooms: ["social"] } }, env)).toBe(false);
    expect(isChatOwner({ ...rob, apiToken: true }, env)).toBe(false);
    expect(isChatOwner({ ...rob, agent: { id: "agent-1" } }, env)).toBe(false);
  });
});

describe("#617 admin browser rule (isChatAdminBrowser)", () => {
  it("is true for an admin browser sign-in and false for members, bots, personal API tokens, and agent tokens", () => {
    expect(isChatAdminBrowser(rob)).toBe(true);
    expect(isChatAdminBrowser(otherAdmin)).toBe(true);
    expect(isChatAdminBrowser(plainMember)).toBe(false);
    expect(isChatAdminBrowser({ ...rob, access: member })).toBe(false);
    expect(isChatAdminBrowser({ ...rob, access: { ...admin, botRooms: ["social"] } })).toBe(false);
    expect(isChatAdminBrowser({ ...otherAdmin, access: { ...admin, botRooms: ["social"] } })).toBe(false);
    expect(isChatAdminBrowser({ ...rob, apiToken: true })).toBe(false);
    expect(isChatAdminBrowser({ ...otherAdmin, apiToken: true })).toBe(false);
    expect(isChatAdminBrowser({ ...rob, agent: { id: "agent-1" } })).toBe(false);
    expect(isChatAdminBrowser({ ...otherAdmin, agent: { id: "agent-1" } })).toBe(false);
  });
});

describe("#468/#617 Trading Desk in Apps and its route", () => {
  beforeEach(() => vi.stubEnv(CHAT_OWNER_ENV, ROB));
  afterEach(() => {
    vi.unstubAllEnvs();
    auth.mockReset();
  });

  it("lists the Trading Desk in Apps for the owner and other admins, not for members, bots, or tokens", async () => {
    // #528: Gainer Balloons is listed too, for everyone with the Gainers room, and the Calendar of Events for
    // everyone with Pages, and the Booker Stock Club apps for club members; they are not what this test is about,
    // nor is the Live Chart (the Inner Circle and above).
    const apps = async (who: Parameters<typeof chatAppsFor>[0]) => (await chatAppsFor(who)).filter((app) => app !== "balloons" && app !== "calendar" && app !== "live-chart" && !isClubAppId(app));
    expect(await apps(rob)).toEqual(["reader", "trading-desk", "tasks", "superstar", "crossword"]); // Tasks: the owner's alone
    expect(await apps(otherAdmin)).toEqual(["reader", "trading-desk", "superstar", "crossword"]);
    expect(await apps({ user: { id: "acct-member" }, access: member })).toEqual(["reader", "superstar", "crossword"]);
    expect(await apps({ ...rob, apiToken: true })).toEqual(["reader", "superstar", "crossword"]);
    expect(await apps({ ...rob, agent: { id: "agent-1" } })).toEqual(["reader", "superstar", "crossword"]);
    expect(await chatAppsFor({ ...rob, access: { ...admin, botRooms: ["social"] } })).toEqual([]);
    vi.stubEnv(CHAT_OWNER_ENV, "");
    expect(await apps(rob)).toEqual(["reader", "trading-desk", "superstar", "crossword"]);
    expect(await apps({ user: { id: "acct-member" }, access: member })).toEqual(["reader", "superstar", "crossword"]);
  });

  it("serves the desk to the owner and another admin browser sign-in, read-only and not cached", async () => {
    for (const who of [rob, otherAdmin]) {
      auth.mockResolvedValue(who);
      const response = await GET();
      expect(response.status).toBe(200);
      expect(response.headers.get("cache-control")).toBe("private, no-store");
      const body = await response.json();
      if (who === rob) {
        // Only the owner ever gets the sample book.
        expect(body.desk.sample).toBe(true);
        expect(body.desk.positions.length).toBeGreaterThan(0);
      } else {
        expect(body.desk).toMatchObject({ sample: false, positions: [], orders: [], doneOrders: [], activity: [], account: { equity: null, buyingPower: null, dayPnl: null } });
      }
      expect(typeof body.serverNow).toBe("string");
      expect(body.canReadGainers).toBe(true);
    }
  });

  it("reports canReadGainers from the existing gainers-room access rule", async () => {
    vi.stubEnv("TRADING_DESK_AUDIENCE", "members");
    auth.mockResolvedValue(plainMember);
    const withGainers = await GET();
    expect(withGainers.status).toBe(200);
    expect((await withGainers.json()).canReadGainers).toBe(true);

    auth.mockResolvedValue({
      ok: true as const,
      user: { id: "acct-inner-circle", email: "inner-circle@example.test", role: "user" as const },
      // Holds the desk (BSC Inner Circle) but not the Gainers room.
      access: { longboard: false, shortscout: false, admin: false, member: ["bsc-inner-circle"] },
      serverSession: false,
    });
    const withoutGainers = await GET();
    expect(withoutGainers.status).toBe(200);
    expect((await withoutGainers.json()).canReadGainers).toBe(false);
  });

  it("answers everyone else with the same 404 as an unknown address", async () => {
    for (const who of [
      { ok: false, status: 401, error: "unauthenticated" },
      plainMember,
      { ...rob, apiToken: true },
      { ...otherAdmin, apiToken: true },
      { ...rob, agent: { id: "agent-1" } },
      { ...otherAdmin, agent: { id: "agent-1" } },
      { ...rob, access: { ...admin, botRooms: ["social"] } },
      { ...otherAdmin, access: { ...admin, botRooms: ["social"] } },
    ]) {
      auth.mockResolvedValue(who);
      const response = await GET();
      expect(response.status).toBe(404);
      expect(await response.json()).toEqual({ error: "not_found" });
    }
  });
});
