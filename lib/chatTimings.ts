// CHAT-TIMING: how fast the chat feels on real phones and computers.
//
// One in five browser sessions (decided once per tab session) measures eight timings and sends
// them in one small batch when the tab hides. A batch carries only the metric name, a number,
// the room slug and "phone" or "desktop": no message text, no names, no member or message ids.
// EVENT-STREAM step 3: each timing also says whether the room's event stream was on for it
// (`s`: "on" | "off", a state of the tab, never who it is), so the stats can split by it.
// HEALTH-2026-11-02-2 sent a delivery_lag row with no `s` for a message written while the reader
// could not have seen it (tab hidden, phone locked, computer asleep): its raw age. HEALTH-2026-11-09-2
// (#392) found those raw ages were the whole of the "75-second phone delay": they measure how long the
// phone was in a pocket, not the chat. They are no longer sent; every row carries `s`, and a row
// taken just after the reader came back is marked `a: "back"` (chatTimingBack), so the stats can
// show the foreground on its own. See chatDeliverySample.
// The pieces here are pure so the sampling, batching and server validation are unit-tested;
// the browser side is components/chat/room/useChatTimings.ts.
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";

/**
 * The fifteen timings. Values are whole milliseconds, except wrong_landing which is pixels.
 *  - open_first_message: page start (navigation) to the first message row painted in the room.
 *    A prerendered page starts when it was shown; a page hidden while it opened is not timed (#490).
 *  - open_ably_connect, open_catchup (#495): why an open was slow. From the same start as the
 *    open_first_message they go with, to the realtime (Ably) connection first coming up, and to
 *    the opened room's first catch-up (chat_room_events_after) finishing. Sent only alongside a
 *    recorded open_first_message, and only if that step happened in this page's open (chatOpenPhases).
 *  - open_ably_token_start, open_ably_token, open_ably_library (#652): the parts of open_ably_connect,
 *    from the same start: the realtime token request going out, the token in hand (the server's
 *    answer, or a stored token picked up, in which case no token_start is sent), and the realtime
 *    library loaded. The rest of open_ably_connect is Ably itself (token exchange and the socket).
 *  - room_switch: the tap/key that changed rooms to the new room's first message row painted.
 *    Its stream tag is the window's (chatTimingTagIsWindow), not the new room's cursor.
 *  - send_visible: pressing Send to the server-confirmed message row painted (text-only sends).
 *  - delivery_lag: someone else's message, server created_at to its row painted here
 *    (realtime arrivals only; corrected for this device's clock offset). For a message written
 *    before the reader came back: the wait from coming back to its paint, once per return
 *    (chatDeliverySample).
 *  - delivery_lag_ably, delivery_lag_catchup, delivery_lag_postgres, delivery_lag_poll_create (#605):
 *    same sample as delivery_lag, split by which path dispatched `chat-room-event` (live Ably,
 *    event-stream catch-up, Supabase Postgres realtime, or local poll-create echo).
 *  - tap_response: a tap/click on a control to the next painted frame.
 *  - wrong_landing: how far (px) the room opened from where it meant to; 0 = right spot.
 */
export const CHAT_DELIVERY_VIAS = ["ably", "catchup", "postgres", "poll_create"] as const;
export type ChatDeliveryVia = (typeof CHAT_DELIVERY_VIAS)[number];

/** #605: per-path delivery_lag metric names, recorded alongside delivery_lag when `via` is known. */
export const CHAT_TIMING_DELIVERY_PATHS = [
  "delivery_lag_ably",
  "delivery_lag_catchup",
  "delivery_lag_postgres",
  "delivery_lag_poll_create",
] as const;
export type ChatTimingDeliveryPathMetric = (typeof CHAT_TIMING_DELIVERY_PATHS)[number];

