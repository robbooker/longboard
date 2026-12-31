"use client";
import MultiNav, { useMenuShape } from "./multiNav/MultiNav";
import { isStageRoom } from "@/lib/chatStageLive";
import { Bar, Card, useDesktop } from "./juniper/lazy";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openChatPopout } from "@/lib/chatPopout";
import SkipLatestButton from "./SkipLatestButton";
import PublicChat, { type PublicChatProps } from "./PublicChat";
import { ChatUpdatesProvider, useChatUpdates, useChatIdentity } from "./ChatUpdates";
import { ChatActivityProvider } from "./ChatActivityContext";
import { DMS_QUAD_KEY, quadChoices, quadLayoutStorageKey, quadStacksFromSaved, quadStacksStorageKey, quadStacksToSaved, validateQuadStacks, type QuadChoice, type QuadStack } from "@/lib/chatQuad";
import { STACK_FULL_NOTE, emptyStack, onNewCardPage, stackAdd, stackGo, stackIsFull, stackRemove, stackPlace, stackReplace, visibleCard } from "@/lib/chatCardStacks";
import CardStackFrame from "./cards/CardStackFrame";
import QuadChoiceOptions from "./cards/QuadChoiceOptions";
import { type DirectConversation } from "@/lib/chatDirectMessages";
import type { ChatRoom } from "@/lib/publicChat";
import { useDmSound } from "./hooks/useDmSound";
import { useMultiViewDms } from "./hooks/useMultiViewDms";
import UnreadDmsButton from "./UnreadDmsButton";
import { GoLiveAlertStack } from "./GoLiveAlerts";
import ChatTabCount from "./ChatTabCount";
import DmInboxCard from "./cards/DmInboxCard";
import ChatProfileSettings from "./ChatProfileSettings";
import ChatAppControls from "./ChatAppControls";
import MultiViewHelp from "./MultiViewHelp";
const PriceAlerts = dynamic(() => import("./liveChart/PriceAlerts"), { ssr: false });
const LiveVideoCard = dynamic(() => import("./cards/LiveVideoCard"), { ssr: false });
// Card stacks: the "What do you want here?" box, fetched when a pane first shows its new card page.
const NewCardBox = dynamic(() => import("./cards/QuadNewCardBox"), { ssr: false });
import ChatRadio from "./ChatRadio";
import StageWatchLive from "./StageWatchLive";
import { APP_COMPONENTS, GainersTableCardBody } from "./cards/cardComponents";
import PanelErrorBoundary from "./PanelErrorBoundary";
import { DESK_FALLBACK, OTHER_PANES_RELOAD_NOTE } from "@/lib/chatPanelErrors";
import { useChatTheme } from "./room/useChatTheme";
import { chooseDualView } from "@/lib/chatDualView";
import { CHAT_PHONE_QUERY } from "@/lib/chatPhoneNav";
import { noteFeature } from "@/lib/chatUsage";
import { StageRoomsContext, useStageLiveRooms } from "./hooks/useStageLiveRooms";
import publicStyles from "./PublicChat.module.css";
import "./liveChart/LiveChart.module.css";
import { BigNewsLater } from "./BigNewsLater";
import styles from "./QuadChat.module.css";

