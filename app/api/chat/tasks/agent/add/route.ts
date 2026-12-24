import type { NextRequest } from "next/server";
import { TaskInputError, tasksToAdd, withoutDuplicateTasks } from "@/lib/chatTasks";
import { addTasks, listTasks, readTasksBody, tasksAgentContext, tasksAnswer, tasksJson } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The owner's assistant adds tasks to the owner's list: `{"items":[{"title","kind"?,"week"?}]}`,
 * at most 50 a call; `week` is a Monday (default: this week, US Central). A task already waiting
 * in that week under the same words, or finished today, is skipped. Answers `{added, skipped}` and never returns,
 * changes or removes what is already there.
 */
export async function POST(req: NextRequest) {
  const gate = tasksAgentContext(req, { write: true });
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    if (!body) throw new TaskInputError("bad json");
    const wanted = tasksToAdd(body);
    // The whole list as the card shows it (open, and finished today), read in full.
    const fresh = withoutDuplicateTasks(await listTasks(gate.ctx), wanted);
    const added = await addTasks(gate.ctx, fresh);
    return tasksJson({ added: added.length, skipped: wanted.length - added.length });
  });
}
