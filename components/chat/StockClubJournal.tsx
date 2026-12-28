import type { ReactNode } from "react";
import type { JournalChart } from "@/lib/club/stockClubJournal";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
import styles from "./StockClubJournal.module.css";

export type StockClubJournalItem = { ticker: string; time: string; byHand?: boolean; chart: JournalChart | null; note: string | null };
export type StockClubJournalDay = { day: string; label: string; alerts: StockClubJournalItem[] };

type Props = {
  /** The line above the title (where the page sits). */
  crumbs: ReactNode;
  reportLink?: ReactNode;
  title: string;
  sub: string;
  /** null: the alerts could not be read. */
  days: StockClubJournalDay[] | null;
  unavailable: string;
  empty: string;
};

/**
 * The Booker Stock Club journal: every alert by day (newest first), the time it was posted and its
 * chart or note. One drawing for the admin page (/admin/stock-club-alerts) and the members' page
 * (/chat/club-journal); each page does its own access check and hands in its own rows. "by hand"
 * shows only where a row carries it, and the members' rows never do.
 */
export default function StockClubJournal({ crumbs, reportLink, title, sub, days, unavailable, empty }: Props) {
  return (
    <main className={`${styles.page} ${gainersHead.variable} ${gainersBody.variable}`}>
      <header className={styles.header}>
        <p className={styles.crumbs}>{crumbs}</p>
        <h1>{title}</h1>
        <p className={styles.sub}>{sub}</p>
        {reportLink && <p className={styles.crumbs}>{reportLink}</p>}
      </header>
      {!days ? (
        <p className={styles.note} data-testid="club-alerts-unavailable">
          {unavailable}
        </p>
      ) : days.length === 0 ? (
        <p className={styles.note} data-testid="club-alerts-empty">
          {empty}
        </p>
      ) : (
        <ol className={styles.days} data-testid="club-alerts-days">
          {days.map((day) => (
            <li key={day.day || "unknown"} className={styles.day} data-testid="club-alerts-day" data-day={day.day}>
              <h2>{day.label}</h2>
              <ol className={styles.alerts}>
                {day.alerts.map((alert, i) => (
                  <li key={i} className={styles.alert} data-testid="club-alert">
                    <p className={styles.line}>
                      <span className={styles.ticker}>{alert.ticker}</span>
                      <span className={styles.time}>{alert.time}</span>
                      {alert.byHand ? <span className={styles.hand}>by hand</span> : null}
                    </p>
                    {alert.note ? (
                      <p className={styles.alertNote} data-testid="club-alert-note">
                        {alert.note}
                      </p>
                    ) : null}
                    {alert.chart ? (
                      <a className={styles.chart} href={alert.chart.src} target="_blank" rel="noopener noreferrer" title="Open the chart full size" data-testid="club-alert-chart">
                        {/* eslint-disable-next-line @next/next/no-img-element -- a guarded file from our own route */}
                        <img src={alert.chart.src} width={alert.chart.width} height={alert.chart.height} alt={`${alert.ticker} chart, ${day.label}`} loading="lazy" decoding="async" />
                      </a>
                    ) : null}
                  </li>
                ))}
              </ol>
            </li>
          ))}
        </ol>
      )}
    </main>
  );
}
