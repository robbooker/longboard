import type { NextRequest } from "next/server";
import { TaskInputError, mondayKey } from "@/lib/chatTasks";
import { carryTasksInto, readTasksBody, tasksAnswer, tasksContext, tasksJson } from "@/lib/chatTasksServer";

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
    return tasksJson({ moved: await carryTasksInto(gate.ctx, week) });
  });
}
