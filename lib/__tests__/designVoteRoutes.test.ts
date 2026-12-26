import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { VoterPick } from "../designVote/ballot";
import type { DrawEntry } from "../designVote/draw";
import type { SavedPick } from "../designVote/results";
import type { DrawRecord } from "../designVote/store";

// The vote's routes end to end, against a store kept in memory (the real tables are covered by
// scripts/tests/chat-design-vote-database.mjs, and the lot in a browser by chat-design-vote-browser.mjs).
type EntryRow = { voterId: string; email: string; emailLower: string; completedScreens: number };
const m = vi.hoisted(() => ({
  auth: vi.fn(),
  rpc: vi.fn(),
  picks: [] as Array<{ voter: string; account: string | null; pick: { screen: string; a: string; b: string; winner: string | null } }>,
  entries: [] as Array<{ voterId: string; email: string; emailLower: string; completedScreens: number }>,
  draws: [] as Array<{ number: number; drawnBy: string; eligible: number; winners: Array<{ voter: string; email: string }>; reason: string | null }>,
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
vi.mock("@/lib/chatAdmin", async (original) => ({ ...(await original<typeof import("@/lib/chatAdmin")>()), createChatAdminClient: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/designVote/store", () => ({
  readVoterPicks: async (_db: unknown, voter: string): Promise<VoterPick[]> => m.picks.filter((row) => row.voter === voter).map((row) => row.pick),
  savePick: async (_db: unknown, voter: string, account: string | null, pick: VoterPick) => {
    const key = (p: VoterPick) => [p.screen, ...[p.a, p.b].sort()].join("|");
    if (m.picks.some((row) => row.voter === voter && key(row.pick) === key(pick))) return "duplicate";
    m.picks.push({ voter, account, pick });
    return "saved";
  },
  voterEntered: async (_db: unknown, voter: string) => m.entries.some((row) => row.voterId === voter),
  saveEntry: async (_db: unknown, entry: EntryRow) => {
    if (m.entries.some((row) => row.voterId === entry.voterId || row.emailLower === entry.emailLower)) return "duplicate";
    m.entries.push(entry);
    return "saved";
  },
  readAllPicks: async (): Promise<SavedPick[]> => m.picks.map((row) => ({ ...row.pick, voter: row.voter, member: row.account !== null })),
  readAllEntries: async (): Promise<DrawEntry[]> => m.entries.map((row) => ({ voter: row.voterId, email: row.email })),
  readDraws: async (): Promise<DrawRecord[]> => m.draws.map((row) => ({ number: row.number, at: "2026-12-26T00:00:00Z", eligible: row.eligible, winners: [row.winners[0].email, row.winners[1].email], reason: row.reason })),
  saveDraw: async (_db: unknown, draw: (typeof m.draws)[number]) => {
    if (m.draws.some((row) => row.number === draw.number)) return "taken";
    m.draws.push(draw);
    return "saved";
  },
}));
import { GET as getState } from "@/app/api/design-vote/state/route";
import { POST as postPick } from "@/app/api/design-vote/pick/route";
import { POST as postEntry } from "@/app/api/design-vote/entry/route";
import { POST as postDraw } from "@/app/api/chat/design-vote/draw/route";
import { DESIGN_VOTE_ENTRIES } from "@/content/designVote";
import type { DesignVoteState } from "../designVote/types";

const STYLES = [...new Set(DESIGN_VOTE_ENTRIES.map((entry) => entry.style))];
const ORIGIN = "https://vote.test";
let ipCount = 0;
/** A browser: keeps the cookie the server sets, and has its own address. */
function browser(ip = `198.51.100.${++ipCount}`) {
  let cookie = "";
  const send = async (handler: (req: NextRequest) => Promise<Response>, path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const response = await handler(new NextRequest(`${ORIGIN}${path}`, { method: body === undefined ? "GET" : "POST", body: body === undefined ? undefined : JSON.stringify(body), headers: { host: "vote.test", origin: ORIGIN, "x-forwarded-for": ip, ...(cookie ? { cookie } : {}), ...headers } }));
    const set = response.headers.get("set-cookie");
    if (set) cookie = set.split(";")[0];
    const text = await response.text();
    return { status: response.status, text, json: JSON.parse(text) as { state?: DesignVoteState; error?: string; message?: string; ok?: boolean } & Partial<DesignVoteState>, setCookie: set };
  };
  const self = {
    state: () => send(getState, "/api/design-vote/state"),
    pick: (body: unknown, headers?: Record<string, string>) => send(postPick, "/api/design-vote/pick", body, headers),
    entry: (body: unknown) => send(postEntry, "/api/design-vote/entry", body),
    draw: (body: unknown = {}) => send(postDraw, "/api/chat/design-vote/draw", body),
    /** Answers the pair on screen, `count` times, always choosing the left design. */
    async vote(count: number) {
      let state = (await self.state()).json as DesignVoteState;
      for (let i = 0; i < count && state.turn; i++) state = (await self.pick({ screen: state.turn.screenId, a: state.turn.left.id, b: state.turn.right.id, winner: state.turn.left.id })).json.state as DesignVoteState;
      return state;
    },
    get cookie() {
      return cookie;
    },
    set cookie(value: string) {
      cookie = value;
    },
  };
  return self;
}
const signedOut = { ok: false, status: 401, error: "unauthenticated" };
const member = (id = "22222222-2222-4222-8222-222222222222") => ({ ok: true, user: { id, role: "user" }, access: { admin: false } });
const admin = { ok: true, user: { id: "33333333-3333-4333-8333-333333333333", role: "admin" }, access: { admin: true } };
const noLeak = (text: string) => {
  for (const style of STYLES) expect(text).not.toContain(style);
  expect(text).not.toMatch(/@example\.test/);
};

beforeEach(() => {
  vi.clearAllMocks();
  m.picks.length = 0;
  m.entries.length = 0;
  m.draws.length = 0;
  m.auth.mockResolvedValue(signedOut);
  m.rpc.mockResolvedValue({ data: "ok", error: null });
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-test-secret";
  process.env.DESIGN_VOTE_TEST_FLAGS = "open,rules-final";
});

describe("design vote routes: closed", () => {
  beforeEach(() => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "";
  });

  it("the public gets 'closed' from every route, no cookie, and nothing is saved", async () => {
    const visitor = browser();
    const state = await visitor.state();
    expect([state.status, state.json.error, state.setCookie]).toEqual([403, "closed", null]);
    expect((await visitor.pick({ screen: "screen-one", a: "k7q2m9", b: "t4x8rb", winner: "k7q2m9" })).status).toBe(403);
    expect((await visitor.entry({ email: "a@example.test", agree: true })).status).toBe(403);
    m.auth.mockResolvedValue(member());
    expect((await visitor.state()).status).toBe(403);
    expect(m.picks).toEqual([]);
    expect(m.entries).toEqual([]);
  });

  it("an admin can still vote all the way through, and sees the draw form although the rules are a draft", async () => {
    m.auth.mockResolvedValue(admin);
    const rob = browser();
    const done = await rob.vote(99);
    expect(done).toMatchObject({ done: true, completed: 2, draw: { offered: true } });
    expect((await rob.entry({ email: "rob@example.test", agree: true })).json).toEqual({ ok: true, message: "You are in the draw." });
  });

  it("an API token or an agent is not an admin's sign-in", async () => {
    m.auth.mockResolvedValue({ ...admin, apiToken: true });
    expect((await browser().state()).status).toBe(403);
    m.auth.mockResolvedValue({ ...admin, agent: { id: "a" } });
    expect((await browser().state()).status).toBe(403);
  });
});

describe("design vote routes: voting, signed out", () => {
  it("a first visit gets a signed, httpOnly, Secure, SameSite=Lax voter cookie and the first pair", async () => {
    const visitor = browser();
    const first = await visitor.state();
    expect(first.status).toBe(200);
    expect(first.setCookie).toMatch(/^lb-design-voter=[0-9a-f-]{36}\.[\w-]{43};/);
    expect(first.setCookie).toMatch(/HttpOnly/i);
    expect(first.setCookie).toMatch(/Secure/i);
    expect(first.setCookie).toMatch(/SameSite=lax/i);
    expect(first.setCookie).toMatch(/Path=\/api\/design-vote/);
    expect(first.json).toMatchObject({ screens: 2, completed: 0, done: false, turn: { screenNumber: 1, pick: 1, picks: 2 } });
    // The second visit keeps the same voter: no new cookie, the same pair.
    const again = await visitor.state();
    expect(again.setCookie).toBeNull();
    expect(again.json.turn).toEqual(first.json.turn);
  });

  it("two visitors are two voters, each with their own place", async () => {
    const one = browser();
    const two = browser();
    await one.vote(3);
    expect((await one.state()).json).toMatchObject({ completed: 1, turn: { screenNumber: 2, pick: 2 } });
    expect((await two.state()).json).toMatchObject({ completed: 0, turn: { screenNumber: 1, pick: 1 } });
    expect(one.cookie).not.toBe(two.cookie);
  });

  it("picks are kept and the vote resumes after leaving, right through to the thank-you", async () => {
    const visitor = browser();
    expect(await visitor.vote(1)).toMatchObject({ turn: { screenNumber: 1, pick: 2, picks: 2 } });
    expect((await visitor.state()).json).toMatchObject({ turn: { screenNumber: 1, pick: 2, picks: 2 } });
    const done = await visitor.vote(99);
    expect(done).toMatchObject({ done: true, completed: 2, turn: null });
    expect(done.favourites.map((favourite) => typeof favourite.entry?.id)).toEqual(["string", "string"]);
    expect(m.picks.length).toBe(4);
    expect((await visitor.state()).json).toMatchObject({ done: true });
  });

  it("a skip is saved with no winner and moves on", async () => {
    const visitor = browser();
    const { turn } = (await visitor.state()).json as DesignVoteState;
    const after = await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: null });
    expect(after.status).toBe(201);
    expect(after.json.state?.turn).toMatchObject({ pick: 2 });
    expect(m.picks[0].pick.winner).toBeNull();
  });

  it("a forged cookie is not a voter: picks are refused, and a visit starts a new voter", async () => {
    const visitor = browser();
    visitor.cookie = "lb-design-voter=11111111-1111-4111-8111-111111111111.forged";
    expect((await visitor.pick({ screen: "screen-one", a: "k7q2m9", b: "t4x8rb", winner: "k7q2m9" })).status).toBe(401);
    expect((await visitor.entry({ email: "a@example.test", agree: true })).status).toBe(401);
    expect((await visitor.state()).setCookie).toMatch(/^lb-design-voter=/);
    expect(visitor.cookie).not.toContain("11111111-1111-4111-8111-111111111111");
    expect((await browser().pick({ screen: "screen-one", a: "k7q2m9", b: "t4x8rb", winner: "k7q2m9" })).status).toBe(401);
  });

  it("rejects a pick that is not the pair shown: out of order, forged, repeated, or another screen's", async () => {
    const visitor = browser();
    const { turn } = (await visitor.state()).json as DesignVoteState;
    const [a, b] = [turn?.left.id as string, turn?.right.id as string];
    const third = DESIGN_VOTE_ENTRIES.find((entry) => entry.screen === "screen-one" && entry.id !== a && entry.id !== b)?.id as string;
    const refused = await visitor.pick({ screen: "screen-one", a, b: third, winner: third });
    expect([refused.status, refused.json.error]).toEqual([409, "not_next"]);
    // The answer says where the voter really is, so the page can catch up.
    expect(refused.json.state?.turn).toEqual(turn);
    expect((await visitor.pick({ screen: "screen-two", a: "p9c5wz", b: "d2j7fs", winner: "p9c5wz" })).status).toBe(409);
    expect((await visitor.pick({ screen: "screen-one", a, b: "p9c5wz", winner: a })).status).toBe(400);
    expect((await visitor.pick({ screen: "screen-one", a, b, winner: third })).status).toBe(400);
    expect((await visitor.pick({ screen: "screen-one", a, b: a, winner: a })).status).toBe(400);
    expect((await visitor.pick("not json at all")).status).toBe(400);
    expect(m.picks).toEqual([]);
    expect((await visitor.pick({ screen: "screen-one", a, b, winner: a })).status).toBe(201);
    // The same answer again (a double tap) changes nothing, even with the other design chosen.
    expect((await visitor.pick({ screen: "screen-one", a, b, winner: b })).status).toBe(409);
    expect(m.picks.map((row) => row.pick.winner)).toEqual([a]);
  });

  it("a script cannot stuff the results: however much it sends, one voter is one ballot", async () => {
    const visitor = browser();
    await visitor.state();
    for (let round = 0; round < 3; round++) for (const a of DESIGN_VOTE_ENTRIES) for (const b of DESIGN_VOTE_ENTRIES) await visitor.pick({ screen: a.screen, a: a.id, b: b.id, winner: a.id });
    expect(m.picks.length).toBeLessThanOrEqual(4);
  });

  it("refuses a pick sent from another site", async () => {
    const visitor = browser();
    const { turn } = (await visitor.state()).json as DesignVoteState;
    const refused = await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: null }, { origin: "https://evil.example" });
    expect([refused.status, refused.json.error]).toEqual([403, "origin_not_allowed"]);
  });

  it("is blind: no style name in any answer, from the first visit to the thank-you", async () => {
    const visitor = browser();
    noLeak((await visitor.state()).text);
    for (let i = 0; i < 4; i++) {
      const { turn } = (await visitor.state()).json as DesignVoteState;
      noLeak((await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: turn?.right.id })).text);
    }
    const done = await visitor.state();
    expect(done.json.done).toBe(true);
    noLeak(done.text);
    noLeak((await visitor.pick({ screen: "screen-one", a: "k7q2m9", b: "t4x8rb", winner: "k7q2m9" })).text);
  });

  it("names the style of a voter's own favourites only when the reveal switch is on", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "open,reveal";
    const visitor = browser();
    const midway = await visitor.state();
    for (const style of STYLES) expect(midway.text).not.toContain(style);
    const done = await visitor.vote(99);
    expect(done.favourites.every((favourite) => STYLES.includes(favourite.style as string))).toBe(true);
  });

  it("notes a signed-in member's account on the pick, and never sends it back", async () => {
    m.auth.mockResolvedValue(member());
    const visitor = browser();
    const state = await visitor.vote(1);
    expect(m.picks[0].account).toBe("22222222-2222-4222-8222-222222222222");
    expect(JSON.stringify(state)).not.toContain("22222222");
    m.auth.mockResolvedValue(signedOut);
    await browser().vote(1);
    expect(m.picks[1].account).toBeNull();
  });
});

