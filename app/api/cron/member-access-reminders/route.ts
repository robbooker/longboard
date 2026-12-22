import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { isAccessRemindersEnabled, runAccessReminders, supabaseAccessReminderStore } from "@/lib/members/accessReminders";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Every 15 minutes: the Booker Stock Club member access reminders that are due
 * (lib/members/accessReminders.ts). Sends only when MEMBER_ACCESS_REMINDERS is "on". ?dry=1 works
 * with the switch off: counts of who would get each reminder now, nothing sent or written. Vercel
 * cron (CRON_SECRET) only. The answer holds counts only, never an email address or a name.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) return json({ error: "Unauthorized" }, 401);

  const dry = request.nextUrl.searchParams.get("dry") === "1";
  const sending = isAccessRemindersEnabled();
  if (!sending && !dry) return json({ ok: true, sending: false });

  // Mail not set up: stop before anything is claimed, so nobody is marked as reminded for it.
  if (!dry && (!process.env.RESEND_API_KEY || !process.env.MEMBERS_FROM_EMAIL)) return json({ ok: false, sending, error: "email_not_configured" }, 503);

  const db = createChatAdminClient();
  if (!db) return json({ ok: false, error: "unavailable" }, 503);

  try {
    const result = await runAccessReminders({ store: supabaseAccessReminderStore(db), dry });
    return json({ ok: true, sending, ...result });
  } catch (err) {
    console.error("[api/cron/member-access-reminders] run failed:", err instanceof Error ? err.message : "unknown_error");
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
