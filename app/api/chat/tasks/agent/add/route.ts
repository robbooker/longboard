import type { NextRequest } from "next/server";
import { TaskInputError, tasksToAdd, withoutDuplicateTasks } from "@/lib/chatTasks";
import { addTasks, listTasks, readTasksBody, tasksAgentContext, tasksAnswer, tasksJson } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The owner's assistant adds tasks to the owner's list: `{"items":[{"title","kind"?,"week"?}]}`,
 * at most 50 a call; `week` is a Monday (default: this week, US Central). A task already waiting
 * in that week under the same words is skipped. Answers `{added, skipped}` and never returns,
 * changes or removes what is already there.
 */
export async function POST(req: NextRequest) {
  const gate = tasksAgentContext(req);
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    if (!body) throw new TaskInputError("bad json");
    const wanted = tasksToAdd(body);
    const existing = await listTasks(gate.ctx);
    const fresh = withoutDuplicateTasks(existing, wanted);
    const added = await addTasks(gate.ctx, fresh, existing);
    return tasksJson({ added: added.length, skipped: wanted.length - added.length });
  });
}