describe("design vote routes: rate limits", () => {
  it("slows one voter down after 60 picks in a minute", async () => {
    const visitor = browser();
    await visitor.state();
    const statuses = [];
    for (let i = 0; i < 62; i++) statuses.push((await visitor.pick({ screen: "screen-one", a: "k7q2m9", b: "k7q2m9", winner: null })).status);
    expect(statuses.slice(0, 60).every((status) => status === 400)).toBe(true);
    expect(statuses.slice(60)).toEqual([429, 429]);
  });

  it("slows one address down after 300 picks in a minute, whoever the voters are", async () => {
    const ip = "203.0.113.77";
    const statuses = [];
    for (let v = 0; v < 13; v++) {
      const visitor = browser(ip);
      await visitor.state();
      for (let i = 0; i < 25; i++) statuses.push((await visitor.pick({ screen: "screen-one", a: "k7q2m9", b: "k7q2m9", winner: null })).status);
    }
    expect(statuses.filter((status) => status === 429).length).toBe(25);
    expect(statuses.slice(0, 300).every((status) => status === 400)).toBe(true);
  });

  it("asks the database limiter once per new voter, with a hash of the address, and obeys a no", async () => {
    const visitor = browser("203.0.113.50");
    await visitor.vote(2);
    expect(m.rpc).toHaveBeenCalledTimes(1);
    expect(m.rpc.mock.calls[0][0]).toBe("claim_open_door_code_slot");
    expect(m.rpc.mock.calls[0][1]).toMatchObject({ p_door: "design-vote-ballot", p_ip_limit: 120, p_window_seconds: 3600 });
    expect(m.rpc.mock.calls[0][1].p_ip_hash).toMatch(/^[0-9a-f]{64}$/);
    expect(JSON.stringify(m.rpc.mock.calls)).not.toContain("203.0.113.50");
    m.rpc.mockResolvedValue({ data: "ip_rate_limited", error: null });
    const blocked = browser("203.0.113.50");
    const { turn } = (await blocked.state()).json as DesignVoteState;
    expect((await blocked.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: null })).status).toBe(429);
    expect(m.picks.length).toBe(2);
    // A voter who has already started is not asked again.
    expect((await visitor.vote(1)).completed).toBe(1);
  });

  it("a limiter that cannot answer never stops a voter", async () => {
    m.rpc.mockRejectedValue(new Error("down"));
    expect((await browser().vote(1)).turn).toMatchObject({ pick: 2 });
  });

  it("limits draw entries per voter", async () => {
    const visitor = browser();
    await visitor.vote(2);
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await visitor.entry({ email: "nope", agree: true })).status);
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429, 429]);
  });
});

