"use client";
// NEON-589 Desk Strip: owner's calm, one-row live dashboard.
// Polls GET /api/chat/desk-strip every 15 s while visible (60 s backoff + reconnecting dot on error).
// Every tile opens its target in a new tab so the strip stays put.
import { useEffect, useRef, useState, type ReactNode } from "react";
import { changeLabel, changeTone, priceLabel } from "@/lib/chatGainersFacts";
import {
  DESK_STRIP_ERROR_POLL_MS,
  DESK_STRIP_POLL_MS,
  DESK_STRIP_STALE_MS,
  formatFeedAge,
  gainerMoveDirection,
  type DeskStripActiveData,
  type DeskStripGainersData,
  type DeskStripMembersData,
  type DeskStripNewsData,
  type DeskStripOnAirData,
  type DeskStripOnlineData,
  type DeskStripPayload,
  type DeskStripPnlData,
  type DeskStripTileId,
  type DeskStripUsageData,
  type TileResult,
} from "@/lib/deskStrip";
import { formatMoney, tone } from "@/lib/tradingDesk";
import styles from "./DeskStrip.module.css";

type GainerDeltaMap = Record<string, "up" | "down" | "flat">;

function formatAsOf(iso: string): string {
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return "—";
  return d.toLocaleTimeString("en-US", {
    hour: "numeric",
    minute: "2-digit",
    second: "2-digit",
    hour12: true,
  });
}

function formatInt(value: number): string {
  return value.toLocaleString("en-US");
}

/** Gently pulses opacity once when `watch` changes (disabled under prefers-reduced-motion). */
function FlashValue({
  watch,
  className,
  children,
}: {
  watch: string | number | null | undefined;
  className?: string;
  children: ReactNode;
}) {
  const prevRef = useRef(watch);
  const [pulseKey, setPulseKey] = useState(0);

  useEffect(() => {
    if (prevRef.current !== watch) {
      prevRef.current = watch;
      setPulseKey((k) => k + 1);
    }
  }, [watch]);

  return (
    <span key={pulseKey} className={`${className ?? ""} ${pulseKey > 0 ? styles.changed : ""}`}>
      {children}
    </span>
  );
}

function TileShell({
  id,
  label,
  href,
  badge,
  stale,
  children,
}: {
  id: DeskStripTileId;
  label: string;
  href: string;
  badge?: ReactNode;
  stale?: boolean;
  children: ReactNode;
}) {
  return (
    <a
      href={href}
      target="_blank"
      rel="noopener noreferrer"
      className={styles.tile}
      data-desk-tile={id}
      data-tile-stale={stale ? "true" : undefined}
    >
      <div className={styles.tileHead}>
        <span className={styles.tileLabel}>{label}</span>
        <span className={styles.tileHeadRight}>
          {badge}
          <span className={styles.extArrow} aria-hidden="true">
            ↗
          </span>
        </span>
      </div>
      <div className={styles.tileBody}>{children}</div>
    </a>
  );
}

function TileError({ label }: { label?: string }) {
  return (
    <p className={styles.tileFallback} data-tile-error="true">
      {label ?? "Could not load"}
    </p>
  );
}