const DELIVERY_PATH_BY_VIA: Record<ChatDeliveryVia, ChatTimingDeliveryPathMetric> = {
  ably: "delivery_lag_ably",
  catchup: "delivery_lag_catchup",
  postgres: "delivery_lag_postgres",
  poll_create: "delivery_lag_poll_create",
};

/** #605: maps a chat-room-event `via` tag to its per-path metric name, or null when missing/unknown. */
export function chatDeliveryPathMetric(via: unknown): ChatTimingDeliveryPathMetric | null {
  if (typeof via !== "string") return null;
  return Object.prototype.hasOwnProperty.call(DELIVERY_PATH_BY_VIA, via)
    ? DELIVERY_PATH_BY_VIA[via as ChatDeliveryVia]
    : null;
}

export const CHAT_TIMING_METRICS = [
  "open_first_message",
  "room_switch",
  "send_visible",
  "delivery_lag",
  "tap_response",
  "wrong_landing",
  "open_ably_connect",
  "open_catchup",
  "delivery_lag_ably",
  "delivery_lag_catchup",
  "delivery_lag_postgres",
  "delivery_lag_poll_create",
  "open_ably_token_start",
  "open_ably_token",
  "open_ably_library",
] as const;
export type ChatTimingMetric = (typeof CHAT_TIMING_METRICS)[number];
export type ChatTimingDevice = "phone" | "desktop";
export type ChatTimingStream = "on" | "off";
/** Marks a row taken just after the reader came back (chatTimingBack). */
export type ChatTimingReturn = "back";
/**
 * `s` is absent only in batches from pages loaded before #392 (older pages sent a delivery_lag raw
 * age with no tag, and pages from before the stream tag sent none at all). `a` is present only on
 * rows taken just after the reader came back.
 */
export type ChatTimingRow = { m: ChatTimingMetric; v: number; r: ChatRoom; s?: ChatTimingStream; a?: ChatTimingReturn };
export type ChatTimingBatch = { device: ChatTimingDevice; rows: ChatTimingRow[] };

/** Anything above these is a stalled tab or a replay, not a timing; it is dropped. */
export const CHAT_TIMING_MAX: Record<ChatTimingMetric, number> = {
  open_first_message: 120_000,
  room_switch: 60_000,
  send_visible: 60_000,
  delivery_lag: 120_000,
  tap_response: 10_000,
  wrong_landing: 100_000,
  open_ably_connect: 120_000,
  open_catchup: 120_000,
  delivery_lag_ably: 120_000,
  delivery_lag_catchup: 120_000,
  delivery_lag_postgres: 120_000,
  delivery_lag_poll_create: 120_000,
  open_ably_token_start: 120_000,
  open_ably_token: 120_000,
  open_ably_library: 120_000,
};

export const CHAT_TIMING_SAMPLE_RATE = 0.2;
export const CHAT_TIMING_SAMPLE_KEY = "longboard-chat-timings-v1";
/** Per-metric cap per batch (reservoir sampled, so a long session isn't biased to its start). */
export const CHAT_TIMING_PER_METRIC = 10;
/**
 * Rows per batch: record_chat_timings stores nothing from a batch of more than 60. A page sends at
 * most one open and its five breakdown rows, so a full batch (10 of each other metric) is 56.
 */
export const CHAT_TIMING_MAX_ROWS = 60;
/** Bytes; a full batch is about 2.5 KB. */
export const CHAT_TIMING_MAX_BODY = 8_192;
export const CHAT_TIMING_ENDPOINT = "/api/chat/timings";

const ROOMS = new Set<string>(CHAT_ROOMS.map((room) => room.slug));
const METRICS = new Set<string>(CHAT_TIMING_METRICS);

type SampleStore = Pick<Storage, "getItem" | "setItem">;

/**
 * Decides once per tab session whether it records timings. The choice is kept in
 * sessionStorage so reloads keep it; without storage it is decided once per page.
 */
