import { createHash } from "node:crypto";
import { allowedChatRooms } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { boundChatActivity, type ChatActivity } from "@/lib/chatActivity";
import type { ChatAuthResult } from "@/lib/chatAuth";
import {
  CHAT_BELL_DRIFT_MS,
  chatBellCountDifferences,
  chatBellCountersRollout,
  chatBellCountsOnly,
} from "@/lib/chatBellCounters";
import { readLiveBroadcasts } from "@/lib/chatGoLiveAlertsServer";
import { resolveToastPreferences, type ToastPreferences } from "@/lib/chatToasts";
import { canAccessSuperstarShorts } from "@/lib/superstarShortsAccess";
import { NextRequest, NextResponse } from "next/server";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
// Routine reads get a result up to 10 s old from this instance, so bursts can't hammer the
// database. Kept after the Oct 14 busy-hour check: the bell holds at ~206 calls/min with this in
// place. #498: that is the closed bell's timer read (and old windows, which send no `why`);
// see activityMayUseRecent for the reads that always go to the database.
const OLD_WINDOW_MS = 10_000,
  OLD_WINDOW_MAX = 500;
const recent = new Map<string, { at: number; body: unknown }>(),
  forgotten = new Map<string, number>();
/**
 * #498: whether a bell read may take this instance's recent answer. Only a routine re-check may:
 * the closed bell's timer, a hidden tab's own slow timer (`hidden-tab`, #669), and old windows,
 * which send no `why`. Every other read goes to the
 * database: the open bell and the repair read (`lists=1`), a read prompted by a change signal (the
 * change was often made by another member, maybe on another instance, where
 * forgetRecentActivity cannot reach), a tab coming back (it missed signals while hidden), and a
 * window's first read. `why` still never changes what is read, only whether a 10 s answer will do.
 */
export function activityMayUseRecent(params: URLSearchParams) {
  if (params.get("lists") === "1") return false;
  const why = params.get("why");
  // #669: a hidden tab's once-a-minute numbers read is a routine re-check too.
  return why === null || /^(again:)*(timer|hidden-tab)$/.test(why);
}
/** #669: a hidden tab's own read (`why=hidden-tab`): the numbers from the counters only, see readActivity. */
export function activityFromHiddenTab(params: URLSearchParams) {
  return /^(again:)*hidden-tab$/.test(params.get("why") ?? "");
}
export function forgetRecentActivity(account: string) {
  for (const key of recent.keys()) if (key.startsWith(`${account}:`)) recent.delete(key);
  // A read already in flight must not store what it saw before this change.
  forgotten.delete(account);
  forgotten.set(account, Date.now());
  if (forgotten.size > OLD_WINDOW_MAX) forgotten.delete(forgotten.keys().next().value!);
}
// D-212: until 20261024120000_chat_activity_counters.sql is applied, use the inbox (and look
// again a minute later), so the app works before and after the migration.
let countersMissingUntil = 0;
const missingFunction = (error: { code?: string; message?: string }) =>
  error.code === "PGRST202" || error.code === "42883" || /chat_activity_counts/.test(error.message ?? "");
const accountTag = (account: string) => createHash("sha256").update(account).digest("hex").slice(0, 8);
// #462: people whose counters last disagreed with the inbox on this instance, and until when
// their numbers-only reads use the inbox instead.
const drifted = new Map<string, number>();
export function resetBellCountersForTests() {
  countersMissingUntil = 0;
  for (const column of OPTIONAL_TOAST_COLUMNS) toastColumnMissingUntil[column] = 0;
  drifted.clear();
  recent.clear();
  forgotten.clear();
}

