import { validChatMember } from "./chatMemberName";
import type { ChatMember } from "./chatDirectMessages";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import { ChatReadCancelled, ChatReadTimeout, ChatReadUnavailable } from "./chatReadRecovery";
import { ChatDmSignalHealth, type ChatDmExpected, type ChatDmSignal } from "./chatRealtimeDm";
import { CHAT_STREAM_RECONCILE_MS, type ChatStreamNeed, type ChatStreamNumbered } from "./chatEventStream";
export type UpdateTopic =
  | "room"
  | "inbox"
  | "activity"
  | "features"
  | "status"
  | "history"
  | "reactions"
  /** EVENT-STREAM step 2: the room's pinned messages changed. */
  | "pins";
/** Reasons a reader re-reads after a gap in live delivery; a resumable event cursor covers them. */
const RESUME_REASONS = new Set<WatchReason>(["live", "visible", "online"]);
/** A head-only read of a room's event cursor (no `after`). */
const FRESH_HEAD = /^\/api\/chat\/events\?room=[^&]+$/;
/** Why a watch ran: diagnostics only, never an input to what is read. */
export type WatchReason = string;
/**
 * "direct": readers of DM lists and messages, pushed by either live DM path (Ably DM signals, or
 * the Postgres channel while Ably is not live). "directSignals": readers of what only the Ably DM
 * signals push (DM reactions: the Postgres channel never watched them).
 */
export type LivePath = "rooms" | "direct" | "directSignals";
type Watch = {
  load: (why: WatchReason) => Promise<unknown>;
  againWhy?: WatchReason;
  topics: UpdateTopic[];
  fast: boolean;
  reconcileMs: number;
  liveReconcileMs?: number;
  /** Which live path pushes this watch's changes: room events, or direct messages. */
  live: LivePath;
  /** EVENT-STREAM: the room whose numbered events can stand in for this reader's timer. */
  streamRoom?: string;
  /**
   * Step 3: a reader of several rooms at once (reactions on screen): the rooms it reads now. The
   * stream stands in for its timer only while every one of them is in step. Not a reason to keep
   * a cursor (the rooms' own readers do that).
   */
  streamRoomsOf?: () => readonly string[];
  /** The stream stands in only once the room's changes of this kind are numbered. */
  streamNeed?: ChatStreamNeed;
  due: number;
  running: boolean;
  again: boolean;
  run: number;
  /** The reads its latest run started before its first await (see reconcileStreamRoom). */
  reads: ReadMark[];
};
/** Where a read went: its batch once sent, its status once answered. Batch -1: it joined an older read. */
type ReadMark = { batch?: number; status?: number };
type Result = { path: string; status: number; data: unknown };
type Pending = {
  promise: Promise<Result>;
  resolve: (result: Result) => void;
  reject: (error: unknown) => void;
  mark: ReadMark;
};
export type ChatAccessUpdate = {
  accountId: string;
  rooms: ChatRoom[];
  canLinkShortScout: boolean;
  /** #546: true when the account has a ShortScout sign-in or bridged ShortScout profile (even if mastermind lapsed). */
  hasShortScoutSignIn?: boolean;
  member?: ChatMember | null;
  /** #489/#557: the member came from the server's 5-minute cache and may be that old. */
  memberCached?: boolean;
};
export type CoordinatorEnvironment = {
  fetch: typeof fetch;
  active: () => boolean;
  now: () => number;
  /**
   * This window's fixed offset into every timer cycle, 0–1 (default 0). Timers were
   * aligned to the wall clock, so every open window reloaded the bell at :00 and :30 and
   * the database fell behind (Oct 8: 84% of slow bell reads started there). A random
   * phase per window spreads windows out; one window's own watches still share a
   * boundary, so they keep landing in one batched request. The same phase also delays
   * the first reload after a background signal (see invalidateAtMost).
   */
  phase?: number;
  unauthorized?: () => void;
  access?: (value: ChatAccessUpdate) => void;
  /**
   * One batched read finished: true when the server answered it, false when it answered 5xx.
   * Not called for "signed out" or "not allowed" answers, for a cancelled read, nor when no
   * readable answer came back at all (no response, a timeout, a page put in front of the chat):
   * those may be the member's own connection, so they say nothing about the chat either way.
   * Feeds the "chat is having trouble" notice (lib/chatServiceTrouble.ts); changes nothing else.
   */
  batch?: (ok: boolean) => void;
};

