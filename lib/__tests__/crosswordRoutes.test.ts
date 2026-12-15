import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import examplePuzzle from "./fixtures/crossword-example.json";
import { emptyLetters, emptyRevealed, solutionLetters } from "@/lib/crossword";

const { auth, admin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", async (real) => ({
  ...(await real<typeof import("@/lib/chatAdmin")>()),
  createChatAdminClient: admin,
}));

import { GET as listCrosswords } from "@/app/api/chat/crossword/route";
import { GET as getCrossword } from "@/app/api/chat/crossword/[id]/route";
import { PUT as saveCrosswordProgress } from "@/app/api/chat/crossword/[id]/progress/route";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { chatAppsFor } from "@/lib/chatApps.server";

type Row = Record<string, unknown>;

function orBits(a: string, b: string): string {
  let out = "";
  for (let i = 0; i < b.length; i++) {
    out += a[i] === "1" || b[i] === "1" ? "1" : "0";
  }
  return out;
}

function createCrosswordFakeDb(seed: { chat_crosswords?: Row[]; chat_crossword_progress?: Row[] } = {}) {
  const tables: Record<string, Row[]> = {
    chat_crosswords: [...(seed.chat_crosswords ?? [])],
    chat_crossword_progress: [...(seed.chat_crossword_progress ?? [])],
  };
  const calls: string[] = [];

  const from = (table: string) => {
    const filters: Array<(row: Row) => boolean> = [];
    let orders: Array<{ column: string; ascending: boolean }> = [];
    let limit = Infinity;
    let single = false;

    const run = () => {
      calls.push(`select:${table}`);
      const rows = tables[table];
      const matched = rows.filter((row) => filters.every((f) => f(row)));
      let out = [...matched];
      for (const order of [...orders].reverse()) {
        out.sort((a, b) => {
          const av = String(a[order.column] ?? "");
          const bv = String(b[order.column] ?? "");
          return (av < bv ? -1 : av > bv ? 1 : 0) * (order.ascending ? 1 : -1);
        });
      }
      out = out.slice(0, limit).map((row) => ({ ...row }));
      return { data: single ? (out[0] ?? null) : out, error: null };
    };

    const builder = {
      select: () => builder,
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), builder),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), builder),
      order: (column: string, options?: { ascending?: boolean }) => (
        (orders = [...orders, { column, ascending: options?.ascending !== false }]),
        builder
      ),
      limit: (n: number) => ((limit = n), builder),
      maybeSingle: () => ((single = true), builder),
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) =>
        Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  };

  // Mirrors public.chat_crossword_save() atomic SQL behavior for unit tests.
  const rpc = async (fn: string, args: Record<string, unknown>) => {
    calls.push(`rpc:${fn}`);
    if (fn !== "chat_crossword_save") return { data: null, error: { message: "unknown_rpc" } };
    const puzzle = tables.chat_crosswords.find((p) => p.id === args.p_puzzle);
    if (!puzzle) return { data: null, error: { message: "crossword_not_found" } };

    const sol = (puzzle.grid as string[]).join("");
    const len = sol.length;
    const nowIso = new Date().toISOString();
    const nowMs = Date.parse(nowIso);
    const pClear = args.p_clear === true;
    const pLetters = String(args.p_letters ?? "");
    const pSec = Math.min(86_400, Math.max(0, Number(args.p_seconds ?? 0)));
    const pChk = Math.min(10_000, Math.max(0, Number(args.p_checks ?? 0)));
    const pRev = Math.min(10_000, Math.max(0, Number(args.p_reveals ?? 0)));
    const pRevealed = pClear || !args.p_revealed ? "0".repeat(len) : String(args.p_revealed);

    const existing = tables.chat_crossword_progress.find(
      (r) => r.account_id === args.p_account && r.puzzle_id === args.p_puzzle,
    );
    if (!existing) {
      const row: Row = {
        account_id: args.p_account,
        puzzle_id: args.p_puzzle,
        letters: pLetters,
        revealed: pRevealed,
        seconds: pSec,
        checks: pChk,
        reveals: pRev,
        solved_at: !pClear && pLetters === sol ? nowIso : null,
        updated_at: nowIso,
      };
      tables.chat_crossword_progress.push(row);
      return { data: { ...row }, error: null };
    }

    // Once solved_at is set, save changes NOTHING and returns the stored row.
    if (existing.solved_at) {
      return { data: { ...existing }, error: null };
    }

    const oldUpdatedMs = Date.parse(String(existing.updated_at));
    const elapsedSec = Math.max(0, Math.floor((nowMs - oldUpdatedMs) / 1000));
    const oldSec = Number(existing.seconds);
    const maxSec = Math.min(86_400, oldSec + elapsedSec + 120);
    const oldRevBits =
      typeof existing.revealed === "string" && existing.revealed.length === len
        ? existing.revealed
        : "0".repeat(len);

    existing.letters = pLetters;
    existing.revealed = pClear ? "0".repeat(len) : orBits(oldRevBits, pRevealed);
    existing.seconds = Math.min(maxSec, Math.max(oldSec, pSec));
    existing.checks = Math.max(Number(existing.checks), pChk);
    existing.reveals = Math.max(Number(existing.reveals), pRev);
    existing.solved_at = !pClear && pLetters === sol ? nowIso : null;
    existing.updated_at = nowIso;
    return { data: { ...existing }, error: null };
  };

  return { db: { from, rpc }, tables, calls };
}

