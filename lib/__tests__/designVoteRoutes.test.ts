import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { PickMeasure, VoterPick } from "../designVote/ballot";
import type { CommunityResults } from "../designVote/community";
import type { DrawEntry } from "../designVote/draw";
import type { SavedPick } from "../designVote/results";
import type { DrawRecord } from "../designVote/store";

// The vote's routes end to end, against a store kept in memory (the real tables are covered by
// scripts/tests/chat-design-vote-database.mjs, and the lot in a browser by chat-design-vote-browser.mjs).
type EntryRow = { voterId: string; email: string; emailLower: string; completedScreens: number; at?: string };
const m = vi.hoisted(() => ({
  auth: vi.fn(),
  rpc: vi.fn(),
  picks: [] as Array<{ voter: string; account: string | null; pick: { screen: string; a: string; b: string; winner: string | null }; measure: { decisionMs: number | null; winnerSide: "left" | "right" | null; device: "phone" | "tablet" | "desktop" | null }; at: string }>,
  comments: [] as Array<{ voter: string; body: string }>,
  clicks: [] as string[],
  reads: 0,
  entries: [] as Array<{ voterId: string; email: string; emailLower: string; completedScreens: number; at?: string }>,
  draws: [] as Array<{ number: number; drawnBy: string; eligible: number; winners: Array<{ voter: string; email: string }>; reason: string | null }>,
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: m.auth }));
vi.mock("@/lib/chatAdmin", async (original) => ({ ...(await original<typeof import("@/lib/chatAdmin")>()), createChatAdminClient: () => ({ rpc: m.rpc }) }));
vi.mock("@/lib/designVote/store", () => ({
  readVoterPicks: async (_db: unknown, voter: string): Promise<VoterPick[]> => m.picks.filter((row) => row.voter === voter).map((row) => row.pick),
  savePick: async (_db: unknown, voter: string, account: string | null, pick: VoterPick, measure: PickMeasure) => {
    const key = (p: VoterPick) => [p.screen, ...[p.a, p.b].sort()].join("|");
    if (m.picks.some((row) => row.voter === voter && key(row.pick) === key(pick))) return "duplicate";
    m.picks.push({ voter, account, pick, measure, at: new Date(Date.now()).toISOString() });
    return "saved";
  },
  voterCommented: async (_db: unknown, voter: string) => m.comments.some((row) => row.voter === voter),
  saveComment: async (_db: unknown, voter: string, body: string) => {
    if (m.comments.some((row) => row.voter === voter)) return "duplicate";
    m.comments.push({ voter, body });
    return "saved";
  },
  readComments: async () => m.comments.map((row) => ({ body: row.body, at: "2026-12-26T00:00:00Z" })),
  saveOfferClick: async (_db: unknown, voter: string) => {
    if (!m.clicks.includes(voter)) m.clicks.push(voter);
  },
  countOfferClicks: async () => m.clicks.length,
  voterEntered: async (_db: unknown, voter: string) => m.entries.some((row) => row.voterId === voter),
  saveEntry: async (_db: unknown, entry: EntryRow) => {
    // As the table: one entry per voter; the same address from another voter is saved too.
    if (m.entries.some((row) => row.voterId === entry.voterId)) return "duplicate";
    m.entries.push({ ...entry, at: new Date(Date.UTC(2026, 11, 26, 12, 0, m.entries.length)).toISOString() });
    return "saved";
  },
  readAllPicks: async (): Promise<SavedPick[]> => {
    m.reads += 1;
    return m.picks.map((row) => ({ ...row.pick, voter: row.voter, member: row.account !== null, ms: row.measure.decisionMs, side: row.measure.winnerSide, device: row.measure.device, at: row.at }));
  },
  readAllEntries: async (): Promise<DrawEntry[]> => m.entries.map((row) => ({ voter: row.voterId, email: row.email, emailLower: row.emailLower, at: row.at as string })),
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
import { POST as postComment } from "@/app/api/design-vote/comment/route";
import { GET as getEveryone } from "@/app/api/design-vote/everyone/route";
import { POST as postOfferClick } from "@/app/api/design-vote/offer-click/route";
import { POST as postDraw } from "@/app/api/chat/design-vote/draw/route";
import { GET as getExport } from "@/app/api/chat/design-vote/export/route";
import { DESIGN_VOTE_ENTRIES, DESIGN_VOTE_OFFER_URL } from "@/content/designVote";
import { DESIGN_VOTE_CLOSES_AT } from "@/content/designVoteRules";
import type { DesignVoteState } from "../designVote/types";

const STYLES = [...new Set(DESIGN_VOTE_ENTRIES.map((entry) => entry.style))];
// The real vote: three screens of ten designs, so nine picks a screen and 27 in all.
const ROOM = DESIGN_VOTE_ENTRIES.filter((entry) => entry.screen === "room").map((entry) => entry.id);
const SIX = DESIGN_VOTE_ENTRIES.filter((entry) => entry.screen === "six").map((entry) => entry.id);
const PER_SCREEN = 9;
const ALL_PICKS = 27;
/** A well formed pick that is (almost never) the pair on screen. */
const SOME_PICK = { screen: "room", a: ROOM[0], b: ROOM[1], winner: ROOM[0] };
const OTHER_SCREEN_PICK = { screen: "six", a: SIX[0], b: SIX[1], winner: SIX[0] };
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
    return { status: response.status, text, json: JSON.parse(text) as { state?: DesignVoteState; error?: string; message?: string; ok?: boolean; ready?: boolean } & Partial<DesignVoteState>, setCookie: set };
  };
  const self = {
    state: () => send(getState, "/api/design-vote/state"),
    pick: (body: unknown, headers?: Record<string, string>) => send(postPick, "/api/design-vote/pick", body, headers),
    /** An admin's preview: the page holds the picks and sends them back with each new one. */
    async preview(count: number, held: unknown[] = []) {
      let state = (await self.state()).json as DesignVoteState;
      for (let i = 0; i < count && state.turn; i++) {
        const pick = { screen: state.turn.screenId, a: state.turn.left.id, b: state.turn.right.id, winner: state.turn.left.id };
        state = (await self.pick({ ...pick, previewPicks: held })).json.state as DesignVoteState;
        held.push(pick);
      }
      return { state, held };
    },
    entry: (body: unknown) => send(postEntry, "/api/design-vote/entry", body),
    comment: (body: unknown, headers?: Record<string, string>) => send(postComment, "/api/design-vote/comment", body, headers),
    everyone: () => send(getEveryone, "/api/design-vote/everyone"),
    click: (headers?: Record<string, string>) => send(postOfferClick, "/api/design-vote/offer-click", {}, headers),
    get voterId() {
      return cookie.split("=")[1]?.split(".")[0] ?? "";
    },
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
const clubMember = { ok: true, user: { id: "44444444-4444-4444-8444-444444444444", role: "user" }, access: { admin: false, member: ["club-room"] } };
const admin = { ok: true, user: { id: "33333333-3333-4333-8333-333333333333", role: "admin" }, access: { admin: true } };
const noLeak = (text: string) => {
  for (const style of STYLES) expect(text).not.toContain(style);
  expect(text).not.toContain('"style"');
  expect(text).not.toMatch(/@example\.test/);
};
// Each test starts two minutes after the last one, so the in-memory limits and the 60-second copy
// of "How everyone voted" never carry over from one test to the next.
let clock = Date.parse("2026-12-27T15:00:00Z");

beforeEach(() => {
  vi.clearAllMocks();
  m.picks.length = 0;
  m.entries.length = 0;
  m.draws.length = 0;
  m.comments.length = 0;
  m.clicks.length = 0;
  m.reads = 0;
  clock += 120_000;
  vi.spyOn(Date, "now").mockImplementation(() => clock);
  m.auth.mockResolvedValue(signedOut);
  m.rpc.mockResolvedValue({ data: "ok", error: null });
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic-test-secret";
  // No test switches: the vote as the content files ship it (open, names for finished voters, final rules, offer on).
  process.env.DESIGN_VOTE_TEST_FLAGS = "";
});

describe("design vote routes: closed", () => {
  beforeEach(() => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "closed,draft-rules";
  });

  it("the public gets 'closed' from every route, no cookie, and nothing is saved", async () => {
    const visitor = browser();
    const state = await visitor.state();
    expect([state.status, state.json.error, state.setCookie]).toEqual([403, "closed", null]);
    expect((await visitor.pick(SOME_PICK)).status).toBe(403);
    expect((await visitor.entry({ email: "a@example.test", agree: true })).status).toBe(403);
    expect((await visitor.comment({ text: "I liked the calm ones." })).status).toBe(403);
    expect((await visitor.everyone()).status).toBe(403);
    expect((await visitor.click()).status).toBe(403);
    m.auth.mockResolvedValue(member());
    expect((await visitor.state()).status).toBe(403);
    expect(m.picks).toEqual([]);
    expect(m.entries).toEqual([]);
    expect(m.comments).toEqual([]);
    expect(m.clicks).toEqual([]);
  });

  it("an admin gets a working preview, all the way through, and nothing at all is saved", async () => {
    m.auth.mockResolvedValue(admin);
    const rob = browser();
    const first = await rob.state();
    expect([first.status, first.setCookie]).toEqual([200, null]);
    expect(first.json).toMatchObject({ preview: true, screens: 3, completed: 0, finale: null, turn: { screenNumber: 1, pick: 1, picks: PER_SCREEN } });
    const midway = await rob.preview(PER_SCREEN);
    expect(midway.state).toMatchObject({ preview: true, completed: 1, turn: { screenNumber: 2, pick: 1 }, draw: { offered: true, entered: false } });
    const { state: done } = await rob.preview(99, midway.held);
    expect(done).toMatchObject({ preview: true, done: true, completed: 3, draw: { offered: true } });
    expect(done.finale?.map((screen) => typeof screen.favourite?.id)).toEqual(["string", "string", "string"]);
    // The question and "How everyone voted" answer politely, and keep nothing.
    expect((await rob.comment({ text: "Just looking." })).json).toEqual({ ok: true, message: "Thank you. That helps." });
    expect((await rob.comment({ text: "" })).status).toBe(400);
    expect((await rob.everyone()).json).toMatchObject({ ready: false, preview: true });
    expect((await rob.click()).json).toEqual({ ok: true });
    expect(m.comments).toEqual([]);
    expect(m.clicks).toEqual([]);
    expect(m.reads).toBe(0);
    // The draw form works too (draft rules, admin), and is checked like the real one.
    expect((await rob.entry({ email: "rob@example.test", agree: true })).json).toEqual({ ok: true, message: "You are in the draw." });
    expect((await rob.entry({ email: "not-an-email", agree: true })).status).toBe(400);
    expect((await rob.entry({ email: "rob@example.test", agree: false })).status).toBe(400);
    // Nothing was written, no limiter slot was taken, and no voter cookie was handed out.
    expect(m.picks).toEqual([]);
    expect(m.entries).toEqual([]);
    expect(m.rpc).not.toHaveBeenCalled();
    expect(rob.cookie).toBe("");
    // The page holds the preview: a fresh visit starts again from the first pair.
    expect((await rob.state()).json).toMatchObject({ preview: true, completed: 0, turn: { screenNumber: 1, pick: 1 } });
  });

  it("the preview checks picks like the real vote, and stays blind", async () => {
    m.auth.mockResolvedValue(admin);
    const rob = browser();
    const { turn } = (await rob.state()).json as DesignVoteState;
    const [a, b] = [turn?.left.id as string, turn?.right.id as string];
    const third = ROOM.find((id) => id !== a && id !== b) as string;
    expect((await rob.pick({ screen: "room", a, b: third, winner: third, previewPicks: [] })).status).toBe(409);
    expect((await rob.pick({ screen: "room", a, b, winner: third, previewPicks: [] })).status).toBe(400);
    // Held picks that make no sense are ignored, not trusted.
    const junk = [null, 5, "x", { screen: 1 }, OTHER_SCREEN_PICK, { screen: "room", a, b: "made-up", winner: a }];
    const after = await rob.pick({ screen: "room", a, b, winner: a, previewPicks: junk });
    expect(after.status).toBe(201);
    expect(after.json.state).toMatchObject({ preview: true, completed: 0, turn: { screenNumber: 1, pick: 2 } });
    expect((await rob.pick({ screen: "room", a, b, winner: a, previewPicks: "not a list" })).status).toBe(201);
    noLeak(after.text);
    expect(m.picks).toEqual([]);
  });

  it("once the vote is open an admin is a voter like anyone else: saved, not a preview", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "";
    m.auth.mockResolvedValue(admin);
    const rob = browser();
    expect(await rob.vote(1)).toMatchObject({ preview: false });
    expect(m.picks.length).toBe(1);
    // And previewPicks from a browser means nothing when the vote is open.
    const { turn } = (await rob.state()).json as DesignVoteState;
    const skipAhead = [{ screen: "room", a: turn?.left.id, b: turn?.right.id, winner: turn?.left.id }];
    expect((await rob.pick({ ...OTHER_SCREEN_PICK, previewPicks: skipAhead })).status).toBe(409);
    expect(m.picks.length).toBe(1);
  });

  it("an API token or an agent is not an admin's sign-in", async () => {
    m.auth.mockResolvedValue({ ...admin, apiToken: true });
    expect((await browser().state()).status).toBe(403);
    m.auth.mockResolvedValue({ ...admin, agent: { id: "a" } });
    expect((await browser().state()).status).toBe(403);
  });
});

describe("design vote routes: after the closing time", () => {
  const closes = Date.parse(DESIGN_VOTE_CLOSES_AT);
  const ENDED = { error: "ended", message: "Voting has closed. Thank you." };

  it("every public route refuses, for a visitor, a voter part-way, a member and an admin alike, and nothing is saved", async () => {
    const voter = browser();
    await voter.vote(PER_SCREEN);
    const { turn } = (await voter.state()).json as DesignVoteState;
    const saved = m.picks.length;
    vi.spyOn(Date, "now").mockImplementation(() => closes + 60_000);
    for (const who of [signedOut, member(), admin]) {
      m.auth.mockResolvedValue(who);
      const fresh = browser();
      const answers = [await fresh.state(), await voter.state(), await voter.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: turn?.left.id }), await voter.entry({ email: "late@example.test", agree: true }), await voter.comment({ text: "Too late." }), await voter.everyone(), await voter.click()];
      for (const answer of answers) {
        expect([answer.status, answer.json]).toEqual([403, ENDED]);
        expect(answer.setCookie).toBeNull();
      }
    }
    expect(m.picks.length).toBe(saved);
    expect([m.entries, m.comments, m.clicks]).toEqual([[], [], []]);
  });

  it("is still open through the closing minute itself", async () => {
    vi.spyOn(Date, "now").mockImplementation(() => closes + 59_000);
    const voter = browser();
    expect(await voter.vote(1)).toMatchObject({ turn: { pick: 2 } });
    expect(m.picks.length).toBe(1);
  });

  it("the test switch closes it the same way", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "ended";
    const answer = await browser().state();
    expect([answer.status, answer.json]).toEqual([403, ENDED]);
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
    expect(first.json).toMatchObject({ preview: false, screens: 3, completed: 0, done: false, finale: null, offer: null, commented: false, turn: { screenId: "room", screenLabel: "The main room, on a computer", screenNumber: 1, pick: 1, picks: PER_SCREEN } });
    // The second visit keeps the same voter: no new cookie, the same pair.
    const again = await visitor.state();
    expect(again.setCookie).toBeNull();
    expect(again.json.turn).toEqual(first.json.turn);
  });

  it("two visitors are two voters, each with their own place", async () => {
    const one = browser();
    const two = browser();
    await one.vote(PER_SCREEN + 1);
    expect((await one.state()).json).toMatchObject({ completed: 1, turn: { screenNumber: 2, pick: 2 } });
    expect((await two.state()).json).toMatchObject({ completed: 0, turn: { screenNumber: 1, pick: 1 } });
    expect(one.cookie).not.toBe(two.cookie);
  });

  it("picks are kept and the vote resumes after leaving, right through to the thank-you", async () => {
    const visitor = browser();
    expect(await visitor.vote(1)).toMatchObject({ turn: { screenNumber: 1, pick: 2, picks: PER_SCREEN } });
    expect((await visitor.state()).json).toMatchObject({ turn: { screenNumber: 1, pick: 2, picks: PER_SCREEN } });
    expect(await visitor.vote(PER_SCREEN + 3)).toMatchObject({ completed: 1, turn: { screenId: "six", screenNumber: 2, pick: 5 } });
    const done = await visitor.vote(99);
    expect(done).toMatchObject({ done: true, completed: 3, turn: null });
    expect(done.finale?.map((screen) => [screen.id, typeof screen.favourite?.id, screen.all.length])).toEqual([["room", "string", 10], ["six", "string", 10], ["phone-room", "string", 10]]);
    // The final's loser and the semi-final's (with ten designs the other finalist sat that round out).
    expect(done.finale?.map((screen) => screen.runnersUp.length)).toEqual([2, 2, 2]);
    expect(m.picks.length).toBe(ALL_PICKS);
    expect((await visitor.state()).json).toMatchObject({ done: true });
  });

  it("saves what was measured about a pick: the time taken, the winner's side, and phone, tablet or desktop", async () => {
    const visitor = browser();
    const pickWith = async (winner: "left" | "right" | null, extra: Record<string, unknown>) => {
      const { turn } = (await visitor.state()).json as DesignVoteState;
      await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: winner === null ? null : winner === "left" ? turn?.left.id : turn?.right.id, ...extra }, { "user-agent": "SecretBrowser/9.9" });
    };
    await pickWith("left", { decisionMs: 2345, width: 390 });
    await pickWith("right", { decisionMs: 9_999_999, width: 820 });
    await pickWith(null, { decisionMs: 100, width: 1440 });
    await pickWith("right", { winnerSide: "left" });
    await pickWith("left", { decisionMs: "quick", width: -1 });
    expect(m.picks.map((row) => row.measure)).toEqual([
      { decisionMs: 2345, winnerSide: "left", device: "phone" },
      { decisionMs: 600_000, winnerSide: "right", device: "tablet" },
      { decisionMs: 100, winnerSide: null, device: "desktop" },
      { decisionMs: null, winnerSide: "right", device: null },
      { decisionMs: null, winnerSide: "left", device: null },
    ]);
    // No browser name is kept anywhere.
    expect(JSON.stringify(m.picks)).not.toContain("SecretBrowser");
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
    expect((await visitor.pick(SOME_PICK)).status).toBe(401);
    expect((await visitor.entry({ email: "a@example.test", agree: true })).status).toBe(401);
    expect((await visitor.comment({ text: "Hello" })).status).toBe(401);
    expect((await visitor.everyone()).status).toBe(401);
    expect((await visitor.state()).setCookie).toMatch(/^lb-design-voter=/);
    expect(visitor.cookie).not.toContain("11111111-1111-4111-8111-111111111111");
    expect((await browser().pick(SOME_PICK)).status).toBe(401);
  });

  it("rejects a pick that is not the pair shown: out of order, forged, repeated, or another screen's", async () => {
    const visitor = browser();
    const { turn } = (await visitor.state()).json as DesignVoteState;
    const [a, b] = [turn?.left.id as string, turn?.right.id as string];
    const third = ROOM.find((id) => id !== a && id !== b) as string;
    const refused = await visitor.pick({ screen: "room", a, b: third, winner: third });
    expect([refused.status, refused.json.error]).toEqual([409, "not_next"]);
    // The answer says where the voter really is, so the page can catch up.
    expect(refused.json.state?.turn).toEqual(turn);
    expect((await visitor.pick(OTHER_SCREEN_PICK)).status).toBe(409);
    expect((await visitor.pick({ screen: "room", a, b: SIX[0], winner: a })).status).toBe(400);
    expect((await visitor.pick({ screen: "room", a, b, winner: third })).status).toBe(400);
    expect((await visitor.pick({ screen: "room", a, b: a, winner: a })).status).toBe(400);
    expect((await visitor.pick("not json at all")).status).toBe(400);
    expect(m.picks).toEqual([]);
    expect((await visitor.pick({ screen: "room", a, b, winner: a })).status).toBe(201);
    // The same answer again (a double tap) changes nothing, even with the other design chosen.
    expect((await visitor.pick({ screen: "room", a, b, winner: b })).status).toBe(409);
    expect(m.picks.map((row) => row.pick.winner)).toEqual([a]);
  });

  it("a script cannot stuff the results: however much it sends, one voter is one ballot", async () => {
    const visitor = browser();
    await visitor.state();
    // Every pair of the first screen, both ways round, over and over, with time passing so the
    // per-minute limit is not what stops it: only the pair on screen ever gets in.
    for (let round = 0; round < 12; round++) {
      clock += 61_000;
      for (const a of ROOM.slice(0, 7)) for (const b of ROOM.slice(0, 7)) await visitor.pick({ screen: "room", a, b, winner: a });
    }
    const mine = m.picks.filter((row) => row.voter === visitor.voterId);
    expect(mine.length).toBe(m.picks.length);
    expect(mine.length).toBeLessThanOrEqual(PER_SCREEN);
    expect(new Set(mine.map((row) => [row.pick.a, row.pick.b].sort().join("|"))).size).toBe(mine.length);
  });

  it("refuses a pick sent from another site", async () => {
    const visitor = browser();
    const { turn } = (await visitor.state()).json as DesignVoteState;
    const refused = await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: null }, { origin: "https://evil.example" });
    expect([refused.status, refused.json.error]).toEqual([403, "origin_not_allowed"]);
  });

  it("with the reveal switch off there is no code name in any answer, from the first visit to the thank-you", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "no-reveal";
    const visitor = browser();
    noLeak((await visitor.state()).text);
    for (let i = 0; i < ALL_PICKS; i++) {
      const { turn } = (await visitor.state()).json as DesignVoteState;
      noLeak((await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: turn?.right.id })).text);
    }
    const done = await visitor.state();
    expect(done.json.done).toBe(true);
    expect(done.json.finale?.length).toBe(3);
    noLeak(done.text);
    noLeak((await visitor.pick(SOME_PICK)).text);
  });

  it("a voter who has not finished every screen gets no code name from any route, right up to the last pick", async () => {
    const visitor = browser();
    for (let i = 0; i < ALL_PICKS; i++) {
      const before = await visitor.state();
      noLeak(before.text);
      expect(before.json.finale).toBeNull();
      const turn = before.json.turn as NonNullable<DesignVoteState["turn"]>;
      if (i === ALL_PICKS - 1) {
        // One pick short of the end: every route, and every way of asking, still says nothing.
        const others = [await visitor.pick(SOME_PICK), await visitor.pick(OTHER_SCREEN_PICK), await visitor.pick({ screen: turn.screenId, a: turn.left.id, b: turn.right.id, winner: "made-up" }), await visitor.entry({ email: "pat@example.test", agree: true }), await visitor.entry({ email: "nope", agree: true }), await visitor.comment({ text: "Which is which?" }), await visitor.everyone(), await visitor.click()];
        for (const answer of others) noLeak(answer.text.replace("pat@example.test", ""));
        expect([others[5].status, others[5].json.error]).toEqual([403, "not_yet"]);
        expect([others[6].status, others[6].json]).toEqual([403, { error: "not_yet" }]);
        expect(m.comments).toEqual([]);
        expect(m.clicks).toEqual([]);
        expect(m.reads).toBe(0);
        break;
      }
      const after = await visitor.pick({ screen: turn.screenId, a: turn.left.id, b: turn.right.id, winner: turn.left.id });
      noLeak(after.text);
    }
  });

  it("a voter who has finished every screen gets the code names: favourite, runners-up and every design", async () => {
    const visitor = browser();
    await visitor.vote(ALL_PICKS - 1);
    const { turn } = (await visitor.state()).json as DesignVoteState;
    // The answer to the last pick is the first to carry names.
    const last = await visitor.pick({ screen: turn?.screenId, a: turn?.left.id, b: turn?.right.id, winner: turn?.left.id });
    const styleOf = (id?: string) => DESIGN_VOTE_ENTRIES.find((entry) => entry.id === id)?.style;
    for (const state of [last.json.state as DesignVoteState, (await visitor.state()).json as DesignVoteState]) {
      expect(state.done).toBe(true);
      for (const screen of state.finale ?? []) {
        expect(screen.favourite?.style).toBe(styleOf(screen.favourite?.id));
        for (const entry of [...screen.runnersUp, ...screen.all]) expect(entry.style).toBe(styleOf(entry.id));
        expect(screen.all.map((entry) => entry.style).sort()).toEqual([...STYLES].sort());
        expect(screen.all.filter((entry) => entry.mark === "favourite").map((entry) => entry.id)).toEqual([screen.favourite?.id]);
        expect(screen.all.filter((entry) => entry.mark === "runner-up").map((entry) => entry.id).sort()).toEqual(screen.runnersUp.map((entry) => entry.id).sort());
      }
    }
    // Finishing does not hand names to anyone else: a second voter mid-vote still gets none.
    const other = browser();
    await other.vote(PER_SCREEN);
    noLeak((await other.state()).text);
  });

  it("another voter's cookie is the only way to their finished page: no cookie, no names", async () => {
    const done = browser();
    await done.vote(99);
    const stranger = browser();
    noLeak((await stranger.state()).text);
    expect((await browser().everyone()).status).toBe(401);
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

describe("design vote routes: a ballot of nothing but skips", () => {
  async function skipAll(visitor: ReturnType<typeof browser>, count = ALL_PICKS) {
    let state = (await visitor.state()).json as DesignVoteState;
    for (let i = 0; i < count && state.turn; i++) state = (await visitor.pick({ screen: state.turn.screenId, a: state.turn.left.id, b: state.turn.right.id, winner: null })).json.state as DesignVoteState;
    return state;
  }

  it("gets no code names, no totals, no question and no offer: only that it is finished", async () => {
    const visitor = browser();
    const done = await skipAll(visitor);
    expect(done).toMatchObject({ done: true, skippedAll: true, finale: null, offer: null, turn: null, draw: { offered: false } });
    const answers = [await visitor.state(), await visitor.everyone(), await visitor.comment({ text: "Just looking." }), await visitor.click(), await visitor.pick(SOME_PICK)];
    for (const answer of answers) noLeak(answer.text);
    expect(answers.map((answer) => answer.status)).toEqual([200, 403, 403, 200, 409]);
    expect([m.comments, m.clicks, m.reads]).toEqual([[], [], 0]);
  });

  it("one real choice is enough to be a real ballot", async () => {
    const visitor = browser();
    await visitor.vote(1);
    const done = await skipAll(visitor);
    expect(done).toMatchObject({ done: true, skippedAll: false, offer: { href: DESIGN_VOTE_OFFER_URL } });
    expect(done.finale?.length).toBe(3);
    expect((await visitor.comment({ text: "One was enough." })).status).toBe(200);
  });

  it("does not count towards the 20 voters, or in the totals", async () => {
    const real = [];
    for (let i = 0; i < 19; i++) {
      const voter = browser();
      await voter.vote(99);
      real.push(voter);
    }
    for (let i = 0; i < 3; i++) await skipAll(browser());
    expect((await real[0].everyone()).json).toEqual({ ready: false, voters: 19, needed: 20 });
    const twentieth = browser();
    await twentieth.vote(99);
    clock += 61_000;
    expect((await real[0].everyone()).json).toMatchObject({ ready: true, voters: 20, finished: 20 });
  });
});

describe("design vote routes: rate limits", () => {
  it("a known voter may ask where they are 120 times a minute, far more than a page does; a first visit is never refused", async () => {
    const visitor = browser();
    const statuses = [];
    for (let i = 0; i < 123; i++) statuses.push((await visitor.state()).status);
    // The first ask made the voter (no cookie yet, so not counted); the next 120 are fine.
    expect(statuses.slice(0, 121).every((status) => status === 200)).toBe(true);
    expect(statuses.slice(121)).toEqual([429, 429]);
    expect((await browser().state()).status).toBe(200);
    clock += 61_000;
    expect((await visitor.state()).status).toBe(200);
  });

  it("presses of the video button have a limit of their own, apart from the question's", async () => {
    const visitor = browser();
    await visitor.vote(99);
    for (let i = 0; i < 12; i++) expect((await visitor.click()).json).toEqual({ ok: true });
    expect(m.clicks).toEqual([visitor.voterId]);
    // Twelve presses used none of the question's five tries.
    expect((await visitor.comment({ text: "Still allowed." })).status).toBe(200);
    // And past its own limit a press is simply not looked at (same answer).
    const other = browser();
    await other.vote(ALL_PICKS - 1);
    for (let i = 0; i < 10; i++) await other.click();
    await other.vote(1);
    expect((await other.click()).json).toEqual({ ok: true });
    expect(m.clicks).toEqual([visitor.voterId]);
  });

  it("slows one voter down after 60 picks in a minute", async () => {
    const visitor = browser();
    await visitor.state();
    const statuses = [];
    for (let i = 0; i < 62; i++) statuses.push((await visitor.pick({ screen: "room", a: ROOM[0], b: ROOM[0], winner: null })).status);
    expect(statuses.slice(0, 60).every((status) => status === 400)).toBe(true);
    expect(statuses.slice(60)).toEqual([429, 429]);
  });

  it("slows one address down after 300 picks in a minute, whoever the voters are", async () => {
    const ip = "203.0.113.77";
    const statuses = [];
    for (let v = 0; v < 13; v++) {
      const visitor = browser(ip);
      await visitor.state();
      for (let i = 0; i < 25; i++) statuses.push((await visitor.pick({ screen: "room", a: ROOM[0], b: ROOM[0], winner: null })).status);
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
    expect((await visitor.vote(1)).turn).toMatchObject({ pick: 4 });
    expect(m.rpc).toHaveBeenCalledTimes(2);
  });

  it("a limiter that cannot answer never stops a voter", async () => {
    m.rpc.mockRejectedValue(new Error("down"));
    expect((await browser().vote(1)).turn).toMatchObject({ pick: 2 });
  });

  it("limits draw entries per voter", async () => {
    const visitor = browser();
    await visitor.vote(PER_SCREEN);
    const statuses = [];
    for (let i = 0; i < 7; i++) statuses.push((await visitor.entry({ email: "nope", agree: true })).status);
    expect(statuses).toEqual([400, 400, 400, 400, 400, 429, 429]);
  });
});

describe("design vote routes: the prize draw entry", () => {
  it("is refused before a whole screen is finished, and accepted after", async () => {
    const visitor = browser();
    await visitor.vote(PER_SCREEN - 1);
    expect((await visitor.state()).json.draw).toMatchObject({ offered: false, entered: false });
    const early = await visitor.entry({ email: "pat@example.test", agree: true });
    expect([early.status, early.json.error]).toEqual([403, "not_yet"]);
    await visitor.vote(1);
    const entered = await visitor.entry({ email: " Pat@Example.test ", agree: true, website: "" });
    expect([entered.status, entered.json]).toEqual([200, { ok: true, message: "You are in the draw." }]);
    expect(m.entries).toMatchObject([{ voterId: visitor.voterId, email: "Pat@Example.test", emailLower: "pat@example.test", completedScreens: 1 }]);
    expect((await visitor.state()).json.draw).toMatchObject({ offered: true, entered: true });
  });

  it("the rules are final, so the form is offered to the public with no test switch at all", async () => {
    expect(process.env.DESIGN_VOTE_TEST_FLAGS).toBe("");
    const visitor = browser();
    expect((await visitor.vote(PER_SCREEN)).draw).toEqual({ offered: true, entered: false, prizeLine: "Want to be in the draw? Two voters will each win a library of trading books worth $150." });
    expect((await visitor.entry({ email: "pat@example.test", agree: true })).status).toBe(200);
    expect(m.entries.length).toBe(1);
  });

  it("needs a well formed email and the rules box ticked", async () => {
    const visitor = browser();
    await visitor.vote(PER_SCREEN);
    expect((await visitor.entry({ email: "not-an-email", agree: true })).status).toBe(400);
    expect((await visitor.entry({ email: "pat@example.test", agree: false })).status).toBe(400);
    expect((await visitor.entry({ email: "pat@example.test" })).status).toBe(400);
    expect(m.entries).toEqual([]);
  });

  it("never shows whether an email is already entered: the answer and the state after it are the same either way", async () => {
    const pat = browser();
    await pat.vote(99);
    await pat.entry({ email: "pat@example.test", agree: true });
    // Two more voters at the same point in the vote: one enters a new address, one enters Pat's.
    const fresh = browser();
    const repeat = browser();
    await fresh.vote(99);
    await repeat.vote(99);
    // Two voters' states differ only in their own picks (the finished page), so that part is set aside.
    const shared = (answer: { status: number; json: Partial<DesignVoteState> }) => JSON.stringify([answer.status, { ...answer.json, finale: null }]);
    expect(shared(await fresh.state())).toBe(shared(await repeat.state()));
    const freshAnswer = await fresh.entry({ email: "new@example.test", agree: true });
    const repeatAnswer = await repeat.entry({ email: "PAT@example.test", agree: true });
    expect([repeatAnswer.status, repeatAnswer.text, repeatAnswer.setCookie]).toEqual([freshAnswer.status, freshAnswer.text, freshAnswer.setCookie]);
    const [freshState, repeatState] = [await fresh.state(), await repeat.state()];
    expect(shared(repeatState)).toBe(shared(freshState));
    expect(repeatState.json.draw).toMatchObject({ entered: true });
    expect(Object.keys(repeatState.json).sort()).toEqual(Object.keys(freshState.json).sort());
    // And asking again changes nothing for either of them.
    expect((await repeat.entry({ email: "pat@example.test", agree: true })).text).toBe(freshAnswer.text);
    expect((await repeat.state()).text).toBe(repeatState.text);
    // Both entries are kept; the draw counts the address once (designVoteDraw.test.ts).
    expect(m.entries.map((row) => row.emailLower)).toEqual(["pat@example.test", "new@example.test", "pat@example.test"]);
  });

  it("one entry per voter: a second address from the same voter is not saved, and the answer is the same", async () => {
    const one = browser();
    await one.vote(99);
    const first = await one.entry({ email: "pat@example.test", agree: true });
    const second = await one.entry({ email: "other@example.test", agree: true });
    expect([second.status, second.text]).toEqual([first.status, first.text]);
    expect(m.entries.map((row) => row.emailLower)).toEqual(["pat@example.test"]);
  });

  it("an address with accents or another alphabet is refused in plain words, and nothing is saved", async () => {
    const visitor = browser();
    await visitor.vote(PER_SCREEN);
    const refused = await visitor.entry({ email: "jos\u00e9@example.test", agree: true });
    expect([refused.status, refused.json.message]).toEqual([400, "Please use an email address with plain letters and numbers only (no accents or special characters)."]);
    expect(m.entries).toEqual([]);
  });

  it("the hidden field traps a script: same answer, nothing saved", async () => {
    const visitor = browser();
    await visitor.vote(PER_SCREEN);
    const trapped = await visitor.entry({ email: "bot@example.test", agree: true, website: "https://spam.example" });
    expect([trapped.status, trapped.json]).toEqual([200, { ok: true, message: "You are in the draw." }]);
    expect(m.entries).toEqual([]);
  });

  it("while the rules are a draft the form is not offered and the route refuses (admins excepted)", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "draft-rules";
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
    answers.push(await two.entry({ email: "pat@example.test", agree: true }), await two.entry({ email: "sam@example.test", agree: true }), await two.state(), await two.pick({ ...SOME_PICK, winner: null }), await two.comment({ text: "Write to me at pat@example.test" }), await two.everyone(), await two.click());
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
      await visitor.vote(finish ? 99 : PER_SCREEN);
      await visitor.entry({ email: `${name}@example.test`, agree: true });
    }
  }

  /** The closing time passes: from here on the draw can be run (and nobody can vote or enter). */
  const closeVote = () => vi.spyOn(Date, "now").mockImplementation(() => Date.parse(DESIGN_VOTE_CLOSES_AT) + 60_000);

  it("cannot be run while voting is open, not even with a reason, and nothing is recorded", async () => {
    await enter([["ann", true], ["cat", true], ["eve", true]]);
    m.auth.mockResolvedValue(admin);
    for (const body of [{}, { redraw: true, reason: "Impatient" }]) {
      const early = await browser().draw(body);
      expect([early.status, early.json]).toEqual([409, { error: "not_closed", message: "The draw opens after voting closes." }]);
    }
    // Still refused in the closing minute itself; allowed from the minute after.
    vi.spyOn(Date, "now").mockImplementation(() => Date.parse(DESIGN_VOTE_CLOSES_AT) + 59_000);
    expect((await browser().draw()).status).toBe(409);
    expect(m.draws).toEqual([]);
    closeVote();
    expect((await browser().draw()).status).toBe(201);
    expect(m.draws.length).toBe(1);
  });

  it("a ballot of nothing but skips cannot win", async () => {
    await enter([["ann", true], ["cat", true]]);
    const skipper = browser();
    let state = (await skipper.state()).json as DesignVoteState;
    for (let i = 0; i < ALL_PICKS - 1; i++) {
      state = (await skipper.pick({ screen: state.turn?.screenId, a: state.turn?.left.id, b: state.turn?.right.id, winner: null })).json.state as DesignVoteState;
      // Entered while there was still time to choose something.
      if (i === PER_SCREEN) expect((await skipper.entry({ email: "skip@example.test", agree: true })).status).toBe(200);
    }
    await skipper.pick({ screen: state.turn?.screenId, a: state.turn?.left.id, b: state.turn?.right.id, winner: null });
    expect(m.entries.length).toBe(3);
    m.auth.mockResolvedValue(admin);
    closeVote();
    expect((await browser().draw()).status).toBe(201);
    expect(m.draws[0].eligible).toBe(2);
    expect(m.draws[0].winners.map((winner) => winner.email).sort()).toEqual(["ann@example.test", "cat@example.test"]);
  });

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
    closeVote();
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
    closeVote();
    await browser().draw();
    const first = JSON.stringify(m.draws);
    const again = await browser().draw();
    expect([again.status, again.json.error]).toEqual([409, "already_drawn"]);
    expect(JSON.stringify(m.draws)).toBe(first);
  });

  it("drawing again is its own action, needs a reason, and is recorded beside the first", async () => {
    await enter([["ann", true], ["cat", true], ["eve", true]]);
    m.auth.mockResolvedValue(admin);
    closeVote();
    expect((await browser().draw({ redraw: true, reason: "No draw yet" })).json.error).toBe("no_draw_yet");
    await browser().draw();
    expect((await browser().draw({ redraw: true })).json.error).toBe("reason_needed");
    expect((await browser().draw({ redraw: true, reason: " " })).json.error).toBe("reason_needed");
    expect((await browser().draw({ redraw: "yes", reason: "A winner did not answer" })).json.error).toBe("already_drawn");
    const again = await browser().draw({ redraw: true, reason: "A winner did not answer" });
    expect([again.status, again.json]).toEqual([201, { ok: true, draw: 2 }]);
    expect(m.draws.map((draw) => [draw.number, draw.reason])).toEqual([[1, null], [2, "A winner did not answer"]]);
  });

  it("an address entered by several voters has one place in the draw", async () => {
    await enter([["ann", true], ["cat", true]]);
    // Three more finished voters all enter Ann's address.
    for (let i = 0; i < 3; i++) {
      const copy = browser();
      await copy.vote(99);
      await copy.entry({ email: "ANN@example.test", agree: true });
    }
    expect(m.entries.length).toBe(5);
    m.auth.mockResolvedValue(admin);
    closeVote();
    expect((await browser().draw()).status).toBe(201);
    expect(m.draws[0].eligible).toBe(2);
    expect(m.draws[0].winners.map((winner) => winner.email).sort()).toEqual(["ann@example.test", "cat@example.test"]);
  });

  it("the same address entered many times is not enough for a draw on its own", async () => {
    for (let i = 0; i < 3; i++) {
      const copy = browser();
      await copy.vote(99);
      await copy.entry({ email: "ann@example.test", agree: true });
    }
    m.auth.mockResolvedValue(admin);
    closeVote();
    expect((await browser().draw()).json.error).toBe("too_few");
  });

  it("does not draw with fewer than two entries that can win", async () => {
    await enter([["ann", true], ["bob", false], ["dan", false]]);
    m.auth.mockResolvedValue(admin);
    closeVote();
    const answer = await browser().draw();
    expect([answer.status, answer.json.error]).toEqual([409, "too_few"]);
    expect(m.draws).toEqual([]);
  });

  it("refuses a draw sent from another site", async () => {
    m.auth.mockResolvedValue(admin);
    closeVote();
    const response = await postDraw(new NextRequest(`${ORIGIN}/api/chat/design-vote/draw`, { method: "POST", body: "{}", headers: { host: "vote.test", origin: "https://evil.example" } }));
    expect(response.status).toBe(403);
  });
});

