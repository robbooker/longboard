// Tasks: a member's own weekly task list (the Tasks card). The rules here are pure: no database,
// no network, no browser, so the card, the routes, the import script's tests and the unit tests
// all read the same ones.
//
// A task belongs to a week, named by its Monday (YYYY-MM-DD) in US Central time, and is either a
// "small" thing or a "project". Open tasks show newest first unless they were put in another
// order by hand; finished ones sink to the bottom of their group, most recently finished first,
// and leave the list when the day they were finished on ends (US Central).

export const TASK_KINDS = ["small", "project"] as const;
export type TaskKind = (typeof TASK_KINDS)[number];

export const TASK_TITLE_MAX = 300;
/** The most unfinished tasks one member may hold. */
export const TASK_OPEN_LIMIT = 500;
/** The most tasks one account may add in any 24 hours (adds, Undo and the assistant together). */
export const TASK_DAILY_LIMIT = 1000;
/** The most tasks one add or finish call from the assistant may name. */
export const TASK_BATCH_MAX = 50;
export const TASKS_TIME_ZONE = "America/Chicago";

/** A task as the card and the routes pass it around. */
export type ChatTask = {
  id: string;
  title: string;
  kind: TaskKind;
  done: boolean;
  /** When it was finished (ISO), or null while it is open. */
  doneAt: string | null;
  /** The Monday of its week, YYYY-MM-DD. */
  week: string;
  /** Higher shows first among the open tasks of a week and kind. */
  position: number;
};

export class TaskInputError extends Error {}

const DAY = /^\d{4}-\d{2}-\d{2}$/;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const WEEKDAY_BACK: Record<string, number> = { Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 };

export function isTaskId(value: unknown): value is string {
  return typeof value === "string" && UUID.test(value);
}

export function isTaskKind(value: unknown): value is TaskKind {
  return value === "small" || value === "project";
}

function centralParts(now: Date) {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat("en-CA", { timeZone: TASKS_TIME_ZONE, year: "numeric", month: "2-digit", day: "2-digit", weekday: "short" })
      .formatToParts(now)
      .map((part) => [part.type, part.value]),
  );
  return { day: `${parts.year}-${parts.month}-${parts.day}`, weekday: parts.weekday };
}

/** Today's date in US Central time, YYYY-MM-DD. */
export function centralToday(now: Date = new Date()): string {
  return centralParts(now).day;
}

/** `day` moved by `days` (calendar days, so a daylight-saving change never shifts it). */
export function addDays(day: string, days: number): string {
  const date = new Date(`${day}T00:00:00Z`);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** The Monday of the current week in US Central time. Sunday belongs to the week that began six days before. */
export function currentTaskWeek(now: Date = new Date()): string {
  const { day, weekday } = centralParts(now);
  return addDays(day, -(WEEKDAY_BACK[weekday] ?? 0));
}

/** `value` when it is a real Monday written YYYY-MM-DD, else null. */
export function mondayKey(value: unknown): string | null {
  if (typeof value !== "string" || !DAY.test(value)) return null;
  const date = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value && date.getUTCDay() === 1 ? value : null;
}

/** The week `weeks` after (or, negative, before) `week`. */
export function shiftTaskWeek(week: string, weeks: number): string {
  return addDays(week, 7 * weeks);
}

/** "Dec 21 to 27" or "Dec 28 to Jan 3": the days a week covers. */
export function taskWeekRange(week: string): string {
  const start = new Date(`${week}T12:00:00Z`);
  const end = new Date(`${addDays(week, 6)}T12:00:00Z`);
  const long = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });
  const sameMonth = start.getUTCMonth() === end.getUTCMonth();
  return `${long.format(start)} to ${sameMonth ? end.getUTCDate() : long.format(end)}`;
}