const PUB_OLD = "11111111-1111-4111-8111-111111111111";
const PUB_NEW = "22222222-2222-4222-8222-222222222222";
const UPCOMING = "33333333-3333-4333-8333-333333333333";

function makePuzzleRow(id: string, publishOn: string, title: string): Row {
  return {
    id,
    publish_on: publishOn,
    title,
    size: examplePuzzle.size,
    grid: [...examplePuzzle.grid],
    across: examplePuzzle.across.map(({ num, row, col, answer, clue }) => ({ num, row, col, answer, clue })),
    down: examplePuzzle.down.map(({ num, row, col, answer, clue }) => ({ num, row, col, answer, clue })),
    created_at: "2026-12-01T00:00:00Z",
  };
}

const member = {
  ok: true,
  user: { id: "acct-member", role: "user" as const },
  access: { longboard: true, shortscout: false, admin: false },
};
const secondMember = {
  ok: true,
  user: { id: "acct-second", role: "user" as const },
  access: { longboard: true, shortscout: false, admin: false },
};
const adminUser = {
  ok: true,
  user: { id: "acct-admin", role: "admin" as const },
  access: { longboard: true, shortscout: false, admin: true },
};
const bot = {
  ok: true,
  user: { id: "acct-bot", role: "user" as const },
  access: { longboard: false, shortscout: false, admin: false, botRooms: ["social"] },
};
const publicOnly = {
  ok: true,
  user: { id: "acct-pub", role: "user" as const },
  access: { longboard: false, shortscout: false, admin: false, member: ["public-webinar"] },
};

const req = (path: string, init?: { method?: string; body?: unknown; rawBody?: string; headers?: Record<string, string> }) =>
  new NextRequest(`https://chat.test${path}`, {
    method: init?.method ?? "GET",
    ...(init?.rawBody !== undefined
      ? { body: init.rawBody, headers: { "content-type": "application/json", ...init.headers } }
      : init?.body !== undefined
        ? { body: JSON.stringify(init.body), headers: { "content-type": "application/json", ...init.headers } }
        : init?.headers
          ? { headers: init.headers }
          : {}),
  });

const params = (id: string) => ({ params: Promise.resolve({ id }) });

describe("Crossword access", () => {
  it("matches Reader rules: allows signed-in members and admins, refuses bots and public-only accounts", async () => {
    expect(canUseCrossword(member)).toBe(true);
    expect(canUseCrossword(adminUser)).toBe(true);
    expect(canUseCrossword(bot)).toBe(false);
    expect(canUseCrossword(publicOnly)).toBe(false);
    expect(canUseCrossword({ access: { longboard: false, shortscout: false, admin: false } })).toBe(false);

    expect(await chatAppsFor(member)).toContain("crossword");
    expect(await chatAppsFor(adminUser)).toContain("crossword");
    expect(await chatAppsFor(bot)).not.toContain("crossword");
    expect(await chatAppsFor(publicOnly)).not.toContain("crossword");
  });
});