describe("design vote routes: the prize draw entry", () => {
  it("is refused before a whole screen is finished, and accepted after", async () => {
    const visitor = browser();
    await visitor.vote(1);
    const early = await visitor.entry({ email: "pat@example.test", agree: true });
    expect([early.status, early.json.error]).toEqual([403, "not_yet"]);
    await visitor.vote(1);
    const entered = await visitor.entry({ email: " Pat@Example.test ", agree: true, website: "" });
    expect([entered.status, entered.json]).toEqual([200, { ok: true, message: "You are in the draw." }]);
    expect(m.entries).toEqual([{ voterId: visitor.cookie.split("=")[1].split(".")[0], email: "Pat@Example.test", emailLower: "pat@example.test", completedScreens: 1 }]);
    expect((await visitor.state()).json.draw).toMatchObject({ offered: true, entered: true });
  });

  it("needs a well formed email and the rules box ticked", async () => {
    const visitor = browser();
    await visitor.vote(2);
    expect((await visitor.entry({ email: "not-an-email", agree: true })).status).toBe(400);
    expect((await visitor.entry({ email: "pat@example.test", agree: false })).status).toBe(400);
    expect((await visitor.entry({ email: "pat@example.test" })).status).toBe(400);
    expect(m.entries).toEqual([]);
  });

  it("one entry per email and per voter, and the answer never says which it was", async () => {
    const one = browser();
    await one.vote(99);
    const first = await one.entry({ email: "pat@example.test", agree: true });
    // The same voter with another address, and another voter with the same address in capitals.
    const sameVoter = await one.entry({ email: "other@example.test", agree: true });
    const two = browser();
    await two.vote(2);
    const sameEmail = await two.entry({ email: "PAT@EXAMPLE.TEST", agree: true });
    for (const answer of [sameVoter, sameEmail]) expect([answer.status, answer.text]).toEqual([first.status, first.text]);
    expect(m.entries.map((row) => row.emailLower)).toEqual(["pat@example.test"]);
    // The second voter is not told they are "in": their address was someone else's entry.
    expect((await two.state()).json.draw?.entered).toBe(false);
  });

  it("the hidden field traps a script: same answer, nothing saved", async () => {
    const visitor = browser();
    await visitor.vote(2);
    const trapped = await visitor.entry({ email: "bot@example.test", agree: true, website: "https://spam.example" });
    expect([trapped.status, trapped.json]).toEqual([200, { ok: true, message: "You are in the draw." }]);
    expect(m.entries).toEqual([]);
  });

  it("while the rules are a draft the form is not offered and the route refuses (admins excepted)", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "open";
    const visitor = browser();
    const done = await visitor.vote(99);
    expect(done.draw).toMatchObject({ offered: false, entered: false });
    const refused = await visitor.entry({ email: "pat@example.test", agree: true });
    expect([refused.status, refused.json.error]).toEqual([403, "draw_not_open"]);
    expect(m.entries).toEqual([]);
    m.auth.mockResolvedValue(admin);
    const rob = browser();
    expect((await rob.vote(99)).draw.offered).toBe(true);
    expect((await rob.entry({ email: "rob@example.test", agree: true })).status).toBe(200);
  });

  it("no public route ever sends an email address back", async () => {
    const one = browser();
    await one.vote(99);
    const answers = [await one.entry({ email: "pat@example.test", agree: true }), await one.entry({ email: "pat@example.test", agree: true }), await one.state()];
    const two = browser();
    await two.vote(99);
    answers.push(await two.entry({ email: "pat@example.test", agree: true }), await two.entry({ email: "sam@example.test", agree: true }), await two.state(), await two.pick({ screen: "screen-one", a: "k7q2m9", b: "t4x8rb", winner: null }));
    for (const answer of answers) {
      expect(answer.text).not.toMatch(/pat@|sam@|example\.test/i);
      expect(answer.setCookie ?? "").not.toMatch(/pat|sam/i);
    }
  });

  it("refuses an entry sent from another site", async () => {
    const response = await postEntry(new NextRequest(`${ORIGIN}/api/design-vote/entry`, { method: "POST", body: "{}", headers: { host: "vote.test", origin: "https://evil.example" } }));
    expect(response.status).toBe(403);
  });
});

