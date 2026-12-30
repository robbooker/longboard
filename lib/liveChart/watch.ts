"use client";
import { addPrice, addRows, fromRow, withStudies, type Candle, type FeedMessage, type History, type Minutes, type Today } from "./bars";

const PATH = "/api/chat/live-chart";
/** Finished minutes are read again this often: it corrects the ones built from prices, and keeps the chart going without the stream. */
const REFRESH_MS = 60_000;
/** The stream sends something every 10 seconds. */
const DEAD_MS = 25_000;
const REOPEN_MS = 5_000;
/** A page out of sight this long stops listening until it is looked at again. */
const HIDDEN_MS = 60_000;

export type Chart = { history: History; past: Candle[]; minutes: Minutes };
/** Prices are arriving (or could be); `at` is the server's time of the last one. */
export type Feed = { up: boolean; at: number | null };
type Handlers = {
  /** "price": only the newest candle changed. "bars": any of them may have. */
  draw: (chart: Chart, change: "price" | "bars") => void;
  feed: (feed: Feed) => void;
  failed: () => void;
};

/** Load the chart and keep it live until the returned function is called. */
export function watchChart(on: Handlers): () => void {
  let chart: Chart | null = null;
  let source: EventSource | null = null;
  let heard = 0;
  let at: number | null = null;
  let up = false;
  let stopped = false;
  let reading = false;
  let hidden: ReturnType<typeof setTimeout> | undefined;
  let reopen: ReturnType<typeof setTimeout> | undefined;
  // Prices that arrive while the bars are still loading are kept.
  let minutes: Minutes = new Map();

  const tell = () => on.feed({ up, at });
  const get = async <T,>(path: string): Promise<T> => {
    const r = await fetch(path, { cache: "no-store" });
    if (!r.ok) throw new Error(String(r.status));
    return r.json() as Promise<T>;
  };
  const latest = () => {
    for (const bar of minutes.values()) if (bar.done) at = Math.max(at ?? 0, bar.t + 59_999);
  };

  async function read() {
    if (reading) return;
    reading = true;
    try {
      let today: Today | null = chart && (await get<Today>(`${PATH}?part=today`));
      if (!chart || today?.day !== chart.history.day) {
        // The first read, or a new day: yesterday's minutes are among the past candles now.
        const history = await get<History>(PATH);
        if (chart) minutes = new Map();
        chart = { history, past: withStudies(history.candles.map(fromRow)), minutes };
        today = history;
      }
      if (stopped) return;
      addRows(minutes, today!.minutes, today!.now);
      latest();
      on.draw(chart, "bars");
      tell();
    } catch {
      if (!stopped && !chart) on.failed();
    } finally {
      reading = false;
    }
  }

  function hear(message: FeedMessage) {
    if (message.type === "feed") up = message.up;
    else if (message.type === "price") {
      addPrice(minutes, message.t, message.price);
      at = Math.max(at ?? 0, message.t);
      if (chart) on.draw(chart, "price");
    } else {
      addRows(minutes, [message.bar], Infinity);
      latest();
      if (chart) on.draw(chart, "bars");
    }
    tell();
  }

  function shut() {
    clearTimeout(reopen);
    source?.close();
    source = null;
    if (up) {
      up = false;
      tell();
    }
  }
  function open() {
    shut();
    const next = new EventSource(`${PATH}/stream`);
    source = next;
    heard = Date.now();
    const sound = () => { heard = Date.now(); };
    next.addEventListener("beat", sound);
    next.onmessage = (event) => {
      sound();
      hear(JSON.parse(event.data) as FeedMessage);
    };
    next.onerror = () => {
      // The server ends each stream after a few minutes and the browser opens the next one by
      // itself in a second, so that alone is not shown. A refused one stays closed: try again.
      if (next.readyState !== EventSource.CLOSED) return;
      shut();
      reopen = setTimeout(open, REOPEN_MS);
    };
  }
  function start() {
    void read();
    open();
  }
  const seen = () => {
    clearTimeout(hidden);
    hidden = undefined;
    if (document.hidden) hidden = setTimeout(shut, HIDDEN_MS);
    else if (!source) start();
  };
  const refresh = setInterval(() => { if (!document.hidden) void read(); }, REFRESH_MS);
  const pulse = setInterval(() => {
    if (source && Date.now() - heard > DEAD_MS) open();
    // The bars have not loaded yet: do not wait a whole minute.
    if (!chart && !document.hidden) void read();
  }, REOPEN_MS);
  document.addEventListener("visibilitychange", seen);
  if (!document.hidden) start();

  return () => {
    stopped = true;
    document.removeEventListener("visibilitychange", seen);
    clearInterval(refresh);
    clearInterval(pulse);
    clearTimeout(hidden);
    clearTimeout(reopen);
    source?.close();
  };
}
