"use client";
import { noteChatDmSignalExpected } from "@/lib/chatRealtimeDm";
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useLayoutEffect,
  useId,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
import Image from "next/image";
import {
  CHAT_REACTIONS,
  CHAT_REACTION_EMOJI,
  CHAT_REACTION_LABELS,
  isChatReaction,
  isKnownChatReaction,
  type ChatReaction,
} from "@/lib/chatMessageReactions";
import { createPortal } from "react-dom";
import { parseChatRoom, type ChatRoom } from "@/lib/publicChat";
import {
  CHAT_REACTION_EVENT,
  type ChatReactionEventDetail,
  type RoomEventDetail,
} from "@/lib/chatRealtimeChannels";
import { ReactionKnowledge, reactionReadDelay } from "@/lib/chatReactionKnowledge";
import { useChatUpdates } from "./ChatUpdates";
import styles from "./MessageReactions.module.css";
import ReactionDetails from "./ReactionDetails";
import { TAP_CLICK_WINDOW_MS, touchTapTracker } from "@/lib/chatTouchTap";
import {
  openingGesture,
  openReactionBar,
  pointerOnReactionBar,
  pointInBox,
  REACTION_BAR_HOST,
  REACTION_BAR_LAYER,
  REACTION_BAR_OPEN,
  REACTION_OPTION,
  reactionBarShift,
  reactionBarSpot,
  reactionUnderPointer,
} from "@/lib/chatReactionBar";
// #336: "link" is a link on a shared Pages list, whose id travels as messageId. It has its own route
// (same requests and answers) and its own provider (LinkReactions.tsx).
export type ReactionTarget = (
  | { kind: "room"; room: ChatRoom }
  | { kind: "dm"; conversationId: string }
  | { kind: "link" }
) & {
  messageId: string;
};
type Emoji = ChatReaction;
export type ReactionSummary = { emoji: Emoji; count: number; mine: boolean; names: string[] };
type Summary = ReactionSummary;
export const keyOf = (target: ReactionTarget) =>
  JSON.stringify(
    target.kind === "room"
      ? [target.kind, target.room, target.messageId]
      : target.kind === "dm"
        ? [target.kind, target.conversationId, target.messageId]
        : [target.kind, "", target.messageId],
  );
const SAVE_TIMEOUT_MS = 15000;
/** Where a target's reactions are read and written. */
export const reactionsUrl = (target: { kind: ReactionTarget["kind"] }) =>
  target.kind === "link" ? "/api/chat/pages/links/reactions" : "/api/chat/message-reactions";
export async function request(body: { kind: ReactionTarget["kind"]; [key: string]: unknown }, signal?: AbortSignal) {
  const r = await fetch(reactionsUrl(body), {
    method: "POST",
    signal,
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
  });
  const data = await r.json();
  if (!r.ok)
    throw Error(
      data.error === "chat_paused"
        ? "Reactions are paused in this room."
        : "Reactions unavailable. Refresh or try again.",
    );
  // Live DMs: the server published a signal for this DM reaction; this window expects its own copy.
  noteChatDmSignalExpected(data);
  return data.messages as Record<string, Summary[]>;
}
/**
 * Summaries live outside React state: each message subscribes to its own key, so a batch read
 * re-renders the messages it changed, not every message on the page (a long DM has 1,000+).
 */
