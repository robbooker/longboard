"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, useSyncExternalStore } from "react";
import {
  clampMeterPct,
  describePriceLabel,
  formatAlertTimeEt,
  formatDollarPrice,
  formatMeterStatusText,
  formatSuperstarBorrow,
  formatTradingDay,
  formatUpAtAlertPct,
  formatUpdatedTimeEt,
  meterAngleDeg,
  sortSuperstarCards,
  type SuperstarCard,
  type SuperstarResponse,
} from "@/lib/superstarShorts";
import {
  SUPERSTAR_ABOUT_LINES,
  SUPERSTAR_ABOUT_STORAGE_KEY,
  SUPERSTAR_ABOUT_TITLE,
  SUPERSTAR_CUMULATIVE_COLUMNS,
  SUPERSTAR_CUMULATIVE_ROWS,
  SUPERSTAR_CUMULATIVE_TITLE,
  SUPERSTAR_GOOD_TO_KNOW_ITEMS,
  SUPERSTAR_GOOD_TO_KNOW_TITLE,
  SUPERSTAR_GROUP_TEST_COLUMNS,
  SUPERSTAR_GROUP_TEST_ROWS,
  SUPERSTAR_RESULTS_INTRO,
  SUPERSTAR_RESULTS_TITLE,
  formatSignedDollars,
  formatWholePercent,
  readSuperstarAboutOpen,
  writeSuperstarAboutOpen,
  type AboutStorageLike,
} from "@/lib/superstarShortsResearch";
import styles from "./SuperstarShorts.module.css";

const REFRESH_EVERY_MS = 15_000;

type LoadState =
  | { kind: "loading" }
  | { kind: "denied" }
  | { kind: "error" }
  | { kind: "ready"; data: SuperstarResponse; stale: boolean };

export type SuperstarShortsProps = {
  /** Compact mode when rendered inside a Quad pane or Six card. */
  compact?: boolean;
  /** When false (hidden pane/tab), polling pauses. Defaults to true. */
  visible?: boolean;
};

