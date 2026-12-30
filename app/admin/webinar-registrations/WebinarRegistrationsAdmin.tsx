"use client";

import React, { useMemo, useState } from "react";
import Link from "next/link";
import {
  formatWatchedPosition,
  type ClientRegistrantRow,
  type WebinarAdminClientPayload,
  type WebinarGroupStats,
} from "@/lib/webinar/adminStats";
import type { WebinarEmailMetricRow, WebinarEmailMetrics, WebinarFollowupLimits, WebinarPersonWatchStats } from "@/lib/webinar/emailMetrics";
import { clubBuyersNote, computeWebinarSalesRates, formatSalesDollars, formatSalesPercent, formatSalesPerDollars } from "@/lib/webinar/sales";
import { ChartGrid, EmailPerformance, FunnelChart, HeroTiles, RetentionChart, SalesOverTime, SignupsByDay, SignupsBySource, type HeroTile } from "./WebinarCharts";
import styles from "./WebinarRegistrationsAdmin.module.css";

const PAGE_BATCH_SIZE = 100;

const PREMIERE_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  timeZoneName: "short",
});

const SIGNED_UP_FMT = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
});

function formatPremiereEastern(iso: string | null): string {
  if (!iso) return "Premiere date to be announced";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return `Premiere: ${PREMIERE_FMT.format(new Date(ms))}`;
}

function formatSignedUpEastern(iso: string): string {
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return `${SIGNED_UP_FMT.format(new Date(ms))} ET`;
}

function formatRateLabel(rate: number | null, suffix: string): string {
  if (rate === null || !Number.isFinite(rate)) return "-";
  const pct = Math.min(100, Math.max(0, Math.round(rate * 100)));
  return `${pct}% ${suffix}`;
}

function formatSourceCell(source: string | null): string {
  const trimmed = source?.trim();
  return trimmed ? trimmed : "(direct)";
}

