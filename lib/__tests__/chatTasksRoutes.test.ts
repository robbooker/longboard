import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, admin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", async (real) => ({ ...(await real<typeof import("@/lib/chatAdmin")>()), createChatAdminClient: admin }));

import { GET as list, POST as add } from "@/app/api/chat/tasks/route";
import { DELETE as remove, PATCH as patch } from "@/app/api/chat/tasks/[id]/route";
import { POST as reorder } from "@/app/api/chat/tasks/reorder/route";
import { POST as carry } from "@/app/api/chat/tasks/carry/route";
import { POST as clearDone } from "@/app/api/chat/tasks/clear-done/route";
import { GET as agentItems } from "@/app/api/chat/tasks/agent/items/route";
import { POST as agentAdd } from "@/app/api/chat/tasks/agent/add/route";
import { POST as agentFinish } from "@/app/api/chat/tasks/agent/finish/route";
import { chatAppsFor } from "@/lib/chatApps.server";
import { TASKS_OWNER_ONLY, canUseTasks } from "@/lib/chatTasksAccess";
import { tasksWriteLimits } from "@/lib/chatTasksServer";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { TASK_DAILY_LIMIT, TASK_OPEN_LIMIT, currentTaskWeek, shiftTaskWeek } from "@/lib/chatTasks";

type Row = Record<string, unknown>;

/**
 * A stand-in for the service-role client: one chat_tasks table that honours every filter it is
 * given and, like the real database API, never hands back more than 1,000 rows from one call.
 */
const API_ROW_CAP = 1000;
function fakeDb(seed: Row[] = []) {
  const table: Row[] = seed.map((row) => ({ ...row }));
  let count = 0;
  const calls: string[] = [];
  /** The longest list of ids any one call carried. */
  let mostIds = 0;
  const from = (name: string) => {
    if (name !== "chat_tasks") throw new Error(`unexpected table ${name}`);
    const filters: Array<(row: Row) => boolean> = [];
    const filterNames: string[] = [];
    let action: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row | Row[] | null = null;
    let limit = Infinity;
    let offset = 0;
    let head = false;
    const orders: { column: string; ascending: boolean }[] = [];
    const compare = (column: string, test: (a: string | number, b: string | number) => boolean, value: unknown) => {
      filters.push((row) => row[column] !== null && row[column] !== undefined && test(row[column] as string | number, value as string | number));
      filterNames.push(column);
      return builder;
    };
    const run = () => {
      calls.push(`${head ? "count" : action}:${[...filterNames].sort().join(",")}`);
      if (action === "insert") {
        const made = (payload as Row[]).map((row) => ({ id: `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`, created_at: new Date().toISOString(), ...row }));
        table.push(...made);
        return { data: made.map((row) => ({ ...row })), error: null };
      }
      const hit = table.filter((row) => filters.every((f) => f(row)));
      if (head) return { data: null, error: null, count: hit.length };
      if (action === "update") {
        for (const row of hit) Object.assign(row, payload);
        return { data: hit.slice(0, API_ROW_CAP).map((row) => ({ ...row })), error: null };
      }
      if (action === "delete") {
        for (const row of hit) table.splice(table.indexOf(row), 1);
        return { data: hit.slice(0, API_ROW_CAP).map((row) => ({ ...row })), error: null };
      }
      const out = [...hit].sort((x, y) => {
        for (const order of orders) {
          const a = x[order.column] as string | number, b = y[order.column] as string | number;
          if (a !== b) return (a < b ? -1 : 1) * (order.ascending ? 1 : -1);
        }
        return 0;
      });
      return { data: out.slice(offset, offset + Math.min(limit, API_ROW_CAP)).map((row) => ({ ...row })), error: null };
    };
    const builder = {
      select: (_columns?: string, options?: { head?: boolean }) => ((head = options?.head === true), builder),
      insert: (rows: Row[]) => ((action = "insert"), (payload = rows), builder),
      update: (change: Row) => ((action = "update"), (payload = change), builder),
      delete: () => ((action = "delete"), builder),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), filterNames.push(column), builder),
      in: (column: string, values: unknown[]) => ((mostIds = Math.max(mostIds, values.length)), filters.push((row) => values.includes(row[column])), filterNames.push(`${column}[]`), builder),
      gte: (column: string, value: unknown) => compare(column, (a, b) => a >= b, value),
      lte: (column: string, value: unknown) => compare(column, (a, b) => a <= b, value),
      lt: (column: string, value: unknown) => compare(column, (a, b) => a < b, value),
      order: (column: string, options?: { ascending?: boolean }) => (orders.push({ column, ascending: options?.ascending !== false }), builder),
      limit: (n: number) => ((limit = n), builder),
      range: (first: number, last: number) => ((offset = first), (limit = last - first + 1), builder),
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  };
  // Mirrors public.chat_tasks_set_positions(): one account's open tasks, all in one go.
  const rpc = async (fn: string, args: { p_account: string; p_ids: string[]; p_positions: number[] }) => {
    calls.push(`rpc:${fn}:${args.p_account}`);
    if (fn !== "chat_tasks_set_positions") return { data: null, error: { code: "PGRST202", message: "unknown function" } };
    if (args.p_ids.length !== args.p_positions.length) return { data: null, error: { code: "P0001", message: "chat_tasks_positions_mismatch" } };
    let changed = 0;
    args.p_ids.forEach((id, index) => {
      const row = table.find((r) => r.id === id && r.account_id === args.p_account && r.done !== true);
      if (row) { row.position = args.p_positions[index]; changed++; }
    });
    return { data: changed, error: null };
  };
  return { from, rpc, table, calls, mostIds: () => mostIds };
}