describe("design vote routes: the admin's draw", () => {
  /** Voters who enter: `finish` says whether each finished every screen. */
  async function enter(people: Array<[string, boolean]>) {
    for (const [name, finish] of people) {
      const visitor = browser();
      await visitor.vote(finish ? 99 : 2);
      await visitor.entry({ email: `${name}@example.test`, agree: true });
    }
  }

  it("is not there for the public or for members, and they learn nothing from it", async () => {
    await enter([["ann", true], ["bob", true]]);
    const signedOutAnswer = await browser().draw();
    expect(signedOutAnswer.status).toBe(401);
    m.auth.mockResolvedValue(member());
    const memberAnswer = await browser().draw();
    expect(memberAnswer.status).toBe(404);
    m.auth.mockResolvedValue({ ...admin, apiToken: true });
    expect((await browser().draw()).status).toBe(404);
    for (const answer of [signedOutAnswer, memberAnswer]) noLeak(answer.text);
    expect(m.draws).toEqual([]);
  });

  it("draws two different winners from the entries that finished every screen, and records it", async () => {
    await enter([["ann", true], ["bob", false], ["cat", true], ["dan", false], ["eve", true]]);
    m.auth.mockResolvedValue(admin);
    const answer = await browser().draw();
    expect([answer.status, answer.json]).toEqual([201, { ok: true, draw: 1 }]);
    // The winners are in the record (the admin page reads them there), not in the answer.
    expect(answer.text).not.toContain("@");
    expect(m.draws.length).toBe(1);
    const [draw] = m.draws;
    expect(draw).toMatchObject({ number: 1, drawnBy: admin.user.id, eligible: 3, reason: null });
    const winners = draw.winners.map((winner) => winner.email);
    expect(new Set(winners).size).toBe(2);
    for (const winner of winners) expect(["ann@example.test", "cat@example.test", "eve@example.test"]).toContain(winner);
  });

  it("cannot be run again by accident: a second plain draw is refused and the first stands", async () => {
    await enter([["ann", true], ["cat", true], ["eve", true]]);
    m.auth.mockResolvedValue(admin);
    await browser().draw();
    const first = JSON.stringify(m.draws);
    const again = await browser().draw();
    expect([again.status, again.json.error]).toEqual([409, "already_drawn"]);
    expect(JSON.stringify(m.draws)).toBe(first);
  });

  it("drawing again is its own action, needs a reason, and is recorded beside the first", async () => {
    await enter([["ann", true], ["cat", true], ["eve", true]]);
    m.auth.mockResolvedValue(admin);
    expect((await browser().draw({ redraw: true, reason: "No draw yet" })).json.error).toBe("no_draw_yet");
    await browser().draw();
    expect((await browser().draw({ redraw: true })).json.error).toBe("reason_needed");
    expect((await browser().draw({ redraw: true, reason: " " })).json.error).toBe("reason_needed");
    expect((await browser().draw({ redraw: "yes", reason: "A winner did not answer" })).json.error).toBe("already_drawn");
    const again = await browser().draw({ redraw: true, reason: "A winner did not answer" });
    expect([again.status, again.json]).toEqual([201, { ok: true, draw: 2 }]);
    expect(m.draws.map((draw) => [draw.number, draw.reason])).toEqual([[1, null], [2, "A winner did not answer"]]);
  });

  it("does not draw with fewer than two entries that can win", async () => {
    await enter([["ann", true], ["bob", false], ["dan", false]]);
    m.auth.mockResolvedValue(admin);
    const answer = await browser().draw();
    expect([answer.status, answer.json.error]).toEqual([409, "too_few"]);
    expect(m.draws).toEqual([]);
  });

  it("refuses a draw sent from another site", async () => {
    m.auth.mockResolvedValue(admin);
    const response = await postDraw(new NextRequest(`${ORIGIN}/api/chat/design-vote/draw`, { method: "POST", body: "{}", headers: { host: "vote.test", origin: "https://evil.example" } }));
    expect(response.status).toBe(403);
  });
});
