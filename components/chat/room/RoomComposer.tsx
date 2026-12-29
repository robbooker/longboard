"use client";
import { textStyleExtra } from "../TextStyleTools";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { handleChatKeyDown } from "@/lib/chatKeyboard";
import { roomHasSummaries, type ChatRoom, type PublicChatMessage } from "@/lib/publicChat";
import { useId, useRef, useState, type Dispatch, type FormEvent, type RefObject, type SetStateAction } from "react";
import { AttachmentPicker } from "../ChatAttachments";
import composerStyles from "../ChatComposer.module.css";
import { GifComposer } from "../ChatGif";
import { ChatPollComposer } from "../ChatPoll";
import ChatIcon from "../ChatIcon";
import ComposerLinkPreview from "../ComposerLinkPreview";
import ComposerSend from "../ComposerSend";
import type { useAttachments } from "../hooks/useAttachments";
import MentionTextarea from "../MentionTextarea";
import styles from "../PublicChat.module.css";
import VoiceRecorder from "../VoiceRecorder";
import type { ActionState } from "./types";
import { chatTypingRoomChannel } from "@/lib/chatTyping";
import TypingIndicator from "../TypingIndicator";
import { roomMemberName, useTypingSender } from "./useTyping";
import { appendToDraft, isOverMessageLimit } from "@/lib/chatMessageLimit";

export type RoomComposerProps = {
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  uploads: ReturnType<typeof useAttachments>;
  composerRef: RefObject<HTMLTextAreaElement | null>;
  body: string;
  setBody: Dispatch<SetStateAction<string>>;
  hasDraft: boolean;
  sendState: ActionState;
  setSendState: Dispatch<SetStateAction<ActionState>>;
  error: string;
  setError: Dispatch<SetStateAction<string>>;
  feedback: string;
  messages: PublicChatMessage[];
  member: ChatMember | null;
  displayName: string;
  room: ChatRoom;
  roomLabel: string;
  /** Rendered inside a quad pane. */
  pane: boolean;
  recordings: boolean;
  announcement: boolean;
  /** #549: false for public-webinar-only sign-ins (text only, no file/voice uploads, no AI summaries, no poll creation). */
  canAttach?: boolean;
  canUseSummaries?: boolean;
  canCreatePolls?: boolean;
};

