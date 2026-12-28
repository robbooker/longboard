"use client";
import { useEffect, useId, useRef, useState, type FormEvent } from "react";
import type { YourAiStatus } from "@/lib/bringAi/yourAiState";
import { BUSY_MSG, postYourAi } from "./request";
import styles from "./YourAiReplies.module.css";

type Props = {
  botId?: string | null;
  botName: string;
  onStatus: (next: YourAiStatus) => void;
  onUnauthorized: (message: string) => void;
  onUnavailable: () => void;
};

/** The name members see on a connected AI's replies, and the way to change it. */
export default function YourAiNameCard({ botId, botName, onStatus, onUnauthorized, onUnavailable }: Props) {
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState("");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [saved, setSaved] = useState(false);
  const inputId = useId();
  const input = useRef<HTMLInputElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const wasEditing = useRef(false);

  useEffect(() => {
    if (editing) input.current?.select();
    else if (wasEditing.current) trigger.current?.focus({ preventScroll: true });
    wasEditing.current = editing;
  }, [editing]);

  async function save(event: FormEvent) {
    event.preventDefault();
    if (busy) return;
    const name = draft.trim();
    if (name === botName) return setEditing(false);
    if (name.length < 2 || name.length > 28) return setError("Choose a name between 2 and 28 characters.");
    setBusy(true);
    setError("");
    const res = await postYourAi<YourAiStatus>("/api/ai/settings", { botId: botId ?? undefined, name });
    setBusy(false);
    if (res.kind === "ok") {
      setEditing(false);
      setSaved(true);
      onStatus(res.data);
    } else if (res.kind === "unauthorized") onUnauthorized(res.message);
    else if (res.kind === "not_found") onUnavailable();
    else setError(res.message || BUSY_MSG);
  }

  return (
    <section className={styles.repliesCard} data-your-ai-name="">
      {editing ? (
        <form onSubmit={save}>
          <h3 className={styles.repliesTitle}>
            <label htmlFor={inputId}>Name</label>
          </h3>
          <div className={styles.renameRow}>
            <input
              ref={input}
              id={inputId}
              type="text"
              className={styles.renameInput}
              value={draft}
              maxLength={28}
              autoComplete="off"
              readOnly={busy}
              onChange={(e) => {
                setDraft(e.target.value);
                if (error) setError("");
              }}
            />
            <button type="submit" className={`${styles.btn} ${styles.btnPrimary}`} disabled={busy}>
              {busy ? "Saving..." : "Save name"}
            </button>
            <button type="button" className={styles.btn} disabled={busy} onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
          {error && (
            <p className={styles.calmNoticeText} role="alert">
              {error}
            </p>
          )}
        </form>
      ) : (
        <>
          <h3 className={styles.repliesTitle}>Name</h3>
          <div className={styles.renameRow}>
            <strong className={styles.currentName}>{botName}</strong>
            <button
              ref={trigger}
              type="button"
              className={styles.btn}
              onClick={() => {
                setDraft(botName);
                setError("");
                setSaved(false);
                setEditing(true);
              }}
            >
              Rename
            </button>
          </div>
        </>
      )}
      <p className={styles.srOnly} role="status">
        {saved ? `Name changed to ${botName}.` : ""}
      </p>
    </section>
  );
}