describe("design vote routes: the one question", () => {
  it("takes one answer from a voter who has finished, and says so in their state", async () => {
    const visitor = browser();
    await visitor.vote(ALL_PICKS - 1);
    expect((await visitor.comment({ text: "Too early." })).status).toBe(403);
    const done = await visitor.vote(1);
    expect(done.commented).toBe(false);
    const sent = await visitor.comment({ text: "  The darker ones were easier to read.\r\nAnd calmer.  ", website: "" });
    expect([sent.status, sent.json]).toEqual([200, { ok: true, message: "Thank you. That helps." }]);
    expect(m.comments).toEqual([{ voter: visitor.voterId, body: "The darker ones were easier to read.\nAnd calmer." }]);
    expect((await visitor.state()).json.commented).toBe(true);
    // Once per voter: a second answer gets the same thanks and is not kept.
    const again = await visitor.comment({ text: "One more thing." });
    expect([again.status, again.text]).toEqual([sent.status, sent.text]);
    expect(m.comments.length).toBe(1);
    // The database limiter was asked, with its own door.
    expect(m.rpc.mock.calls.map((call) => (call[1] as { p_door: string }).p_door)).toContain("design-vote-comment");
  });

  it("is plain text of 1 to 500 characters: markup is kept as written (never run), control characters are dropped", async () => {
    const visitor = browser();
    await visitor.vote(99);
    for (const text of ["", "   ", "\u0000\u0007", 5, null, ["x"], "x".repeat(501)]) {
      clock += 601_000;
      expect((await visitor.comment({ text })).status).toBe(400);
    }
    clock += 601_000;
    expect((await visitor.comment({ text: "y".repeat(501) })).json.message).toBe("Please keep it to 500 characters or fewer.");
    expect(m.comments).toEqual([]);
    const markup = '<script>alert(1)</script> & "quotes"\u0000\u001b';
    expect((await visitor.comment({ text: markup })).status).toBe(200);
    expect(m.comments[0].body).toBe('<script>alert(1)</script> & "quotes"');
    const long = browser();
    await long.vote(99);
    expect((await long.comment({ text: "z".repeat(500) })).status).toBe(200);
    expect(m.comments[1].body.length).toBe(500);
  });

  it("the hidden field traps a script, another site is refused, and a voter is slowed after five tries", async () => {
    const visitor = browser();
    await visitor.vote(99);
    const trapped = await visitor.comment({ text: "Buy my thing", website: "https://spam.example" });
    expect([trapped.status, trapped.json]).toEqual([200, { ok: true, message: "Thank you. That helps." }]);
    expect((await visitor.comment({ text: "Hello" }, { origin: "https://evil.example" })).status).toBe(403);
    expect(m.comments).toEqual([]);
    const statuses = [];
    for (let i = 0; i < 6; i++) statuses.push((await visitor.comment({ text: "" })).status);
    expect(statuses).toEqual([400, 400, 400, 400, 429, 429]);
    // And the database limiter can say no for a whole address.
    m.rpc.mockResolvedValue({ data: "ok", error: null });
    const other = browser();
    await other.vote(99);
    m.rpc.mockResolvedValue({ data: "ip_rate_limited", error: null });
    expect((await other.comment({ text: "Hello" })).status).toBe(429);
    expect(m.comments).toEqual([]);
  });

  it("the answer never echoes what was written, and no public route sends a written answer back", async () => {
    const visitor = browser();
    await visitor.vote(99);
    const sent = await visitor.comment({ text: "SECRET-WORDS-OF-MINE" });
    for (const answer of [sent, await visitor.state(), await visitor.everyone(), await browser().state()]) expect(answer.text).not.toContain("SECRET-WORDS");
  });
});

