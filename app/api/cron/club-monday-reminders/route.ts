import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { isMondayReminderSendingOn, runMondayReminders } from "@/lib/club/mondayReminders";
import { mondayAdminUrl, supabaseMondayLinkMaker, supabaseMondayNotifier, supabaseMondayStore } from "@/lib/club/mondayReminderStore";
import { resendMailer } from "@/lib/members/welcome";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Every 5 minutes: the Booker Stock Club Monday session reminders (lib/club/mondayReminders.ts).
 * The Friday noon (Eastern) approval request to Liz, then each approved email whose send time has
 * come. Runs only when CLUB_MONDAY_REMINDERS is "on". ?dry=1 works with the switch off: counts of
 * who would get each open email now, nothing sent or written. Vercel cron (CRON_SECRET) only. The
 * answer holds counts only, never an email address or a name.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return json({ error: "Unauthorized" }, 401);

  const dry = request.nextUrl.searchParams.get("dry") === "1";
  const sending = isMondayReminderSendingOn();
  if (!sending && !dry) return json({ ok: true, sending: false });
  if (!dry && (!process.env.RESEND_API_KEY || !process.env.MEMBERS_FROM_EMAIL)) return json({ ok: false, sending, error: "email_not_configured" }, 503);

  const db = createChatAdminClient();
  if (!db) return json({ ok: false, error: "unavailable" }, 503);
  try {
    const result = await runMondayReminders({
      store: supabaseMondayStore(db),
      mailer: resendMailer,
      linkFor: supabaseMondayLinkMaker(db),
      notify: supabaseMondayNotifier(db),
      adminUrl: mondayAdminUrl(),
      dry,
    });
    return json({ ok: true, sending, dry, ...result });
  } catch (err) {
    console.error("[api/cron/club-monday-reminders] run failed:", err instanceof Error ? err.message : "unknown_error");
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
