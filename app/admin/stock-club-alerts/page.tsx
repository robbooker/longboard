import type { Metadata } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { bookerTitle } from "@/lib/bookerTitle";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { groupClubAlerts, readClubAlerts, type ClubAlertDay } from "@/lib/club/stockClubAlerts";
import { gainersBody, gainersHead } from "@/lib/fonts/gainersFonts";
import { createClient } from "@/lib/supabase/server";
import styles from "./StockClubAlerts.module.css";

export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  title: bookerTitle("Stock Club Journal"),
  robots: { index: false, follow: false },
};

/** The Booker Stock Club journal: every alert by day, the time it was posted and its chart. Admins only. */
export default async function AdminStockClubAlertsPage() {
  const supabase = await createClient();
  const {
    data: { user },
  } = await supabase.auth.getUser();
  if (!user) redirect("/login");
  const { data: profile } = await supabase.from("profiles").select("role").eq("id", user.id).maybeSingle();
  if (!profile || profile.role !== "admin") redirect("/");

  const db = createChatAdminClient();
  let days: ClubAlertDay[] | null = null;
  if (db) {
    try {
      days = groupClubAlerts(await readClubAlerts(db));
    } catch (err) {
      console.error("[admin/stock-club-alerts] load failed:", err instanceof Error ? err.message : "unknown_error");
    }
  }

  return (
    <main className={`${styles.page} ${gainersHead.variable} ${gainersBody.variable}`}>
      <header className={styles.header}>
        <p className={styles.crumbs}>
          <Link href="/admin">Admin</Link> / Stock Club Journal
        </p>
        <h1>Stock Club Journal</h1>
        <p className={styles.sub}>Every Booker Stock Club alert, day by day: the symbol, the time it was posted and its chart.</p>
      </header>
      {!days ? (
        <p className={styles.note} data-testid="club-alerts-unavailable">
          The alerts are temporarily unavailable. Please refresh to try again.
        </p>
      ) : days.length === 0 ? (
        <p className={styles.note} data-testid="club-alerts-empty">
          No alerts yet.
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
                        {/* eslint-disable-next-line @next/next/no-img-element -- admin-only file from our own route */}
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