describe("design vote routes: how everyone voted", () => {
  /** `count` voters who each finish every screen (always choosing the left design). */
  async function crowd(count: number) {
    const voters = [];
    for (let i = 0; i < count; i++) {
      const voter = browser();
      await voter.vote(99);
      voters.push(voter);
    }
    return voters;
  }
  const read = async (voter: ReturnType<typeof browser>) => {
    const answer = await voter.everyone();
    return { ...answer, results: JSON.parse(answer.text) as CommunityResults };
  };

  it("is only for a voter who has finished every screen", async () => {
    await crowd(20);
    const partway = browser();
    await partway.vote(ALL_PICKS - 1);
    const refused = await partway.everyone();
    expect([refused.status, refused.json]).toEqual([403, { error: "not_yet" }]);
    expect((await browser().everyone()).status).toBe(401);
    // Refused before the totals were even read.
    expect(m.reads).toBe(0);
    await partway.vote(1);
    expect((await read(partway)).results.ready).toBe(true);
  });

  it("holds no breakdown until 20 voters have finished", async () => {
    const voters = await crowd(19);
    const partway = browser();
    await partway.vote(ALL_PICKS - 1);
    const early = await read(voters[0]);
    expect([early.status, early.results]).toEqual([200, { ready: false, voters: 20, needed: 20 }]);
    noLeak(early.text);
    for (const entry of DESIGN_VOTE_ENTRIES) expect(early.text).not.toContain(entry.id);
    // The 20th finishes; a minute later the copy is fresh and the breakdown is there.
    await partway.vote(1);
    clock += 61_000;
    const { results } = await read(voters[0]);
    expect(results).toMatchObject({ ready: true, voters: 20, finished: 20 });
  });

  it("gives each design's share of favourites and how often it was picked, with code names, and adds up", async () => {
    const voters = await crowd(21);
    const { results, text } = await read(voters[0]);
    if (!results.ready) throw new Error("expected the breakdown");
    expect(results.screens.map((screen) => [screen.id, screen.label, screen.designs.length])).toEqual([["room", "The main room, on a computer", 10], ["six", "Six rooms at once", 10], ["phone-room", "The main room, on a phone", 10]]);
    for (const screen of results.screens) {
      expect(screen.designs.reduce((sum, design) => sum + design.finalShare, 0)).toBeCloseTo(1, 10);
      expect(screen.designs.map((design) => design.style).sort()).toEqual([...STYLES].sort());
      for (const design of screen.designs) {
        expect(design.style).toBe(DESIGN_VOTE_ENTRIES.find((entry) => entry.id === design.id)?.style);
        const champions = m.picks.filter((row) => row.pick.screen === screen.id).length;
        expect(champions).toBe(21 * PER_SCREEN);
        const shown = m.picks.filter((row) => row.pick.a === design.id || row.pick.b === design.id).length;
        const wins = m.picks.filter((row) => row.pick.winner === design.id).length;
        expect(design.winRate).toBeCloseTo(wins / shown, 10);
      }
      // Most favourites first.
      expect(screen.designs.map((design) => design.finalShare)).toEqual([...screen.designs.map((design) => design.finalShare)].sort((x, y) => y - x));
    }
    expect(STYLES).toContain(results.mostPopular?.style);
    // The voter can find their own favourite in it, to see how many agreed.
    const mine = ((await voters[0].state()).json.finale ?? []).map((screen) => screen.favourite?.id);
    results.screens.forEach((screen, index) => expect(screen.designs.find((design) => design.id === mine[index])?.finalShare).toBeGreaterThan(0));
    // Totals only: no voter id, no account, no email, no times, nothing about one person.
    for (const voter of voters) expect(text).not.toContain(voter.voterId);
    expect(text).not.toMatch(/voter_id|member|account|@|decision_ms|decisionMs|device|"at"/);
  });

  it("with the reveal switch off the totals carry no code names either", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "no-reveal";
    const voters = await crowd(20);
    const { results, text } = await read(voters[0]);
    expect(results.ready).toBe(true);
    noLeak(text);
    expect(results.ready && results.mostPopular).toBeNull();
  });

  it("is worked out at most once a minute, however many voters ask", async () => {
    const voters = await crowd(20);
    const first = await read(voters[0]);
    for (const voter of voters) expect((await read(voter)).text).toBe(first.text);
    expect(m.reads).toBe(1);
    // A new voter finishing does not change the copy until the minute is up.
    const late = (await crowd(1))[0];
    clock += 59_000;
    expect((await read(late)).results).toMatchObject({ voters: 20 });
    expect(m.reads).toBe(1);
    clock += 2_000;
    expect((await read(late)).results).toMatchObject({ voters: 21 });
    expect(m.reads).toBe(2);
  });

  it("one voter cannot hammer it: 20 asks a minute, then a wait", async () => {
    const [voter] = await crowd(1);
    const statuses = [];
    for (let i = 0; i < 22; i++) statuses.push((await voter.everyone()).status);
    expect(statuses.slice(0, 20).every((status) => status === 200)).toBe(true);
    expect(statuses.slice(20)).toEqual([429, 429]);
  });
});

