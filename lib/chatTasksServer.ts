import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { chatOwnerAccountId } from "@/lib/chatOwner";
import { canUseTasks } from "@/lib/chatTasksAccess";
import { ChatTimingRateLimit } from "@/lib/chatTimings";
import { TASK_DAILY_LIMIT, TASK_OPEN_LIMIT, TaskInputError, isTaskKind, startOfCentralDay, type ChatTask, type TaskKind } from "@/lib/chatTasks";

// Tasks on the server: the gate every /api/chat/tasks route goes through, and the few reads and
// writes of public.chat_tasks. Every one of them names the account it acts for, and that account
// is always the signed-in member's own (or, on the assistant's routes, the owner's): no route
// takes an account id from the request.

type Db = NonNullable<ReturnType<typeof createChatAdminClient>>;

export const TASKS_TABLE = "chat_tasks";
export const TASK_COLUMNS = "id,title,kind,done,done_at,week,position";
/** The assistant's key for the owner's list. Unset (or shorter than 32 characters) switches its routes off. */
export const TASKS_AGENT_TOKEN_ENV = "CHAT_TASKS_AGENT_TOKEN";
const MIN_TOKEN_LENGTH = 32;
/** The database API hands back at most this many rows a call, so every list is read in pages of it. */
const PAGE = 1000;
const MAX_PAGES = 20;
/** Ids named in one filtered write: a few at a time, so no request carries hundreds in its address. */
const ID_CHUNK = 100;

/**
 * Writes per account per minute, the chat's usual in-memory limiter (as the gainers levels and
 * host-test routes use). The lasting caps are in the database rules below: 500 open tasks, and
 * 1,000 added in any 24 hours.
 */
export const tasksWriteLimits = { member: new ChatTimingRateLimit(120, 60_000), agent: new ChatTimingRateLimit(60, 60_000) };

export const tasksJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** What everyone who may not use Tasks is told, whoever they are: there is nothing here. */
export const tasksNotFound = () => tasksJson({ error: "not_found" }, 404);

export type TasksContext = { db: Db; accountId: string };
type Gate = { ok: true; ctx: TasksContext } | { ok: false; response: NextResponse };

