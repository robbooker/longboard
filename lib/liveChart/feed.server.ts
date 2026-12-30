import { tradingHours, type FeedMessage } from "./bars";

// One connection to the price stream per server instance, shared by every chart on it whatever its
// stock, open only while there is one. It sends a price each second (FMV) and each finished minute (AM).
const ADDRESS = "wss://business.massive.com/stocks";
/** A stock that has a price every second, always listened to: it tells quiet stocks from a dead connection. */
const PULSE = "SPY";
const SILENCE_MS = 60_000;
const RETRY_MS = [1_000, 2_000, 5_000, 10_000, 30_000];

type Listener = (message: FeedMessage) => void;
type Event = { ev?: string; sym?: string; status?: string; fmv?: number; t?: number; s?: number; o?: number; h?: number; l?: number; c?: number; v?: number };

/** Who is listening, by stock. */
const listeners = new Map<string, Set<Listener>>();
let socket: WebSocket | null = null;
/** Signed in: stocks can be asked for. */
let ready = false;
let up = false;
let tries = 0;
let heard = 0;
let retry: ReturnType<typeof setTimeout> | undefined;
let watch: ReturnType<typeof setInterval> | undefined;

const send = (message: FeedMessage, to = [...listeners.values()]) => to.forEach((set) => set.forEach((listener) => listener(message)));
const ask = (action: "subscribe" | "unsubscribe", names: string[]) => names.length && socket?.send(JSON.stringify({ action, params: names.join(",") }));
const names = (symbol: string) => [`FMV.${symbol}`, `AM.${symbol}`];
const setUp = (next: boolean) => {
  if (up !== next) send({ type: "feed", up: (up = next) });
};
const number = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);

/** Nanoseconds or milliseconds, as milliseconds. */
const millis = (t: number) => (t > 1e15 ? Math.floor(t / 1e6) : t);

function read(event: Event, ws: WebSocket) {
  if (event.ev === "status") {
    if (event.status === "connected") ws.send(JSON.stringify({ action: "auth", params: process.env.POLYGON_API_KEY }));
    else if (event.status === "auth_success") {
      ready = true;
      ask("subscribe", [...new Set([...[...listeners.keys()].flatMap(names), `FMV.${PULSE}`])]);
    } else if (event.status === "success") {
      tries = 0;
      setUp(true);
    } else {
      // Refused: the status word only, never the message or what was sent.
      console.error("live_chart_feed_refused", event.status);
      ws.close();
    }
    return;
  }
  const to = listeners.get(event.sym ?? "");
  if (!to) return;
  if (event.ev === "FMV" && number(event.fmv) && number(event.t)) send({ type: "price", t: millis(event.t), price: event.fmv }, [to]);
  else if (event.ev === "AM" && [event.s, event.o, event.h, event.l, event.c].every(number))
    send({ type: "minute", bar: [event.s!, event.o!, event.h!, event.l!, event.c!, number(event.v) ? event.v : 0] }, [to]);
}

function connect() {
  clearTimeout(retry);
  const ws = new WebSocket(ADDRESS);
  socket = ws;
  heard = Date.now();
  ws.onmessage = ({ data }) => {
    if (socket !== ws) return;
    heard = Date.now();
    let events: unknown;
    try {
      events = JSON.parse(String(data));
    } catch {
      return;
    }
    if (Array.isArray(events)) events.forEach((event: Event) => read(event, ws));
  };
  ws.onerror = () => ws.close();
  ws.onclose = () => lost(ws);
}

function lost(ws: WebSocket) {
  if (socket !== ws) return;
  socket = null;
  ready = false;
  setUp(false);
  if (listeners.size) retry = setTimeout(connect, RETRY_MS[Math.min(tries++, RETRY_MS.length - 1)]);
}

function check() {
  // A dead connection may never close by itself. Outside trading hours silence is normal.
  const ws = socket;
  if (!ws || Date.now() - heard < SILENCE_MS || !tradingHours(Date.now())) return;
  lost(ws);
  ws.close();
}

/** Hear every message about one stock until the returned function is called. */
export function subscribe(symbol: string, listener: Listener): () => void {
  const others = listeners.get(symbol);
  const set = others ?? new Set<Listener>();
  set.add(listener);
  listeners.set(symbol, set);
  if (!others && ready) ask("subscribe", names(symbol));
  listener({ type: "feed", up });
  if (!watch) {
    watch = setInterval(check, 10_000);
    connect();
  }
  return () => {
    if (!set.delete(listener) || set.size) return;
    listeners.delete(symbol);
    if (listeners.size) {
      if (ready) ask("unsubscribe", names(symbol).filter((name) => name !== `FMV.${PULSE}`));
      return;
    }
    // At once: a server with nothing left to do may be paused before any timer runs.
    clearTimeout(retry);
    clearInterval(watch);
    watch = undefined;
    const ws = socket;
    socket = null;
    ready = up = false;
    tries = 0;
    ws?.close();
  };
}
