import type { NextRequest } from "next/server";
import { TaskInputError, matchTasksToFinish, tasksToFinish } from "@/lib/chatTasks";
import { deleteTasks, openTasks, readTasksBody, tasksAgentContext, tasksAnswer, tasksJson, updateTasks } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The owner's assistant closes tasks it can name word for word:
 * `{"items":[{"title","week"?}],"remove"?}`. Every open task whose title matches exactly is marked
 * done, or removed when `remove` is true. Answers only `{changed, missing, removed}`.
 */
export async function POST(req: NextRequest) {
  const gate = tasksAgentContext(req, { write: true });
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    if (!body) throw new TaskInputError("bad json");
    const asked = tasksToFinish(body);
    // Every open task, read in full, so a match is never missed because a list was cut short.
    const { ids, missing } = matchTasksToFinish(await openTasks(gate.ctx), asked.wanted);
    const changed = asked.remove ? await deleteTasks(gate.ctx, ids) : (await updateTasks(gate.ctx, ids, { done: true })).length;
    return tasksJson({ changed, missing, removed: asked.remove });
  });
}
