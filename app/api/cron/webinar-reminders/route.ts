import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import {
  isWebinarRemindersEnabled,
  runWebinarReminders,
  supabaseWebinarReminderStore,
} from "@/lib/webinar/reminders";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ error: "Unauthorized" }, 401);
  }

  const dry = request.nextUrl.searchParams.get("dry") === "1";
  const sending = isWebinarRemindersEnabled();
  if (!sending && !dry) {
    return json({ ok: true, sending: false });
  }

  // Mail not set up: stop before anything is claimed, so nobody is marked failed for it.
  if (!dry && (!process.env.RESEND_API_KEY || !process.env.MEMBERS_FROM_EMAIL)) {
    return json({ ok: false, sending, error: "email_not_configured" }, 503);
  }

  const db = createChatAdminClient();
  if (!db) {
    return json({ ok: false, error: "unavailable" }, 503);
  }

  try {
    const result = await runWebinarReminders({
      config: SECOND_PAYCHECK_WEBINAR,
      store: supabaseWebinarReminderStore(db),
      dry,
    });
    return json({
      ok: true,
      sending,
      dry,
      reminder: result.reminder,
      due: result.due,
      sent: result.sent,
      failed: result.failed,
      remaining: result.remaining,
    });
  } catch (err) {
    console.error(
      "[api/cron/webinar-reminders] run failed:",
      err instanceof Error ? err.message : "unknown_error",
    );
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