function PnlTile({
  tile,
  nowMs,
  skewMs,
}: {
  tile: TileResult<DeskStripPnlData>;
  nowMs: number;
  skewMs: number;
}) {
  const href = tile.ok ? tile.data.href : "/chat?page=trading-desk";
  if (!tile.ok) {
    return (
      <TileShell id="pnl" label="Today's P&L" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { data } = tile;
  if (data.status === "none") {
    return (
      <TileShell id="pnl" label="Today's P&L" href={href}>
        <div className={styles.pnlHeroRow}>
          <span className={`${styles.heroNum} ${styles.flat}`} data-desk-pnl="none">
            —
          </span>
        </div>
        <div className={styles.tileFoot}>
          <span className={styles.mutedNote} data-desk-feed-status="none">
            no feed today
          </span>
        </div>
      </TileShell>
    );
  }

  const updatedMs = data.updatedAt ? Date.parse(data.updatedAt) : NaN;
  const liveAgeMs = Number.isFinite(updatedMs)
    ? Math.max(0, nowMs - skewMs - updatedMs)
    : (data.ageMs ?? 0);
  const isStale = data.status === "stale" || liveAgeMs > DESK_STRIP_STALE_MS;
  const pnlTone = data.dayPnl === null ? "flat" : tone(data.dayPnl);

  const badge = data.accountType ? (
    <span className={styles.microTag} data-account-type={data.accountType.toLowerCase()}>
      {data.accountType}
    </span>
  ) : null;

  return (
    <TileShell id="pnl" label="Today's P&L" href={href} badge={badge} stale={isStale}>
      <div className={styles.pnlHeroRow}>
        <FlashValue
          watch={data.dayPnl}
          className={`${styles.heroNum} ${styles[pnlTone]}`}
        >
          <span data-desk-pnl={pnlTone}>
            {data.dayPnl === null ? "—" : formatMoney(data.dayPnl, { sign: true })}
          </span>
        </FlashValue>
      </div>

      <div className={styles.pnlSubGrid}>
        {data.openPnl !== null && (
          <div className={styles.pnlSubItem}>
            <span className={styles.subKey}>Open</span>
            <FlashValue
              watch={data.openPnl}
              className={`${styles.num} ${styles[tone(data.openPnl)]}`}
            >
              {formatMoney(data.openPnl, { sign: true })}
            </FlashValue>
          </div>
        )}
        {data.dayRealized !== null && (
          <div className={styles.pnlSubItem}>
            <span className={styles.subKey}>Realized</span>
            <FlashValue
              watch={data.dayRealized}
              className={`${styles.num} ${styles[tone(data.dayRealized)]}`}
            >
              {formatMoney(data.dayRealized, { sign: true })}
            </FlashValue>
          </div>
        )}
      </div>

      <div className={styles.tileFoot}>
        <span className={styles.footStat} data-desk-positions={data.openPositions}>
          <span className={styles.num}>{data.openPositions}</span>{" "}
          {data.openPositions === 1 ? "open pos" : "open pos"}
        </span>
        <span
          className={isStale ? styles.staleBadge : styles.freshBadge}
          data-desk-feed-status={isStale ? "stale" : "fresh"}
        >
          {isStale ? `⚠ feed stale · ${formatFeedAge(liveAgeMs).replace(/^feed /, "")}` : formatFeedAge(liveAgeMs)}
        </span>
      </div>
    </TileShell>
  );
}

function GainersTile({
  tile,
  deltas,
}: {
  tile: TileResult<DeskStripGainersData>;
  deltas: GainerDeltaMap;
}) {
  const href = tile.ok ? tile.data.href : "/chat?room=gainers";
  if (!tile.ok) {
    return (
      <TileShell id="gainers" label="Top gainers now" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { rows } = tile.data;
  if (rows.length === 0) {
    return (
      <TileShell id="gainers" label="Top gainers now" href={href}>
        <p className={styles.tileFallback}>No gainers yet today</p>
      </TileShell>
    );
  }

  return (
    <TileShell id="gainers" label="Top gainers now" href={href}>
      <ul className={styles.gainerList} data-desk-gainers-list>
        {rows.map((row, idx) => {
          const quote = { price: row.price, changePct: row.changePct, volume: null };
          const cTone = changeTone(quote);
          const delta = deltas[row.ticker] ?? "flat";
          return (
            <li
              key={row.ticker}
              className={`${styles.gainerRow} ${idx >= 4 ? styles.hideWhenShort : ""}`}
              data-desk-gainer={row.ticker}
            >
              <span className={styles.ticker}>{row.ticker}</span>
              <span className={styles.gainerRight}>
                <FlashValue
                  watch={row.changePct}
                  className={`${styles.num} ${styles.gainerPct} ${cTone ? styles[cTone] : styles.flat}`}
                >
                  {changeLabel(quote)}
                </FlashValue>
                <span
                  className={styles.deltaMark}
                  data-delta={delta}
                  aria-label={
                    delta === "up"
                      ? "Up since previous poll"
                      : delta === "down"
                        ? "Down since previous poll"
                        : undefined
                  }
                >
                  {delta === "up" ? "▲" : delta === "down" ? "▼" : ""}
                </span>
                <span className={`${styles.num} ${styles.gainerPrice}`}>
                  {priceLabel(quote)}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </TileShell>
  );
}

function OnlineTile({ tile }: { tile: TileResult<DeskStripOnlineData> }) {
  const href = tile.ok ? tile.data.href : "/chat?room=main";
  if (!tile.ok) {
    return (
      <TileShell id="online" label="In the chat now" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { data } = tile;
  const badge = (
    <span className={styles.microMuted} title={`Active in the last ${data.windowMinutes} min or watching live`}>
      {data.windowMinutes}m
    </span>
  );

  return (
    <TileShell id="online" label="In the chat now" href={href} badge={badge}>
      <div className={styles.bigCountRow}>
        <FlashValue watch={data.count} className={styles.bigCount}>
          <span data-desk-online-count>{formatInt(data.count)}</span>
        </FlashValue>
        <span className={styles.countUnit}>{data.count === 1 ? "person" : "people"}</span>
      </div>
      {data.names.length === 0 ? (
        <p className={styles.tileFallback}>Quiet right now</p>
      ) : (
        <div className={styles.nameCloud} data-desk-online-names>
          {data.names.map((name, idx) => (
            <span
              key={`${name}-${idx}`}
              className={`${styles.nameChip} ${idx >= 8 ? styles.hideWhenShort : ""}`}
            >
              {name}
            </span>
          ))}
          {data.moreCount > 0 && (
            <span className={styles.moreChip} data-desk-online-more>
              +{formatInt(data.moreCount)} more
            </span>
          )}
        </div>
      )}
    </TileShell>
  );
}

function ActiveTile({ tile }: { tile: TileResult<DeskStripActiveData> }) {
  const href = tile.ok ? tile.data.href : "/chat?room=social";
  if (!tile.ok) {
    return (
      <TileShell id="active" label="Most active today" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { top, totalToday, truncated } = tile.data;
  const maxCount = top[0]?.count ?? 1;

  return (
    <TileShell id="active" label="Most active today" href={href}>
      {top.length === 0 ? (
        <p className={styles.tileFallback}>No messages yet today</p>
      ) : (
        <ol className={styles.activeList} data-desk-active-list>
          {top.map((person, idx) => {
            const pct = Math.max(8, Math.round((person.count / Math.max(1, maxCount)) * 100));
            return (
              <li
                key={`${person.name}-${idx}`}
                className={`${styles.activeRow} ${idx >= 5 ? styles.hideWhenShort : ""}`}
                data-desk-active-member={person.name}
              >
                <span className={styles.activeName}>{person.name}</span>
                <span className={styles.activeBarTrack} aria-hidden="true">
                  <span className={styles.activeBarFill} style={{ width: `${pct}%` }} />
                </span>
                <FlashValue watch={person.count} className={`${styles.num} ${styles.activeCount}`}>
                  {formatInt(person.count)}
                </FlashValue>
              </li>
            );
          })}
        </ol>
      )}
      <div className={styles.tileFoot}>
        <span className={styles.footStat} data-desk-total-messages>
          <FlashValue watch={totalToday} className={styles.num}>
            {formatInt(totalToday)}
            {truncated ? "+" : ""}
          </FlashValue>{" "}
          {totalToday === 1 ? "msg today" : "msgs today"}
        </span>
      </div>
    </TileShell>
  );
}

function OnAirTile({ tile }: { tile: TileResult<DeskStripOnAirData> }) {
  const href = tile.ok ? tile.data.href : "/chat/calendar";
  if (!tile.ok) {
    return (
      <TileShell id="onAir" label="On air" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { data } = tile;

  if (data.kind === "live") {
    const badge = (
      <span className={styles.livePill} data-desk-onair-live="true">
        <i className={styles.liveDot} aria-hidden="true" />
        LIVE {data.elapsedMinutes} min
      </span>
    );
    return (
      <TileShell id="onAir" label="On air" href={href} badge={badge}>
        <div className={styles.onAirMain}>
          <p className={styles.onAirTitle} data-desk-onair-room>
            {data.roomLabel}
          </p>
          {data.viewers !== null && (
            <p className={styles.onAirMeta} data-desk-onair-viewers>
              <FlashValue watch={data.viewers} className={styles.num}>
                {formatInt(data.viewers)}
              </FlashValue>{" "}
              {data.viewers === 1 ? "viewer watching" : "viewers watching"}
            </p>
          )}
          {data.extraLiveCount > 0 && (
            <p className={`${styles.onAirSub} ${styles.hideWhenShort}`}>
              +{data.extraLiveCount} more live
            </p>
          )}
        </div>
        <div className={styles.tileFoot}>
          <span className={styles.footStat}>Open live stage</span>
        </div>
      </TileShell>
    );
  }

  if (data.kind === "next") {
    return (
      <TileShell id="onAir" label="On air" href={href}>
        <div className={styles.onAirMain}>
          <p className={styles.onAirNextLine} data-desk-onair-next>
            <span className={styles.nextPrefix}>Next:</span> {data.title}
          </p>
          <p className={`${styles.onAirCountdown} ${styles.num}`} data-desk-onair-countdown>
            in {data.countdown}
          </p>
          <p className={`${styles.onAirSub} ${styles.hideWhenShort}`}>
            {data.whenCentral}
          </p>
        </div>
        <div className={styles.tileFoot}>
          <span className={styles.footStat}>{data.roomLabel}</span>
        </div>
      </TileShell>
    );
  }

  return (
    <TileShell id="onAir" label="On air" href={href}>
      <p className={styles.tileFallback}>No upcoming webinar scheduled</p>
    </TileShell>
  );
}

function MembersTile({ tile }: { tile: TileResult<DeskStripMembersData> }) {
  const href = tile.ok ? tile.data.href : "/chat?room=social";
  if (!tile.ok) {
    return (
      <TileShell id="members" label="Members" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { newToday, newThisWeek, postedThisWeek } = tile.data;
  return (
    <TileShell id="members" label="Members" href={href}>
      <div className={styles.memberStats}>
        <div className={styles.memberRow}>
          <span className={styles.memberKey}>New today</span>
          <FlashValue watch={newToday} className={`${styles.num} ${styles.memberValBig}`}>
            <span data-desk-members-today>{formatInt(newToday)}</span>
          </FlashValue>
        </div>
        <div className={styles.memberRow}>
          <span className={styles.memberKey}>New this week</span>
          <FlashValue watch={newThisWeek} className={`${styles.num} ${styles.memberVal}`}>
            <span data-desk-members-week>{formatInt(newThisWeek)}</span>
          </FlashValue>
        </div>
        <div className={styles.memberRow}>
          <span className={styles.memberKey}>Posted this week</span>
          <FlashValue watch={postedThisWeek} className={`${styles.num} ${styles.memberVal}`}>
            <span data-desk-members-posted>{formatInt(postedThisWeek)}</span>
          </FlashValue>
        </div>
      </div>
    </TileShell>
  );
}

function NewsTile({ tile }: { tile: TileResult<DeskStripNewsData> }) {
  const href = tile.ok ? tile.data.href : "/chat/short-selling-news";
  if (!tile.ok) {
    return (
      <TileShell id="news" label="Short Selling News" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { hasReport, headline } = tile.data;
  return (
    <TileShell id="news" label="Short Selling News" href={href}>
      {hasReport && headline ? (
        <div className={styles.newsWrap}>
          <p className={styles.newsHeadline} data-desk-news-headline>
            {headline}
          </p>
        </div>
      ) : (
        <p className={styles.tileFallback} data-desk-news-empty>
          No report yet today
        </p>
      )}
      <div className={styles.tileFoot}>
        <span className={styles.footStat}>Today&rsquo;s edition</span>
      </div>
    </TileShell>
  );
}

function UsageTile({ tile }: { tile: TileResult<DeskStripUsageData> }) {
  const href = tile.ok ? tile.data.href : "/admin/usage";
  if (!tile.ok) {
    return (
      <TileShell id="usage" label="Most used today" href={href}>
        <TileError />
      </TileShell>
    );
  }
  const { top, totalMembersToday } = tile.data;
  const maxMembers = top[0]?.members ?? 1;

  return (
    <TileShell id="usage" label="Most used today" href={href}>
      {top.length === 0 ? (
        <p className={styles.tileFallback} data-desk-usage-empty>
          {totalMembersToday > 0 ? "Nothing opened yet" : "No opens yet today"}
        </p>
      ) : (
        <ol className={styles.activeList} data-desk-usage-list>
          {top.map((item, idx) => {
            const pct = Math.max(8, Math.round((item.members / Math.max(1, maxMembers)) * 100));
            return (
              <li
                key={item.feature}
                className={`${styles.activeRow} ${idx >= 4 ? styles.hideWhenShort : ""}`}
                data-desk-usage-feature={item.feature}
              >
                <span className={styles.activeName}>{item.label}</span>
                <span className={styles.activeBarTrack} aria-hidden="true">
                  <span className={styles.activeBarFill} style={{ width: `${pct}%` }} />
                </span>
                <FlashValue watch={item.members} className={`${styles.num} ${styles.activeCount}`}>
                  {formatInt(item.members)}
                </FlashValue>
              </li>
            );
          })}
        </ol>
      )}
      <div className={styles.tileFoot}>
        <span className={styles.footStat} data-desk-usage-members>
          <FlashValue watch={totalMembersToday} className={styles.num}>
            {formatInt(totalMembersToday)}
          </FlashValue>{" "}
          {totalMembersToday === 1 ? "member today" : "members today"}
        </span>
      </div>
    </TileShell>
  );
}

export default function DeskStrip({ initial }: { initial: DeskStripPayload }) {
  const [payload, setPayload] = useState<DeskStripPayload>(initial);
  const [skewMs, setSkewMs] = useState<number>(() => {
    const s = Date.parse(initial.serverNow);
    return Number.isFinite(s) ? Date.now() - s : 0;
  });
  const [nowMs, setNowMs] = useState<number>(() => Date.now());
  const [reconnecting, setReconnecting] = useState(false);
  const [gainerDeltas, setGainerDeltas] = useState<GainerDeltaMap>({});
  const prevGainerPctRef = useRef<Map<string, number | null>>(
    new Map(
      initial.tiles.gainers.ok
        ? initial.tiles.gainers.data.rows.map((r) => [r.ticker, r.changePct])
        : [],
    ),
  );

  // Local 1s tick for "feed 12 s ago".
  useEffect(() => {
    const id = setInterval(() => setNowMs(Date.now()), 1000);
    return () => clearInterval(id);
  }, []);

  // Poll every 15s while visible; pause when hidden; back off to 60s after an error.
  useEffect(() => {
    const controller = new AbortController();
    let timer: ReturnType<typeof setTimeout> | undefined;

    const scheduleNext = (delayMs: number) => {
      clearTimeout(timer);
      if (!controller.signal.aborted && document.visibilityState === "visible") {
        timer = setTimeout(() => {
          void poll();
        }, delayMs);
      }
    };

    const poll = async () => {
      clearTimeout(timer);
      try {
        const res = await fetch("/api/chat/desk-strip", {
          cache: "no-store",
          signal: controller.signal,
        });
        if (!res.ok) throw new Error(String(res.status));
        const next = (await res.json()) as DeskStripPayload;
        const serverMs = Date.parse(next.serverNow);
        if (Number.isFinite(serverMs)) setSkewMs(Date.now() - serverMs);

        if (next.tiles.gainers.ok) {
          const nextDeltas: GainerDeltaMap = {};
          const nextMap = new Map<string, number | null>();
          for (const row of next.tiles.gainers.data.rows) {
            const prevPct = prevGainerPctRef.current.get(row.ticker);
            nextDeltas[row.ticker] = gainerMoveDirection(prevPct, row.changePct);
            nextMap.set(row.ticker, row.changePct);
          }
          prevGainerPctRef.current = nextMap;
          setGainerDeltas(nextDeltas);
        }

        setPayload(next);
        setReconnecting(false);
        scheduleNext(DESK_STRIP_POLL_MS);
      } catch {
        if (controller.signal.aborted) return;
        setReconnecting(true);
        scheduleNext(DESK_STRIP_ERROR_POLL_MS);
      }
    };

    const onVisibility = () => {
      if (document.visibilityState === "visible") {
        void poll();
      } else {
        clearTimeout(timer);
      }
    };

    scheduleNext(DESK_STRIP_POLL_MS);
    document.addEventListener("visibilitychange", onVisibility);

    return () => {
      controller.abort();
      clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return (
    <div className={styles.root} data-desk-strip="ready">
      <header className={styles.chrome}>
        <div className={styles.chromeLeft}>
          <span className={styles.brandMark} aria-hidden="true" />
          <span className={styles.brandTitle}>Desk Strip</span>
        </div>
        <div className={styles.chromeRight}>
          {reconnecting && (
            <span className={styles.reconnecting} data-desk-reconnecting="true" role="status">
              <i className={styles.reconnectDot} aria-hidden="true" />
              reconnecting
            </span>
          )}
          <span className={styles.asOf} data-desk-as-of>
            as of <span className={styles.num}>{formatAsOf(payload.serverNow)}</span>
          </span>
        </div>
      </header>

      <main className={styles.row} aria-label="Owner desk strip">
        <PnlTile tile={payload.tiles.pnl} nowMs={nowMs} skewMs={skewMs} />
        <GainersTile tile={payload.tiles.gainers} deltas={gainerDeltas} />
        <OnlineTile tile={payload.tiles.online} />
        <ActiveTile tile={payload.tiles.active} />
        <OnAirTile tile={payload.tiles.onAir} />
        <MembersTile tile={payload.tiles.members} />
        <NewsTile tile={payload.tiles.news} />
        <UsageTile tile={payload.tiles.usage} />
      </main>
    </div>
  );
}
