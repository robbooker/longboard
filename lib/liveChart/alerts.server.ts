import { createChatAdminClient } from "@/lib/chatAdmin";
import { drainChatPushJobs } from "@/lib/chatPush";
import { chatDmSignalChannel } from "@/lib/chatRealtimeDm";
import { chatRealtimePublisher } from "@/lib/chatRealtimePublish";
import { tradingHours } from "./bars";
import { checkPrice, type Armed, type Tick } from "./alerts";
import { snapshots } from "./quotes.server";

export const table = "chat_chart_alerts";
export type Db = NonNullable<ReturnType<typeof createChatAdminClient>>;

export async function claim(db: Db, row: Armed, firedPrice: number, now: number) {
  const { data, error } = await db.from(table).update({ fired_at: new Date(now).toISOString(), fired_price: firedPrice })
    .eq("id", row.id).is("fired_at", null).eq("armed_at", row.armed_at).select("id");
  if (error) throw error;
  return !!data?.length;
}

/** A slow or silent signal holds up nobody's prices. The member's own next read finds the alert as well. */
const TELL_MS = 3000;
const SEND_MS = 20000;
const telling = new Set<Promise<unknown>>();
function tellMember(member: string, id: string) {
  const sent = Promise.resolve(chatRealtimePublisher()?.channels.get(chatDmSignalChannel(member)).publish("chart-alert", { id })).catch(() => console.info("[chart-alerts] not told"));
  const done = Promise.race([sent, new Promise((resolve) => setTimeout(resolve, TELL_MS))]).finally(() => telling.delete(done));
  telling.add(done);
}

let sending: Promise<void> | undefined, more = false;
/** One push run at a time here: when fifty alerts fire together they share it. One asking late gets another pass. */
function sendWaiting() {
  more = true;
  sending ??= (async () => {
    try {
      while (more) {
        more = false;
        await drainChatPushJobs();
      }
    } finally {
      sending = undefined;
    }
  })();
  return sending;
}

// Start independently of realtime and the polling loop. Only the winning claim gets here.
function queuePush(db: Db, row: Armed, now: number) {
  const queued = (async () => {
    const { error } = await db.rpc("queue_chat_chart_push", {
      actor: row.account_id, p_alert: row.id, p_armed: row.armed_at,
      p_fired: new Date(now).toISOString(), p_symbol: row.symbol, p_price: row.price,
    }).abortSignal(AbortSignal.timeout(TELL_MS));
    if (error) throw error;
    // A price alert is worth little a minute late, so it is sent now. Whatever this misses waits for the push worker.
    await Promise.race([sendWaiting(), new Promise((resolve) => setTimeout(resolve, SEND_MS))]);
  })().catch(() => console.info("[chart-alerts] push not queued")).finally(() => telling.delete(queued));
  telling.add(queued);
}

async function inspect(db: Db, row: Armed, tick: Tick) {
  const now = Date.now(), { side, firedPrice } = checkPrice(row, tick, now);
  if (firedPrice) {
    if (!await claim(db, row, firedPrice, now)) return;
    queuePush(db, row, now);
    const { data, error } = await db.from("longboard_chat_members").select("id").eq("user_id", row.account_id).maybeSingle();
    if (error) throw error;
    if (data) tellMember(data.id, row.id);
  } else if (side && !row.side) {
    const { error } = await db.from(table).update({ side }).eq("id", row.id).eq("armed_at", row.armed_at).is("side", null).is("fired_at", null);
    if (error) throw error;
  }
}

async function look(db: Db) {
  const rows: Armed[] = [];
  for (;;) {
    let query = db.from(table).select("id,account_id,symbol,price,side,armed_at").is("fired_at", null).order("id").limit(500);
    if (rows.length) query = query.gt("id", rows[rows.length - 1].id);
    const { data, error } = await query;
    if (error || !data) throw error;
    rows.push(...data.map((row) => ({ ...row, price: Number(row.price) })));
    if (data.length < 500) break;
  }
  if (!rows.length) return false;
  const symbols = [...new Set(rows.map((row) => row.symbol))];
  const batches = [];
  for (let i = 0; i < symbols.length; i += 250) batches.push(snapshots(symbols.slice(i, i + 250)));
  const prices = new Map((await Promise.all(batches)).flat().map((tick) => [tick.ticker, tick]));
  await Promise.all(rows.map((row) => inspect(db, row, prices.get(row.symbol) ?? {})));
  return true;
}

/** Its routes may run 90 seconds: the last look has time to finish and to tell. */
export async function watchAlerts(until = Date.now() + 57000) {
  try {
    await watch(until);
  } finally {
    await Promise.allSettled(telling);
  }
}
async function watch(until: number) {
  while (Date.now() < until && tradingHours(Date.now())) {
    const next = Date.now() + 2000;
    try {
      const db = createChatAdminClient();
      if (!db || !await look(db)) return;
    } catch (error) {
      const status = error instanceof Error ? error.message : "";
      console.info("[chart-alerts]", /^\d{3}$/.test(status) ? status : "failed");
    }
    await new Promise((resolve) => setTimeout(resolve, Math.min(next, until) - Date.now()));
  }
}
