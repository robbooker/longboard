import type { NextRequest } from "next/server";
import { TaskInputError, currentTaskWeek, isTaskKind, mondayKey, taskTitle } from "@/lib/chatTasks";
import { addTasks, listTasks, readTasksBody, tasksAnswer, tasksContext, tasksJson } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The signed-in member's own task list: every open task and the ones finished today. `from` and
 * `to` (Mondays) narrow it to a range of weeks. Anyone who may not use Tasks gets 404.
 */
export async function GET(req: NextRequest) {
  const gate = await tasksContext(req);
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const params = req.nextUrl.searchParams;
    const from = params.has("from") ? mondayKey(params.get("from")) : undefined;
    const to = params.has("to") ? mondayKey(params.get("to")) : undefined;
    if (from === null || to === null) throw new TaskInputError("from and to must be Mondays as YYYY-MM-DD");
    const tasks = await listTasks(gate.ctx, { from: from ?? undefined, to: to ?? undefined });
    return tasksJson({ week: currentTaskWeek(), tasks });
  });
}

/** Adds one task to the member's own list: `{title, kind?, week?}` (week defaults to this week). */
export async function POST(req: NextRequest) {
  const gate = await tasksContext(req, { write: true });
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    if (!body) throw new TaskInputError("bad json");
    const title = taskTitle(body.title);
    if (body.kind !== undefined && !isTaskKind(body.kind)) throw new TaskInputError("kind must be small or project");
    const week = body.week === undefined ? currentTaskWeek() : mondayKey(body.week);
    if (!week) throw new TaskInputError("week must be a Monday as YYYY-MM-DD");
    // Putting a removed task back (Undo) keeps its old place and state.
    const position = body.position === undefined ? undefined : Number(body.position);
    if (position !== undefined && (!Number.isSafeInteger(position) || position < 0)) throw new TaskInputError("position must be a whole number");
    if (body.done !== undefined && typeof body.done !== "boolean") throw new TaskInputError("done must be true or false");
    const [task] = await addTasks(gate.ctx, [{ title, kind: body.kind === "project" ? "project" : "small", week, position, done: body.done === true }]);
    return tasksJson({ task });
  });
}
