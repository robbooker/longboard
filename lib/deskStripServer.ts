// NEON-589 Desk Strip: server-side data loader composing existing server helpers and bounded queries.
// Owner-only data; every tile isolates its own failures so one source never breaks the row.
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { easternDay, type GainersTableDbRow } from "@/lib/chatGainersFacts";
import { gainersSnapshots, type GainersSnapshot } from "@/lib/chatGainersQuotes";
import { loadShortSellingReports } from "@/lib/shortSellingNews/load";
import { readDeskSnapshot } from "@/lib/tradingDeskStore";
import { loadAllWebinarSchedule } from "@/lib/webinarCalendar/load";
import {
  centralDayBounds,
  DESK_STRIP_MAX_USAGE,
  shapeChatActivity,
  shapeDeskPnl,
  shapeDeskStripUsage,
  shapeNewMembers,
  shapeOnAir,
  shapeShortSellingNews,
  shapeTopGainers,
  type DeskStripPayload,
  type RawChatMemberRow,
  type RawChatMessageRow,
  type RawOpenBroadcast,
  type RawStageWatcherRow,
  type TileResult,
} from "@/lib/deskStrip";
import type { DbDayMembersRow, DbTopFeatureRow } from "@/lib/chatUsageKeys";

/** Bound on weekly message rows scanned via longboard_chat_messages_created_idx (created_at desc). */
export const DESK_STRIP_MESSAGE_CAP = 10_000;
/** Bound on new chat members created this week. */
export const DESK_STRIP_NEW_MEMBERS_CAP = 2_000;
/** Bound on bot accounts lookup. */
const BOT_ACCOUNTS_CAP = 200;

async function readBotAccountIds(db: SupabaseClient): Promise<Set<string>> {
  const { data, error } = await db
    .from("chat_bot_accounts")
    .select("account_id")
    .limit(BOT_ACCOUNTS_CAP);
  if (error || !Array.isArray(data)) return new Set();
  return new Set(
    (data as Array<{ account_id?: unknown }>)
      .map((row) => (typeof row.account_id === "string" ? row.account_id.toLowerCase() : ""))
      .filter(Boolean),
  );
}

async function readOpenBroadcastsAndWatchers(
  db: SupabaseClient,
): Promise<{
  ok: true;
  broadcasts: RawOpenBroadcast[];
  watchers: RawStageWatcherRow[];
  viewerCountByNotice: Map<string, number> | null;
} | { ok: false }> {
  try {
    const { data: broadcastRows, error: bErr } = await db
      .from("chat_stage_broadcasts")
      .select("notice_id,room_slug,started_at")
      .is("ended_at", null)
      .order("started_at", { ascending: false })
      .limit(20);
    if (bErr || !Array.isArray(broadcastRows)) return { ok: false };
    const broadcasts = broadcastRows as RawOpenBroadcast[];
    if (broadcasts.length === 0) {
      return { ok: true, broadcasts: [], watchers: [], viewerCountByNotice: new Map() };
    }
    const noticeIds = broadcasts.map((b) => b.notice_id);
    const { data: attRows, error: aErr } = await db
      .from("chat_stage_attendees")
      .select("notice_id,account_id,display_name,is_admin,active_joined_at")
      .in("notice_id", noticeIds)
      .limit(2000);
    if (aErr || !Array.isArray(attRows)) {
      return { ok: true, broadcasts, watchers: [], viewerCountByNotice: null };
    }
    const watchers = (attRows as RawStageWatcherRow[]).filter((row) => row.active_joined_at !== null);
    return { ok: true, broadcasts, watchers, viewerCountByNotice: new Map() };
  } catch {
    return { ok: false };
  }
}

async function readTopGainersTile(
  db: SupabaseClient,
  now: Date,
): Promise<TileResult<ReturnType<typeof shapeTopGainers>>> {
  try {
    const day = easternDay(now.getTime());
    const { data, error } = await db.rpc("chat_gainers_table", { p_day: day });
    if (error || !Array.isArray(data)) return { ok: false };
    const dbRows = data as GainersTableDbRow[];
    const tickers = dbRows.map((row) => row.ticker);
    const snapshots = tickers.length
      ? await gainersSnapshots(tickers).catch(() => new Map<string, GainersSnapshot>())
      : new Map<string, GainersSnapshot>();
    return { ok: true, data: shapeTopGainers(day, dbRows, snapshots) };
  } catch {
    return { ok: false };
  }
}

async function readPnlTile(
  db: SupabaseClient,
  now: Date,
): Promise<TileResult<ReturnType<typeof shapeDeskPnl>>> {
  try {
    const stored = await readDeskSnapshot(db);
    return { ok: true, data: shapeDeskPnl(stored, now) };
  } catch {
    return { ok: false };
  }
}

