import { NextRequest } from "next/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { GET as readIssue } from "@/app/api/chat/big-trades/[slug]/route";
import { GET as listRoute } from "@/app/api/chat/big-trades/route";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), from: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({ from: mocks.from }) }));

const row = (slug: string, released_at: string | null) => ({
  slug, title: "Issue " + slug, line: "A line", issue_date: "2027-01-01", released_at, markdown: "# Text of " + slug, charts: {},
});
const hour = 3_600_000;
const ROWS = [
  row("out", new Date(Date.now() - hour).toISOString()),
  row("draft", null),
  row("later", new Date(Date.now() + hour).toISOString()),
];
/** Just enough of the database client: a list, or one row by its slug. */
const table = (error: { message: string } | null = null, rows = ROWS) => {
  let slug = "";
  const query = {
    select: () => query,
    order: () => query,
    eq: (_: string, value: string) => ((slug = value), query),
    maybeSingle: async () => ({ data: error ? null : (ROWS.find((r) => r.slug === slug) ?? null), error }),
    then: (done: (value: unknown) => unknown) => Promise.resolve({ data: error ? null : rows, error }).then(done),
  };
  return query;
};
const signIn = (access: Record<string, unknown>, extra = {}) =>
  mocks.auth.mockResolvedValue({ ok: true, user: { id: "a" }, access: { admin: false, longboard: false, shortscout: false, ...access }, ...extra });
const list = () => listRoute(new NextRequest("https://chat.test/api/chat/big-trades"));
const read = (slug: string) =>
  readIssue(new NextRequest("https://chat.test/api/chat/big-trades/" + slug), { params: Promise.resolve({ slug }) });

beforeEach(() => {
  mocks.auth.mockReset();
  mocks.from.mockReset().mockImplementation(() => table());
});

describe("Big Trades issues", () => {
  it.each([["Inner Circle", { member: ["bsc-inner-circle"] }], ["Longboard", { longboard: true }], ["SS Mastermind", { shortscout: true }]])(
    "%s members get released issues only",
    async (_, access) => {
      signIn(access);
      const res = await list();
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect((await res.json()).issues.map((i: { slug: string }) => i.slug)).toEqual(["out"]);
      expect(await (await read("out")).json()).toEqual({ markdown: "# Text of out", charts: { tiles: [] } });
      for (const slug of ["draft", "later", "none"]) {
        const refused = await read(slug);
        expect(refused.status, slug).toBe(404);
        expect(await refused.text()).not.toContain("Text of");
      }
    },
  );
  it("gives the day alone, however the database writes it", async () => {
    signIn({ longboard: true });
    mocks.from.mockImplementation(() => table(null, [{ ...ROWS[0], issue_date: "2027-01-01T00:00:00.000Z" }]));
    expect((await (await list()).json()).issues[0].date).toBe("2027-01-01");
  });
  it("admins also see the ones not released", async () => {
    signIn({ admin: true });
    expect((await (await list()).json()).issues.map((i: { released: boolean }) => i.released)).toEqual([true, false, false]);
    expect((await read("draft")).status).toBe(200);
  });
  it.each([
    ["club only", { member: ["club-room", "gainers"] }, {}],
    ["IC only", { member: ["ic"] }, {}],
    ["a lower ShortScout tier", { shortscoutMember: true }, {}],
    ["a bot", { longboard: true, botRooms: ["main"] }, {}],
    ["an API token", { longboard: true }, { apiToken: true }],
    ["an agent", { longboard: true }, { agent: true }],
  ])("%s is refused before anything is read", async (_, access, extra) => {
    signIn(access, extra);
    expect((await list()).status).toBe(403);
    expect((await read("out")).status).toBe(403);
    expect(mocks.from).not.toHaveBeenCalled();
  });
  it("signed out is 401, and a database failure is 503", async () => {
    mocks.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });
    expect((await list()).status).toBe(401);
    signIn({ longboard: true });
    vi.spyOn(console, "error").mockImplementation(() => {});
    mocks.from.mockImplementation(() => table({ message: "down" }));
    expect((await list()).status).toBe(503);
    expect((await read("out")).status).toBe(503);
  });
});