export function decideChatTimingSample(
  store: SampleStore | null,
  random: () => number = Math.random,
): boolean {
  try {
    const kept = store?.getItem(CHAT_TIMING_SAMPLE_KEY);
    if (kept === "1" || kept === "0") return kept === "1";
  } catch {}
  const sampled = random() < CHAT_TIMING_SAMPLE_RATE;
  try {
    store?.setItem(CHAT_TIMING_SAMPLE_KEY, sampled ? "1" : "0");
  } catch {}
  return sampled;
}

/** Keeps at most CHAT_TIMING_PER_METRIC rows per metric until taken. */
export class ChatTimingBuffer {
  private rows = new Map<ChatTimingMetric, ChatTimingRow[]>();
  private seen = new Map<ChatTimingMetric, number>();
  constructor(private random: () => number = Math.random) {}

  add(metric: ChatTimingMetric, value: number, room: ChatRoom, stream?: ChatTimingStream, back?: boolean): boolean {
    if (!METRICS.has(metric) || !ROOMS.has(room) || !Number.isFinite(value)) return false;
    const v = Math.round(value);
    if (v < 0 || v > CHAT_TIMING_MAX[metric]) return false;
    const row: ChatTimingRow = { m: metric, v, r: room, ...(stream ? { s: stream } : {}), ...(back ? { a: "back" as const } : {}) };
    const list = this.rows.get(metric) ?? [];
    const seen = (this.seen.get(metric) ?? 0) + 1;
    this.seen.set(metric, seen);
    if (list.length < CHAT_TIMING_PER_METRIC) list.push(row);
    else {
      // Reservoir sampling: every timing of the session has the same chance to be kept.
      const slot = Math.floor(this.random() * seen);
      if (slot >= CHAT_TIMING_PER_METRIC) return false;
      list[slot] = row;
    }
    this.rows.set(metric, list);
    return true;
  }

  get size() {
    let size = 0;
    for (const list of this.rows.values()) size += list.length;
    return size;
  }

  /** Returns everything buffered and empties the buffer (a batch is never sent twice). */
  take(): ChatTimingRow[] {
    const rows = [...this.rows.values()].flat();
    this.rows.clear();
    this.seen.clear();
    return rows;
  }
}

export function encodeChatTimingBatch(device: ChatTimingDevice, rows: ChatTimingRow[], random: () => number = Math.random): string | null {
  if (!rows.length) return null;
  // #605: the per-path delivery rows go last, so the row cap drops them before any other timing,
  // and they are shuffled first so the ones kept are a fair sample of every path's deliveries.
  const path = new Set<string>(CHAT_TIMING_DELIVERY_PATHS);
  const paths = rows.filter((r) => path.has(r.m));
  for (let i = paths.length - 1; i > 0; i--) {
    const j = Math.floor(random() * (i + 1));
    [paths[i], paths[j]] = [paths[j], paths[i]];
  }
  const ordered = [...rows.filter((r) => !path.has(r.m)), ...paths];
  return JSON.stringify({ device, rows: ordered.slice(0, CHAT_TIMING_MAX_ROWS) });
}

/**
 * Server-side check of a posted batch. Strict: an unknown key, room or device, a value out of
 * range or too many rows rejects the whole batch. A row whose metric name this server does not
 * know (a newer page's timing) is dropped and the rest are kept (#495); a batch left with no rows
 * is null. Text of any kind cannot get through: every string stored is one of the fixed names above.
 */