/** The signed-in member's own list: allowed into Tasks (canUseTasks), with the service-role client. */
export async function tasksContext(req: NextRequest, options: { write?: boolean } = {}): Promise<Gate> {
  const auth = await requireChatUser(req);
  // Signed out, not allowed, a bot, a personal API token, an agent's token: the same 404.
  if (!auth.ok || !canUseTasks(auth)) return { ok: false, response: tasksNotFound() };
  if (options.write && !requestOriginAllowed(req)) return { ok: false, response: tasksJson({ error: "origin_not_allowed" }, 403) };
  if (options.write && !tasksWriteLimits.member.allow(auth.user.id)) return { ok: false, response: tasksJson({ error: "rate_limited" }, 429) };
  const db = createChatAdminClient();
  if (!db) return { ok: false, response: tasksJson({ error: "tasks_unavailable" }, 503) };
  return { ok: true, ctx: { db, accountId: auth.user.id } };
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * The assistant's way in to the OWNER's list: `Authorization: Bearer <CHAT_TASKS_AGENT_TOKEN>`.
 * No browser sign-in is read. Off until the key and the owner's account are both set, and a
 * missing or wrong key gets the same 404 as "off", so the routes cannot be found by trying them.
 */
export function tasksAgentContext(req: NextRequest, options: { write?: boolean } = {}, env: Record<string, string | undefined> = process.env): Gate {
  const secret = env[TASKS_AGENT_TOKEN_ENV]?.trim();
  const owner = chatOwnerAccountId(env);
  if (!secret || secret.length < MIN_TOKEN_LENGTH || !owner) return { ok: false, response: tasksNotFound() };
  const given = /^bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  // Hashing first makes both sides the same length, so the comparison never exits early on length.
  if (!given || !timingSafeEqual(digest(given), digest(secret))) return { ok: false, response: tasksNotFound() };
  if (options.write && !tasksWriteLimits.agent.allow(owner)) return { ok: false, response: tasksJson({ error: "rate_limited" }, 429) };
  const db = createChatAdminClient();
  if (!db) return { ok: false, response: tasksJson({ error: "tasks_unavailable" }, 503) };
  return { ok: true, ctx: { db, accountId: owner } };
}

export async function readTasksBody(req: NextRequest): Promise<Record<string, unknown> | null> {
  try {
    const text = await req.text();
    if (text.length > 100_000) return null;
    const body: unknown = JSON.parse(text);
    return body && typeof body === "object" && !Array.isArray(body) ? (body as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** The open-task limit or the daily limit was reached. */
export class TasksLimitError extends Error {
  constructor(readonly limit: "open" | "daily") {
    super(limit);
  }
}
/** The database refused or failed. Carries which step and the database's error code, never a task's words. */
class TasksDbError extends Error {
  constructor(readonly step: string, readonly code: string) {
    super(step);
  }
}

/** Runs a route's work; a TaskInputError answers 400 with its message, a limit 409, anything else 503 (and is logged). */
export async function tasksAnswer(run: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TaskInputError) return tasksJson({ error: error.message }, 400);
    if (error instanceof TasksLimitError) return tasksJson(error.limit === "open" ? { error: "tasks_full", limit: TASK_OPEN_LIMIT } : { error: "tasks_daily_limit", limit: TASK_DAILY_LIMIT }, 409);
    // What failed and the database's code only: no task text, no account, no key.
    if (error instanceof TasksDbError) console.error("[chat-tasks] database error", { step: error.step, code: error.code });
    else console.error("[chat-tasks] unexpected error", { name: error instanceof Error ? error.name : typeof error });
    return tasksJson({ error: "tasks_unavailable" }, 503);
  }
}

type Row = { id: string; title: string; kind: string; done: boolean; done_at: string | null; week: string; position: number | string };
type Result = { data: unknown; error: unknown; count?: number | null };

function toTask(row: Row): ChatTask {
  const kind: TaskKind = isTaskKind(row.kind) ? row.kind : "small";
  return { id: row.id, title: row.title, kind, done: row.done === true, doneAt: row.done ? row.done_at : null, week: String(row.week).slice(0, 10), position: Number(row.position) || 0 };
}

function failed(step: string, error: unknown): TasksDbError {
  const code = (error as { code?: unknown } | null)?.code;
  return new TasksDbError(step, typeof code === "string" ? code.slice(0, 40) : "unknown");
}

function rows(step: string, result: Result): Row[] {
  if (result.error) throw failed(step, result.error);
  return (Array.isArray(result.data) ? result.data : result.data ? [result.data] : []) as Row[];
}

function counted(step: string, result: Result): number {
  if (result.error || typeof result.count !== "number") throw failed(step, result.error);
  return result.count;
}

/** Every row a query matches, read a page at a time, so the API's row cap can never cut a list short. */
async function everyRow(step: string, page: (from: number, to: number) => PromiseLike<Result>): Promise<Row[]> {
  const all: Row[] = [];
  for (let index = 0; index < MAX_PAGES; index++) {
    const found = rows(step, await page(index * PAGE, index * PAGE + PAGE - 1));
    all.push(...found);
    if (found.length < PAGE) return all;
  }
  throw new TasksDbError(step, "too_many_rows");
}

export type TaskWeeks = { from?: string; to?: string };

/** Every open task of the account (in the weeks asked for). Complete: read in pages. */
export async function openTasks(ctx: TasksContext, weeks: TaskWeeks = {}): Promise<ChatTask[]> {
  const found = await everyRow("read_open", (from, to) => {
    let query = ctx.db.from(TASKS_TABLE).select(TASK_COLUMNS).eq("account_id", ctx.accountId).eq("done", false);
    if (weeks.from) query = query.gte("week", weeks.from);
    if (weeks.to) query = query.lte("week", weeks.to);
    return query.order("position", { ascending: false }).order("id", { ascending: true }).range(from, to);
  });
  return found.map(toTask);
}

/** The account's tasks finished since today began (US Central): the finished ones the card still shows. */
export async function tasksDoneToday(ctx: TasksContext, weeks: TaskWeeks = {}, now: number = Date.now()): Promise<ChatTask[]> {
  const since = new Date(startOfCentralDay(now)).toISOString();
  const found = await everyRow("read_done", (from, to) => {
    let query = ctx.db.from(TASKS_TABLE).select(TASK_COLUMNS).eq("account_id", ctx.accountId).eq("done", true).gte("done_at", since);
    if (weeks.from) query = query.gte("week", weeks.from);
    if (weeks.to) query = query.lte("week", weeks.to);
    return query.order("done_at", { ascending: false }).order("id", { ascending: true }).range(from, to);
  });
  return found.map(toTask);
}

/**
 * The account's list as the card shows it: every open task, and the ones finished today. The
 * database does the choosing, so finished tasks from earlier days are never read at all.
 */
export async function listTasks(ctx: TasksContext, weeks: TaskWeeks = {}, now: number = Date.now()): Promise<ChatTask[]> {
  const [open, done] = await Promise.all([openTasks(ctx, weeks), tasksDoneToday(ctx, weeks, now)]);
  return [...open, ...done];
}

/** One task of this account, or null: another member's id is the same as no id at all. */
export async function findTask(ctx: TasksContext, id: string): Promise<ChatTask | null> {
  const found = rows("read_one", await ctx.db.from(TASKS_TABLE).select(TASK_COLUMNS).eq("account_id", ctx.accountId).eq("id", id).limit(1));
  return found[0] ? toTask(found[0]) : null;
}

/** How many open tasks the account holds: counted by the database, never by reading rows. */
export async function countOpenTasks(ctx: TasksContext): Promise<number> {
  return counted("count_open", await ctx.db.from(TASKS_TABLE).select("id", { count: "exact", head: true }).eq("account_id", ctx.accountId).eq("done", false));
}

async function countAddedSince(ctx: TasksContext, since: string): Promise<number> {
  return counted("count_added", await ctx.db.from(TASKS_TABLE).select("id", { count: "exact", head: true }).eq("account_id", ctx.accountId).gte("created_at", since));
}

/** Refuses when `more` extra open tasks would pass the open limit (an add, an Undo, a reopened task). */
export async function requireRoomForOpenTasks(ctx: TasksContext, more: number): Promise<void> {
  if (more > 0 && (await countOpenTasks(ctx)) + more > TASK_OPEN_LIMIT) throw new TasksLimitError("open");
}

export type NewTask = { title: string; kind: TaskKind; week: string; position?: number; done?: boolean };

/**
 * Adds tasks on top of the list (the first of a batch stays first). Refuses past the open limit
 * (finished ones do not count toward it) and past the daily limit (every added row counts).
 */
export async function addTasks(ctx: TasksContext, wanted: readonly NewTask[], now: number = Date.now()): Promise<ChatTask[]> {
  if (!wanted.length) return [];
  await requireRoomForOpenTasks(ctx, wanted.filter((task) => !task.done).length);
  if ((await countAddedSince(ctx, new Date(now - 24 * 3_600_000).toISOString())) + wanted.length > TASK_DAILY_LIMIT) throw new TasksLimitError("daily");
  const highest = rows("read_top", await ctx.db.from(TASKS_TABLE).select("position").eq("account_id", ctx.accountId).order("position", { ascending: false }).limit(1));
  const top = Math.max(now, highest[0] ? Number(highest[0].position) + 1 : 0);
  const stamp = new Date(now).toISOString();
  const insert = wanted.map((task, index) => ({
    account_id: ctx.accountId,
    title: task.title,
    kind: task.kind,
    week: task.week,
    done: task.done === true,
    done_at: task.done === true ? stamp : null,
    position: task.position ?? top + (wanted.length - 1 - index),
  }));
  return rows("add", await ctx.db.from(TASKS_TABLE).insert(insert).select(TASK_COLUMNS)).map(toTask);
}

export type TaskPatch = { title?: string; kind?: TaskKind; week?: string; done?: boolean };

function changeOf(patch: TaskPatch, now: number): Record<string, unknown> {
  const stamp = new Date(now).toISOString();
  const change: Record<string, unknown> = { updated_at: stamp };
  if (patch.title !== undefined) change.title = patch.title;
  if (patch.kind !== undefined) change.kind = patch.kind;
  if (patch.week !== undefined) change.week = patch.week;
  if (patch.done !== undefined) {
    change.done = patch.done;
    change.done_at = patch.done ? stamp : null;
  }
  return change;
}

const chunks = (ids: readonly string[]) => Array.from({ length: Math.ceil(ids.length / ID_CHUNK) }, (_, index) => ids.slice(index * ID_CHUNK, (index + 1) * ID_CHUNK));

/** Changes this account's tasks named in `ids` (a few ids a call); returns how many changed. */
export async function updateTasks(ctx: TasksContext, ids: readonly string[], patch: TaskPatch, now: number = Date.now()): Promise<ChatTask[]> {
  const changed: ChatTask[] = [];
  for (const some of chunks(ids)) changed.push(...rows("update", await ctx.db.from(TASKS_TABLE).update(changeOf(patch, now)).eq("account_id", ctx.accountId).in("id", some).select(TASK_COLUMNS)).map(toTask));
  return changed;
}

/** Removes this account's tasks named in `ids` (a few ids a call); returns how many went. */
export async function deleteTasks(ctx: TasksContext, ids: readonly string[]): Promise<number> {
  let removed = 0;
  for (const some of chunks(ids)) removed += rows("delete", await ctx.db.from(TASKS_TABLE).delete().eq("account_id", ctx.accountId).in("id", some).select("id")).length;
  return removed;
}

/** New positions for some of the account's open tasks, all in one statement (public.chat_tasks_set_positions): all of them or none. */
export async function setTaskPositions(ctx: TasksContext, moves: readonly { id: string; position: number }[]): Promise<number> {
  if (!moves.length) return 0;
  const result = await ctx.db.rpc("chat_tasks_set_positions", { p_account: ctx.accountId, p_ids: moves.map((move) => move.id), p_positions: moves.map((move) => move.position) });
  if (result.error) throw failed("reorder", result.error);
  return Number(result.data) || 0;
}

/** Moves every open task from a week before `week` into it, in one filtered write (no ids are sent). */
export async function carryTasksInto(ctx: TasksContext, week: string, now: number = Date.now()): Promise<number> {
  return rows("carry", await ctx.db.from(TASKS_TABLE).update(changeOf({ week }, now)).eq("account_id", ctx.accountId).eq("done", false).lt("week", week).select("id")).length;
}

/** Removes the finished tasks still showing in `week` (finished today), in one filtered write. */
export async function clearDoneTasks(ctx: TasksContext, week: string, now: number = Date.now()): Promise<number> {
  const since = new Date(startOfCentralDay(now)).toISOString();
  return rows("clear_done", await ctx.db.from(TASKS_TABLE).delete().eq("account_id", ctx.accountId).eq("week", week).eq("done", true).gte("done_at", since).select("id")).length;
}
