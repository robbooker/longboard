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
import { canUseTasks } from "@/lib/chatTasksAccess";
import { TASK_OPEN_LIMIT, currentTaskWeek, shiftTaskWeek } from "@/lib/chatTasks";

type Row = Record<string, unknown>;

/** A stand-in for the service-role client: one chat_tasks table that honours every filter it is given. */
function fakeDb(seed: Row[] = []) {
  const table: Row[] = seed.map((row) => ({ ...row }));
  let count = 0;
  const calls: string[] = [];
  const from = (name: string) => {
    if (name !== "chat_tasks") throw new Error(`unexpected table ${name}`);
    const filters: Array<(row: Row) => boolean> = [];
    const filterNames: string[] = [];
    let action: "select" | "insert" | "update" | "delete" = "select";
    let payload: Row | Row[] | null = null;
    let limit = Infinity;
    let order: { column: string; ascending: boolean } | null = null;
    const run = () => {
      calls.push(`${action}:${filterNames.sort().join(",")}`);
      if (action === "insert") {
        const made = (payload as Row[]).map((row) => ({ id: `00000000-0000-4000-8000-${String(++count).padStart(12, "0")}`, created_at: new Date().toISOString(), ...row }));
        table.push(...made);
        return { data: made.map((row) => ({ ...row })), error: null };
      }
      const hit = table.filter((row) => filters.every((f) => f(row)));
      if (action === "update") {
        for (const row of hit) Object.assign(row, payload);
        return { data: hit.map((row) => ({ ...row })), error: null };
      }
      if (action === "delete") {
        for (const row of hit) table.splice(table.indexOf(row), 1);
        return { data: hit.map((row) => ({ ...row })), error: null };
      }
      let out = [...hit];
      if (order) out.sort((a, b) => (Number(a[order!.column]) - Number(b[order!.column])) * (order!.ascending ? 1 : -1));
      return { data: out.slice(0, limit).map((row) => ({ ...row })), error: null };
    };
    const builder = {
      select: () => builder,
      insert: (rows: Row[]) => ((action = "insert"), (payload = rows), builder),
      update: (change: Row) => ((action = "update"), (payload = change), builder),
      delete: () => ((action = "delete"), builder),
      eq: (column: string, value: unknown) => (filters.push((row) => row[column] === value), filterNames.push(column), builder),
      in: (column: string, values: unknown[]) => (filters.push((row) => values.includes(row[column])), filterNames.push(column), builder),
      order: (column: string, options?: { ascending?: boolean }) => ((order = { column, ascending: options?.ascending !== false }), builder),
      limit: (n: number) => ((limit = n), builder),
      then: (resolve: (value: unknown) => unknown, reject?: (error: unknown) => unknown) => Promise.resolve().then(run).then(resolve, reject),
    };
    return builder;
  };
  return { from, table, calls };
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

beforeEach(() => {
  db = fakeDb();
  admin.mockReturnValue(db);
  auth.mockReset();
  vi.stubEnv("CHAT_OWNER_ACCOUNT_ID", OWNER);
  vi.stubEnv("CHAT_TASKS_AGENT_TOKEN", TOKEN);
});
afterEach(() => vi.unstubAllEnvs());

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

  it("stops at the open-task limit", async () => {
    db = fakeDb(Array.from({ length: TASK_OPEN_LIMIT }, (_, i) => row(OWNER, `t${i}`)));
    admin.mockReturnValue(db);
    const full = await add(req("", "POST", { title: "one more" }));
    expect(full.status).toBe(409);
    expect((await full.json()).error).toBe("tasks_full");
    expect(db.table).toHaveLength(TASK_OPEN_LIMIT);
    // Finishing one makes room.
    await patch(req("/x", "PATCH", { done: true }), params(String(db.table[0].id)));
    expect((await add(req("", "POST", { title: "one more" }))).status).toBe(200);
  });

  it("reorders one group and leaves the rest alone", async () => {
    const ids: Record<string, string> = {};
    for (const [title, extra] of [["a", {}], ["b", {}], ["c", {}], ["p", { kind: "project" }], ["n", { week: NEXT }]] as [string, Row][]) ids[title] = (await (await add(req("", "POST", { title, ...extra }))).json()).task.id;
    const before = Object.fromEntries(db.table.map((r) => [r.title, r.position]));
    // Newest first to begin with.
    const response = await reorder(req("/reorder", "POST", { week: WEEK, kind: "small", ids: [ids.a, ids.p, ids.n, ids.c] }));
    expect(((await response.json()).tasks as { title: string }[]).map((t) => t.title)).toEqual(["a", "c", "b"]);
    const after = Object.fromEntries(db.table.map((r) => [r.title, r.position]));
    expect(after.p).toBe(before.p);
    expect(after.n).toBe(before.n);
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

    expect(await (await clearDone(req("/clear-done", "POST", { week: WEEK }))).json()).toEqual({ removed: 1 });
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
    for (const call of db.calls.filter((c) => !c.startsWith("insert"))) expect(call).toContain("account_id");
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

  it("refuse a wrong or missing key, and never read the browser's sign-in", async () => {
    asOwner();
    for (const headers of [{}, bearer("wrong"), bearer(TOKEN + "x"), bearer(TOKEN.slice(0, -1)), { authorization: TOKEN }, { authorization: `Basic ${TOKEN}` }]) {
      for (const [name, run] of agentRoutes) {
        const response = await run(headers);
        expect(response.status, name).toBe(401);
        expect(JSON.stringify(await response.json())).not.toContain(TOKEN);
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
    db = fakeDb([row(OWNER, "Pay invoice"), row(OTHER, "Someone else's")]);
    admin.mockReturnValue(db);
    const response = await agentAdd(req("/agent/add", "POST", { items: [{ title: "pay  invoice" }, { title: "First" }, { title: "Second", kind: "project", week: NEXT }, { title: "first" }, { title: "Someone else's" }] }, bearer(TOKEN)));
    expect(await response.json()).toEqual({ added: 3, skipped: 2 });
    const mine = db.table.filter((r) => r.account_id === OWNER);
    expect(mine.map((r) => r.title).sort()).toEqual(["First", "Pay invoice", "Second", "Someone else's"]);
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

  it("the key is never written to a log or an answer", () => {
    const source = ["lib/chatTasksServer.ts", "app/api/chat/tasks/agent/items/route.ts", "app/api/chat/tasks/agent/add/route.ts", "app/api/chat/tasks/agent/finish/route.ts"].map((file) => readFileSync(file, "utf8")).join("\n");
    expect(source).not.toMatch(/console\./);
    expect(source).toContain("timingSafeEqual(digest(given), digest(secret))");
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
  });
  it("keeps every account column the function before it classified", () => {
    const earlier = readFileSync("supabase/migrations/20270102120000_chat_crosswords.sql", "utf8");
    const lines = (text: string) => text.split("\n").filter((line) => /^\s+when '[a-z_.]+' then '(move|keep|special)'$/.test(line)).map((line) => line.trim());
    expect(lines(earlier).length).toBeGreaterThan(30);
    expect(lines(sql).filter((line) => !line.includes("chat_tasks"))).toEqual(lines(earlier));
  });
});
