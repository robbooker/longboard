"use client";
// CHAT-TIMING browser side. Only 1 in 5 tab sessions gets a recorder; for the others every
// export here returns after one null check and no listener is ever installed.
// See lib/chatTimings.ts for what each timing measures.
import { useEffect, useRef, useState, type RefObject } from "react";
import {
  CHAT_TIMING_ENDPOINT,
  CHAT_TIMING_MAX,
  CHAT_TIMING_WAKE_TICK_MS,
  ChatTimingBuffer,
  ChatTimingTagWait,
  chatArrivalShouldTime,
  chatClockOffset,
  chatDeliveryPathMetric,
  chatDeliverySample,
  chatLandingDistance,
  chatLastHiddenAt,
  chatPageOpenStart,
  chatLandingWhen,
  chatOpenPhases,
  chatTimingBack,
  chatTimingStalled,
  chatTimingTagIsWindow,
  chatTimingTagWaits,
  decideChatTimingSample,
  encodeChatTimingBatch,
  type ChatAblyStage,
  type ChatArrivalRow,
  type ChatDeliveryVia,
  type ChatOpenMarks,
  type ChatTimingDeliveryPathMetric,
  type ChatTimingMetric,
  type ChatTimingOpenPhase,
} from "@/lib/chatTimings";
import { CHAT_PHONE_QUERY } from "@/lib/chatPhoneNav";
import { chatPaneVisible } from "@/lib/chatScrollFollow";
import type { ChatRoom } from "@/lib/publicChat";

/** How long after the room is ready the landing is checked (the scroll owner settles first). */
const LANDING_SETTLE_MS = 600;
/** How often the landing check looks again while it waits, and how long it waits for the server's landing spot. */
const LANDING_POLL_MS = 100,
  LANDING_WAIT_MS = 10_000;
/** How often a timing whose stream tag waits (the page open, #460) looks at the stream again. */
const TAG_POLL_MS = 250;
/** A room change counts as a switch only if it follows a tap/key/back within this time. */
const SWITCH_INPUT_MS = 2000;
const INTERACTIVE = 'button,a[href],[role="button"],[role="tab"],[role="menuitem"],[role="option"],summary,label,select,input,textarea';

/** #490: the browser's own record of when this page was hidden (before the recorder existed too). */
function lastHiddenBeforeRecorder() {
  try {
    return chatLastHiddenAt(performance.getEntriesByType("visibility-state"));
  } catch {
    return -1;
  }
}

/** #490: when the reader asked for this page (a prerendered page: when it was shown). */
function pageOpenStart() {
  try {
    const entry = performance.getEntriesByType("navigation")[0] as { activationStart?: number } | undefined;
    return chatPageOpenStart(entry?.activationStart);
  } catch {
    return 0;
  }
}

function loadedAsChatPage() {
  try {
    const entry = performance.getEntriesByType("navigation")[0];
    return !!entry && new URL(entry.name).pathname.startsWith("/chat");
  } catch {
    return false;
  }
}

/** Runs after the next frame has been painted (rAF, then a task after that frame). */
function afterNextPaint(callback: () => void) {
  requestAnimationFrame(() => setTimeout(callback, 0));
}

/**
 * EVENT-STREAM step 3: whether a room's numbered events are in step (set by useAblyRoomEvents).
 * No probe (no realtime connection, or the stream killed for the session) means "off".
 */
let streamProbe: ((room: ChatRoom) => boolean) | undefined;
/** Whether this window's stream is running at all, whichever room is asked about. */
let windowStreamProbe: (() => boolean) | undefined;
export function setChatTimingStreamProbe(probe: (room: ChatRoom) => boolean, windowProbe?: () => boolean) {
  streamProbe = probe;
  windowStreamProbe = windowProbe;
  return () => {
    if (streamProbe !== probe) return;
    streamProbe = undefined;
    windowStreamProbe = undefined;
  };
}

/**
 * #495: when this page load's realtime connection first came up and each room's first catch-up
 * finished (page ms). Kept from the start of the page (also before the sampling is decided, since
 * the connection can come up before the chat page renders); only a sampled page sends them.
 */
const openMarks: ChatOpenMarks = { catchUp: {} };