describe("design vote routes: the offer card", () => {
  it("is on the finished page only, with the link from the content file", async () => {
    const visitor = browser();
    for (let i = 0; i < ALL_PICKS; i++) {
      expect((await visitor.state()).json.offer).toBeNull();
      await visitor.vote(1);
    }
    expect((await visitor.state()).json).toMatchObject({ done: true, offer: { href: DESIGN_VOTE_OFFER_URL } });
  });

  it("is not shown to a signed-in member who already has the club, and is shown to one who does not", async () => {
    m.auth.mockResolvedValue(clubMember);
    expect((await browser().vote(99)).offer).toBeNull();
    m.auth.mockResolvedValue({ ...clubMember, access: { admin: false, member: ["reader"] } });
    expect((await browser().vote(99)).offer).toEqual({ href: DESIGN_VOTE_OFFER_URL });
    m.auth.mockResolvedValue(member());
    expect((await browser().vote(99)).offer).toEqual({ href: DESIGN_VOTE_OFFER_URL });
    // A bot or an API token is nobody here: treated as signed out.
    m.auth.mockResolvedValue({ ...clubMember, apiToken: true });
    expect((await browser().vote(99)).offer).toEqual({ href: DESIGN_VOTE_OFFER_URL });
  });

  it("can be switched off", async () => {
    process.env.DESIGN_VOTE_TEST_FLAGS = "no-offer";
    expect((await browser().vote(99)).offer).toBeNull();
  });

  it("counts a press once per finished voter, keeps nothing else, and always answers the same", async () => {
    const done = browser();
    await done.vote(99);
    const partway = browser();
    await partway.vote(3);
    const answers = [await done.click({ "user-agent": "SecretBrowser/9.9", referer: "https://vote.test/design-vote?from=email" }), await done.click(), await partway.click(), await browser().click()];
    for (const answer of answers) expect([answer.status, answer.json, answer.setCookie]).toEqual([200, { ok: true }, null]);
    expect(m.clicks).toEqual([done.voterId]);
    expect((await done.click({ origin: "https://evil.example" })).status).toBe(403);
  });
});

