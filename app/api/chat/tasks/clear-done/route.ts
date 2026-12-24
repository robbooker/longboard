import type { NextRequest } from "next/server";
import { TaskInputError, mondayKey } from "@/lib/chatTasks";
import { deleteTasks, listTasks, readTasksBody, tasksAnswer, tasksContext, tasksJson } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/** Removes the member's finished tasks still showing in `{week}`. Answers how many went. */
export async function POST(req: NextRequest) {
  const gate = await tasksContext(req, { write: true });
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const body = await readTasksBody(req);
    const week = mondayKey(body?.week);
    if (!week) throw new TaskInputError("week must be a Monday as YYYY-MM-DD");
    const done = (await listTasks(gate.ctx)).filter((task) => task.done && task.week === week);
    return tasksJson({ removed: await deleteTasks(gate.ctx, done.map((task) => task.id)) });
  });
}