// The pop-up alert columns added after the table was made. Until its migration is applied
// (20270105120000_chat_toast_superstar.sql, 20270130120000_chat_toast_club.sql) a column is
// missing: read without it (and look again a minute later) so nothing is asked twice per read.
const OPTIONAL_TOAST_COLUMNS = ["superstar", "club"] as const;
type OptionalToastColumn = (typeof OPTIONAL_TOAST_COLUMNS)[number];
const toastColumnMissingUntil: Record<OptionalToastColumn, number> = { superstar: 0, club: 0 };
/**
 * One primary-key read of the caller's pop-up alert choices. `allowed.superstar` is true only for
 * accounts that can open Superstar Shorts and `allowed.club` only for accounts that can open the
 * Stock Club room: everyone else gets the same two columns and the same payload as before those
 * alerts existed.
 */
async function readToastPreferences(
  db: NonNullable<ReturnType<typeof createChatAdminClient>>,
  accountId: string,
  allowed: Record<OptionalToastColumn, boolean>,
): Promise<Partial<ToastPreferences>> {
  const shape = (row?: Record<string, unknown> | null): Partial<ToastPreferences> => {
    const all = resolveToastPreferences(row);
    const out: Partial<ToastPreferences> = { mentions: all.mentions, webinar: all.webinar };
    for (const column of OPTIONAL_TOAST_COLUMNS) if (allowed[column]) out[column] = all[column];
    return out;
  };
  if (typeof db.from !== "function") return shape();
  try {
    let wanted = OPTIONAL_TOAST_COLUMNS.filter((column) => allowed[column] && Date.now() >= toastColumnMissingUntil[column]);
    // At most one read more per missing column, and only until it is remembered as missing.
    for (let attempt = 0; attempt <= OPTIONAL_TOAST_COLUMNS.length; attempt++) {
      const query = db.from("chat_toast_preferences");
      if (!query || typeof query.select !== "function") return shape();
      const { data, error } = await query
        .select(["mentions", "webinar", ...wanted].join(","))
        .eq("account_id", accountId)
        .maybeSingle();
      if (!error) return shape(data && typeof data === "object" ? (data as unknown as Record<string, unknown>) : null);
      if (!wanted.length) return shape();
      const err = error as { code?: string; message?: string };
      const named = wanted.filter((column) => new RegExp(`\\b${column}\\b`, "i").test(err.message ?? ""));
      if (err.code !== "42703" && !named.length) return shape();
      const missing = named.length ? named : wanted;
      for (const column of missing) toastColumnMissingUntil[column] = Date.now() + 60_000;
      wanted = wanted.filter((column) => !missing.includes(column));
    }
    return shape();
  } catch {
    return shape();
  }
}

