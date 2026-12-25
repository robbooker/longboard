// The watchdog: every five minutes, check a few signals (Gainers alerts stopped in market hours, a
// nightly job failed or did not run, a Stripe purchase matched no product) and, when one changes,
// post one plain message in the private Mgmt room as Booker Bot. The rules are in
// lib/opsWatchdog.ts; the run is lib/opsWatchdogServer.ts. Needs no setting beyond CRON_SECRET.
import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { postMgmtRoomAsBot } from "@/lib/chatMgmtBotPost";
import { runWatchdog } from "@/lib/opsWatchdogServer";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 60;

function authorizeCron(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "cron_secret_not_configured" }, { status: 500 });
  if (req.headers.get("authorization") !== `Bearer ${secret}`) {
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  }
  return null;
}

export async function GET(req: NextRequest) {
  const unauthorized = authorizeCron(req);
  if (unauthorized) return unauthorized;
  const headers = { "Cache-Control": "no-store" };
  const db = createChatAdminClient();
  if (!db) return NextResponse.json({ error: "chat_server_not_configured" }, { status: 503, headers });
  try {
    const result = await runWatchdog({ db, post: (body, clientId) => postMgmtRoomAsBot(db, { body, clientId }) });
    if (result.status !== "quiet") console.info("[api/cron/watchdog]", JSON.stringify(result));
    const failed = result.status === "unavailable" || result.status === "post_failed" || result.status === "save_failed";
    return NextResponse.json(result, { status: failed ? 503 : 200, headers });
  } catch (error) {
    console.error("[api/cron/watchdog] failed", error instanceof Error ? error.message : "unknown_error");
    return NextResponse.json({ error: "watchdog_failed" }, { status: 500, headers });
  }
}
