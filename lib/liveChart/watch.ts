"use client";
import { addPrice, addRows, easternDay, fromRow, inOldShares, reconcile, tradingHours, withDaily, withStudies, type BarRow, type Candle, type DayClose, type FeedMessage, type Frame, type History, type Minutes, type Today } from "./bars";

const PATH = "/api/chat/live-chart";
/** Finished minutes are read again this often: it corrects the ones built from prices, and keeps the chart going without the stream. */
const REFRESH_MS = 60_000;
const READ_LIMIT_MS = 20_000;
/** The server ends a stream after 280 seconds. The next one is opened before that, so no price is missed. */
const RENEW_MS = 265_000;
/** The stream sends something every 10 seconds. */
const DEAD_MS = 25_000;
const REOPEN_MS = 3_000;
/** A page out of sight this long stops listening until it is looked at again. */
const HIDDEN_MS = 60_000;
/** No price for this long is said, with the time of the last one (a halt looks like this). */
const QUIET_MS = 30_000;
/** A stream that has just opened gets this long to bring its first price. */
const SETTLE_MS = 8_000;

export type Chart = { history: Omit<History, "candles" | "frame" | "days">; /** The candle length being drawn. */ frame: Frame; past: Candle[]; minutes: Minutes; /** The closes behind the daily 200 SMA, once the 4-hour chart was asked for. */ days: DayClose[] };
/** "live" only while prices are really arriving. `at` is in the minute of the last price. */
export type Status = { state: "closed" | "connecting" | "reconnecting" | "quiet" | "live"; at: number | null };
type Handlers = {
  /** "price": only the newest candle changed. "bars": any of them may have. */
  draw: (chart: Chart, change: "price" | "bars") => void;
  status: (status: Status) => void;
  failed: () => void;
};

export type Watch = {
  /** Draw another candle length. The one on show stays until its bars are here; seen once, it comes back at once. */
  show: (frame: Frame) => void;
  stop: () => void;
  /** The time by the server's clock. */
  time: () => number;
};