export function parseChatTimingBatch(text: string): ChatTimingBatch | null {
  if (text.length > CHAT_TIMING_MAX_BODY) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null;
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) return null;
  const { device, rows, ...rest } = body as Record<string, unknown>;
  if (Object.keys(rest).length) return null;
  if (device !== "phone" && device !== "desktop") return null;
  if (!Array.isArray(rows) || rows.length < 1 || rows.length > CHAT_TIMING_MAX_ROWS) return null;
  const counts = new Map<string, number>();
  const parsed: ChatTimingRow[] = [];
  for (const row of rows) {
    if (!row || typeof row !== "object" || Array.isArray(row)) return null;
    const { m, v, r, s, a, ...extra } = row as Record<string, unknown>;
    if (typeof m === "string" && !METRICS.has(m)) continue;
    if (Object.keys(extra).length) return null;
    if (s !== undefined && s !== "on" && s !== "off") return null;
    if (a !== undefined && a !== "back") return null;
    if (typeof m !== "string" || !METRICS.has(m)) return null;
    if (typeof r !== "string" || !ROOMS.has(r)) return null;
    const metric = m as ChatTimingMetric;
    if (typeof v !== "number" || !Number.isInteger(v) || v < 0 || v > CHAT_TIMING_MAX[metric]) return null;
    const count = (counts.get(m) ?? 0) + 1;
    if (count > CHAT_TIMING_PER_METRIC) return null;
    counts.set(m, count);
    parsed.push({ m: metric, v, r: r as ChatRoom, ...(s ? { s: s as ChatTimingStream } : {}), ...(a ? { a: "back" as const } : {}) });
  }
  return parsed.length ? { device, rows: parsed } : null;
}

/**
 * Fixed-window limit per caller key (per server instance). A sampled session sends one batch
 * per tab hide, so 12 batches in 10 minutes is far above normal use.
 */
export class ChatTimingRateLimit {
  private hits = new Map<string, { start: number; count: number }>();
  constructor(
    private limit = 12,
    private windowMs = 10 * 60_000,
    private maxKeys = 5_000,
  ) {}
  allow(key: string, now = Date.now()): boolean {
    const hit = this.hits.get(key);
    if (!hit || now - hit.start >= this.windowMs) {
      if (this.hits.size >= this.maxKeys) {
        for (const [k, h] of this.hits) if (now - h.start >= this.windowMs) this.hits.delete(k);
        if (this.hits.size >= this.maxKeys) this.hits.clear();
      }
      this.hits.set(key, { start: now, count: 1 });
      return true;
    }
    if (hit.count >= this.limit) return false;
    hit.count++;
    return true;
  }
}

/**
 * Clock offset from one round trip: server time minus this device's time, assuming the server
 * read its clock half way through. Rejected when the round trip is too slow to trust.
 */
export function chatClockOffset(sentAt: number, receivedAt: number, serverNow: number, maxRoundTrip = 1500) {
  const roundTrip = receivedAt - sentAt;
  if (!Number.isFinite(serverNow) || !(roundTrip >= 0) || roundTrip > maxRoundTrip) return null;
  return { offset: serverNow - (sentAt + receivedAt) / 2, error: roundTrip / 2 };
}

/** Lag from a server timestamp to now, in server time. Null when the clock can't support it. */
export function chatDeliveryLag(createdAt: string, deviceNow: number, clock: { offset: number; error: number } | null) {
  if (!clock) return null;
  const created = Date.parse(createdAt);
  if (!Number.isFinite(created)) return null;
  const lag = deviceNow + clock.offset - created;
  // Slightly negative is within the offset's error; much more negative means a bad offset.
  if (lag < -(clock.error + 50)) return null;
  return Math.max(0, lag);
}

/**
 * One message's delivery, split by whether the reader could have seen it when it was written.
 * `lag` is its age when painted. `waited` is null for a message written while the reader was here;
 * for one written before `backAt` (the moment the tab came back or the computer woke) it is the
 * time from coming back to the paint, the only part of `lag` the chat could have shortened.
 * #558: when `caughtUp` is true (a row read through an event-stream catch-up rather than a live
 * row event), a plain foreground lag (`waited === null`) is not recorded — only a return wait is.
 */
