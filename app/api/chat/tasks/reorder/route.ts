import type { NextRequest } from "next/server";
import { TASK_OPEN_LIMIT, TaskInputError, isTaskId, isTaskKind, mondayKey, reorderedPositions, tasksInGroup } from "@/lib/chatTasks";
import { openTasks, readTasksBody, setTaskPositions, tasksAnswer, tasksContext, tasksJson } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Puts the open tasks of one week and kind in a new order: `{week, kind, ids}`, ids from the top
 * down. Ids that are not the member's own open tasks in that group are ignored. Answers the
 * group's open tasks in their new order.
 */
export async function POST(req: NextRequest) {
  const gate = await tasksContext(req, { write: true });
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    if (!body) throw new TaskInputError("bad json");
    const week = mondayKey(body.week);
    if (!week) throw new TaskInputError("week must be a Monday as YYYY-MM-DD");
    if (!isTaskKind(body.kind)) throw new TaskInputError("kind must be small or project");
    const ids = body.ids;
    if (!Array.isArray(ids) || ids.length > TASK_OPEN_LIMIT || !ids.every(isTaskId)) throw new TaskInputError("ids must be a list of task ids");
    const group = tasksInGroup(await openTasks(gate.ctx, { from: week, to: week }), week, body.kind);
    // One statement in the database: every new position is saved, or none is.
    await setTaskPositions(gate.ctx, reorderedPositions(group, ids as string[]));
    return tasksJson({ tasks: tasksInGroup(await openTasks(gate.ctx, { from: week, to: week }), week, body.kind) });
  });
}
