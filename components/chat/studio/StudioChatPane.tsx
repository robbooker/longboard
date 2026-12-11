"use client";
// Real room chat embedded beside (or below on narrow screens) the Studio picture.
// Modeled directly on components/chat/popout/ChatOnlyWindow.tsx, importing ChatUpdatesProvider,
// PublicChat (pane mode), and SkipLatestButton without modifying any existing file.
import { useCallback, useEffect, useRef, useState } from "react";
import { ChatUpdatesProvider, useChatUpdates } from "../ChatUpdates";
import PublicChat, { type PublicChatProps } from "../PublicChat";
import SkipLatestButton from "../SkipLatestButton";
import styles from "./Studio.module.css";

const NOTICE_MS = 6000;

export type StudioChatPaneProps = Omit<PublicChatProps, "pane" | "stageMode" | "stageVideo"> & {
  liveChat?: boolean;
};

function StudioChatPaneInner({ liveChat, ...props }: StudioChatPaneProps) {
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

  return (
    <section className={styles.chatColumn} aria-label="Room chat" data-studio-chat={props.room}>
      <div className={styles.chatHeader}>
        <h2 className={styles.chatTitle}>Room chat</h2>
        <span className={styles.spacer} />
        <SkipLatestButton
          className={styles.chatLatest}
          label="Latest"
          disabled={!skipLatest}
          onClick={() => skipLatest?.()}
        />
      </div>
      {notice && (
        <p className={styles.chatNotice} role="status">
          {notice}
        </p>
      )}
      <div className={styles.chatBody}>
        <PublicChat
          {...props}
          stageMode={false}
          stageVideo={false}
          pane={{ visible: true, active: true, liveChat, onSkipLatest, onPrivateMessage }}
        />
      </div>
    </section>
  );
}

export default function StudioChatPane(props: StudioChatPaneProps) {
  const sharedUpdates = useChatUpdates();
  if (sharedUpdates) return <StudioChatPaneInner {...props} />;
  return (
    <ChatUpdatesProvider
      accountId={props.accountId}
      room={props.room}
      rooms={[props.room]}
      serverSession={!!props.serverSession}
      pollingRoom
    >
      <StudioChatPaneInner {...props} />
    </ChatUpdatesProvider>
  );
}
