"use client";
// #542 The chat-only window (/chat/popout?room=<slug>): one room's chat by itself, for an admin
// presenting a live webinar. A slim header (the room's name, a LIVE mark while its live video is
// on, Latest) over the room's own message list and message box. Nothing else: no sidebar, no room
// switcher, no video, no DMs.
// The chat is the same PublicChat pane a Six view card shows, so messages, reactions, replies,
// mentions, edits, deletes and an admin's message menu all behave as they do in the room. It marks
// the room read the way the room's own tab does (only while this window is showing and at the
// newest message), and it is counted once among the people online, however many windows are open.
// The page is for chat admins only; app/chat/popout/page.tsx decides that on the server.
import { useCallback, useEffect, useRef, useState } from "react";
import { CHAT_ROOMS } from "@/lib/publicChat";
import { isStageRoom, stageLiveBadge } from "@/lib/chatStageLive";
import { noteFeature } from "@/lib/chatUsage";
import { ChatUpdatesProvider } from "../ChatUpdates";
import ChatAppControls from "../ChatAppControls";
import PublicChat, { type PublicChatProps } from "../PublicChat";
import SkipLatestButton from "../SkipLatestButton";
import { useStageStatus } from "../hooks/useStageStatus";
import { useChatTheme } from "../room/useChatTheme";
import publicStyles from "../PublicChat.module.css";
import styles from "./ChatOnlyWindow.module.css";

/** How long the "private messages are in the main chat" line stays. */
const NOTICE_MS = 6000;

function Contents(props: PublicChatProps) {
  const { room } = props;
  const { theme, palette } = useChatTheme(props.initialTheme, props.accountId);
  const roomLabel = CHAT_ROOMS.find((option) => option.slug === room)?.label ?? room;
  // The room's live video, asked the way the room itself asks: once when the window opens and when
  // the room's "stage" signal arrives; never on a timer, and not at all where there is no live video.
  const stage = useStageStatus(props.stageVideo && isStageRoom(room) ? room : null);
  const live = stageLiveBadge(!!props.stageVideo, stage.state);
  const [skipLatest, setSkipLatest] = useState<(() => void) | null>(null);
  const onSkipLatest = useCallback((handler: (() => void) | null) => setSkipLatest(() => handler), []);
  const [notice, setNotice] = useState("");
  const noticeTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const onPrivateMessage = useCallback(() => {
    setNotice("Private messages are in the main chat window.");
    if (noticeTimer.current) clearTimeout(noticeTimer.current);
    noticeTimer.current = setTimeout(() => setNotice(""), NOTICE_MS);
  }, []);
  useEffect(() => {
    noteFeature("popout");
  }, []);
  useEffect(
    () => () => {
      if (noticeTimer.current) clearTimeout(noticeTimer.current);
    },
    [],
  );
  return (
    <div
      className={`${publicStyles.themeScope} ${styles.window} ${props.fontVariableClass}`}
      data-theme={theme}
      data-palette={palette}
      data-chat-only={room}
    >
      <ChatAppControls version={props.appVersion ?? "development"} />
      <header className={styles.header}>
        <h1 className={styles.title} title={roomLabel}>
          <span aria-hidden="true"># </span>
          {roomLabel}
        </h1>
        {live && (
          <span className={styles.live} role="status" data-chat-only-live>
            <i aria-hidden="true" />
            LIVE
          </span>
        )}
        <span className={styles.spacer} />
        <SkipLatestButton
          className={styles.latest}
          label="Latest"
          disabled={!skipLatest}
          onClick={() => skipLatest?.()}
        />
      </header>
      {notice && (
        <p className={styles.notice} role="status" data-chat-only-notice>
          {notice}
        </p>
      )}
      <div className={styles.body}>
        <PublicChat {...props} pane={{ visible: true, active: true, onSkipLatest, onPrivateMessage }} />
      </div>
    </div>
  );
}

export default function ChatOnlyWindow(props: PublicChatProps) {
  return (
    // One room's updates, as a Six view card has them: live over Ably, with polling as the fallback.
    <ChatUpdatesProvider
      accountId={props.accountId}
      room={props.room}
      rooms={[props.room]}
      serverSession={!!props.serverSession}
      pollingRoom
    >
      <Contents {...props} />
    </ChatUpdatesProvider>
  );
}