/** The room composer: attachments, GIFs, mentions, send, voice and the hint/privacy line. */
export default function RoomComposer({
  onSubmit,
  uploads,
  composerRef,
  body,
  setBody,
  hasDraft,
  sendState,
  setSendState,
  error,
  setError,
  feedback,
  messages,
  member,
  displayName,
  room,
  roomLabel,
  pane,
  recordings,
  announcement,
  canAttach = true,
  canUseSummaries = true,
  canCreatePolls = true,
}: RoomComposerProps) {
  const aboutRef = useRef<HTMLDetailsElement>(null);
  const voiceStart = useRef<(() => void) | null>(null);
  const typingChannel = member ? chatTypingRoomChannel(room) : null;
  const onTyping = useTypingSender(typingChannel);
  // A pane's own id: the same room may be on two panes (card stacks).
  const feedbackId = useId();
  const [pollOpen, setPollOpen] = useState(false);
  // #549: public-webinar-only sign-ins have a clean text-only composer (no "+" menu, no polls/files/voice/GIFs).
  const showAddMenu = canAttach || canCreatePolls;
  const showSummaryHint = canUseSummaries && roomHasSummaries(room);
  // #367: over the limit the draft stays as typed; the line below says how much to cut and send waits.
  const overLimit = isOverMessageLimit(body);
  return (
    <>
    <form className={styles.composerWrap} onSubmit={onSubmit} onInput={onTyping}>
      <TypingIndicator
        channel={typingChannel}
        selfId={member?.id}
        room={room}
        resolveName={(id) => roomMemberName(room, id)}
      />
      {canAttach && <AttachmentPicker uploads={uploads} disabled={sendState === "loading"} />}
      <div className={composerStyles.bar}>
        {showAddMenu && (
          <GifComposer
            buttonClassName={composerStyles.add}
            onAttach={canAttach ? () => uploads.input.current?.click() : undefined}
            disabled={sendState === "loading"}
            extras={[
              textStyleExtra(composerRef),
              // The mic gives way to the send arrow while there is a draft; recording stays one tap away here.
              ...(canAttach && hasDraft
                ? [
                    {
                      key: "voice",
                      label: (
                        <>
                          <ChatIcon name="mic" /> Voice message
                        </>
                      ),
                      onSelect: () => voiceStart.current?.(),
                    },
                  ]
                : []),
              // #328/#549: a poll in this room (members only).
              ...(canCreatePolls && member
                ? [{ key: "poll", label: "📊 Poll", onSelect: () => setPollOpen(true) }]
                : []),
              ...(!pane && !recordings && !announcement
                ? [
                    {
                      key: "privacy",
                      label: "About privacy",
                      onSelect: () => aboutRef.current?.setAttribute("open", ""),
                    },
                  ]
                : []),
            ]}
            onAdd={(url) => {
              const next = appendToDraft(body, url);
              if (next === null) return false;
              setBody(next);
              setError("");
              return true;
            }}
          />
        )}
        <div className={composerStyles.field}>
          <MentionTextarea
            inputRef={composerRef}
            data-tour="writing"
            data-chat-composer
            onPaste={canAttach ? uploads.paste : undefined}
            enabled={Boolean(member)}
            buddyEnabled={room === "main"}
            room={room}
            className={composerStyles.input}
            value={body}
            rows={1}
            aria-label={`Message ${roomLabel}`}
            aria-describedby={pane ? feedbackId : "longboard-chat-feedback"}
            aria-invalid={sendState === "error" || overLimit}
            onKeyDown={(event) => {
              // ↑ in an empty box edits your last message, like Slack (QUICK-SWITCH).
              if (event.key === "ArrowUp" && !body && !event.shiftKey && !event.nativeEvent.isComposing) {
                const last = [...messages]
                  .reverse()
                  .find(
                    (message) =>
                      !!member &&
                      message.member_id === member.id &&
                      !message.bot_slug &&
                      !message.pending &&
                      !message.deleted_at &&
                      !message.removed,
                  );
                if (last) {
                  event.preventDefault();
                  window.dispatchEvent(new CustomEvent("chat-edit-message", { detail: last.id }));
                  return;
                }
              }
              handleChatKeyDown(event);
            }}
            placeholder={`Write as ${displayName}…`}
            onValue={(value) => {
              setBody(value);
              setError("");
              if (sendState === "error") setSendState("default");
            }}
          />
          <ComposerSend
            label="Send"
            hidden={!hasDraft}
            disabled={sendState === "loading" || uploads.blocked || overLimit}
            state={sendState}
          />
          {canAttach && (
            <VoiceRecorder
              key={room}
              uploads={uploads}
              disabled={sendState === "loading"}
              micClassName={composerStyles.mic}
              hideMic={hasDraft}
              startRef={voiceStart}
            />
          )}
        </div>
      </div>
      <ComposerLinkPreview body={body} />
      <div className={styles.composerHint} data-has-feedback={Boolean(feedback)}>
        <p
          id={pane ? feedbackId : "longboard-chat-feedback"}
          className={styles.feedback}
          data-error={Boolean(error) || overLimit}
          aria-live="polite"
        >
          {feedback}
          {!pane && (
            <span className={styles.hintTail}>
              {/* #367: the separator sits outside the Enter hint, which phones hide. */}
              {feedback ? " · " : ""}
              <span className={styles.enterHint}>
                Enter to send{showSummaryHint ? " · " : ""}
              </span>
              {recordings
                ? "Recordings alert members · Replies are off"
                : room === "whats-new"
                  ? "Shows as unread · No alerts · Replies are off"
                  : announcement
                  ? "Announcements alert members"
                  : showSummaryHint
                    ? "/summary for a private recap"
                    : null}
            </span>
          )}
        </p>
        {!pane && !recordings && !announcement && (
          <details ref={aboutRef} className={styles.composerAbout}>
            <summary>
              <u>About privacy</u>
            </summary>
            <p>
              {room === "shortscout"
                ? "Messages are saved and visible to verified ShortScout members and chat admins."
                : room === "admins"
                  ? "Messages are saved, visible only to chat admins, and may be processed for AI search."
                : room === "mgmt"
                  ? "Messages are saved and visible only to the management team. They are not searchable and not summarized."
                  : "Messages are saved, searchable by members, and may be processed for AI search and private summaries."}
              {showSummaryHint ? " Type /summary for a private recap of this room." : ""}
              {room === "main" ? " Buddy replies only to @Buddy." : ""}
            </p>
          </details>
        )}
      </div>
    </form>
    {/* #328: outside the composer form (a form can't hold another). */}
    {/* Mounted only while open, so its controls never count among the page's own. */}
    {canCreatePolls && member && pollOpen && <ChatPollComposer room={room} open onClose={() => setPollOpen(false)} />}
    </>
  );
}