export function chatDeliverySample(
  createdAt: string,
  deviceNow: number,
  clock: { offset: number; error: number } | null,
  backAt: number,
  caughtUp = false,
): { lag: number; waited: number | null } | null {
  const lag = chatDeliveryLag(createdAt, deviceNow, clock);
  if (lag === null || !clock) return null;
  const writtenAt = Date.parse(createdAt) - clock.offset;
  const waited = writtenAt < backAt ? Math.max(0, deviceNow - backAt) : null;
  if (caughtUp && waited === null) return null;
  return { lag, waited };
}

export type ChatArrivalRow = {
  id?: string;
  room_slug?: string;
  created_at?: string;
  member_id?: string | null;
  guest_id?: string | null;
  bot_slug?: string | null;
  reply_to_id?: string | null;
  removed?: boolean;
  deleted_at?: string | null;
};

/**
 * #558: whether an incoming `chat-room-event` row should be timed for `delivery_lag`.
 * Applied identically to stream-on and stream-off arrivals so both measure the same thing:
 * skips non-inserts, other rooms, replies, removed/deleted rows, own posts, bot/cron posts
 * (`bot_slug`: their timestamps are not the chat's), rows already painted on screen when the
 * event fires, and rows already counted in this room.
 */
export function chatArrivalShouldTime({
  eventType,
  row,
  room,
  ownMemberId,
  alreadyPainted,
  alreadyCounted,
}: {
  eventType: string | undefined;
  row: ChatArrivalRow | undefined;
  room: ChatRoom;
  ownMemberId: string | null | undefined;
  alreadyPainted: boolean;
  alreadyCounted: boolean;
}): boolean {
  if (eventType !== "INSERT" || !row?.id || !row.created_at || row.room_slug !== room) return false;
  if (row.reply_to_id || row.removed || row.deleted_at || row.bot_slug) return false;
  if (ownMemberId && (row.member_id === ownMemberId || row.guest_id === ownMemberId)) return false;
  if (alreadyPainted || alreadyCounted) return false;
  return true;
}

/**
 * How long after the reader comes back (tab shown, page restored from the back/forward cache,
 * frozen page resumed, computer or phone woken) a timing is marked `a: "back"`: the realtime
 * connection may still be reconnecting and catching up then, which is not the steady foreground.
 */
export const CHAT_TIMING_RETURN_SETTLE_MS = 10_000;

/**
 * Whether a timing is marked `a: "back"`: taken within CHAT_TIMING_RETURN_SETTLE_MS of the last
 * return (`returnedAt`, device ms; -Infinity before any), or the wait for a message written while
 * the reader was away (`awayMessage`, chatDeliverySample's `waited` is not null).
 */
export function chatTimingBack(now: number, returnedAt: number, awayMessage = false) {
  return awayMessage || (now >= returnedAt && now - returnedAt < CHAT_TIMING_RETURN_SETTLE_MS);
}

/**
 * #490: where a page open's timing starts. open_first_message counts from the page's start, but
 * a page Chrome prerendered (an address-bar guess, a link it expected) started long before the
 * reader asked for it: its real start is the navigation's `activationStart` (0 for a page that
 * was not prerendered, and in browsers without it).
 */
export function chatPageOpenStart(activationStart: unknown) {
  return typeof activationStart === "number" && Number.isFinite(activationStart) && activationStart > 0
    ? activationStart
    : 0;
}

/**
 * #490: the last moment (page ms) the browser itself recorded this page as hidden, from its
 * "visibility-state" entries (the first one is the page's state when it started), or -1. The
 * recorder only hears visibility changes once the chat code has loaded, so without this a page
 * that was hidden while it loaded (opened in a background tab, or the reader switched away and
 * back) counted that time as the open. Browsers without these entries give none: -1.
 */
export function chatLastHiddenAt(entries: ReadonlyArray<{ name: string; startTime: number }>) {
  let last = -1;
  for (const entry of entries)
    if (entry.name === "hidden" && Number.isFinite(entry.startTime) && entry.startTime > last)
      last = entry.startTime;
  return last;
}

