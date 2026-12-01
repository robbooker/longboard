import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { validateSeriesCreate } from "@/lib/webinarCalendar/validate";
import { NextRequest, NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

const SERIES_COLUMNS =
  "id,room_slug,title,weekdays,start_time,duration_minutes,timezone,starts_on,ends_on,active,updated_at";

/** Create a recurring weekly webinar series. */
export async function POST(request: NextRequest) {
  if (!requestOriginAllowed(request)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const body = await request.json().catch(() => null);
  const parsed = validateSeriesCreate(body);
  if (!parsed.ok) return json({ error: parsed.error, message: parsed.message }, 400);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  const nowIso = new Date().toISOString();
  const { data, error } = await db
    .from("chat_webinar_series")
    .insert({
      ...parsed.value,
      updated_at: nowIso,
      updated_by: auth.user.id,
    })
    .select(SERIES_COLUMNS)
    .single();

  if (error || !data) return json({ error: "save_failed" }, 500);
  return json({ series: data }, 201);
}