describe("design vote routes: the admin's CSV export", () => {
  const download = async () => {
    const response = await getExport(new NextRequest(`${ORIGIN}/api/chat/design-vote/export`, { headers: { host: "vote.test" } }));
    return { status: response.status, type: response.headers.get("content-type"), disposition: response.headers.get("content-disposition"), cache: response.headers.get("cache-control"), text: await response.text() };
  };

  it("is not there for the public, members, API tokens or agents", async () => {
    await browser().vote(99);
    expect((await download()).status).toBe(401);
    for (const who of [member(), clubMember, { ...admin, apiToken: true }, { ...admin, agent: { id: "a" } }]) {
      m.auth.mockResolvedValue(who);
      const answer = await download();
      expect([answer.status, answer.text]).toEqual([404, '{"error":"not_found"}']);
    }
    expect(m.reads).toBe(0);
  });

  it("gives an admin the totals as a file, with no emails, voter ids or written answers in it", async () => {
    const voters = [];
    for (let i = 0; i < 3; i++) {
      m.auth.mockResolvedValue(i === 0 ? member() : signedOut);
      const voter = browser();
      await voter.vote(99);
      await voter.entry({ email: `person${i}@example.test`, agree: true });
      await voter.comment({ text: `WRITTEN-ANSWER-${i}` });
      voters.push(voter);
    }
    m.auth.mockResolvedValue(admin);
    const file = await download();
    expect([file.status, file.type, file.disposition, file.cache]).toEqual([200, "text/csv; charset=utf-8", 'attachment; filename="design-vote-results.csv"', "no-store"]);
    for (const title of ["Voters", "Styles, all screens", "Styles by screen", "Decision time by screen (ms)", "Closest match-ups", "Head to head (row beat column)", "Left and right", "Devices", "Drop-off", "Picks by day (Eastern)", "Picks by time of day (Eastern)", "Finishing", "Members and everyone else", "Favourites across screens", "Most common sets of favourites"]) expect(file.text.split("\n")).toContain(title.includes(",") ? `"${title}"` : title);
    expect(file.text).toContain("Everyone,3,3,81,0");
    expect(file.text).toContain("Signed-in members,1,1,27,0");
    expect(file.text).toContain("Entered the draw,3");
    for (const style of STYLES) expect(file.text).toContain(style);
    expect(file.text).not.toMatch(/@|example\.test|WRITTEN-ANSWER|22222222/);
    for (const voter of voters) expect(file.text).not.toContain(voter.voterId);
    for (const entry of DESIGN_VOTE_ENTRIES) expect(file.text).not.toContain(entry.id);
  });
});
