"use client";
// Compact Gainers list for the Trading Desk: ticker, % today, price, newest alert first.
// Reuses the shared 15-second visible-tab feed from StudioGainersMini, remembers collapse state
// on this device (defaulting to collapsed under 700px), renders nothing without gainers access,
// and clicking a row only fills form fields (never quotes, sends, changes, or cancels anything).
import { Component, useId, type ReactNode } from "react";
import { changeTone } from "@/lib/chatGainersFacts";
import { miniChangeLabel, miniPriceLabel } from "@/lib/studioGainersMini";
import { DESK_GAINERS_COLLAPSED_STORAGE_KEY } from "@/lib/tradingDeskSpeed";
import { useMiniGainersCollapsed, useMiniGainersFeed } from "../useMiniGainersFeed";
import styles from "./TradingDesk.module.css";

export type DeskGainersPanelProps = {
  /** Only subscribes to /api/chat/gainers/table when true (adds zero load otherwise). */
  enabled: boolean;
  /** Currently selected ticker symbol (uppercased), if any. */
  selectedSymbol: string | null;
  /** Called when the member clicks or activates a ticker button. */
  onSelectSymbol: (symbol: string) => void;
};

type BoundaryProps = { children: ReactNode };
type BoundaryState = { failed: boolean };

class DeskGainersBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  componentDidCatch(): void {
    // Isolate any render error so the order ticket and locates panel stay unaffected.
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function DeskGainersPanelInner({ enabled, selectedSymbol, onSelectSymbol }: DeskGainersPanelProps) {
  const { rows, freshHighlights, headerFresh, headerPulseSeq } = useMiniGainersFeed(enabled);
  const { collapsed, toggle } = useMiniGainersCollapsed(DESK_GAINERS_COLLAPSED_STORAGE_KEY, false);
  const bodyId = useId();
  const headingId = useId();

  // Leave the list out cleanly when disabled, unauthorized (403), or before authorized data arrives.
  if (!enabled || rows === null) return null;

  return (
    <section
      className={`${styles.panel} ${styles.gainersPanel}`}
      aria-labelledby={headingId}
      data-desk-gainers=""
      data-collapsed={collapsed ? "true" : "false"}
    >
      <div className={styles.gainersCard}>
        <div
          className={styles.gainersHeader}
          data-desk-gainers-header=""
          data-fresh={headerFresh ? "true" : undefined}
        >
          {headerFresh && <span key={headerPulseSeq} className={styles.gainersHeaderPulse} aria-hidden="true" />}
          <h3 className={`${styles.heading} ${styles.gainersTitle}`} id={headingId}>
            Gainers
          </h3>
          <span className={styles.gainersCount} data-desk-gainers-count={rows.length}>
            {rows.length}
          </span>
          <span className={styles.gainersSpacer} />
          <button
            type="button"
            className={styles.gainersToggle}
            aria-expanded={!collapsed}
            aria-controls={collapsed ? undefined : bodyId}
            data-desk-gainers-toggle=""
            onClick={toggle}
          >
            <span>{collapsed ? "Expand" : "Minimize"}</span>
            <span className={styles.gainersChevron} aria-hidden="true">
              {collapsed ? "\u25B8" : "\u25BE"}
            </span>
          </button>
        </div>

        {!collapsed && (
          <div id={bodyId} className={styles.gainersBody} data-desk-gainers-body="">
            {rows.length === 0 ? (
              <p className={styles.gainersEmpty} data-desk-gainers-empty="">
                No gainers yet today.
              </p>
            ) : (
              <div className={styles.gainersScroll} data-desk-gainers-scroll="">
                <div className={styles.gainersColsHead} aria-hidden="true">
                  <span>Ticker</span>
                  <span className={styles.gainersRight}>% today</span>
                  <span className={styles.gainersRight}>Price</span>
                </div>
                <ul className={styles.gainersList} aria-label="Gainers symbols">
                  {rows.map((row) => {
                    const fresh = freshHighlights[row.sym];
                    const tone = changeTone(row.quote);
                    const isSelected = selectedSymbol !== null && selectedSymbol === row.sym;
                    const changeClass =
                      tone === "up"
                        ? `${styles.num} ${styles.gainersRight} ${styles.up}`
                        : tone === "down"
                          ? `${styles.num} ${styles.gainersRight} ${styles.down}`
                          : `${styles.num} ${styles.gainersRight}`;

                    return (
                      <li key={row.sym} className={styles.gainersItem}>
                        <button
                          type="button"
                          className={styles.gainersRowBtn}
                          aria-label={`Fill in ${row.sym}, ${miniChangeLabel(row.quote)} today, ${miniPriceLabel(row.quote)}`}
                          aria-pressed={isSelected}
                          data-desk-gainers-row={row.sym}
                          data-selected={isSelected ? "true" : undefined}
                          data-fresh={fresh ? "true" : undefined}
                          data-fresh-pulse={fresh ? (fresh.seq % 2 === 0 ? "a" : "b") : undefined}
                          onClick={() => onSelectSymbol(row.sym)}
                        >
                          <span className={styles.gainersTicker}>{row.sym}</span>
                          <span className={changeClass} data-change={tone ?? undefined}>
                            {miniChangeLabel(row.quote)}
                          </span>
                          <span className={`${styles.num} ${styles.gainersRight}`} data-price="">
                            {miniPriceLabel(row.quote)}
                          </span>
                        </button>
                      </li>
                    );
                  })}
                </ul>
              </div>
            )}
          </div>
        )}
      </div>
    </section>
  );
}

export default function DeskGainersPanel(props: DeskGainersPanelProps) {
  return (
    <DeskGainersBoundary>
      <DeskGainersPanelInner {...props} />
    </DeskGainersBoundary>
  );
}
