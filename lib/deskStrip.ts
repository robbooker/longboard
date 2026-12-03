// NEON-589 Desk Strip: pure types, shaping, ranking, boundary and formatting helpers.
// Zero server-only imports so both server and client (and unit tests) can import cleanly.
import {
  easternDay,
  gainersRowLeftOff,
  sortRows,
  tableRow,
  type GainersTableDbRow,
  type GainersTableRow,
} from "@/lib/chatGainersFacts";
import type { GainersSnapshot } from "@/lib/chatGainersQuotes";
import { CHAT_ROOMS } from "@/lib/publicChat";
import { deskFromTradeZero } from "@/lib/tradingDesk";
import type { TradeZeroFeed } from "@/lib/tradeZeroFeed";
import {
  addCalendarDays,
  DEFAULT_WEBINAR_TIMEZONE,
  formatDateStr,
  formatOccurrenceCentral,
  listNextOccurrences,
  localWallTimeToUtc,
  utcToLocalParts,
  type WebinarDateRecord,
  type WebinarSeriesRecord,
} from "@/lib/webinarCalendar/ics";
import type { ShortSellingReport } from "@/lib/shortSellingNews/parse";
import {
  chatUsageFeatureLabel,
  type DbTopFeatureRow,
} from "@/lib/chatUsageKeys";

export const DESK_STRIP_TIMEZONE = DEFAULT_WEBINAR_TIMEZONE; // "America/Chicago"
export const DESK_STRIP_POLL_MS = 15_000;
export const DESK_STRIP_ERROR_POLL_MS = 60_000;
export const DESK_STRIP_STALE_MS = 120_000;
export const DESK_STRIP_ACTIVE_WINDOW_MS = 15 * 60_000;
export const DESK_STRIP_MAX_ONLINE_NAMES = 12;
export const DESK_STRIP_MAX_ACTIVE_MEMBERS = 6;
export const DESK_STRIP_MAX_GAINERS = 5;
export const DESK_STRIP_MAX_USAGE = 5;

export type DeskStripTileId = "pnl" | "gainers" | "online" | "active" | "onAir" | "members" | "news" | "usage";

/** Tiles left-to-right in strict priority order (usage drops first when narrow). */
export const DESK_STRIP_TILE_ORDER: readonly DeskStripTileId[] = [
  "pnl",
  "gainers",
  "online",
  "active",
  "onAir",
  "members",
  "news",
  "usage",
] as const;

/**
 * Container width breakpoints (px) matching DeskStrip.module.css:
 * - >= 1640: all 8 tiles (includes lowest-priority usage tile)
 * - 1420..1639: 7 tiles (drop usage)
 * - 1340..1419: 6 tiles (drop usage, news)
 * - 1160..1339: 5 tiles (drop usage, news, members) — covers 1300x300 cleanly
 * - < 1160: 4 tiles (drop usage, news, members, onAir)
 */
export function visibleDeskStripTiles(widthPx: number): DeskStripTileId[] {
  if (widthPx >= 1640) return [...DESK_STRIP_TILE_ORDER];
  if (widthPx >= 1420) return DESK_STRIP_TILE_ORDER.slice(0, 7);
  if (widthPx >= 1340) return DESK_STRIP_TILE_ORDER.slice(0, 6);
  if (widthPx >= 1160) return DESK_STRIP_TILE_ORDER.slice(0, 5);
  return DESK_STRIP_TILE_ORDER.slice(0, 4);
}

export type TileResult<T> = { ok: true; data: T } | { ok: false };

export type DeskStripPnlData = {
  status: "fresh" | "stale" | "none";
  dayPnl: number | null;
  openPnl: number | null;
  dayRealized: number | null;
  openPositions: number;
  updatedAt: string | null;
  ageMs: number | null;
  accountType: "Paper" | "Live" | null;
  href: string;
};

export type DeskStripGainerRow = {
  ticker: string;
  changePct: number | null;
  price: number | null;
  lastAlertAt: string;
};

export type DeskStripGainersData = {
  day: string;
  rows: DeskStripGainerRow[];
  href: string;
};

export type DeskStripOnlineData = {
  count: number;
  names: string[];
  moreCount: number;
  windowMinutes: number;
  href: string;
};

export type DeskStripActiveMember = {
  name: string;
  count: number;
};

export type DeskStripActiveData = {
  top: DeskStripActiveMember[];
  totalToday: number;
  truncated: boolean;
  href: string;
};