const OWNER = "00000000-0000-4000-8000-0000000000a1";
const OTHER = "00000000-0000-4000-8000-0000000000b2";
const TOKEN = "synthetic-tasks-agent-token-never-a-real-secret";
const WEEK = currentTaskWeek();
const LAST = shiftTaskWeek(WEEK, -1);
const NEXT = shiftTaskWeek(WEEK, 1);

const signedIn = (id: string, extra: Record<string, unknown> = {}, access: Record<string, unknown> = {}) => ({
  ok: true,
  user: { id, email: "", role: "admin" },
  access: { longboard: true, shortscout: false, admin: true, ...access },
  ...extra,
});
const asOwner = () => auth.mockResolvedValue(signedIn(OWNER));

const req = (path: string, method = "GET", body?: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`http://localhost/api/chat/tasks${path}`, { method, headers: { ...(body === undefined ? {} : { "content-type": "application/json" }), ...headers }, body: body === undefined ? undefined : typeof body === "string" ? body : JSON.stringify(body) });
const params = (id: string) => ({ params: Promise.resolve({ id }) });
const bearer = (token: string) => ({ authorization: `Bearer ${token}` });

let db: ReturnType<typeof fakeDb>;
const row = (account: string, title: string, extra: Row = {}): Row => ({ id: crypto.randomUUID(), account_id: account, title, kind: "small", done: false, done_at: null, week: WEEK, position: 1, ...extra });
const titles = async () => ((await (await list(req(""))).json()) as { tasks: { title: string }[] }).tasks.map((t) => t.title);

let logged: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  db = fakeDb();
  admin.mockReturnValue(db);
  auth.mockReset();
  tasksWriteLimits.member = new ChatTimingRateLimit(120, 60_000);
  tasksWriteLimits.agent = new ChatTimingRateLimit(60, 60_000);
  logged = vi.spyOn(console, "error").mockImplementation(() => {});
  vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OWNER);
  vi.stubEnv("CHAT_TASKS_AGENT_TOKEN", TOKEN);
});
afterEach(() => {
  vi.unstubAllEnvs();
  logged.mockRestore();
});

describe("who may use Tasks", () => {
  it("is the owner's own signed-in browser and nobody else", () => {
    expect(canUseTasks(signedIn(OWNER) as never)).toBe(true);
    expect(canUseTasks(signedIn(OTHER) as never)).toBe(false);
    expect(canUseTasks(signedIn(OWNER, {}, { admin: false }) as never)).toBe(false);
    expect(canUseTasks(signedIn(OWNER, { apiToken: true }) as never)).toBe(false);
    expect(canUseTasks(signedIn(OWNER, { agent: { id: "a" } }) as never)).toBe(false);
    expect(canUseTasks(signedIn(OWNER, {}, { botRooms: ["social"] }) as never)).toBe(false);
    expect(canUseTasks(signedIn(OWNER) as never, {})).toBe(false);
  });

  it("once opened to members: real members on their own browser, still never a token, an agent, a bot or a guest", () => {
    expect(TASKS_OWNER_ONLY).toBe(true);
    const open = (who: unknown) => canUseTasks(who as never, process.env, false);
    expect(open(signedIn(OWNER))).toBe(true);
    expect(open(signedIn(OTHER, {}, { admin: false }))).toBe(true);
    expect(open(signedIn(OTHER, {}, { admin: false, longboard: false, shortscout: true }))).toBe(true);
    expect(open(signedIn(OTHER, { apiToken: true }, { admin: false }))).toBe(false);
    expect(open(signedIn(OWNER, { apiToken: true }))).toBe(false);
    expect(open(signedIn(OTHER, { agent: { id: "a" } }, { admin: false }))).toBe(false);
    expect(open(signedIn(OWNER, { agent: { id: "a" } }))).toBe(false);
    expect(open(signedIn(OTHER, {}, { admin: false, botRooms: ["social"] }))).toBe(false);
    expect(open(signedIn(OTHER, {}, { admin: false, longboard: false, member: ["public-webinar"] }))).toBe(false);
    expect(open({ ok: true, user: { id: OTHER } })).toBe(false);
  });

  it("puts Tasks in the Apps list for the owner only", async () => {
    expect(await chatAppsFor(signedIn(OWNER) as never)).toContain("tasks");
    expect(await chatAppsFor(signedIn(OTHER) as never)).not.toContain("tasks");
    expect(await chatAppsFor(signedIn(OTHER, {}, { admin: false }) as never)).not.toContain("tasks");
  });

  const everyRoute: [string, () => Promise<Response>][] = [
    ["list", () => list(req(""))],
    ["add", () => add(req("", "POST", { title: "x" }))],
    ["edit", () => patch(req("/x", "PATCH", { title: "y" }), params("00000000-0000-4000-8000-000000000001"))],
    ["delete", () => remove(req("/x", "DELETE"), params("00000000-0000-4000-8000-000000000001"))],
    ["reorder", () => reorder(req("/reorder", "POST", { week: WEEK, kind: "small", ids: [] }))],
    ["carry", () => carry(req("/carry", "POST", { week: WEEK }))],
    ["clear finished", () => clearDone(req("/clear-done", "POST", { week: WEEK }))],
  ];
  const strangers: [string, unknown][] = [
    ["signed out", { ok: false, status: 401, error: "unauthenticated" }],
    ["a member", signedIn(OTHER, {}, { admin: false })],
    ["another admin", signedIn(OTHER)],
    ["a bot account", signedIn(OWNER, {}, { botRooms: ["social"] })],
    ["the owner's personal API token", signedIn(OWNER, { apiToken: true })],
    ["an agent the owner owns", signedIn(OWNER, { agent: { id: "agent" } })],
  ];
  it.each(strangers)("%s gets 404 from every route and nothing is read or written", async (_who, result) => {
    db = fakeDb([row(OWNER, "Owner's task")]);
    admin.mockReturnValue(db);
    auth.mockResolvedValue(result);
    for (const [name, run] of everyRoute) {
      const response = await run();
      expect(response.status, name).toBe(404);
      expect(await response.json(), name).toEqual({ error: "not_found" });
    }
    expect(db.calls).toEqual([]);
    expect(db.table).toHaveLength(1);
  });

  it("with no owner configured nobody gets in", async () => {
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", "");
    asOwner();
    expect((await list(req(""))).status).toBe(404);
  });
});

