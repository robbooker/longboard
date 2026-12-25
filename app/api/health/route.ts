// For an outside uptime check: 200 {"ok":true} when the app can read its database, 503
// {"ok":false} when it cannot. One tiny read (one room-state row's key) with a 3 second limit.
// Public, and it says nothing else: no version, no member data, no reason for a failure. Each
// server instance keeps its answer for 5 seconds and shares a read that is already under way, so a
// burst of requests costs one read.
import { NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const TIMEOUT_MS = 3000;
const KEEP_MS = 5000;
let last: { at: number; ok: boolean } | null = null;
let reading: Promise<boolean> | null = null;

async function databaseAnswers(): Promise<boolean> {
  const db = createChatAdminClient();
  if (!db) return false;
  try {
    const { error } = await db.from("longboard_chat_room_state").select("room_slug").limit(1).abortSignal(AbortSignal.timeout(TIMEOUT_MS));
    return !error;
  } catch {
    return false;
  }
}

export async function GET() {
  let ok: boolean;
  if (last && Date.now() - last.at < KEEP_MS) ok = last.ok;
  else {
    reading ??= databaseAnswers()
      .then((answer) => {
        last = { at: Date.now(), ok: answer };
        return answer;
      })
      .finally(() => {
        reading = null;
      });
    ok = await reading;
  }
  return NextResponse.json({ ok }, { status: ok ? 200 : 503, headers: { "Cache-Control": "no-store" } });
}