async function readNewsTile(
  todayCentralKey: string,
): Promise<TileResult<ReturnType<typeof shapeShortSellingNews>>> {
  try {
    const reports = await loadShortSellingReports();
    return { ok: true, data: shapeShortSellingNews(reports, todayCentralKey) };
  } catch {
    return { ok: false };
  }
}

async function readUsageTile(
  db: SupabaseClient,
  todayCentralKey: string,
): Promise<TileResult<ReturnType<typeof shapeDeskStripUsage>>> {
  try {
    const topQuery = db.rpc("chat_usage_top_features", {
      p_day: todayCentralKey,
      p_limit: DESK_STRIP_MAX_USAGE,
    });
    const membersQuery = db.rpc("chat_usage_day_members", {
      p_day: todayCentralKey,
    });
    const [topRes, membersRes] = await Promise.all([
      typeof topQuery.abortSignal === "function"
        ? topQuery.abortSignal(AbortSignal.timeout(5_000))
        : topQuery,
      typeof membersQuery.abortSignal === "function"
        ? membersQuery.abortSignal(AbortSignal.timeout(5_000))
        : membersQuery,
    ]);
    if (topRes.error || !Array.isArray(topRes.data)) return { ok: false };
    if (membersRes.error || !Array.isArray(membersRes.data)) return { ok: false };
    const totalMembers =
      membersRes.data.length > 0
        ? Math.max(0, Math.floor(Number((membersRes.data[0] as DbDayMembersRow).members) || 0))
        : 0;
    return {
      ok: true,
      data: shapeDeskStripUsage(topRes.data as DbTopFeatureRow[], totalMembers, todayCentralKey),
    };
  } catch {
    return { ok: false };
  }
}