describe("the owner's routes", () => {
  beforeEach(asOwner);

  it("adds, lists, edits, finishes, moves and deletes", async () => {
    const first = (await (await add(req("", "POST", { title: "  Call   the bank " }))).json()).task;
    expect(first).toMatchObject({ title: "Call the bank", kind: "small", done: false, doneAt: null, week: WEEK });
    const second = (await (await add(req("", "POST", { title: "Launch", kind: "project", week: NEXT }))).json()).task;
    expect(second).toMatchObject({ kind: "project", week: NEXT });
    expect(second.position).toBeGreaterThan(first.position);
    expect(db.table.every((r) => r.account_id === OWNER)).toBe(true);

    const all = await (await list(req(""))).json();
    expect(all.week).toBe(WEEK);
    expect(all.tasks.map((t: { title: string }) => t.title).sort()).toEqual(["Call the bank", "Launch"]);
    expect(Object.keys(all.tasks[0]).sort()).toEqual(["done", "doneAt", "id", "kind", "position", "title", "week"]);
    expect(((await (await list(req(`?from=${NEXT}`))).json()).tasks as unknown[]).length).toBe(1);
    expect(((await (await list(req(`?to=${WEEK}`))).json()).tasks as { title: string }[])[0].title).toBe("Call the bank");
    expect((await list(req("?from=2026-12-22"))).status).toBe(400);

    const edited = (await (await patch(req("/x", "PATCH", { title: "Call the broker", kind: "project" }), params(first.id))).json()).task;
    expect(edited).toMatchObject({ title: "Call the broker", kind: "project" });

    const done = (await (await patch(req("/x", "PATCH", { done: true }), params(first.id))).json()).task;
    expect(done.done).toBe(true);
    expect(Date.parse(done.doneAt)).toBeGreaterThan(Date.now() - 5000);
    // Finishing it again keeps the first time.
    const again = (await (await patch(req("/x", "PATCH", { done: true }), params(first.id))).json()).task;
    expect(again.doneAt).toBe(done.doneAt);
    const reopened = (await (await patch(req("/x", "PATCH", { done: false }), params(first.id))).json()).task;
    expect(reopened).toMatchObject({ done: false, doneAt: null });

    const moved = (await (await patch(req("/x", "PATCH", { week: NEXT }), params(first.id))).json()).task;
    expect(moved.week).toBe(NEXT);

    expect(await (await remove(req("/x", "DELETE"), params(first.id))).json()).toEqual({ removed: 1 });
    expect((await remove(req("/x", "DELETE"), params(first.id))).status).toBe(404);
    expect(await titles()).toEqual(["Launch"]);
  });

  it("checks what it is sent", async () => {
    const bad: unknown[] = [{}, { title: "" }, { title: "x".repeat(301) }, { title: 5 }, { title: "a", kind: "huge" }, { title: "a", week: "2026-12-22" }, { title: "a", week: 5 }, { title: "a", position: -1 }, { title: "a", position: 1.5 }, "not json", "[]"];
    for (const body of bad) expect((await add(req("", "POST", body))).status, JSON.stringify(body)).toBe(400);
    expect(db.table).toHaveLength(0);

    const task = (await (await add(req("", "POST", { title: "a" }))).json()).task;
    for (const body of [{}, { title: " " }, { kind: "x" }, { week: "tomorrow" }, { done: "yes" }, { account_id: OTHER }, "nope"]) expect((await patch(req("/x", "PATCH", body), params(task.id))).status, JSON.stringify(body)).toBe(400);
    expect((await patch(req("/x", "PATCH", { title: "b" }), params("not-an-id"))).status).toBe(404);
    expect((await patch(req("/x", "PATCH", { title: "b" }), params("00000000-0000-4000-8000-00000000ffff"))).status).toBe(404);
    for (const body of [{ week: WEEK, kind: "small" }, { week: WEEK, kind: "x", ids: [] }, { week: "x", kind: "small", ids: [] }, { week: WEEK, kind: "small", ids: ["nope"] }]) expect((await reorder(req("/reorder", "POST", body))).status).toBe(400);
    expect((await carry(req("/carry", "POST", {}))).status).toBe(400);
    expect((await clearDone(req("/clear-done", "POST", { week: "2026-12-22" }))).status).toBe(400);
    expect(db.table[0].title).toBe("a");
  });

  it("refuses a write from another site", async () => {
    expect((await add(req("", "POST", { title: "x" }, { origin: "https://evil.example", host: "localhost" }))).status).toBe(403);
    expect((await add(req("", "POST", { title: "x" }, { origin: "http://localhost", host: "localhost" }))).status).toBe(200);
    expect(db.table).toHaveLength(1);
  });

  it("stops at the open-task limit: adding, putting back with Undo, and reopening", async () => {
    db = fakeDb([...Array.from({ length: TASK_OPEN_LIMIT }, (_, i) => row(OWNER, `t${i}`)), row(OWNER, "finished", { done: true, done_at: new Date().toISOString() })]);
    admin.mockReturnValue(db);
    const full = await add(req("", "POST", { title: "one more" }));
    expect(full.status).toBe(409);
    expect(await full.json()).toEqual({ error: "tasks_full", limit: TASK_OPEN_LIMIT });
    // Undo of an open task is an add like any other.
    expect((await add(req("", "POST", { title: "put back", position: 5, done: false }))).status).toBe(409);
    // Reopening a finished task would make 501 open.
    const finished = String(db.table.find((r) => r.title === "finished")?.id);
    const reopen = await patch(req("/x", "PATCH", { done: false }), params(finished));
    expect(reopen.status).toBe(409);
    expect(db.table.find((r) => r.id === finished)?.done).toBe(true);
    expect(db.table).toHaveLength(TASK_OPEN_LIMIT + 1);
    // A finished task put back with Undo is not an open task, so it fits; so does editing at the limit.
    expect((await add(req("", "POST", { title: "put back done", done: true }))).status).toBe(200);
    expect((await patch(req("/x", "PATCH", { title: "renamed" }), params(String(db.table[0].id)))).status).toBe(200);
    // Finishing one makes room: for a reopen, or an add, but not both.
    await patch(req("/x", "PATCH", { done: true }), params(String(db.table[0].id)));
    expect((await patch(req("/x", "PATCH", { done: false }), params(finished))).status).toBe(200);
    expect((await add(req("", "POST", { title: "one more" }))).status).toBe(409);
    expect(await (await add(req("", "POST", { title: "x", done: "yes" }))).json()).toEqual({ error: "done must be true or false" });
  });

  it("stops at the daily limit, whatever became of the rows", async () => {
    // 1,000 added in the last day, all finished long since: the open limit is nowhere near.
    const recent = new Date(Date.now() - 3_600_000).toISOString();
    db = fakeDb(Array.from({ length: TASK_DAILY_LIMIT }, (_, i) => row(OWNER, `d${i}`, { done: true, done_at: "2026-01-01T00:00:00.000Z", created_at: recent })));
    admin.mockReturnValue(db);
    const response = await add(req("", "POST", { title: "one more" }));
    expect(response.status).toBe(409);
    expect(await response.json()).toEqual({ error: "tasks_daily_limit", limit: TASK_DAILY_LIMIT });
    expect((await add(req("", "POST", { title: "one more", done: true }))).status).toBe(409);
    // Rows added more than a day ago do not count.
    for (const r of db.table.slice(0, 5)) r.created_at = new Date(Date.now() - 25 * 3_600_000).toISOString();
    expect((await add(req("", "POST", { title: "one more" }))).status).toBe(200);
  });

  it("limits writes per minute per account, and never reads", async () => {
    tasksWriteLimits.member = new ChatTimingRateLimit(3, 60_000);
    for (let i = 0; i < 3; i++) expect((await add(req("", "POST", { title: `t${i}` }))).status).toBe(200);
    const fourth = await add(req("", "POST", { title: "t3" }));
    expect(fourth.status).toBe(429);
    expect(await fourth.json()).toEqual({ error: "rate_limited" });
    expect((await carry(req("/carry", "POST", { week: WEEK }))).status).toBe(429);
    expect((await list(req(""))).status).toBe(200);
    expect(db.table).toHaveLength(3);
  });

  it("never loses an open task to a row cap, and never reads finished history", async () => {
    // More open tasks than one call returns (two merged accounts could hold this many), plus years of finished ones.
    const old = "2025-06-01T12:00:00.000Z";
    db = fakeDb([
      ...Array.from({ length: 2600 }, (_, i) => row(OWNER, `history ${i}`, { done: true, done_at: old, position: 5000 + i })),
      ...Array.from({ length: 1300 }, (_, i) => row(OWNER, `open ${i}`, { position: 1300 - i, week: i % 2 ? WEEK : LAST })),
      row(OWNER, "done today", { done: true, done_at: new Date().toISOString() }),
    ]);
    admin.mockReturnValue(db);
    const all = (await (await list(req(""))).json()).tasks as { title: string }[];
    expect(all).toHaveLength(1301);
    expect(all.some((t) => t.title.startsWith("history"))).toBe(false);
    expect(new Set(all.map((t) => t.title)).size).toBe(1301);
    // Every read named open or finished-today rows only; none could have fetched the history.
    for (const call of db.calls.filter((c) => c.startsWith("select"))) expect(call).toMatch(/done/);
    // A range of weeks is chosen by the database too.
    const lastOnly = (await (await list(req(`?from=${LAST}&to=${LAST}`))).json()).tasks as { week: string }[];
    expect(lastOnly).toHaveLength(650);
    expect(lastOnly.every((t) => t.week === LAST)).toBe(true);

    // The assistant's finish finds the very last open task, and its add sees it as a duplicate.
    expect(await (await agentFinish(req("/agent/finish", "POST", { items: [{ title: "open 1299" }, { title: "history 7" }] }, bearer(TOKEN)))).json()).toEqual({ changed: 1, missing: 1, removed: false });
    expect(db.table.find((r) => r.title === "open 1299")?.done).toBe(true);
    expect(await (await agentAdd(req("/agent/add", "POST", { items: [{ title: "OPEN 1297" }] }, bearer(TOKEN)))).json()).toEqual({ added: 0, skipped: 1 });
    // Carrying 650 tasks forward is one filtered write, with no list of ids.
    db.calls.length = 0;
    expect(await (await carry(req("/carry", "POST", { week: WEEK }))).json()).toEqual({ moved: 650 });
    expect(db.calls).toEqual(["update:account_id,done,week"]);
    expect(db.table.filter((r) => r.account_id === OWNER && r.done !== true && r.week === LAST)).toHaveLength(0);
  });

  it("reorders one group and leaves the rest alone", async () => {
    const ids: Record<string, string> = {};
    for (const [title, extra] of [["a", {}], ["b", {}], ["c", {}], ["p", { kind: "project" }], ["n", { week: NEXT }]] as [string, Row][]) ids[title] = (await (await add(req("", "POST", { title, ...extra }))).json()).task.id;
    const before = Object.fromEntries(db.table.map((r) => [r.title, r.position]));
    // Newest first to begin with.
    db.calls.length = 0;
    const response = await reorder(req("/reorder", "POST", { week: WEEK, kind: "small", ids: [ids.a, ids.p, ids.n, ids.c] }));
    expect(((await response.json()).tasks as { title: string }[]).map((t) => t.title)).toEqual(["a", "c", "b"]);
    const after = Object.fromEntries(db.table.map((r) => [r.title, r.position]));
    expect(after.p).toBe(before.p);
    expect(after.n).toBe(before.n);
    // One database call saves the whole new order (all of it or none), not one write per task.
    expect(db.calls.filter((c) => c.startsWith("rpc:"))).toEqual([`rpc:chat_tasks_set_positions:${OWNER}`]);
    expect(db.calls.filter((c) => c.startsWith("update"))).toEqual([]);
    // A task added afterwards still lands on top.
    await add(req("", "POST", { title: "d" }));
    expect(((await (await list(req(`?from=${WEEK}&to=${WEEK}`))).json()).tasks as { title: string; kind: string }[]).filter((t) => t.kind === "small").map((t) => t.title)).toEqual(["d", "a", "c", "b"]);
  });

  it("carries unfinished tasks forward and clears finished ones", async () => {
    db = fakeDb([
      row(OWNER, "old open", { week: LAST }),
      row(OWNER, "old done", { week: LAST, done: true, done_at: new Date().toISOString() }),
      row(OWNER, "now open"),
      row(OWNER, "now done", { done: true, done_at: new Date().toISOString() }),
      row(OWNER, "next open", { week: NEXT }),
    ]);
    admin.mockReturnValue(db);
    expect(await (await carry(req("/carry", "POST", { week: WEEK }))).json()).toEqual({ moved: 1 });
    expect(db.table.find((r) => r.title === "old open")?.week).toBe(WEEK);
    expect(db.table.find((r) => r.title === "old done")?.week).toBe(LAST);
    expect(db.table.find((r) => r.title === "next open")?.week).toBe(NEXT);
    expect(await (await carry(req("/carry", "POST", { week: WEEK }))).json()).toEqual({ moved: 0 });

    db.calls.length = 0;
    expect(await (await clearDone(req("/clear-done", "POST", { week: WEEK }))).json()).toEqual({ removed: 1 });
    expect(db.calls).toEqual(["delete:account_id,done,done_at,week"]);
    expect(db.table.map((r) => r.title).sort()).toEqual(["next open", "now open", "old done", "old open"]);
  });

  it("no longer lists a task finished before today (US Central), and keeps its row", async () => {
    db = fakeDb([row(OWNER, "yesterday", { done: true, done_at: new Date(Date.now() - 36 * 3_600_000).toISOString() }), row(OWNER, "just now", { done: true, done_at: new Date().toISOString() }), row(OWNER, "open")]);
    admin.mockReturnValue(db);
    expect((await titles()).sort()).toEqual(["just now", "open"]);
    expect(db.table).toHaveLength(3);
  });

  it("answers 503 when the database is not there or fails", async () => {
    admin.mockReturnValue(null);
    expect((await list(req(""))).status).toBe(503);
    admin.mockReturnValue({ from: () => { throw new Error("down"); } });
    expect((await list(req(""))).status).toBe(503);
    expect((await add(req("", "POST", { title: "x" }))).status).toBe(503);
  });

  it("logs a database failure by step and code, with no task text, account or key", async () => {
    const broken = fakeDb();
    admin.mockReturnValue({ ...broken, from: (name: string) => { const b = broken.from(name); b.then = (resolve: (value: unknown) => unknown) => Promise.resolve({ data: null, error: { code: "57014", message: "canceling statement: Secret title here" } }).then(resolve); return b; } });
    const response = await add(req("", "POST", { title: "Secret title here" }));
    expect(response.status).toBe(503);
    expect(await response.json()).toEqual({ error: "tasks_unavailable" });
    expect(logged).toHaveBeenCalledWith("[chat-tasks] database error", { step: "count_open", code: "57014" });
    const text = JSON.stringify(logged.mock.calls);
    for (const secret of ["Secret title", OWNER, TOKEN]) expect(text).not.toContain(secret);
  });
});

