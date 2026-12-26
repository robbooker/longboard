"use client";
// #379 Six view: six cards, three across and two down, to fill a monitor. Each card is a type from
// the registry (lib/chatCards.ts) drawn by its component (cards/cardComponents.tsx): a room, a DM
// or the Gainers Table today. The layout is saved per member on the server (/api/chat/card-layout)
// and copied in this browser, which is what Six falls back to if the server copy can't be read.
// Rooms and DMs render exactly as in Quad (the same PublicChat pane).
// #470/#474: on a computer each card can be resized by dragging the edge between it and the card
// beside it (SixCardEdge). Each row has its own edges and widths, so the card above or below stays
// as it is. The widths are saved with the layout and "Reset widths" makes every card even again.
// #494: the notification bell sits at the top right of the toolbar, as in the single chat. It is the
// same bell on the same activity (read here once; the cards share it), so reading a notification
// here clears it everywhere and the other way round.
import type { CSSProperties } from "react";
import { useCallback, useEffect, useId, useMemo, useRef, useState } from "react";
import { ChatUpdatesProvider, useChatUpdates, useChatIdentity } from "./ChatUpdates";
import type { PublicChatProps } from "./PublicChat";
import SkipLatestButton from "./SkipLatestButton";
import ChatProfileSettings from "./ChatProfileSettings";
import ChatAppControls from "./ChatAppControls";
import ChatRadio from "./ChatRadio";
import ChatActivityBell from "./ChatActivityBell";
import MultiViewHelp from "./MultiViewHelp";
import { ChatActivityProvider, useSharedChatActivity } from "./ChatActivityContext";
import { StageRoomsContext, useStageLiveRooms } from "./hooks/useStageLiveRooms";
import StageWatchLive from "./StageWatchLive";
import { useDmSound } from "./hooks/useDmSound";
import { useMultiViewDms } from "./hooks/useMultiViewDms";
import UnreadDmsButton from "./UnreadDmsButton";
import { GoLiveAlertStack } from "./GoLiveAlerts";
import ChatTabCount from "./ChatTabCount";
import { CARD_COMPONENTS } from "./cards/cardComponents";
import PanelErrorBoundary from "./PanelErrorBoundary";
import { DESK_FALLBACK, OTHER_PANES_RELOAD_NOTE } from "@/lib/chatPanelErrors";
import { isChatAppId } from "@/lib/chatApps";
import { CHAT_PHONE_QUERY } from "@/lib/chatPhoneNav";
import { noteFeature } from "@/lib/chatUsage";
import {
  SIX_COLUMNS,
  isEvenSixWidths,
  parseSixWidths,
  sixRowTemplate,
  sixRowWidths,
  sixWidthsStorageKey,
  withSixRow,
  type SixRowWidths,
  type SixWidths,
} from "@/lib/chatSixWidths";
import SixCardEdge from "./SixCardEdge";
import {
  CARD_DEFINITIONS,
  SIX_SLOTS,
  availableCardTypes,
  cardKey,
  cardSource,
  defaultSixLayout,
  layoutToStacks,
  stacksToLayout,
  validateCardLayout,
  type CardDefinition,
  type CardLayout,
  type CardOptions,
  type CardSlot,
  type CardType,
} from "@/lib/chatCards";
import { STACK_FULL_NOTE, emptyStack, onNewCardPage, stackAdd, stackGo, stackIsFull, stackRemove, stackReplace, visibleCard, type CardStack } from "@/lib/chatCardStacks";
import CardStackFrame from "./cards/CardStackFrame";
import type { DirectConversation } from "@/lib/chatDirectMessages";
import type { ChatRoom } from "@/lib/publicChat";
import quad from "./QuadChat.module.css";
import { useChatTheme } from "./room/useChatTheme";
import publicStyles from "./PublicChat.module.css";
import styles from "./SixChat.module.css";

type SixStack = CardStack<CardSlot>;
const noStacks = (): SixStack[] => Array.from({ length: SIX_SLOTS }, () => emptyStack<CardSlot>());
const NO_CONVERSATIONS: DirectConversation[] = [];

/** #494: the single chat's bell, on the Six view's shared activity. */
function SixBell({
  productUpdates,
  canAccessSuperstar,
}: {
  productUpdates: boolean;
  canAccessSuperstar: boolean;
}) {
  const activity = useSharedChatActivity();
  return (
    <div className={styles.bell} data-six-bell>
      <ChatActivityBell
        data={activity.data}
        error={activity.error}
        read={activity.read}
        productUpdates={productUpdates}
        canAccessSuperstar={canAccessSuperstar}
      />
    </div>
  );
}

