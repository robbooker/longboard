"use client";

import { useState, type FormEvent } from "react";
import styles from "./designVote.module.css";

// The optional prize draw form. The email address is sent in the request body only, to
// /api/design-vote/entry: never in a URL, never to analytics. The "website" box is a trap for
// scripts: people cannot see or reach it, and the server ignores any entry that fills it in.

export default function DrawForm({ prizeLine, finished, onEntered }: { prizeLine: string; finished: boolean; onEntered: () => void }) {
  const [email, setEmail] = useState("");
  const [agree, setAgree] = useState(false);
  const [website, setWebsite] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const submit = async (event: FormEvent) => {
    event.preventDefault();
    if (busy) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/design-vote/entry", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ email, agree, website }),
      });
      const body = (await response.json().catch(() => null)) as { ok?: boolean; message?: string } | null;
      if (response.ok && body?.ok) onEntered();
      else setMessage(body?.message ?? "We could not save that. Please try again.");
    } catch {
      setMessage("We could not save that. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <form className={styles.draw} onSubmit={submit} data-draw-form noValidate>
      <h2>{prizeLine}</h2>
      <p className={styles.hint}>
        Entering is optional.{finished ? "" : " Winners are drawn from voters who finish every screen."} Your email is used for the draw only.
      </p>
      <label className={styles.field}>
        <span>Email address</span>
        <input type="email" name="email" autoComplete="email" required value={email} onChange={(event) => setEmail(event.target.value)} />
      </label>
      <div className={styles.trap} aria-hidden="true">
        <label>
          Website
          <input type="text" name="website" tabIndex={-1} autoComplete="off" value={website} onChange={(event) => setWebsite(event.target.value)} />
        </label>
      </div>
      <label className={styles.check}>
        <input type="checkbox" name="agree" checked={agree} onChange={(event) => setAgree(event.target.checked)} />
        <span>
          I agree to the{" "}
          <a href="/design-vote/rules" target="_blank" rel="noopener" className={styles.link}>
            giveaway rules
          </a>
          .
        </span>
      </label>
      <button type="submit" className={styles.choose} disabled={busy}>
        Enter the draw
      </button>
      {message && (
        <p className={styles.notice} role="alert" data-draw-message>
          {message}
        </p>
      )}
    </form>
  );
}
