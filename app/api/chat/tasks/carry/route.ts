import type { NextRequest } from "next/server";
import { TaskInputError, mondayKey, tasksToCarry } from "@/lib/chatTasks";
import { listTasks, readTasksBody, tasksAnswer, tasksContext, tasksJson, updateTasks } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Carries the member's unfinished tasks from earlier weeks into `{week}`. Answers how many moved. */
export async function POST(req: NextRequest) {
  const gate = await tasksContext(req, { write: true });
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    const week = mondayKey(body?.week);
    if (!week) throw new TaskInputError("week must be a Monday as YYYY-MM-DD");
    const old = tasksToCarry(await listTasks(gate.ctx), week);
    const moved = await updateTasks(gate.ctx, old.map((task) => task.id), { week });
    return tasksJson({ moved: moved.length });
  });
}
