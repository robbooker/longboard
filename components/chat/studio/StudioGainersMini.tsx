"use client";
// Compact Gainers table for the Studio host page only.
// Reuses /api/chat/gainers/table on the same 15-second visible-tab interval as ChatGainersTable,
// highlights newly alerted stocks gently for 8 seconds, remembers minimize state on this device,
// and leaves itself out cleanly on 403, errors, or render failures.
import { Component, useId, type ReactNode } from "react";
import { changeTone } from "@/lib/chatGainersFacts";
import {
  STUDIO_GAINERS_COLLAPSED_STORAGE_KEY,
  miniAlertTimeLabel,
  miniChangeLabel,
  miniPriceLabel,
} from "@/lib/studioGainersMini";
import { useMiniGainersCollapsed, useMiniGainersFeed } from "../useMiniGainersFeed";
import styles from "./StudioGainersMini.module.css";

type StudioGainersMiniProps = {
  phone?: boolean;
};

type BoundaryProps = { children: ReactNode };
type BoundaryState = { failed: boolean };

class StudioGainersMiniBoundary extends Component<BoundaryProps, BoundaryState> {
  state: BoundaryState = { failed: false };

  static getDerivedStateFromError(): BoundaryState {
    return { failed: true };
  }

  componentDidCatch(): void {
    // Isolate any render error so the host broadcast page stays unaffected.
  }

  render() {
    return this.state.failed ? null : this.props.children;
  }
}

function StudioGainersMiniInner({ phone = false }: StudioGainersMiniProps) {
  const { rows: sortedRows, freshHighlights, headerFresh, headerPulseSeq } = useMiniGainersFeed(true);
  const { collapsed, toggle: handleToggle } = useMiniGainersCollapsed(STUDIO_GAINERS_COLLAPSED_STORAGE_KEY, phone);
  const bodyId = useId();

  // Leave the panel out entirely until authorized data arrives, or when 403/unavailable.
  if (sortedRows === null) return null;

  return (
    <section
      className={styles.panel}
      aria-label="Gainers"
      data-studio-gainers-mini=""
      data-collapsed={collapsed ? "true" : "false"}
    >
      <div
        className={styles.header}
        data-studio-gainers-header=""
        data-fresh={headerFresh ? "true" : undefined}
      >
        {headerFresh && <span key={headerPulseSeq} className={styles.headerPulse} aria-hidden="true" />}
        <h2 className={styles.title}>Gainers</h2>
        <span className={styles.count} data-studio-gainers-count={sortedRows.length}>
          {sortedRows.length}
        </span>
        <span className={styles.spacer} />
        <button
          type="button"
          className={styles.toggle}
          aria-expanded={!collapsed}
          aria-controls={collapsed ? undefined : bodyId}
          data-studio-gainers-toggle=""
          onClick={handleToggle}
        >
          <span>{collapsed ? "Expand" : "Minimize"}</span>
          <span className={styles.chevron} aria-hidden="true">
            {collapsed ? "▸" : "▾"}
          </span>
        </button>
      </div>

      {!collapsed && (
        <div id={bodyId} className={styles.body} data-studio-gainers-body="">
          {sortedRows.length === 0 ? (
            <p className={styles.empty} data-studio-gainers-empty="">
              No gainers yet today.
            </p>
          ) : (
            <div className={styles.scroll} data-studio-gainers-scroll="">
              <table className={styles.table}>
                <thead>
                  <tr>
                    <th scope="col" className={styles.colTicker}>
                      Ticker
                    </th>
                    <th scope="col" className={`${styles.colChange} ${styles.colNum}`}>
                      % today
                    </th>
                    <th scope="col" className={`${styles.colPrice} ${styles.colNum}`}>
                      Price
                    </th>
                    <th scope="col" className={`${styles.colTime} ${styles.colNum}`}>
                      Time
                    </th>
                  </tr>
                </thead>
                <tbody>
                  {sortedRows.map((row) => {
                    const fresh = freshHighlights[row.sym];
                    const tone = changeTone(row.quote);
                    const changeClass =
                      tone === "up"
                        ? `${styles.num} ${styles.up}`
                        : tone === "down"
                          ? `${styles.num} ${styles.down}`
                          : styles.num;

                    return (
                      <tr
                        key={row.sym}
                        className={styles.row}
                        data-studio-gainers-row={row.sym}
                        data-fresh={fresh ? "true" : undefined}
                        data-fresh-pulse={fresh ? (fresh.seq % 2 === 0 ? "a" : "b") : undefined}
                      >
                        <th scope="row" className={styles.ticker}>
                          {row.sym}
                        </th>
                        <td className={changeClass} data-change={tone ?? undefined}>
                          {miniChangeLabel(row.quote)}
                        </td>
                        <td className={styles.num} data-price="">
                          {miniPriceLabel(row.quote)}
                        </td>
                        <td className={`${styles.num} ${styles.time}`} data-alert-time={row.lastAlertAt}>
                          {miniAlertTimeLabel(row.lastAlertAt)}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          )}
        </div>
      )}
    </section>
  );
}

export default function StudioGainersMini(props: StudioGainersMiniProps) {
  return (
    <StudioGainersMiniBoundary>
      <StudioGainersMiniInner {...props} />
    </StudioGainersMiniBoundary>
  );
}