export type DeskStripOnAirData =
  | {
      kind: "live";
      roomSlug: string;
      roomLabel: string;
      startedAt: string;
      elapsedMinutes: number;
      viewers: number | null;
      extraLiveCount: number;
      href: string;
    }
  | {
      kind: "next";
      title: string;
      roomSlug: string;
      roomLabel: string;
      startsAt: string;
      inMs: number;
      countdown: string;
      whenCentral: string;
      href: string;
    }
  | {
      kind: "none";
      href: string;
    };

export type DeskStripMembersData = {
  newToday: number;
  newThisWeek: number;
  postedThisWeek: number;
  href: string;
};

export type DeskStripNewsData = {
  hasReport: boolean;
  headline: string | null;
  dateKey: string | null;
  href: string;
};

export type DeskStripUsageItem = {
  feature: string;
  label: string;
  members: number;
};

export type DeskStripUsageData = {
  day: string;
  top: DeskStripUsageItem[];
  totalMembersToday: number;
  href: string;
};

export type DeskStripPayload = {
  serverNow: string;
  tiles: {
    pnl: TileResult<DeskStripPnlData>;
    gainers: TileResult<DeskStripGainersData>;
    online: TileResult<DeskStripOnlineData>;
    active: TileResult<DeskStripActiveData>;
    onAir: TileResult<DeskStripOnAirData>;
    members: TileResult<DeskStripMembersData>;
    news: TileResult<DeskStripNewsData>;
    usage: TileResult<DeskStripUsageData>;
  };
};

// --- Time boundaries (US Central, DST-aware via webinarCalendar/ics) ---

export type CentralBounds = {
  dayKey: string;
  dayStartUtc: Date;
  weekStartKey: string;
  weekStartUtc: Date;
};

/**
 * Start of today and start of the current Monday-based week in US Central (America/Chicago).
 */
export function centralDayBounds(now: Date = new Date()): CentralBounds {
  const local = utcToLocalParts(now, DESK_STRIP_TIMEZONE);
  const dayKey = formatDateStr(local.year, local.month, local.day);
  const dayStartUtc = localWallTimeToUtc(dayKey, "00:00:00", DESK_STRIP_TIMEZONE);
  const weekStartKey = addCalendarDays(dayKey, -(local.weekday - 1));
  const weekStartUtc = localWallTimeToUtc(weekStartKey, "00:00:00", DESK_STRIP_TIMEZONE);
  return { dayKey, dayStartUtc, weekStartKey, weekStartUtc };
}

/** Room label from CHAT_ROOMS, falling back to the slug if unknown. */
export function chatRoomLabel(slug: string): string {
  return CHAT_ROOMS.find((room) => room.slug === slug)?.label ?? slug;
}

// --- Tile 1: Trading Desk P&L ---

export function shapeDeskPnl(
  stored: { feed: TradeZeroFeed; receivedAt: string } | null,
  now: Date = new Date(),
): DeskStripPnlData {
  const href = "/chat?page=trading-desk";
  if (!stored) {
    return {
      status: "none",
      dayPnl: null,
      openPnl: null,
      dayRealized: null,
      openPositions: 0,
      updatedAt: null,
      ageMs: null,
      accountType: null,
      href,
    };
  }
  const desk = deskFromTradeZero(stored.feed);
  const updatedMs = Date.parse(desk.updatedAt);
  if (!Number.isFinite(updatedMs)) {
    return {
      status: "none",
      dayPnl: null,
      openPnl: null,
      dayRealized: null,
      openPositions: 0,
      updatedAt: null,
      ageMs: null,
      accountType: null,
      href,
    };
  }
  const ageMs = Math.max(0, now.getTime() - updatedMs);
  // A snapshot from an earlier US Eastern trading day (and older than the 2-minute grace across midnight)
  // is not today's feed.
  if (easternDay(updatedMs) !== easternDay(now.getTime()) && ageMs > DESK_STRIP_STALE_MS) {
    return {
      status: "none",
      dayPnl: null,
      openPnl: null,
      dayRealized: null,
      openPositions: 0,
      updatedAt: desk.updatedAt,
      ageMs,
      accountType: desk.accountType,
      href,
    };
  }
  return {
    status: ageMs > DESK_STRIP_STALE_MS ? "stale" : "fresh",
    dayPnl: desk.account.dayPnl,
    openPnl: desk.account.openPnl,
    dayRealized: desk.account.dayRealized,
    openPositions: desk.positions.length,
    updatedAt: desk.updatedAt,
    ageMs,
    accountType: desk.accountType,
    href,
  };
}