type SummaryStore = {
  get: () => Record<string, Summary[]>;
  update: (change: (current: Record<string, Summary[]>) => Record<string, Summary[]>) => void;
  subscribe: (listener: () => void) => () => void;
};
export function summaryStore(): SummaryStore {
  let rows: Record<string, Summary[]> = {};
  const listeners = new Set<() => void>();
  return {
    get: () => rows,
    update: (change) => {
      rows = change(rows);
      listeners.forEach((listener) => listener());
    },
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
const NO_SUMMARIES: Summary[] = [];
const noStore = () => () => undefined;
export const ReactionsContext = createContext<{
  store: SummaryStore;
  register: (target: ReactionTarget) => () => void;
  set: (target: ReactionTarget, emoji: Emoji, active: boolean) => Promise<void>;
} | null>(null);
/** Groups targets by room or DM into batches of at most 100 for one read request each. */
export function batches(list: Iterable<ReactionTarget>) {
  const groups = new Map<string, ReactionTarget[]>();
  for (const target of list) {
    const group =
      target.kind === "room" ? `room:${target.room}` : target.kind === "dm" ? `dm:${target.conversationId}` : "link";
    groups.set(group, [...(groups.get(group) ?? []), target]);
  }
  return [...groups.values()].flatMap((group) =>
    Array.from({ length: Math.ceil(group.length / 100) }, (_, i) => group.slice(i * 100, i * 100 + 100)),
  );
}
/** Sets one reaction. A stalled connection must not leave the buttons locked: give up and say so. */
export async function saveReaction(target: ReactionTarget, emoji: Emoji, active: boolean) {
  const controller = new AbortController();
  const stop = setTimeout(() => controller.abort(), SAVE_TIMEOUT_MS);
  try {
    return await request({ ...target, action: "set", emoji, active }, controller.signal);
  } catch (e) {
    if (controller.signal.aborted) throw Error("Reaction didn't save: the connection timed out. Try again.");
    // Safari reports a dropped connection as a bare "Load failed".
    if (e instanceof TypeError) throw Error("Reaction didn't save: no connection. Try again.");
    throw e;
  } finally {
    clearTimeout(stop);
  }
}
/**
 * One scheduler per chat shell. Messages entering the viewport are read in one small batch;
 * a full reload of what is on screen happens only on reaction signals and reconciles (DM signals
 * re-read only the DM messages on screen).
 *
 * Speed (lib/chatReactionKnowledge.ts): while a room's numbered events are in step, a room message
 * whose reactions this window already knows is not read again when its row comes (back) on
 * screen, and a message that has just arrived live is taken as having none. Reaction signals
 * still re-read their message, a moment apart in each window.
 */
export function MessageReactionProvider({ children }: { children: ReactNode }) {
  const updates = useChatUpdates();
  const targets = useRef(new Map<string, { target: ReactionTarget; count: number }>());
  const version = useRef(0);
  const pending = useRef(new Set<string>());
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const alive = useRef(true);
  const reading = useRef<AbortController | null>(null);
  const readingDirect = useRef<AbortController | null>(null);
  const controllers = useRef(new Set<AbortController>());
  const [store] = useState(summaryStore);
  const [knowledge] = useState(() => new ReactionKnowledge());
  // Only a room whose numbered events are in step, reactions included, tells this window of every
  // reaction change; nothing is ever taken as known for any other message.
  const covered = useCallback(
    (target: ReactionTarget) =>
      target.kind === "room" &&
      !!updates &&
      updates.streamInStep(target.room) &&
      updates.streamCovers(target.room, "reactions"),
    [updates],
  );
  const read = useCallback(
    async (list: ReactionTarget[], controller: AbortController) => {
      const revision = version.current;
      controllers.current.add(controller);
      const mark = knowledge.readStarted(list.map(keyOf), updates?.streamEra() ?? 0);
      const apply = (batch: ReactionTarget[], result: Record<string, Summary[]>, answered: boolean) => {
        if (alive.current && !controller.signal.aborted && revision === version.current) {
          store.update((current) => ({
            ...current,
            ...Object.fromEntries(batch.map((t) => [keyOf(t), result[t.messageId] ?? []])),
          }));
          // A failed read shows nothing and settles nothing: the row reads again next time.
          if (answered)
            knowledge.readAnswered(mark, batch.filter(covered).map(keyOf), updates?.streamEra() ?? 0);
        }
      };
      await Promise.all(
        batches(list).map(async (batch) => {
          try {
            apply(
              batch,
              await request(
                { ...batch[0], action: "read", messageIds: batch.map((t) => t.messageId) },
                controller.signal,
              ),
              true,
            );
          } catch {
            apply(batch, {}, false);
          }
        }),
      );
      knowledge.readEnded(mark);
      controllers.current.delete(controller);
    },
    [store, knowledge, covered, updates],
  );
  // Everything on screen: reaction signals, reconciles and returning to the tab.
  // Timed reloads and DM ("inbox") signals leave DM messages to loadDirect.
  const load = useCallback(
    async (why?: string) => {
      // A full reload is asked for when a signal may have been missed: nothing known stands.
      knowledge.forgetAll();
      reading.current?.abort();
      if (document.hidden) return;
      const controller = new AbortController();
      reading.current = controller;
      const list = [...targets.current.values()].flatMap(({ target }) =>
        why === "timer" && target.kind === "dm" ? [] : [target],
      );
      list.forEach((target) => pending.current.delete(keyOf(target)));
      await read(list, controller);
    },
    [read, knowledge],
  );
  // DM reactions are pushed by the Ably DM signals (lib/chatRealtimeDm.ts) as a DM ("inbox")
  // signal; while those are live the 5 s reload relaxes to 30 s (as room reactions do), and it
  // stays at 5 s whenever they are not. #388: only they are: marking a room read also signals
  // "inbox", and re-reading every room message on screen for it doubled the reactions reads.
  const loadDirect = useCallback(
    async (why: string) => {
      // "live": the DM signals just (re)connected, so a reaction may have been missed meanwhile.
      if (!(why === "timer" || /^(again:)?(signal:|live$)/.test(why)) || document.hidden) return;
      const list = [...targets.current.values()].flatMap(({ target }) =>
        target.kind === "dm" ? [target] : [],
      );
      if (!list.length) return;
      readingDirect.current?.abort();
      const controller = new AbortController();
      readingDirect.current = controller;
      await read(list, controller);
    },
    [read],
  );
  // Only messages that just appeared or were just signalled. `spread`: a read every window showing
  // the message makes at this moment (someone reacted, a new message arrived), so each window waits
  // a random moment longer; it joins a read that is already waiting.
  const queue = useCallback(
    (key?: string, spread = false) => {
      if (key) pending.current.add(key);
      if (spread && timer.current !== undefined) return;
      clearTimeout(timer.current);
      timer.current = setTimeout(() => {
        timer.current = undefined;
        // A hidden tab reads nothing; what is waiting is read when the tab is shown again.
        if (document.hidden) return;
        const list = [...pending.current].flatMap((key) => targets.current.get(key)?.target ?? []);
        pending.current.clear();
        if (list.length) void read(list, new AbortController());
      }, reactionReadDelay(spread));
    },
    [read],
  );
  const register = useCallback(
    (target: ReactionTarget) => {
      const key = keyOf(target);
      const item = targets.current.get(key);
      targets.current.set(key, { target, count: (item?.count ?? 0) + 1 });
      // Known already (read before, or a new message with no reactions yet) and every change since
      // would have been signalled: what is on screen stands, with no read.
      const known =
        key in store.get() && knowledge.knows(key, updates?.streamEra() ?? 0, covered(target));
      if (!item && !known) queue(key, knowledge.justArrived(key));
      return () => {
        const item = targets.current.get(key);
        if (item && item.count > 1) item.count--;
        else targets.current.delete(key); // Its last summary stays cached for when it scrolls back.
      };
    },
    [queue, store, knowledge, covered, updates],
  );
  useEffect(() => {
    alive.current = true;
    const live = controllers.current;
    // The rooms whose messages are on screen (DM messages are loadDirect's).
    const rooms = () => [
      ...new Set(
        [...targets.current.values()].flatMap(({ target }) => (target.kind === "room" ? [target.room] : [])),
      ),
    ];
    // Every 5 s without a live connection; while live, room reactions arrive per message
    // (CHAT_REACTION_EVENT) and "reactions" covers older servers that send no message id.
    // EVENT-STREAM step 3: while every room on screen is in step with its reactions numbered,
    // a lost signal is caught up from the cursor, so the full read only confirms every 5 minutes.
    const stop = updates?.watch(
      load,
      ["reactions"],
      false,
      5000,
      30000,
      "rooms",
      rooms,
      "reactions",
    );
    const stopDirect = updates?.watch(loadDirect, ["inbox"], false, 5000, 30000, "directSignals");
    if (!updates) void load();
    const visibility = () => {
      if (document.hidden) {
        // Live events are not applied while hidden: nothing known stands until it is read again.
        knowledge.forgetAll();
        reading.current?.abort();
        readingDirect.current?.abort();
        return;
      }
      // The cursor catches the rooms up (reactions included); only DM messages need reading.
      const shown = rooms();
      if (updates && shown.length && shown.every((room) => updates.streamCovers(room, "reactions"))) {
        const direct = [...targets.current.values()].flatMap(({ target }) =>
          target.kind === "dm" ? [target] : [],
        );
        // A signalled read that was still waiting when the tab was hidden goes now.
        if (pending.current.size) queue();
        if (!direct.length) return;
        reading.current?.abort();
        const controller = new AbortController();
        reading.current = controller;
        void read(direct, controller);
      } else void load("visible");
    };
    const signal = (event: Event) => {
      const { room, messageId } = (event as CustomEvent<ChatReactionEventDetail>).detail ?? {};
      // A reaction change that names no message (the Postgres channel's): any message may have changed.
      if (!room || !messageId) return knowledge.forgetAll();
      const key = keyOf({ kind: "room", room, messageId });
      // Off screen as well: what was known of this message no longer stands.
      knowledge.signal(key);
      if (targets.current.has(key)) queue(key, true);
    };
    // A new message: live, numbered and in step it is taken as having no reactions (its row then
    // skips its first read); otherwise it is only noted as just arrived (its first read is spread).
    const arrival = (event: Event) => {
      const detail = (event as CustomEvent<RoomEventDetail>).detail;
      const room = parseChatRoom(detail?.new?.room_slug);
      const messageId = detail?.new?.id;
      if (detail?.eventType !== "INSERT" || !room || typeof messageId !== "string") return;
      const target: ReactionTarget = { kind: "room", room, messageId };
      const key = keyOf(target);
      const live = detail.via === "ably" && detail.numbered === true && !detail.caughtUp;
      const fresh = live && covered(target) && !targets.current.has(key) && !(key in store.get());
      const created = Date.parse(String(detail.new.created_at));
      if (knowledge.newMessage(key, updates?.streamEra() ?? 0, fresh, created))
        store.update((current) => ({ ...current, [key]: [] }));
    };
    const offline = () => knowledge.forgetAll();
    document.addEventListener("visibilitychange", visibility);
    window.addEventListener("offline", offline);
    window.addEventListener(CHAT_REACTION_EVENT, signal);
    window.addEventListener("chat-room-event", arrival);
    return () => {
      alive.current = false;
      reading.current?.abort();
      readingDirect.current?.abort();
      live.forEach((controller) => controller.abort());
      clearTimeout(timer.current);
      timer.current = undefined;
      document.removeEventListener("visibilitychange", visibility);
      window.removeEventListener("offline", offline);
      window.removeEventListener(CHAT_REACTION_EVENT, signal);
      window.removeEventListener("chat-room-event", arrival);
      stop?.();
      stopDirect?.();
    };
  }, [load, loadDirect, queue, read, updates, knowledge, covered, store]);
  const set = useCallback(
    async (target: ReactionTarget, emoji: Emoji, active: boolean) => {
      version.current++;
      const result = await saveReaction(target, emoji, active);
      version.current++;
      if (alive.current && targets.current.has(keyOf(target)))
        store.update((current) => ({ ...current, [keyOf(target)]: result[target.messageId] ?? [] }));
      // Step 3: a room in step needs nothing more (the thread, counts and pins hold no reactions,
      // and other windows hear of it from the numbered signal).
      if (target.kind === "dm") updates?.invalidate("inbox");
      else if (target.kind === "room" && !updates?.streamInStep(target.room)) updates?.invalidate("room");
    },
    [updates, store],
  );
  const context = useMemo(() => ({ store, register, set }), [store, register, set]);
  return <ReactionsContext.Provider value={context}>{children}</ReactionsContext.Provider>;
}
/** #331: opens the picker of the reaction chips in this button's message row. */
const REACT_TO_MESSAGE = "chat-react-to-message";
export function openRowReactionPicker(from: Element) {
  from.closest("article")?.dispatchEvent(new Event(REACT_TO_MESSAGE));
}
const portalTo = (host: HTMLElement | null, node: ReactNode) => (host ? createPortal(node, host) : node);
export default function MessageReactions({
  target,
  disabled = false,
  active = true,
  compact = false,
  part = "all",
}: {
  target: ReactionTarget;
  disabled?: boolean;
  active?: boolean;
  compact?: boolean;
  /**
   * #331: in a group of messages, each message shows its own chips ("chips"), and one "add" button
   * by the name acts on the group's most recent message.
   */
  part?: "all" | "chips" | "add";
}) {
  const context = useContext(ReactionsContext);
  const key = keyOf(target);
  const stableTarget = useMemo(() => {
    const [kind, scope, messageId] = JSON.parse(key);
    return (
      kind === "room"
        ? { kind, room: scope, messageId }
        : kind === "dm"
          ? { kind, conversationId: scope, messageId }
          : { kind, messageId }
    ) as ReactionTarget;
  }, [key]); // identity is the serialized scope, never message text
  const anchor = useRef<HTMLDivElement>(null);
  const [triggerHost, setTriggerHost] = useState<HTMLElement | null>(null);
  // #356: in the room's message list the open bar is placed outside the list (lib/chatReactionBar.ts);
  // #370: in the page's bar layer, outside the conversation column, when there is one.
  const [barHost, setBarHost] = useState<HTMLElement | null>(null);
  const [barLayer, setBarLayer] = useState<HTMLElement | null>(null);
  useLayoutEffect(() => {
    setTriggerHost(
      compact && part === "all"
        ? (anchor.current?.closest("article")?.querySelector<HTMLElement>("[data-dm-reaction-host]") ?? null)
        : null,
    );
    const host = anchor.current?.closest<HTMLElement>(`[${REACTION_BAR_HOST}]`) ?? null;
    setBarHost(host);
    setBarLayer(host ? (host.closest<HTMLElement>(`[${REACTION_BAR_LAYER}]`) ?? host) : null);
  }, [compact, key, part]);
  const trigger = useRef<HTMLButtonElement>(null);
  const register = context?.register;
  useEffect(() => {
    if (!active || !register || !anchor.current) return;
    let remove: (() => void) | undefined;
    const observer = new IntersectionObserver((entries) => {
      if (entries[0].isIntersecting) {
        remove ??= register(stableTarget);
      } else {
        remove?.();
        remove = undefined;
      }
    });
    observer.observe((compact ? anchor.current.closest("article") : anchor.current) ?? anchor.current);
    return () => {
      observer.disconnect();
      remove?.();
    };
  }, [active, register, stableTarget, compact]);
  const restoreFocus = useRef(false);
  const dialog = useRef<HTMLDialogElement>(null);
  const [tap] = useState(touchTapTracker);
  // #356: the tap that opened the bar must not close it (lib/chatReactionBar.ts).
  const [opening] = useState(openingGesture);
  const [isOpen, setIsOpen] = useState(false);
  // #356: every press of the smiley (or "React to this message") shows the bar again, placed and
  // armed afresh, even if the bar is already meant to be open: a press is never swallowed.
  const [showings, setShowings] = useState(0);
  const show = () => {
    setError("");
    restoreFocus.current = false;
    setIsOpen(true);
    setShowings((n) => n + 1);
  };
  const id = useId();
  const [busy, setBusy] = useState(false),
    [error, setError] = useState("");
  useEffect(() => {
    if (!busy && restoreFocus.current) {
      restoreFocus.current = false;
      if (document.activeElement === document.body || anchor.current?.contains(document.activeElement))
        trigger.current?.focus({ preventScroll: true });
    }
  }, [busy, isOpen]);
  // The bar's document listeners (set up once per showing) call the toggle of the latest render.
  const toggleRef = useRef(toggle);
  useLayoutEffect(() => {
    toggleRef.current = toggle;
  });
  // UI-REACTION-BAR: a small bar beside the button instead of a modal. It floats (fixed) so a
  // scrolling list or a narrow panel can't clip it, and closes on Escape or an outside tap.
  useEffect(() => {
    const bar = dialog.current;
    if (!isOpen || !bar) return;
    const place = () => {
      const from = (trigger.current ?? anchor.current?.closest("article"))?.getBoundingClientRect();
      if (!from) return;
      // The bar's own size (its rect is scaled while it pops in).
      const size = { width: bar.offsetWidth, height: bar.offsetHeight };
      const spot = reactionBarSpot(from, size, { width: window.innerWidth, height: window.innerHeight });
      bar.style.left = `${spot.left}px`;
      bar.style.top = `${spot.top}px`;
      // #356: an ancestor that is the bar's containing block offsets it; take that offset back out.
      const shift = reactionBarShift(spot, size, bar.getBoundingClientRect());
      if (Math.abs(shift.x) > 0.5 || Math.abs(shift.y) > 0.5) {
        bar.style.left = `${spot.left - shift.x}px`;
        bar.style.top = `${spot.top - shift.y}px`;
      }
    };
    opening.opened();
    tap.opened();
    openReactionBar(bar, place);
    // #370: a press on the bar is taken by where it is, not by which element the browser says it
    // hit: iPad Safari aimed taps on the floating bar at what lies beneath it, so no reaction button
    // heard the finger. All pointer handling of the reactions lives here, so a tap that did reach
    // its button is still handled once.
    const reaction = (event: PointerEvent) => {
      const emoji = reactionUnderPointer(bar, event);
      return emoji && isChatReaction(emoji) ? emoji : null;
    };
    const pressed = (event: PointerEvent) => {
      if (!pointerOnReactionBar(event, bar, trigger.current)) {
        if (!opening.owns(event)) close();
        return;
      }
      // A press on the smiley, or a late event of the finger that opened the bar (#356: the
      // opening tap never picks a reaction), is no press on a reaction.
      if (!pointerOnReactionBar(event, bar) || opening.ownsPointer(event)) return;
      tap.down(event, reaction(event));
    };
    // Where the last tap acted, so its late mouse events and click can be told apart. They come
    // before the next pointer goes down, so a new press ends them (its own click is a real one).
    let tapBox: DOMRect | null = null;
    const echo = () => !!tapBox && tap.echoPending();
    const lifted = (event: PointerEvent) => {
      const emoji = pointerOnReactionBar(event, bar) ? reaction(event) : null;
      if (!tap.up(event, emoji) || !emoji) return;
      tapBox = bar.getBoundingClientRect();
      void toggleRef.current(emoji);
    };
    const newPress = () => {
      tapBox = null;
    };
    const cancelled = () => tap.cancel();
    // Safari sends no mouse events or click for a touch whose touchend is cancelled.
    const touchEnded = (event: TouchEvent) => {
      const point = event.changedTouches[0];
      if (echo() && point && pointInBox(tapBox, point.clientX, point.clientY)) event.preventDefault();
    };
    // A handled tap's late mouse events and click that land on the bar but not on a reaction (or,
    // once the bar has closed, on the message beneath it) must not act there. A click on the
    // reaction itself is its button's (tap.clickActs recognises it as the echo).
    const echoed = (event: MouseEvent) => {
      if (!echo() || !pointInBox(tapBox, event.clientX, event.clientY)) return;
      const option = (event.target as Element | null)?.closest?.(`[${REACTION_OPTION}]`);
      if (option && bar.isConnected && bar.contains(option)) return;
      event.preventDefault();
      event.stopPropagation();
      if (event.type === "click") tap.clickIsEcho();
    };
    const ECHOES = ["mousedown", "mouseup", "click"] as const;
    // The row keeps its actions shown while its bar is open outside it (as focus in the bar did).
    const row = barHost ? anchor.current?.closest("article") : null;
    row?.setAttribute(REACTION_BAR_OPEN, "");
    // Scrolling moves the bar with its button; it closes once the button leaves the screen.
    const scrolled = (event: Event) => {
      if (bar.contains(event.target as Node)) return;
      const from = (trigger.current ?? anchor.current?.closest("article"))?.getBoundingClientRect();
      // A scroll while the bar is opening (Safari bringing it into view) only moves it.
      if (!opening.owns() && (!from || from.bottom < 0 || from.top > window.innerHeight)) close();
      else place();
    };
    // #370: the bar now lives outside its host, so a host that is hidden (search opened over the
    // room) takes the bar away with it.
    const hidden = barHost ? new MutationObserver(() => barHost.hidden && close()) : null;
    hidden?.observe(barHost!, { attributes: true, attributeFilter: ["hidden"] });
    document.addEventListener("pointerdown", pressed, true);
    document.addEventListener("pointerup", lifted, true);
    document.addEventListener("pointercancel", cancelled, true);
    document.addEventListener("touchend", touchEnded, { capture: true, passive: false });
    for (const type of ECHOES) document.addEventListener(type, echoed, true);
    document.addEventListener("pointerdown", newPress, true);
    window.addEventListener("scroll", scrolled, true);
    window.addEventListener("resize", place);
    return () => {
      hidden?.disconnect();
      document.removeEventListener("pointerdown", pressed, true);
      document.removeEventListener("pointerup", lifted, true);
      document.removeEventListener("pointercancel", cancelled, true);
      document.removeEventListener("touchend", touchEnded, true);
      // A tap that closed the bar may still have its late click to come: keep catching it a while.
      const linger = echo() ? TAP_CLICK_WINDOW_MS : 0;
      const stopEchoes = () => {
        for (const type of ECHOES) document.removeEventListener(type, echoed, true);
        document.removeEventListener("pointerdown", newPress, true);
      };
      if (linger) setTimeout(stopEchoes, linger);
      else stopEchoes();
      window.removeEventListener("scroll", scrolled, true);
      window.removeEventListener("resize", place);
      row?.removeAttribute(REACTION_BAR_OPEN);
      opening.reset();
    };
    // close() only touches refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isOpen, barHost, showings]);
  useEffect(() => {
    setIsOpen(false);
  }, [key]);
  useEffect(() => {
    if (isOpen && (!active || disabled || !context)) {
      dialog.current?.close();
      setIsOpen(false);
    }
  }, [isOpen, active, disabled, context]);
  useEffect(() => {
    if (part !== "chips" || !compact) return;
    const row = anchor.current?.closest("article");
    if (!row) return;
    row.addEventListener(REACT_TO_MESSAGE, show);
    return () => row.removeEventListener(REACT_TO_MESSAGE, show);
    // show() only touches refs and state setters.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [part, compact]);
  function close() {
    restoreFocus.current = !!dialog.current?.open;
    dialog.current?.close();
    setIsOpen(false);
  }
  const summaries = useSyncExternalStore(
    context?.store.subscribe ?? noStore,
    () => context?.store.get()[key] ?? NO_SUMMARIES,
    () => NO_SUMMARIES,
  );
  const rows = summaries.filter((row) => isKnownChatReaction(row.emoji));
  // POLISH-REST: a chip that appears after this message's reactions loaded scales in; the chips
  // it loaded with (and any after a scroll-back remount) do not.
  const settled = useRef<{ key: string; emojis: Set<string> } | null>(null);
  if (settled.current?.key !== key) settled.current = null;
  if (!settled.current && summaries !== NO_SUMMARIES)
    settled.current = { key, emojis: new Set(rows.filter((r) => r.count > 0).map((r) => r.emoji)) };
  if (settled.current)
    for (const emoji of settled.current.emojis)
      if (!rows.some((r) => r.emoji === emoji && r.count > 0)) settled.current.emojis.delete(emoji);
  const icon = (emoji: Emoji) =>
    emoji === "rob" ? (
      <Image
        src="/chat/reactions/rob.png"
        alt=""
        aria-hidden="true"
        width={28}
        height={28}
        sizes="28px"
        draggable={false}
        className={styles.robIcon}
      />
    ) : CHAT_REACTION_EMOJI[emoji] ? (
      CHAT_REACTION_EMOJI[emoji]
    ) : target.kind === "room" ? (
      target.room.startsWith("ss-") || target.room === "shortscout" ? (
        "🍋"
      ) : (
        "🌴"
      )
    ) : (
      "👍"
    );
  async function toggle(emoji: Emoji) {
    if (!active || disabled || busy || !context) return;
    setBusy(true);
    setError("");
    try {
      await context.set(target, emoji, !rows.find((r) => r.emoji === emoji)?.mine);
      close();
    } catch (e) {
      setError(e instanceof Error ? e.message : "Could not save reaction.");
    } finally {
      setBusy(false);
    }
  }
  const [details, setDetails] = useState<Emoji | null>(null);
  const detailsTrigger = useRef<HTMLButtonElement | null>(null);
  const hold = useRef<{ timer: ReturnType<typeof setTimeout>; x: number; y: number } | null>(null);
  const suppressClick = useRef(false);
  function cancelHold() {
    if (hold.current) clearTimeout(hold.current.timer);
    hold.current = null;
  }
  function showDetails(emoji: Emoji, button: HTMLButtonElement) {
    cancelHold();
    detailsTrigger.current = button;
    setDetails(emoji);
  }
  function closeDetails() {
    setDetails(null);
  }
  useLayoutEffect(() => {
    if (!details && detailsTrigger.current) {
      detailsTrigger.current.focus({ preventScroll: true });
      detailsTrigger.current = null;
    }
  }, [details]);
  useEffect(() => {
    setDetails(null);
    cancelHold();
    return cancelHold;
  }, [key, active]);
  const add = (
    <button
      ref={trigger}
      type="button"
      className={compact ? styles.compactAdd : styles.add}
      aria-label="Add reaction"
      title="Add reaction"
      disabled={!active || disabled || busy || !context}
      onPointerDown={(event) => opening.press(event)}
      onClick={show}
    >
      {compact ? (
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.8"
          strokeLinecap="round"
          aria-hidden="true"
        >
          <path d="M20.5 11.5a8.5 8.5 0 1 1-7-8.37" />
          <path d="M8.5 14.5a4.5 4.5 0 0 0 7 0M9 9.5h.01M15 9.5h.01M19 2.5v6M16 5.5h6" />
        </svg>
      ) : (
        <>
          ＋ <span>Add reaction</span>
        </>
      )}
    </button>
  );
  return (
    <>
    {part === "add" && add}
    <div
      ref={anchor}
      className={`${styles.footer} ${compact ? styles.compact : ""}`}
      style={part === "add" ? { display: "contents" } : undefined}
      data-empty={part === "add" || (rows.every((r) => r.count <= 0) && !error)}
      data-reaction-message={part === "add" ? undefined : target.messageId}
      data-reaction-group-target={part === "add" ? target.messageId : undefined}
      onKeyDown={(event) => {
        if (event.key === "Escape" && dialog.current?.open) event.stopPropagation();
      }}
    >
      {(part === "add" ? [] : rows)
        .filter((r) => r.count > 0)
        .map((r) => (
          <button
            type="button"
            key={r.emoji}
            className={styles.chip}
            data-fresh={(settled.current && !settled.current.emojis.has(r.emoji)) || undefined}
            disabled={disabled || busy}
            aria-pressed={r.mine}
            aria-label={`${r.mine ? "Remove" : "Add"} ${r.emoji} reaction, ${r.count}. ${r.names.join(", ")}${r.count > r.names.length ? ", and more" : ""}. Hold or press Shift+F10 to see everyone who reacted.`}
            title={`${r.names.join(", ")}. Hold or press Shift+F10 to see reactions`}
            aria-haspopup="dialog"
            aria-keyshortcuts="Shift+F10"
            onPointerDown={(event) => {
              if (event.button !== 0 || !event.isPrimary) return;
              cancelHold();
              suppressClick.current = false;
              const button = event.currentTarget;
              hold.current = {
                x: event.clientX,
                y: event.clientY,
                timer: setTimeout(() => {
                  suppressClick.current = true;
                  showDetails(r.emoji, button);
                }, 500),
              };
            }}
            onPointerMove={(event) => {
              if (
                hold.current &&
                Math.hypot(event.clientX - hold.current.x, event.clientY - hold.current.y) > 10
              )
                cancelHold();
            }}
            onPointerUp={cancelHold}
            onPointerCancel={cancelHold}
            onPointerLeave={cancelHold}
            onContextMenu={(event) => {
              event.preventDefault();
              suppressClick.current = true;
              showDetails(r.emoji, event.currentTarget);
            }}
            onKeyDown={(event) => {
              if ((event.shiftKey && event.key === "F10") || event.key === "ContextMenu") {
                event.preventDefault();
                showDetails(r.emoji, event.currentTarget);
              } else if (event.key === "Enter" || event.key === " ") suppressClick.current = false;
            }}
            onClick={() => {
              if (suppressClick.current) {
                suppressClick.current = false;
                return;
              }
              void toggle(r.emoji);
            }}
          >
            {icon(r.emoji)} {r.count}
          </button>
        ))}
      {details && active && (
        <ReactionDetails
          key={`${key}:${details}`}
          target={stableTarget}
          emoji={details}
          icon={icon(details)}
          anchor={detailsTrigger}
          onClose={closeDetails}
        />
      )}
      {part === "all" && (triggerHost ? createPortal(add, triggerHost) : add)}
      {error && !isOpen && <span role="alert">{error}</span>}
      {isOpen &&
        portalTo(
        barLayer,
        <dialog
          ref={dialog}
          className={styles.picker}
          aria-labelledby={id}
          onClose={() => setIsOpen(false)}
          onCancel={(e) => {
            e.preventDefault();
            if (!busy) close();
          }}
          onKeyDown={(e) => {
            if (e.key !== "Escape") return;
            e.preventDefault();
            e.stopPropagation();
            if (!busy) close();
          }}
          // #356: the bar floats over the list; a touch on it is not the row's swipe-to-reply or the
          // list's scroll gesture (the room list has both, the replies column neither). Placed
          // outside the list, its events still pass through the row in React, so stop them here.
          onPointerDown={(e) => e.stopPropagation()}
          onPointerMove={(e) => e.stopPropagation()}
          onPointerUp={(e) => e.stopPropagation()}
          onPointerCancel={(e) => e.stopPropagation()}
          onTouchStart={(e) => e.stopPropagation()}
        >
          <h2 id={id}>Add reaction</h2>
          <div className={styles.options}>
            {CHAT_REACTIONS.map((emoji) => (
              <button
                type="button"
                key={emoji}
                aria-label={`${emoji} reaction`}
                aria-pressed={!!rows.find((r) => r.emoji === emoji)?.mine}
                disabled={disabled || busy}
                title={CHAT_REACTION_LABELS[emoji]}
                {...{ [REACTION_OPTION]: emoji }}
                // #356/#370: a finger or pen tap acts on lifting, taken by position from the
                // document listeners above (see lib/chatTouchTap.ts).
                // #356: a click counts only from a press that began on this reaction once the bar
                // was open (or from a keyboard), never the late click of the tap that opened it.
                onClick={(e) => {
                  if (tap.clickActs(e, emoji)) void toggle(emoji);
                }}
              >
                {icon(emoji)}
                <span>{CHAT_REACTION_LABELS[emoji]}</span>
              </button>
            ))}
          </div>
          {error && <p role="alert">{error}</p>}
          <button type="button" disabled={busy} onClick={close}>
            Close
          </button>
        </dialog>,
      )}
    </div>
    </>
  );
}
