import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { isUuid } from "@/lib/webinarCalendar/validate";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

/** Remove a one-off webinar or undo a cancelled date. */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const { id } = await context.params;
  if (!isUuid(id)) return json({ error: "invalid_id", message: "Invalid entry ID." }, 400);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  const { data, error } = await db
    .from("chat_webinar_dates")
    .delete()
    .eq("id", id)
    .select("id,series_id,kind");

  if (error) return json({ error: "delete_failed" }, 500);
  if (!data || data.length === 0) {
    return json({ error: "not_found", message: "Entry not found." }, 404);
  }

  // If undoing a cancellation, bump the parent series's updated_at so SEQUENCE increases.
  const removed = data[0] as { id: string; series_id: string | null; kind: string };
  if (removed.kind === "cancelled" && removed.series_id) {
    const seriesRes = await db
      .from("chat_webinar_series")
      .select("updated_at")
      .eq("id", removed.series_id)
      .maybeSingle();
    if (seriesRes.data) {
      const prevMs = Date.parse(String((seriesRes.data as { updated_at: string }).updated_at));
      const nextMs = Number.isFinite(prevMs) ? Math.max(Date.now(), prevMs + 1000) : Date.now();
      await db
        .from("chat_webinar_series")
        .update({ updated_at: new Date(nextMs).toISOString(), updated_by: auth.user.id })
        .eq("id", removed.series_id);
    }
  }

  return json({ ok: true, id }, 200);
}
