// The members' Stock Club journal (/chat/club-journal and its chart route): who gets it, and what it carries.
// The room rule is the real one (lib/chatAccess.ts); only the sign-in and the database are stand-ins.
import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { canAccessChatRoom, type ChatEntitlements } from "@/lib/chatAccess";
import { chatApiRouteAllowed } from "@/lib/chatApiToken";
import { groupClubAlerts, memberClubJournal, type ClubAlertRow } from "@/lib/club/stockClubAlerts";

const mock = vi.hoisted(() => ({ requireChatUser: vi.fn(), createChatAdminClient: vi.fn(), reads: 0 }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.requireChatUser }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: mock.createChatAdminClient }));

import { GET } from "@/app/api/chat/club/journal/chart/[day]/[ticker]/route";
import { clubJournalAccess, loadMemberClubJournal } from "@/lib/club/stockClubJournalAccess";

const NONE: ChatEntitlements = { longboard: false, boardroom: false, shortscout: false, shortscoutMember: false, admin: false };
const signedIn = (access: ChatEntitlements, role: "user" | "admin" = "user") => ({ ok: true, user: { id: "u", email: "", role }, access, serverSession: true });
const VISITORS = {
  clubBuyer: signedIn({ ...NONE, member: ["gainers", "club-room", "reader"] }),
  clubRoomOnly: signedIn({ ...NONE, member: ["club-room"] }),
  longboardMember: signedIn({ ...NONE, longboard: true }),
  admin: signedIn({ ...NONE, longboard: true, boardroom: true, admin: true }, "admin"),
  icOnly: signedIn({ ...NONE, member: ["ic"] }),
  webinarGuest: signedIn({ ...NONE, member: ["public-webinar"] }),
  noMembership: signedIn(NONE),
  botWithoutClub: signedIn({ ...NONE, botRooms: ["social"] }),
  signedOut: { ok: false, status: 401, error: "unauthenticated" },
  apiToken: { ok: false, status: 403, error: "not_available_with_api_token" },
  chatDown: { ok: false, status: 503, error: "chat_unavailable" },
};
const ALLOWED = ["clubBuyer", "clubRoomOnly", "longboardMember", "admin"] as const;
const REFUSED = ["icOnly", "webinarGuest", "noMembership", "botWithoutClub", "signedOut", "apiToken", "chatDown"] as const;

const ROWS: ClubAlertRow[] = [
  { day: "2026-12-21", ticker: "CSBR", source: "auto", created_at: "2026-12-21T12:45:00Z" },
  { day: "2026-12-18", ticker: "CNEY", source: "admin", created_at: "2026-12-18T15:40:00Z" },
  { day: "2026-12-18", ticker: "JUNS", source: "auto", created_at: "2026-12-18T12:45:00Z" },
  { day: "2026-12-10", ticker: "ABCD", source: "admin", created_at: "2026-12-10T12:45:00Z" },
];
// A stand-in for the service-role client: counts every table read, then answers with ROWS.
const db = () => {
  const query = { select: () => query, order: () => query, range: async () => ({ data: ROWS, error: null }) };
  return { from: () => ((mock.reads += 1), query) };
};
const get = (day: string, ticker: string) => GET(new NextRequest(`http://localhost/api/chat/club/journal/chart/${encodeURIComponent(day)}/${encodeURIComponent(ticker)}`), { params: Promise.resolve({ day, ticker }) });

beforeEach(() => {
  mock.requireChatUser.mockReset();
  mock.createChatAdminClient.mockReset();
  mock.createChatAdminClient.mockImplementation(db);
  mock.reads = 0;
});

describe("members' journal access is the Booker Stock Club room rule", () => {
  it("says yes exactly when the chat lets the visitor open the club room", async () => {
    for (const name of [...ALLOWED, ...REFUSED]) {
      const visitor = VISITORS[name];
      mock.requireChatUser.mockResolvedValue(visitor);
      const expected = visitor.ok && "access" in visitor ? canAccessChatRoom(visitor.access, "club") : false;
      expect((await clubJournalAccess()).ok, name).toBe(expected);
      expect(expected, name).toBe((ALLOWED as readonly string[]).includes(name));
    }
  });

  it("hands the request to the sign-in check, so an API token is judged by this route's path", async () => {
    mock.requireChatUser.mockResolvedValue(VISITORS.signedOut);
    const request = new NextRequest("http://localhost/api/chat/club/journal/chart/2026-12-21/CSBR");
    await clubJournalAccess(request);
    expect(mock.requireChatUser).toHaveBeenCalledWith(request);
  });
});

