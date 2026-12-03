// NEON-595: Server-side guard and database-aggregated data loader for /admin/usage.
// All counting happens inside Postgres via read-only security-invoker RPCs with zero pre-count
// row caps. Each section is isolated with a timeout guard so a failed/timed-out query renders
// "Could not load" on its own — never a partial number.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { createClient } from "@/lib/supabase/server";
import {
  centralUsageWindow,
  shapeDbFeatureTotals,
  shapeDbRoomTotals,
  shapeDbWebinarTotals,
  type DbFeatureTotalRow,
  type DbRoomTotalRow,
  type DbSummaryRow,
  type DbWebinarTotalRow,
  type RankedFeatureRow,
  type RankedRoomRow,
  type RankedWebinarRow,
} from "@/lib/chatUsageKeys";

export const USAGE_ADMIN_QUERY_TIMEOUT_MS = 8_000;

export type UsageAdminGuardResult =
  | { ok: true; userId: string }
  | { ok: false; redirectTo: "/login" | "/" };

/**
 * Matches app/admin/page.tsx and app/admin/webinar-schedule/page.tsx:
 * requires a signed-in user whose profiles.role is 'admin'.
 */
export async function requireUsageAdmin(): Promise<UsageAdminGuardResult> {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) return { ok: false, redirectTo: "/login" };

  const { data: profile } = await supabase
    .from("profiles")
    .select("role")
    .eq("id", user.id)
    .maybeSingle();

  if (!profile || profile.role !== "admin") {
    return { ok: false, redirectTo: "/" };
  }

  return { ok: true, userId: user.id };
}

export type SectionResult<T> = { ok: true; data: T } | { ok: false };

export type UsageSummaryCounts = {
  membersWithProfile: number;
  membersWhoPosted: number;
  membersWhoOpenedAnything: number;
  dmsSent: number;
  reactionsGiven: number;
};

export type UsageWindowSnapshot = {
  days: 7 | 30;
  startDay: string;
  endDay: string;
  summary: SectionResult<UsageSummaryCounts>;
  features: SectionResult<RankedFeatureRow[]>;
  rooms: SectionResult<RankedRoomRow[]>;
  webinars: SectionResult<RankedWebinarRow[]>;
};

export type UsageAdminData = {
  ok: true;
  firstCountedDay: string | null;
  window7: UsageWindowSnapshot;
  window30: UsageWindowSnapshot;
};

export type UsageAdminResult = UsageAdminData | { ok: false };

function normalizeDay(value: unknown): string | null {
  if (typeof value === "string" && value.length >= 10) return value.slice(0, 10);
  if (value instanceof Date && !Number.isNaN(value.getTime())) {
    return value.toISOString().slice(0, 10);
  }
  return null;
}

function toCount(value: unknown): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : 0;
}

async function runRpc<T>(
  db: SupabaseClient,
  fn: string,
  params: Record<string, unknown>,
  timeoutMs: number,
): Promise<SectionResult<T[]>> {
  try {
    const query = db.rpc(fn, params);
    const awaited =
      typeof query.abortSignal === "function"
        ? await query.abortSignal(AbortSignal.timeout(timeoutMs))
        : await query;
    if (awaited.error || !Array.isArray(awaited.data)) return { ok: false };
    return { ok: true, data: awaited.data as T[] };
  } catch {
    return { ok: false };
  }
}

async function loadWindow(
  db: SupabaseClient,
  days: 7 | 30,
  now: Date,
  timeoutMs: number,
): Promise<UsageWindowSnapshot> {
  const bounds = centralUsageWindow(days, now);
  const fromTs = bounds.startUtc.toISOString();
  const toTs = now.toISOString();

  const [summaryRes, featuresRes, roomsRes, webinarsRes] = await Promise.all([
    runRpc<DbSummaryRow>(
      db,
      "chat_usage_summary",
      {
        p_from: bounds.startDay,
        p_to: bounds.endDay,
        p_from_ts: fromTs,
        p_to_ts: toTs,
      },
      timeoutMs,
    ),
    runRpc<DbFeatureTotalRow>(
      db,
      "chat_usage_feature_totals",
      { p_from: bounds.startDay, p_to: bounds.endDay },
      timeoutMs,
    ),
    runRpc<DbRoomTotalRow>(
      db,
      "chat_usage_room_totals",
      { p_from_ts: fromTs, p_to_ts: toTs },
      timeoutMs,
    ),
    runRpc<DbWebinarTotalRow>(
      db,
      "chat_usage_webinar_totals",
      { p_from_ts: fromTs, p_to_ts: toTs },
      timeoutMs,
    ),
  ]);

  let summary: SectionResult<UsageSummaryCounts> = { ok: false };
  if (summaryRes.ok && summaryRes.data.length > 0) {
    const row = summaryRes.data[0];
    summary = {
      ok: true,
      data: {
        membersWithProfile: toCount(row.members_with_profile),
        membersWhoPosted: toCount(row.members_who_posted),
        membersWhoOpenedAnything: toCount(row.members_who_opened),
        dmsSent: toCount(row.dms_sent),
        reactionsGiven: toCount(row.reactions_given),
      },
    };
  }

  const features: SectionResult<RankedFeatureRow[]> = featuresRes.ok
    ? { ok: true, data: shapeDbFeatureTotals(featuresRes.data) }
    : { ok: false };

  // Rooms combines opens from feature_totals + posts from room_totals: require both so we never show partial numbers.
  const rooms: SectionResult<RankedRoomRow[]> =
    featuresRes.ok && roomsRes.ok
      ? { ok: true, data: shapeDbRoomTotals(featuresRes.data, roomsRes.data) }
      : { ok: false };

  const webinars: SectionResult<RankedWebinarRow[]> = webinarsRes.ok
    ? { ok: true, data: shapeDbWebinarTotals(webinarsRes.data) }
    : { ok: false };

  return {
    days,
    startDay: bounds.startDay,
    endDay: bounds.endDay,
    summary,
    features,
    rooms,
    webinars,
  };
}

async function readFirstCountedDay(
  db: SupabaseClient,
  timeoutMs: number,
): Promise<string | null> {
  try {
    const query = db
      .from("chat_feature_usage_daily")
      .select("day")
      .order("day", { ascending: true })
      .limit(1);
    const res =
      typeof query.abortSignal === "function"
        ? await query.abortSignal(AbortSignal.timeout(timeoutMs))
        : await query;
    if (res.error || !Array.isArray(res.data) || res.data.length === 0) return null;
    return normalizeDay((res.data[0] as { day?: unknown }).day);
  } catch {
    return null;
  }
}

export async function loadChatUsageAdmin(
  db: SupabaseClient | null = createChatAdminClient(),
  now: Date = new Date(),
  timeoutMs: number = USAGE_ADMIN_QUERY_TIMEOUT_MS,
): Promise<UsageAdminResult> {
  if (!db) return { ok: false };

  // Run 7-day and 30-day DB aggregations independently (never derive 7 from 30 in JS).
  const [firstCountedDay, window7, window30] = await Promise.all([
    readFirstCountedDay(db, timeoutMs),
    loadWindow(db, 7, now, timeoutMs),
    loadWindow(db, 30, now, timeoutMs),
  ]);

  return {
    ok: true,
    firstCountedDay,
    window7,
    window30,
  };
}