/** Compact freshness string: "feed 12 s ago", "feed 3 min ago", "feed 2 h ago". */
export function formatFeedAge(ageMs: number): string {
  const seconds = Math.max(0, Math.floor(ageMs / 1000));
  if (seconds < 60) return `feed ${seconds} s ago`;
  if (seconds < 3600) return `feed ${Math.floor(seconds / 60)} min ago`;
  return `feed ${Math.floor(seconds / 3600)} h ago`;
}

// --- Tile 2: Top Gainers Now ---

export function shapeTopGainers(
  day: string,
  dbRows: readonly GainersTableDbRow[],
  snapshots: ReadonlyMap<string, GainersSnapshot>,
  limit = DESK_STRIP_MAX_GAINERS,
): DeskStripGainersData {
  const enriched: GainersTableRow[] = dbRows
    .filter((row) => !gainersRowLeftOff(row, snapshots.get(row.ticker)?.prevClose))
    .map((row) => ({
      ...tableRow(row),
      quote: snapshots.get(row.ticker)?.quote ?? null,
    }));
  const top = sortRows(enriched, { key: "change", dir: "desc" }).slice(0, limit);
  return {
    day,
    rows: top.map((row) => ({
      ticker: row.sym,
      changePct: row.quote?.changePct ?? null,
      price: row.quote?.price ?? null,
      lastAlertAt: row.lastAlertAt,
    })),
    href: "/chat?room=gainers",
  };
}

/** Tiny poll-over-poll direction marker for a gainer's % change. */
export function gainerMoveDirection(
  prevPct: number | null | undefined,
  nextPct: number | null | undefined,
): "up" | "down" | "flat" {
  if (typeof prevPct !== "number" || !Number.isFinite(prevPct)) return "flat";
  if (typeof nextPct !== "number" || !Number.isFinite(nextPct)) return "flat";
  const prevTenths = Math.round(prevPct * 10);
  const nextTenths = Math.round(nextPct * 10);
  if (nextTenths > prevTenths) return "up";
  if (nextTenths < prevTenths) return "down";
  return "flat";
}

// --- Tiles 3, 4 & 6 (partial): Chat Messages, Active Now & Weekly Posters ---

export type RawChatMessageRow = {
  member_id: string | null;
  author_label: string;
  created_at: string;
  bot_slug: string | null;
  agent_id: string | null;
  removed: boolean;
  deleted_at: string | null;
};

export type RawChatMemberRow = {
  id: string;
  user_id: string;
  display_name: string;
  created_at?: string;
  merged_into?: string | null;
};

export type RawStageWatcherRow = {
  notice_id: string;
  account_id: string;
  display_name: string;
  is_admin: boolean;
  active_joined_at: string | null;
};

export type ChatActivitySummary = {
  online: DeskStripOnlineData;
  active: DeskStripActiveData;
  postedThisWeek: number;
};

/**
 * Pure shaping for Tiles 3 (In the chat now), 4 (Most active today), and 6 (posted this week).
 * - Excludes removed, deleted, system-bot (bot_slug), agent (agent_id), and chat_bot_accounts rows.
 * - Tile 3 excludes bots from the count and excludes both bots and admins from displayed names.
 * - Tile 4 ranks human members by US Central day messages (ties alphabetical, then id).
 */
