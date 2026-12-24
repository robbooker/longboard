import type { NextRequest } from "next/server";
import { TASK_OPEN_LIMIT, TaskInputError, isTaskId, isTaskKind, mondayKey, reorderedPositions, tasksInGroup } from "@/lib/chatTasks";
import { listTasks, readTasksBody, tasksAnswer, tasksContext, tasksJson, updateTasks } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Puts the open tasks of one week and kind in a new order: `{week, kind, ids}`, ids from the top
 * down. Ids that are not the member's own open tasks in that group are ignored.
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
    const group = tasksInGroup(await listTasks(gate.ctx), week, body.kind);
    const moves = reorderedPositions(group, ids as string[]);
    for (const move of moves) await updateTasks(gate.ctx, [move.id], { position: move.position });
    return tasksJson({ tasks: tasksInGroup(await listTasks(gate.ctx), week, body.kind) });
  });
}
