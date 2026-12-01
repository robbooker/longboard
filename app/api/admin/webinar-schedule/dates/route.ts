import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { validateDateCreate } from "@/lib/webinarCalendar/validate";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const DATE_COLUMNS =
  "id,series_id,room_slug,kind,on_date,start_time,duration_minutes,title,note,created_at";

/** Add a one-off ('extra') webinar or cancel one date ('cancelled') of a series. */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const body = await request.json().catch(() => null);
  const parsed = validateDateCreate(body);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, 400);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  if (parsed.value.kind === "extra") {
    const { data, error } = await db
      .from("chat_webinar_dates")
      .insert({
        series_id: null,
        room_slug: parsed.value.room_slug,
        kind: "extra",
        on_date: parsed.value.on_date,
        start_time: parsed.value.start_time,
        duration_minutes: parsed.value.duration_minutes,
        title: parsed.value.title,
        note: parsed.value.note,
        updated_by: auth.user.id,
      })
      .select(DATE_COLUMNS)
      .single();

    if (error || !data) return json({ error: "save_failed" }, 500);
    return json({ date: data }, 201);
  }

  // Cancelled date: verify series exists and inherit its room_slug.
  const seriesRes = await db
    .from("chat_webinar_series")
    .select("id,room_slug,updated_at")
    .eq("id", parsed.value.series_id)
    .maybeSingle();

  if (seriesRes.error) return json({ error: "unavailable" }, 503);
  if (!seriesRes.data) {
    return json({ error: "series_not_found", message: "That weekly webinar could not be found." }, 404);
  }

  const series = seriesRes.data as { id: string; room_slug: string; updated_at: string };

  const { data, error } = await db
    .from("chat_webinar_dates")
    .insert({
      series_id: series.id,
      room_slug: series.room_slug,
      kind: "cancelled",
      on_date: parsed.value.on_date,
      start_time: null,
      duration_minutes: null,
      title: null,
      note: parsed.value.note,
      updated_by: auth.user.id,
    })
    .select(DATE_COLUMNS)
    .single();

  if (error) {
    if (error.code === "23505" || /duplicate key|unique constraint/i.test(error.message ?? "")) {
      return json(
        { error: "already_cancelled", message: "That date is already cancelled for this webinar." },
        409,
      );
    }
    return json({ error: "save_failed" }, 500);
  }
  if (!data) return json({ error: "save_failed" }, 500);

  // Bump the series's updated_at so subscribed calendars notice the new EXDATE via SEQUENCE.
  const prevMs = Date.parse(series.updated_at);
  const nextMs = Number.isFinite(prevMs) ? Math.max(Date.now(), prevMs + 1000) : Date.now();
  await db
    .from("chat_webinar_series")
    .update({ updated_at: new Date(nextMs).toISOString(), updated_by: auth.user.id })
    .eq("id", series.id);

  return json({ date: data }, 201);
}