export function shapeChatActivity(input: {
  messages: readonly RawChatMessageRow[];
  liveWatchers: readonly RawStageWatcherRow[];
  membersById: ReadonlyMap<string, RawChatMemberRow>;
  membersByUserId: ReadonlyMap<string, RawChatMemberRow>;
  botAccountIds: ReadonlySet<string>;
  adminAccountIds: ReadonlySet<string>;
  now: Date;
  dayStartUtc: Date;
  weekStartUtc: Date;
  activeWindowMs?: number;
  truncated?: boolean;
}): ChatActivitySummary {
  const nowMs = input.now.getTime();
  const dayStartMs = input.dayStartUtc.getTime();
  const weekStartMs = input.weekStartUtc.getTime();
  const activeWindowMs = input.activeWindowMs ?? DESK_STRIP_ACTIVE_WINDOW_MS;
  const activeSinceMs = nowMs - activeWindowMs;

  const isBotAccount = (userId: string | null | undefined) =>
    typeof userId === "string" && input.botAccountIds.has(userId.toLowerCase());
  const isAdminAccount = (userId: string | null | undefined) =>
    typeof userId === "string" && input.adminAccountIds.has(userId.toLowerCase());

  const countsToday = new Map<string, { id: string; name: string; count: number }>();
  const postedWeek = new Set<string>();
  const activeNow = new Map<string, { name: string; isAdmin: boolean; lastAt: number }>();
  let totalToday = 0;

  for (const row of input.messages) {
    if (row.removed || row.deleted_at !== null) continue;
    if (row.bot_slug !== null || row.agent_id !== null) continue;
    if (!row.member_id) continue;

    const memberId = row.member_id.toLowerCase();
    const member = input.membersById.get(memberId);
    const userId = member?.user_id?.toLowerCase() ?? null;
    if (isBotAccount(userId)) continue;

    const createdMs = Date.parse(row.created_at);
    if (!Number.isFinite(createdMs) || createdMs < weekStartMs) continue;

    postedWeek.add(memberId);

    const displayName = (member?.display_name || row.author_label || "").trim() || "Member";

    if (createdMs >= dayStartMs) {
      totalToday += 1;
      const existing = countsToday.get(memberId);
      if (existing) {
        existing.count += 1;
      } else {
        countsToday.set(memberId, { id: memberId, name: displayName, count: 1 });
      }
    }

    if (createdMs >= activeSinceMs) {
      const personKey = userId ?? `m:${memberId}`;
      const prev = activeNow.get(personKey);
      const admin = isAdminAccount(userId);
      if (!prev || createdMs > prev.lastAt) {
        activeNow.set(personKey, { name: displayName, isAdmin: admin, lastAt: createdMs });
      }
    }
  }

  for (const watcher of input.liveWatchers) {
    if (watcher.active_joined_at === null) continue;
    const accountId = watcher.account_id.toLowerCase();
    if (isBotAccount(accountId)) continue;
    const member = input.membersByUserId.get(accountId);
    const displayName = (member?.display_name || watcher.display_name || "").trim() || "Member";
    const admin = watcher.is_admin === true || isAdminAccount(accountId);
    const joinedMs = Date.parse(watcher.active_joined_at);
    const lastAt = Number.isFinite(joinedMs) ? joinedMs : nowMs;
    const prev = activeNow.get(accountId);
    if (!prev) {
      activeNow.set(accountId, { name: displayName, isAdmin: admin, lastAt });
    } else {
      activeNow.set(accountId, {
        name: prev.name || displayName,
        isAdmin: prev.isAdmin || admin,
        lastAt: Math.max(prev.lastAt, lastAt),
      });
    }
  }

  const allActive = [...activeNow.values()];
  const visibleMembers = allActive
    .filter((person) => !person.isAdmin)
    .sort((a, b) => b.lastAt - a.lastAt || a.name.localeCompare(b.name, "en-US", { sensitivity: "base" }));

  const names = visibleMembers.slice(0, DESK_STRIP_MAX_ONLINE_NAMES).map((person) => person.name);
  const moreCount = Math.max(0, visibleMembers.length - names.length);

  const top = [...countsToday.values()]
    .sort(
      (a, b) =>
        b.count - a.count ||
        a.name.localeCompare(b.name, "en-US", { sensitivity: "base" }) ||
        a.id.localeCompare(b.id),
    )
    .slice(0, DESK_STRIP_MAX_ACTIVE_MEMBERS)
    .map(({ name, count }) => ({ name, count }));

  return {
    online: {
      count: allActive.length,
      names,
      moreCount,
      windowMinutes: Math.round(activeWindowMs / 60_000),
      href: "/chat?room=main",
    },
    active: {
      top,
      totalToday,
      truncated: Boolean(input.truncated),
      href: "/chat?room=social",
    },
    postedThisWeek: postedWeek.size,
  };
}

// --- Tile 5: On Air / Next Webinar ---

export type RawOpenBroadcast = {
  notice_id: string;
  room_slug: string;
  started_at: string;
};

/** "2 h 14 min", "45 min", "1 d 3 h", "< 1 min". */
export function formatCountdown(ms: number): string {
  const totalMinutes = Math.floor(Math.max(0, ms) / 60_000);
  if (totalMinutes < 1) return "< 1 min";
  if (totalMinutes < 60) return `${totalMinutes} min`;
  const totalHours = Math.floor(totalMinutes / 60);
  const minutes = totalMinutes % 60;
  if (totalHours < 24) return minutes > 0 ? `${totalHours} h ${minutes} min` : `${totalHours} h`;
  const days = Math.floor(totalHours / 24);
  const hours = totalHours % 24;
  return hours > 0 ? `${days} d ${hours} h` : `${days} d`;
}