function GroupTable({
  heading,
  firstColumnLabel,
  tableAriaLabel,
  groups,
  spanFull = false,
}: {
  heading: string;
  firstColumnLabel: string;
  tableAriaLabel: string;
  groups: readonly WebinarGroupStats[];
  spanFull?: boolean;
}) {
  return (
    <div className={spanFull ? `${styles.subSection} ${styles.groupSpanFull}` : styles.subSection}>
      <h3 className={styles.subTitle}>{heading}</h3>
      {groups.length === 0 ? (
        <p className={styles.empty}>No sign-ups yet.</p>
      ) : (
        <div className={styles.tableWrap}>
          <table className={styles.table} aria-label={tableAriaLabel}>
            <thead>
              <tr>
                <th scope="col">{firstColumnLabel}</th>
                <th scope="col" className={styles.numCol}>
                  Registered
                </th>
                <th scope="col" className={styles.numCol}>
                  Watched
                </th>
                <th scope="col" className={styles.numCol}>
                  Clicked
                </th>
                <th scope="col" className={styles.numCol}>
                  Bought
                </th>
              </tr>
            </thead>
            <tbody>
              {groups.map((group) => (
                <tr key={group.key}>
                  <th scope="row" className={styles.rowKey}>
                    {group.key}
                  </th>
                  <td className={styles.numCell}>{group.registered.toLocaleString("en-US")}</td>
                  <td className={styles.numCell}>{group.watched.toLocaleString("en-US")}</td>
                  <td className={styles.numCell}>{group.clickedOffer.toLocaleString("en-US")}</td>
                  <td className={styles.numCell}>{group.bought.toLocaleString("en-US")}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </div>
  );
}

function formatSendTime(iso: string | null): string {
  if (!iso) return "-";
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return iso;
  return `${SIGNED_UP_FMT.format(new Date(ms))} ET`;
}

const STATE_LABELS: Record<string, string> = {
  upcoming: "Upcoming",
  open: "Sending now",
  closed: "Closed",
};

/** "9 PM", "8 AM", "12 PM". */
function hourLabel(hour: number): string {
  const h = ((hour % 24) + 24) % 24;
  return `${h % 12 === 0 ? 12 : h % 12} ${h < 12 ? "AM" : "PM"}`;
}

/** "1h 05m", "12m", "0m". */
function formatWatchTime(seconds: number): string {
  const total = Math.max(0, Math.floor(seconds / 60));
  const hours = Math.floor(total / 60);
  const minutes = total % 60;
  return hours > 0 ? `${hours}h ${String(minutes).padStart(2, "0")}m` : `${minutes}m`;
}

function limitsText(limits: WebinarFollowupLimits): string {
  const extra = limits.clickedOfferExtra > 0 ? `; the clicked-offer first email may go ${limits.clickedOfferExtra} over, once` : "";
  return (
    `Limits: at most ${limits.maxPerPerson} follow-ups per person (plus the deadline email${extra}), even if they move between groups; ` +
    `at most ${limits.perDay === 1 ? "one" : limits.perDay} per day (Eastern); none from ${hourLabel(limits.quietStartHourEt)} to ${hourLabel(limits.quietEndHourEt)} Eastern. ` +
    `A group's first email also goes about ${limits.triggerDelayMinutes} minutes after someone moves up into it and stops watching.`
  );
}

const BLOCK_LABELS: Record<string, string> = {
  draft: "Draft, held",
  offer_time_not_set: "Held: offer time not set",
  offer_url_missing: "Held: no offer link",
};

function previewHref(email: WebinarEmailMetricRow): string {
  return email.kind === "reminder"
    ? `/api/admin/webinar/reminders/preview?reminder=${encodeURIComponent(email.key)}`
    : `/api/admin/webinar/followups/preview?email=${encodeURIComponent(email.key)}`;
}

function EmailsSection({ emails }: { emails: WebinarEmailMetrics | null | undefined }) {
  if (!emails) {
    return (
      <section className={styles.section} aria-labelledby="emails-heading">
        <h2 id="emails-heading" className={styles.sectionTitle}>
          Emails
        </h2>
        <p className={styles.empty}>Email numbers are unavailable right now. Please refresh to try again.</p>
      </section>
    );
  }
  const fmt = (n: number) => n.toLocaleString("en-US");
  return (
    <section className={styles.section} aria-labelledby="emails-heading" data-testid="webinar-emails">
      <div className={styles.sectionHead}>
        <h2 id="emails-heading" className={styles.sectionTitle}>
          Emails
        </h2>
        <span className={styles.sectionMeta}>
          Reminders: {emails.remindersOn ? "on" : "off"} · Follow-ups: {emails.followupsOn ? "on" : "off"}
        </span>
      </div>

      {!emails.offerTimeSet && (
        <p className={styles.emailNote}>
          The offer time is not set, so Reached the offer and Left early can&apos;t be told apart yet.
          Follow-ups for only one of those two groups are held until it is set.
        </p>
      )}

      <div className={styles.subSection}>
        <h3 className={styles.subTitle}>Where people stand now</h3>
        <ul className={styles.segmentList} aria-label="People by what they did">
          {emails.segments.map((segment) => (
            <li key={segment.key} className={styles.segmentItem}>
              <span className={styles.segmentLabel}>{segment.label}</span>
              <span className={styles.segmentCount}>{fmt(segment.count)}</span>
            </li>
          ))}
          <li className={`${styles.segmentItem} ${styles.segmentQuiet}`}>
            <span className={styles.segmentLabel}>Unsubscribed</span>
            <span className={styles.segmentCount}>{fmt(emails.unsubscribed)}</span>
          </li>
          <li className={`${styles.segmentItem} ${styles.segmentQuiet}`}>
            <span className={styles.segmentLabel}>Members before the start (skipped)</span>
            <span className={styles.segmentCount}>{fmt(emails.alreadyMembers)}</span>
          </li>
        </ul>
      </div>

      <p className={styles.limitLine} data-testid="followup-limit">
        {limitsText(emails.limits)} People who have had {fmt(emails.maxPerPerson)} (only the deadline email left): {fmt(emails.atLimit)}
        {emails.quietHoursNow ? " · Quiet hours now: nothing is sent until 8 AM." : ""}
      </p>

      <div className={styles.subSection} data-testid="watch-stats">
        <h3 className={styles.subTitle}>Briefing page</h3>
        {emails.watchStats ? (
          <ul className={styles.segmentList} aria-label="Briefing page numbers">
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Opened the page</span>
              <span className={styles.segmentCount}>{fmt(emails.watchStats.openedPage)}</span>
            </li>
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Opened, never played</span>
              <span className={styles.segmentCount}>{fmt(emails.watchStats.openedNotWatched)}</span>
            </li>
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Page opens</span>
              <span className={styles.segmentCount}>{fmt(emails.watchStats.pageOpens)}</span>
            </li>
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Came back</span>
              <span className={styles.segmentCount}>{fmt(emails.watchStats.returnVisitors)}</span>
            </li>
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Return visits</span>
              <span className={styles.segmentCount}>{fmt(emails.watchStats.returnVisits)}</span>
            </li>
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Watch time, everyone</span>
              <span className={styles.segmentCount}>{formatWatchTime(emails.watchStats.watchSecondsTotal)}</span>
            </li>
            <li className={styles.segmentItem}>
              <span className={styles.segmentLabel}>Average per watcher</span>
              <span className={styles.segmentCount}>
                {emails.watchStats.watchers > 0 ? formatWatchTime(emails.watchStats.watchSecondsTotal / emails.watchStats.watchers) : "-"}
              </span>
            </li>
          </ul>
        ) : (
          <p className={styles.limitLine}>Page opens, visits and watch time are not available yet.</p>
        )}
      </div>

      <div className={styles.tableWrap}>
        <table className={styles.table} aria-label="Emails sent">
          <thead>
            <tr>
              <th scope="col">Email</th>
              <th scope="col">Goes to</th>
              <th scope="col">Sends</th>
              <th scope="col">Status</th>
              <th scope="col" className={styles.numCol}>
                Sent
              </th>
              <th scope="col" className={styles.numCol}>
                Failed
              </th>
              <th scope="col" className={styles.numCol}>
                Would get it now
              </th>
              <th scope="col" className={styles.numCol}>
                Clicked
              </th>
              <th scope="col" className={styles.numCol}>
                Watched after click
              </th>
            </tr>
          </thead>
          <tbody>
            {emails.emails.map((email) => (
              <tr key={`${email.kind}-${email.key}`}>
                <th scope="row" className={`${styles.rowKey} ${styles.emailLabelCell}`}>
                  <a href={previewHref(email)} target="_blank" rel="noreferrer" className={styles.emailLink}>
                    {email.label}
                  </a>
                </th>
                <td className={styles.audienceCell}>{email.audience}</td>
                <td className={styles.nowrapCell}>
                  {formatSendTime(email.sendAtIso)}
                  {email.trigger && (
                    <span className={styles.sendNote}>
                      or about {emails.limits.triggerDelayMinutes} min after someone moves up into this group and stops watching
                    </span>
                  )}
                </td>
                <td className={styles.statusCell}>
                  {email.kind === "reminder" ? (
                    "-"
                  ) : (
                    <>
                      <span className={styles.nameWrap}>
                        <span>{email.trigger && email.state === "closed" ? "Triggered only" : STATE_LABELS[email.state ?? "closed"]}</span>
                        {email.trigger && <span className={styles.triggerPill}>Triggered</span>}
                        {email.deadline && <span className={styles.triggerPill}>Deadline</span>}
                        {email.blocked && <span className={styles.flagPill}>{BLOCK_LABELS[email.blocked]}</span>}
                      </span>
                      {email.skippedWatching > 0 && (
                        <span className={styles.skipNote} data-testid={`skipped-watching-${email.key}`}>
                          Skipped: watching {email.skippedWatching.toLocaleString("en-US")}
                        </span>
                      )}
                      {email.heldQuietHours > 0 && (
                        <span className={styles.skipNote} data-testid={`held-quiet-${email.key}`}>
                          Waiting: quiet hours {email.heldQuietHours.toLocaleString("en-US")}
                        </span>
                      )}
                      {email.heldLimit > 0 && (
                        <span className={styles.skipNote} data-testid={`held-limit-${email.key}`}>
                          Held: {emails.limits.maxPerPerson}-email limit {email.heldLimit.toLocaleString("en-US")}
                        </span>
                      )}
                      {email.heldToday > 0 && (
                        <span className={styles.skipNote} data-testid={`held-today-${email.key}`}>
                          Held: one per day {email.heldToday.toLocaleString("en-US")}
                        </span>
                      )}
                    </>
                  )}
                </td>
                <td className={styles.numCell}>{fmt(email.sent)}</td>
                <td className={email.failed > 0 ? `${styles.numCell} ${styles.failedCount}` : styles.numCell}>
                  {fmt(email.failed)}
                </td>
                <td className={styles.numCell}>{email.wouldGetNow === null ? "-" : fmt(email.wouldGetNow)}</td>
                <td className={styles.numCell}>{email.clicked === null ? "-" : fmt(email.clicked)}</td>
                <td className={styles.numCell}>{email.watchedAfterClick === null ? "-" : fmt(email.watchedAfterClick)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

/** "3 opens, 2 visits", or "-" when never opened (or not available). */
function visitsLabel(stats: WebinarPersonWatchStats | undefined): string {
  if (!stats || stats.opens <= 0) return "-";
  const opens = `${stats.opens.toLocaleString("en-US")} ${stats.opens === 1 ? "open" : "opens"}`;
  return `${opens}, ${stats.visits.toLocaleString("en-US")} ${stats.visits === 1 ? "visit" : "visits"}`;
}

function watchTimeLabel(stats: WebinarPersonWatchStats | undefined): string {
  return stats && stats.watchSeconds > 0 ? formatWatchTime(stats.watchSeconds) : "-";
}

function PersonEmails({
  record,
  labels,
}: {
  record: { sent: string[]; failed: string[] } | undefined;
  labels: ReadonlyMap<string, string>;
}) {
  if (!record || (record.sent.length === 0 && record.failed.length === 0)) return <>-</>;
  const summary = `${record.sent.length}${record.failed.length > 0 ? `, ${record.failed.length} failed` : ""}`;
  return (
    <details className={styles.personEmails}>
      <summary>{summary}</summary>
      <ul>
        {record.sent.map((key) => (
          <li key={`s-${key}`}>{labels.get(key) ?? key}</li>
        ))}
        {record.failed.map((key) => (
          <li key={`f-${key}`} className={styles.failedCount}>
            {labels.get(key) ?? key} (failed)
          </li>
        ))}
      </ul>
    </details>
  );
}

export default function WebinarRegistrationsAdmin({
  canManageMembers,
  initialData,
  briefingEnded = false,
  fontClassName,
}: {
  canManageMembers?: boolean;
  initialData: WebinarAdminClientPayload;
  /** True once the briefing has closed (landing and watch pages show "This briefing has ended"). */
  briefingEnded?: boolean;
  /** next/font variable classes for the headline and body fonts (set by the page). */
  fontClassName?: string;
}) {
  const [data, setData] = useState<WebinarAdminClientPayload>(initialData);
  const [refreshing, setRefreshing] = useState(false);
  const [statusMessage, setStatusMessage] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [search, setSearch] = useState("");
  const [showFlagged, setShowFlagged] = useState(false);
  const [visibleCount, setVisibleCount] = useState(PAGE_BATCH_SIZE);

  async function handleRefresh() {
    setRefreshing(true);
    setError(null);
    setStatusMessage("");
    try {
      const res = await fetch("/api/admin/webinar-registrations", { cache: "no-store" });
      if (!res.ok) {
        throw new Error(`Could not refresh registrations (HTTP ${res.status}).`);
      }
      const next = (await res.json()) as WebinarAdminClientPayload;
      setData(next);
      setStatusMessage("Updated");
    } catch (err) {
      setError(err instanceof Error ? err.message : "Could not refresh registrations.");
    } finally {
      setRefreshing(false);
    }
  }

  const { totals, rates, byDay, bySource, byCampaign, byContent } = data.summary;

  const filteredRows = useMemo<ClientRegistrantRow[]>(() => {
    const query = search.trim().toLowerCase();
    return data.rows.filter((row) => {
      if (row.flagged && !showFlagged) return false;
      if (!query) return true;
      return (
        row.firstName.toLowerCase().includes(query) || row.email.toLowerCase().includes(query)
      );
    });
  }, [data.rows, search, showFlagged]);

  const visibleRows = useMemo(
    () => filteredRows.slice(0, visibleCount),
    [filteredRows, visibleCount],
  );

  const hasMore = filteredRows.length > visibleRows.length;

  const emailLabels = useMemo(
    () => new Map((data.emails?.emails ?? []).map((email) => [email.key, email.label])),
    [data.emails],
  );

  const salesRates = useMemo(() => {
    if (!data.sales) return null;
    return computeWebinarSalesRates(data.sales, {
      registered: totals.registered,
      watched: totals.watched,
      reachedOffer: totals.reachedOffer,
      clickedOffer: totals.clickedOffer,
      bought: totals.bought,
      emailsSent: data.emails ? data.emails.emails.reduce((sum, email) => sum + email.sent, 0) : null,
    });
  }, [data.sales, data.emails, totals]);

  const conversionLines: [string, string][] = salesRates
    ? [
        ["Registered to watched", formatSalesPercent(salesRates.watchedOfRegistered)],
        ["Watched to reached the offer", formatSalesPercent(salesRates.reachedOfWatched)],
        ["Reached the offer to clicked", formatSalesPercent(salesRates.clickedOfReached)],
        ["Clicked to bought", formatSalesPercent(salesRates.boughtOfClicked)],
        ["Bought, of everyone registered", formatSalesPercent(salesRates.boughtOfRegistered)],
        ["Bought, of everyone who watched", formatSalesPercent(salesRates.boughtOfWatched)],
        ["Added the $99 Inner Circle, of unique club buyers", formatSalesPercent(salesRates.innerCircleOfClub)],
      ]
    : [];

  const revenueLines: [string, string][] = salesRates
    ? [
        ["Per registrant", formatSalesPerDollars(salesRates.centsPerRegistrant)],
        ["Per viewer", formatSalesPerDollars(salesRates.centsPerViewer)],
        ["Per person who reached the offer", formatSalesPerDollars(salesRates.centsPerReachedOffer)],
        ["Per unique club buyer", formatSalesPerDollars(salesRates.centsPerBuyer)],
        ["Per email sent", formatSalesPerDollars(salesRates.centsPerEmailSent)],
      ]
    : [];

  const buyersNote = data.sales ? clubBuyersNote(data.sales.club, salesRates?.buyersNotRegistered ?? 0) : [];

  const innerCircleSourceLines: [string, string, { count: number; cents: number }][] = data.sales
    ? [
        ["checkout", "With the club at checkout", data.sales.innerCircle.bySource.checkout],
        ["email", "From the welcome email", data.sales.innerCircle.bySource.email],
        ["app", "From inside the app", data.sales.innerCircle.bySource.app],
        ...(data.sales.innerCircle.bySource.other.count > 0 ? [["other", "Other", data.sales.innerCircle.bySource.other] as [string, string, { count: number; cents: number }]] : []),
      ]
    : [];

  const tiles: HeroTile[] = [
    {
      key: "registered",
      label: "Registrations",
      value: totals.registered.toLocaleString("en-US"),
      sub: totals.registered > 0 ? `${totals.confirmationSent.toLocaleString("en-US")} confirmed` : "-",
    },
    {
      key: "watched",
      label: "Watched",
      value: totals.watched.toLocaleString("en-US"),
      sub: formatRateLabel(rates.watchedOfRegistered, "of registered"),
    },
    {
      key: "reached",
      label: "Reached the offer",
      value: totals.reachedOffer === null ? "-" : totals.reachedOffer.toLocaleString("en-US"),
      sub: formatRateLabel(rates.reachedOfferOfWatched, "of watched"),
    },
    {
      key: "bought",
      label: "Bought",
      value: totals.bought.toLocaleString("en-US"),
      sub: formatRateLabel(rates.boughtOfRegistered, "of registered"),
    },
    {
      key: "revenue",
      label: "Revenue",
      value: data.sales ? formatSalesDollars(data.sales.totalCents) : "-",
      sub: salesRates && salesRates.centsPerRegistrant !== null ? `${formatSalesPerDollars(salesRates.centsPerRegistrant)} per registrant` : "-",
      accent: true,
    },
  ];

  return (
    <main className={fontClassName ? `${styles.page} ${fontClassName}` : styles.page}>
      <div className={styles.wrap}>
        <nav className={styles.topBar} aria-label="Admin navigation">
          <Link href="/admin" className={styles.topLink}>
            ← Back to Admin
          </Link>
          <Link href="/admin/webinar-schedule" className={styles.topLink}>
            Webinar Schedule →
          </Link>
        </nav>

        <header className={styles.header}>
          <div className={styles.headerText}>
            <p className={styles.eyebrow}>Webinar Registrations</p>
            <h1 className={styles.title}>{data.webinar.title}</h1>
            <p className={styles.subtitle}>
              {formatPremiereEastern(data.webinar.startsAtIso)}
              {briefingEnded && (
                <span className={styles.endedBadge} data-testid="briefing-ended-badge">
                  Ended
                </span>
              )}
            </p>
          </div>
          <div className={styles.headActions}>
            {canManageMembers && <a href="/admin/members/paying">Paying members</a>}
            <button
              type="button"
              className={styles.primaryBtn}
              disabled={refreshing}
              onClick={handleRefresh}
            >
              {refreshing ? "Refreshing..." : "Refresh"}
            </button>
            <a
              href="/api/admin/webinar-registrations?format=csv"
              className={styles.secondaryBtn}
            >
              Download CSV
            </a>
            <span className={styles.refreshStatus} role="status" aria-live="polite">
              {statusMessage}
            </span>
          </div>
        </header>

        {error && (
          <div className={`${styles.banner} ${styles.bannerError}`} role="alert">
            <span>{error}</span>
            <button
              type="button"
              className={styles.dismissBtn}
              aria-label="Dismiss error"
              onClick={() => setError(null)}
            >
              ×
            </button>
          </div>
        )}

        <section className={styles.statsWrap} aria-label="Headline numbers">
          <HeroTiles tiles={tiles} />
          <p className={styles.hiddenNote}>
            Spam-trap sign-ups hidden: {totals.flagged.toLocaleString("en-US")}
          </p>
        </section>

        <ChartGrid>
          <FunnelChart totals={totals} />
          <SalesOverTime timeline={data.sales?.timeline} totalCents={data.sales?.totalCents ?? 0} />
          <RetentionChart curve={data.charts?.retention} offerAtSeconds={data.charts?.offerAtSeconds} />
          <SignupsByDay byDay={byDay} />
          <SignupsBySource bySource={bySource} registered={totals.registered} />
          <EmailPerformance emails={data.emails?.emails} />
        </ChartGrid>

        {data.sales && (
          <section className={styles.statsWrap} aria-labelledby="sales-heading" data-testid="webinar-sales">
            <div className={styles.sectionHead}>
              <h2 id="sales-heading" className={styles.sectionTitle}>
                Sales
              </h2>
              <span className={styles.sectionMeta}>Since the premiere</span>
            </div>
            <div className={styles.salesGrid}>
              <div className={styles.statTile} data-testid="sales-club">
                <div className={styles.statLabel}>$1 Booker Stock Club</div>
                <div className={styles.clubTrio}>
                  <div data-testid="club-payments">
                    <div className={styles.statValue}>{data.sales.club.count.toLocaleString("en-US")}</div>
                    <div className={styles.statSub}>Total payments</div>
                  </div>
                  <div data-testid="club-buyers">
                    <div className={styles.statValue}>{data.sales.club.buyers.toLocaleString("en-US")}</div>
                    <div className={styles.statSub}>Unique buyers</div>
                  </div>
                  <div data-testid="club-new-members">
                    <div className={styles.statValue}>{data.sales.club.newMembers.toLocaleString("en-US")}</div>
                    <div className={styles.statSub}>New members</div>
                  </div>
                </div>
                <div className={styles.statSub}>{formatSalesDollars(data.sales.club.cents)} from all payments</div>
              </div>
              <div className={styles.statTile} data-testid="sales-inner-circle">
                <div className={styles.statLabel}>$99 Inner Circle</div>
                <div className={styles.statValue}>{data.sales.innerCircle.count.toLocaleString("en-US")}</div>
                <div className={styles.statSub}>{formatSalesDollars(data.sales.innerCircle.cents)}</div>
                <dl className={styles.ratesList} data-testid="inner-circle-by-source">
                  {innerCircleSourceLines.map(([key, label, part]) => (
                    <div key={key} className={styles.ratesRow}>
                      <dt>{label}</dt>
                      <dd>
                        {part.count.toLocaleString("en-US")} · {formatSalesDollars(part.cents)}
                      </dd>
                    </div>
                  ))}
                </dl>
              </div>
              <div className={styles.statTile} data-testid="sales-total">
                <div className={styles.statLabel}>Total</div>
                <div className={styles.statValue}>{formatSalesDollars(data.sales.totalCents)}</div>
                <div className={styles.statSub}>
                  {(data.sales.club.count + data.sales.innerCircle.count).toLocaleString("en-US")} purchases
                </div>
              </div>
            </div>
            {salesRates && (
              <div className={styles.ratesGrid}>
                <div className={styles.statTile} data-testid="rates-conversion">
                  <div className={styles.statLabel}>Conversion</div>
                  <dl className={styles.ratesList}>
                    {conversionLines.map(([label, value]) => (
                      <div key={label} className={styles.ratesRow}>
                        <dt>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
                <div className={styles.statTile} data-testid="rates-revenue">
                  <div className={styles.statLabel}>Revenue</div>
                  <dl className={styles.ratesList}>
                    {revenueLines.map(([label, value]) => (
                      <div key={label} className={styles.ratesRow}>
                        <dt>{label}</dt>
                        <dd>{value}</dd>
                      </div>
                    ))}
                  </dl>
                </div>
              </div>
            )}
            {buyersNote.length > 0 && (
              <p className={styles.hiddenNote} data-testid="buyers-note">
                {buyersNote.join(" ")}
              </p>
            )}
          </section>
        )}

        <section className={styles.section} aria-labelledby="sources-heading">
          <h2 id="sources-heading" className={styles.sectionTitle}>
            Where they came from
          </h2>
          <div className={styles.groupGrid}>
            <GroupTable
              heading="By source"
              firstColumnLabel="Source"
              tableAriaLabel="Sign-ups by source"
              groups={bySource}
            />
            <GroupTable
              heading="By campaign"
              firstColumnLabel="Campaign"
              tableAriaLabel="Sign-ups by campaign"
              groups={byCampaign}
            />
            <GroupTable
              heading="By email (utm_content)"
              firstColumnLabel="Content"
              tableAriaLabel="Sign-ups by email"
              groups={byContent}
              spanFull
            />
          </div>
        </section>

        <EmailsSection emails={data.emails} />

        <section className={styles.section} aria-labelledby="registrants-heading">
          <div className={styles.sectionHead}>
            <h2 id="registrants-heading" className={styles.sectionTitle}>
              Registrants
            </h2>
            <span className={styles.sectionMeta}>
              Showing {visibleRows.length.toLocaleString("en-US")} of{" "}
              {filteredRows.length.toLocaleString("en-US")}
            </span>
          </div>

          <div className={styles.controls}>
            <div className={styles.searchField}>
              <label htmlFor="webinar-registrant-search" className={styles.label}>
                Search name or email
              </label>
              <input
                id="webinar-registrant-search"
                type="search"
                className={styles.input}
                placeholder="Type a name or email"
                value={search}
                onChange={(e) => {
                  setSearch(e.target.value);
                  setVisibleCount(PAGE_BATCH_SIZE);
                }}
              />
            </div>

            <label className={styles.checkboxLabel}>
              <input
                type="checkbox"
                className={styles.checkbox}
                checked={showFlagged}
                onChange={(e) => {
                  setShowFlagged(e.target.checked);
                  setVisibleCount(PAGE_BATCH_SIZE);
                }}
              />
              <span>Show spam-trap sign-ups</span>
            </label>
          </div>

          {visibleRows.length === 0 ? (
            <p className={styles.empty}>
              {data.rows.length === 0 ? "No registrants yet." : "No matching registrants."}
            </p>
          ) : (
            <div className={styles.tableWrap}>
              <table className={styles.table} aria-label="Registrants">
                <thead>
                  <tr>
                    <th scope="col">Name</th>
                    <th scope="col">Email</th>
                    <th scope="col">Signed up</th>
                    <th scope="col">Source</th>
                    <th scope="col" className={styles.numCol}>
                      Watched
                    </th>
                    <th scope="col">Clicked offer</th>
                    <th scope="col">Bought</th>
                    <th scope="col">Page visits</th>
                    <th scope="col" className={styles.numCol}>
                      Watch time
                    </th>
                    <th scope="col">Emails</th>
                  </tr>
                </thead>
                <tbody>
                  {visibleRows.map((row) => (
                    <tr key={row.id} className={row.flagged ? styles.flaggedRow : undefined}>
                      <td className={styles.nameCell}>
                        <span className={styles.nameWrap}>
                          <span>{row.firstName}</span>
                          {row.flagged && <span className={styles.flagPill}>Spam-trap</span>}
                        </span>
                      </td>
                      <td className={styles.emailCell}>{row.email}</td>
                      <td className={styles.nowrapCell}>
                        {formatSignedUpEastern(row.createdAt)}
                      </td>
                      <td>{formatSourceCell(row.utmSource)}</td>
                      <td className={styles.numCell}>
                        {formatWatchedPosition(row.maxPositionSeconds, row.firstWatchedAt)}
                      </td>
                      <td>{row.offerClickedAt ? "Yes" : "-"}</td>
                      <td>{row.boughtAt ? "Yes" : "-"}</td>
                      <td className={styles.nowrapCell}>{visitsLabel(data.emails?.personStats?.[row.id])}</td>
                      <td className={styles.numCell}>{watchTimeLabel(data.emails?.personStats?.[row.id])}</td>
                      <td className={styles.personEmailsCell}>
                        <PersonEmails record={data.emails?.people[row.id]} labels={emailLabels} />
                      </td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}

          {hasMore && (
            <div className={styles.moreRow}>
              <button
                type="button"
                className={styles.secondaryBtn}
                onClick={() => setVisibleCount((c) => c + PAGE_BATCH_SIZE)}
              >
                Show more
              </button>
            </div>
          )}
        </section>
      </div>
    </main>
  );
}
