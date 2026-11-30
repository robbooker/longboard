"use client";
// #573 The pop-out host panel (/chat/host-panel?room=<slug>): two columns, no video, for chat
// admins running a webinar from StreamYard or similar.
//  - Left column (host tools): Watching (collapsible, virtualized, closed by default), Past webinars,
//    Hands up (live via /api/chat/stage/hand + stage signals), Poll (reusing ChatPollComposer +
//    live open poll tallies), and Stock on screen (reusing StageOnScreenControl).
//  - Right column: Room chat, reusing PublicChat in pop-out pane mode (identical to ChatOnlyWindow).
//  - Narrow window (<= 640px): stacks tools above chat, with tools collapsible.
import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";
import {
  CHAT_STAGE_EVENT,
  isStageRoom,
  parseStageOnScreen,
  stageLiveBadge,
  type ChatStageEventDetail,
} from "@/lib/chatStageLive";
import type { StageHand } from "@/lib/chatStageHand";
import { ChatUpdatesProvider } from "../ChatUpdates";
import ChatAppControls from "../ChatAppControls";
import { ChatPollProvider } from "../ChatPoll";
import PublicChat, { type PublicChatProps } from "../PublicChat";
import SkipLatestButton from "../SkipLatestButton";
import { useStageStatus } from "../hooks/useStageStatus";
import { useChatTheme } from "../room/useChatTheme";
import StageAttendeesPanel from "../stage/StageAttendeesPanel";
import StageHands from "../stage/StageHands";
import StageOnScreenControl from "../stage/StageOnScreenControl";
import HostPanelPolls from "./HostPanelPolls";
import publicStyles from "../PublicChat.module.css";
import styles from "./HostPanelWindow.module.css";

const NOTICE_MS = 6000;

/**
 * Admin-only hands hook for the video-less host panel: reads raised hands from GET /api/chat/stage/hand
 * and refreshes on stage hand/attendee/lifecycle signals (never on a per-second timer).
 */
