"use client";
import { plainChatText } from "@/lib/chatTextStyle";
import { useId, useState } from "react";
import type { RoomMessagePin } from "@/lib/chatRoomMessagePins";
import type { PublicChatMessage } from "@/lib/publicChat";
import { useChatDisplayName } from "./ChatUpdates";
import { AgentByline } from "./AgentByline";
import styles from "./RoomMessagePins.module.css";
import ChatIcon from "./ChatIcon";
export type MessagePinControls = {
  canManagePins: boolean;
  pinnedIds: ReadonlySet<string>;
  busy: string | null;
  onToggle: (id: string, pinned: boolean) => void;
};
export function canPinMessage(message: PublicChatMessage, controls?: MessagePinControls) {
  return !!controls?.canManagePins && !message.pending && !message.removed && !message.deleted_at;
}
/** A "Pin message" item for the message's ••• menu. */
export function MessagePinButton({
  message,
  controls,
}: {
  message: PublicChatMessage;
  controls?: MessagePinControls;
}) {
  if (!controls || !canPinMessage(message, controls)) return null;
  const pinned = controls.pinnedIds.has(message.id);
  return (
    <button
      type="button"
      disabled={!!controls.busy}
      aria-label={`${pinned ? "Unpin" : "Pin"} message by ${message.author_label}`}
      aria-pressed={pinned}
      onClick={() => controls.onToggle(message.id, pinned)}
    >
      <ChatIcon name="pin" />
      {controls.busy === message.id ? "Saving…" : pinned ? "Unpin message" : "Pin message"}
    </button>
  );
}
function Pin({
  pin,
  onOpen,
  controls,
}: {
  pin: RoomMessagePin;
  onOpen: (pin: RoomMessagePin, trigger: HTMLButtonElement) => void;
  controls: MessagePinControls;
}) {
  const preview = plainChatText(pin.preview, pin.clipped);
  const personalAi = pin.agent?.kind === "personal" ? pin.agent : undefined;
  const author = useChatDisplayName(pin.agent ? null : pin.memberId, pin.agent?.name ?? pin.authorLabel);
  const jumpLabel = personalAi
    ? `Go to pinned message by ${author}, AI: ${preview}`
    : `Go to pinned message by ${author}: ${preview}`;
  return (
    <li data-pinned-message-id={pin.messageId}>
      <button
        type="button"
        data-pin-jump
        className={styles.open}
        onClick={(event) => onOpen(pin, event.currentTarget)}
        aria-label={jumpLabel}
      >
        <div className={styles.authorLine}>
          <strong>{author}</strong>
          {personalAi && <AgentByline agent={personalAi} />}
        </div>
        <span className={styles.preview}>{preview}</span>
      </button>
      {controls.canManagePins && (
        <button
          type="button"
          className={styles.control}
          disabled={!!controls.busy}
          aria-label={`Unpin message by ${author}`}
          onClick={() => controls.onToggle(pin.messageId, true)}
        >
          Unpin
        </button>
      )}
    </li>
  );
}
export default function RoomMessagePins({
  pins,
  controls,
  onOpen,
  error,
  collapsible = false,
}: {
  pins: RoomMessagePin[];
  controls: MessagePinControls;
  onOpen: (pin: RoomMessagePin, trigger: HTMLButtonElement) => void;
  error: string;
  collapsible?: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const contentId = useId();
  if (!pins.length && !error) return null;
  if (collapsible)
    return (
      <aside className={`${styles.strip} ${styles.quad}`} aria-label="Pinned room messages">
        <button
          type="button"
          className={styles.disclosure}
          aria-expanded={expanded}
          aria-controls={contentId}
          disabled={!pins.length}
          onClick={() => setExpanded((value) => !value)}
        >
          <span>
            Pinned messages <span className={styles.count}>{pins.length}/10</span>
          </span>
          <span aria-hidden="true" className={styles.cue}>
            {expanded ? "Hide" : "Show"} <span className={styles.chevron}>⌄</span>
          </span>
        </button>
        <div
          id={contentId}
          className={styles.reveal}
          data-expanded={expanded}
          aria-hidden={!expanded}
          inert={!expanded}
        >
          <div className={styles.revealInner}>
            {!!pins.length && (
              <ul>
                {pins.map((pin) => (
                  <Pin key={pin.messageId} pin={pin} controls={controls} onOpen={onOpen} />
                ))}
              </ul>
            )}
          </div>
        </div>
        {error && <p role="alert">{error}</p>}
      </aside>
    );
  return (
    <aside className={styles.strip} aria-label="Pinned room messages">
      <div className={styles.heading}>
        Pinned messages <span>{pins.length}/10</span>
      </div>
      {!!pins.length && (
        <ul>
          {pins.map((pin) => (
            <Pin key={pin.messageId} pin={pin} controls={controls} onOpen={onOpen} />
          ))}
        </ul>
      )}
      {error && <p role="alert">{error}</p>}
    </aside>
  );
}
