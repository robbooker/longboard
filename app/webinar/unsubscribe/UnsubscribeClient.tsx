"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import styles from "./unsubscribe.module.css";

export type UnsubscribeView = "pending" | "done" | "invalid" | "error";

const API_PATH = "/api/webinar/unsubscribe";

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
  const started = useRef(false);

  const send = useCallback(async () => {
    if (!token) return;
    setView("pending");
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
  }, [token]);

  useEffect(() => {
    if (initialView !== "pending" || started.current) return;
    started.current = true;
    void send();
  }, [initialView, send]);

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
        {view === "pending" && (
          <>
            <h1 className={styles.heading}>Unsubscribing...</h1>
            <p className={styles.text} role="status">
              One moment.
            </p>
            {token && (
              <noscript>
                <form method="post" action={API_PATH} className={styles.form}>
                  <input type="hidden" name="t" value={token} />
                  <input type="hidden" name="from" value="page" />
                  <button type="submit" className={styles.button}>
                    Unsubscribe
                  </button>
                </form>
              </noscript>
            )}
          </>
        )}
        {view === "error" && (
          <>
            <h1 className={styles.heading}>That didn&apos;t work</h1>
            <p className={styles.text} role="alert">
              Something went wrong on our side. Please try again.
            </p>
            <button type="button" className={styles.button} onClick={() => void send()}>
              Try again
            </button>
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