function CardPicker({
  index,
  current,
  options,
  adding,
  openInCards,
  onApply,
  onClose,
}: {
  index: number;
  current: CardSlot | null;
  options: CardOptions;
  /** Card stacks: this is the new card page, so the choice is added to the stack, not put in place of a card. */
  adding?: boolean;
  /** #660: the conversations open in Direct messages cards; they are in use, like one on a card. */
  openInCards: Array<string | null>;
  onApply: (slot: CardSlot) => void;
  onClose: () => void;
}) {
  const id = useId();
  const types = availableCardTypes(options);
  const [type, setType] = useState<CardType>(current?.type ?? types[0]?.type ?? "room");
  const definition = CARD_DEFINITIONS[type];
  // The same room, DM or app may be on more than one card. Only a conversation that is open inside
  // a Direct messages card stays there (#660).
  const inUse = (kind: CardDefinition, value: string) => kind.type === "dm" && openInCards.includes(value);
  const sources = definition.sources(options).map((s) => ({ ...s, taken: inUse(definition, s.source) }));
  const firstFree = sources.find((s) => !s.taken)?.source ?? "";
  const [source, setSource] = useState(current?.source ?? firstFree);
  const chosen = sources.find((s) => s.source === source && !s.taken);
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    // The new card page is reached by swiping or by the arrows: the keyboard stays where it was.
    if (!adding) panel.current?.querySelector<HTMLInputElement>("input:checked, input")?.focus();
  }, [adding]);
  return (
    <div
      ref={panel}
      className={styles.picker}
      role="dialog"
      aria-labelledby={`${id}-title`}
      data-card-picker
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          onClose();
        }
      }}
    >
      <form
        onSubmit={(e) => {
          e.preventDefault();
          if (chosen) onApply({ type, source: chosen.source });
        }}
      >
        <h3 id={`${id}-title`}>{adding ? "New card: what do you want here?" : `Card ${index + 1}: what should it show?`}</h3>
        <fieldset>
          <legend>Card type</legend>
          {types.map((t) => (
            <label key={t.type} className={styles.typeOption}>
              <input
                type="radio"
                name={`${id}-type`}
                value={t.type}
                checked={type === t.type}
                onChange={() => {
                  setType(t.type);
                  // #538: switching between a room's chat and its live video keeps the same room
                  // (Booker Stock Club's chat -> Booker Stock Club's video), when the new type
                  // offers it; otherwise, and on an empty card, the first one free.
                  const free = t.sources(options).filter((s) => !inUse(t, s.source));
                  const same =
                    !!current && ((type === "room" && t.type === "video") || (type === "video" && t.type === "room"));
                  const next = (same ? free.find((s) => s.source === source) : undefined) ?? free[0];
                  setSource(next?.source ?? "");
                }}
              />
              <span>
                <strong>{t.label}</strong>
                <small>{t.description}</small>
              </span>
            </label>
          ))}
        </fieldset>
        {definition.hasSource && (
          <label className={styles.sourceLabel}>
            {type === "room" || type === "video" ? "Room" : type === "dm" ? "Conversation" : type === "app" ? "App" : "Show"}
            <select value={source} onChange={(e) => setSource(e.target.value)}>
              {!chosen && <option value="">Choose…</option>}
              {sources.map((s) => (
                <option key={s.source} value={s.source} disabled={s.taken}>
                  {type === "room" ? "# " : ""}
                  {s.label}
                  {s.taken ? " (open in Direct messages)" : ""}
                </option>
              ))}
            </select>
          </label>
        )}
        {!chosen && (
          <p className={styles.pickerNote} role="status">
            Choose something else: this one is open in a Direct messages card.
          </p>
        )}
        <div className={styles.pickerActions}>
          <button type="button" onClick={onClose}>
            Cancel
          </button>
          <button type="submit" disabled={!chosen} className={styles.primary}>
            {adding ? "Add card" : `Show on card ${index + 1}`}
          </button>
        </div>
      </form>
    </div>
  );
}