describe("one member can never reach another's tasks", () => {
  // Tasks is the owner's alone today; the rows are still kept per member. Here a second account
  // is let in (as it would be once Tasks opens up) and tries everything against the first one's rows.
  it("reads, edits, finishes, moves, reorders, carries, clears and deletes only its own", async () => {
    const theirs = [row(OWNER, "theirs open"), row(OWNER, "theirs old", { week: LAST }), row(OWNER, "theirs done", { done: true, done_at: new Date().toISOString() })];
    db = fakeDb(theirs);
    admin.mockReturnValue(db);
    const snapshot = JSON.stringify(db.table);
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OTHER);
    auth.mockResolvedValue(signedIn(OTHER));

    expect(await titles()).toEqual([]);
    for (const task of theirs) {
      expect((await patch(req("/x", "PATCH", { title: "mine now", done: true, week: NEXT, kind: "project" }), params(String(task.id)))).status).toBe(404);
      expect((await remove(req("/x", "DELETE"), params(String(task.id)))).status).toBe(404);
    }
    expect(await (await reorder(req("/reorder", "POST", { week: WEEK, kind: "small", ids: theirs.map((t) => String(t.id)) }))).json()).toEqual({ tasks: [] });
    expect(await (await carry(req("/carry", "POST", { week: WEEK }))).json()).toEqual({ moved: 0 });
    expect(await (await clearDone(req("/clear-done", "POST", { week: WEEK }))).json()).toEqual({ removed: 0 });
    expect(JSON.stringify(db.table)).toBe(snapshot);

    const mine = (await (await add(req("", "POST", { title: "mine" }))).json()).task;
    expect(db.table.find((r) => r.id === mine.id)?.account_id).toBe(OTHER);
    expect(await titles()).toEqual(["mine"]);

    // And the first account does not see the second one's.
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OWNER);
    asOwner();
    expect((await titles()).sort()).toEqual(["theirs done", "theirs old", "theirs open"]);
    expect((await remove(req("/x", "DELETE"), params(mine.id))).status).toBe(404);
  });

  it("every query names the account", async () => {
    asOwner();
    const task = (await (await add(req("", "POST", { title: "a" }))).json()).task;
    await list(req(""));
    await patch(req("/x", "PATCH", { done: true }), params(task.id));
    await reorder(req("/reorder", "POST", { week: WEEK, kind: "small", ids: [task.id] }));
    await carry(req("/carry", "POST", { week: NEXT }));
    await clearDone(req("/clear-done", "POST", { week: NEXT }));
    await remove(req("/x", "DELETE"), params(task.id));
    for (const call of db.calls.filter((c) => !c.startsWith("insert") && !c.startsWith("rpc:"))) expect(call).toContain("account_id");
    for (const call of db.calls.filter((c) => c.startsWith("rpc:"))) expect(call).toBe(`rpc:chat_tasks_set_positions:${OWNER}`);
    expect(db.table.every((r) => r.account_id === OWNER)).toBe(true);
    expect(db.calls.length).toBeGreaterThan(6);
  });
});

