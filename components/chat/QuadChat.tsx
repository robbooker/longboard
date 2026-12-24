"use client";
import dynamic from "next/dynamic";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { openChatPopout } from "@/lib/chatPopout";
import SkipLatestButton from "./SkipLatestButton";
import PublicChat, { type PublicChatProps } from "./PublicChat";
import { ChatUpdatesProvider, useChatUpdates, useChatIdentity } from "./ChatUpdates";
import { ChatActivityProvider } from "./ChatActivityContext";
import { DMS_QUAD_KEY, quadChoices, validateQuadLayout, type QuadChoice } from "@/lib/chatQuad";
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
const LiveVideoCard = dynamic(() => import("./cards/LiveVideoCard"), { ssr: false });
import ChatRadio from "./ChatRadio";
import StageWatchLive from "./StageWatchLive";
import { APP_COMPONENTS } from "./cards/cardComponents";
import PanelErrorBoundary from "./PanelErrorBoundary";
import { DESK_FALLBACK, OTHER_PANES_RELOAD_NOTE } from "@/lib/chatPanelErrors";
import { useChatTheme } from "./room/useChatTheme";
import { chooseDualView } from "@/lib/chatDualView";
import { CHAT_PHONE_QUERY } from "@/lib/chatPhoneNav";
import { noteFeature } from "@/lib/chatUsage";
import { StageRoomsContext, useStageLiveRooms } from "./hooks/useStageLiveRooms";
import publicStyles from "./PublicChat.module.css";
import styles from "./QuadChat.module.css";
// #492: Dual view is this page with two panes side by side.
function QuadContents({ dual, ...props }: PublicChatProps & { dual?: boolean }) {
  const panes = dual ? 2 : 4;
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
  // #660: the conversation list itself, for the Direct messages panes and the Unread DMs button.
  const [conversations, setConversations] = useState<DirectConversation[]>([]);
  const [choices, setChoices] = useState<QuadChoice[]>([]),
    [layout, setLayout] = useState<string[]>(() => Array(panes).fill(""));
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
  const storageKey = `${dual ? "rb-chat-dual-v1" : "rb-chat-quad-v1"}:${props.accountId}`;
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
          setLayout(Array(panes).fill(""));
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
          let saved: unknown;
          try {
            saved = JSON.parse(localStorage.getItem(storageKey) || "null");
          } catch {}
          setLayout(
            validateQuadLayout(
              saved ??
                next
                  .filter((c) => c.room)
                  .slice(0, panes)
                  .map((c) => c.key),
              next,
              panes,
            ),
          );
        } else setLayout((current) => validateQuadLayout(current, next, panes));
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
  }, [updates, props.accountId, props.bootstrap?.member?.id, storageKey, observe, panes]);
  useEffect(() => {
    if (!ready) return;
    try {
      localStorage.setItem(storageKey, JSON.stringify(layout));
    } catch {
      setNotice("Layout cannot be saved in this browser.");
    }
  }, [layout, ready, storageKey]);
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
  function change(index: number, key: string) {
    if (!guard()) return false;
    setNotice("");
    setLayout((current) =>
      validateQuadLayout(
        current.map((v, i) => (i === index ? key : v)),
        choices,
        panes,
      ),
    );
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
  const stageRooms = useStageLiveRooms(
    ready ? [...(props.stageVideo && !mobile ? paneRooms : []), ...videoRooms] : null,
  );
  const liveRooms = stageRooms.live;
  // #415: the Gainers pane carries the Trader Radio control; the toolbar marker covers the rest.
  const gainersShown = layout.some(
    (key, index) =>
      (mobile ? index === active : expanded === null || expanded === index) &&
      choices.find((c) => c.key === key)?.room === "gainers",
  );
  return (
    <div
      className={`${publicStyles.themeScope} ${styles.page}`}
      data-theme={theme}
      data-palette={palette}
      data-panes={panes}
      ref={root}
    >
      <ChatProfileSettings accountId={props.accountId} member={member ?? null} />
      <ChatAppControls version={props.appVersion ?? "development"} />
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
      <header className={styles.toolbar}>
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
        {/* #660: the single chat's Unread DMs button, with the same number. The wrapper (no box of its
            own) keeps the toolbar's plain button look off it, so it stays red. */}
        {member && (
          <span style={{ display: "contents" }}>
            <UnreadDmsButton shape={mobile ? "phone" : "header"} onShow={dms.show} />
          </span>
        )}
        {/* #415: a pause marker while Trader Radio plays and no Gainers pane is on screen. */}
        {!gainersShown && <ChatRadio shape="pill" />}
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
        {/* #420: themes and colours are in Profile settings (its Look section). */}
        <button onClick={() => window.dispatchEvent(new Event("chat-open-profile-settings"))}>
          Profile settings
        </button>
        <button
          onClick={() => {
            if (guard()) window.dispatchEvent(new Event("chat-refresh-app"));
          }}
        >
          Refresh app
        </button>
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
                  jumpToLatest: choice && !choice.app && !choice.video ? skipHandlers[index] : null,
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
              place: (index, room) => change(index, `room:${room}`),
            }}
          />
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
        <div className={styles.grid} data-expanded={expanded !== null}>
          {layout.map((key, index) => {
            const choice = choices.find((c) => c.key === key);
            const visible = mobile ? index === active : expanded === null || expanded === index;
            return (
              <section
                key={index}
                className={styles.pane}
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
                <header className={styles.paneHeader}>
                  <label className={styles.selectLabel}>
                    <span className={styles.srOnly}>Conversation in pane {index + 1}</span>
                    <select value={key} onChange={(e) => change(index, e.target.value)}>
                      <option value="">Choose a conversation</option>
                      {choices.map((c) =>
                        c.app || c.video ? null : (
                          <option
                            key={c.key}
                            value={c.key}
                            // #660: the Direct messages list may be on more than one pane; a
                            // conversation open in one of them is in use, like one on a pane.
                            disabled={
                              (!c.dms && layout.includes(c.key) && c.key !== key) ||
                              (!!c.conversationId && dms.open.includes(c.conversationId))
                            }
                          >
                            {c.room ? "# " : ""}
                            {c.label}
                          </option>
                        ),
                      )}
                      {/* #406: apps from the sidebar's Apps section (the Reader). */}
                      {choices.some((c) => c.app) && (
                        <optgroup label="Apps">
                          {choices.map((c) =>
                            c.app ? (
                              <option
                                key={c.key}
                                value={c.key}
                                disabled={layout.includes(c.key) && c.key !== key}
                              >
                                {c.label}
                              </option>
                            ) : null,
                          )}
                        </optgroup>
                      )}
                      {/* #506: just a room's live video (the webinar), with no chat. */}
                      {choices.some((c) => c.video) && (
                        <optgroup label="Live video only">
                          {choices.map((c) =>
                            c.video ? (
                              <option
                                key={c.key}
                                value={c.key}
                                disabled={layout.includes(c.key) && c.key !== key}
                              >
                                {c.label}
                              </option>
                            ) : null,
                          )}
                        </optgroup>
                      )}
                    </select>
                  </label>
                  {/* #505: this pane's room is live: Watch live opens the stage in a tab of its own. */}
                  {choice?.room && !mobile && liveRooms.has(choice.room) && (
                    <StageWatchLive room={choice.room} roomLabel={choice.label} compact />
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
                  {!choice?.app && !choice?.video && (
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
                </header>
                <div className={styles.body}>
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
                        // The server-rendered landing spot belongs to the page's room only.
                        opening: choice.room === props.bootstrap?.room ? props.bootstrap?.opening : undefined,
                        messages: [],
                        reactions: [],
                        counts: {},
                      }}
                      pane={{
                        visible,
                        active: active === index,
                        onSkipLatest: registerSkip[index],
                        conversationId: choice.conversationId,
                        onPrivateMessage: (id) => {
                          const dm = choices.find((c) => c.otherId === id);
                          if (dm) {
                            const inCard = dms.open.indexOf(dm.conversationId ?? "");
                            const existing = inCard >= 0 ? inCard : layout.indexOf(dm.key);
                            if (existing >= 0) {
                              setActive(existing);
                              if (!mobile) setExpanded(existing);
                            } else change(index, dm.key);
                          } else
                            setNotice("Start a new DM in Single chat; it will then appear in the picker.");
                        },
                      }}
                    />
                  ) : (
                    <div className={styles.empty}>
                      {choices.some((c) => c.app)
                        ? "Choose a room, an existing DM or an app above."
                        : "Choose a room or an existing DM above."}
                      <small>Only conversations you can access appear here.</small>
                    </div>
                  )}
                  </PanelErrorBoundary>
                </div>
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
