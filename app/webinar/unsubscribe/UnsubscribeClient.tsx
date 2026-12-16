"use client";

import { useState, type FormEvent } from "react";
import styles from "./unsubscribe.module.css";

export type UnsubscribeView = "ready" | "sending" | "done" | "invalid" | "error";

const API_PATH = "/api/webinar/unsubscribe";

/**
 * Nothing happens until the person taps Unsubscribe (link checkers in mail systems open links and
 * may run scripts). With script the tap posts in place; without it the form posts and the server
 * redirects back here.
 */
export default function UnsubscribeClient({
  title,
  token,
  initialView,
}: {
  title: string;
  token: string | null;
  initialView: UnsubscribeView;
}) {
  const [view, setView] = useState<UnsubscribeView>(initialView);

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!token || view === "sending") return;
    setView("sending");
    try {
      const res = await fetch(API_PATH, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ t: token }),
        cache: "no-store",
      });
      if (res.ok) setView("done");
      else setView(res.status === 400 ? "invalid" : "error");
    } catch {
      setView("error");
    }
  }

  const form = (label: string) =>
    token ? (
      <form method="post" action={API_PATH} className={styles.form} onSubmit={handleSubmit}>
        <input type="hidden" name="t" value={token} />
        <input type="hidden" name="from" value="page" />
        <button type="submit" className={styles.button} disabled={view === "sending"}>
          {label}
        </button>
      </form>
    ) : null;

  return (
    <main className={styles.page}>
      <div className={styles.card} data-view={view}>
        <p className={styles.eyebrow}>{title}</p>
        {view === "done" && (
          <>
            <h1 className={styles.heading}>You&apos;re unsubscribed</h1>
            <p className={styles.text} role="status">
              You won&apos;t get any more emails about this briefing.
            </p>
          </>
        )}
        {(view === "ready" || view === "sending") && (
          <>
            <h1 className={styles.heading}>Unsubscribe from these emails?</h1>
            <p className={styles.text}>Tap the button and you won&apos;t get any more emails about this briefing.</p>
            {form(view === "sending" ? "Unsubscribing..." : "Unsubscribe")}
          </>
        )}
        {view === "error" && (
          <>
            <h1 className={styles.heading}>That didn&apos;t work</h1>
            <p className={styles.text} role="alert">
              Something went wrong on our side. Please try again.
            </p>
            {form("Try again")}
          </>
        )}
        {view === "invalid" && (
          <>
            <h1 className={styles.heading}>This link isn&apos;t valid</h1>
            <p className={styles.text} role="alert">
              Please open the unsubscribe link in the email again. If it was split across two lines,
              copy the whole address.
            </p>
          </>
        )}
      </div>
    </main>
  );
}