function useSuperstarFeed(visible: boolean) {
  const [state, setState] = useState<LoadState>({ kind: "loading" });
  const [refreshing, setRefreshing] = useState(false);
  const fetchRef = useRef<(() => Promise<void>) | null>(null);

  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let latest = 0;
    let activeFetch = false;
    let stopped = false;

    const scheduleNext = () => {
      clearTimeout(timer);
      if (stopped || !visible || controller.signal.aborted || document.visibilityState !== "visible") return;
      timer = setTimeout(() => {
        void read();
      }, REFRESH_EVERY_MS);
    };

    const read = async () => {
      if (stopped || controller.signal.aborted || activeFetch) return;
      clearTimeout(timer);
      activeFetch = true;
      const mine = ++latest;
      setRefreshing(true);

      try {
        const res = await fetch("/api/chat/superstar", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (mine !== latest || controller.signal.aborted) return;
        if (res.status === 401 || res.status === 403) {
          stopped = true;
          clearTimeout(timer);
          setState({ kind: "denied" });
          return;
        }
        if (!res.ok) throw new Error(`HTTP ${res.status}`);
        const body = (await res.json()) as Partial<SuperstarResponse>;
        if (mine !== latest || controller.signal.aborted) return;
        if (!body || body.ok !== true || !Array.isArray(body.cards) || typeof body.day !== "string") {
          throw new Error("invalid_payload");
        }
        setState({
          kind: "ready",
          data: {
            ok: true,
            day: body.day,
            isToday: body.isToday === true,
            asOf: typeof body.asOf === "string" ? body.asOf : new Date().toISOString(),
            cards: sortSuperstarCards(body.cards),
          },
          stale: false,
        });
      } catch {
        if (mine !== latest || controller.signal.aborted) return;
        setState((prev) =>
          prev.kind === "ready" ? { ...prev, stale: true } : { kind: "error" },
        );
      } finally {
        if (mine === latest) {
          activeFetch = false;
          if (!controller.signal.aborted) {
            setRefreshing(false);
            if (!stopped) scheduleNext();
          }
        }
      }
    };

    fetchRef.current = read;

    const onVisibility = () => {
      if (stopped) return;
      if (document.visibilityState === "visible" && visible) {
        void read();
      } else {
        clearTimeout(timer);
      }
    };

    if (visible && document.visibilityState === "visible") {
      void read();
    } else {
      clearTimeout(timer);
    }

    document.addEventListener("visibilitychange", onVisibility);
    return () => {
      fetchRef.current = null;
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, [visible]);

  const refreshNow = useCallback(() => {
    if (fetchRef.current) void fetchRef.current();
  }, []);

  return { state, refreshing, refreshNow };
}

// --- Speedometer gauge geometry (centred on alert price = 0% at top center 90 deg)
const CX = 130;
const CY = 104;
const RADIUS = 72;

function polar(deg: number, r: number) {
  const rad = (deg * Math.PI) / 180;
  return {
    x: CX + r * Math.cos(rad),
    y: CY - r * Math.sin(rad),
  };
}

function arcPath(startDeg: number, endDeg: number, r: number): string {
  const start = polar(startDeg, r);
  const end = polar(endDeg, r);
  const sweepFlag = startDeg > endDeg ? 1 : 0;
  return `M ${start.x.toFixed(1)} ${start.y.toFixed(1)} A ${r} ${r} 0 0 ${sweepFlag} ${end.x.toFixed(1)} ${end.y.toFixed(1)}`;
}

function needlePolygonPoints(deg: number): string {
  const rad = (deg * Math.PI) / 180;
  const ux = Math.cos(rad);
  const uy = -Math.sin(rad);
  const px = Math.sin(rad);
  const py = Math.cos(rad);
  const tipX = CX + ux * (RADIUS - 2);
  const tipY = CY + uy * (RADIUS - 2);
  const side1X = CX + px * 3.2;
  const side1Y = CY + py * 3.2;
  const tailX = CX - ux * 9;
  const tailY = CY - uy * 9;
  const side2X = CX - px * 3.2;
  const side2Y = CY - py * 3.2;
  return `${tipX.toFixed(1)},${tipY.toFixed(1)} ${side1X.toFixed(1)},${side1Y.toFixed(1)} ${tailX.toFixed(1)},${tailY.toFixed(1)} ${side2X.toFixed(1)},${side2Y.toFixed(1)}`;
}

function SpeedometerMeter({ card, priceLabel }: { card: SuperstarCard; priceLabel: string }) {
  const uid = useId();
  const leftGradId = `${uid}-left`;
  const rightGradId = `${uid}-right`;

  const hasPrice = card.priceNow !== null && card.changeFromAlertPct !== null;
  const pct = hasPrice ? card.changeFromAlertPct! : null;
  const clamped = pct !== null ? clampMeterPct(pct) : null;
  const angle = pct !== null ? meterAngleDeg(pct) : null;
  const statusText = formatMeterStatusText(pct);

  const stopPriceText = card.stopPrice !== null ? formatDollarPrice(card.stopPrice) : null;
  const stopText = stopPriceText ? `Stop level ${stopPriceText}` : "Stop level";

  const accessibleText = hasPrice
    ? `${card.ticker} meter: ${statusText}. Alert price ${formatDollarPrice(card.alertPrice)}, ${priceLabel.toLowerCase()} ${formatDollarPrice(card.priceNow)}, ${stopText}.`
    : `${card.ticker} meter: current price unavailable.`;

  const statusTone =
    pct === null
      ? styles.statusMuted
      : pct > 0
        ? styles.statusPositive
        : pct < 0
          ? styles.statusNegative
          : styles.statusNeutral;

  const leftTickInner = polar(180, RADIUS - 7);
  const leftTickOuter = polar(180, RADIUS + 7);
  const centerTickInner = polar(90, RADIUS - 8);
  const centerTickOuter = polar(90, RADIUS + 8);
  const midRightTickInner = polar(45, RADIUS - 5);
  const midRightTickOuter = polar(45, RADIUS + 5);
  const stopTickInner = polar(0, RADIUS - 8);
  const stopTickOuter = polar(0, RADIUS + 8);

  return (
    <div className={styles.meterBlock}>
      <div
        className={styles.gaugeBox}
        role="meter"
        aria-label={`${card.ticker} price versus alert price`}
        aria-valuemin={-50}
        aria-valuemax={100}
        aria-valuenow={clamped ?? 0}
        aria-valuetext={accessibleText}
        data-meter-empty={!hasPrice ? "true" : undefined}
      >
        <svg
          className={styles.gaugeSvg}
          viewBox="0 0 260 118"
          aria-hidden="true"
          focusable="false"
        >
          <defs>
            <linearGradient id={leftGradId} gradientUnits="userSpaceOnUse" x1="58" y1="104" x2="130" y2="32">
              <stop offset="0%" stopColor="#dc4640" />
              <stop offset="55%" stopColor="#b8706a" />
              <stop offset="100%" stopColor="#899590" />
            </linearGradient>
            <linearGradient id={rightGradId} gradientUnits="userSpaceOnUse" x1="130" y1="32" x2="202" y2="104">
              <stop offset="0%" stopColor="#82c79d" />
              <stop offset="40%" stopColor="#35b26f" />
              <stop offset="75%" stopColor="#169854" />
              <stop offset="100%" stopColor="#0c7a3e" />
            </linearGradient>
          </defs>

          {/* Small labels directly at Alert (0%) and Stop (+100%) */}
          <text x={CX} y={14} textAnchor="middle" className={styles.svgLabelCenter}>
            Alert 0%
          </text>
          <text x={CX + RADIUS + 12} y={CY - 8} textAnchor="start" className={styles.svgLabelStop}>
            +100%
          </text>

          {/* Semicircular track arc (always visible; neutral empty arc when price is missing) */}
          {hasPrice ? (
            <>
              <path
                d={arcPath(180, 90, RADIUS)}
                fill="none"
                stroke={`url(#${leftGradId})`}
                strokeWidth="12"
                strokeLinecap="butt"
                opacity="0.34"
              />
              <path
                d={arcPath(90, 0, RADIUS)}
                fill="none"
                stroke={`url(#${rightGradId})`}
                strokeWidth="12"
                strokeLinecap="butt"
                opacity="0.36"
              />
            </>
          ) : (
            <path
              d={arcPath(180, 0, RADIUS)}
              fill="none"
              className={styles.emptyTrack}
              strokeWidth="12"
              strokeLinecap="round"
            />
          )}

          {/* Active sweep from alert center (90 deg) to needle */}
          {hasPrice && angle !== null && Math.abs(angle - 90) > 0.25 && (
            <path
              d={arcPath(90, angle, RADIUS)}
              fill="none"
              stroke={angle < 90 ? `url(#${rightGradId})` : `url(#${leftGradId})`}
              strokeWidth="12"
              strokeLinecap="butt"
            />
          )}

          {/* Scale ticks: -50%, 0% (Alert), +50%, +100% (Stop level) */}
          <line
            x1={leftTickInner.x}
            y1={leftTickInner.y}
            x2={leftTickOuter.x}
            y2={leftTickOuter.y}
            className={styles.tickMinor}
          />
          <line
            x1={centerTickInner.x}
            y1={centerTickInner.y}
            x2={centerTickOuter.x}
            y2={centerTickOuter.y}
            className={styles.tickCenter}
          />
          <line
            x1={midRightTickInner.x}
            y1={midRightTickInner.y}
            x2={midRightTickOuter.x}
            y2={midRightTickOuter.y}
            className={styles.tickMinor}
          />
          <line
            x1={stopTickInner.x}
            y1={stopTickInner.y}
            x2={stopTickOuter.x}
            y2={stopTickOuter.y}
            className={styles.tickStop}
          />

          {/* Real speedometer needle from hub to arc when live price is available */}
          {hasPrice && angle !== null && (
            <>
              <polygon points={needlePolygonPoints(angle)} className={styles.needle} />
              <circle cx={CX} cy={CY} r="6.5" className={styles.pivot} />
              <circle cx={CX} cy={CY} r="2.2" className={styles.pivotPin} />
            </>
          )}
        </svg>

        <div className={styles.scaleRow} aria-hidden="true">
          <span className={styles.scaleLeft}>-50%</span>
          <span className={styles.scaleRight}>
            Stop level{stopPriceText ? ` ${stopPriceText}` : ""}
          </span>
        </div>
      </div>

      <p className={`${styles.meterStatus} ${statusTone}`} data-meter-status>
        {statusText}
      </p>
      <p className={styles.meterLegend}>
        Higher than the alert price is a better price for a short.
      </p>
    </div>
  );
}

function StockCard({
  card,
  isToday,
  asOfMs,
}: {
  card: SuperstarCard;
  isToday: boolean;
  asOfMs: number;
}) {
  const alertTime = formatAlertTimeEt(card.alertAt);
  const exactUp = formatUpAtAlertPct(card.upAtAlertPct);
  const priceHeading = describePriceLabel(card.priceAt, asOfMs);
  const tierBadge =
    card.tier === "superstar"
      ? "Up 200%+ at alert"
      : card.tier === "watch"
        ? "Up 100%+ at alert"
        : null;

  const tierClass =
    card.tier === "superstar"
      ? styles.cardSuperstar
      : card.tier === "watch"
        ? styles.cardWatch
        : styles.cardOther;

  return (
    <article
      className={`${styles.card} ${tierClass}`}
      data-superstar-card={card.ticker}
      data-superstar-tier={card.tier}
    >
      <div className={styles.cardTop}>
        <div className={styles.identity}>
          <div className={styles.tickerRow}>
            <h3 className={styles.ticker}>{card.ticker}</h3>
            {card.country && <span className={styles.country}>{card.country}</span>}
          </div>
          {card.name && <p className={styles.companyName}>{card.name}</p>}
        </div>

        <div className={styles.tierCol}>
          {tierBadge && (
            <span
              className={card.tier === "superstar" ? styles.badgeSuperstar : styles.badgeWatch}
              data-tier-badge={card.tier}
            >
              {tierBadge}
            </span>
          )}
          {exactUp && <span className={styles.exactUp}>Up {exactUp} at alert</span>}
        </div>
      </div>

      <div className={styles.pricesRow}>
        <div className={styles.priceBlock}>
          <span className={styles.priceLabel}>Alert price</span>
          <strong className={styles.priceValue}>{formatDollarPrice(card.alertPrice)}</strong>
          {alertTime && <span className={styles.alertTime}>{alertTime}</span>}
        </div>
        <div className={styles.priceBlock}>
          <span className={styles.priceLabel}>{priceHeading.label}</span>
          <strong className={styles.priceValue}>{formatDollarPrice(card.priceNow)}</strong>
          {priceHeading.timeLabel ? (
            <span className={styles.alertTime}>{priceHeading.timeLabel}</span>
          ) : typeof card.lowOfDay === "number" && typeof card.highOfDay === "number" ? (
            <span className={styles.dayRange}>
              Day {formatDollarPrice(card.lowOfDay)} - {formatDollarPrice(card.highOfDay)}
            </span>
          ) : null}
        </div>
      </div>

      <SpeedometerMeter card={card} priceLabel={priceHeading.label} />

      <dl className={styles.facts}>
        <div className={styles.factItem}>
          <dt>Stop level</dt>
          <dd>
            {card.stopPrice !== null ? `${formatDollarPrice(card.stopPrice)} (+100%)` : "-"}
          </dd>
        </div>
        <div className={styles.factItem}>
          <dt>Missed pivot above</dt>
          <dd title={card.firstMissedPivotAbove?.label}>
            {card.firstMissedPivotAbove ? formatDollarPrice(card.firstMissedPivotAbove.price) : "-"}
          </dd>
        </div>
        <div className={styles.factItem}>
          <dt>{isToday ? "Borrow" : "Borrow at alert"}</dt>
          <dd>{formatSuperstarBorrow(card.borrow)}</dd>
        </div>
      </dl>
    </article>
  );
}

function getBrowserStorage(): AboutStorageLike | null {
  if (typeof window === "undefined") return null;
  try {
    return window.localStorage;
  } catch {
    return null;
  }
}

// One small device store for the About card's open/closed choice (the same shape as the sidebar
// folds): every copy of the card on screen stays in step, and so do other tabs. The server and the
// hydrating render do not know the choice yet, so they draw the card closed, and React then applies
// the saved choice (open the first time). A card that was closed therefore never flashes open, and
// there is no hydration mismatch.
const aboutListeners = new Set<() => void>();
// Kept in memory too, so a toggle still holds for this visit when storage is blocked.
let aboutMemory: boolean | null = null;

function readAboutOpen(): boolean {
  if (aboutMemory !== null) return aboutMemory;
  return readSuperstarAboutOpen(getBrowserStorage());
}

function writeAboutOpen(open: boolean) {
  aboutMemory = open;
  writeSuperstarAboutOpen(getBrowserStorage(), open);
  for (const listener of aboutListeners) listener();
}

function subscribeAbout(listener: () => void) {
  aboutListeners.add(listener);
  const onStorage = (event: StorageEvent) => {
    if (event.key !== null && event.key !== SUPERSTAR_ABOUT_STORAGE_KEY) return;
    // Another tab changed it: drop this tab's copy and read the saved value again.
    aboutMemory = null;
    listener();
  };
  window.addEventListener("storage", onStorage);
  return () => {
    aboutListeners.delete(listener);
    window.removeEventListener("storage", onStorage);
  };
}

const aboutServerSnapshot = (): boolean | null => null;

export function SuperstarAboutCard({ compact = false }: { compact?: boolean }) {
  const saved = useSyncExternalStore<boolean | null>(subscribeAbout, readAboutOpen, aboutServerSnapshot);
  const open = saved === true;
  const bodyId = useId();
  const Heading = compact ? "h3" : "h2";

  const toggle = useCallback(() => writeAboutOpen(!readAboutOpen()), []);

  return (
    <section className={styles.aboutCard} aria-label={SUPERSTAR_ABOUT_TITLE} data-superstar-about>
      <Heading className={styles.aboutHeading}>
        <button
          type="button"
          className={styles.aboutToggle}
          aria-expanded={open}
          aria-controls={bodyId}
          onClick={toggle}
          data-superstar-about-toggle
        >
          <span>{SUPERSTAR_ABOUT_TITLE}</span>
          <svg
            className={open ? `${styles.aboutChevron} ${styles.aboutChevronOpen}` : styles.aboutChevron}
            viewBox="0 0 16 16"
            width="16"
            height="16"
            aria-hidden="true"
            focusable="false"
          >
            <path
              d="M4 6l4 4 4-4"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.75"
              strokeLinecap="round"
              strokeLinejoin="round"
            />
          </svg>
        </button>
      </Heading>
      <div id={bodyId} className={styles.aboutBody} hidden={!open} data-superstar-about-body>
        {SUPERSTAR_ABOUT_LINES.map((line) => (
          <p key={line} className={styles.aboutLine}>
            {line}
          </p>
        ))}
      </div>
    </section>
  );
}

function amountClassName(amount: number | null): string {
  if (amount === null) return styles.amountMuted;
  if (amount > 0) return styles.amountPositive;
  if (amount < 0) return styles.amountNegative;
  return "";
}

export function SuperstarResultsSection({ compact = false }: { compact?: boolean }) {
  const Heading = compact ? "h3" : "h2";
  const SubHeading = compact ? "h4" : "h3";

  return (
    <section
      className={styles.resultsCard}
      aria-label={SUPERSTAR_RESULTS_TITLE}
      data-superstar-results
    >
      <div className={styles.resultsHeader}>
        <Heading className={styles.resultsTitle}>{SUPERSTAR_RESULTS_TITLE}</Heading>
        <p className={styles.resultsIntro}>{SUPERSTAR_RESULTS_INTRO}</p>
      </div>

      <div className={styles.tableWrap} data-superstar-table-wrap="groups">
        <table className={styles.resultsTable} data-superstar-table="groups">
          <caption className={styles.srOnly}>{SUPERSTAR_RESULTS_TITLE}</caption>
          <thead>
            <tr>
              <th scope="col">{SUPERSTAR_GROUP_TEST_COLUMNS[0]}</th>
              <th scope="col" className={styles.numCol}>
                {SUPERSTAR_GROUP_TEST_COLUMNS[1]}
              </th>
              <th scope="col" className={styles.numCol}>
                {SUPERSTAR_GROUP_TEST_COLUMNS[2]}
              </th>
              <th scope="col" className={styles.numCol}>
                {SUPERSTAR_GROUP_TEST_COLUMNS[3]}
              </th>
            </tr>
          </thead>
          <tbody>
            {SUPERSTAR_GROUP_TEST_ROWS.map((row) => (
              <tr
                key={row.group}
                className={row.isSuperstarTier ? styles.superstarRow : undefined}
                data-superstar-tier-row={row.isSuperstarTier ? "superstar" : undefined}
              >
                <th scope="row" className={styles.rowLabel}>
                  {row.group}
                </th>
                <td className={styles.numCell}>{row.trades}</td>
                <td className={`${styles.numCell} ${amountClassName(row.averagePerTrade)}`}>
                  {formatSignedDollars(row.averagePerTrade)}
                </td>
                <td className={styles.numCell}>{formatWholePercent(row.wonPct)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <div className={styles.resultsSubBlock}>
        <SubHeading className={styles.resultsSubTitle}>{SUPERSTAR_CUMULATIVE_TITLE}</SubHeading>
        <div className={styles.tableWrap} data-superstar-table-wrap="cumulative">
          <table className={`${styles.resultsTable} ${styles.stackTable}`} role="table" data-superstar-table="cumulative">
            <caption className={styles.srOnly}>{SUPERSTAR_CUMULATIVE_TITLE}</caption>
            <thead role="rowgroup">
              <tr role="row">
                <th scope="col" role="columnheader">{SUPERSTAR_CUMULATIVE_COLUMNS[0]}</th>
                <th scope="col" role="columnheader" className={styles.numCol}>
                  {SUPERSTAR_CUMULATIVE_COLUMNS[1]}
                </th>
                <th scope="col" role="columnheader" className={styles.numCol}>
                  {SUPERSTAR_CUMULATIVE_COLUMNS[2]}
                </th>
                <th scope="col" role="columnheader" className={styles.numCol}>
                  {SUPERSTAR_CUMULATIVE_COLUMNS[3]}
                </th>
                <th scope="col" role="columnheader" className={styles.numCol}>
                  {SUPERSTAR_CUMULATIVE_COLUMNS[4]}
                </th>
                <th scope="col" role="columnheader" className={styles.numCol}>
                  {SUPERSTAR_CUMULATIVE_COLUMNS[5]}
                </th>
              </tr>
            </thead>
            <tbody role="rowgroup">
              {SUPERSTAR_CUMULATIVE_ROWS.map((row) => (
                <tr key={row.alertsCounted} role="row">
                  <th scope="row" role="rowheader" className={styles.rowLabel}>
                    {row.alertsCounted}
                  </th>
                  <td role="cell" data-label={SUPERSTAR_CUMULATIVE_COLUMNS[1]} className={styles.numCell}>{row.trades}</td>
                  <td role="cell" data-label={SUPERSTAR_CUMULATIVE_COLUMNS[2]} className={`${styles.numCell} ${amountClassName(row.total)}`}>
                    {formatSignedDollars(row.total)}
                  </td>
                  <td role="cell" data-label={SUPERSTAR_CUMULATIVE_COLUMNS[3]} className={styles.numCell}>{row.losingTrades}</td>
                  <td role="cell" data-label={SUPERSTAR_CUMULATIVE_COLUMNS[4]} className={styles.numCell}>{row.stoppedOut}</td>
                  <td role="cell" data-label={SUPERSTAR_CUMULATIVE_COLUMNS[5]} className={`${styles.numCell} ${amountClassName(row.deepestDip)}`}>
                    {formatSignedDollars(row.deepestDip)}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </div>

      <div className={styles.goodToKnow} data-superstar-good-to-know>
        <SubHeading className={styles.resultsSubTitle}>{SUPERSTAR_GOOD_TO_KNOW_TITLE}</SubHeading>
        <ul className={styles.goodToKnowList}>
          {SUPERSTAR_GOOD_TO_KNOW_ITEMS.map((item) => (
            <li key={item}>{item}</li>
          ))}
        </ul>
      </div>
    </section>
  );
}

export default function SuperstarShorts({ compact = false, visible = true }: SuperstarShortsProps) {
  const { state, refreshing, refreshNow } = useSuperstarFeed(visible);

  const updatedTime = useMemo(() => {
    if (state.kind !== "ready") return null;
    return formatUpdatedTimeEt(state.data.asOf);
  }, [state]);

  const formattedDay = useMemo(() => {
    if (state.kind !== "ready") return null;
    return formatTradingDay(state.data.day);
  }, [state]);

  const asOfMs = useMemo(() => {
    if (state.kind !== "ready") return Date.now();
    const parsed = Date.parse(state.data.asOf);
    return Number.isFinite(parsed) ? parsed : Date.now();
  }, [state]);

  const Heading = compact ? "h2" : "h1";

  return (
    <section
      className={`${styles.root} ${compact ? styles.compact : ""}`}
      aria-label="Superstar Shorts"
      data-superstar-shorts
    >
      <header className={styles.header}>
        <div className={styles.titleBlock}>
          <Heading className={styles.title}>Superstar Shorts</Heading>
          {state.kind === "ready" && (
            <div className={styles.meta}>
              <span className={styles.dayLabel}>
                {state.data.isToday ? formattedDay : `Showing ${formattedDay}`}
              </span>
              {updatedTime && (
                <span className={styles.updated}>
                  Updated {updatedTime}
                  {state.stale ? " (retrying)" : ""}
                </span>
              )}
            </div>
          )}
        </div>
        <button
          type="button"
          className={styles.refreshBtn}
          onClick={refreshNow}
          disabled={refreshing || state.kind === "denied"}
        >
          {refreshing ? "Updating..." : "Refresh"}
        </button>
      </header>

      {state.kind !== "denied" && <SuperstarAboutCard compact={compact} />}

      {state.kind === "loading" && (
        <p className={styles.stateMessage} role="status">
          Loading alerts...
        </p>
      )}

      {state.kind === "denied" && (
        <p className={styles.stateMessage} role="alert">
          Superstar Shorts is not available for this account.
        </p>
      )}

      {state.kind === "error" && (
        <div className={styles.stateBox} role="alert">
          <p className={styles.stateMessage}>Could not load alerts right now.</p>
          <button type="button" className={styles.refreshBtn} onClick={refreshNow}>
            Try again
          </button>
        </div>
      )}

      {state.kind === "ready" && state.data.cards.length === 0 && (
        <div className={styles.emptyState} role="status">
          <p className={styles.emptyTitle}>No Stock Club alerts yet today.</p>
        </div>
      )}

      {state.kind === "ready" && state.data.cards.length > 0 && (
        <>
          {!state.data.isToday && (
            <div className={styles.priorDayBanner} role="status">
              <p className={styles.priorDayNotice}>No Stock Club alerts yet today.</p>
              <h2 className={styles.priorDayHeading}>Alerts from {formattedDay}</h2>
            </div>
          )}
          <div className={styles.grid}>
            {state.data.cards.map((card, index) => (
              <StockCard
                key={`${card.ticker}-${card.alertAt ?? index}`}
                card={card}
                isToday={state.data.isToday}
                asOfMs={asOfMs}
              />
            ))}
          </div>
        </>
      )}

      {state.kind !== "denied" && <SuperstarResultsSection compact={compact} />}
    </section>
  );
}
