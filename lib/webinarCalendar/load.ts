import { createChatAdminClient } from "@/lib/chatAdmin";
import { isWebinarScheduleRoom } from "@/lib/chatStageLive";
import type { WebinarDateRecord, WebinarSeriesRecord } from "./ics";

export type WebinarScheduleData = {
  series: WebinarSeriesRecord[];
  dates: WebinarDateRecord[];
};

const SERIES_COLUMNS =
  "id,room_slug,title,weekdays,start_time,duration_minutes,timezone,starts_on,ends_on,active,updated_at";
const DATE_COLUMNS =
  "id,series_id,room_slug,kind,on_date,start_time,duration_minutes,title,note,created_at";

function toDateOnly(value: unknown): string {
  const raw = String(value);
  return /^\d{4}-\d{2}-\d{2}/.test(raw) ? raw.slice(0, 10) : raw;
}

function normalizeSeriesRow(row: Record<string, unknown>): WebinarSeriesRecord {
  return {
    id: String(row.id),
    room_slug: String(row.room_slug),
    title: String(row.title),
    weekdays: Array.isArray(row.weekdays) ? row.weekdays.map(Number) : [],
    start_time: String(row.start_time),
    duration_minutes: Number(row.duration_minutes),
    timezone: String(row.timezone || "America/Chicago"),
    starts_on: toDateOnly(row.starts_on),
    ends_on: row.ends_on ? toDateOnly(row.ends_on) : null,
    active: Boolean(row.active),
    updated_at: String(row.updated_at),
  };
}

function normalizeDateRow(row: Record<string, unknown>): WebinarDateRecord {
  return {
    id: String(row.id),
    series_id: row.series_id ? String(row.series_id) : null,
    room_slug: String(row.room_slug),
    kind: row.kind === "cancelled" ? "cancelled" : "extra",
    on_date: toDateOnly(row.on_date),
    start_time: row.start_time ? String(row.start_time) : null,
    duration_minutes: row.duration_minutes === null || row.duration_minutes === undefined ? null : Number(row.duration_minutes),
    title: row.title ? String(row.title) : null,
    note: row.note ? String(row.note) : null,
    created_at: row.created_at ? String(row.created_at) : undefined,
  };
}

/** Load active series and all date exceptions for one public calendar feed. */
export async function loadRoomWebinarSchedule(
  roomSlug: string,
): Promise<{ ok: true; data: WebinarScheduleData } | { ok: false }> {
  const db = createChatAdminClient();
  if (!db) return { ok: false };
  const [seriesRes, datesRes] = await Promise.all([
    db
      .from("chat_webinar_series")
      .select(SERIES_COLUMNS)
      .eq("room_slug", roomSlug)
      .eq("active", true)
      .order("start_time", { ascending: true }),
    db
      .from("chat_webinar_dates")
      .select(DATE_COLUMNS)
      .eq("room_slug", roomSlug)
      .order("on_date", { ascending: true }),
  ]);
  if (seriesRes.error || datesRes.error) return { ok: false };
  return {
    ok: true,
    data: {
      series: (seriesRes.data ?? []).map((r) => normalizeSeriesRow(r as Record<string, unknown>)),
      dates: (datesRes.data ?? []).map((r) => normalizeDateRow(r as Record<string, unknown>)),
    },
  };
}

/** Load all series (active and paused) and all dates for the admin schedule page. */
export async function loadAllWebinarSchedule(): Promise<
  { ok: true; data: WebinarScheduleData } | { ok: false }
> {
  const db = createChatAdminClient();
  if (!db) return { ok: false };
  const [seriesRes, datesRes] = await Promise.all([
    db
      .from("chat_webinar_series")
      .select(SERIES_COLUMNS)
      .order("room_slug", { ascending: true })
      .order("start_time", { ascending: true }),
    db
      .from("chat_webinar_dates")
      .select(DATE_COLUMNS)
      .order("on_date", { ascending: true }),
  ]);
  if (seriesRes.error || datesRes.error) return { ok: false };
  return {
    ok: true,
    data: {
      series: (seriesRes.data ?? []).map((r) => normalizeSeriesRow(r as Record<string, unknown>)),
      dates: (datesRes.data ?? []).map((r) => normalizeDateRow(r as Record<string, unknown>)),
    },
  };
}

/** Load active series and dates strictly limited to the stage rooms this member can open. */
export async function loadMemberWebinarSchedule(
  allowedRooms: readonly string[],
): Promise<{ ok: true; data: WebinarScheduleData } | { ok: false }> {
  const allowedStageRooms = allowedRooms.filter((room) => isWebinarScheduleRoom(room));
  if (allowedStageRooms.length === 0) {
    return { ok: true, data: { series: [], dates: [] } };
  }
  const db = createChatAdminClient();
  if (!db) return { ok: false };
  const [seriesRes, datesRes] = await Promise.all([
    db
      .from("chat_webinar_series")
      .select(SERIES_COLUMNS)
      .in("room_slug", allowedStageRooms)
      .eq("active", true)
      .order("start_time", { ascending: true }),
    db
      .from("chat_webinar_dates")
      .select(DATE_COLUMNS)
      .in("room_slug", allowedStageRooms)
      .order("on_date", { ascending: true }),
  ]);
  if (seriesRes.error || datesRes.error) return { ok: false };
  return {
    ok: true,
    data: {
      series: (seriesRes.data ?? []).map((r) => normalizeSeriesRow(r as Record<string, unknown>)),
      dates: (datesRes.data ?? []).map((r) => normalizeDateRow(r as Record<string, unknown>)),
    },
  };
}
