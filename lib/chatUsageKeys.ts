// NEON-595: Fixed chat feature usage keys, validation, Central-day helpers, rate limit,
// and pure shaping/ranking helpers for /admin/usage and the Desk Strip tile.
// Zero server-only imports so both browser and server (and unit tests) can import cleanly.
import { CHAT_ROOMS, parseChatRoom, type ChatRoom } from "@/lib/publicChat";
import {
  addCalendarDays,
  DEFAULT_WEBINAR_TIMEZONE,
  formatDateStr,
  localWallTimeToUtc,
  utcToLocalParts,
} from "@/lib/webinarCalendar/ics";

export const CHAT_USAGE_ENDPOINT = "/api/chat/usage";
export const CHAT_USAGE_TIMEZONE = DEFAULT_WEBINAR_TIMEZONE; // "America/Chicago"
export const CHAT_USAGE_MAX_BATCH = 10;
export const CHAT_USAGE_MAX_BODY = 2_048;
export const CHAT_USAGE_BATCH_MS = 5_000;
export const CHAT_USAGE_RATE_LIMIT_KEYS = 120;
export const CHAT_USAGE_RATE_LIMIT_WINDOW_MS = 5 * 60_000;

/**
 * Fixed list of non-room feature keys (lower-case, [a-z0-9-]{2,40} or device:phone/desktop).
 * Rooms are accepted separately as `room:<slug>` (validated against CHAT_ROOMS + caller access).
 */
export const CHAT_USAGE_FIXED_FEATURES = [
  { key: "tour-started", label: "Tour started" },
  { key: "tour-done", label: "Tour done" },
  { key: "tour-skipped", label: "Tour skipped" },
  { key: "market-dashboard", label: "Market Dashboard" },
  { key: "trader-links", label: "Trader Links" },
  { key: "my-links", label: "My Links" },
  { key: "booker-tube", label: "Booker Tube" },
  { key: "calendar-of-events", label: "Calendar of Events" },
  { key: "gainer-balloons", label: "Gainer Balloons" },
  { key: "gainers-table", label: "Gainers Table" },
  { key: "news-feed", label: "News Feed" },
  { key: "faq", label: "FAQ" },
  { key: "reader", label: "Reader" },
  { key: "crossword", label: "Crossword" },
  { key: "trading-desk", label: "Trading Desk" },
  { key: "short-selling-news-pages", label: "Short Selling News reports" },
  { key: "developers", label: "Developers page" },
  { key: "custom-page", label: "Other pages" },
  { key: "dual-layout", label: "Dual layout" },
  { key: "quad-layout", label: "Quad layout" },
  { key: "six-layout", label: "Six layout" },
  { key: "popout", label: "Pop-out window" },
  { key: "direct-messages", label: "Direct messages" },
  { key: "reply-panel", label: "Reply panel" },
  { key: "search", label: "Search" },
  { key: "activity-bell", label: "Activity bell" },
  { key: "member-list", label: "Member list" },
  { key: "settings-theme", label: "Settings & theme" },
  { key: "trader-radio", label: "Trader Radio" },
  { key: "device:phone", label: "Phone layout" },
  { key: "device:desktop", label: "Desktop layout" },
] as const;

export type ChatUsageFixedKey = (typeof CHAT_USAGE_FIXED_FEATURES)[number]["key"];
export type ChatUsageFeatureKey = ChatUsageFixedKey | `room:${ChatRoom}`;

const FIXED_LABEL_MAP = new Map<string, string>(
  CHAT_USAGE_FIXED_FEATURES.map((entry) => [entry.key, entry.label]),
);

const ROOM_PLAIN_LABELS: Partial<Record<ChatRoom, string>> = {
  main: "LB chat",
  shortscout: "SS chat",
};

const ROOM_LABEL_MAP = new Map<string, string>(
  CHAT_ROOMS.map((room) => [room.slug, ROOM_PLAIN_LABELS[room.slug] ?? room.label]),
);

export const CHAT_USAGE_FIXED_KEYS = new Set<string>(
  CHAT_USAGE_FIXED_FEATURES.map((entry) => entry.key),
);

/** Plain human-readable name for any known feature key or room:<slug>. */
export function chatUsageFeatureLabel(key: string): string {
  const fixed = FIXED_LABEL_MAP.get(key);
  if (fixed) return fixed;
  if (key.startsWith("room:")) {
    const slug = key.slice(5);
    return ROOM_LABEL_MAP.get(slug) ?? slug;
  }
  return key;
}

/** Room plain label for the Rooms and Webinars tables. */
export function chatUsageRoomLabel(slug: string): string {
  return ROOM_LABEL_MAP.get(slug) ?? slug;
}

/** Whether a key is one of the two device layout markers (excluded from Desk Strip top 5). */
export function isDeviceFeatureKey(key: string): boolean {
  return key === "device:phone" || key === "device:desktop";
}

