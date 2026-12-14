import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { clearDueClubWebinarChats } from "@/lib/chatClubWebinarClear";
import { processChatPushJobs } from "@/lib/chatPush";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  let pushError = false;
  let result: { processed: number } = { processed: 0 };
  try {
    result = await processChatPushJobs();
  } catch {
    pushError = true;
  }
  const db = createChatAdminClient();
  if (db) await clearDueClubWebinarChats(db);
  if (pushError) return NextResponse.json({ error: "push_unavailable" }, { status: 503 });
  return NextResponse.json(result, { headers: { "Cache-Control": "no-store" } });
}