describe("a bot or a token whose rooms include the club", () => {
  // What the sign-in check would hand back if such a token ever got past the token routes list.
  const TOKENS = {
    botWithClub: { ...signedIn({ ...NONE, botRooms: ["club", "social"] }), serverSession: false, apiToken: true },
    agentWithClub: { ...signedIn({ ...NONE, botRooms: ["club"] }), serverSession: false, apiToken: true, agent: { id: "agent" } },
    memberApiToken: { ...signedIn({ ...NONE, longboard: true }), serverSession: false, apiToken: true },
    adminApiToken: { ...signedIn({ ...NONE, longboard: true, admin: true }, "admin"), serverSession: false, apiToken: true },
  };

  it("is stopped by the real token routes list: neither the chart route nor the page is on it", () => {
    expect(chatApiRouteAllowed("/api/chat/club/journal/chart/2026-12-21/CSBR")).toBe(false);
    expect(chatApiRouteAllowed("/api/chat/club/journal/chart")).toBe(false);
    expect(chatApiRouteAllowed("/chat/club-journal")).toBe(false);
    // The page has no request to hand over, which the list also refuses.
    expect(chatApiRouteAllowed(undefined)).toBe(false);
  });

  it("is refused by the journal itself too, though the room rule alone would say yes", async () => {
    expect(canAccessChatRoom(TOKENS.botWithClub.access, "club")).toBe(true);
    for (const [name, token] of Object.entries(TOKENS)) {
      mock.requireChatUser.mockResolvedValue(token);
      expect(await clubJournalAccess(), name).toEqual({ ok: false, reason: "no_access" });
      expect(await loadMemberClubJournal(), name).toEqual({ status: "no_access" });
      const res = await get("2026-12-21", "CSBR");
      expect(res.status, name).toBe(404);
      expect((await res.arrayBuffer()).byteLength, name).toBe(0);
    }
    expect(mock.createChatAdminClient).not.toHaveBeenCalled();
    expect(mock.reads).toBe(0);
  });
});

describe("members' journal page loader", () => {
  it("gives a club member and an admin the journal", async () => {
    for (const name of ALLOWED) {
      mock.requireChatUser.mockResolvedValue(VISITORS[name]);
      const journal = await loadMemberClubJournal();
      expect(journal.status, name).toBe("ok");
      if (journal.status !== "ok") continue;
      expect(journal.days.map((d) => d.day)).toEqual(["2026-12-21", "2026-12-18", "2026-12-10"]);
      expect(journal.days[0].alerts).toEqual([{ ticker: "CSBR", time: "6:45 AM CT (7:45 AM ET)", chart: { src: "/api/chat/club/journal/chart/2026-12-21/CSBR", width: 1600, height: 1255 }, note: null }]);
    }
  });

  it("gives a signed-out visitor and a signed-in visitor without the room nothing, and never reads the alerts for them", async () => {
    const expected = { icOnly: "no_access", webinarGuest: "no_access", noMembership: "no_access", botWithoutClub: "no_access", signedOut: "signed_out", apiToken: "no_access", chatDown: "unavailable" };
    for (const name of REFUSED) {
      mock.requireChatUser.mockResolvedValue(VISITORS[name]);
      expect(await loadMemberClubJournal(), name).toEqual({ status: expected[name] });
    }
    expect(mock.createChatAdminClient).not.toHaveBeenCalled();
    expect(mock.reads).toBe(0);
  });

  it("says unavailable, with no rows, when the alerts cannot be read", async () => {
    mock.requireChatUser.mockResolvedValue(VISITORS.clubBuyer);
    mock.createChatAdminClient.mockReturnValue(null);
    expect(await loadMemberClubJournal()).toEqual({ status: "unavailable" });
    const failing = { select: () => failing, order: () => failing, range: async () => ({ data: null, error: { message: "down" } }) };
    mock.createChatAdminClient.mockReturnValue({ from: () => failing });
    vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await loadMemberClubJournal()).toEqual({ status: "unavailable" });
  });
});

