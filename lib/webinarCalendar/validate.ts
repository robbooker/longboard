import { STAGE_ROOMS, isWebinarScheduleRoom } from "@/lib/chatStageLive";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";
import { DEFAULT_WEBINAR_TIMEZONE, parseDateParts, parseTimeParts } from "./ics";

export type StageRoomOption = {
  slug: ChatRoom;
  label: string;
};

const PREFERRED_WEBINAR_ORDER: readonly string[] = [
  "club",
  "bsc-inner-circle",
  "shortscout",
  "rockwell",
  "ic-webinar",
  "public-webinar",
  "ic-chat",
  "main",
  "social",
  "developers",
  "lb-review",
  "runner-watch",
  "ai-insights",
  "admins",
];

const ROOM_LABELS: Record<string, string> = Object.fromEntries(
  CHAT_ROOMS.map((room) => [room.slug, room.label]),
);

// The private Mgmt chat room is a stage room with no schedule (isWebinarScheduleRoom): it is never an
// option here, so no admin's schedule page names it and nothing can be scheduled in it.
export const STAGE_ROOM_OPTIONS: readonly StageRoomOption[] = [...STAGE_ROOMS]
  .filter((slug): slug is ChatRoom => slug in ROOM_LABELS && isWebinarScheduleRoom(slug))
  .sort((a, b) => {
    const ai = PREFERRED_WEBINAR_ORDER.indexOf(a);
    const bi = PREFERRED_WEBINAR_ORDER.indexOf(b);
    return (ai === -1 ? 999 : ai) - (bi === -1 ? 999 : bi);
  })
  .map((slug) => ({ slug, label: ROOM_LABELS[slug] }));

export function roomLabelForSlug(slug: string): string {
  return ROOM_LABELS[slug] ?? slug;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export function isUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export type ValidationResult<T> =
  | { ok: true; value: T }
  | { ok: false; error: string; message: string };

function isValidTimeZone(tz: string): boolean {
  try {
    new Intl.DateTimeFormat("en-US", { timeZone: tz });
    return true;
  } catch {
    return false;
  }
}

function normalizeDate(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  try {
    parseDateParts(trimmed);
    return trimmed;
  } catch {
    return null;
  }
}

function normalizeTime(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  try {
    const { hour, minute, second } = parseTimeParts(trimmed);
    return (
      `${String(hour).padStart(2, "0")}:` +
      `${String(minute).padStart(2, "0")}:` +
      `${String(second).padStart(2, "0")}`
    );
  } catch {
    return null;
  }
}

function normalizeWeekdays(value: unknown): number[] | null {
  if (!Array.isArray(value) || value.length === 0 || value.length > 7) return null;
  const set = new Set<number>();
  for (const item of value) {
    if (typeof item !== "number" || !Number.isInteger(item) || item < 1 || item > 7) {
      return null;
    }
    set.add(item);
  }
  return set.size > 0 ? [...set].sort((a, b) => a - b) : null;
}

function normalizeTitle(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (trimmed.length < 3 || trimmed.length > 120) return null;
  return trimmed;
}

function normalizeDuration(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isInteger(value)) return null;
  if (value < 5 || value > 480) return null;
  return value;
}

function normalizeNote(value: unknown): { ok: true; value: string | null } | { ok: false } {
  if (value === undefined || value === null || value === "") return { ok: true, value: null };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (trimmed.length > 200) return { ok: false };
  return { ok: true, value: trimmed.length ? trimmed : null };
}

export type SeriesCreatePayload = {
  room_slug: ChatRoom;
  title: string;
  weekdays: number[];
  start_time: string;
  duration_minutes: number;
  timezone: string;
  starts_on: string;
  ends_on: string | null;
  active: boolean;
};