/** The instant the current day began in US Central time, in ms. Finished tasks older than this have left the list. */
export function startOfCentralDay(now: number = Date.now()): number {
  const day = centralToday(new Date(now));
  const utcMidnight = Date.parse(`${day}T00:00:00Z`);
  // Central midnight is 5 or 6 hours after UTC midnight; the right one is the first instant of that Central date.
  for (const hours of [5, 6]) {
    const start = utcMidnight + hours * 3_600_000;
    if (centralToday(new Date(start)) === day && centralToday(new Date(start - 1)) !== day) return start;
  }
  return utcMidnight + 6 * 3_600_000;
}

/** One line of text: runs of spaces and line breaks become a single space, ends trimmed. */
export function tidyTaskTitle(value: unknown): string {
  return typeof value === "string" ? value.replace(/\s+/g, " ").trim() : "";
}

/** A title ready to store, or a TaskInputError when it is empty or too long. */
export function taskTitle(value: unknown): string {
  const title = tidyTaskTitle(value);
  if (!title || title.length > TASK_TITLE_MAX) throw new TaskInputError(`a task needs a title of 1 to ${TASK_TITLE_MAX} characters`);
  return title;
}

/** How two titles are compared for "the same words": spacing and capitals do not count. */
export function taskTitleKey(value: unknown): string {
  return tidyTaskTitle(value).toLowerCase();
}

/** A finished task still shows for the rest of the day it was finished on (US Central). */
export function taskStillListed(task: Pick<ChatTask, "done" | "doneAt">, now: number = Date.now()): boolean {
  if (!task.done) return true;
  const at = task.doneAt ? Date.parse(task.doneAt) : NaN;
  return Number.isFinite(at) ? at >= startOfCentralDay(now) : true;
}

