// The watchdog's one run: read the saved state, read each signal, decide what (if anything) to say,
// post it once in the private Mgmt room as Booker Bot, then save the new state. If the post fails
// nothing is saved, so the next run says it; the post's id comes from what is being said, so the
// same thing is never posted twice. Rules and words: lib/opsWatchdog.ts.
import type { SupabaseClient } from "@supabase/supabase-js";
import { uuidFrom } from "@/lib/chatLongboardBot";
import { listUnmatchedPurchases } from "@/lib/members/unmatchedPurchases";
import { CALENDAR_SIGNAL, GAINERS_SIGNAL, STRIPE_SIGNAL, WATCHED_JOBS, calendarReading, cronReading, decide, gainersCheckDue, gainersReading, stripeDecision, stripeSince, watchdogMessage, type AlertRow, type CronRunRow, type Decision } from "@/lib/opsWatchdog";

export type WatchdogPost = (body: string, clientId: string) => Promise<{ status: "posted" | "duplicate" | "failed" }>;
export type WatchdogResult =
  | { status: "unavailable" }
  | { status: "quiet"; checked: string[]; unread: string[] }
  | { status: "posted" | "post_failed" | "save_failed"; checked: string[]; unread: string[]; said: string[] };

export async function runWatchdog(input: { db: SupabaseClient; now?: Date; post: WatchdogPost }): Promise<WatchdogResult> {
  const { db, post } = input;
  const now = input.now ?? new Date();
  const saved = await db.from("ops_watchdog_alerts").select("signal,status,since,last_posted_at,posts,detail");
  if (saved.error) return { status: "unavailable" };
  const state = new Map(((saved.data ?? []) as AlertRow[]).map((row) => [row.signal, row]));
  const decisions: Decision[] = [];
  const checked: string[] = [];
  const unread: string[] = [];
  const add = (decision: Decision | null) => {
    if (decision) decisions.push(decision);
  };

  // Gainers: only looked at when silence can be judged, or to notice that a problem has cleared.
  if (gainersCheckDue(now) || state.get(GAINERS_SIGNAL)?.status === "bad") {
    // Only the relay's own posts (bot_slug 'gainers', the one author ingest_chat_gainers_alert writes):
    // anything else that ever lands in the room must not look like the feed coming back.
    const latest = await db.from("longboard_chat_messages").select("created_at").eq("room_slug", "gainers").eq("bot_slug", "gainers").order("created_at", { ascending: false }).limit(1);
    if (latest.error) unread.push(GAINERS_SIGNAL);
    else {
      checked.push(GAINERS_SIGNAL);
      add(decide(state.get(GAINERS_SIGNAL), gainersReading(now, ((latest.data ?? [])[0] as { created_at?: string } | undefined)?.created_at ?? null), now));
    }
  }

  // No read: the calendar's last day is in the code.
  add(decide(state.get(CALENDAR_SIGNAL), calendarReading(now), now));

  const runs = await db.from("ops_cron_runs").select("job,last_run_at,last_status,last_ok_at");
  if (runs.error) unread.push("cron");
  else {
    checked.push("cron");
    const byJob = new Map(((runs.data ?? []) as CronRunRow[]).map((row) => [row.job, row]));
    for (const watched of WATCHED_JOBS) add(decide(state.get(`cron:${watched.job}`), cronReading(watched, byJob.get(watched.job), now), now));
  }

  try {
    add(stripeDecision(state.get(STRIPE_SIGNAL), await listUnmatchedPurchases(db, stripeSince(state.get(STRIPE_SIGNAL), now)), now));
    checked.push(STRIPE_SIGNAL);
  } catch {
    unread.push(STRIPE_SIGNAL);
  }

  if (!decisions.length) return { status: "quiet", checked, unread };
  const said = decisions.map((decision) => decision.key);
  const sent = await post(watchdogMessage(decisions), uuidFrom(`ops-watchdog:${said.join("\n")}`));
  if (sent.status === "failed") return { status: "post_failed", checked, unread, said };
  const stamp = now.toISOString();
  const write = await db.from("ops_watchdog_alerts").upsert(decisions.map((decision) => ({ ...decision.next, updated_at: stamp })), { onConflict: "signal" });
  return { status: write.error ? "save_failed" : "posted", checked, unread, said };
}