export function validateSeriesCreate(body: unknown): ValidationResult<SeriesCreatePayload> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body", message: "Request body must be a JSON object." };
  }
  const b = body as Record<string, unknown>;

  if (typeof b.room_slug !== "string" || !isWebinarScheduleRoom(b.room_slug)) {
    return { ok: false, error: "invalid_room", message: "Choose a valid webinar room." };
  }

  const title = normalizeTitle(b.title);
  if (!title) {
    return { ok: false, error: "invalid_title", message: "Title must be between 3 and 120 characters." };
  }

  const weekdays = normalizeWeekdays(b.weekdays);
  if (!weekdays) {
    return { ok: false, error: "invalid_weekdays", message: "Choose at least one day of the week." };
  }

  const start_time = normalizeTime(b.start_time);
  if (!start_time) {
    return { ok: false, error: "invalid_time", message: "Enter a valid start time (HH:MM)." };
  }

  const duration_minutes = normalizeDuration(b.duration_minutes);
  if (duration_minutes === null) {
    return { ok: false, error: "invalid_duration", message: "Length must be between 5 and 480 minutes." };
  }

  const rawTz = b.timezone === undefined || b.timezone === null || b.timezone === ""
    ? DEFAULT_WEBINAR_TIMEZONE
    : b.timezone;
  if (typeof rawTz !== "string" || rawTz.trim().length > 80 || !isValidTimeZone(rawTz.trim())) {
    return { ok: false, error: "invalid_timezone", message: "Choose a valid time zone." };
  }
  const timezone = rawTz.trim();

  const starts_on = normalizeDate(b.starts_on);
  if (!starts_on) {
    return { ok: false, error: "invalid_starts_on", message: "Enter a valid start date." };
  }

  let ends_on: string | null = null;
  if (b.ends_on !== undefined && b.ends_on !== null && b.ends_on !== "") {
    const parsedEnd = normalizeDate(b.ends_on);
    if (!parsedEnd || parsedEnd < starts_on) {
      return {
        ok: false,
        error: "invalid_ends_on",
        message: "End date must be a valid date on or after the start date.",
      };
    }
    ends_on = parsedEnd;
  }

  const active = b.active === undefined ? true : b.active;
  if (typeof active !== "boolean") {
    return { ok: false, error: "invalid_active", message: "Active must be true or false." };
  }

  return {
    ok: true,
    value: {
      room_slug: b.room_slug as ChatRoom,
      title,
      weekdays,
      start_time,
      duration_minutes,
      timezone,
      starts_on,
      ends_on,
      active,
    },
  };
}

export type SeriesUpdatePayload = Partial<SeriesCreatePayload>;

