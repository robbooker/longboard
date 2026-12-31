"use client";

import { useEffect, useState } from "react";
import { Report } from "@/components/chat/clubReports/Research";
import report from "@/components/chat/clubReports/Report.module.css";
import { BIG_TRADES } from "@/content/bscOfferCopy";
import type { BigTradesIssue } from "@/lib/bigTrades/issues";
import styles from "./ClubAppPage.module.css";
import Header from "./Header";

type ListState = { kind: "loading" } | { kind: "error" } | { kind: "ready"; issues: BigTradesIssue[] };

const MESSAGES: Record<number, string> = { 401: BIG_TRADES.signedOut, 403: BIG_TRADES.noAccess, 404: BIG_TRADES.missing };
const day = (date: string) =>
  new Date(date + "T00:00:00Z").toLocaleDateString("en-US", { month: "long", day: "numeric", year: "numeric", timeZone: "UTC" });

/** The Big Trades newsletter: its issues, newest first, and each issue. */
export default function BigTrades({ compact }: { compact: boolean }) {
  const [list, setList] = useState<ListState>({ kind: "loading" });
  const [open, setOpen] = useState<string | null>(null);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    const controller = new AbortController();
    setList({ kind: "loading" });
    fetch("/api/chat/big-trades", { cache: "no-store", signal: controller.signal })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        const { issues } = (await res.json()) as { issues: BigTradesIssue[] };
        setList({ kind: "ready", issues });
      })
      .catch(() => {
        if (!controller.signal.aborted) setList({ kind: "error" });
      });
    return () => controller.abort();
  }, [attempt]);

  if (open)
    return (
      <Report name={"big-trades-" + open} url={"/api/chat/big-trades/" + open} messages={MESSAGES}>
        <button type="button" className={`${report.back} ${styles.back}`} onClick={() => setOpen(null)} data-big-trades-back>
          {BIG_TRADES.back}
        </button>
      </Report>
    );

  const issues = list.kind === "ready" ? list.issues : [];
  // "Coming" only once we know that no issue is out.
  const coming = list.kind === "ready" && !issues.some((issue) => issue.released);
  return (
    <div className={`${styles.page} ${compact ? styles.compact : ""}`} data-club-app="big-trades" data-big-trades={list.kind}>
      <div className={styles.inner}>
        <Header kicker={coming ? BIG_TRADES.kicker : BIG_TRADES.outKicker} title={BIG_TRADES.title} lede={BIG_TRADES.lede} coming={coming} />
        {coming && (
          <p className={styles.when} data-club-app-when>
            {BIG_TRADES.when}
          </p>
        )}
        {list.kind === "loading" && (
          <p className={styles.soft} role="status">
            {BIG_TRADES.loading}
          </p>
        )}
        {list.kind === "error" && (
          <p className={styles.soft} role="alert">
            {BIG_TRADES.listError}{" "}
            <button type="button" className={styles.retry} onClick={() => setAttempt((value) => value + 1)}>
              {BIG_TRADES.tryAgain}
            </button>
          </p>
        )}
        {issues.length > 0 && (
          <section className={styles.section} aria-labelledby="big-trades-issues">
            <h2 className={styles.h2} id="big-trades-issues">
              {BIG_TRADES.issuesTitle}
            </h2>
            <ul className={styles.issues}>
              {issues.map((issue) => (
                <li key={issue.slug}>
                  <button type="button" onClick={() => setOpen(issue.slug)} data-big-trades-issue={issue.slug}>
                    <strong>{issue.title}</strong>
                    {issue.line && <span>{issue.line}</span>}
                    <small>
                      {day(issue.date)}
                      {!issue.released && " · " + BIG_TRADES.notReleased}
                    </small>
                  </button>
                </li>
              ))}
            </ul>
          </section>
        )}
        <p className={styles.note}>{BIG_TRADES.note}</p>
      </div>
    </div>
  );
}
