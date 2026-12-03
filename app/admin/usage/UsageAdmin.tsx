"use client";

import { useState } from "react";
import Link from "next/link";
import type { UsageAdminData } from "@/lib/chatUsageAdmin";
import styles from "./UsageAdmin.module.css";

function fmtInt(value: number): string {
  return value.toLocaleString("en-US");
}

function fmtDay(day: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(day);
  if (!match) return day;
  const date = new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12));
  return date.toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
}

export default function UsageAdmin({
  data,
  initialDays = 7,
}: {
  data: UsageAdminData;
  initialDays?: 7 | 30;
}) {
  const [days, setDays] = useState<7 | 30>(initialDays);
  const view = days === 30 ? data.window30 : data.window7;
  const maxFeatureMembers = view.features.ok ? (view.features.data[0]?.members ?? 1) : 1;

  return (
    <main className={styles.page} data-usage-admin="ready" data-usage-days={days}>
      <div className={styles.wrap}>
        <nav className={styles.topBar} aria-label="Admin navigation">
          <Link href="/admin" className={styles.topLink}>
            ← Back to Admin
          </Link>
          <div className={styles.topLinksRight}>
            <Link href="/chat" className={styles.topLink}>
              Open Chat →
            </Link>
          </div>
        </nav>

        <header className={styles.headerRow}>
          <div className={styles.headerText}>
            <h1 className={styles.title}>Chat usage</h1>
            <p className={styles.subtitle}>
              Which rooms, pages, and tools members open most. Counts only — never who opened what.
            </p>
          </div>
          <div className={styles.toggle} role="group" aria-label="Time range">
            <button
              type="button"
              className={days === 7 ? styles.toggleBtnActive : styles.toggleBtn}
              aria-pressed={days === 7}
              data-usage-range="7"
              onClick={() => setDays(7)}
            >
              Last 7 days
            </button>
            <button
              type="button"
              className={days === 30 ? styles.toggleBtnActive : styles.toggleBtn}
              aria-pressed={days === 30}
              data-usage-range="30"
              onClick={() => setDays(30)}
            >
              Last 30 days
            </button>
          </div>
        </header>

        {view.summary.ok ? (
          <section className={styles.summaryStrip} aria-label="Summary counts">
            <div className={styles.statCard}>
              <span className={styles.statLabel}>Members with a chat profile</span>
              <strong className={styles.statVal} data-usage-stat="profiles">
                {fmtInt(view.summary.data.membersWithProfile)}
              </strong>
            </div>
            <div className={styles.statCard}>
              <span className={styles.statLabel}>Members who posted</span>
              <strong className={styles.statVal} data-usage-stat="posters">
                {fmtInt(view.summary.data.membersWhoPosted)}
              </strong>
            </div>
            <div className={styles.statCard}>
              <span className={styles.statLabel}>Members who opened anything</span>
              <strong className={styles.statVal} data-usage-stat="openers">
                {fmtInt(view.summary.data.membersWhoOpenedAnything)}
              </strong>
            </div>
            <div className={styles.statCard}>
              <span className={styles.statLabel}>Direct messages sent</span>
              <strong className={styles.statVal} data-usage-stat="dms">
                {fmtInt(view.summary.data.dmsSent)}
              </strong>
            </div>
            <div className={styles.statCard}>
              <span className={styles.statLabel}>Reactions given</span>
              <strong className={styles.statVal} data-usage-stat="reactions">
                {fmtInt(view.summary.data.reactionsGiven)}
              </strong>
            </div>
          </section>
        ) : (
          <section className={styles.card} aria-label="Summary counts">
            <p className={styles.empty} data-usage-error="summary" role="status">
              Could not load summary counts.
            </p>
          </section>
        )}

        <section className={styles.card} aria-labelledby="features-heading">
          <div className={styles.cardHead}>
            <h2 id="features-heading" className={styles.cardTitle}>
              Features
            </h2>
            <span className={styles.cardMeta}>
              {fmtDay(view.startDay)} – {fmtDay(view.endDay)}
            </span>
          </div>

          {!view.features.ok ? (
            <p className={styles.empty} data-usage-error="features" role="status">
              Could not load
            </p>
          ) : view.features.data.length === 0 ? (
            <p className={styles.empty}>No feature opens recorded in the last {days} days yet.</p>
          ) : (
            <div className={styles.tableScroll}>
              <table className={styles.table} data-usage-table="features">
                <thead>
                  <tr>
                    <th scope="col">Feature</th>
                    <th scope="col" className={styles.numCol}>
                      Members
                    </th>
                    <th scope="col" className={styles.numCol}>
                      Opens
                    </th>
                    <th scope="col" className={styles.barCol}>
                      <span className={styles.srOnly}>Share</span>
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {view.features.data.map((row) => {
                    const pct = Math.max(4, Math.round((row.members / Math.max(1, maxFeatureMembers)) * 100));
                    return (
                      <tr key={row.feature} data-usage-feature={row.feature}>
                        <td className={styles.nameCell}>{row.label}</td>
                        <td className={styles.numCell} data-usage-members>
                          {fmtInt(row.members)}
                        </td>
                        <td className={styles.numCell} data-usage-opens>
                          {fmtInt(row.opens)}
                        </td>
                        <td className={styles.barCell}>
                          <span className={styles.barTrack} aria-hidden="true">
                            <span className={styles.barFill} style={{ width: `${pct}%` }} />
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}

          {/* Enforced server-side by record_chat_feature_usage: the half hour is measured from
              the last COUNTED open (last_at), and a new US Central day starts a new row. */}
          <p className={styles.footnote} data-usage-footnote>
            {data.firstCountedDay
              ? `Counted since ${fmtDay(data.firstCountedDay)}. Opens are counted once per member per feature per half hour, and each day starts a fresh count.`
              : "No opens counted yet. Opens are counted once per member per feature per half hour, and each day starts a fresh count."}
          </p>
        </section>

        <section className={styles.card} aria-labelledby="rooms-heading">
          <div className={styles.cardHead}>
            <h2 id="rooms-heading" className={styles.cardTitle}>
              Rooms
            </h2>
            <span className={styles.cardMeta}>Last {days} days</span>
          </div>

          {!view.rooms.ok ? (
            <p className={styles.empty} data-usage-error="rooms" role="status">
              Could not load
            </p>
          ) : view.rooms.data.length === 0 ? (
            <p className={styles.empty}>No room activity in the last {days} days.</p>
          ) : (
            <div className={styles.tableScroll}>
              <table className={`${styles.table} ${styles.stackMobile}`} data-usage-table="rooms">
                <thead>
                  <tr>
                    <th scope="col">Room</th>
                    <th scope="col" className={styles.numCol}>
                      Opened by
                    </th>
                    <th scope="col" className={styles.numCol}>
                      People posting
                    </th>
                    <th scope="col" className={styles.numCol}>
                      Messages
                    </th>
                    <th scope="col" className={styles.numCol}>
                      Alerts &amp; notes by bots
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {view.rooms.data.map((row) => (
                    <tr key={row.slug} data-usage-room={row.slug}>
                      <td className={styles.nameCell}>{row.label}</td>
                      <td className={styles.numCell} data-label="Opened by" data-room-opened>
                        {fmtInt(row.openedBy)}
                      </td>
                      <td className={styles.numCell} data-label="People posting" data-room-posters>
                        {fmtInt(row.posters)}
                      </td>
                      <td className={styles.numCell} data-label="Messages" data-room-messages>
                        {fmtInt(row.messages)}
                      </td>
                      <td className={styles.numCell} data-label="Alerts & notes by bots" data-room-bots>
                        {fmtInt(row.botPosts)}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>

        <section className={styles.card} aria-labelledby="webinars-heading">
          <div className={styles.cardHead}>
            <h2 id="webinars-heading" className={styles.cardTitle}>
              Webinars
            </h2>
            <span className={styles.cardMeta}>Last {days} days (members only)</span>
          </div>

          {!view.webinars.ok ? (
            <p className={styles.empty} data-usage-error="webinars" role="status">
              Could not load
            </p>
          ) : view.webinars.data.length === 0 ? (
            <p className={styles.empty}>No webinars held in the last {days} days.</p>
          ) : (
            <div className={styles.tableScroll}>
              <table className={`${styles.table} ${styles.stackMobile}`} data-usage-table="webinars">
                <thead>
                  <tr>
                    <th scope="col">Room</th>
                    <th scope="col" className={styles.numCol}>
                      Sessions
                    </th>
                    <th scope="col" className={styles.numCol}>
                      Different viewers
                    </th>
                    <th scope="col" className={styles.numCol}>
                      Average minutes watched
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {view.webinars.data.map((row) => (
                    <tr key={row.slug} data-usage-webinar={row.slug}>
                      <td className={styles.nameCell}>{row.label}</td>
                      <td className={styles.numCell} data-label="Sessions">
                        {fmtInt(row.sessions)}
                      </td>
                      <td className={styles.numCell} data-label="Different viewers">
                        {fmtInt(row.viewers)}
                      </td>
                      <td className={styles.numCell} data-label="Average minutes watched">
                        {row.avgMinutes === null ? "—" : `${fmtInt(row.avgMinutes)} min`}
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
