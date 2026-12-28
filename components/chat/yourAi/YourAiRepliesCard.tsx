"use client";
import { useId, useState, type FormEvent } from "react";
import {
  isReplyModeDisabled,
  normalizeReplyMode,
  type YourAiReplyMode,
  type YourAiStatus,
} from "@/lib/bringAi/yourAiState";
import { BUSY_MSG, postYourAi } from "./request";
import styles from "./YourAiReplies.module.css";

type Props = {
  botId?: string | null;
  hasSibling?: boolean;
  botName: string;
  replies: YourAiReplyMode;
  disabled: boolean;
  onStatus: (next: YourAiStatus) => void;
  onUnauthorized: (message: string) => void;
  onUnavailable: () => void;
};

export default function YourAiRepliesCard({
  botId,
  hasSibling,
  botName,
  replies,
  disabled,
  onStatus,
  onUnauthorized,
  onUnavailable,
}: Props) {
  const [busy, setBusy] = useState(false);
  const [note, setNote] = useState("");
  // The name the server refused. Once the AI has another name, from any card, that refusal is over.
  const [refusedName, setRefusedName] = useState<string | null>(null);
  const nameTaken = refusedName === botName;
  const [renameDraft, setRenameDraft] = useState(botName);
  const renameInputId = useId();
  const current = normalizeReplyMode(replies);

  async function selectMode(nextMode: YourAiReplyMode) {
    if (isReplyModeDisabled(nextMode, current, disabled, busy) || nextMode === current) return;
    setBusy(true);
    setNote("");
    const res = await postYourAi<YourAiStatus>("/api/ai/settings", { botId: botId ?? undefined, replies: nextMode });
    setBusy(false);
    if (res.kind === "ok") {
      setRefusedName(null);
      setNote("");
      onStatus(res.data);
    } else if (res.kind === "unauthorized") {
      onUnauthorized(res.message);
    } else if (res.kind === "not_found") {
      onUnavailable();
    } else if (res.kind === "error" && (res.reason === "name_taken" || res.status === 409)) {
      setRefusedName(botName);
      setRenameDraft(botName);
      setNote(res.message || "That name is taken. Choose another name for your bot.");
    } else {
      setRefusedName(null);
      setNote(res.message || BUSY_MSG);
    }
  }

  async function handleRename(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const trimmed = renameDraft.trim();
    if (trimmed.length < 2 || trimmed.length > 28) {
      setNote("Choose a name between 2 and 28 characters.");
      return;
    }
    setBusy(true);
    setNote("");
    const res = await postYourAi<YourAiStatus>("/api/ai/settings", { botId: botId ?? undefined, name: trimmed });
    setBusy(false);
    if (res.kind === "ok") {
      setRefusedName(null);
      setNote("Name updated. Choose a reply setting above.");
      onStatus(res.data);
    } else if (res.kind === "unauthorized") {
      onUnauthorized(res.message);
    } else if (res.kind === "not_found") {
      onUnavailable();
    } else if (res.kind === "error" && (res.reason === "name_taken" || res.status === 409)) {
      setRefusedName(botName);
      setNote(res.message || "That name is taken. Choose another name for your bot.");
    } else {
      setNote(res.message || BUSY_MSG);
    }
  }

  const options: Array<{ mode: YourAiReplyMode; label: string; desc: string; suggested?: boolean }> = [
    {
      mode: "off",
      label: "Off",
      desc: `${botName} can read rooms, never post.`,
    },
    {
      mode: "ask",
      label: "Show me first",
      desc: `${botName} sends a draft to your private chat. You tap Post.`,
      suggested: true,
    },
    {
      mode: "post",
      label: "Post right away",
      desc: `${botName} answers under your posts on its own. Other members can read it at once.`,
    },
  ];

  return (
    <section
      className={`${styles.repliesCard} ${disabled ? styles.repliesCardDimmed : ""}`}
      id="replies" data-your-ai-replies=""
    >
      <div>
        <h3 className={styles.repliesTitle}>Replies under your posts</h3>
        <p className={styles.repliesSub}>{botName} can only answer under posts you start.</p>
        {hasSibling && (
          <p className={styles.repliesSub}>If your other bot already answered, ask @{botName} in the thread to hear from both.</p>
        )}
      </div>

      <div className={styles.choiceList} role="radiogroup" aria-label="Replies under your posts">
        {options.map((opt) => {
          const selected = current === opt.mode;
          const optDisabled = isReplyModeDisabled(opt.mode, current, disabled, busy);
          return (
            <button
              key={opt.mode}
              type="button"
              role="radio"
              aria-checked={selected}
              disabled={optDisabled}
              data-reply-mode={opt.mode}
              className={`${styles.choiceBtn} ${selected ? styles.choiceBtnSelected : ""}`}
              onClick={() => void selectMode(opt.mode)}
            >
              <span className={styles.radioRing} aria-hidden="true">
                {selected && <span className={styles.radioDot} />}
              </span>
              <span className={styles.choiceCopy}>
                <span className={styles.choiceHead}>
                  <span className={styles.choiceLabel}>{opt.label}</span>
                  {opt.suggested && <span className={styles.suggestedTag}>Suggested</span>}
                </span>
                <span className={styles.choiceDesc}>{opt.desc}</span>
              </span>
            </button>
          );
        })}
      </div>

      {nameTaken && (
        <form className={styles.calmNotice} onSubmit={handleRename} data-name-taken="">
          <p className={styles.calmNoticeText} role="status">
            {note}
          </p>
          <div className={styles.renameRow}>
            <input
              id={renameInputId}
              type="text"
              className={styles.renameInput}
              value={renameDraft}
              maxLength={28}
              aria-label="New name for your bot"
              autoComplete="off"
              disabled={busy}
              onChange={(e) => setRenameDraft(e.target.value)}
            />
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy}>
              {busy ? "Saving..." : "Save name"}
            </button>
          </div>
        </form>
      )}

      {refusedName === null && note && (
        <div className={styles.calmNotice} role="status" data-replies-note="">
          <p className={styles.calmNoticeText}>{note}</p>
        </div>
      )}
    </section>
  );
}
