"use client";

import React, { useEffect, useState } from "react";
import dynamic from "next/dynamic";
import type { WebinarDayCount, WebinarGroupStats, WebinarSummaryTotals } from "@/lib/webinar/adminStats";
import {
  buildFunnelSteps,
  formatVideoTime,
  niceCeiling,
  retentionShareAt,
  topGroups,
  type RetentionCurve,
  type SalesTimeline,
} from "@/lib/webinar/charts";
import type { WebinarEmailMetricRow } from "@/lib/webinar/emailMetrics";
import { formatSalesDollars, formatSalesPercent } from "@/lib/webinar/sales";
import styles from "./WebinarCharts.module.css";

// three.js is fetched only when this admin page decides to show the 3D funnel (never on the server).
const Funnel3D = dynamic(() => import("./Funnel3D"), { ssr: false, loading: () => null });

/** True when the browser can draw WebGL and the person has not asked for reduced motion. */
function canShow3d(): boolean {
  if (typeof window === "undefined" || typeof document === "undefined") return false;
  try {
    if (window.matchMedia?.("(prefers-reduced-motion: reduce)").matches) return false;
    const canvas = document.createElement("canvas");
    return Boolean(canvas.getContext("webgl2") || canvas.getContext("webgl"));
  } catch {
    return false;
  }
}

const num = (n: number) => n.toLocaleString("en-US");
const wholePercent = (share: number) => `${Math.round(share * 100)}%`;

const ET_TIME = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", hour: "numeric", minute: "2-digit" });
const ET_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric" });
const ET_DAY_HOUR = new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", hour: "numeric" });
const UTC_DAY = new Intl.DateTimeFormat("en-US", { timeZone: "UTC", month: "short", day: "numeric" });

function dayLabel(dateKey: string): string {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(dateKey);
  if (!match) return dateKey;
  return UTC_DAY.format(new Date(Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]))));
}

/** A bucket's start in Eastern time, as short as the bucket width allows. */
function bucketLabel(iso: string, bucketMinutes: number, withDay = false): string {
  const date = new Date(Date.parse(iso));
  if (bucketMinutes >= 360) return bucketMinutes >= 1440 ? ET_DAY.format(date) : ET_DAY_HOUR.format(date);
  if (bucketMinutes >= 60) return ET_DAY_HOUR.format(date);
  return withDay ? `${ET_DAY.format(date)}, ${ET_TIME.format(date)}` : ET_TIME.format(date);
}

function bucketWidthLabel(minutes: number): string {
  if (minutes >= 1440) return minutes === 1440 ? "one day" : `${minutes / 1440} days`;
  if (minutes >= 60) return minutes === 60 ? "one hour" : `${minutes / 60} hours`;
  return `${minutes} minutes`;
}

/** Indexes to label along an axis of `count` slots: at most `max` of them, evenly spaced from the first. */
function tickIndexes(count: number, max: number): number[] {
  if (count <= 0) return [];
  let step = 1;
  for (const candidate of [1, 2, 4, 8, 12, 16, 24, 48, 96, 192, 384]) {
    step = candidate;
    if (count / candidate <= max) break;
  }
  const out: number[] = [];
  for (let i = 0; i < count; i += step) out.push(i);
  return out;
}

function ChartCard({
  testId,
  kicker,
  title,
  meta,
  wide = false,
  children,
}: {
  testId: string;
  kicker: string;
  title: string;
  meta?: string;
  wide?: boolean;
  children: React.ReactNode;
}) {
  return (
    <section className={wide ? `${styles.card} ${styles.cardWide}` : styles.card} data-testid={testId} aria-label={kicker}>
      <header className={styles.cardHead}>
        <div className={styles.kickerRow}>
          <h2 className={styles.kicker}>{kicker}</h2>
          {meta && <span className={styles.meta}>{meta}</span>}
        </div>
        <p className={styles.cardTitle}>{title}</p>
      </header>
      {children}
    </section>
  );
}

