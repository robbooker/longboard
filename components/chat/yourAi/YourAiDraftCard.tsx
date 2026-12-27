"use client";
import {
  formatDraftExpiry,
  roomLabelForSlug,
  safeRoomHref,
  type YourAiChatDraft,
} from "@/lib/bringAi/yourAiState";
import styles from "./YourAiReplies.module.css";

type Props = {
  messageId: string;
  createdAt: string;
  draft: YourAiChatDraft;
  busyAction: "post" | "discard" | null;
  note: string;
  onAction: (messageId: string, action: "post" | "discard") => void;
};

export default function YourAiDraftCard({
  messageId,
  createdAt,
  draft,
  busyAction,
  note,
  onAction,
}: Props) {
  const roomLabel = roomLabelForSlug(draft.room) ?? draft.room;
  const postHref = safeRoomHref(draft.link);
  const replyHref = safeRoomHref(draft.replyLink ?? draft.link);
  const expiresLabel = draft.state === "waiting" ? formatDraftExpiry(createdAt) : "";
  const busy = busyAction !== null;

  if (draft.state === "waiting") {
    return (
      <div className={styles.draftCard} data-chat-draft="waiting">
        <div className={styles.draftHeader}>
          {postHref ? (
            <a href={postHref} className={styles.draftLink}>
              For your post in {roomLabel}
            </a>
          ) : (
            <span className={styles.draftLabel}>For your post in {roomLabel}</span>
          )}
          {expiresLabel && <span className={styles.draftMeta}>Expires {expiresLabel}</span>}
        </div>
        {note && (
          <p className={styles.draftNote} role="status" data-draft-note="">
            {note}
          </p>
        )}
        <div className={styles.btnRow}>
          <button
            type="button"
            className={`${styles.btn} ${styles.btnPrimary}`}
            disabled={busy}
            onClick={() => onAction(messageId, "post")}
          >
            {busyAction === "post" ? "Posting..." : "Post"}
          </button>
          <button
            type="button"
            className={styles.btn}
            disabled={busy}
            onClick={() => onAction(messageId, "discard")}
          >
            {busyAction === "discard" ? "Discarding..." : "Discard"}
          </button>
        </div>
      </div>
    );
  }

  if (draft.state === "posted") {
    return (
      <div className={`${styles.draftCard} ${styles.draftCardSettled}`} data-chat-draft="posted">
        <div className={styles.draftHeader}>
          <span className={`${styles.draftStatus} ${styles.draftStatusPosted}`}>
            Posted under your post
          </span>
          {replyHref && (
            <a href={replyHref} className={styles.draftLink}>
              Open in {roomLabel}
            </a>
          )}
        </div>
      </div>
    );
  }

  return (
    <div className={`${styles.draftCard} ${styles.draftCardSettled}`} data-chat-draft={draft.state}>
      <p className={styles.draftStatus}>
        {draft.state === "discarded" ? "Discarded. Not posted." : "Expired. Not posted."}
      </p>
    </div>
  );
}