/** One scheduler and batched transport per mounted, authenticated chat shell. */
export class ChatUpdateCoordinator {
  private watches = new Set<Watch>();
  private queued = new Map<string, Pending>();
  private inflight = new Map<string, Pending>();
  private controllers = new Set<AbortController>();
  private timer?: ReturnType<typeof setInterval>;
  private flushTimer?: ReturnType<typeof setTimeout>;
  private invalidationTimer?: ReturnType<typeof setTimeout>;
  private invalidated = new Set<UpdateTopic>();
  private throttled = new Map<UpdateTopic, { last: number; timer?: ReturnType<typeof setTimeout> }>();
  private healthy = false;
  // Direct messages are pushed by Ably DM signals (lib/chatRealtimeDm.ts), or by the Postgres
  // channel while those are not live. Only the signals cover DM reactions.
  private directLive = false;
  private directSignals = false;
  // Whether the DM signals can be trusted (the server says it publishes, and this window's own
  // changes come back): see ChatDmSignalHealth. Not trusted: the callers drop to the fast poll.
  private directHealthListeners = new Set<(healthy: boolean) => void>();
  private directHealth = new ChatDmSignalHealth({
    now: () => this.env.now(),
    changed: (healthy) => this.directHealthListeners.forEach((listener) => listener(healthy)),
  });
  private stopped = false;
  // EVENT-STREAM: rooms whose event cursor is in step, and who wants to know which rooms are watched.
  private streamRooms = new Map<string, ChatStreamNumbered>();
  private streamCover?: (room: string, need?: ChatStreamNeed) => boolean;
  private streamListeners = new Set<(rooms: string[]) => void>();
  // Moves on whenever anything about what the stream can be relied on for changes (see streamEra).
  private era = 0;
  // #351: the batch whose server answer read this fresh head before that batch's other reads.
  private headBatches = new Map<string, number>();
  // The watch whose load is in its synchronous part: the reads it starts now are its own.
  private loading?: Watch;
  private generation = 0;
  private batchSequence = 0;
  private accessSequence = 0;
  constructor(
    private env: CoordinatorEnvironment,
    private pollingRoom = false,
  ) {}
  start() {
    this.stopped = false;
    this.healthy = false;
    this.timer = setInterval(() => this.tick(), 1000);
    this.flush();
  }
  stop() {
    this.stopped = true;
    this.generation++;
    this.era++;
    clearInterval(this.timer);
    clearTimeout(this.flushTimer);
    clearTimeout(this.invalidationTimer);
    this.throttled.forEach((state) => clearTimeout(state.timer));
    this.throttled.clear();
    this.timer = undefined;
    this.flushTimer = undefined;
    this.invalidationTimer = undefined;
    this.controllers.forEach((c) => c.abort());
    this.controllers.clear();
    const error = new ChatReadCancelled();
    [...this.queued.values(), ...this.inflight.values()].forEach((p) => p.reject(error));
    this.queued.clear();
    this.inflight.clear();
    this.invalidated.clear();
    this.directHealth.stop();
    this.headBatches.clear();
    this.watches.forEach((w) => {
      w.run++;
      w.running = false;
      w.again = false;
    });
  }
  refreshIdentity() {
    const healthy = this.healthy;
    this.stop();
    this.start();
    this.healthy = healthy;
    this.foreground("identity");
  }
  setPollingRoom(value: boolean) {
    if (this.pollingRoom !== value) {
      this.pollingRoom = value;
      this.era++;
      this.foreground("polling");
    }
  }
  setHealthy(healthy: boolean) {
    if (this.healthy === healthy) return;
    this.healthy = healthy;
    this.era++;
    // Reconcile the gap on subscribe/reconnect or transport failure.
    this.foreground(healthy ? "live" : "offline");
  }
  /** `live`: some live DM path is up. `signals`: it is the Ably DM signals (reactions included). */
  setDirectLive(live: boolean, signals = false) {
    const changed = { direct: this.directLive !== live, directSignals: this.directSignals !== signals };
    if (!changed.direct && !changed.directSignals) return;
    this.directLive = live;
    this.directSignals = signals;
    if (!this.env.active() || this.stopped) return;
    // Reconcile the DM gap on subscribe/reconnect or channel failure.
    this.watches.forEach((w) => {
      if (w.live === "direct" && changed.direct) this.run(w, live ? "live" : "offline");
      else if (w.live === "directSignals" && changed.directSignals) this.run(w, signals ? "live" : "offline");
    });
    this.scheduleFlush();
  }
  /**
   * A live DM signal arrived (`signal`), or signals may have been missed (none): every DM reader
   * reads again, and the bell at most once per 5 s (as for room signals: the bell's read is the
   * costly one). A burst of signals makes one read of each (invalidate gathers them for 100 ms,
   * and a reader already reading runs once more after it, never once per signal). This window's
   * own "read" coming back reads nothing: the window refreshed when it marked the DM read.
   */
  directSignal(signal?: ChatDmSignal) {
    if (signal && this.directHealth.signal(signal)) return;
    this.invalidate("inbox");
    this.invalidateAtMost("activity", 5000);
  }
  /** The server answered a DM change by this window with `dmSignal`: its echo is now awaited. */
  directExpect(expected: ChatDmExpected) {
    if (this.directSignals && !this.stopped) this.directHealth.expect(expected);
  }
  /** The window's DM signal channel is not live: nothing is awaited, nothing counts as missed. */
  directHealthReset() {
    this.directHealth.reset();
  }
  signalsLive() { return this.directSignals; }
  directHealthy() {
    return this.directHealth.healthy;
  }
  onDirectHealth(listener: (healthy: boolean) => void) {
    this.directHealthListeners.add(listener);
    return () => {
      this.directHealthListeners.delete(listener);
    };
  }
  /**
   * EVENT-STREAM: the room's numbered events are (or are no longer) in step, so its history
   * reader may relax to CHAT_STREAM_RECONCILE_MS (or must go back to its own timer).
   */
  setStreamRoom(room: string, inStep: boolean, numbered: boolean | Partial<ChatStreamNumbered> = false) {
    const next: ChatStreamNumbered =
      typeof numbered === "boolean"
        ? { pins: numbered, reactions: false, state: false }
        : { pins: !!numbered.pins, reactions: !!numbered.reactions, state: !!numbered.state };
    const current = this.streamRooms.get(room);
    if (
      !!current === inStep &&
      (!inStep ||
        (current?.pins === next.pins &&
          current?.reactions === next.reactions &&
          current?.state === next.state))
    )
      return;
    this.era++;
    if (inStep) this.streamRooms.set(room, next);
    else this.streamRooms.delete(room);
    this.watches.forEach((w) => {
      if ((w.streamRoom === room || w.streamRoomsOf) && !w.running) w.due = this.nextDue(w);
    });
  }
  /**
   * EVENT-STREAM step 2: whether a room's event cursor will catch up whatever a reconnect or a
   * tab coming back may have missed. Those readers then skip the "re-read everything" run; the
   * catch-up delivers the changed rows (or asks for a full read when it cannot).
   */
  setStreamCover(cover: ((room: string, need?: ChatStreamNeed) => boolean) | undefined) {
    this.streamCover = cover;
    this.era++;
  }
  /**
   * A number that moves whenever what the stream can be relied on for changes: a room enters or
   * leaves step (or what is numbered in it changes), the live connection or room polling
   * changes, the stream itself is replaced, the coordinator stops. A reader that keeps an answer
   * instead of reading again (the reactions already known for a message) may do so only while
   * this number is the one it saw when it got the answer: then no room left step in between.
   */
  streamEra() {
    return this.era;
  }
  /** The rooms a stream-aware reader reads now (none: not stream-aware, or nothing to read). */
  private roomsOf(w: Watch): readonly string[] {
    return w.streamRoom ? [w.streamRoom] : (w.streamRoomsOf?.() ?? []);
  }
  private covered(w: Watch, why: WatchReason) {
    const rooms = this.roomsOf(w);
    return (
      RESUME_REASONS.has(why) &&
      rooms.length > 0 &&
      rooms.every((room) => this.streamCovers(room, w.streamNeed))
    );
  }
  /**
   * Step 3: whether the room's cursor will catch up whatever a reconnect or a tab coming back
   * missed (with `need`, of that kind of change), for readers that handle those moments themselves.
   */
  streamCovers(room: string, need?: ChatStreamNeed) {
    return this.healthy && !this.pollingRoom && !!this.streamCover?.(room, need);
  }
  /** The room's numbered events are in step and live (its stream-aware readers rely on them). */
  streamInStep(room: string) {
    return this.streamUsable() && this.streamRooms.has(room);
  }
  /** Live events are flowing and rooms are not being polled, so numbered events can be relied on. */
  streamUsable() {
    return this.healthy && !this.pollingRoom;
  }
  /**
   * #351: repair a room after its cursor's sync: every matching reader reads once more, except a
   * reader of this room whose read already runs after the fresh head on the server, since that read
   * is the "full read after this snapshot" the cursor needs (docs/chat-event-stream.md section 12).
   * That is a read sent in the head's own batch (the route reads a fresh head first, and says so)
   * or one not sent yet. A read that failed, joined an older read, went in another batch or is not
   * known to this coordinator (reactions and polls do not read through it) does not count, and
   * `fresh` false (an incomplete catch-up) repairs everything.
   */
  reconcileStreamRoom(room: string, topics: UpdateTopic[], fresh: boolean) {
    const path = `/api/chat/events?room=${room}`;
    const batch = fresh ? this.headBatches.get(path) : undefined;
    this.headBatches.delete(path);
    if (batch === undefined) return this.invalidate(...topics);
    const covered = (w: Watch) =>
      w.streamRoom === room &&
      w.reads.length > 0 &&
      w.reads.every(
        (read) =>
          read.batch === undefined ||
          (read.batch === batch && read.status !== undefined && read.status >= 200 && read.status < 300),
      );
    this.watches.forEach((w) => {
      if (w.topics.some((topic) => topics.includes(topic)) && !covered(w)) this.run(w, "signal:stream-sync");
    });
  }
  /**
   * Run one reader now (deduplicated like a signal), e.g. when a live row concerns only it.
   * Says whether it did: nothing runs while the tab is hidden or offline, or for a reader not watched.
   */
  refresh(load: Watch["load"], why: WatchReason = "refresh"): boolean {
    if (!this.env.active() || this.stopped) return false;
    let ran = false;
    for (const w of this.watches)
      if (w.load === load) {
        this.run(w, why);
        ran = true;
      }
    this.scheduleFlush();
    return ran;
  }
  /** Rooms with a mounted stream-aware reader. */
  streamRoomsWatched(): string[] {
    return [...new Set([...this.watches].flatMap((w) => (w.streamRoom ? [w.streamRoom] : [])))];
  }
  onStreamRooms(listener: (rooms: string[]) => void) {
    this.streamListeners.add(listener);
    return () => {
      this.streamListeners.delete(listener);
    };
  }
  private streamRoomsChanged() {
    const rooms = this.streamRoomsWatched();
    this.streamListeners.forEach((listener) => listener(rooms));
  }
  foreground(why: WatchReason = "foreground") {
    if (!this.env.active() || this.stopped) return;
    this.watches.forEach((w) => {
      // The room's cursor catches up instead; only re-time the reader (it may still be on the
      // 2-second offline cadence).
      if (this.covered(w, why)) {
        if (!w.running) w.due = this.nextDue(w);
      } else this.run(w, why);
    });
    this.scheduleFlush();
  }
  private nextDue(w: Watch) {
    const interval = this.interval(w),
      offset = (this.env.phase ?? 0) * interval;
    return (Math.floor((this.env.now() - offset) / interval) + 1) * interval + offset;
  }
  private interval(w: Watch) {
    // The room's numbered events are in step: they deliver every change, and a gap is caught
    // up from the cursor, so the full read only confirms (Ably up, no room polling).
    const rooms = this.roomsOf(w);
    if (
      rooms.length &&
      this.healthy &&
      !this.pollingRoom &&
      rooms.every((room) => {
        const stream = this.streamRooms.get(room);
        return !!stream && (!w.streamNeed || stream[w.streamNeed]);
      })
    )
      return CHAT_STREAM_RECONCILE_MS;
    // A live connection pushes changes, so optional reconciles can relax.
    if (
      w.liveReconcileMs &&
      (w.live === "direct" ? this.directLive : w.live === "directSignals" ? this.directSignals : this.healthy && !this.pollingRoom)
    )
      return w.liveReconcileMs;
    return w.fast &&
      (!this.healthy || (this.pollingRoom && (w.topics.includes("room") || w.topics.includes("history"))))
      ? 2000
      : w.reconcileMs;
  }
  private tick() {
    if (!this.env.active() || this.stopped) return;
    this.watches.forEach((w) => {
      if (!w.running && w.due <= this.env.now()) this.run(w, "timer");
    });
  }
  watch(
    load: (why: WatchReason) => Promise<unknown>,
    topics: UpdateTopic[],
    fast = false,
    reconcileMs = 10000,
    liveReconcileMs?: number,
    live: LivePath = "rooms",
    streamRoom?: string | (() => readonly string[]),
    streamNeed?: ChatStreamNeed,
  ) {
    const w: Watch = {
      load,
      topics,
      fast,
      reconcileMs,
      liveReconcileMs,
      live,
      ...(typeof streamRoom === "function" ? { streamRoomsOf: streamRoom } : { streamRoom }),
      streamNeed,
      due: 0,
      running: false,
      again: false,
      run: 0,
      reads: [],
    };
    this.watches.add(w);
    if (w.streamRoom) this.streamRoomsChanged();
    this.run(w, "start");
    return () => {
      this.watches.delete(w);
      if (w.streamRoom) this.streamRoomsChanged();
    };
  }
  private run(w: Watch, why: WatchReason) {
    if (this.stopped || !this.env.active() || !this.watches.has(w)) return;
    if (w.running) {
      w.again = true;
      w.againWhy = why;
      return;
    }
    w.running = true;
    w.due = this.nextDue(w);
    const generation = this.generation,
      run = ++w.run;
    void Promise.resolve()
      .then(() => {
        w.reads = [];
        this.loading = w;
        try {
          return w.load(why);
        } finally {
          this.loading = undefined;
        }
      })
      .catch(() => {
        /* Consumers present their own errors. */
      })
      .finally(() => {
        if (run !== w.run) return;
        w.running = false;
        // A slow request must not create an endless immediate catch-up loop.
        w.due = this.nextDue(w);
        if (generation !== this.generation) return;
        if (w.again) {
          w.again = false;
          this.run(w, `again:${w.againWhy ?? ""}`);
        }
      });
  }
  invalidate(...topics: UpdateTopic[]) {
    if (this.stopped) return;
    topics.forEach((topic) => this.invalidated.add(topic));
    if (this.invalidationTimer) return;
    this.invalidationTimer = setTimeout(() => {
      this.invalidationTimer = undefined;
      const topics = this.invalidated;
      this.invalidated = new Set();
      const why = `signal:${[...topics].sort().join("+")}`;
      this.watches.forEach((w) => {
        if (w.topics.some((t) => topics.has(t))) this.run(w, why);
      });
    }, 100);
  }
  /**
   * Invalidate at most once per `gapMs` for this topic, with one trailing run so the
   * last event in a burst is never lost. For background signals such as other rooms'
   * messages; direct user actions should keep using invalidate().
   *
   * Every open window receives the same signal at the same moment, so the first run
   * waits this window's phase share of up to 3 s. Without it one message made every
   * window reload the bell in the same second (Oct 9: 85% of slow bell reads).
   */
  invalidateAtMost(topic: UpdateTopic, gapMs: number) {
    if (this.stopped) return;
    const state = this.throttled.get(topic) ?? { last: -Infinity };
    this.throttled.set(topic, state);
    if (state.timer) return;
    const spread = Math.round((this.env.phase ?? 0) * Math.min(gapMs, 3000));
    const wait = Math.max(state.last + gapMs - this.env.now(), spread);
    if (wait <= 0) {
      state.last = this.env.now();
      this.invalidate(topic);
      return;
    }
    state.timer = setTimeout(() => {
      state.timer = undefined;
      state.last = this.env.now();
      this.invalidate(topic);
    }, wait);
  }
  async read(path: string): Promise<Response> {
    if (this.stopped) throw new ChatReadCancelled();
    let pending = this.queued.get(path) ?? this.inflight.get(path);
    // Joining a read already sent gets an answer from before this reader asked.
    this.loading?.reads.push(pending && !this.queued.has(path) ? { batch: -1 } : (pending?.mark ?? {}));
    if (!pending) {
      let resolve!: Pending["resolve"], reject!: Pending["reject"];
      const promise = new Promise<Result>((yes, no) => {
        resolve = yes;
        reject = no;
      });
      pending = { promise, resolve, reject, mark: this.loading?.reads.at(-1) ?? {} };
      this.queued.set(path, pending);
      this.scheduleFlush();
    }
    const result = await pending.promise;
    return new Response(JSON.stringify(result.data), {
      status: result.status,
      headers: { "Content-Type": "application/json" },
    });
  }
  private scheduleFlush() {
    if (this.flushTimer || this.stopped) return;
    this.flushTimer = setTimeout(() => {
      this.flushTimer = undefined;
      this.flush();
    }, 20);
  }
  private flush() {
    if (this.stopped || !this.env.active() || !this.queued.size) return;
    const batch: Array<[string, Pending]> = [];
    // Quad panes can carry long known-ID lists. Stay within the endpoint's body
    // budget as well as its eight-resource limit, then flush the remainder.
    for (const entry of this.queued.entries()) {
      const paths = [...batch.map(([path]) => path), entry[0]];
      if (batch.length && new TextEncoder().encode(JSON.stringify({ paths })).byteLength > 32768) break;
      batch.push(entry);
      if (batch.length === 8) break;
    }
    const generation = this.generation;
    const sequence = ++this.batchSequence;
    batch.forEach(([path, p]) => {
      this.queued.delete(path);
      this.inflight.set(path, p);
      p.mark.batch = sequence;
    });
    if (this.queued.size) this.scheduleFlush();
    const controller = new AbortController();
    this.controllers.add(controller);
    // Bound hung requests so reconnection cannot be held hostage indefinitely.
    let timedOut = false;
    // true: answered. false: 5xx. null: an answer that is not ours to count (401, 403, 429). undefined: none.
    let answered: boolean | null | undefined;
    const timeout = setTimeout(() => {
      timedOut = true;
      console.info("[chat-updates] batch-timeout");
      controller.abort();
    }, 15000);
    void this.env
      .fetch("/api/chat/updates", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ paths: batch.map(([path]) => path) }),
        cache: "no-store",
        signal: controller.signal,
      })
      .then(async (response) => {
        if (this.stopped || generation !== this.generation) return;
        answered = response.ok ? true : response.status >= 500 ? false : null;
        if (response.status === 401 || response.status === 403) this.env.unauthorized?.();
        const body = await response.json();
        if (this.stopped || generation !== this.generation) return;
        // Whether the server publishes DM signals at all (absent from older servers: unchanged).
        if (response.ok && typeof body.dmLive === "boolean") this.directHealth.server(body.dmLive);
        // Old servers may omit access. Ignore malformed, late, or cancelled data.
        const access = body.access;
        if (
          response.ok &&
          sequence > this.accessSequence &&
          access &&
          typeof access.accountId === "string" &&
          typeof access.canLinkShortScout === "boolean" &&
          Array.isArray(access.rooms) &&
          access.rooms.every((r: unknown) => CHAT_ROOMS.some((room) => room.slug === r))
        ) {
          this.accessSequence = sequence;
          const { member, memberCached, hasShortScoutSignIn, ...safe } = access;
          this.env.access?.({
            ...safe,
            ...(typeof hasShortScoutSignIn === "boolean" ? { hasShortScoutSignIn } : {}),
            ...(member === null || validChatMember(member)
              ? { member, ...(memberCached === true ? { memberCached: true } : {}) }
              : {}),
          });
        }
        for (const [path, p] of batch) {
          const result: Result | undefined = response.ok
            ? body.results?.find((r: Result) => r.path === path)
            : { path, status: response.status, data: body };
          if (result) p.mark.status = result.status;
          if (result?.status === 200 && response.ok && body.headsFirst === true && FRESH_HEAD.test(path))
            this.headBatches.set(path, sequence);
          if (result) p.resolve(result);
          else p.reject(new Error("Incomplete chat update."));
        }
      })
      .catch(() => {
        // An "ok" answer that could not be read is not the chat's (a Wi-Fi sign-in page, say). No
        // answer at all stays uncounted too; a 5xx whose body could not be read is still a 5xx.
        if (answered === true) answered = null;
        batch.forEach(([, p]) =>
          p.reject(
            this.stopped || generation !== this.generation
              ? new ChatReadCancelled()
              : timedOut
                ? new ChatReadTimeout()
                : new ChatReadUnavailable(),
          ),
        );
      })
      .finally(() => {
        clearTimeout(timeout);
        if (typeof answered === "boolean" && !this.stopped && generation === this.generation)
          this.env.batch?.(answered);
        this.controllers.delete(controller);
        batch.forEach(([path, p]) => {
          if (this.inflight.get(path) === p) this.inflight.delete(path);
        });
      });
  }
}
