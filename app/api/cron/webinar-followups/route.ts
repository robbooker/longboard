import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { isWebinarFollowupsEnabled, runWebinarFollowups, supabaseWebinarFollowupStore } from "@/lib/webinar/followupEngine";
import { WEBINAR_FOLLOWUPS } from "@/lib/webinar/followups";
import { SECOND_PAYCHECK_WEBINAR, safeHttpsUrl } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * The last-day email ("Today is the last day to join for $1") is on hold: it does not go out until
 * Rob and Liz confirm that the price changes on January 1 (Liz, 12-30). Once they do, take this out:
 * the email then goes at the next run, up to 9 PM Eastern on December 31.
 */
const PLAN = WEBINAR_FOLLOWUPS.filter((email) => email.key !== "deadline_jan1");

/**
 * Every 15 minutes: send the after-webinar follow-ups that are due (lib/webinar/followups.ts).
 * Sends only when WEBINAR_FOLLOWUPS is "on". ?dry=1 works with the switch off: counts of who
 * would get each open email now, nothing sent or written. Vercel cron (CRON_SECRET) only.
 * The answer holds counts only, never an email address or a name.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || request.headers.get("authorization") !== `Bearer ${secret}`) {
    return json({ error: "Unauthorized" }, 401);
  }

  const dry = request.nextUrl.searchParams.get("dry") === "1";
  const sending = isWebinarFollowupsEnabled();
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
    const result = await runWebinarFollowups({
      config: SECOND_PAYCHECK_WEBINAR,
      offerAtSeconds: SECOND_PAYCHECK_MEDIA.offerAtSeconds,
      offerUrl: safeHttpsUrl(SECOND_PAYCHECK_MEDIA.offerUrl),
      store: supabaseWebinarFollowupStore(db),
      definitions: PLAN,
      dry,
    });
    return json({ ok: result.stopped !== "unsubscribe_not_configured" && result.stopped !== "no_start_time", sending, dry, ...result });
  } catch (err) {
    console.error(
      "[api/cron/webinar-followups] run failed:",
      err instanceof Error ? err.message : "unknown_error",
    );
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
