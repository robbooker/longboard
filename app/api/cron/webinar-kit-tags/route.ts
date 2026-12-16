import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { kitHttpClient } from "@/lib/webinar/kitClient";
import { isInWebinarKitTagWindow, isWebinarKitTagsEnabled, runWebinarKitTags } from "@/lib/webinar/kitTags";
import { supabaseWebinarKitTagStore } from "@/lib/webinar/kitTagsStore";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/**
 * Every 30 minutes: tag each webinar registrant in Kit by what they did (lib/webinar/kitTags.ts).
 * Talks to Kit only when WEBINAR_KIT_TAGS is "on", and only from start + 2 hours to start + 14 days.
 * ?dry=1 works with the switch off: counts per segment and the changes a run would make, nothing
 * sent or written. Live runs: Vercel cron (CRON_SECRET) only. Dry runs: CRON_SECRET or an admin.
 * The answer holds counts only, never an email address or a name.
 */
export async function GET(request: NextRequest) {
  const secret = process.env.CRON_SECRET;
  const isCron = Boolean(secret) && request.headers.get("authorization") === `Bearer ${secret}`;
  const dry = request.nextUrl.searchParams.get("dry") === "1";

  if (!isCron) {
    if (!dry) return json({ error: "Unauthorized" }, 401);
    const auth = await requireAdmin(request);
    if (!auth.ok) return json({ error: "Unauthorized" }, 401);
  }

  const sending = isWebinarKitTagsEnabled();
  if (!sending && !dry) {
    return json({ ok: true, sending: false });
  }
  if (!dry && !isInWebinarKitTagWindow(SECOND_PAYCHECK_WEBINAR, new Date())) {
    return json({ ok: true, sending, inWindow: false });
  }

  // Kit not set up: stop before anyone is claimed, so nobody gets an error for it.
  const apiKey = process.env.KIT_API_KEY?.trim();
  if (!dry && !apiKey) {
    return json({ ok: false, sending, error: "kit_not_configured" }, 503);
  }

  const db = createChatAdminClient();
  if (!db) {
    return json({ ok: false, error: "unavailable" }, 503);
  }

  try {
    const result = await runWebinarKitTags({
      config: SECOND_PAYCHECK_WEBINAR,
      offerAtSeconds: SECOND_PAYCHECK_MEDIA.offerAtSeconds,
      store: supabaseWebinarKitTagStore(db),
      kit: dry || !apiKey ? null : kitHttpClient(apiKey),
      dry,
    });
    return json({ ok: result.stopped !== "offer_time_not_set", sending, dry, ...result });
  } catch (err) {
    console.error(
      "[api/cron/webinar-kit-tags] run failed:",
      err instanceof Error ? err.message : "unknown_error",
    );
    return json({ ok: false, error: "unavailable" }, 503);
  }
}
