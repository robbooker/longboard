"use client";
// Compact Gainers table for the Studio host page only.
// Reuses /api/chat/gainers/table on the same 15-second visible-tab interval as ChatGainersTable,
// highlights newly alerted stocks gently for 8 seconds, remembers minimize state on this device,
// and leaves itself out cleanly on 403, errors, or render failures.
import { Component, useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import { changeTone, type GainersTableData, type GainersTableRow } from "@/lib/chatGainersFacts";
import {
  STUDIO_GAINERS_COLLAPSED_STORAGE_KEY,
  STUDIO_GAINERS_HIGHLIGHT_MS,
  STUDIO_GAINERS_POLL_MS,
  STUDIO_GAINERS_FAILURES_BEFORE_HIDE,
  advanceGainersSeen,
  mergeFreshHighlights,
  miniAlertTimeLabel,
  miniChangeLabel,
  miniPriceLabel,
  nextHighlightExpiryMs,
  orderMiniGainersRows,
  parseCollapsedPreference,
  pruneFreshHighlights,
  resolveInitialCollapsed,
  type FreshHighlightState,
  type GainersSeen,
} from "@/lib/studioGainersMini";
import styles from "./StudioGainersMini.module.css";

const NARROW_QUERY = "(max-width: 699px)";

function readCollapsedPreference(): boolean | null {
  try {
    return parseCollapsedPreference(window.localStorage.getItem(STUDIO_GAINERS_COLLAPSED_STORAGE_KEY));
  } catch {
    return null;
  }
}

function writeCollapsedPreference(collapsed: boolean): void {
  try {
    window.localStorage.setItem(STUDIO_GAINERS_COLLAPSED_STORAGE_KEY, collapsed ? "1" : "0");
  } catch {
    // Blocked or unavailable storage: keep working in memory without failing.
  }
}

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
  const [rows, setRows] = useState<GainersTableRow[] | null>(null);
  const [freshHighlights, setFreshHighlights] = useState<FreshHighlightState>({});
  const [headerFreshUntil, setHeaderFreshUntil] = useState<number | null>(null);
  const [headerPulseSeq, setHeaderPulseSeq] = useState(0);
  const [collapsed, setCollapsed] = useState(false);

  const seenRef = useRef<GainersSeen | null>(null);
  const userChosenRef = useRef(false);
  const bodyId = useId();

  // Initialize collapsed state from localStorage or narrow-screen default (never breaks if storage throws).
  useEffect(() => {
    const saved = readCollapsedPreference();
    if (saved !== null) {
      userChosenRef.current = true;
      setCollapsed(saved);
      return;
    }

    const media = typeof window.matchMedia === "function" ? window.matchMedia(NARROW_QUERY) : null;
    const syncNarrow = () => {
      if (userChosenRef.current) return;
      const narrow = phone || Boolean(media?.matches);
      setCollapsed(resolveInitialCollapsed(null, narrow));
    };
    syncNarrow();

    if (!media) return;
    media.addEventListener("change", syncNarrow);
    return () => media.removeEventListener("change", syncNarrow);
  }, [phone]);

  // Read /api/chat/gainers/table every 15 seconds while the tab is visible, as ChatGainersTable does.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;
    let reading = false;
    let failures = 0;

    const read = () => {
      clearTimeout(timer);
      // One read at a time: a late answer can never be taken for a newer one.
      if (reading || controller.signal.aborted || document.visibilityState === "hidden") return;
      reading = true;
      let status = 0;

      fetch("/api/chat/gainers/table", { cache: "no-store", signal: controller.signal })
        .then((response) => {
          status = response.status;
          return response.ok ? response.json() : Promise.reject(new Error(String(response.status)));
        })
        .then((body: GainersTableData) => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(body?.rows)) throw new Error("rows");
          const nextRows = body.rows.filter((row) => row && typeof row.sym === "string" && row.sym !== "");
          const result = advanceGainersSeen(seenRef.current, String(body.day ?? ""), nextRows);
          seenRef.current = result.seen;
          failures = 0;

          if (result.fresh.length > 0) {
            const now = Date.now();
            setFreshHighlights((current) =>
              mergeFreshHighlights(current, result.fresh, now, STUDIO_GAINERS_HIGHLIGHT_MS),
            );
            setHeaderFreshUntil(now + STUDIO_GAINERS_HIGHLIGHT_MS);
            setHeaderPulseSeq((seq) => seq + 1);
          }

          setRows((current) =>
            JSON.stringify(current) === JSON.stringify(nextRows) ? current : nextRows,
          );
        })
        .catch(() => {
          if (controller.signal.aborted) return;
          // Not allowed: leave the panel out at once. A passing failure keeps what is on screen for a
          // couple of reads (so the chat below does not jump mid-webinar), then the panel leaves too.
          failures += 1;
          if (status === 401 || status === 403 || failures >= STUDIO_GAINERS_FAILURES_BEFORE_HIDE) setRows(null);
        })
        .finally(() => {
          reading = false;
          if (!controller.signal.aborted && document.visibilityState === "visible") {
            timer = setTimeout(read, STUDIO_GAINERS_POLL_MS);
          }
        });
    };

    // Deferred a tick, so React strict mode's mount, unmount, mount in development reads once.
    timer = setTimeout(read, 0);

    const onVisible = () => {
      if (document.visibilityState === "visible") read();
      else clearTimeout(timer);
    };
    document.addEventListener("visibilitychange", onVisible);

    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  // Clear fresh row and header highlights cleanly when their 8-second window ends.
  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const schedule = () => {
      const now = Date.now();
      const rowWait = nextHighlightExpiryMs(freshHighlights, now);
      const headerWait = headerFreshUntil !== null ? Math.max(0, headerFreshUntil - now) : null;
      const waits = [rowWait, headerWait].filter((w): w is number => w !== null);
      if (waits.length === 0) return;

      const waitMs = Math.min(...waits) + 25;
      timer = setTimeout(() => {
        const tick = Date.now();
        const pruned = pruneFreshHighlights(freshHighlights, tick);
        const headerExpired = headerFreshUntil !== null && headerFreshUntil <= tick;
        if (pruned !== freshHighlights) setFreshHighlights(pruned);
        if (headerExpired) setHeaderFreshUntil(null);
        if (pruned === freshHighlights && !headerExpired) schedule();
      }, waitMs);
    };
    schedule();
    return () => clearTimeout(timer);
  }, [freshHighlights, headerFreshUntil]);

  const sortedRows = useMemo(() => (rows ? orderMiniGainersRows(rows) : []), [rows]);

  const handleToggle = useCallback(() => {
    userChosenRef.current = true;
    setCollapsed((current) => {
      const next = !current;
      writeCollapsedPreference(next);
      return next;
    });
  }, []);

  // Leave the panel out entirely until authorized data arrives, or when 403/unavailable.
  if (rows === null) return null;

  const headerFresh = headerFreshUntil !== null;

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