describe("Crossword routes", () => {
  let fake: ReturnType<typeof createCrosswordFakeDb>;

  beforeEach(() => {
    vi.resetAllMocks();
    fake = createCrosswordFakeDb({
      chat_crosswords: [
        makePuzzleRow(PUB_OLD, "2020-01-05", "Opening Bell"),
        makePuzzleRow(PUB_NEW, "2020-01-12", "Market Makers"),
        makePuzzleRow(UPCOMING, "2099-12-27", "Future Sunday"),
      ],
      chat_crossword_progress: [
        {
          account_id: "acct-member",
          puzzle_id: PUB_OLD,
          letters: solutionLetters(examplePuzzle.grid),
          revealed: emptyRevealed(examplePuzzle.grid),
          seconds: 252,
          checks: 1,
          reveals: 0,
          solved_at: "2020-01-05T15:00:00Z",
          updated_at: "2020-01-05T15:00:00Z",
        },
      ],
    });
    admin.mockReturnValue(fake.db);
  });

  it("refuses signed-out callers, bots, and public-only accounts before touching the database", async () => {
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await listCrosswords(req("/api/chat/crossword"))).status).toBe(401);

    for (const who of [bot, publicOnly]) {
      auth.mockResolvedValue(who);
      expect((await listCrosswords(req("/api/chat/crossword"))).status).toBe(403);
      expect((await getCrossword(req(`/api/chat/crossword/${PUB_NEW}`), params(PUB_NEW))).status).toBe(403);
      expect(
        (
          await saveCrosswordProgress(
            req(`/api/chat/crossword/${PUB_NEW}/progress`, {
              method: "PUT",
              body: { letters: emptyLetters(examplePuzzle.grid), seconds: 10, checks: 0, reveals: 0 },
            }),
            params(PUB_NEW),
          )
        ).status,
      ).toBe(403);
    }
    expect(fake.calls).toEqual([]);
  });

  it("hides unpublished puzzles from members (404) and shows them to admins as upcoming", async () => {
    auth.mockResolvedValue(member);
    const listRes = await listCrosswords(req("/api/chat/crossword"));
    expect(listRes.status).toBe(200);
    const listBody = await listRes.json();
    expect(listBody.accountId).toBe("acct-member");
    expect(listBody.puzzles.map((p: { id: string }) => p.id)).toEqual([PUB_NEW, PUB_OLD]);
    expect(listBody.puzzles[0]).toMatchObject({ id: PUB_NEW, status: "new", seconds: 0, solvedAt: null });
    expect(listBody.puzzles[1]).toMatchObject({ id: PUB_OLD, status: "solved", seconds: 252 });

    expect((await getCrossword(req(`/api/chat/crossword/${UPCOMING}`), params(UPCOMING))).status).toBe(404);
    expect(
      (
        await saveCrosswordProgress(
          req(`/api/chat/crossword/${UPCOMING}/progress`, {
            method: "PUT",
            body: { letters: emptyLetters(examplePuzzle.grid), seconds: 5, checks: 0, reveals: 0 },
          }),
          params(UPCOMING),
        )
      ).status,
    ).toBe(404);

    auth.mockResolvedValue(adminUser);
    const adminList = await (await listCrosswords(req("/api/chat/crossword"))).json();
    expect(adminList.puzzles.map((p: { id: string; upcoming?: boolean }) => [p.id, Boolean(p.upcoming)])).toEqual([
      [UPCOMING, true],
      [PUB_NEW, false],
      [PUB_OLD, false],
    ]);

    const upcomingDetail = await getCrossword(req(`/api/chat/crossword/${UPCOMING}`), params(UPCOMING));
    expect(upcomingDetail.status).toBe(200);
    expect((await upcomingDetail.json()).puzzle.upcoming).toBe(true);
  });

  it("keeps solved rows completely immutable: a save or stale clear after solved changes NOTHING", async () => {
    auth.mockResolvedValue(member);
    const empty = emptyLetters(examplePuzzle.grid);
    const partial = "RID" + empty.slice(3);
    const sol = solutionLetters(examplePuzzle.grid);
    const rev1 = "1" + "0".repeat(63);
    const rev2 = "01" + "0".repeat(62);

    // 1. Partial save with one revealed bit.
    const r1 = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: partial, revealed: rev1, seconds: 45, checks: 2, reveals: 1 },
      }),
      params(PUB_NEW),
    );
    expect(r1.status).toBe(200);
    expect(await r1.json()).toMatchObject({ seconds: 45, checks: 2, reveals: 1, revealed: rev1, solvedAt: null });

    // 2. Revealed bits only grow (OR-merged) unless clear: true; lower counters do not regress.
    const r2 = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: partial, revealed: rev2, seconds: 10, checks: 0, reveals: 0 },
      }),
      params(PUB_NEW),
    );
    expect(r2.status).toBe(200);
    expect(await r2.json()).toMatchObject({
      seconds: 45,
      checks: 2,
      reveals: 1,
      revealed: "11" + "0".repeat(62),
      solvedAt: null,
    });

    // 3. Explicit clear resets revealed bits while unsolved.
    const rClear = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: empty, revealed: emptyRevealed(examplePuzzle.grid), seconds: 46, checks: 2, reveals: 1, clear: true },
      }),
      params(PUB_NEW),
    );
    expect(rClear.status).toBe(200);
    expect(await rClear.json()).toMatchObject({
      letters: empty,
      revealed: emptyRevealed(examplePuzzle.grid),
      solvedAt: null,
    });

    // 4. Solve the puzzle.
    const rSolve = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: sol, revealed: rev1, seconds: 92, checks: 2, reveals: 1 },
      }),
      params(PUB_NEW),
    );
    expect(rSolve.status).toBe(200);
    const solvedBody = await rSolve.json();
    expect(typeof solvedBody.solvedAt).toBe("string");
    expect(solvedBody).toMatchObject({ letters: sol, seconds: 92, checks: 2, reveals: 1, revealed: rev1 });

    // 5. After solved, a stale save (even with clear: true and higher counters) changes NOTHING!
    const rAfter = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: empty, revealed: emptyRevealed(examplePuzzle.grid), seconds: 500, checks: 99, reveals: 50, clear: true },
      }),
      params(PUB_NEW),
    );
    expect(rAfter.status).toBe(200);
    const afterBody = await rAfter.json();
    expect(afterBody).toMatchObject({
      letters: sol,
      revealed: rev1,
      seconds: 92,
      checks: 2,
      reveals: 1,
      solvedAt: solvedBody.solvedAt,
    });
  });

  it("caps seconds jump per save and enforces integer bounds (400 on invalid values)", async () => {
    auth.mockResolvedValue(member);
    const empty = emptyLetters(examplePuzzle.grid);

    // First save at 40 seconds.
    const r1 = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: "R" + empty.slice(1), seconds: 40, checks: 0, reveals: 0 },
      }),
      params(PUB_NEW),
    );
    expect(r1.status).toBe(200);
    expect((await r1.json()).seconds).toBe(40);

    // Immediate second save claiming 5000 seconds is capped to old (40) + elapsed (~0) + 120 = 160.
    const r2 = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: "RI" + empty.slice(2), seconds: 5000, checks: 0, reveals: 0 },
      }),
      params(PUB_NEW),
    );
    expect(r2.status).toBe(200);
    const b2 = await r2.json();
    expect(b2.seconds).toBeGreaterThanOrEqual(160);
    expect(b2.seconds).toBeLessThanOrEqual(165);

    // Out-of-bounds, floats, negatives, and bad revealed strings return 400.
    for (const badBody of [
      { letters: empty, seconds: -1, checks: 0, reveals: 0 },
      { letters: empty, seconds: 12.5, checks: 0, reveals: 0 },
      { letters: empty, seconds: 86_401, checks: 0, reveals: 0 },
      { letters: empty, seconds: 10, checks: 10_001, reveals: 0 },
      { letters: empty, seconds: 10, checks: 0, reveals: 10_001 },
      { letters: empty, seconds: 10, checks: 0, reveals: 0, revealed: "2".repeat(64) },
      { letters: empty, seconds: 10, checks: 0, reveals: 0, clear: "yes" },
    ]) {
      const badRes = await saveCrosswordProgress(
        req(`/api/chat/crossword/${PUB_NEW}/progress`, { method: "PUT", body: badBody }),
        params(PUB_NEW),
      );
      expect(badRes.status).toBe(400);
    }
  });

  it("isolates progress per account so a second account never sees the first account's progress", async () => {
    auth.mockResolvedValue(member);
    const empty = emptyLetters(examplePuzzle.grid);
    const partial = "RID" + empty.slice(3);
    await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: partial, seconds: 30, checks: 1, reveals: 0 },
      }),
      params(PUB_NEW),
    );

    // Second account opens both list and detail endpoints: sees clean progress and its own accountId.
    auth.mockResolvedValue(secondMember);
    const secondList = await (await listCrosswords(req("/api/chat/crossword"))).json();
    expect(secondList.accountId).toBe("acct-second");
    expect(secondList.puzzles.map((p: { id: string; status: string }) => [p.id, p.status])).toEqual([
      [PUB_NEW, "new"],
      [PUB_OLD, "new"],
    ]);

    const secondDetail = await (await getCrossword(req(`/api/chat/crossword/${PUB_NEW}`), params(PUB_NEW))).json();
    expect(secondDetail.accountId).toBe("acct-second");
    expect(secondDetail.progress).toBeNull();
  });

  it("refuses cross-origin writes, oversized bodies, bad letters, and invalid ids", async () => {
    auth.mockResolvedValue(member);
    const crossOrigin = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: emptyLetters(examplePuzzle.grid), seconds: 1, checks: 0, reveals: 0 },
        headers: { origin: "https://evil.test", host: "chat.test" },
      }),
      params(PUB_NEW),
    );
    expect(crossOrigin.status).toBe(403);

    const tooBig = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        rawBody: JSON.stringify({ letters: "A".repeat(5000), seconds: 1, checks: 0, reveals: 0 }),
      }),
      params(PUB_NEW),
    );
    expect(tooBig.status).toBe(413);

    const badLetters = await saveCrosswordProgress(
      req(`/api/chat/crossword/${PUB_NEW}/progress`, {
        method: "PUT",
        body: { letters: "short", seconds: 1, checks: 0, reveals: 0 },
      }),
      params(PUB_NEW),
    );
    expect(badLetters.status).toBe(400);

    const badId = await getCrossword(req("/api/chat/crossword/not-a-uuid"), params("not-a-uuid"));
    expect(badId.status).toBe(404);
  });
});
