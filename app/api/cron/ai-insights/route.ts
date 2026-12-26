// #482 AI Insights: the daily write-up of the SS room, at 8:30 PM New York on trading days.
// vercel.json runs this at 00:30 and 01:30 UTC, Tuesday to Saturday (8:30 PM New York in summer and
// in winter); cronDecision lets only the run in New York's 8 PM hour go ahead. Posting is once per
// New York day (the database's record), so a second run does nothing.
// One retry: the run an hour later (9:30 PM New York; 01:30 UTC in summer, 02:30 UTC in winter) goes
// ahead only when the job's run record says the 8:30 PM run failed or never finished. Each real run
// is recorded (lib/opsCronRuns.ts) for that and for the watchdog.
import { NextRequest, NextResponse } from "next/server";
import { cronDecision, cronRetryDay, retryWanted } from "@/lib/chatAiInsights";
import { claudeAiInsightsModel } from "@/lib/chatAiInsightsModel";
import { runAiInsightsDay } from "@/lib/chatAiInsightsServer";
import { supabaseAiInsightsStore } from "@/lib/chatAiInsightsStore";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { publishRoomEvent } from "@/lib/chatRealtimePublish";
import { readCronRun, recordCronRun } from "@/lib/opsCronRuns";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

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
  const decision = cronDecision();
  const retryDay = decision.run ? null : cronRetryDay();
  if (!decision.run && !retryDay) return NextResponse.json({ status: "skipped", reason: decision.reason, day: decision.day });
  const db = createChatAdminClient();
  if (!db) return NextResponse.json({ error: "chat_server_not_configured" }, { status: 503 });
  if (retryDay && !retryWanted(await readCronRun(db, "ai-insights")))
    return NextResponse.json({ status: "skipped", reason: "no_retry_needed", day: retryDay });
  const day = retryDay ?? decision.day;
  try {
    const result = await runAiInsightsDay({
      day,
      dryRun: false,
      store: supabaseAiInsightsStore(db),
      model: claudeAiInsightsModel,
      publish: (room, row) => publishRoomEvent(room, { kind: "message", eventType: "INSERT", row }),
    });
    console.info("[api/cron/ai-insights]", JSON.stringify(result));
    await recordCronRun(db, "ai-insights", result.status !== "failed");
    return NextResponse.json(result, { status: result.status === "failed" ? 502 : 200 });
  } catch (error) {
    console.error("[api/cron/ai-insights] failed", error instanceof Error ? error.message : error);
    await recordCronRun(db, "ai-insights", false);
    return NextResponse.json({ error: "ai_insights_failed" }, { status: 500 });
  }
}
