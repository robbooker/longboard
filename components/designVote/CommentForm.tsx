"use client";

import { useState, type FormEvent } from "react";
import styles from "./designVote.module.css";

// The one optional question on the finished page. Plain text, up to 500 characters, sent once.
// The "website" box is the same trap for scripts as on the draw form.

const MAX = 500;

export default function CommentForm({ onSent }: { onSent: () => void }) {
  const [text, setText] = useState("");
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/design-vote/comment", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json" }, body: JSON.stringify({ text, website }) });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (response.ok && body?.ok) onSent();
      else setMessage(body?.message ?? "We could not save that. Please try again.");
    } catch {
      setMessage("We could not save that. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={styles.draw} onSubmit={submit} data-comment-form noValidate>
      <label className={styles.field}>
        <h2>What made you choose the ones you did?</h2>
        <span className={styles.hint}>Optional. A sentence or two is plenty.</span>
        <textarea name="text" rows={4} maxLength={MAX} value={text} onChange={(event) => setText(event.target.value)} />
      </label>
      <div className={styles.trap} aria-hidden="true">
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} />
        </label>
      </div>
      <div className={styles.under}>
        <button type="submit" className={styles.quiet} disabled={busy || !text.trim()}>
          Send
        </button>
        <span className={styles.hint}>
          {text.length} of {MAX}
        </span>
      </div>
      {message && (
        <p className={styles.notice} role="alert" data-comment-message>
          {message}
        </p>
      )}
    </form>
  );
}
