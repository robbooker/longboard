import type { NextRequest } from "next/server";
import { listTasks, tasksAgentContext, tasksAnswer, tasksJson } from "@/lib/chatTasksServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The owner's assistant reads the owner's list: `Authorization: Bearer <CHAT_TASKS_AGENT_TOKEN>`.
 * Items come in the old Rob's Week shape: `{id, title, kind, done, week, order, doneAt?}`.
 * 404 until the key is set, and for a missing or wrong key.
 */
export async function GET(req: NextRequest) {
  const gate = tasksAgentContext(req);
  if (!gate.ok) return gate.response;
  return tasksAnswer(async () => {
    const items = (await listTasks(gate.ctx)).map((task) => ({
      id: task.id,
      title: task.title,
      kind: task.kind,
      done: task.done,
      week: task.week,
      order: task.position,
      ...(task.done && task.doneAt ? { doneAt: Date.parse(task.doneAt) } : {}),
    }));
    return tasksJson({ items });
  });
}