describe("what the members' journal carries", () => {
  const admin = groupClubAlerts(ROWS, new Date("2026-12-24T15:00:00Z"));
  const members = memberClubJournal(admin);

  it("keeps the days, the order, the symbols, the times and the notes", () => {
    expect(members.map((d) => [d.day, d.label, d.alerts.map((a) => a.ticker)])).toEqual(admin.map((d) => [d.day, d.label, d.alerts.map((a) => a.ticker)]));
    expect(members[1].alerts).toEqual([
      { ticker: "JUNS", time: "6:45 AM CT (7:45 AM ET)", chart: { src: "/api/chat/club/journal/chart/2026-12-18/JUNS", width: 1600, height: expect.any(Number) }, note: null },
      { ticker: "CNEY", time: "9:40 AM CT (10:40 AM ET)", chart: null, note: "Halted, not reopened. No chart." },
    ]);
    expect(members[2].alerts).toEqual([{ ticker: "ABCD", time: "6:45 AM CT (7:45 AM ET)", chart: null, note: null }]);
  });

  it("carries no admin-only field and no admin address", () => {
    expect(admin.some((d) => d.alerts.some((a) => a.byHand))).toBe(true);
    for (const day of members) {
      expect(Object.keys(day).sort()).toEqual(["alerts", "day", "label"]);
      for (const alert of day.alerts) expect(Object.keys(alert).sort()).toEqual(["chart", "note", "ticker", "time"]);
    }
    const text = JSON.stringify(members);
    for (const word of ["byHand", "by hand", "source", "admin", "price", "created_at"]) expect(text, word).not.toContain(word);
  });

  it("drops anything extra a row might pick up later", () => {
    const extra = admin.map((d) => ({ ...d, secret: 1, alerts: d.alerts.map((a) => ({ ...a, price: 4.2, postedBy: "someone" })) }));
    const text = JSON.stringify(memberClubJournal(extra));
    for (const word of ["secret", "price", "postedBy"]) expect(text).not.toContain(word);
  });
});

describe("members' journal chart route", () => {
  it("sends a club member and an admin the chart with private cache headers", async () => {
    for (const name of ALLOWED) {
      mock.requireChatUser.mockResolvedValue(VISITORS[name]);
      const res = await get("2026-12-21", "CSBR");
      expect(res.status, name).toBe(200);
      expect(res.headers.get("content-type")).toBe("image/webp");
      expect(res.headers.get("cache-control")).toBe("private, max-age=3600");
      expect(res.headers.get("x-content-type-options")).toBe("nosniff");
      const body = Buffer.from(await res.arrayBuffer());
      expect(body.subarray(0, 4).toString("latin1")).toBe("RIFF");
      expect(body.subarray(8, 12).toString("latin1")).toBe("WEBP");
    }
  });

  it("checks access itself on every request, and gives everyone else an empty 404 for a real chart", async () => {
    for (const name of REFUSED) {
      mock.requireChatUser.mockResolvedValue(VISITORS[name]);
      const res = await get("2026-12-21", "CSBR");
      expect(res.status, name).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(res.headers.get("content-type")).toBeNull();
      expect((await res.arrayBuffer()).byteLength, name).toBe(0);
    }
    expect(mock.requireChatUser).toHaveBeenCalledTimes(REFUSED.length);
  });

  it("gives a club member nothing for a chart that is not in the list", async () => {
    mock.requireChatUser.mockResolvedValue(VISITORS.clubBuyer);
    for (const [day, ticker] of [["2026-12-21", "ZZZZ"], ["2026-12-20", "CSBR"], ["2026-12-18", "CNEY"], ["..", "manifest.json"], ["2026-12-21", "../../../package.json"], ["2026-12-21", "CSBR.webp"], ["2026-12-21/CSBR", "CSBR"]]) {
      const res = await get(day, ticker);
      expect(res.status, `${day} ${ticker}`).toBe(404);
      expect((await res.arrayBuffer()).byteLength).toBe(0);
    }
  });
});