/** Load a stock's chart and keep it live until it is stopped. */
export function watchChart(symbol: string, first: Frame, on: Handlers): Watch {
  const of = `symbol=${encodeURIComponent(symbol)}`;
  let chart: Chart | null = null;
  let frame = first;
  /** Today's chart has the days before it once for each candle length that was looked at. */
  const pasts = new Map<Frame, Candle[]>();
  let closes: DayClose[] = [];
  // Prices that arrive while the bars are still loading are kept.
  let minutes: Minutes = new Map();
  let source: EventSource | null = null;
  let next: EventSource | null = null;
  let stopped = false;
  let reading: AbortController | null = null;
  let hidden: ReturnType<typeof setTimeout> | undefined;
  let reopen: ReturnType<typeof setTimeout> | undefined;
  // Times on this device's running clock, which a wrong time of day does not touch.
  const tick = () => performance.now();
  let opened = 0, heard = 0, upSince: number | null = null, priced: number | null = null;
  let wasLive = false;
  /** The server's clock: its last answer plus the time since. */
  let clock: { server: number; here: number } | null = null;
  const serverNow = () => (clock ? clock.server + tick() - clock.here : Date.now());
  let at: number | null = null;
  let lastPrice = 0;
  /** Minutes that finished while a read was under way: they are newer than its answer. */
  let meanwhile: BarRow[] = [];

  function tell() {
    if (stopped) return;
    const fresh = priced !== null && tick() - priced < QUIET_MS;
    const up = upSince !== null && chart !== null;
    if (up && fresh) wasLive = true;
    const state = !tradingHours(serverNow()) ? "closed"
      : !up ? (wasLive ? "reconnecting" : "connecting")
      : fresh ? "live"
      : priced === null && tick() - upSince! < SETTLE_MS ? (wasLive ? "reconnecting" : "connecting")
      : "quiet";
    on.status({ state, at });
  }

  async function read() {
    if (reading || stopped) return;
    const request = (reading = new AbortController());
    meanwhile = [];
    const limit = setTimeout(() => request.abort(), READ_LIMIT_MS);
    const get = async <T,>(path: string): Promise<T> => {
      const r = await fetch(path, { cache: "no-store", signal: request.signal });
      if (!r.ok) throw new Error(String(r.status));
      const body = (await r.json()) as T;
      if (stopped || reading !== request) throw new Error("stopped");
      return body;
    };
    try {
      let today: Today | null = chart && pasts.has(frame) ? await get<Today>(`${PATH}?${of}&part=today`) : null;
      // A new day: the chart waits for its own bars and pivot rather than mix two days.
      // So does the morning of a split, once the days before are in the new shares.
      if (chart && today && (today.day !== chart.history.day || inOldShares(pasts.get(frame), today))) {
        chart = null;
        pasts.clear();
      }
      if (!chart || !pasts.has(frame)) {
        const { candles, frame: length, days, ...history } = await get<History>(`${PATH}?${of}&frame=${frame}`);
        if (chart && history.day !== chart.history.day) pasts.clear();
        for (const [length, past] of [...pasts]) if (inOldShares(past, history)) pasts.delete(length);
        // On a new day yesterday's minutes are among the past candles; what came since stays.
        minutes = new Map([...minutes].filter(([t]) => easternDay(t) === easternDay(history.now)));
        const before = withStudies(candles.map(fromRow));
        if (days) closes = days;
        pasts.set(length, days ? withDaily(before, days) : before);
        // Someone may have gone back to the chart before while this one was on its way.
        const past = pasts.get(frame);
        chart = past ? { history, frame, past, minutes, days: closes } : null;
        if (!chart) throw new Error("another day");
        today = history;
      }
      clock = { server: today!.now, here: tick() };
      reconcile(minutes, today!);
      addRows(minutes, meanwhile, Infinity);
      for (const bar of minutes.values()) at = Math.max(at ?? 0, bar.t);
      try {
        on.draw(chart, "bars");
      } catch (error) {
        // Not a failed read: a fault in the drawing is said out loud, as it is when a price draws.
        reportError(error);
      }
      tell();
    } catch {
      if (!stopped && reading === request && !pasts.has(frame)) on.failed();
    } finally {
      clearTimeout(limit);
      if (reading === request) reading = null;
    }
  }

  function hear(message: FeedMessage) {
    if (message.type === "feed") {
      const back = message.up && upSince === null;
      upSince = message.up ? (upSince ?? tick()) : null;
      if (!message.up) priced = null;
      // Minutes may have finished while nothing was heard.
      if (back && chart) void read();
    } else if (message.type === "price") {
      // Two streams overlap for a moment when one follows the other: an older price is old news.
      if (message.t < lastPrice) return;
      lastPrice = message.t;
      addPrice(minutes, message.t, message.price);
      if (serverNow() - message.t < QUIET_MS) priced = tick();
      at = Math.max(at ?? 0, message.t);
      if (chart) on.draw(chart, "price");
    } else {
      meanwhile.push(message.bar);
      addRows(minutes, [message.bar], Infinity);
      if (chart) on.draw(chart, "bars");
    }
    tell();
  }

  function shut() {
    clearTimeout(reopen);
    source?.close();
    next?.close();
    source = next = null;
    upSince = priced = null;
    tell();
  }
  /** Open a stream. One already open is kept until the new one has prices coming. */
  function open() {
    next?.close();
    const stream = (next = new EventSource(`${PATH}/stream?${of}`));
    opened = tick();
    if (!source) heard = opened;
    // Only the stream in use can say that it is alive.
    const sound = () => { if (!source || source === stream) heard = tick(); };
    stream.addEventListener("beat", sound);
    stream.onmessage = (event) => {
      sound();
      const message = JSON.parse(event.data) as FeedMessage;
      if (next === stream) {
        if (source && !(message.type === "feed" && message.up)) return;
        source?.close();
        source = stream;
        next = null;
        sound();
      }
      hear(message);
    };
    stream.onerror = () => {
      stream.close();
      if (next === stream && source) {
        // The old one still works: keep it, and try again soon.
        next = null;
        opened = tick() - RENEW_MS + REOPEN_MS;
      } else if (next === stream || source === stream) {
        shut();
        reopen = setTimeout(open, REOPEN_MS);
      }
    };
  }

  const seen = () => {
    clearTimeout(hidden);
    if (document.hidden) hidden = setTimeout(shut, HIDDEN_MS);
    else if (!source && !next) {
      clearTimeout(reopen);
      void read();
      open();
    }
  };
  const refresh = setInterval(() => { if (!document.hidden) void read(); }, REFRESH_MS);
  const second = setInterval(() => {
    if (source || next) {
      if (tick() - heard > DEAD_MS) {
        shut();
        open();
      } else if (source && !next && tick() - opened > RENEW_MS) open();
    }
    tell();
  }, 1_000);
  // The bars have not loaded yet, or the new day's have not: do not wait a whole minute.
  const missing = setInterval(() => { if (!pasts.has(frame) && !document.hidden) void read(); }, 5_000);
  document.addEventListener("visibilitychange", seen);
  if (!document.hidden) seen();

  function show(next: Frame) {
    if (next === frame) return;
    frame = next;
    // A read for the one before is not waited for: what is needed now is asked for at once.
    if (!pasts.has(frame)) {
      reading?.abort();
      reading = null;
      if (!document.hidden) void read();
    } else if (chart) {
      chart = { ...chart, frame, past: pasts.get(frame)! };
      on.draw(chart, "bars");
    }
  }

  function stop() {
    stopped = true;
    document.removeEventListener("visibilitychange", seen);
    for (const timer of [refresh, second, missing]) clearInterval(timer);
    clearTimeout(hidden);
    clearTimeout(reopen);
    reading?.abort();
    source?.close();
    next?.close();
  }
  return { time: serverNow, show, stop };
}