class ChatTimingRecorder {
  buffer = new ChatTimingBuffer();
  // #490: also a hidden spell before the chat code loaded (a page opened in a background tab),
  // which the visibilitychange listener below cannot have heard.
  lastHiddenAt = Math.max(document.visibilityState === "hidden" ? performance.now() : -1, lastHiddenBeforeRecorder());
  lastInputAt = -Infinity;
  /** The first room mount is the page open: timed only if this document was loaded as a chat page. */
  firstOpen: "time" | "skip" | "done" = loadedAsChatPage() ? "time" : "skip";
  room: ChatRoom | null = null;
  root: HTMLElement | null = null;
  clock: { offset: number; error: number } | null = null;
  private clockAsked = false;
  sends = new Map<string, number>();
  /** Device time the reader last came back: the page opening, the tab showing, the computer waking. */
  backAt = Date.now();
  /** Device time of the last return from the background (not the page opening); -Infinity before one. */
  returnedAt = -Infinity;
  /** The return whose wait has been recorded (one per return: a burst shares one catch-up). */
  waitedFor = -1;
  private lastTick = Date.now();

  constructor() {
    document.addEventListener("visibilitychange", () => {
      if (document.visibilityState !== "hidden") return this.cameBack(Date.now());
      this.lastHiddenAt = performance.now();
      this.flush();
    });
    // #392: a page restored from the back/forward cache, or a frozen page resumed, is a return too
    // (phones do both without always sending visibilitychange).
    window.addEventListener("pageshow", (event) => {
      if ((event as PageTransitionEvent).persisted) this.cameBack(Date.now());
    });
    document.addEventListener("resume", () => this.cameBack(Date.now()));
    setInterval(() => this.checkWake(Date.now()), CHAT_TIMING_WAKE_TICK_MS);
    window.addEventListener("pagehide", () => this.flush());
    const input = (event: Event) => {
      if (event.timeStamp > 0) this.lastInputAt = event.timeStamp;
    };
    window.addEventListener("keydown", input, { capture: true, passive: true });
    window.addEventListener("popstate", input);
    window.addEventListener(
      "click",
      (event) => {
        input(event);
        this.tap(event);
      },
      { capture: true, passive: true },
    );
  }

  /** The reader is back from the background (tab shown, page restored or resumed, device woken). */
  cameBack(now: number) {
    this.backAt = this.returnedAt = this.lastTick = now;
  }

  /** A visible page whose timer stalled was frozen or asleep: treat its thaw as a return. */
  checkWake(now: number) {
    if (!document.hidden && chatTimingStalled(now, this.lastTick)) this.cameBack(now);
    this.lastTick = now;
  }

  /**
   * Buffers one timing. Every row says whether the room's event stream is on right now, and is
   * marked "back" when taken just after a return or for a message written while away (#392).
   * The page open's tag waits for the stream to come on (chatTimingTagWaits, #460).
   */
  add(metric: ChatTimingMetric, value: number, room: ChatRoom, awayMessage = false) {
    const back = chatTimingBack(Date.now(), this.returnedAt, awayMessage);
    if (chatTimingTagWaits(metric)) return this.addWhenTagged(metric, value, room, back);
    let on = false;
    try {
      on = chatTimingTagIsWindow(metric) ? !!windowStreamProbe?.() : !!streamProbe?.(room);
    } catch {}
    this.buffer.add(metric, value, room, on ? "on" : "off", back);
  }

  /** Timings whose stream tag waits for the stream to come on (the page open, #460). */
  private waiting = new ChatTimingTagWait();
  private waitTimer: ReturnType<typeof setTimeout> | undefined;

  private addWhenTagged(metric: ChatTimingMetric, value: number, room: ChatRoom, back: boolean) {
    this.waiting.hold(metric, value, room, back, performance.now());
    this.settleWaiting(false);
  }

  /** Buffers each waiting timing whose tag is known; `final` (the batch is being sent) ends every wait. */
  settleWaiting(final: boolean) {
    clearTimeout(this.waitTimer);
    this.waitTimer = undefined;
    this.waiting.settle(
      performance.now(),
      (room) => !!streamProbe?.(room) || !!windowStreamProbe?.(),
      (metric, value, room, stream, back) => this.buffer.add(metric, value, room, stream, back),
      final,
    );
    if (this.waiting.size) this.waitTimer = setTimeout(() => this.settleWaiting(false), TAG_POLL_MS);
  }

