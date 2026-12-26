import type { NextRequest } from "next/server";
import { TaskInputError, isTaskId, isTaskKind, mondayKey, taskTitle } from "@/lib/chatTasks";
import { deleteTasks, findTask, readTasksBody, requireRoomForOpenTasks, tasksAnswer, tasksContext, tasksJson, tasksNotFound, updateTasks, type TaskPatch } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

type Params = { params: Promise<{ id: string }> };

/**
 * Changes one of the member's own tasks: `{title?, kind?, done?, week?}` (edit the words, switch
 * between small and project, finish or reopen, move to another week). A task that is not theirs
 * is a 404, the same as one that does not exist.
 */
export async function PATCH(req: NextRequest, context: Params) {
  const gate = await tasksContext(req, { write: true });
  if (!gate.ok) return gate.response;
  const { id } = await context.params;
  if (!isTaskId(id)) return tasksNotFound();
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    if (!body) throw new TaskInputError("bad json");
    const patch: TaskPatch = {};
    if (body.title !== undefined) patch.title = taskTitle(body.title);
    if (body.kind !== undefined) {
      if (!isTaskKind(body.kind)) throw new TaskInputError("kind must be small or project");
      patch.kind = body.kind;
    }
    if (body.week !== undefined) {
      const week = mondayKey(body.week);
      if (!week) throw new TaskInputError("week must be a Monday as YYYY-MM-DD");
      patch.week = week;
    }
    if (body.done !== undefined) {
      if (typeof body.done !== "boolean") throw new TaskInputError("done must be true or false");
      patch.done = body.done;
    }
    if (!Object.keys(patch).length) throw new TaskInputError("nothing to change");
    const current = await findTask(gate.ctx, id);
    if (!current) return tasksNotFound();
    // Finishing a finished task again keeps the time it was first finished.
    if (patch.done === current.done) delete patch.done;
    // Reopening a finished task makes one more open task: the open limit applies to it too.
    if (patch.done === false) await requireRoomForOpenTasks(gate.ctx, 1);
    const [task] = Object.keys(patch).length ? await updateTasks(gate.ctx, [id], patch) : [current];
    return task ? tasksJson({ task }) : tasksNotFound();
  });
}

/** Removes one of the member's own tasks. */
export async function DELETE(req: NextRequest, context: Params) {
  const gate = await tasksContext(req, { write: true });
  if (!gate.ok) return gate.response;
  const { id } = await context.params;
  if (!isTaskId(id)) return tasksNotFound();
  return tasksAnswer(async () => ((await deleteTasks(gate.ctx, [id])) ? tasksJson({ removed: 1 }) : tasksNotFound()));
}