function useHostStageHands(room: ChatRoom, videoEnabled: boolean, live: boolean) {
  const [hands, setHands] = useState<StageHand[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  const load = useCallback(
    async (signal?: AbortSignal) => {
      if (!videoEnabled) {
        setHands([]);
        return;
      }
      try {
        const res = await fetch(`/api/chat/stage/hand?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
          signal,
        });
        if (!res.ok) return;
        const body = (await res.json()) as { hands?: StageHand[] };
        if (signal?.aborted) return;
        setHands(Array.isArray(body.hands) ? body.hands : []);
      } catch {
        // Keep last known list if a transient error happens.
      }
    },
    [room, videoEnabled],
  );

  useEffect(() => {
    const controller = new AbortController();
    void load(controller.signal);
    const schedule = () => {
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void load(controller.signal), 120);
    };
    const onStage = (event: Event) => {
      const detail = (event as CustomEvent<ChatStageEventDetail>).detail;
      if (detail?.room !== room || detail.onScreen) return;
      schedule();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") schedule();
    };
    window.addEventListener(CHAT_STAGE_EVENT, onStage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(debounce.current);
      controller.abort();
      window.removeEventListener(CHAT_STAGE_EVENT, onStage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [room, live, load]);

  const post = useCallback(
    async (body: Record<string, unknown>, failed: string) => {
      setBusy(true);
      setError("");
      try {
        const response = await fetch("/api/chat/stage/hand", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          cache: "no-store",
          body: JSON.stringify({ room, ...body }),
        });
        if (!response.ok) {
          setError(failed);
          return;
        }
        await load();
      } catch {
        setError(failed);
      } finally {
        setBusy(false);
      }
    },
    [room, load],
  );

  const lower = useCallback(
    (hand: StageHand) => void post({ identities: hand.identities, raised: false }, "Couldn’t lower that hand. Please try again."),
    [post],
  );
  const lowerAll = useCallback(
    () => void post({ all: true, raised: false }, "Couldn’t lower the hands. Please try again."),
    [post],
  );

  return { hands, busy, error, lower, lowerAll };
}

type HostPanelProps = PublicChatProps & {
  canCreatePolls: boolean;
};

function Contents(props: HostPanelProps) {
  const { room, canCreatePolls } = props;
  const { theme, palette } = useChatTheme(props.initialTheme, props.accountId);
  const roomLabel = CHAT_ROOMS.find((option) => option.slug === room)?.label ?? room;
  const videoEnabled = !!props.stageVideo && isStageRoom(room);
  const stage = useStageStatus(videoEnabled ? room : null);
  const live = stageLiveBadge(!!props.stageVideo, stage.state);
  const hands = useHostStageHands(room, videoEnabled, live);

  const [toolsOpen, setToolsOpen] = useState(true);
  const [skipLatest, setSkipLatest] = useState<(() => void) | null>(null);
  const onSkipLatest = useCallback((handler: (() => void) | null) => setSkipLatest(() => handler), []);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPrivateMessage = useCallback(() => {
    setNotice("Private messages are in the main chat window.");
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), NOTICE_MS);
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );

  // Stock on screen control (reuses POST /api/chat/stage/on-screen + StageOnScreenControl).
  const [hostBusy, setHostBusy] = useState(false);
  const [hostError, setHostError] = useState("");
  const setForEveryone = async (symbol: string | null) => {
    setHostBusy(true);
    setHostError("");
    try {
      const response = await fetch("/api/chat/stage/on-screen", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        cache: "no-store",
        body: JSON.stringify({ room, symbol }),
      });
      const body = (await response.json().catch(() => null)) as { onScreen?: unknown; error?: unknown } | null;
      const onScreen = response.ok ? parseStageOnScreen(body?.onScreen) : null;
      if (!onScreen) {
        setHostError(
          body?.error === "not_started"
            ? "This room’s live video isn’t set up yet. Open the stage once to set up the stream key, then try again."
            : "Couldn’t change the stock on screen. Please try again.",
        );
        return false;
      }
      const detail: ChatStageEventDetail = { room, onScreen };
      window.dispatchEvent(new CustomEvent(CHAT_STAGE_EVENT, { detail }));
      return true;
    } catch {
      setHostError("Couldn’t change the stock on screen. Please try again.");
      return false;
    } finally {
      setHostBusy(false);
    }
  };

  return (
    <div
      className={`${publicStyles.themeScope} ${styles.window} ${props.fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-host-panel={room}
    >
      <ChatAppControls version={props.appVersion ?? "development"} />
      <header className={styles.header}>
        <h1 className={styles.title} title={roomLabel}>
          <span aria-hidden="true"># </span>
          {roomLabel}
        </h1>
        {live ? (
          <span className={styles.live} role="status" data-host-panel-live="live">
            <i aria-hidden="true" />
            LIVE
          </span>
        ) : (
          <span className={styles.notLive} role="status" data-host-panel-live="off">
            Not live
          </span>
        )}
        <span className={styles.spacer} />
        <button
          type="button"
          className={`${styles.headerButton} ${styles.toolsToggle}`}
          aria-expanded={toolsOpen}
          data-host-panel-tools-toggle
          onClick={() => setToolsOpen((open) => !open)}
        >
          {toolsOpen ? "Hide tools" : "Host tools"}
        </button>
        <SkipLatestButton
          className={styles.headerButton}
          label="Latest"
          disabled={!skipLatest}
          onClick={() => skipLatest?.()}
        />
      </header>
      {notice && (
        <p className={styles.notice} role="status" data-host-panel-notice>
          {notice}
        </p>
      )}
      <div className={styles.columns}>
        <aside
          className={`${styles.tools} ${!toolsOpen ? styles.toolsCollapsed : ""}`}
          aria-label="Host tools"
          data-host-panel-tools
        >
          {videoEnabled && (
            <StageAttendeesPanel
              room={room}
              live={live}
              viewers={null}
              accountId={props.accountId}
              mode="host-panel"
            />
          )}
          {videoEnabled && (
            <div className={styles.sectionDivider}>
              <StageHands
                hands={hands.hands}
                busy={hands.busy}
                error={hands.error}
                onLower={hands.lower}
                onLowerAll={hands.lowerAll}
              />
            </div>
          )}
          <HostPanelPolls room={room} canCreate={canCreatePolls} />
          {videoEnabled && (
            <section className={styles.stockSection} aria-label="Stock on screen">
              <StageOnScreenControl
                host={stage.onScreen}
                controls={{
                  ready: stage.state !== "off",
                  busy: hostBusy,
                  error: hostError,
                  set: setForEveryone,
                }}
              />
            </section>
          )}
        </aside>
        <div className={styles.chat}>
          <PublicChat {...props} pane={{ visible: true, active: true, onSkipLatest, onPrivateMessage }} />
        </div>
      </div>
    </div>
  );
}

export default function HostPanelWindow(props: HostPanelProps) {
  return (
    <ChatUpdatesProvider
      accountId={props.accountId}
      room={props.room}
      rooms={[props.room]}
      serverSession={!!props.serverSession}
      pollingRoom
    >
      <ChatPollProvider>
        <Contents {...props} />
      </ChatPollProvider>
    </ChatUpdatesProvider>
  );
}