  /**
   * One message delivered: see chatDeliverySample. A message written while the reader was here is
   * its lag (never for a caught-up row, #558); one written while away records only the wait from
   * coming back to its paint (once per return: a burst shares one catch-up). Its raw age (how long
   * the phone was locked) is not a delivery time and is not sent (#392).
   * #605: when `via` identifies the dispatch path, also records the matching `delivery_lag_*` row
   * with the exact same value, room, stream tag and back tag.
   */
  delivered(createdAt: string, room: ChatRoom, caughtUp = false, via?: unknown) {
    const now = Date.now();
    this.checkWake(now);
    const sample = chatDeliverySample(createdAt, now, this.clock, this.backAt, caughtUp);
    if (!sample) return;
    const pathMetric = chatDeliveryPathMetric(via);
    if (sample.waited === null) {
      this.recordDelivery(sample.lag, room, false, pathMetric, now);
      return;
    }
    if (this.waitedFor === this.backAt) return;
    this.waitedFor = this.backAt;
    this.recordDelivery(sample.waited, room, true, pathMetric, now);
  }

  private recordDelivery(
    value: number,
    room: ChatRoom,
    awayMessage: boolean,
    pathMetric: ChatTimingDeliveryPathMetric | null,
    now: number,
  ) {
    const back = chatTimingBack(now, this.returnedAt, awayMessage);
    let on = false;
    try {
      on = !!streamProbe?.(room);
    } catch {}
    const stream = on ? "on" : "off";
    this.buffer.add("delivery_lag", value, room, stream, back);
    if (pathMetric) this.buffer.add(pathMetric, value, room, stream, back);
  }

  /** Records `now - start` after the next paint, unless the tab was hidden in between. */
  measure(metric: ChatTimingMetric, start: number, room: ChatRoom, ready?: () => boolean, tries = 10) {
    afterNextPaint(() => {
      if (document.hidden || this.lastHiddenAt >= start) return;
      if (ready && !ready()) {
        if (tries > 0) this.measure(metric, start, room, ready, tries - 1);
        return;
      }
      const value = performance.now() - start;
      this.add(metric, value, room);
      if (metric === "open_first_message" && value <= CHAT_TIMING_MAX.open_first_message) this.opened(start, room);
    });
  }

  /** #495: the recorded page open, whose breakdown rows go with it (each once). */
  private open: { start: number; room: ChatRoom; back: boolean; sent: Set<ChatTimingOpenPhase> } | null = null;

  private opened(start: number, room: ChatRoom) {
    this.open = { start, room, back: chatTimingBack(Date.now(), this.returnedAt), sent: new Set() };
    this.openPhases();
  }

  /**
   * #495: buffers the open's breakdown rows that are due: the steps that happened before its first
   * message was painted when it is recorded, and each later one as it happens. Same rules as the
   * open: nothing once the page has been hidden since it started.
   */
  openPhases() {
    const open = this.open;
    if (!open || document.hidden) return;
    for (const { metric, value } of chatOpenPhases(open, openMarks, this.lastHiddenAt, open.sent)) {
      open.sent.add(metric);
      this.addWhenTagged(metric, value, open.room, open.back);
    }
  }

  private tap(event: MouseEvent) {
    const target = event.target;
    if (!this.room || !this.root || !(target instanceof Element) || !(event.timeStamp > 0)) return;
    if (!this.root.contains(target) || !target.closest(INTERACTIVE)) return;
    this.measure("tap_response", event.timeStamp, this.room);
  }

  /** One server-time read per sampled session, for delivery_lag. No retry if it fails. */
  askClock() {
    if (this.clockAsked) return;
    this.clockAsked = true;
    const sentAt = Date.now();
    void fetch(CHAT_TIMING_ENDPOINT, { cache: "no-store" })
      .then((response) => (response.ok ? response.json() : null))
      .then((body) => {
        const receivedAt = Date.now();
        if (body && typeof body.now === "number") this.clock = chatClockOffset(sentAt, receivedAt, body.now);
      })
      .catch(() => undefined);
  }

  flush() {
    this.settleWaiting(true);
    const rows = this.buffer.take();
    let phone = false;
    try {
      phone = window.matchMedia(CHAT_PHONE_QUERY).matches;
    } catch {}
    const body = encodeChatTimingBatch(phone ? "phone" : "desktop", rows);
    if (!body) return;
    try {
      // text/plain keeps the beacon a simple request; the server parses and checks it strictly.
      const blob = new Blob([body], { type: "text/plain;charset=UTF-8" });
      if (typeof navigator.sendBeacon === "function") navigator.sendBeacon(CHAT_TIMING_ENDPOINT, blob);
      else void fetch(CHAT_TIMING_ENDPOINT, { method: "POST", body: blob, keepalive: true }).catch(() => undefined);
    } catch {}
    // Never retried: a lost batch is just fewer samples.
  }
}