export async function readActivity(req: NextRequest, auth: ChatAuthResult) {
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const rooms = allowedChatRooms(auth.access),
    now = Date.now();
  // D-212: the closed bell asks for the numbers only (`lists=0`); see lib/chatBellCounters.ts.
  const rollout = chatBellCountersRollout(process.env.CHAT_BELL_COUNTERS);
  const lists = req.nextUrl.searchParams.get("lists");
  const countersOn =
    (rollout === "all" || (rollout === "admins" && auth.access.admin)) && now >= countersMissingUntil;
  const drifting = (drifted.get(auth.user.id) ?? 0) > now;
  if (!drifting) drifted.delete(auth.user.id);
  const counters = lists === "0" && countersOn && !drifting;
  // #669: a hidden tab's read is the counters or nothing. It never runs chat_activity_inbox: when
  // the counters are not on for this account, are missing, or are in doubt (drifting), it gets a
  // 503 (the hidden tab keeps the numbers it has and waits longer before it asks again).
  const hiddenTab = activityFromHiddenTab(req.nextUrl.searchParams);
  if (hiddenTab && !counters) return json({ error: "Notifications unavailable." }, 503);
  const key = `${auth.user.id}:${rooms.join(",")}:${counters ? "counts" : "full"}`;
  const cached = recent.get(key);
  // #462: while this person's counters disagree with the inbox, every read checks again.
  if (
    !drifting &&
    activityMayUseRecent(req.nextUrl.searchParams) &&
    cached &&
    now - cached.at < OLD_WINDOW_MS
  )
    return json(cached.body);
  const db = createChatAdminClient();
  if (!db) return json({ error: "Notifications unavailable." }, 503);
  // #668: the open broadcasts in this account's rooms (and no others), for the Go Live alerts.
  // Read beside the rest; a failure only leaves `live` out.
  const liveRead = readLiveBroadcasts(db, rooms, !drifting && activityMayUseRecent(req.nextUrl.searchParams), now);
  let body: ChatActivity | null = null,
    roomUnread: Awaited<ReturnType<typeof db.rpc>> | null = null;
  if (counters) {
    const [counts, unread] = await Promise.all([
      db.rpc("chat_activity_counts", { actor: auth.user.id, rooms }),
      db.rpc("chat_room_unread", { actor: auth.user.id, rooms }),
    ]);
    if (counts.error && missingFunction(counts.error)) countersMissingUntil = Date.now() + 60_000;
    if (unread.error) return json({ error: "Notifications unavailable." }, 503);
    roomUnread = unread;
    // Any failure of the counters falls back to the inbox below, never to empty numbers.
    if (!counts.error && counts.data && typeof counts.data === "object")
      body = boundChatActivity({ ...chatBellCountsOnly(counts.data), ...unread.data } as ChatActivity);
    // #669: the counters failed just now; a hidden tab's read does not fall back to the inbox.
    else if (hiddenTab) return json({ error: "Notifications unavailable." }, 503);
  }
  if (!body) {
    const [result, unread, check, toastPreferences] = await Promise.all([
      db.rpc("chat_activity_inbox", { actor: auth.user.id, rooms }),
      roomUnread ?? db.rpc("chat_room_unread", { actor: auth.user.id, rooms }),
      // compare: every read. #462: with the counters on, a window's full read (the open bell and
      // the repair read every few minutes, `lists=1`) checks them too.
      (rollout === "compare" && now >= countersMissingUntil) || (countersOn && !roomUnread && lists === "1")
        ? db.rpc("chat_activity_counts", { actor: auth.user.id, rooms })
        : null,
      readToastPreferences(db, auth.user.id, { superstar: canAccessSuperstarShorts(auth), club: rooms.includes("club") }),
    ]);
    if (result.error || unread.error) return json({ error: "Notifications unavailable." }, 503);
    if (check?.error && missingFunction(check.error)) countersMissingUntil = Date.now() + 60_000;
    else if (check && !check.error) {
      // Numbers only, never message text; the account is a short one-way tag.
      const differs = chatBellCountDifferences(result.data, check.data);
      if (differs.length && rollout !== "compare") {
        // The counters' recent answer is the one in doubt; drop it with the rest.
        for (const cachedKey of recent.keys())
          if (cachedKey.startsWith(`${auth.user.id}:`)) recent.delete(cachedKey);
        drifted.delete(auth.user.id);
        drifted.set(auth.user.id, Date.now() + CHAT_BELL_DRIFT_MS);
        if (drifted.size > OLD_WINDOW_MAX) drifted.delete(drifted.keys().next().value!);
      } else if (!differs.length) drifted.delete(auth.user.id);
      if (differs.length || Math.random() < 0.02)
        console.info(
          `[chat-bell-counters] ${differs.length ? "mismatch" : "match"} acct=${accountTag(auth.user.id)}${
            differs.length
              ? ` fields=${differs.join(",")} inbox=${JSON.stringify(Object.fromEntries(differs.map((k) => [k, result.data?.[k]])))} counters=${JSON.stringify(Object.fromEntries(differs.map((k) => [k, check.data?.[k]])))}`
              : ""
          }`,
        );
    }
    body = boundChatActivity({ ...result.data, ...unread.data, toastPreferences });
  }
  const live = await liveRead;
  if (live) body = { ...body, live };
  recent.delete(key);
  if ((forgotten.get(auth.user.id) ?? -Infinity) < now) recent.set(key, { at: now, body });
  if (recent.size > OLD_WINDOW_MAX) recent.delete(recent.keys().next().value!);
  return json(body);
}