const sameKey = (key: string) => key;
// #492: Dual view is this page with two panes side by side.
function QuadContents({ dual, ...props }: PublicChatProps & { dual?: boolean }) {
  const panes = dual ? 2 : 4;
  // #407: the same app-wide theme as the single chat; the toolbar, card headers and every card follow it.
  const { theme, palette } = useChatTheme(props.initialTheme, props.accountId);
  const juniper = useDesktop(theme);
  const menu = useMenuShape(theme, dual ? "dual" : "quad");
  const updates = useChatUpdates()!;
  const identity = useChatIdentity();
  const member =
    identity &&
    identity.accountId === props.accountId &&
    identity.member &&
    identity.member.id === props.bootstrap?.member?.id
      ? identity.member
      : props.bootstrap?.member;
  // #660: the conversation list itself, for the Direct messages panes and the Unread DMs button.
  const [conversations, setConversations] = useState<DirectConversation[]>([]);
  // Card stacks: each pane holds a stack of cards and shows one. `layout` is what each pane shows
  // right now ("" on its new card page), which is all the rest of the page needs to know.
  const [choices, setChoices] = useState<QuadChoice[]>([]),
    [stacks, setStacks] = useState<QuadStack[]>(() => Array.from({ length: panes }, () => emptyStack<string>()));
  const layout = useMemo(() => stacks.map((stack) => visibleCard(stack) ?? ""), [stacks]);
  const stacksNow = useRef(stacks);
  stacksNow.current = stacks;
  const [ready, setReady] = useState(false),
    [error, setError] = useState(""),
    [notice, setNotice] = useState("");
  const [mobile, setMobile] = useState(false),
    [active, setActive] = useState(0),
    [expanded, setExpanded] = useState<number | null>(null);
  // Booker Bot's "this pane": the one last clicked, tapped or typed in. Unlike `active`, scrolling
  // another pane to read it does not move it. A phone shows one pane, so there it is that one.
  const [touched, setTouched] = useState(0);
  const observedNames = useRef(new Map<string, string>());
  const restored = useRef(false),
    root = useRef<HTMLDivElement>(null);
  const [skipHandlers, setSkipHandlers] = useState<Array<(() => void) | null>>(() => Array(panes).fill(null));
  const registerSkip = useMemo(
    () =>
      Array.from(
        { length: panes },
        (_, index) => (handler: (() => void) | null) =>
          setSkipHandlers((current) => current.map((value, i) => (i === index ? handler : value))),
      ),
    [panes],
  );
  const storageKey = quadLayoutStorageKey(props.accountId, !!dual),
    stacksKey = quadStacksStorageKey(props.accountId, !!dual);
  const { observe } = useDmSound(props.bootstrap!.member!.id);
  useEffect(() => {
    // #493: two chats fit from 600px (an open folding phone); below that, one at a time.
    const media = matchMedia(dual ? "(max-width:599px)" : "(max-width:760px)");
    const update = () => setMobile(media.matches);
    update();
    media.addEventListener("change", update);
    return () => media.removeEventListener("change", update);
  }, [dual]);
  // #492: opening Dual view turns it on for this device; Single chat turns it off.
  useEffect(() => {
    if (dual) chooseDualView(true);
    noteFeature(dual ? "dual-layout" : "quad-layout");
    noteFeature(window.matchMedia(CHAT_PHONE_QUERY).matches ? "device:phone" : "device:desktop");
  }, [dual]);
  useEffect(() => {
    let cancelled = false;
    const load = async () => {
      try {
        const response = await fetch("/api/chat/quad-options", { cache: "no-store" });
        if (response.status === 401 || response.status === 403) {
          setChoices([]);
          setConversations([]);
          setStacks(Array.from({ length: panes }, () => emptyStack<string>()));
          window.location.replace("/chat/login");
          return;
        }
        if (!response.ok) throw Error("Could not refresh conversations. Try again shortly.");
        const data = (await response.json()) as {
          accountId: string;
          rooms: ChatRoom[];
          conversations: DirectConversation[];
          /** #406: apps a pane may show (the Reader), decided on the server. */
          apps?: string[];
          /** #506: live video is set up, so a pane may show just a room's live video. */
          stageVideo?: boolean;
          /** #660: a pane may show the member's whole Direct messages list. */
          dms?: boolean;
        };
        if (cancelled) return;
        if (data.accountId !== props.accountId) {
          setChoices([]);
          setConversations([]);
          window.location.reload();
          return;
        }
        const namesChanged = data.conversations.some(
          (row) =>
            observedNames.current.has(row.otherId) &&
            observedNames.current.get(row.otherId) !== row.otherName,
        );
        observedNames.current = new Map(data.conversations.map((row) => [row.otherId, row.otherName]));
        if (namesChanged)
          window.dispatchEvent(
            new CustomEvent("chat-peer-names-changed", { detail: { memberId: props.bootstrap?.member?.id } }),
          );
        const next = quadChoices(data.rooms, data.conversations ?? [], data.apps ?? [], !!data.stageVideo, !!data.dms);
        setChoices(next);
        setConversations(data.conversations ?? []);
        observe(data.conversations ?? []);
        if (!restored.current) {
          restored.current = true;
          // The stacks this version saved; else the layout from before stacks (one card per pane),
          // which becomes one-card stacks; else a first layout of the member's rooms.
          const read = (key: string): unknown => {
            try {
              return JSON.parse(localStorage.getItem(key) || "null");
            } catch {
              return null;
            }
          };
          setStacks(
            quadStacksFromSaved(
              read(stacksKey),
              read(storageKey),
              next,
              panes,
              next
                .filter((c) => c.room)
                .slice(0, panes)
                .map((c) => c.key),
            ),
          );
        } else setStacks((current) => validateQuadStacks(current, next, panes));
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
  }, [updates, props.accountId, props.bootstrap?.member?.id, storageKey, stacksKey, observe, panes]);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(stacksKey, JSON.stringify(quadStacksToSaved(stacks)));
      // What each pane shows, one key per pane, as before stacks: Six starts from it, and a browser
      // still on the version before stacks keeps working.
      localStorage.setItem(storageKey, JSON.stringify(quadStacksToSaved(stacks).panes.map((pane) => pane.cards[pane.at] ?? "")));
    } catch {
      setNotice("Layout cannot be saved in this browser.");
    }
  }, [stacks, ready, storageKey, stacksKey]);
  const guard = useCallback(() => {
    if (root.current?.querySelector("dialog[open]")) {
      setNotice("Close the open dialog before changing conversations.");
      return false;
    }
    const event = new Event("chat-before-refresh", { cancelable: true });
    window.dispatchEvent(event);
    if (event.defaultPrevented) {
      setNotice("Finish sending or remove pending attachments before changing conversations.");
      return false;
    }
    return true;
  }, []);
  const setStack = (index: number, next: QuadStack) =>
    setStacks((current) => (current[index] === next ? current : validateQuadStacks(current.map((stack, i) => (i === index ? next : stack)), choices, panes)));
  /** The pane's own picker: puts `key` in place of the card being shown ("" takes that card out). */
  function change(index: number, key: string) {
    if (!guard()) return false;
    setNotice("");
    const stack = stacksNow.current[index];
    if (!key) setStack(index, stackRemove(stack));
    else {
      const { stack: next, result } = stackReplace(stack, key, sameKey);
      // Nothing was placed (a full stack on its "full" page): say so, and do not claim otherwise.
      if (result === "full") {
        setNotice(STACK_FULL_NOTE);
        return false;
      }
      setStack(index, next);
    }
    return true;
  }
  /** Adds a card to the pane's stack and shows it (one already there is just shown). */
  function add(index: number, key: string) {
    if (!guard()) return false;
    const { stack, result } = stackAdd(stacksNow.current[index], key, sameKey);
    setNotice(result === "full" ? STACK_FULL_NOTE : "");
    setStack(index, stack);
    return result !== "full";
  }
  /** Moves along the pane's stack. The card being left is closed, so nothing unsent may be lost. */
  function go(index: number, at: number) {
    const stack = stacksNow.current[index];
    if (!onNewCardPage(stack) && !guard()) return false;
    setNotice("");
    setStack(index, stackGo(stack, at));
    return true;
  }
  /**
   * A room for Booker Bot: the card that has it is shown, else it is added, else (a full pane) it
   * takes the place of the card being shown, or of the last card while the "full" page is showing.
   */
  function place(index: number, key: string) {
    if (!guard()) return false;
    setNotice("");
    setStack(index, stackPlace(stacksNow.current[index], key, sameKey).stack);
    return true;
  }
  // #660: the Direct messages panes (each with its own open conversation) and the Unread DMs button.
  const dmCards = useMemo(() => layout.map((key) => key === DMS_QUAD_KEY), [layout]);
  const dmSingle = useMemo(
    () => layout.map((key) => choices.find((c) => c.key === key)?.conversationId ?? null),
    [layout, choices],
  );
  const dms = useMultiViewDms({
    conversations,
    cards: dmCards,
    single: dmSingle,
    active: mobile ? active : (expanded ?? touched),
    guard,
    // An expanded pane hides the others, so the one asked for takes its place.
    focus: (index) => {
      setActive(index);
      setTouched(index);
      setExpanded((now) => (now === null ? null : index));
    },
    onNotice: setNotice,
  });
  // #505: which panes' rooms have live video: one shared check for the page (never one per pane),
  // only where live video is set up, and not on a phone-sized screen (no stage there yet).
  const paneRooms = useMemo(
    () => layout.flatMap((key) => choices.find((c) => c.key === key)?.room ?? []),
    [layout, choices],
  );
  // #523: the video-only panes read their room's state from the same reader (on a phone too; a
  // video pane is only ever offered where live video is set up).
  const videoRooms = useMemo(
    () => layout.flatMap((key) => choices.find((c) => c.key === key)?.video ?? []),
    [layout, choices],
  );
  const menuRooms = choices.flatMap(c => c.room ?? []);
  const stageRooms = useStageLiveRooms(
    ready ? [...(props.stageVideo && !mobile ? menu ? menuRooms.filter(isStageRoom) : paneRooms : []), ...videoRooms] : null,
  );
  const liveRooms = stageRooms.live;
  // #415: the Gainers pane carries the Trader Radio control; the toolbar marker covers the rest.
  const gainersShown = layout.some(
    (key, index) =>
      (mobile ? index === active : expanded === null || expanded === index) &&
      choices.find((c) => c.key === key)?.room === "gainers",
  );
  const actions = (
    <>
        {/* #420: themes and colours are in Profile settings (its Look section). */}
        {!juniper && (<button onClick={() => window.dispatchEvent(new Event("chat-open-profile-settings"))}>
          Profile settings</button>)}
        <button
          onClick={() => {
            if (guard()) window.dispatchEvent(new Event("chat-refresh-app"));
          }}
        >
          Refresh app
        </button>
    </>
  );
  const indicators = (
    <>
        {/* #660: the single chat's Unread DMs button, with the same number. The wrapper (no box of its
            own) keeps the toolbar's plain button look off it, so it stays red. */}
        {member && (
          <span style={{ display: "contents" }}>
            <UnreadDmsButton shape={mobile ? "phone" : "header"} onShow={dms.show} />
          </span>
        )}
        {/* #415: a pause marker while Trader Radio plays and no Gainers pane is on screen. */}
        {!gainersShown && <ChatRadio shape="pill" />}
    </>
  );
  const tools = (
    <>
        {/* Booker Bot, for whoever has it in the single chat. Its actions name the pane they act on. */}
        {props.helperOn && props.accountId && (
          <MultiViewHelp
            accountId={props.accountId}
            initialTheme={props.initialTheme}
            root={root}
            host={{
              unit: "pane",
              view: dual ? "dual" : "quad",
              rooms: ready ? "ready" : error ? "failed" : "loading",
              allowedRooms: choices.flatMap((c) => (c.room ? [c.room] : [])),
              hasMember: !!member,
              canAccessSuperstar: choices.some((c) => c.app === "superstar"),
              panes: layout.map((key, index) => {
                const choice = choices.find((c) => c.key === key);
                return {
                  label: choice?.label ?? null,
                  room: choice?.room ?? null,
                  jumpToLatest: choice && !choice.app && !choice.video && !choice.gainersTable ? skipHandlers[index] : null,
                  // Card stacks: the rooms further back in this pane's stack, and whether it is full.
                  stacked: stacks[index].cards.flatMap((card) => (card === key ? [] : (choices.find((c) => c.key === card)?.room ?? []))),
                  full: stackIsFull(stacks[index]),
                  replaces: stackIsFull(stacks[index]) ? (choices.find((c) => c.key === (key || stacks[index].cards.at(-1)))?.label ?? null) : null,
                };
              }),
              active: mobile ? active : expanded ?? touched,
              guard,
              // An expanded pane hides the others, so the one asked for takes its place.
              focus: (index) => {
                setActive(index);
                setTouched(index);
                setExpanded((now) => (now === null ? null : index));
              },
              place: (index, room) => place(index, `room:${room}`),
            }}
          />
        )}
    </>
  );
  return (
    <div
      className={`${publicStyles.themeScope} ${styles.page}`}
      data-theme={theme}
      data-palette={palette}
      data-panes={panes}
      ref={root}
    >
      <ChatProfileSettings accountId={props.accountId} member={member ?? null} showYourAi={props.showYourAi} />
      <ChatAppControls version={props.appVersion ?? "development"} />
      {/* Big news: one card under the toolbar, until it is opened or closed. */}
      {member && ready && (
        <PanelErrorBoundary key={`news-${member.id}`} name="Big news" label="Big news" variant="floating">
          <BigNewsLater mayLeave={guard} />
        </PanelErrorBoundary>
      )}
      {/* #669: the count in the browser tab's title and the red dot on its icon. */}
      {member && <ChatTabCount memberName={member.display_name} />}
      {/* #668: the red Go Live alert, for a webinar in a room that is on no pane (computer only). */}
      {member && !mobile && (
        <GoLiveAlertStack
          memberId={member.id}
          accountId={props.accountId}
          on={ready}
          viewingRooms={[...paneRooms, ...videoRooms]}
          allowedRooms={props.allowedRooms}
        />
      )}
      {member && props.accountId && choices.some((c) => c.app === "live-chart") && (
        <PanelErrorBoundary name="Price alerts" variant="floating"><PriceAlerts key={props.accountId} me={props.accountId} /></PanelErrorBoundary>
      )}
      <header data-news-header className={styles.toolbar}>
        {juniper ? (
          <Bar theme={theme} view={dual ? "Dual" : "Quad"} guard={guard} member={member} updates={!!props.bootstrap?.featureChannel} superstar={choices.some(c => c.app === "superstar")} actions={actions}>
            {indicators}{tools}
          </Bar>
        ) : (
          <>
        <a
          href="/chat"
          onClick={(e) => {
            if (!guard()) e.preventDefault();
            else if (dual) chooseDualView(false);
          }}
        >
          ← Single chat
        </a>
        <h1>{dual ? "Dual view" : "Quad view"}</h1>
        {indicators}
        {/* #379: Six is a sibling view; offered only where three cards across fit. */}
        {!dual && (
          <a
            className={styles.sixLink}
            href="/chat/six"
            onClick={(e) => {
              if (!guard()) e.preventDefault();
            }}
          >
            Six view →
          </a>
        )}
        {actions}{tools}
          </>
        )}
      </header>
      {(error || notice) && (
        <p className={styles.notice} role="status">
          {error || notice}
        </p>
      )}
      <nav className={styles.tabs} aria-label="Choose visible conversation">
        {layout.map((key, i) => (
          <button key={i} aria-pressed={active === i} onClick={() => setActive(i)}>
            {choices.find((c) => c.key === key)?.label || `Pane ${i + 1}`}
          </button>
        ))}
      </nav>
      {!ready ? (
        <p role="status">{error || "Loading your conversations…"}</p>
      ) : (
        <StageRoomsContext.Provider value={stageRooms}>
        <div className={styles.grid} data-menu={menu ?? undefined} data-expanded={expanded !== null}>
          {menu && <MultiNav gainers={choices.some(c => c.gainersTable)} shape={menu} rooms={menuRooms} memberId={member?.id}
            isAdmin={props.isAdmin} studioHost={props.studioHost} studioMemberRooms={props.studioMemberRooms}
            live={liveRooms} active={(expanded ?? touched)} shown={layout.map(key => key.startsWith("room:") ? key.slice(5) : key)}
            guard={guard} dms={props.canUseDms === false ? undefined : dms.show}
            place={(index, room) => place(index, room === "gainers-table" ? room : `room:${room}`)}
            focus={index => {
              setActive(index);
              setTouched(index);
              setExpanded(now => now === null ? null : index);
              requestAnimationFrame(() => {
                const pane = root.current?.querySelector<HTMLElement>(`[data-menu-pane="${index + 1}"]`);
                const input = pane?.querySelector<HTMLElement>("textarea:not(:disabled)");
                // Nowhere to type here: the pane itself takes the focus, never its room picker, which a key would change.
                (input ?? pane)?.focus({ preventScroll: true });
              });
            }}
          />}
          {layout.map((key, index) => {
            const choice = choices.find((c) => c.key === key);
            const visible = mobile ? index === active : expanded === null || expanded === index;
            const stack = stacks[index];
            return (
              <section
                key={index}
                className={styles.pane}
                  data-menu-pane={menu ? index + 1 : undefined}
                  tabIndex={menu ? -1 : undefined}
                  data-current={menu && (expanded ?? touched) === index || undefined}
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
                aria-label={`Pane ${index + 1}: ${choice?.label ?? "Choose a conversation"}`}
              >
                <CardStackFrame
                  place={`pane ${index + 1}`}
                  labels={stack.cards.map((card) => choices.find((c) => c.key === card)?.label ?? "Card")}
                  at={stack.at}
                  full={stackIsFull(stack)}
                  cardKey={key}
                  memoryKey={`${dual ? "dual" : "quad"}:${index}`}
                  onGo={(at) => go(index, at)}
                  onRemove={() => change(index, "")}
                  headerClassName={styles.paneHeader}
                  bodyClassName={styles.body}
                  header={<>
                  {juniper && <Card theme={theme} number={index + 1} name={choice?.room ?? choice?.app ?? (choice?.video ? "video" : choice?.gainersTable ? choice.key : "chat")} />}
                  <label className={styles.selectLabel}>
                    <span className={styles.srOnly}>Conversation in pane {index + 1}</span>
                    <select value={key} onChange={(e) => change(index, e.target.value)}>
                      <option value="">Choose a conversation</option>
                      <QuadChoiceOptions choices={choices} openDms={dms.open} />
                    </select>
                  </label>
                  {/* #505: this pane's room is live: Watch live opens the stage in a tab of its own. */}
                  {choice?.room && !mobile && liveRooms.has(choice.room) && (
                    <StageWatchLive room={choice.room} roomLabel={choice.label} juniper={juniper} compact />
                  )}
                  {choice?.room === "gainers" && <ChatRadio room shape="pane" />}
                  {choice?.room === "gainers" && (
                    <button
                      className={styles.popout}
                      aria-label="Pop out Gainers"
                      title="Pop out Gainers"
                      onClick={() =>
                        setNotice(
                          openChatPopout("gainers")
                            ? ""
                            : "Your browser blocked the Gainers window. Allow popups and try again.",
                        )
                      }
                    >
                      ↗
                    </button>
                  )}
                  {!choice?.app && !choice?.video && !choice?.gainersTable && (
                    <SkipLatestButton
                      disabled={!choice || !skipHandlers[index]}
                      onClick={() => skipHandlers[index]?.()}
                    />
                  )}
                  <button
                    className={styles.expand}
                    aria-label={
                      expanded === index
                        ? dual
                          ? "Restore two panes"
                          : "Restore four panes"
                        : `Expand pane ${index + 1}`
                    }
                    onClick={() => setExpanded(expanded === index ? null : index)}
                  >
                    {expanded === index ? "⊞" : "⤢"}
                  </button>
                  </>}
                >
                  {(resume) => (
                  <PanelErrorBoundary
                    key={key || "empty"}
                    name={`Quad pane ${index + 1}`}
                    detail={key || undefined}
                    reloadNote={OTHER_PANES_RELOAD_NOTE}
                    {...(choice?.app === "trading-desk" ? DESK_FALLBACK : null)}
                  >
                  {choice?.app ? (
                    (() => {
                      const App = APP_COMPONENTS[choice.app];
                      return <App key={key} active={active === index} visible={visible} />;
                    })()
                  ) : choice?.video ? (
                    <LiveVideoCard key={key} room={choice.video} visible={visible} />
                  ) : choice?.gainersTable ? (
                    <GainersTableCardBody key={key} visible={visible} />
                  ) : choice?.dms ? (
                    <DmInboxCard
                      conversations={dms.openable}
                      openId={dms.open[index]}
                      onOpen={(id) => dms.openConversation(index, id)}
                      onBack={() => dms.back(index)}
                      visible={visible}
                      active={active === index}
                      chat={props}
                      allowedRooms={choices.flatMap((c) => (c.room ? [c.room] : []))}
                      onSkipLatest={registerSkip[index]}
                      onPrivateMessage={(id) => {
                        if (!dms.message(index, id))
                          setNotice("Start a new DM in Single chat; it will then appear in the picker.");
                      }}
                    />
                  ) : choice ? (
                    <PublicChat
                      key={key}
                      {...props}
                      allowedRooms={choices.flatMap((c) => (c.room ? [c.room] : []))}
                      room={choice.room ?? props.room}
                      bootstrap={{
                        ...props.bootstrap!,
                        room: choice.room ?? props.room,
                        // As on a Six card (cardComponents.tsx): the page's own landing spot is out
                        // of date by the time a card comes back, so a pane asks for its own (D-676).
                        opening: undefined,
                        messages: [],
                        reactions: [],
                        counts: {},
                      }}
                      pane={{
                        visible,
                        active: active === index,
                        onSkipLatest: registerSkip[index],
                        conversationId: choice.conversationId,
                        ...resume,
                        onPrivateMessage: (id) => {
                          const dm = choices.find((c) => c.otherId === id);
                          if (dm) {
                            const inCard = dms.open.indexOf(dm.conversationId ?? "");
                            const existing = inCard >= 0 ? inCard : layout.indexOf(dm.key);
                            if (existing >= 0) {
                              setActive(existing);
                              if (!mobile) setExpanded(existing);
                            } else place(index, dm.key);
                          } else
                            setNotice("Start a new DM in Single chat; it will then appear in the picker.");
                        },
                      }}
                    />
                  ) : !stack.cards.length ? (
                    // An empty pane, as it always was: the list in its top bar is where to choose.
                    <div className={styles.empty} data-pane-empty>
                      {choices.some((c) => c.app)
                        ? "Choose a room, an existing DM or an app above."
                        : "Choose a room or an existing DM above."}
                      <small>Only conversations you can access appear here.</small>
                    </div>
                  ) : (
                    <NewCardBox pane={index} choices={choices} openDms={dms.open} full={stackIsFull(stack)} onAdd={(next) => add(index, next)} />
                  )}
                  </PanelErrorBoundary>
                  )}
                </CardStackFrame>
              </section>
            );
          })}
        </div>
        </StageRoomsContext.Provider>
      )}
    </div>
  );
}
export default function QuadChat(props: PublicChatProps & { dual?: boolean }) {
  return (
    <ChatUpdatesProvider
      accountId={props.accountId}
      initialMember={props.bootstrap?.member ?? null}
      room={props.room}
      rooms={props.allowedRooms}
      serverSession={!!props.serverSession}
      pollingRoom
    >
      {/* #498: one bell read for the page; each pane's own provider reuses this one (as in the Six
          view, #494), so Quad reads the bell once, not four times, and Dual once, not twice. */}
      <ChatActivityProvider memberId={props.bootstrap?.member?.id}>
        <QuadContents {...props} />
      </ChatActivityProvider>
    </ChatUpdatesProvider>
  );
}
