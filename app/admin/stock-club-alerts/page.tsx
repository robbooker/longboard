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
  title: bookerTitle("Stock Club Alerts"),
  robots: { index: false, follow: false },
};

/** Every Booker Stock Club alert by day, with the time it was posted. Admins only. */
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
          <Link href="/admin">Admin</Link> / Stock Club Alerts
        </p>
        <h1>Stock Club Alerts</h1>
        <p className={styles.sub}>Every Booker Stock Club alert, by day, with the time it was posted.</p>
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
                    <span className={styles.ticker}>{alert.ticker}</span>
                    <span className={styles.time}>{alert.time}</span>
                    <span className={styles.hand}>{alert.byHand ? "by hand" : ""}</span>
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