function SixContents(props: PublicChatProps) {
  // #407: the same app-wide theme as the single chat; the toolbar, card headers and every card follow it.
  const { theme, palette } = useChatTheme(props.initialTheme, props.accountId);
  const updates = useChatUpdates()!;
  const identity = useChatIdentity();
  const member =
    identity &&
    identity.accountId === props.accountId &&
    identity.member &&
    identity.member.id === props.bootstrap?.member?.id
      ? identity.member
      : props.bootstrap?.member;
  const [options, setOptions] = useState<CardOptions | null>(null),
    [stacks, setStacks] = useState<SixStack[]>(noStacks),
    [widths, setWidths] = useState<SixWidths | null>(null);
  // Card stacks: each spot holds a stack of cards and shows one. `layout` is what each spot shows
  // right now (null on its new card page); `saved` is the whole of it, as it is stored.
  const layout = useMemo<(CardSlot | null)[]>(() => stacks.map(visibleCard), [stacks]);
  const saved = useMemo(() => stacksToLayout(stacks), [stacks]);
  const stacksNow = useRef(stacks),
    layoutNow = useRef(saved),
    widthsNow = useRef(widths),
    widthsTimer = useRef(0);
  stacksNow.current = stacks;
  layoutNow.current = saved;
  widthsNow.current = widths;
  const [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [mobile, setMobile] = useState(false),
    [active, setActive] = useState(0),
    [picking, setPicking] = useState<number | null>(null);
  // Booker Bot's "this card": the one last clicked, tapped or typed in. Unlike `active`, scrolling
  // another card to read it does not move it. A phone shows one card, so there it is that one.
  const [touched, setTouched] = useState(0);
  const restored = useRef(false),
    saves = useRef(0),
    root = useRef<HTMLDivElement>(null),
    changeButtons = useRef<Array<HTMLButtonElement | null>>([]);
  const observedNames = useRef(new Map<string, string>());
  const [skipHandlers, setSkipHandlers] = useState<Array<(() => void) | null>>(Array(SIX_SLOTS).fill(null));
  const registerSkip = useMemo(
    () =>
      Array.from(
        { length: SIX_SLOTS },
        (_, index) => (handler: (() => void) | null) =>
          setSkipHandlers((current) => current.map((value, i) => (i === index ? handler : value))),
      ),
    [],
  );
  const storageKey = `rb-chat-six-v1:${props.accountId}`,
    quadKey = `rb-chat-quad-v1:${props.accountId}`,
    widthsKey = sixWidthsStorageKey(props.accountId);
  const { observe } = useDmSound(props.bootstrap!.member!.id);
  useEffect(() => {
    noteFeature("six-layout");
    noteFeature(window.matchMedia(CHAT_PHONE_QUERY).matches ? "device:phone" : "device:desktop");
    const media = matchMedia("(max-width:760px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, []);

  /**
   * First open: the server's copy, else this browser's, else a start built from Quad's layout.
   * #470: the card widths come the same way (the server's when it has the account's row and knows
   * about widths, else this browser's copy); none saved means even. #474: a #470 save (three column
   * widths) is read as the same widths for both rows.
   */
  const restore = useCallback(
    async (next: CardOptions): Promise<{ layout: CardLayout; widths: SixWidths | null }> => {
      const local = (key: string) => {
        try {
          return JSON.parse(localStorage.getItem(key) || "null") as unknown;
        } catch {
          return null;
        }
      };
      let saved: unknown = null,
        serverRead = false,
        savedWidths: unknown = undefined;
      try {
        const response = await fetch("/api/chat/card-layout?view=six", { cache: "no-store" });
        if (response.ok) {
          const body = (await response.json()) as { layout: unknown; saved: boolean; widths?: unknown };
          serverRead = true;
          if (body.saved) saved = body.layout;
          if (body.saved && "widths" in body) savedWidths = body.widths;
        }
      } catch {}
      if (!saved) saved = local(storageKey);
      if (savedWidths === undefined) savedWidths = local(widthsKey);
      if (!serverRead && saved) setNotice("Your saved layout couldn't be read from the server; showing this browser's copy.");
      return {
        layout: saved ? validateCardLayout(saved, next) : defaultSixLayout(local(quadKey), next),
        widths: parseSixWidths(savedWidths),
      };
    },
    [storageKey, quadKey, widthsKey],
  );

  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/chat/quad-options", { cache: "no-store" });
        if (response.status === 401 || response.status === 403) {
          setOptions(null);
          setStacks(noStacks());
          window.location.replace("/chat/login");
          return;
        }
        if (!response.ok) throw Error("Could not refresh conversations. Try again shortly.");
        const data = (await response.json()) as {
          accountId: string;
          rooms: ChatRoom[];
          conversations: DirectConversation[];
          gainersTable?: boolean;
          apps?: string[];
          /** #506: live video is set up, so a card may show a room's live video. */
          stageVideo?: boolean;
          /** #660: a card may show the member's whole Direct messages list. */
          dms?: boolean;
        };
        if (cancelled) return;
        if (data.accountId !== props.accountId) {
          setOptions(null);
          window.location.reload();
          return;
        }
        const conversations = data.conversations ?? [];
        const namesChanged = conversations.some(
          (row) =>
            observedNames.current.has(row.otherId) && observedNames.current.get(row.otherId) !== row.otherName,
        );
        observedNames.current = new Map(conversations.map((row) => [row.otherId, row.otherName]));
        if (namesChanged)
          window.dispatchEvent(
            new CustomEvent("chat-peer-names-changed", { detail: { memberId: props.bootstrap?.member?.id } }),
          );
        const next: CardOptions = {
          rooms: data.rooms,
          conversations,
          gainersTable: !!data.gainersTable,
          apps: (data.apps ?? []).filter(isChatAppId),
          stageVideo: !!data.stageVideo,
          dms: !!data.dms,
        };
        observe(conversations);
        if (!restored.current) {
          restored.current = true;
          const first = await restore(next);
          if (cancelled) return;
          setStacks(layoutToStacks(first.layout));
          setWidths(first.widths);
        } else
          setStacks((current) => {
            // Cards the member can no longer open leave their stacks; nothing else moves.
            const before = stacksToLayout(current),
              checked = validateCardLayout(before, next);
            return JSON.stringify(checked) === JSON.stringify(before) ? current : layoutToStacks(checked);
          });
        setOptions(next);
        setReady(true);
        setError("");
      } catch (e) {
        if (!cancelled) setError(e instanceof Error ? e.message : "Conversations unavailable.");
      }
    };
    const stop = updates.watch(load, ["inbox"], false, 15000, 60000, "direct");
    return () => {
      cancelled = true;
      stop();
    };
  }, [updates, props.accountId, props.bootstrap?.member?.id, observe, restore]);

  // This browser's copy follows every change, including access refreshes that empty a card.
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(saved));
    } catch {}
  }, [saved, ready, storageKey]);

  // #470: and the card widths (removed when they're even).
  useEffect(() => {
    if (!ready) return;
    try {
      if (widths) localStorage.setItem(widthsKey, JSON.stringify(widths));
      else localStorage.removeItem(widthsKey);
    } catch {}
  }, [widths, ready, widthsKey]);
  useEffect(() => () => clearTimeout(widthsTimer.current), []);

  /**
   * #470/#474: new card widths (null: even). They show at once; the account copy is saved when a
   * drag ends, or after a short pause in arrow key presses, with the cards as they are (so an account
   * with nothing saved yet gets a whole row). A failed save leaves this browser's copy.
   */
  const changeWidths = useCallback((next: SixWidths | null, delay: number) => {
    widthsNow.current = next;
    setWidths(next);
    clearTimeout(widthsTimer.current);
    widthsTimer.current = window.setTimeout(async () => {
      try {
        const response = await fetch("/api/chat/card-layout", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ view: "six", layout: layoutNow.current, widths: next }),
        });
        if (!response.ok) throw Error();
      } catch {
        setNotice("Card widths are saved in this browser only; the server copy couldn't be updated.");
      }
    }, delay);
  }, []);
  /** One row's cards changed (the other row keeps its widths). */
  const onEdgeChange = useCallback(
    (row: number, shares: SixRowWidths, how: "drag" | "key") =>
      changeWidths(withSixRow(widthsNow.current, row, shares), how === "drag" ? 0 : 600),
    [changeWidths],
  );

  /** The member changed a card: save on the server, which checks it and sends back what it kept. */
  const save = useCallback(async (next: CardLayout) => {
    const attempt = ++saves.current;
    try {
      const response = await fetch("/api/chat/card-layout", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ view: "six", layout: next }),
      });
      if (!response.ok) throw Error();
      const body = (await response.json()) as { layout: CardLayout };
      if (attempt !== saves.current) return;
      if (JSON.stringify(body.layout) !== JSON.stringify(next)) {
        setStacks(layoutToStacks(body.layout));
        setNotice("A card you chose isn't available to you, so it was cleared.");
      }
    } catch {
      if (attempt === saves.current) setNotice("Saved in this browser only; the server copy couldn't be updated.");
    }
  }, []);

  const guard = useCallback(() => {
    if (root.current?.querySelector("dialog[open]")) {
      setNotice("Close the open dialog before changing cards.");
      return false;
    }
    const event = new Event("chat-before-refresh", { cancelable: true });
    window.dispatchEvent(event);
    if (event.defaultPrevented) {
      setNotice("Finish sending or remove pending attachments before changing cards.");
      return false;
    }
    return true;
  }, []);

  /** One spot's stack changed: checked against what the member can open, shown, and saved. */
  function commit(index: number, stack: SixStack) {
    if (!options) return;
    const before = stacksNow.current;
    if (before[index] === stack) return;
    const wanted = before.map((v, i) => (i === index ? stack : v));
    const next = validateCardLayout(stacksToLayout(wanted), options);
    const same = JSON.stringify(next) === JSON.stringify(stacksToLayout(wanted));
    setStacks(same ? wanted : layoutToStacks(next));
    // Moving along a stack to its new card page changes nothing that is saved.
    if (JSON.stringify(next) !== JSON.stringify(layoutNow.current)) void save(next);
  }
  /** Puts a card in place of the one being shown (null takes that card out of the stack). */
  function change(index: number, slot: CardSlot | null) {
    if (!options || !guard()) return false;
    setNotice("");
    const stack = stacksNow.current[index];
    commit(index, slot ? stackReplace(stack, slot, cardKey).stack : stackRemove(stack));
    return true;
  }
  /** Adds a card to the spot's stack and shows it (one already there is just shown). */
  function add(index: number, slot: CardSlot) {
    if (!options || !guard()) return false;
    const { stack, result } = stackAdd(stacksNow.current[index], slot, cardKey);
    setNotice(result === "full" ? STACK_FULL_NOTE : "");
    commit(index, stack);
    return result !== "full";
  }
  /** Moves along the spot's stack. The card being left is closed, so nothing unsent may be lost. */
  function go(index: number, at: number) {
    const stack = stacksNow.current[index];
    if (!options || (!onNewCardPage(stack) && !guard())) return false;
    setNotice("");
    setPicking(null);
    commit(index, stackGo(stack, at));
    return true;
  }
  /** A card for Booker Bot or a name pressed in a chat: shown where the stack has it, else added, else (a full stack) put in place of the card being shown. */
  function place(index: number, slot: CardSlot) {
    const stack = stacksNow.current[index];
    return stack.cards.some((card) => cardKey(card) === cardKey(slot)) || !stackIsFull(stack) ? add(index, slot) : change(index, slot);
  }
  function closePicker(index: number) {
    setPicking(null);
    requestAnimationFrame(() => changeButtons.current[index]?.focus());
  }

  /**
   * #494: a DM notification (the bell dispatches chat-open-dm, as in the single chat). A card already
   * showing that conversation comes to the front; otherwise the single chat opens it.
   */
  const layoutRef = useRef(layout),
    guardRef = useRef(guard),
    goRef = useRef(go);
  layoutRef.current = layout;
  guardRef.current = guard;
  goRef.current = go;
  const dmOpenRef = useRef<Array<string | null>>([]);
  useEffect(() => {
    const openDm = (event: Event) => {
      const id = (event as CustomEvent<string>).detail;
      if (!id) return;
      const inCard = dmOpenRef.current.indexOf(id);
      let index = inCard >= 0 ? inCard : layoutRef.current.findIndex((slot) => slot?.type === "dm" && slot.source === id);
      if (index < 0) {
        // Card stacks: the conversation is further back in a stack. Bring that card to the front.
        const spot = stacksNow.current.findIndex((stack) => stack.cards.some((card) => card.type === "dm" && card.source === id));
        const at = spot >= 0 ? stacksNow.current[spot].cards.findIndex((card) => card.type === "dm" && card.source === id) : -1;
        if (spot >= 0 && goRef.current(spot, at)) index = spot;
      }
      if (index >= 0) {
        setActive(index);
        requestAnimationFrame(() => {
          const card = root.current?.querySelector<HTMLElement>(`section[data-card="${index + 1}"]`);
          card?.scrollIntoView({ block: "nearest" });
          card?.querySelector<HTMLElement>("textarea")?.focus({ preventScroll: true });
        });
      } else if (guardRef.current()) window.location.href = `/chat?dm=${encodeURIComponent(id)}`;
    };
    window.addEventListener("chat-open-dm", openDm);
    return () => window.removeEventListener("chat-open-dm", openDm);
  }, []);

  // #660: the Direct messages cards (each with its own open conversation) and the Unread DMs button.
  const dmCards = useMemo(() => layout.map((slot) => slot?.type === "dms"), [layout]);
  const dmSingle = useMemo(() => layout.map((slot) => (slot?.type === "dm" ? slot.source : null)), [layout]);
  const dms = useMultiViewDms({
    conversations: options?.conversations ?? NO_CONVERSATIONS,
    cards: dmCards,
    single: dmSingle,
    active: mobile ? active : touched,
    guard,
    focus: (index) => {
      setActive(index);
      setTouched(index);
      requestAnimationFrame(() =>
        root.current?.querySelector(`section[data-card="${index + 1}"]`)?.scrollIntoView({ block: "nearest" }),
      );
    },
    onNotice: setNotice,
  });
  dmOpenRef.current = dms.open;
  const allowedRooms = options?.rooms ?? [];
  // #505: which cards' rooms have live video: one shared check for the page (never one per card),
  // only where live video is set up, and not on a phone-sized screen (no stage there yet).
  const cardRooms = layout.flatMap((slot) =>
    slot?.type === "room" && allowedRooms.includes(slot.source as ChatRoom) ? [slot.source as ChatRoom] : [],
  );
  // #523: the video-only cards read their room's state from the same reader (on a phone too).
  const videoRooms = layout.flatMap((slot) =>
    slot?.type === "video" && allowedRooms.includes(slot.source as ChatRoom) ? [slot.source as ChatRoom] : [],
  );
  const stageRooms = useStageLiveRooms([...(props.stageVideo && !mobile ? cardRooms : []), ...videoRooms]);
  const liveRooms = stageRooms.live;
  return (
    <ChatActivityProvider memberId={member?.id}>
    <StageRoomsContext.Provider value={stageRooms}>
    <div
      className={`${publicStyles.themeScope} ${quad.page} ${styles.page}`}
      data-theme={theme}
      data-palette={palette}
      ref={root}
      data-six-view
    >
      <ChatProfileSettings accountId={props.accountId} member={member ?? null} />
      <ChatAppControls version={props.appVersion ?? "development"} />
      {/* #669: the count in the browser tab's title and the red dot on its icon. */}
      {member && <ChatTabCount memberName={member.display_name} />}
      {/* #668: the red Go Live alert, for a webinar in a room that is on no card (computer only). */}
      {member && !mobile && (
        <GoLiveAlertStack
          memberId={member.id}
          accountId={props.accountId}
          on={ready}
          viewingRooms={[...cardRooms, ...videoRooms]}
          allowedRooms={allowedRooms}
        />
      )}
      <header className={quad.toolbar}>
        <a
          href="/chat"
          onClick={(e) => {
            if (!guard()) e.preventDefault();
          }}
        >
          ← Single chat
        </a>
        <h1>Six view</h1>
        {/* #660: the single chat's Unread DMs button, with the same number. The wrapper (no box of its
            own) keeps the toolbar's plain button look off it, so it stays red. */}
        {member && (
          <span style={{ display: "contents" }}>
            <UnreadDmsButton shape={mobile ? "phone" : "header"} onShow={dms.show} />
          </span>
        )}
        {/* #415: a pause marker while Trader Radio plays and no Gainers card is on screen. */}
        {!layout.some((slot, index) => (mobile ? index === active : true) && slot?.type === "room" && slot.source === "gainers") && (
          <ChatRadio shape="pill" />
        )}
        <nav className={styles.viewSwitch} aria-label="Multi-card view">
          <a
            href="/chat/quad"
            onClick={(e) => {
              if (!guard()) e.preventDefault();
            }}
          >
            Quad
          </a>
          <a href="/chat/six" aria-current="page">
            Six
          </a>
        </nav>
        {/* #470: computers only (the CSS hides it on narrower windows, which have no card edges). */}
        <button
          className={styles.resetWidths}
          data-six-reset
          disabled={!ready || isEvenSixWidths(widths)}
          title="Put every card back to the same width"
          onClick={() => changeWidths(null, 0)}
        >
          Reset widths
        </button>
        {/* #420: themes and colours are in Profile settings (its Look section). */}
        <button onClick={() => window.dispatchEvent(new Event("chat-open-profile-settings"))}>Profile settings</button>
        <button
          onClick={() => {
            if (guard()) window.dispatchEvent(new Event("chat-refresh-app"));
          }}
        >
          Refresh app
        </button>
        {/* Booker Bot, for whoever has it in the single chat. Its actions name the card they act on. */}
        {props.helperOn && props.accountId && (
          <MultiViewHelp
            accountId={props.accountId}
            initialTheme={props.initialTheme}
            root={root}
            host={{
              unit: "card",
              view: "six",
              rooms: options ? "ready" : error ? "failed" : "loading",
              allowedRooms,
              hasMember: !!member,
              canAccessSuperstar: Boolean(options?.apps?.includes("superstar")),
              panes: layout.map((slot, index) => ({
                label: (slot && options && cardSource(slot, options)?.label) || null,
                room: slot?.type === "room" ? (slot.source as ChatRoom) : null,
                jumpToLatest: skipHandlers[index],
                // Card stacks: the rooms further back in this spot's stack, and whether it is full.
                stacked: stacks[index].cards.flatMap((card) => (card.type === "room" && card !== slot ? [card.source as ChatRoom] : [])),
                full: stackIsFull(stacks[index]),
              })),
              active: mobile ? active : touched,
              guard,
              focus: (index) => {
                setActive(index);
                setTouched(index);
                requestAnimationFrame(() =>
                  root.current?.querySelector(`section[data-card="${index + 1}"]`)?.scrollIntoView({ block: "nearest" }),
                );
              },
              place: (index, room) => place(index, { type: "room", source: room }),
            }}
          />
        )}
        {member && (
          <SixBell
            productUpdates={!!props.bootstrap?.featureChannel}
            canAccessSuperstar={Boolean(options?.apps?.includes("superstar"))}
          />
        )}
      </header>
      {(error || notice) && (
        <p className={quad.notice} role="status">
          {error || notice}
        </p>
      )}
      <nav className={quad.tabs} aria-label="Choose visible card">
        {layout.map((slot, i) => (
          <button key={i} aria-pressed={active === i} onClick={() => setActive(i)}>
            {(slot && options && cardSource(slot, options)?.label) || `Card ${i + 1}`}
          </button>
        ))}
      </nav>
      {!ready || !options ? (
        <p role="status">{error || "Loading your cards…"}</p>
      ) : (
        <div className={styles.grid}>
          {/* #474: each row is its own grid on a computer, with its own edges and widths. Narrower
              windows and phones don't see the rows (display: contents), so the cards flow as before. */}
          {([0, 1] as const).map((row) => (
            <div
              key={row}
              className={styles.row}
              data-six-row={row + 1}
              style={{ "--six-row": sixRowTemplate(sixRowWidths(widths, row)) } as CSSProperties}
            >
              <SixCardEdge row={row} edge={1} onChange={onEdgeChange} />
              <SixCardEdge row={row} edge={2} onChange={onEdgeChange} />
              {layout.slice(row * SIX_COLUMNS, (row + 1) * SIX_COLUMNS).map((slot, column) => {
                const index = row * SIX_COLUMNS + column;
                const source = slot ? cardSource(slot, options) : null;
                const definition = slot ? CARD_DEFINITIONS[slot.type] : null;
                const component = slot ? CARD_COMPONENTS[slot.type] : null;
                const cardTitle = source?.label ?? "Empty card";
                const visible = mobile ? index === active : true;
                const headingId = `six-card-${index}-title`;
                const stack = stacks[index];
                // The new card page of a stack that has cards: the picker is the page.
                const adding = !slot && stack.cards.length > 0;
                const title = adding ? "New card" : cardTitle;
                return (
                  <section
                    key={index}
                    className={quad.pane}
                    onFocusCapture={() => {
                      setActive(index);
                      setTouched(index);
                    }}
                    onPointerDownCapture={() => {
                      setActive(index);
                      setTouched(index);
                    }}
                    onWheelCapture={() => setActive(index)}
                    onTouchStartCapture={() => setActive(index)}
                    hidden={!visible}
                    aria-labelledby={headingId}
                    data-card={index + 1}
                    data-card-type={slot?.type ?? ""}
                  >
                    <CardStackFrame
                      place={`card ${index + 1}`}
                      labels={stack.cards.map((card) => cardSource(card, options)?.label ?? "Card")}
                      at={stack.at}
                      full={stackIsFull(stack)}
                      cardKey={slot ? cardKey(slot) : ""}
                      memoryKey={`six:${index}`}
                      onGo={(at) => go(index, at)}
                      headerClassName={`${quad.paneHeader} ${styles.cardHeader}`}
                      bodyClassName={quad.body}
                      header={<>
                      <h2 id={headingId} className={styles.cardTitle}>
                        <span className={quad.srOnly}>Card {index + 1}: </span>
                        {definition && (slot?.type === "room" || slot?.type === "dm") && (
                          <span className={styles.cardKind}>{slot?.type === "room" ? "#" : "DM"}</span>
                        )}
                        {title}
                      </h2>
                      {/* #505: this card's room is live: Watch live opens the stage in a tab of its own. */}
                      {slot?.type === "room" && !mobile && liveRooms.has(slot.source as ChatRoom) && (
                        <StageWatchLive room={slot.source} roomLabel={title} compact />
                      )}
                      {slot?.type === "room" && slot.source === "gainers" && <ChatRadio room shape="pane" />}
                      {component?.skipLatest && (
                        <SkipLatestButton
                          disabled={!skipHandlers[index]}
                          onClick={() => skipHandlers[index]?.()}
                        />
                      )}
                      {!adding && (
                      <button
                        ref={(node) => {
                          changeButtons.current[index] = node;
                        }}
                        className={styles.headerButton}
                        aria-expanded={picking === index}
                        aria-label={slot ? `Change card ${index + 1}` : `Choose card ${index + 1}`}
                        onClick={() => setPicking(picking === index ? null : index)}
                      >
                        {slot ? "Change" : "Choose"}
                      </button>
                      )}
                      {slot && (
                        <button
                          className={styles.headerButton}
                          aria-label={`Remove card ${index + 1}`}
                          title="Remove card"
                          onClick={() => change(index, null)}
                        >
                          ✕
                        </button>
                      )}
                      </>}
                    >
                      {(resume) => (<>
                      {picking === index && !adding && (
                        <CardPicker
                          index={index}
                          current={slot}
                          options={options}
                          openInCards={dms.open}
                          onClose={() => closePicker(index)}
                          onApply={(next) => {
                            if (change(index, next)) closePicker(index);
                          }}
                        />
                      )}
                      {adding &&
                        (stackIsFull(stack) ? (
                          <div className={quad.empty} data-new-card="full" role="status">
                            {STACK_FULL_NOTE}
                          </div>
                        ) : (
                          <CardPicker
                            index={index}
                            current={null}
                            options={options}
                            adding
                            openInCards={dms.open}
                            onClose={() => go(index, stack.cards.length - 1)}
                            onApply={(next) => add(index, next)}
                          />
                        ))}
                      {slot && source && component ? (
                        <PanelErrorBoundary
                          key={cardKey(slot)}
                          name={`Six card ${index + 1}`}
                          detail={cardKey(slot)}
                          reloadNote={OTHER_PANES_RELOAD_NOTE}
                          {...(slot.type === "app" && slot.source === "trading-desk" ? DESK_FALLBACK : null)}
                        >
                        <component.Body
                          key={cardKey(slot)}
                          type={slot.type}
                          source={slot.source}
                          visible={visible}
                          active={active === index}
                          chat={props}
                          allowedRooms={allowedRooms}
                          onSkipLatest={registerSkip[index]}
                          resume={resume}
                          dms={
                            slot.type === "dms"
                              ? {
                                  conversations: dms.openable,
                                  openId: dms.open[index],
                                  onOpen: (id) => dms.openConversation(index, id),
                                  onBack: () => dms.back(index),
                                }
                              : undefined
                          }
                          onPrivateMessage={(otherId) => {
                            // #660: inside a Direct messages card, that person opens in the same card.
                            if (slot.type === "dms") {
                              if (!dms.message(index, otherId))
                                setNotice("Start a new DM in Single chat; it will then appear in the picker.");
                              return;
                            }
                            const dm = CARD_DEFINITIONS.dm
                              .sources(options)
                              .find((s) => s.otherId === otherId);
                            if (!dm)
                              return setNotice(
                                "Start a new DM in Single chat; it will then appear in the picker.",
                              );
                            const inCard = dms.open.indexOf(dm.source);
                            const existing =
                              inCard >= 0 ? inCard : layout.findIndex((c) => c?.type === "dm" && c.source === dm.source);
                            if (existing >= 0) setActive(existing);
                            else place(index, { type: "dm", source: dm.source });
                          }}
                        />
                        </PanelErrorBoundary>
                      ) : (
                        picking !== index && !adding && (
                          <div className={quad.empty}>
                            Choose what this card shows: a room, your direct messages, the Gainers Table, the News Feed or an
                            app like the Reader.
                            <small>Only things you can access appear in the picker.</small>
                          </div>
                        )
                      )}
                      </>)}
                    </CardStackFrame>
                  </section>
                );
              })}
            </div>
          ))}
        </div>
      )}
    </div>
    </StageRoomsContext.Provider>
    </ChatActivityProvider>
  );
}

export default function SixChat(props: PublicChatProps) {
  return (
    <ChatUpdatesProvider
      accountId={props.accountId}
      initialMember={props.bootstrap?.member ?? null}
      room={props.room}
      rooms={props.allowedRooms}
      serverSession={!!props.serverSession}
      pollingRoom
    >
      <SixContents {...props} />
    </ChatUpdatesProvider>
  );
}