/** Maps a built-in page id or chat_pages row to its fixed usage feature key. */
export function featureKeyForChatPage(
  pageId: string,
  shownPage: { slug: string; kind: string } | null,
): ChatUsageFixedKey | null {
  switch (pageId) {
    case "faq":
      return "faq";
    case "gainers-table":
      return "gainers-table";
    case "news-feed":
      return "news-feed";
    case "reader":
      return "reader";
    case "trading-desk":
      return "trading-desk";
    case "balloons":
      return "gainer-balloons";
    case "crossword":
      return "crossword";
    case "new":
    case "waiting":
      return null;
    default:
      break;
  }
  if (!shownPage) return null;
  if (shownPage.kind === "video-picks" || shownPage.slug === "booker-tube") return "booker-tube";
  if (shownPage.kind === "webinar-calendar" || shownPage.slug === "calendar-of-events") {
    return "calendar-of-events";
  }
  if (shownPage.kind === "my-links" || shownPage.slug === "my-links") return "my-links";
  if (shownPage.slug === "market-dashboard") return "market-dashboard";
  if (shownPage.slug === "trader-links") return "trader-links";
  return "custom-page";
}

/**
 * Strict body check for POST /api/chat/usage: `{ features: string[] }` with 1..10 strings.
 * Rejects extra keys or malformed JSON; individual unknown feature strings are dropped later.
 */
export function parseChatUsageBody(text: string): string[] | null {
  if (!text || text.length > CHAT_USAGE_MAX_BODY) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { features, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length > 0) return null;
  if (!Array.isArray(features) || features.length < 1 || features.length > CHAT_USAGE_MAX_BATCH) {
    return null;
  }
  const out: string[] = [];
  for (const item of features) {
    if (typeof item !== "string") continue;
    out.push(item);
  }
  return out.length ? out : null;
}

/**
 * Validates and deduplicates keys against the fixed list and the caller's accessible rooms.
 * Unknown keys or rooms the caller cannot open are silently dropped.
 */
export function filterValidUsageFeatures(
  rawKeys: readonly string[],
  canOpenRoom: (room: ChatRoom) => boolean,
): ChatUsageFeatureKey[] {
  const seen = new Set<string>();
  const accepted: ChatUsageFeatureKey[] = [];
  for (const raw of rawKeys) {
    if (seen.has(raw)) continue;
    if (CHAT_USAGE_FIXED_KEYS.has(raw)) {
      seen.add(raw);
      accepted.push(raw as ChatUsageFixedKey);
      continue;
    }
    if (raw.startsWith("room:")) {
      const slug = parseChatRoom(raw.slice(5));
      if (slug && canOpenRoom(slug)) {
        seen.add(raw);
        accepted.push(`room:${slug}`);
      }
    }
  }
  return accepted;
}

/** US Central calendar date (YYYY-MM-DD) for `now`, DST-aware via America/Chicago. */
export function centralUsageDay(now: Date = new Date()): string {
  const parts = utcToLocalParts(now, CHAT_USAGE_TIMEZONE);
  return formatDateStr(parts.year, parts.month, parts.day);
}

/**
 * Inclusive N-day US Central date window ending today (e.g. days=7 covers today and the 6 prior days).
 * Also returns the exact UTC instant of 00:00:00 Central on startDay for bounding timestamptz queries.
 */
export function centralUsageWindow(
  days: 7 | 30,
  now: Date = new Date(),
): { startDay: string; endDay: string; startUtc: Date } {
  const endDay = centralUsageDay(now);
  const startDay = addCalendarDays(endDay, -(days - 1));
  const startUtc = localWallTimeToUtc(startDay, "00:00:00", CHAT_USAGE_TIMEZONE);
  return { startDay, endDay, startUtc };
}

/**
 * Fixed-window per-account key limiter (in-memory per server instance, like ChatTimingRateLimit).
 * Defaults to 120 keys per 5 minutes. `take` returns how many keys from a batch of `count` fit.
 */
export class ChatUsageRateLimit {
  private hits = new Map<string, { start: number; count: number }>();
  constructor(
    private limit = CHAT_USAGE_RATE_LIMIT_KEYS,
    private windowMs = CHAT_USAGE_RATE_LIMIT_WINDOW_MS,
    private maxKeys = 5_000,
  ) {}

  take(accountId: string, count: number, now = Date.now()): number {
    if (count <= 0) return 0;
    const hit = this.hits.get(accountId);
    if (!hit || now - hit.start >= this.windowMs) {
      if (this.hits.size >= this.maxKeys) {
        for (const [k, h] of this.hits) {
          if (now - h.start >= this.windowMs) this.hits.delete(k);
        }
        if (this.hits.size >= this.maxKeys) this.hits.clear();
      }
      const allowed = Math.min(count, this.limit);
      this.hits.set(accountId, { start: now, count: allowed });
      return allowed;
    }
    const remaining = Math.max(0, this.limit - hit.count);
    const allowed = Math.min(count, remaining);
    hit.count += allowed;
    return allowed;
  }
}

// --- Pure shaping and ranking helpers for DB-aggregated rows ---