/** #495 / #652: the steps of a page open sent alongside its open_first_message. */
export const CHAT_TIMING_OPEN_PHASES = [
  "open_ably_connect",
  "open_catchup",
  "open_ably_token_start",
  "open_ably_token",
  "open_ably_library",
] as const;
export type ChatTimingOpenPhase = (typeof CHAT_TIMING_OPEN_PHASES)[number];
/** #652: the parts of the realtime connection's first start in a page load (see chatOpenMarks). */
export type ChatAblyStage = "tokenStart" | "token" | "library";
/**
 * #495: when (page ms, performance.now()) this page load's realtime connection first came up, and
 * when each room's first catch-up finished. #652: and when its token request went out, its token was
 * in hand and the realtime library had loaded. Absent: it has not happened (yet).
 */
export type ChatOpenMarks = {
  ably?: number;
  catchUp: Partial<Record<ChatRoom, number>>;
  ablyStages?: Partial<Record<ChatAblyStage, number>>;
};

/**
 * #495: the breakdown rows due for a recorded page open (`start`: chatPageOpenStart, `room`: the
 * room opened), each at most once (`sent`). Called when the open is recorded and again whenever a
 * step happens after it. Same skip rule as the open (#490): nothing once the page has been hidden
 * since `start` (`lastHiddenAt`, page ms, -1 if never). A step that has not happened gets no row
 * (no zero placeholder), nor one that happened before the page was shown (a prerendered page that
 * connected early) or after the longest open worth keeping.
 */
export function chatOpenPhases(
  open: { start: number; room: ChatRoom },
  marks: ChatOpenMarks,
  lastHiddenAt: number,
  sent: ReadonlySet<ChatTimingOpenPhase>,
): { metric: ChatTimingOpenPhase; value: number }[] {
  if (lastHiddenAt >= open.start) return [];
  const at: Record<ChatTimingOpenPhase, number | undefined> = {
    open_ably_connect: marks.ably,
    open_catchup: marks.catchUp[open.room],
    open_ably_token_start: marks.ablyStages?.tokenStart,
    open_ably_token: marks.ablyStages?.token,
    open_ably_library: marks.ablyStages?.library,
  };
  const due: { metric: ChatTimingOpenPhase; value: number }[] = [];
  for (const metric of CHAT_TIMING_OPEN_PHASES) {
    const mark = at[metric];
    if (sent.has(metric) || mark === undefined || !Number.isFinite(mark)) continue;
    const value = mark - open.start;
    if (value >= 0 && value <= CHAT_TIMING_MAX[metric]) due.push({ metric, value });
  }
  return due;
}

/**
 * A visible page's 5-second timer that has not run for this long means the page was frozen or the
 * device slept (phones often freeze a page without a visibilitychange). Checked by the timer itself
 * and again when a message is painted, because on thaw the socket's queued messages can run before
 * the timer's catch-up tick.
 */
export const CHAT_TIMING_WAKE_TICK_MS = 5_000;
export const CHAT_TIMING_WAKE_GAP_MS = 15_000;
export const chatTimingStalled = (now: number, lastTick: number) => now - lastTick >= CHAT_TIMING_WAKE_GAP_MS;

/**
 * A room switch is tagged by the window's stream, not the new room's cursor: a fresh cursor only
 * gets in step when its first read answers, so tagging by it marked every switch shown from the
 * device (before that answer) "off" and left only the slower ones "on".
 */
export const chatTimingTagIsWindow = (metric: ChatTimingMetric) => metric === "room_switch";

/**
 * #460: a page open's stream tag waits for the stream. The first message of a page load is painted
 * before the stream can be in step (its token, the realtime library, the connection, the channel's
 * attach and the first catch-up all come after), so tagging the open at its paint marked every open
 * "off". The open is tagged instead by whether this page load's stream came on: "on" as soon as the
 * room's cursor is in step or the window's stream is confirmed, "off" if that has not happened
 * CHAT_TIMING_OPEN_STREAM_WAIT_MS after the paint or when the batch is sent first (tab hidden).
 * The value is still the time to the first paint; only the tag waits.
 */
