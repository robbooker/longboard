"use client";

import { useRouter } from "next/navigation";
import { useState } from "react";
import styles from "./designVote.module.css";

// The admin's draw buttons on the results page. A first draw is one button with a confirm. Once a
// draw exists, another one is a separate action that asks for a reason, and both stay on record.

export default function DrawPanel({ drawn, eligible, closed, closesOn }: { drawn: boolean; eligible: number; closed: boolean; closesOn: string }) {
  const router = useRouter();
  const [reason, setReason] = useState("");
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");

  const run = async () => {
    const question = drawn
      ? "Draw two new winners? The earlier draw stays on record, with your reason beside the new one."
      : "Draw the two winners now? This is recorded and cannot be undone.";
    if (busy || !window.confirm(question)) return;
    setBusy(true);
    setMessage("");
    try {
      const response = await fetch("/api/chat/design-vote/draw", {
        method: "POST",
        credentials: "same-origin",
        headers: { "content-type": "application/json" },
        body: JSON.stringify(drawn ? { redraw: true, reason } : {}),
      });
      const body = (await response.json().catch(() => null)) as { message?: string } | null;
      if (!response.ok) setMessage(body?.message ?? "The draw did not work. Please try again.");
      setReason("");
      router.refresh();
    } catch {
      setMessage("The draw did not work. Please try again.");
    } finally {
      setBusy(false);
    }
  };

  return (
    <div data-draw-panel>
      {drawn && (
        <p>
          <label>
            Why is the draw being done again?
            <br />
            <input className={styles.reason} value={reason} maxLength={300} onChange={(event) => setReason(event.target.value)} data-redraw-reason />
          </label>
        </p>
      )}
      <button type="button" className={drawn ? styles.quiet : styles.choose} disabled={busy || !closed || eligible < 2 || (drawn && reason.trim().length < 3)} onClick={() => void run()} data-draw-button>
        {drawn ? "Draw again" : "Draw two winners"}
      </button>
      {!closed && (
        <p className={styles.hint} data-draw-waits>
          The draw opens after voting closes on {closesOn}.
        </p>
      )}
      {eligible < 2 && <p className={styles.hint}>A draw needs at least two different email addresses from voters who finished every screen.</p>}
      {message && (
        <p className={styles.notice} role="alert">
          {message}
        </p>
      )}
    </div>
  );
}