describe("the assistant's routes", () => {
  const agentRoutes: [string, (headers: Record<string, string>) => Response | Promise<Response>][] = [
    ["items", (h) => agentItems(req("/agent/items", "GET", undefined, h))],
    ["add", (h) => agentAdd(req("/agent/add", "POST", { items: [{ title: "x" }] }, h))],
    ["finish", (h) => agentFinish(req("/agent/finish", "POST", { items: [{ title: "x" }] }, h))],
  ];

  it("are off (404) until the key is set, however the caller signs in", async () => {
    asOwner();
    for (const value of ["", "short-key"]) {
      vi.stubEnv("CHAT_TASKS_AGENT_TOKEN", value);
      for (const [name, run] of agentRoutes) {
        expect((await run(bearer(value || TOKEN))).status, name).toBe(404);
        expect((await run({})).status, name).toBe(404);
      }
    }
    expect(db.calls).toEqual([]);
  });

  it("are off (404) with no owner configured", async () => {
    vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", "");
    for (const [name, run] of agentRoutes) expect((await run(bearer(TOKEN))).status, name).toBe(404);
  });

  it("answer a wrong or missing key with the same 404 as 'off', and never read the browser's sign-in", async () => {
    asOwner();
    for (const headers of [{}, bearer("wrong"), bearer(TOKEN + "x"), bearer(TOKEN.slice(0, -1)), { authorization: TOKEN }, { authorization: `Basic ${TOKEN}` }]) {
      for (const [name, run] of agentRoutes) {
        const response = await run(headers);
        expect(response.status, name).toBe(404);
        expect(await response.json(), name).toEqual({ error: "not_found" });
      }
    }
    expect(db.calls).toEqual([]);
    expect(auth).not.toHaveBeenCalled();
  });

  it("the key does not open the member routes", async () => {
    // requireChatUser treats any Bearer header as an API token; a token that is not one is signed out.
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    expect((await list(req("", "GET", undefined, bearer(TOKEN)))).status).toBe(404);
  });

  it("add: puts tasks on the owner's list, skips the same words in the same week, 50 at most", async () => {
    db = fakeDb([row(OWNER, "Pay invoice"), row(OTHER, "Someone else's"), row(OWNER, "Done today", { done: true, done_at: new Date().toISOString() }), row(OWNER, "Done last week", { done: true, done_at: new Date(Date.now() - 7 * 86_400_000).toISOString() })]);
    admin.mockReturnValue(db);
    const response = await agentAdd(req("/agent/add", "POST", { items: [{ title: "pay  invoice" }, { title: "First" }, { title: "Second", kind: "project", week: NEXT }, { title: "first" }, { title: "Someone else's" }, { title: "done today" }, { title: "Done last week" }] }, bearer(TOKEN)));
    // Skipped: already waiting, named twice, and finished earlier today. One finished last week is added again.
    expect(await response.json()).toEqual({ added: 4, skipped: 3 });
    const mine = db.table.filter((r) => r.account_id === OWNER && r.done !== true);
    expect(mine.map((r) => r.title).sort()).toEqual(["Done last week", "First", "Pay invoice", "Second", "Someone else's"]);
    expect(mine.find((r) => r.title === "Second")).toMatchObject({ kind: "project", week: NEXT });
    // The first of a batch stays first (higher position shows first).
    expect(Number(mine.find((r) => r.title === "First")?.position)).toBeGreaterThan(Number(mine.find((r) => r.title === "Second")?.position));
    expect(db.table.filter((r) => r.account_id === OTHER)).toHaveLength(1);

    expect(await (await agentAdd(req("/agent/add", "POST", { items: [{ title: "First" }] }, bearer(TOKEN)))).json()).toEqual({ added: 0, skipped: 1 });
    for (const body of [{}, { items: [] }, { items: Array(51).fill({ title: "a" }) }, { items: [{ title: "a", week: "2026-12-22" }] }, "nope"]) expect((await agentAdd(req("/agent/add", "POST", body, bearer(TOKEN)))).status).toBe(400);
  });

  it("add: stops at the open-task limit", async () => {
    db = fakeDb(Array.from({ length: TASK_OPEN_LIMIT - 1 }, (_, i) => row(OWNER, `t${i}`)));
    admin.mockReturnValue(db);
    expect((await agentAdd(req("/agent/add", "POST", { items: [{ title: "a" }, { title: "b" }] }, bearer(TOKEN)))).status).toBe(409);
    expect(db.table).toHaveLength(TASK_OPEN_LIMIT - 1);
  });

  it("finish: closes open tasks by exact title, on the owner's list only", async () => {
    db = fakeDb([row(OWNER, "Pay invoice"), row(OWNER, "Pay invoice", { week: LAST }), row(OWNER, "Pay invoice today"), row(OWNER, "Call Liz"), row(OWNER, "Already", { done: true, done_at: new Date().toISOString() }), row(OTHER, "Pay invoice"), row(OTHER, "Call Liz")]);
    admin.mockReturnValue(db);
    const response = await agentFinish(req("/agent/finish", "POST", { items: [{ title: " pay INVOICE ", week: WEEK }, { title: "Pay" }, { title: "Already" }] }, bearer(TOKEN)));
    expect(await response.json()).toEqual({ changed: 1, missing: 2, removed: false });
    const mine = (title: string, week = WEEK) => db.table.find((r) => r.account_id === OWNER && r.title === title && r.week === week);
    expect(mine("Pay invoice")?.done).toBe(true);
    expect(typeof mine("Pay invoice")?.done_at).toBe("string");
    expect(mine("Pay invoice", LAST)?.done).toBe(false);
    expect(mine("Pay invoice today")?.done).toBe(false);

    expect(await (await agentFinish(req("/agent/finish", "POST", { items: [{ title: "Call Liz" }, { title: "Pay invoice" }], remove: true }, bearer(TOKEN)))).json()).toEqual({ changed: 2, missing: 0, removed: true });
    expect(db.table.filter((r) => r.account_id === OWNER).map((r) => r.title).sort()).toEqual(["Already", "Pay invoice", "Pay invoice today"]);
    // The other account's same-named tasks were never touched.
    expect(db.table.filter((r) => r.account_id === OTHER)).toEqual([expect.objectContaining({ title: "Pay invoice", done: false }), expect.objectContaining({ title: "Call Liz", done: false })]);
    expect((await agentFinish(req("/agent/finish", "POST", { items: [] }, bearer(TOKEN)))).status).toBe(400);
  });

  it("finish: hundreds of matches are written a few ids at a time", async () => {
    db = fakeDb(Array.from({ length: 250 }, (_, i) => row(OWNER, "Same words", { week: shiftTaskWeek(WEEK, -i) })));
    admin.mockReturnValue(db);
    expect(await (await agentFinish(req("/agent/finish", "POST", { items: [{ title: "same words" }] }, bearer(TOKEN)))).json()).toEqual({ changed: 250, missing: 0, removed: false });
    expect(db.table.every((r) => r.done === true)).toBe(true);
    expect(db.mostIds()).toBeLessThanOrEqual(100);
    expect(db.calls.filter((c) => c.startsWith("update"))).toHaveLength(3);
  });

  it("limits the assistant's writes per minute", async () => {
    tasksWriteLimits.agent = new ChatTimingRateLimit(2, 60_000);
    for (let i = 0; i < 2; i++) expect((await agentAdd(req("/agent/add", "POST", { items: [{ title: `t${i}` }] }, bearer(TOKEN)))).status).toBe(200);
    expect((await agentAdd(req("/agent/add", "POST", { items: [{ title: "t2" }] }, bearer(TOKEN)))).status).toBe(429);
    expect((await agentItems(req("/agent/items", "GET", undefined, bearer(TOKEN)))).status).toBe(200);
    // A wrong key never uses up the allowance.
    expect((await agentAdd(req("/agent/add", "POST", { items: [{ title: "t3" }] }, bearer("wrong")))).status).toBe(404);
  });

  it("items: the owner's list in the old site's shape", async () => {
    const at = new Date().toISOString();
    db = fakeDb([row(OWNER, "Open", { position: 7, kind: "project" }), row(OWNER, "Done", { done: true, done_at: at }), row(OTHER, "Not the owner's")]);
    admin.mockReturnValue(db);
    const body = await (await agentItems(req("/agent/items", "GET", undefined, bearer(TOKEN)))).json();
    expect(body.items).toEqual([
      { id: expect.any(String), title: "Open", kind: "project", done: false, week: WEEK, order: 7 },
      { id: expect.any(String), title: "Done", kind: "small", done: true, week: WEEK, order: 1, doneAt: Date.parse(at) },
    ]);
  });

  it("the key is compared in constant time and is never written to a log", () => {
    const server = readFileSync("lib/chatTasksServer.ts", "utf8");
    expect(server).toContain("timingSafeEqual(digest(given), digest(secret))");
    // The only things logged are a step name, a database code and an error's class name.
    const logs = [...server.matchAll(/console\.\w+\(([^\n]*)\)/g)].map((m) => m[1]);
    expect(logs).toHaveLength(2);
    for (const line of logs) expect(line).not.toMatch(/secret|given|token|authorization|title|accountId|message/i);
    for (const file of ["app/api/chat/tasks/agent/items/route.ts", "app/api/chat/tasks/agent/add/route.ts", "app/api/chat/tasks/agent/finish/route.ts"]) expect(readFileSync(file, "utf8")).not.toMatch(/console\./);
  });
});