let recorder: ChatTimingRecorder | null | undefined;
function chatTimingRecorder(): ChatTimingRecorder | null {
  if (recorder !== undefined) return recorder;
  if (typeof window === "undefined") return null;
  let store: Storage | null = null;
  try {
    store = window.sessionStorage;
  } catch {}
  recorder = decideChatTimingSample(store) ? new ChatTimingRecorder() : null;
  return recorder;
}

/** #495: call when the realtime connection comes up (only the first time in a page load counts). */
export function chatTimingRealtimeConnected() {
  if (recorder === null || openMarks.ably !== undefined) return;
  openMarks.ably = performance.now();
  recorder?.openPhases();
}

/**
 * #652: call for each part of the realtime connection's first start in this page load: its token
 * request going out, the token in hand, the realtime library loaded. `at` (page ms) when it happened
 * earlier than the call (the page's early token request). Only the first mark of each part counts.
 */
export function chatTimingRealtimeStage(stage: ChatAblyStage, at = performance.now()) {
  if (recorder === null || openMarks.ably !== undefined) return;
  const stages = (openMarks.ablyStages ??= {});
  if (stages[stage] !== undefined || !Number.isFinite(at)) return;
  stages[stage] = at;
  recorder?.openPhases();
}

/** #495: call when a room's catch-up has finished and its stream is in step (the first time counts). */
export function chatTimingCatchUpDone(room: ChatRoom) {
  if (recorder === null || openMarks.catchUp[room] !== undefined) return;
  openMarks.catchUp[room] = performance.now();
  recorder?.openPhases();
}

const rowPainted = (id: string) => () => !!document.getElementById(`chat-message-${id}`);

/** Call when Send is pressed for a text-only room message. */
export function chatTimingSendStart(clientId: string | undefined, pressedAt: number) {
  const rec = recorder;
  if (!rec || !clientId || !(pressedAt > 0)) return;
  if (rec.sends.size >= 20) rec.sends.clear();
  rec.sends.set(clientId, pressedAt);
}

/** Call once the server-confirmed message has been merged into the list. */
export function chatTimingSendShown(clientId: string | undefined, messageId: string, room: ChatRoom) {
  const rec = recorder;
  if (!rec || !clientId) return;
  const start = rec.sends.get(clientId);
  if (start === undefined) return;
  rec.sends.delete(clientId);
  rec.measure("send_visible", start, room, rowPainted(messageId));
}

type RoomEventDetail = {
  eventType?: string;
  caughtUp?: boolean;
  via?: ChatDeliveryVia;
  new?: ChatArrivalRow;
};

/**
 * Room-level timings for one mounted room (PublicChatContent is keyed by room, so a mount is a
 * room open). `listRef` is the scrolling message list, `rootRef` the chat page.
 */