export type DbFeatureTotalRow = {
  feature: string;
  members: number | string;
  opens: number | string;
};

export type DbSummaryRow = {
  members_with_profile: number | string;
  members_who_posted: number | string;
  members_who_opened: number | string;
  dms_sent: number | string;
  reactions_given: number | string;
};

export type DbRoomTotalRow = {
  room_slug: string;
  posters: number | string;
  messages: number | string;
  bot_messages: number | string;
};

export type DbWebinarTotalRow = {
  room_slug: string;
  sessions: number | string;
  viewers: number | string;
  avg_minutes: number | string | null;
};

export type DbTopFeatureRow = {
  feature: string;
  members: number | string;
  opens: number | string;
};

export type DbDayMembersRow = {
  members: number | string;
};

export type RankedFeatureRow = {
  feature: string;
  label: string;
  members: number;
  opens: number;
};

export type RankedRoomRow = {
  slug: string;
  label: string;
  openedBy: number;
  posters: number;
  messages: number;
  botPosts: number;
};

export type RankedWebinarRow = {
  slug: string;
  label: string;
  sessions: number;
  viewers: number;
  avgMinutes: number | null;
};

function toNonNegInt(value: number | string | null | undefined): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.floor(n) : 0;
}

/** Shapes pre-aggregated feature totals from chat_usage_feature_totals(). */
export function shapeDbFeatureTotals(rows: readonly DbFeatureTotalRow[]): RankedFeatureRow[] {
  return rows
    .map((row) => ({
      feature: row.feature,
      label: chatUsageFeatureLabel(row.feature),
      members: toNonNegInt(row.members),
      opens: toNonNegInt(row.opens),
    }))
    .filter((row) => row.members > 0 || row.opens > 0)
    .sort(
      (a, b) =>
        b.members - a.members ||
        b.opens - a.opens ||
        a.label.localeCompare(b.label, "en-US", { sensitivity: "base" }),
    );
}

/**
 * Combines pre-aggregated room opens (room:* rows from chat_usage_feature_totals)
 * with pre-aggregated room message/poster/bot totals from chat_usage_room_totals().
 */
export function shapeDbRoomTotals(
  featureTotals: readonly DbFeatureTotalRow[],
  roomTotals: readonly DbRoomTotalRow[],
): RankedRoomRow[] {
  const openedByRoom = new Map<string, number>();
  for (const row of featureTotals) {
    if (!row.feature.startsWith("room:")) continue;
    openedByRoom.set(row.feature.slice(5), toNonNegInt(row.members));
  }

  const statsByRoom = new Map<string, { posters: number; messages: number; botPosts: number }>();
  for (const row of roomTotals) {
    statsByRoom.set(row.room_slug, {
      posters: toNonNegInt(row.posters),
      messages: toNonNegInt(row.messages),
      botPosts: toNonNegInt(row.bot_messages),
    });
  }

  const slugs = new Set<string>([...openedByRoom.keys(), ...statsByRoom.keys()]);
  return [...slugs]
    .map((slug) => {
      const openedBy = openedByRoom.get(slug) ?? 0;
      const stat = statsByRoom.get(slug);
      return {
        slug,
        label: chatUsageRoomLabel(slug),
        openedBy,
        posters: stat?.posters ?? 0,
        messages: stat?.messages ?? 0,
        botPosts: stat?.botPosts ?? 0,
      };
    })
    .filter((row) => row.openedBy > 0 || row.messages > 0 || row.botPosts > 0)
    .sort(
      (a, b) =>
        b.openedBy - a.openedBy ||
        b.messages - a.messages ||
        b.posters - a.posters ||
        a.label.localeCompare(b.label, "en-US", { sensitivity: "base" }),
    );
}

/**
 * Shapes pre-aggregated webinar totals from chat_usage_webinar_totals(). Null avg -> null (dash).
 * The private Mgmt chat room's test broadcasts are left out: /admin/usage is read by every admin, and that room is not theirs.
 */
export function shapeDbWebinarTotals(rows: readonly DbWebinarTotalRow[]): RankedWebinarRow[] {
  return rows
    .filter((row) => row.room_slug !== "mgmt")
    .map((row) => {
      const viewers = toNonNegInt(row.viewers);
      const rawAvg = row.avg_minutes === null || row.avg_minutes === undefined ? null : Number(row.avg_minutes);
      const avgMinutes =
        viewers > 0 && rawAvg !== null && Number.isFinite(rawAvg) && rawAvg >= 0
          ? Math.round(rawAvg)
          : null;
      return {
        slug: row.room_slug,
        label: chatUsageRoomLabel(row.room_slug),
        sessions: toNonNegInt(row.sessions),
        viewers,
        avgMinutes,
      };
    })
    .filter((row) => row.sessions > 0)
    .sort(
      (a, b) =>
        b.viewers - a.viewers ||
        b.sessions - a.sessions ||
        a.label.localeCompare(b.label, "en-US", { sensitivity: "base" }),
    );
}