export function shapeOnAir(input: {
  openBroadcasts: readonly RawOpenBroadcast[];
  viewerCountByNotice: ReadonlyMap<string, number> | null;
  series: readonly WebinarSeriesRecord[];
  dates: readonly WebinarDateRecord[];
  now: Date;
}): DeskStripOnAirData {
  if (input.openBroadcasts.length > 0) {
    const sorted = [...input.openBroadcasts].sort(
      (a, b) => Date.parse(b.started_at) - Date.parse(a.started_at),
    );
    const live = sorted[0];
    const startedMs = Date.parse(live.started_at);
    const elapsedMinutes = Number.isFinite(startedMs)
      ? Math.max(0, Math.floor((input.now.getTime() - startedMs) / 60_000))
      : 0;
    return {
      kind: "live",
      roomSlug: live.room_slug,
      roomLabel: chatRoomLabel(live.room_slug),
      startedAt: live.started_at,
      elapsedMinutes,
      viewers: input.viewerCountByNotice ? (input.viewerCountByNotice.get(live.notice_id) ?? 0) : null,
      extraLiveCount: Math.max(0, sorted.length - 1),
      href: `/chat?room=${encodeURIComponent(live.room_slug)}&stage=1`,
    };
  }

  const [next] = listNextOccurrences({
    series: input.series,
    dates: input.dates,
    now: input.now,
    count: 1,
  });

  if (!next) {
    return { kind: "none", href: "/chat/calendar" };
  }

  const inMs = Math.max(0, next.startUtc.getTime() - input.now.getTime());
  return {
    kind: "next",
    title: next.title,
    roomSlug: next.room_slug,
    roomLabel: chatRoomLabel(next.room_slug),
    startsAt: next.startUtc.toISOString(),
    inMs,
    countdown: formatCountdown(inMs),
    whenCentral: formatOccurrenceCentral(next, input.now),
    href: `/chat?room=${encodeURIComponent(next.room_slug)}`,
  };
}

// --- Tile 6: Members (New Today & This Week) ---

export function shapeNewMembers(
  rows: readonly Pick<RawChatMemberRow, "id" | "user_id" | "created_at" | "merged_into">[],
  botAccountIds: ReadonlySet<string>,
  dayStartUtc: Date,
  weekStartUtc: Date,
): { newToday: number; newThisWeek: number } {
  const dayStartMs = dayStartUtc.getTime();
  const weekStartMs = weekStartUtc.getTime();
  let newToday = 0;
  let newThisWeek = 0;
  for (const row of rows) {
    if (row.merged_into) continue;
    if (botAccountIds.has(row.user_id.toLowerCase())) continue;
    if (!row.created_at) continue;
    const at = Date.parse(row.created_at);
    if (!Number.isFinite(at) || at < weekStartMs) continue;
    newThisWeek += 1;
    if (at >= dayStartMs) newToday += 1;
  }
  return { newToday, newThisWeek };
}

// --- Tile 7: Short Selling News ---

export function shapeShortSellingNews(
  reports: readonly Pick<ShortSellingReport, "dateKey" | "headline">[],
  todayCentralKey: string,
): DeskStripNewsData {
  const today = reports.find((report) => report.dateKey === todayCentralKey);
  return {
    hasReport: Boolean(today),
    headline: today?.headline ?? null,
    dateKey: today?.dateKey ?? null,
    href: "/chat/short-selling-news",
  };
}

// --- Tile 8: Most used today (NEON-595, lowest priority; counted in Postgres) ---

export function shapeDeskStripUsage(
  rows: readonly DbTopFeatureRow[],
  totalMembersToday: number,
  todayCentralKey: string,
  limit = DESK_STRIP_MAX_USAGE,
): DeskStripUsageData {
  const top: DeskStripUsageItem[] = rows
    .map((row) => ({
      feature: row.feature,
      label: chatUsageFeatureLabel(row.feature),
      members: Math.max(0, Math.floor(Number(row.members) || 0)),
      opens: Math.max(0, Math.floor(Number(row.opens) || 0)),
    }))
    .filter((row) => row.members > 0)
    .sort(
      (a, b) =>
        b.members - a.members ||
        b.opens - a.opens ||
        a.label.localeCompare(b.label, "en-US", { sensitivity: "base" }),
    )
    .slice(0, limit)
    .map(({ feature, label, members }) => ({ feature, label, members }));

  const safeTotal = Number.isFinite(totalMembersToday) && totalMembersToday > 0 ? Math.floor(totalMembersToday) : 0;

  return {
    day: todayCentralKey,
    top,
    totalMembersToday: safeTotal,
    href: "/admin/usage",
  };
}