export function useChatTimings({
  enabled,
  room,
  memberId,
  rootRef,
  listRef,
  openingReady,
  hasMessages,
  shown,
  covered,
  behindList,
  openingAnchor,
  openingPending,
  openingCancelled,
}: {
  enabled: boolean;
  room: ChatRoom;
  memberId: string | null | undefined;
  rootRef: RefObject<HTMLElement | null>;
  listRef: RefObject<HTMLElement | null>;
  openingReady: boolean;
  hasMessages: boolean;
  /** The conversation is on screen (not under the phone's room list or a DM). */
  shown: boolean;
  /** A phone's reply panel or search covers the room's list (the room is still the conversation). */
  covered: boolean;
  /** The room is mounted under the phone's room list, waiting to be opened from it. */
  behindList: boolean;
  openingAnchor: RefObject<string | null>;
  /** True until the server's landing spot is known (a room kept on the device is ready before). */
  openingPending: RefObject<boolean>;
  openingCancelled: RefObject<boolean>;
}) {
  const [rec] = useState(() => (enabled ? chatTimingRecorder() : null));
  const pending = useRef<{ metric: ChatTimingMetric; start: number | null; deepLink: boolean } | null>(null);
  const live = useRef({ memberId, shown, covered });
  live.current = { memberId, shown, covered };
  /** Stops the landing check under way (it outlives re-renders, not the room). */
  const judging = useRef<(() => void) | null>(null);
  useEffect(() => () => judging.current?.(), []);

  useEffect(() => {
    if (!rec) return;
    const first = rec.firstOpen;
    rec.firstOpen = "done";
    const now = performance.now();
    const deepLink =
      window.location.hash.startsWith("#chat-message-") || new URL(window.location.href).searchParams.has("thread");
    pending.current =
      first !== "done"
        ? { metric: "open_first_message", start: first === "time" ? pageOpenStart() : null, deepLink }
        : { metric: "room_switch", start: now - rec.lastInputAt <= SWITCH_INPUT_MS ? rec.lastInputAt : null, deepLink };
    rec.room = room;
    rec.root = rootRef.current;
    rec.askClock();
    // The same message can arrive twice (Ably and Postgres, or live and a catch-up): the first counts.
    const counted = new Set<string>();
    const arrived = (event: Event) => {
      const detail = (event as CustomEvent<RoomEventDetail>).detail;
      const row = detail?.new;
      if (document.hidden || !live.current.shown || !row?.id || !row.created_at) return;
      const id = row.id,
        createdAt = row.created_at;
      if (
        !chatArrivalShouldTime({
          eventType: detail?.eventType,
          row,
          room,
          ownMemberId: live.current.memberId,
          alreadyPainted: rowPainted(id)(),
          alreadyCounted: counted.has(id),
        })
      )
        return;
      if (counted.size >= 500) counted.clear();
      counted.add(id);
      const caughtUp = !!detail?.caughtUp,
        via = detail?.via,
        start = performance.now();
      const check = rowPainted(id);
      const wait = (tries: number) =>
        afterNextPaint(() => {
          if (document.hidden || rec.lastHiddenAt >= start) return;
          if (!check()) {
            if (tries > 0) wait(tries - 1);
            return;
          }
          rec.delivered(createdAt, room, caughtUp, via);
        });
      wait(10);
    };
    window.addEventListener("chat-room-event", arrived);
    return () => {
      window.removeEventListener("chat-room-event", arrived);
      if (rec.room === room) rec.room = null;
    };
  }, [rec, room, rootRef]);

  useEffect(() => {
    const open = pending.current;
    if (!rec || !open || !openingReady || !hasMessages) return;
    const when = chatLandingWhen({ shown, covered, behindList });
    // Under the phone's list only the landing waits for the tap that opens the room: the list
    // was on screen, so there was no open or switch to time.
    pending.current = when === "later" ? { ...open, start: null } : null;
    if (!shown) return;
    const list = listRef.current;
    if (!list) return;
    const anyRow = () => !!list.querySelector('[id^="chat-message-"]');
    if (open.start !== null) rec.measure(open.metric, open.start, room, anyRow);
    // wrong_landing: deep links and rooms the reader already moved in are not judged.
    if (when !== "now" || open.deepLink || openingCancelled.current) return;
    // The landing is judged once the server's landing spot is known (a room kept on the device
    // shows at once and may still move to an unread message or thread when it arrives) and the
    // scroll owner has had LANDING_SETTLE_MS to put it there. Started once per opening; later
    // renders don't restart or drop it, only leaving the room does.
    const readyAt = performance.now();
    let touched = false,
      knownAt: number | null = null,
      anchor: string | null = null,
      timer: ReturnType<typeof setTimeout> | undefined;
    const touch = () => (touched = true);
    const events = ["wheel", "touchstart", "pointerdown", "keydown"] as const;
    for (const name of events) list.addEventListener(name, touch, { passive: true });
    const stop = () => {
      clearTimeout(timer);
      for (const name of events) list.removeEventListener(name, touch);
      if (judging.current === stop) judging.current = null;
    };
    const check = () => {
      const now = performance.now();
      if (touched || openingCancelled.current || document.hidden || rec.lastHiddenAt >= readyAt) return stop();
      if (knownAt === null && !openingPending.current) {
        knownAt = now;
        anchor = openingAnchor.current;
      }
      if (knownAt === null ? now - readyAt < LANDING_WAIT_MS : now - knownAt < LANDING_SETTLE_MS) {
        timer = setTimeout(check, LANDING_POLL_MS);
        return;
      }
      stop();
      // Only a list the reader can see has a landing (not one hidden, covered or sliding in).
      if (knownAt === null || !list.isConnected || !live.current.shown || live.current.covered) return;
      if (!chatPaneVisible(list)) return;
      const pane = list.getBoundingClientRect();
      const row = anchor ? document.getElementById(`chat-message-${anchor}`)?.getBoundingClientRect() : null;
      const distance = chatLandingDistance(
        {
          top: pane.top,
          bottom: pane.bottom,
          scrollHeight: list.scrollHeight,
          scrollTop: list.scrollTop,
          clientHeight: list.clientHeight,
        },
        row,
        !!anchor,
      );
      rec.add("wrong_landing", distance, room);
    };
    judging.current?.();
    judging.current = stop;
    timer = setTimeout(check, LANDING_POLL_MS);
  }, [rec, openingReady, hasMessages, shown, covered, behindList, room, listRef, openingAnchor, openingPending, openingCancelled]);
}