function Quiet({ children }: { children: string }) {
  return (
    <p className={styles.quiet} data-testid="chart-empty">
      <span className={styles.quietDash} aria-hidden="true">
        -
      </span>
      <span>{children}</span>
    </p>
  );
}

function Numbers({ label, head, rows }: { label: string; head: string[]; rows: (string | number)[][] }) {
  return (
    <details className={styles.numbers}>
      <summary>Show the numbers</summary>
      <div className={styles.numbersWrap}>
        <table className={styles.numbersTable} aria-label={label}>
          <thead>
            <tr>
              {head.map((cell, i) => (
                <th key={cell} scope="col" className={i > 0 ? styles.numRight : undefined}>
                  {cell}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((row, r) => (
              <tr key={r}>
                {row.map((cell, i) => (i === 0 ? <th key={i} scope="row">{cell}</th> : <td key={i} className={styles.numRight}>{cell}</td>))}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </details>
  );
}

/** The hover or tap box on a time chart: exact values for the slot under the pointer. */
function Tip({ at, title, testId, children }: { at: number; title: string; testId?: string; children: [string, string][] }) {
  const flip = at > 0.55;
  return (
    <span
      className={flip ? `${styles.tip} ${styles.tipFlip}` : styles.tip}
      style={flip ? { right: `${(1 - at) * 100}%` } : { left: `${at * 100}%` }}
      data-testid={testId}
      role="status"
    >
      <span className={styles.tipTitle}>{title}</span>
      {children.map(([label, value]) => (
        <span key={label} className={styles.tipRow}>
          <span>{label}</span>
          <span className={styles.tipValue}>{value}</span>
        </span>
      ))}
    </span>
  );
}

/** Index under the pointer for a plot split into `count` equal slots. */
function slotAt(event: React.PointerEvent<HTMLElement>, count: number): number {
  const rect = event.currentTarget.getBoundingClientRect();
  if (rect.width <= 0 || count <= 0) return 0;
  return Math.min(count - 1, Math.max(0, Math.floor(((event.clientX - rect.left) / rect.width) * count)));
}

export function ChartGrid({ children }: { children: React.ReactNode }) {
  return <div className={styles.chartGrid}>{children}</div>;
}

/* ---------- 1. Headline numbers ---------- */

export interface HeroTile {
  key: string;
  label: string;
  value: string;
  sub: string;
  accent?: boolean;
}

export function HeroTiles({ tiles }: { tiles: HeroTile[] }) {
  return (
    <div className={styles.hero} data-testid="chart-hero">
      {tiles.map((tile) => (
        <div key={tile.key} className={tile.accent ? `${styles.heroTile} ${styles.heroAccent}` : styles.heroTile} data-testid={`hero-${tile.key}`}>
          <div className={styles.heroLabel}>{tile.label}</div>
          <div className={styles.heroValue}>{tile.value}</div>
          <div className={styles.heroSub}>{tile.sub}</div>
        </div>
      ))}
    </div>
  );
}

/* ---------- 2. Funnel ---------- */

export function FunnelChart({ totals }: { totals: Pick<WebinarSummaryTotals, "registered" | "watched" | "reachedOffer" | "clickedOffer" | "bought"> }) {
  const steps = buildFunnelSteps(totals);
  const [active, setActive] = useState<string | null>(null);
  const [show3d, setShow3d] = useState(false);
  const empty = totals.registered <= 0;
  useEffect(() => {
    setShow3d(!empty && canShow3d());
  }, [empty]);
  const boughtShare = steps[4].ofRegistered;
  const title = empty
    ? "No sign-ups yet"
    : `${num(totals.bought)} of ${num(totals.registered)} registrants bought${boughtShare === null ? "" : ` (${formatSalesPercent(boughtShare)})`}`;
  return (
    <ChartCard testId="chart-funnel" kicker="Funnel" title={title} meta="Percent is the share of the step before" wide>
      {empty ? (
        <Quiet>The funnel fills in as people register.</Quiet>
      ) : (
        <div className={show3d ? `${styles.funnelSplit} ${styles.funnelSplitOn}` : styles.funnelSplit}>
          <ol className={styles.funnel} onPointerLeave={() => setActive(null)}>
            {steps.map((step) => (
              <li
                key={step.key}
                className={active === step.key ? `${styles.funnelRow} ${styles.funnelRowOn}` : styles.funnelRow}
                data-testid={`funnel-${step.key}`}
                onPointerEnter={() => setActive(step.key)}
                onPointerDown={() => setActive(step.key)}
              >
                <span className={styles.funnelLabel}>{step.label}</span>
                <span className={styles.funnelBarCell}>
                  <span
                    className={styles.funnelBar}
                    style={{ width: `${step.ofRegistered === null ? 0 : step.ofRegistered * 100}%` }}
                    aria-hidden="true"
                  />
                  <span className={styles.funnelCount}>{step.count === null ? "-" : num(step.count)}</span>
                </span>
                <span className={styles.funnelRate}>{step.key === "registered" ? "" : formatSalesPercent(step.ofPrevious)}</span>
              </li>
            ))}
          </ol>
          {show3d && <Funnel3D steps={steps} active={active} onActive={setActive} onFail={() => setShow3d(false)} />}
        </div>
      )}
    </ChartCard>
  );
}

/* ---------- 3. Sales over time ---------- */

function Columns({
  values,
  max,
  hover,
  label,
}: {
  values: number[];
  max: number;
  hover: number | null;
  label: string;
}) {
  const peak = values.reduce((best, v, i) => (v > values[best] ? i : best), 0);
  const total = values.reduce((sum, v) => sum + v, 0);
  return (
    <div className={styles.colsPanel}>
      <div className={styles.panelLabel}>
        <span>{label}</span>
        <span className={styles.panelValue}>{num(total)}</span>
      </div>
      <div className={values.length > 48 ? `${styles.cols} ${styles.colsDense}` : styles.cols} role="img" aria-label={`${label}: ${num(total)}`}>
        {values.map((value, i) => (
          <span key={i} className={hover === i ? `${styles.colSlot} ${styles.colSlotOn}` : styles.colSlot}>
            {value > 0 && i === peak && total > 0 && <span className={styles.colCap}>{num(value)}</span>}
            <span className={styles.col} style={{ height: `${max > 0 ? Math.max((value / max) * 100, value > 0 ? 4 : 0) : 0}%` }} />
          </span>
        ))}
      </div>
    </div>
  );
}

export function SalesOverTime({ timeline, totalCents }: { timeline: SalesTimeline | null | undefined; totalCents: number }) {
  const [hover, setHover] = useState<number | null>(null);
  const buckets = timeline?.buckets ?? [];
  const n = buckets.length;
  const purchases = buckets.reduce((sum, b) => sum + b.club + b.innerCircle, 0);
  const bucketMinutes = timeline?.bucketMinutes ?? 15;
  const kicker = "Sales since the premiere";

  if (n === 0 || purchases === 0) {
    return (
      <ChartCard testId="chart-sales-time" kicker={kicker} title="No sales yet" meta="Eastern time" wide>
        <Quiet>Revenue and purchases appear here after the first sale.</Quiet>
      </ChartCard>
    );
  }

  const last = buckets[n - 1].cumulativeCents;
  const top = niceCeiling(last / 100) * 100;
  const line = [`0,100`, ...buckets.map((b, i) => `${(((i + 1) / n) * 100).toFixed(3)},${(100 - (b.cumulativeCents / top) * 100).toFixed(3)}`)];
  const countMax = buckets.reduce((max, b) => Math.max(max, b.club, b.innerCircle), 0);
  const multiDay = ET_DAY.format(new Date(Date.parse(buckets[0].startIso))) !== ET_DAY.format(new Date(Date.parse(buckets[n - 1].startIso)));
  const ticks = tickIndexes(n, 6);
  const shown = hover === null ? null : buckets[hover];

  return (
    <ChartCard
      testId="chart-sales-time"
      kicker={kicker}
      title={`${formatSalesDollars(totalCents)} from ${num(purchases)} ${purchases === 1 ? "purchase" : "purchases"}`}
      meta={`Eastern time, each bar is ${bucketWidthLabel(bucketMinutes)}`}
      wide
    >
      <div
        className={styles.timePlot}
        onPointerMove={(event) => setHover(slotAt(event, n))}
        onPointerDown={(event) => setHover(slotAt(event, n))}
        onPointerLeave={() => setHover(null)}
      >
        {hover !== null && shown && (
          <>
            <span className={styles.crosshair} style={{ left: `${((hover + 0.5) / n) * 100}%` }} aria-hidden="true" />
            <Tip at={(hover + 0.5) / n} testId="sales-readout" title={`${bucketLabel(shown.startIso, bucketMinutes, multiDay)} ET`}>
              {[
                ["$1 club", num(shown.club)],
                ["$99 Inner Circle", num(shown.innerCircle)],
                ["Sales", formatSalesDollars(shown.cents)],
                ["Total so far", formatSalesDollars(shown.cumulativeCents)],
              ]}
            </Tip>
          </>
        )}
        <div className={styles.panelLabel}>
          <span>Total revenue</span>
          <span className={styles.panelValue}>{formatSalesDollars(last)}</span>
        </div>
        <div className={styles.linePlot} role="img" aria-label={`Total revenue since the premiere: ${formatSalesDollars(last)}`}>
          {[1, 0.5].map((fraction) => (
            <span key={fraction} className={styles.grid} style={{ top: `${(1 - fraction) * 100}%` }}>
              <span className={styles.gridLabel}>{formatSalesDollars(top * fraction)}</span>
            </span>
          ))}
          <svg className={styles.svg} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <polygon className={styles.area} points={`${line.join(" ")} 100,100`} />
            <polyline className={styles.line} points={line.join(" ")} vectorEffect="non-scaling-stroke" />
          </svg>
          <span className={styles.endDot} style={{ top: `${100 - (last / top) * 100}%` }} aria-hidden="true" />
        </div>
        <Columns values={buckets.map((b) => b.club)} max={countMax} hover={hover} label="$1 Booker Stock Club purchases" />
        <Columns values={buckets.map((b) => b.innerCircle)} max={countMax} hover={hover} label="$99 Inner Circle purchases" />
        <div className={styles.xAxis} aria-hidden="true">
          {ticks.map((i) => (
            <span key={i} className={styles.xTick} style={{ left: `${(i / n) * 100}%` }}>
              {bucketLabel(buckets[i].startIso, bucketMinutes)}
            </span>
          ))}
        </div>
      </div>
      <Numbers
        label="Sales by time"
        head={["Starting (Eastern)", "$1 club", "$99 Inner Circle", "Sales", "Total so far"]}
        rows={buckets
          .filter((b) => b.club + b.innerCircle > 0)
          .map((b) => [bucketLabel(b.startIso, bucketMinutes, true), num(b.club), num(b.innerCircle), formatSalesDollars(b.cents), formatSalesDollars(b.cumulativeCents)])}
      />
    </ChartCard>
  );
}

/* ---------- 4. Audience retention ---------- */

export function RetentionChart({ curve, offerAtSeconds }: { curve: RetentionCurve | null | undefined; offerAtSeconds: number | null | undefined }) {
  const [hover, setHover] = useState<number | null>(null);
  const kicker = "Audience retention";
  const points = curve?.points ?? [];
  if (!curve || points.length < 2 || curve.viewers <= 0) {
    return (
      <ChartCard testId="chart-retention" kicker={kicker} title="Nobody has watched yet" wide>
        <Quiet>The curve appears once someone starts the video.</Quiet>
      </ChartCard>
    );
  }

  const duration = curve.durationSeconds;
  const x = (second: number) => (second / duration) * 100;
  const line = points.map((p) => `${x(p.second).toFixed(3)},${(100 - p.share * 100).toFixed(3)}`);
  const offer = typeof offerAtSeconds === "number" && offerAtSeconds > 0 && offerAtSeconds < duration ? offerAtSeconds : null;
  const offerShare = offer === null ? null : retentionShareAt(curve, offer);
  const end = points[points.length - 1];
  const title =
    offer !== null && offerShare !== null
      ? `${wholePercent(offerShare)} of viewers were still watching when the offer appeared`
      : `${wholePercent(end.share)} of viewers watched to the end`;
  const minuteTicks: number[] = [];
  for (let s = 0; s < duration - 20; s += 60) minuteTicks.push(s);
  const shown = hover === null ? null : points[hover];
  const pickPoint = (event: React.PointerEvent<HTMLElement>) => {
    const rect = event.currentTarget.getBoundingClientRect();
    const second = rect.width > 0 ? ((event.clientX - rect.left) / rect.width) * duration : 0;
    let best = 0;
    points.forEach((p, i) => {
      if (Math.abs(p.second - second) < Math.abs(points[best].second - second)) best = i;
    });
    setHover(best);
  };

  return (
    <ChartCard testId="chart-retention" kicker={kicker} title={title} meta={`${num(curve.viewers)} ${curve.viewers === 1 ? "viewer" : "viewers"}, by furthest point reached`} wide>
      <div
        className={styles.timePlot}
        onPointerMove={pickPoint}
        onPointerDown={pickPoint}
        onPointerLeave={() => setHover(null)}
      >
        <div className={`${styles.linePlot} ${styles.linePlotTall}`} role="img" aria-label={`${title}. ${wholePercent(end.share)} reached the end.`}>
          {[1, 0.5].map((fraction) => (
            <span key={fraction} className={styles.grid} style={{ top: `${(1 - fraction) * 100}%` }}>
              <span className={styles.gridLabel}>{wholePercent(fraction)}</span>
            </span>
          ))}
          <svg className={styles.svg} viewBox="0 0 100 100" preserveAspectRatio="none" aria-hidden="true" focusable="false">
            <polygon className={styles.area} points={`0,100 ${line.join(" ")} 100,100`} />
            <polyline className={styles.line} points={line.join(" ")} vectorEffect="non-scaling-stroke" />
          </svg>
          {offer !== null && (
            <span className={styles.marker} style={{ left: `${x(offer)}%` }} data-testid="retention-offer">
              <span className={styles.markerLabel}>
                Offer at {formatVideoTime(offer)}
                {offerShare === null ? "" : `: ${wholePercent(offerShare)}`}
              </span>
            </span>
          )}
          {shown && (
            <>
              <span className={styles.crosshair} style={{ left: `${x(shown.second)}%` }} aria-hidden="true" />
              <span className={styles.crossDot} style={{ left: `${x(shown.second)}%`, top: `${100 - shown.share * 100}%` }} aria-hidden="true" />
              <Tip at={shown.second / duration} testId="retention-readout" title={`At ${formatVideoTime(shown.second)}`}>
                {[
                  ["Still watching", wholePercent(shown.share)],
                  ["Viewers", `${num(shown.viewers)} of ${num(curve.viewers)}`],
                ]}
              </Tip>
            </>
          )}
          <span className={styles.endDot} style={{ top: `${100 - end.share * 100}%` }} aria-hidden="true" />
          <span
            className={end.share < 0.18 ? `${styles.endLabel} ${styles.endLabelAbove}` : styles.endLabel}
            style={{ top: `${100 - end.share * 100}%` }}
            data-testid="retention-end"
          >
            End: {wholePercent(end.share)}
          </span>
        </div>
        <div className={styles.xAxis} aria-hidden="true">
          {minuteTicks.map((second) => (
            <span key={second} className={styles.xTick} style={{ left: `${x(second)}%` }}>
              {formatVideoTime(second)}
            </span>
          ))}
          <span className={`${styles.xTick} ${styles.xTickEnd}`}>{formatVideoTime(duration)}</span>
        </div>
      </div>
      <Numbers
        label="Viewers still watching by video time"
        head={["Video time", "Still watching", "Share"]}
        rows={points.map((p) => [formatVideoTime(p.second), num(p.viewers), formatSalesPercent(p.share)])}
      />
    </ChartCard>
  );
}

/* ---------- 5. Sign-ups by day and by source ---------- */

export function SignupsByDay({ byDay }: { byDay: readonly WebinarDayCount[] }) {
  const [hover, setHover] = useState<number | null>(null);
  const kicker = "Sign-ups by day";
  const total = byDay.reduce((sum, day) => sum + day.count, 0);
  if (byDay.length === 0 || total === 0) {
    return (
      <ChartCard testId="chart-by-day" kicker={kicker} title="No sign-ups yet" meta="Eastern time">
        <Quiet>Each day gets a bar once people register.</Quiet>
      </ChartCard>
    );
  }
  const peak = byDay.reduce((best, day, i) => (day.count > byDay[best].count ? i : best), 0);
  const top = niceCeiling(byDay[peak].count);
  const ticks = tickIndexes(byDay.length, 5);
  const shown = hover === null ? null : byDay[hover];
  return (
    <ChartCard
      testId="chart-by-day"
      kicker={kicker}
      title={`The busiest day was ${dayLabel(byDay[peak].date)}, with ${num(byDay[peak].count)}`}
      meta={`${num(total)} in all, Eastern time`}
    >
      <div
        className={styles.timePlot}
        onPointerMove={(event) => setHover(slotAt(event, byDay.length))}
        onPointerDown={(event) => setHover(slotAt(event, byDay.length))}
        onPointerLeave={() => setHover(null)}
      >
        {hover !== null && shown && (
          <Tip at={(hover + 0.5) / byDay.length} title={dayLabel(shown.date)}>
            {[["Sign-ups", num(shown.count)]]}
          </Tip>
        )}
        <div className={`${styles.cols} ${styles.colsTall}`} role="img" aria-label={`Sign-ups by day, ${num(total)} in all`}>
          {[1, 0.5].map((fraction) => (
            <span key={fraction} className={styles.grid} style={{ top: `${(1 - fraction) * 100}%` }}>
              <span className={styles.gridLabel}>{num(top * fraction)}</span>
            </span>
          ))}
          {byDay.map((day, i) => (
            <span key={day.date} className={hover === i ? `${styles.colSlot} ${styles.colSlotOn}` : styles.colSlot}>
              <span className={styles.col} style={{ height: `${Math.max((day.count / top) * 100, day.count > 0 ? 1.5 : 0)}%` }} />
            </span>
          ))}
        </div>
        <div className={styles.xAxis} aria-hidden="true">
          {ticks.map((i) => (
            <span key={i} className={styles.xTick} style={{ left: `${(i / byDay.length) * 100}%` }}>
              {dayLabel(byDay[i].date)}
            </span>
          ))}
        </div>
      </div>
      <Numbers label="Sign-ups by day" head={["Day", "Sign-ups"]} rows={byDay.map((day) => [dayLabel(day.date), num(day.count)])} />
    </ChartCard>
  );
}

export function SignupsBySource({ bySource, registered }: { bySource: readonly WebinarGroupStats[]; registered: number }) {
  const groups = topGroups(bySource, 6);
  const kicker = "Sign-ups by source";
  if (groups.length === 0) {
    return (
      <ChartCard testId="chart-by-source" kicker={kicker} title="No sign-ups yet">
        <Quiet>Sources appear once people register.</Quiet>
      </ChartCard>
    );
  }
  const max = groups.reduce((m, g) => (!g.rest && g.count > m ? g.count : m), 0) || groups[0].count;
  const lead = groups[0];
  const leadShare = registered > 0 ? lead.count / registered : null;
  return (
    <ChartCard
      testId="chart-by-source"
      kicker={kicker}
      title={leadShare === null ? `${lead.key} leads` : `${wholePercent(leadShare)} came from ${lead.key}`}
    >
      <ul className={styles.hbars}>
        {groups.map((group) => (
          <li key={`${group.rest ? "rest" : "src"}-${group.key}`} className={styles.hbarRow}>
            <span className={styles.hbarLabel}>{group.key}</span>
            <span className={styles.hbarCell}>
              <span
                className={group.rest ? `${styles.hbar} ${styles.hbarContext}` : styles.hbar}
                style={{ width: `${Math.min(100, (group.count / max) * 100)}%` }}
                aria-hidden="true"
              />
              <span className={styles.hbarValue}>{num(group.count)}</span>
            </span>
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}

/* ---------- 6. Email performance ---------- */

export function EmailPerformance({ emails }: { emails: readonly WebinarEmailMetricRow[] | null | undefined }) {
  const kicker = "Email performance";
  const all = emails ?? [];
  const sentRows = all.filter((email) => email.sent > 0);
  if (sentRows.length === 0) {
    return (
      <ChartCard testId="chart-emails" kicker={kicker} title="No emails sent yet" wide>
        <Quiet>Each email gets a row once it goes out.</Quiet>
      </ChartCard>
    );
  }
  const max = sentRows.reduce((m, email) => Math.max(m, email.sent), 0);
  const totalSent = sentRows.reduce((sum, email) => sum + email.sent, 0);
  const totalClicks = all.reduce((sum, email) => sum + (email.clicked ?? 0), 0);
  const waiting = all.length - sentRows.length;
  return (
    <ChartCard
      testId="chart-emails"
      kicker={kicker}
      title={`${num(totalSent)} emails sent, ${num(totalClicks)} ${totalClicks === 1 ? "click" : "clicks"}`}
      meta={waiting > 0 ? `${num(waiting)} more not sent yet` : undefined}
      wide
    >
      <div className={styles.key} aria-hidden="true">
        <span className={styles.keyItem}>
          <span className={`${styles.keySwatch} ${styles.hbarContext}`} />
          Sent
        </span>
        <span className={styles.keyItem}>
          <span className={styles.keySwatch} />
          Clicked
        </span>
      </div>
      <ul className={styles.emailRows}>
        {sentRows.map((email) => (
          <li key={`${email.kind}-${email.key}`} className={styles.emailRow} data-testid="email-bar-row">
            <span className={styles.emailName}>{email.label}</span>
            <span className={styles.emailBars}>
              <span className={styles.hbarCell}>
                <span className={`${styles.hbar} ${styles.hbarThin} ${styles.hbarContext}`} style={{ width: `${(email.sent / max) * 100}%` }} aria-hidden="true" />
                <span className={styles.hbarValue}>
                  <span className={styles.srOnly}>Sent </span>
                  {num(email.sent)}
                </span>
              </span>
              <span className={styles.hbarCell}>
                <span className={`${styles.hbar} ${styles.hbarThin}`} style={{ width: `${((email.clicked ?? 0) / max) * 100}%` }} aria-hidden="true" />
                <span className={styles.hbarValue}>
                  <span className={styles.srOnly}>Clicked </span>
                  {email.clicked === null ? "-" : num(email.clicked)}
                </span>
              </span>
            </span>
          </li>
        ))}
      </ul>
    </ChartCard>
  );
}
