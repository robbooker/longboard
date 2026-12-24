import { createHash, timingSafeEqual } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { chatOwnerAccountId } from "@/lib/chatOwner";
import { canUseTasks } from "@/lib/chatTasksAccess";
import { TASK_OPEN_LIMIT, TaskInputError, isTaskKind, taskStillListed, topTaskPosition, type ChatTask, type TaskKind } from "@/lib/chatTasks";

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
/** The most rows one read returns: the open limit plus room for the day's finished tasks. */
const READ_LIMIT = 2000;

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
  const db = createChatAdminClient();
  if (!db) return { ok: false, response: tasksJson({ error: "tasks_unavailable" }, 503) };
  return { ok: true, ctx: { db, accountId: auth.user.id } };
}

const digest = (text: string) => createHash("sha256").update(text).digest();

/**
 * The assistant's way in to the OWNER's list: `Authorization: Bearer <CHAT_TASKS_AGENT_TOKEN>`.
 * No browser sign-in is read. Off (404) until the key and the owner's account are both set.
 */
export function tasksAgentContext(req: NextRequest, env: Record<string, string | undefined> = process.env): Gate {
  const secret = env[TASKS_AGENT_TOKEN_ENV]?.trim();
  const owner = chatOwnerAccountId(env);
  if (!secret || secret.length < MIN_TOKEN_LENGTH || !owner) return { ok: false, response: tasksNotFound() };
  const given = /^bearer (.+)$/i.exec(req.headers.get("authorization") ?? "")?.[1]?.trim();
  // Hashing first makes both sides the same length, so the comparison never exits early on length.
  if (!given || !timingSafeEqual(digest(given), digest(secret))) return { ok: false, response: tasksJson({ error: "unauthorized" }, 401) };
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

/** Runs a route's work; a TaskInputError answers 400 with its message, anything else 503. */
export async function tasksAnswer(run: () => Promise<NextResponse>): Promise<NextResponse> {
  try {
    return await run();
  } catch (error) {
    if (error instanceof TaskInputError) return tasksJson({ error: error.message }, 400);
    if (error instanceof TasksLimitError) return tasksJson({ error: "tasks_full", limit: TASK_OPEN_LIMIT }, 409);
    return tasksJson({ error: "tasks_unavailable" }, 503);
  }
}

export class TasksLimitError extends Error {}
class TasksDbError extends Error {}

type Row = { id: string; title: string; kind: string; done: boolean; done_at: string | null; week: string; position: number | string };

function toTask(row: Row): ChatTask {
  const kind: TaskKind = isTaskKind(row.kind) ? row.kind : "small";
  return { id: row.id, title: row.title, kind, done: row.done === true, doneAt: row.done ? row.done_at : null, week: String(row.week).slice(0, 10), position: Number(row.position) || 0 };
}

function rows(result: { data: unknown; error: unknown }): Row[] {
  if (result.error) throw new TasksDbError();
  return (Array.isArray(result.data) ? result.data : result.data ? [result.data] : []) as Row[];
}

/**
 * The account's list as the card shows it: every open task, and the finished ones that have not
 * left yet (finished today, US Central). Older finished rows stay in the table and are not read out.
 */
export async function listTasks(ctx: TasksContext, now: number = Date.now()): Promise<ChatTask[]> {
  const found = rows(await ctx.db.from(TASKS_TABLE).select(TASK_COLUMNS).eq("account_id", ctx.accountId).order("position", { ascending: false }).limit(READ_LIMIT));
  return found.map(toTask).filter((task) => taskStillListed(task, now));
}

/** One task of this account, or null: another member's id is the same as no id at all. */
export async function findTask(ctx: TasksContext, id: string): Promise<ChatTask | null> {
  const found = rows(await ctx.db.from(TASKS_TABLE).select(TASK_COLUMNS).eq("account_id", ctx.accountId).eq("id", id).limit(1));
  return found[0] ? toTask(found[0]) : null;
}

export type NewTask = { title: string; kind: TaskKind; week: string; position?: number; done?: boolean };

/** Adds tasks on top of the list (the first of a batch stays first). Refuses past the open limit. */
export async function addTasks(ctx: TasksContext, wanted: readonly NewTask[], existing: readonly ChatTask[], now: number = Date.now()): Promise<ChatTask[]> {
  if (!wanted.length) return [];
  const open = existing.filter((task) => !task.done).length;
  if (open + wanted.filter((task) => !task.done).length > TASK_OPEN_LIMIT) throw new TasksLimitError();
  const top = topTaskPosition(existing, now);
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
  return rows(await ctx.db.from(TASKS_TABLE).insert(insert).select(TASK_COLUMNS)).map(toTask);
}

export type TaskPatch = { title?: string; kind?: TaskKind; week?: string; done?: boolean; position?: number };

/** Changes this account's tasks named in `ids`; returns the changed rows. */
export async function updateTasks(ctx: TasksContext, ids: readonly string[], patch: TaskPatch, now: number = Date.now()): Promise<ChatTask[]> {
  if (!ids.length) return [];
  const stamp = new Date(now).toISOString();
  const change: Record<string, unknown> = { updated_at: stamp };
  if (patch.title !== undefined) change.title = patch.title;
  if (patch.kind !== undefined) change.kind = patch.kind;
  if (patch.week !== undefined) change.week = patch.week;
  if (patch.position !== undefined) change.position = patch.position;
  if (patch.done !== undefined) {
    change.done = patch.done;
    change.done_at = patch.done ? stamp : null;
  }
  return rows(await ctx.db.from(TASKS_TABLE).update(change).eq("account_id", ctx.accountId).in("id", [...ids]).select(TASK_COLUMNS)).map(toTask);
}

/** Removes this account's tasks named in `ids`; returns how many went. */
export async function deleteTasks(ctx: TasksContext, ids: readonly string[]): Promise<number> {
  if (!ids.length) return 0;
  return rows(await ctx.db.from(TASKS_TABLE).delete().eq("account_id", ctx.accountId).in("id", [...ids]).select("id")).length;
}