export function validateSeriesUpdate(
  body: unknown,
  existing: { starts_on: string; ends_on: string | null },
): ValidationResult<SeriesUpdatePayload> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body", message: "Request body must be a JSON object." };
  }
  const b = body as Record<string, unknown>;
  const changes: SeriesUpdatePayload = {};

  if ("room_slug" in b) {
    if (typeof b.room_slug !== "string" || !isWebinarScheduleRoom(b.room_slug)) {
      return { ok: false, error: "invalid_room", message: "Choose a valid webinar room." };
    }
    changes.room_slug = b.room_slug as ChatRoom;
  }

  if ("title" in b) {
    const title = normalizeTitle(b.title);
    if (!title) {
      return { ok: false, error: "invalid_title", message: "Title must be between 3 and 120 characters." };
    }
    changes.title = title;
  }

  if ("weekdays" in b) {
    const weekdays = normalizeWeekdays(b.weekdays);
    if (!weekdays) {
      return { ok: false, error: "invalid_weekdays", message: "Choose at least one day of the week." };
    }
    changes.weekdays = weekdays;
  }

  if ("start_time" in b) {
    const start_time = normalizeTime(b.start_time);
    if (!start_time) {
      return { ok: false, error: "invalid_time", message: "Enter a valid start time (HH:MM)." };
    }
    changes.start_time = start_time;
  }

  if ("duration_minutes" in b) {
    const duration_minutes = normalizeDuration(b.duration_minutes);
    if (duration_minutes === null) {
      return { ok: false, error: "invalid_duration", message: "Length must be between 5 and 480 minutes." };
    }
    changes.duration_minutes = duration_minutes;
  }

  if ("timezone" in b) {
    if (typeof b.timezone !== "string" || b.timezone.trim().length > 80 || !isValidTimeZone(b.timezone.trim())) {
      return { ok: false, error: "invalid_timezone", message: "Choose a valid time zone." };
    }
    changes.timezone = b.timezone.trim();
  }

  if ("starts_on" in b) {
    const starts_on = normalizeDate(b.starts_on);
    if (!starts_on) {
      return { ok: false, error: "invalid_starts_on", message: "Enter a valid start date." };
    }
    changes.starts_on = starts_on;
  }

  if ("ends_on" in b) {
    if (b.ends_on === null || b.ends_on === "") {
      changes.ends_on = null;
    } else {
      const ends_on = normalizeDate(b.ends_on);
      if (!ends_on) {
        return { ok: false, error: "invalid_ends_on", message: "Enter a valid end date." };
      }
      changes.ends_on = ends_on;
    }
  }

  if ("active" in b) {
    if (typeof b.active !== "boolean") {
      return { ok: false, error: "invalid_active", message: "Active must be true or false." };
    }
    changes.active = b.active;
  }

  if (Object.keys(changes).length === 0) {
    return { ok: false, error: "no_changes", message: "No fields provided to update." };
  }

  const finalStart = changes.starts_on ?? existing.starts_on;
  const finalEnd = "ends_on" in changes ? changes.ends_on : existing.ends_on;
  if (finalEnd && finalEnd < finalStart) {
    return {
      ok: false,
      error: "invalid_ends_on",
      message: "End date must be on or after the start date.",
    };
  }

  return { ok: true, value: changes };
}

export type DateCreatePayload =
  | {
      kind: "extra";
      room_slug: ChatRoom;
      title: string;
      on_date: string;
      start_time: string;
      duration_minutes: number;
      note: string | null;
    }
  | {
      kind: "cancelled";
      series_id: string;
      on_date: string;
      note: string | null;
    };

export function validateDateCreate(body: unknown): ValidationResult<DateCreatePayload> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "invalid_body", message: "Request body must be a JSON object." };
  }
  const b = body as Record<string, unknown>;

  if (b.kind !== "extra" && b.kind !== "cancelled") {
    return { ok: false, error: "invalid_kind", message: "Kind must be extra or cancelled." };
  }

  const on_date = normalizeDate(b.on_date);
  if (!on_date) {
    return { ok: false, error: "invalid_date", message: "Enter a valid date." };
  }

  const noteRes = normalizeNote(b.note);
  if (!noteRes.ok) {
    return { ok: false, error: "invalid_note", message: "Note must be 200 characters or fewer." };
  }

  if (b.kind === "extra") {
    if (typeof b.room_slug !== "string" || !isWebinarScheduleRoom(b.room_slug)) {
      return { ok: false, error: "invalid_room", message: "Choose a valid webinar room." };
    }
    const title = normalizeTitle(b.title);
    if (!title) {
      return { ok: false, error: "invalid_title", message: "Title must be between 3 and 120 characters." };
    }
    const start_time = normalizeTime(b.start_time);
    if (!start_time) {
      return { ok: false, error: "invalid_time", message: "Enter a valid start time (HH:MM)." };
    }
    const duration_minutes = normalizeDuration(b.duration_minutes);
    if (duration_minutes === null) {
      return { ok: false, error: "invalid_duration", message: "Length must be between 5 and 480 minutes." };
    }
    return {
      ok: true,
      value: {
        kind: "extra",
        room_slug: b.room_slug as ChatRoom,
        title,
        on_date,
        start_time,
        duration_minutes,
        note: noteRes.value,
      },
    };
  }

  if (!isUuid(b.series_id)) {
    return { ok: false, error: "invalid_series_id", message: "Choose a weekly webinar to cancel." };
  }
  return {
    ok: true,
    value: {
      kind: "cancelled",
      series_id: b.series_id,
      on_date,
      note: noteRes.value,
    },
  };
}