/** Open tasks first (highest position first), then finished ones, most recently finished first. */
export function compareTasks(a: ChatTask, b: ChatTask): number {
  if (a.done !== b.done) return a.done ? 1 : -1;
  if (a.done) return (Date.parse(b.doneAt ?? "") || 0) - (Date.parse(a.doneAt ?? "") || 0) || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return b.position - a.position || (a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
}

/** One week's tasks of one kind, in the order the card shows them. */
export function tasksInGroup(tasks: readonly ChatTask[], week: string, kind: TaskKind): ChatTask[] {
  return tasks.filter((task) => task.week === week && task.kind === kind).sort(compareTasks);
}

/** The open tasks from weeks before `week`: what "carry forward" would move. */
export function tasksToCarry(tasks: readonly ChatTask[], week: string): ChatTask[] {
  return tasks.filter((task) => !task.done && task.week < week);
}

/** A position that puts a new task on top of everything the member has. */
export function topTaskPosition(tasks: readonly Pick<ChatTask, "position">[], now: number = Date.now()): number {
  return tasks.reduce((top, task) => Math.max(top, task.position + 1), now);
}

/**
 * New positions for a group's open tasks after a reorder. `wanted` lists ids from the top down;
 * ids that are not open tasks of the group are ignored, and any open task it leaves out keeps its
 * place after the listed ones. Positions run down from the group's highest, so they stay distinct
 * and a task added later still lands on top.
 */
export function reorderedPositions(group: readonly ChatTask[], wanted: readonly string[]): { id: string; position: number }[] {
  const open = group.filter((task) => !task.done).sort(compareTasks);
  if (!open.length) return [];
  const byId = new Map(open.map((task) => [task.id, task]));
  const seen = new Set<string>();
  const order: ChatTask[] = [];
  for (const id of wanted) {
    const task = byId.get(id);
    if (task && !seen.has(id)) {
      seen.add(id);
      order.push(task);
    }
  }
  for (const task of open) if (!seen.has(task.id)) order.push(task);
  const top = Math.max(...open.map((task) => task.position), open.length);
  return order.map((task, index) => ({ id: task.id, position: top - index })).filter((next) => byId.get(next.id)!.position !== next.position);
}

/** `id` moved one place up (-1) or down (+1) among the group's open tasks: the new id order, or null at an end. */
export function movedTaskOrder(group: readonly ChatTask[], id: string, step: -1 | 1): string[] | null {
  const ids = group.filter((task) => !task.done).sort(compareTasks).map((task) => task.id);
  const from = ids.indexOf(id);
  const to = from + step;
  if (from < 0 || to < 0 || to >= ids.length) return null;
  [ids[from], ids[to]] = [ids[to], ids[from]];
  return ids;
}

export type TaskToAdd = { title: string; kind: TaskKind; week: string };

/** The assistant's add request, checked: 1 to 50 tasks, each with a title, a kind and a Monday. */
export function tasksToAdd(body: unknown, now: Date = new Date()): TaskToAdd[] {
  const list = Array.isArray((body as { items?: unknown } | null)?.items) ? ((body as { items: unknown[] }).items) : null;
  if (!list || !list.length) throw new TaskInputError("items must be a list with at least one task");
  if (list.length > TASK_BATCH_MAX) throw new TaskInputError(`at most ${TASK_BATCH_MAX} tasks at a time`);
  const fallback = currentTaskWeek(now);
  return list.map((raw) => {
    const item = (raw ?? {}) as { title?: unknown; kind?: unknown; week?: unknown };
    const title = taskTitle(item.title);
    const week = item.week === undefined ? fallback : mondayKey(item.week);
    if (!week) throw new TaskInputError("week must be a Monday as YYYY-MM-DD");
    return { title, kind: item.kind === "project" ? "project" : "small", week };
  });
}

/**
 * Of `wanted`, the tasks not already on the list in the same week under the same words, each once.
 * `listed` is the list as the card shows it (open tasks and the ones finished today), so a task
 * finished earlier today is not added again; one finished on an earlier day has left the list and is.
 */
export function withoutDuplicateTasks(listed: readonly Pick<ChatTask, "title" | "week">[], wanted: readonly TaskToAdd[]): TaskToAdd[] {
  const have = new Set(listed.map((task) => `${task.week}\n${taskTitleKey(task.title)}`));
  return wanted.filter((task) => {
    const key = `${task.week}\n${taskTitleKey(task.title)}`;
    if (have.has(key)) return false;
    have.add(key);
    return true;
  });
}

export type TaskToFinish = { title: string; week?: string };

/** The assistant's finish request, checked. Titles are matched whole, never in part. */
export function tasksToFinish(body: unknown): { remove: boolean; wanted: TaskToFinish[] } {
  const list = Array.isArray((body as { items?: unknown } | null)?.items) ? ((body as { items: unknown[] }).items) : null;
  if (!list || !list.length) throw new TaskInputError("items must be a list with at least one task");
  if (list.length > TASK_BATCH_MAX) throw new TaskInputError(`at most ${TASK_BATCH_MAX} tasks at a time`);
  return {
    remove: (body as { remove?: unknown }).remove === true,
    wanted: list.map((raw) => {
      const item = (raw ?? {}) as { title?: unknown; week?: unknown };
      const title = taskTitleKey(item.title);
      if (!title || title.length > TASK_TITLE_MAX) throw new TaskInputError(`each task needs a title of 1 to ${TASK_TITLE_MAX} characters`);
      if (item.week !== undefined && (typeof item.week !== "string" || !DAY.test(item.week))) throw new TaskInputError("week must be YYYY-MM-DD");
      return item.week === undefined ? { title } : { title, week: item.week as string };
    }),
  };
}

/**
 * Which open tasks a finish request closes: every open task whose title is exactly a wanted one
 * (and in its week, when one is given). `missing` counts wanted titles that matched nothing.
 */
export function matchTasksToFinish(tasks: readonly Pick<ChatTask, "id" | "title" | "week" | "done">[], wanted: readonly TaskToFinish[]): { ids: string[]; missing: number } {
  const taken = new Set<string>();
  let missing = 0;
  for (const want of wanted) {
    const hits = tasks.filter((task) => !task.done && !taken.has(task.id) && taskTitleKey(task.title) === want.title && (want.week === undefined || task.week === want.week));
    if (!hits.length) missing++;
    for (const task of hits) taken.add(task.id);
  }
  return { ids: [...taken], missing };
}