describe("the migration", () => {
  const sql = readFileSync("supabase/migrations/20270131120000_chat_tasks.sql", "utf8");
  it("keeps the table behind the service role and tells the profile merge about it", () => {
    expect(sql).toMatch(/^begin;$/m);
    expect(sql.trimEnd().endsWith("commit;")).toBe(true);
    expect(sql).toContain("alter table public.chat_tasks enable row level security;");
    expect(sql).not.toMatch(/create policy/i);
    expect(sql).toContain("revoke all on public.chat_tasks from public,anon,authenticated,service_role;");
    expect(sql).toContain("when 'chat_tasks.account_id' then 'move'");
    expect(sql).toContain("on public.chat_tasks(account_id, week)");
    expect(sql).toContain("revoke all on function public.chat_tasks_set_positions(uuid, uuid[], bigint[]) from public, anon, authenticated;");
  });
  it("checks the merge function's fingerprint before anything else (scripts/tests/chat-tasks-database.mjs runs it for real)", () => {
    const guard = sql.indexOf("md5(pg_get_functiondef(p.oid))");
    expect(guard).toBeGreaterThan(0);
    expect(guard).toBeLessThan(sql.indexOf("create table"));
    expect(sql).toContain("actual is distinct from '59b014a0c7c8f69326e69db9a2af7b21' and actual is distinct from '08425a261a1e5cedda5e6e114e06b1f0'");
  });
  it("keeps every account column the function before it classified", () => {
    const earlier = readFileSync("supabase/migrations/20270102120000_chat_crosswords.sql", "utf8");
    const lines = (text: string) => text.split("\n").filter((line) => /^\s+when '[a-z_.]+' then '(move|keep|special)'$/.test(line)).map((line) => line.trim());
    expect(lines(earlier).length).toBeGreaterThan(30);
    expect(lines(sql).filter((line) => !line.includes("chat_tasks"))).toEqual(lines(earlier));
  });
});
