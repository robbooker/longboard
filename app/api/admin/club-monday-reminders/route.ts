import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { ACTION_ERROR_TEXT, applyMondayAction, loadMondayAdminView, parseMondayAction, sendMondayTest } from "@/lib/club/mondayReminderAdmin";
import { supabaseMondayStore } from "@/lib/club/mondayReminderStore";
import { resendMailer } from "@/lib/members/welcome";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** /admin/club-monday-reminders: the next session, its two emails and Liz's approve / change / skip / test. Admins only. */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  try {
    return json(await loadMondayAdminView(supabaseMondayStore(db)));
  } catch (err) {
    console.error("[api/admin/club-monday-reminders] load failed:", err instanceof Error ? err.message : "unknown_error");
    return json({ error: "unavailable" }, 503);
  }
}

export async function POST(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);
  const action = parseMondayAction(await request.json().catch(() => null));
  if (!action) return json({ error: "invalid_request", message: ACTION_ERROR_TEXT.invalid_request }, 400);
  const store = supabaseMondayStore(db);
  try {
    if (action.action === "test") {
      const results = await sendMondayTest(store, resendMailer, auth.user.email, { key: action.key, sessionId: action.sessionId });
      const ok = results.every((r) => r.ok);
      return json(
        { ok, message: ok ? `Test sent to ${auth.user.email}.` : "The test could not be sent. Please try again.", view: await loadMondayAdminView(store) },
        ok ? 200 : 502,
      );
    }
    const outcome = await applyMondayAction(store, action, auth.user.email);
    const view = await loadMondayAdminView(store);
    return outcome.ok ? json({ ok: true, message: outcome.message, view }) : json({ ok: false, error: outcome.error, message: outcome.message, view }, outcome.status);
  } catch (err) {
    console.error("[api/admin/club-monday-reminders] action failed:", err instanceof Error ? err.message : "unknown_error");
    return json({ error: "unavailable", message: "Something went wrong. Please try again." }, 503);
  }
}
