import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { isUuid, validateSeriesUpdate } from "@/lib/webinarCalendar/validate";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const SERIES_COLUMNS =
  "id,room_slug,title,weekdays,start_time,duration_minutes,timezone,starts_on,ends_on,active,updated_at";

/** Edit or pause/resume an existing recurring webinar series. */
export async function PATCH(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const { id } = await context.params;
  if (!isUuid(id)) return json({ error: "invalid_id", message: "Invalid webinar ID." }, 400);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  const existingRes = await db
    .from("chat_webinar_series")
    .select("id,room_slug,starts_on,ends_on,updated_at")
    .eq("id", id)
    .maybeSingle();

  if (existingRes.error) return json({ error: "unavailable" }, 503);
  if (!existingRes.data) return json({ error: "not_found", message: "Webinar series not found." }, 404);

  const existing = existingRes.data as {
    id: string;
    room_slug: string;
    starts_on: string;
    ends_on: string | null;
    updated_at: string;
  };

  const body = await request.json().catch(() => null);
  const parsed = validateSeriesUpdate(body, existing);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, 400);

  // Guarantee updated_at advances by at least 1s so ICS SEQUENCE strictly increases on every edit.
  const prevMs = Date.parse(existing.updated_at);
  const nextMs = Number.isFinite(prevMs) ? Math.max(Date.now(), prevMs + 1000) : Date.now();
  const nextUpdatedAt = new Date(nextMs).toISOString();

  const { data, error } = await db
    .from("chat_webinar_series")
    .update({
      ...parsed.value,
      updated_at: nextUpdatedAt,
      updated_by: auth.user.id,
    })
    .eq("id", id)
    .select(SERIES_COLUMNS)
    .single();

  if (error || !data) return json({ error: "save_failed" }, 500);

  // Keep room_slug on cancelled dates aligned if the series moved to a different room.
  if (parsed.value.room_slug && parsed.value.room_slug !== existing.room_slug) {
    await db
      .from("chat_webinar_dates")
      .update({ room_slug: parsed.value.room_slug })
      .eq("series_id", id);
  }

  return json({ series: data }, 200);
}

/** Delete a recurring webinar series (cascades its cancelled dates). */
export async function DELETE(
  request: NextRequest,
  context: { params: Promise<{ id: string }> },
) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const { id } = await context.params;
  if (!isUuid(id)) return json({ error: "invalid_id", message: "Invalid webinar ID." }, 400);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  const { data, error } = await db
    .from("chat_webinar_series")
    .delete()
    .eq("id", id)
    .select("id");

  if (error) return json({ error: "delete_failed" }, 500);
  if (!data || data.length === 0) return json({ error: "not_found", message: "Webinar series not found." }, 404);
  return json({ ok: true, id }, 200);
}