export const CHAT_TIMING_OPEN_STREAM_WAIT_MS = 15_000;
export const chatTimingTagWaits = (metric: ChatTimingMetric) =>
  metric === "open_first_message" || (CHAT_TIMING_OPEN_PHASES as readonly string[]).includes(metric);

/** The waiting tag: "on" once the stream is on, "off" when the wait is over or `final`, else null (still waiting). */
export function chatTimingWaitedTag(on: boolean, waitedMs: number, final = false): ChatTimingStream | null {
  if (on) return "on";
  return final || waitedMs >= CHAT_TIMING_OPEN_STREAM_WAIT_MS ? "off" : null;
}

type WaitingTiming = { metric: ChatTimingMetric; value: number; room: ChatRoom; back: boolean; since: number };

/**
 * The timings whose stream tag waits (chatTimingTagWaits). `settle` hands each one whose tag is
 * known to `add` (the buffer) and keeps the rest; `final` (the batch is being sent) ends every wait.
 * `on(room)` says whether the stream is on for that room or this window.
 */
export class ChatTimingTagWait {
  private rows: WaitingTiming[] = [];
  hold(metric: ChatTimingMetric, value: number, room: ChatRoom, back: boolean, now: number) {
    this.rows.push({ metric, value, room, back, since: now });
  }
  get size() {
    return this.rows.length;
  }
  settle(
    now: number,
    on: (room: ChatRoom) => boolean,
    add: (metric: ChatTimingMetric, value: number, room: ChatRoom, stream: ChatTimingStream, back: boolean) => void,
    final = false,
  ) {
    this.rows = this.rows.filter((row) => {
      let streamOn = false;
      try {
        streamOn = on(row.room);
      } catch {}
      const tag = chatTimingWaitedTag(streamOn, now - row.since, final);
      if (!tag) return true;
      add(row.metric, row.value, row.room, tag, row.back);
      return false;
    });
  }
}

/**
 * wrong_landing in pixels. With an anchor (the first unread message), the room opened right if
 * any part of that row is inside the list's viewport; otherwise it is the gap to the viewport.
 * Without an anchor the room should open at the newest message (bottom, 2px tolerance).
 */
export function chatLandingDistance(
  pane: { top: number; bottom: number; scrollHeight: number; scrollTop: number; clientHeight: number },
  anchorRow: { top: number; bottom: number } | null | undefined,
  hasAnchor: boolean,
): number {
  if (hasAnchor) {
    if (!anchorRow) return Math.max(1, pane.clientHeight);
    if (anchorRow.bottom > pane.top && anchorRow.top < pane.bottom) return 0;
    return Math.ceil(anchorRow.bottom <= pane.top ? pane.top - anchorRow.bottom + 1 : anchorRow.top - pane.bottom + 1);
  }
  const fromBottom = pane.scrollHeight - pane.scrollTop - pane.clientHeight;
  return fromBottom <= 2 ? 0 : Math.ceil(fromBottom);
}

/**
 * When the landing of a ready room is judged. Only once the reader can see the room's list:
 * "now" when it is on screen; "later" (when it shows) when the room is mounted under a phone's
 * room list, so the tap that opens it from the list is judged too; otherwise "never". A list
 * covered by a phone's reply panel or search is not what the reader sees: the room opened into
 * that screen, and the list's geometry there means nothing (an unread thread on a phone read as
 * thousands of px off).
 */
export function chatLandingWhen(view: { shown: boolean; covered: boolean; behindList: boolean }): "now" | "later" | "never" {
  if (view.shown) return view.covered ? "never" : "now";
  return view.behindList ? "later" : "never";
}