export async function loadDeskStrip(
  db: SupabaseClient | null = createChatAdminClient(),
  now: Date = new Date(),
): Promise<DeskStripPayload> {
  const serverNow = now.toISOString();
  if (!db) {
    return {
      serverNow,
      tiles: {
        pnl: { ok: false },
        gainers: { ok: false },
        online: { ok: false },
        active: { ok: false },
        onAir: { ok: false },
        members: { ok: false },
        news: { ok: false },
        usage: { ok: false },
      },
    };
  }

  const bounds = centralDayBounds(now);
  const weekStartIso = bounds.weekStartUtc.toISOString();

  // Parallel independent reads; each handles its own errors.
  const [pnlTile, gainersTile, newsTile, usageTile, botIds, stageState, scheduleRes, messagesRes, newMembersRes] =
    await Promise.all([
      readPnlTile(db, now),
      readTopGainersTile(db, now),
      readNewsTile(bounds.dayKey),
      readUsageTile(db, bounds.dayKey),
      readBotAccountIds(db),
      readOpenBroadcastsAndWatchers(db),
      loadAllWebinarSchedule().catch(() => ({ ok: false as const })),
      db
        .from("longboard_chat_messages")
        .select("member_id,author_label,created_at,bot_slug,agent_id,removed,deleted_at")
        .gte("created_at", weekStartIso)
        .order("created_at", { ascending: false })
        .limit(DESK_STRIP_MESSAGE_CAP),
      db
        .from("longboard_chat_members")
        .select("id,user_id,display_name,created_at,merged_into")
        .gte("created_at", weekStartIso)
        .limit(DESK_STRIP_NEW_MEMBERS_CAP),
    ]);

  // Build non-bot viewer counts per open broadcast if stage read succeeded.
  let viewerCountByNotice: Map<string, number> | null = null;
  if (stageState.ok && stageState.viewerCountByNotice !== null) {
    viewerCountByNotice = new Map();
    for (const watcher of stageState.watchers) {
      if (botIds.has(watcher.account_id.toLowerCase())) continue;
      viewerCountByNotice.set(
        watcher.notice_id,
        (viewerCountByNotice.get(watcher.notice_id) ?? 0) + 1,
      );
    }
  }

  // Tile 5: On air / Next webinar
  let onAirTile: DeskStripPayload["tiles"]["onAir"];
  if (!stageState.ok) {
    onAirTile = { ok: false };
  } else if (stageState.broadcasts.length > 0) {
    onAirTile = {
      ok: true,
      data: shapeOnAir({
        openBroadcasts: stageState.broadcasts,
        viewerCountByNotice,
        series: [],
        dates: [],
        now,
      }),
    };
  } else if (!scheduleRes.ok) {
    onAirTile = { ok: false };
  } else {
    onAirTile = {
      ok: true,
      data: shapeOnAir({
        openBroadcasts: [],
        viewerCountByNotice: null,
        series: scheduleRes.data.series,
        dates: scheduleRes.data.dates,
        now,
      }),
    };
  }

  // Resolve member rows & admin roles for distinct message authors + live watchers (PK lookups only).
  const messagesOk = !messagesRes.error && Array.isArray(messagesRes.data);
  const rawMessages = messagesOk ? (messagesRes.data as RawChatMessageRow[]) : [];
  const rawWatchers = stageState.ok ? stageState.watchers : [];

  const membersById = new Map<string, RawChatMemberRow>();
  const membersByUserId = new Map<string, RawChatMemberRow>();
  const adminAccountIds = new Set<string>();

  if (messagesOk || rawWatchers.length > 0) {
    const memberIds = [
      ...new Set(
        rawMessages
          .filter((m) => !m.removed && m.deleted_at === null && m.bot_slug === null && m.agent_id === null && m.member_id)
          .map((m) => m.member_id!.toLowerCase()),
      ),
    ];
    const watcherAccountIds = [...new Set(rawWatchers.map((w) => w.account_id.toLowerCase()))];

    // Fetch member records by PK (chunked to stay well under PostgREST URL limits).
    const lookupById = async () => {
      for (let i = 0; i < memberIds.length; i += 200) {
        const chunk = memberIds.slice(i, i + 200);
        const { data } = await db
          .from("longboard_chat_members")
          .select("id,user_id,display_name")
          .in("id", chunk);
        if (Array.isArray(data)) {
          for (const row of data as RawChatMemberRow[]) {
            membersById.set(row.id.toLowerCase(), row);
            membersByUserId.set(row.user_id.toLowerCase(), row);
          }
        }
      }
    };
    const lookupWatchersByUserId = async () => {
      const missing = watcherAccountIds.filter((id) => !membersByUserId.has(id));
      for (let i = 0; i < missing.length; i += 200) {
        const chunk = missing.slice(i, i + 200);
        const { data } = await db
          .from("longboard_chat_members")
          .select("id,user_id,display_name")
          .in("user_id", chunk);
        if (Array.isArray(data)) {
          for (const row of data as RawChatMemberRow[]) {
            membersById.set(row.id.toLowerCase(), row);
            membersByUserId.set(row.user_id.toLowerCase(), row);
          }
        }
      }
    };

    await lookupById();
    await lookupWatchersByUserId();

    const userIdsToCheck = [
      ...new Set([...membersByUserId.keys(), ...watcherAccountIds]),
    ];
    for (let i = 0; i < userIdsToCheck.length; i += 200) {
      const chunk = userIdsToCheck.slice(i, i + 200);
      const { data } = await db
        .from("profiles")
        .select("id,role")
        .in("id", chunk)
        .eq("role", "admin");
      if (Array.isArray(data)) {
        for (const row of data as Array<{ id?: unknown }>) {
          if (typeof row.id === "string") adminAccountIds.add(row.id.toLowerCase());
        }
      }
    }
  }

  let onlineTile: DeskStripPayload["tiles"]["online"];
  let activeTile: DeskStripPayload["tiles"]["active"];
  let postedThisWeek = 0;

  if (messagesOk) {
    const activity = shapeChatActivity({
      messages: rawMessages,
      liveWatchers: rawWatchers,
      membersById,
      membersByUserId,
      botAccountIds: botIds,
      adminAccountIds,
      now,
      dayStartUtc: bounds.dayStartUtc,
      weekStartUtc: bounds.weekStartUtc,
      truncated: rawMessages.length >= DESK_STRIP_MESSAGE_CAP,
    });
    onlineTile = { ok: true, data: activity.online };
    activeTile = { ok: true, data: activity.active };
    postedThisWeek = activity.postedThisWeek;
  } else {
    onlineTile = { ok: false };
    activeTile = { ok: false };
  }

  const newMembersOk = !newMembersRes.error && Array.isArray(newMembersRes.data);
  let membersTile: DeskStripPayload["tiles"]["members"];
  if (newMembersOk && messagesOk) {
    const counts = shapeNewMembers(
      newMembersRes.data as RawChatMemberRow[],
      botIds,
      bounds.dayStartUtc,
      bounds.weekStartUtc,
    );
    membersTile = {
      ok: true,
      data: {
        newToday: counts.newToday,
        newThisWeek: counts.newThisWeek,
        postedThisWeek,
        href: "/chat?room=social",
      },
    };
  } else {
    membersTile = { ok: false };
  }

  return {
    serverNow,
    tiles: {
      pnl: pnlTile,
      gainers: gainersTile,
      online: onlineTile,
      active: activeTile,
      onAir: onAirTile,
      members: membersTile,
      news: newsTile,
      usage: usageTile,
    },
  };
}
