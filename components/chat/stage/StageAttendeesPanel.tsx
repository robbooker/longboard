"use client";
// #570 / #573 Webinar attendees: admin-only host panel (dynamically imported, never downloaded by members).
// While live: collapsible "Watching · N" menu (closed by default, remembered per admin in localStorage),
// virtualized scrolling box (~12 rows tall) with a "Find a name" filter when > 12 attendees so 700+
// names stay fast with no layout jank. Refreshes via CHAT_STAGE_EVENT and LiveKit viewer-count changes
// (no per-second polling).
// When not live (or when "Past webinars" is picked): shows "Who watched" for any of the room's
// last 20 broadcasts with first-joined time, minutes watched, total count, and "Copy list".
import { useCallback, useEffect, useId, useMemo, useRef, useState, type ReactNode } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import {
  attendeeCopyText,
  filterStageAttendees,
  formatMinutesWatched,
  readWatchingOpen,
  stageAttendeeWindow,
  WATCHING_FILTER_THRESHOLD,
  WATCHING_LIST_MAX_HEIGHT,
  WATCHING_ROW_HEIGHT,
  writeWatchingOpen,
  type StageAttendee,
  type StageAttendeesLiveResponse,
  type StageBroadcastAttendeesResponse,
} from "@/lib/chatStageAttendees";
import { CHAT_STAGE_EVENT, type ChatStageEventDetail } from "@/lib/chatStageLive";
import { chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
import { useChatTimeZone } from "../ChatUpdates";
import styles from "./StageAttendees.module.css";

function CopyListButton({ attendees }: { attendees: readonly StageAttendee[] }) {
  const [copied, setCopied] = useState(false);
  const timer = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  return (
    <button
      type="button"
      className={styles.button}
      data-stage-who-watched-copy
      disabled={attendees.length === 0}
      onClick={() =>
        void navigator.clipboard
          ?.writeText(attendeeCopyText(attendees))
          .then(() => {
            setCopied(true);
            clearTimeout(timer.current);
            timer.current = setTimeout(() => setCopied(false), 2000);
          })
          .catch(() => undefined)
      }
    >
      <span aria-live="polite">{copied ? "Copied" : "Copy list"}</span>
    </button>
  );
}

/**
 * Collapsible, virtualized "Watching · N" disclosure.
 * Closed by default; remembers open/closed per admin in localStorage (wrapped in try/catch).
 * Shows a "Find a name" filter above the scrolling box when > 12 people are watching,
 * and mounts only the visible slice (+ small overscan) so 700+ attendees stay fast.
 */
export function StageWatchingDisclosure({
  watching,
  accountId,
  loading = false,
  emptyText = "Nobody is watching yet.",
  error = "",
  expandSignal = 0,
  actions,
}: {
  watching: readonly StageAttendee[];
  accountId?: string | null;
  loading?: boolean;
  emptyText?: string;
  error?: string;
  /** Increment to force-open (e.g. clicking the top bar's "Watching" button). */
  expandSignal?: number;
  actions?: ReactNode;
}) {
  const [open, setOpen] = useState<boolean>(() => readWatchingOpen(accountId));
  const [query, setQuery] = useState("");
  const [scrollTop, setScrollTop] = useState(0);
  const scrollRef = useRef<HTMLDivElement>(null);
  const lastSignal = useRef(expandSignal);
  const bodyId = useId();

  useEffect(() => {
    setOpen(readWatchingOpen(accountId));
  }, [accountId]);

  useEffect(() => {
    if (expandSignal !== lastSignal.current) {
      lastSignal.current = expandSignal;
      setOpen(true);
      writeWatchingOpen(true, accountId);
    }
  }, [expandSignal, accountId]);

  const showFilter = watching.length > WATCHING_FILTER_THRESHOLD;
  useEffect(() => {
    if (!showFilter && query) setQuery("");
  }, [showFilter, query]);

  const filtered = useMemo(
    () => (showFilter ? filterStageAttendees(watching, query) : watching),
    [showFilter, watching, query],
  );

  // Reset scroll position when filter text changes so results always start at the top.
  useEffect(() => {
    setScrollTop(0);
    if (scrollRef.current) scrollRef.current.scrollTop = 0;
  }, [query]);

  const win = useMemo(
    () => stageAttendeeWindow(filtered.length, scrollTop, WATCHING_LIST_MAX_HEIGHT, WATCHING_ROW_HEIGHT),
    [filtered.length, scrollTop],
  );
  const slice = filtered.slice(win.start, win.end);

  const toggle = () => {
    setOpen((prev) => {
      const next = !prev;
      writeWatchingOpen(next, accountId);
      return next;
    });
  };

  return (
    <section
      className={styles.panel}
      aria-label="Watching"
      data-stage-watching={watching.length}
      data-stage-watching-open={open ? "true" : "false"}
    >
      <div className={styles.head}>
        <button
          type="button"
          className={styles.toggleButton}
          aria-expanded={open}
          aria-controls={bodyId}
          data-stage-watching-header
          onClick={toggle}
        >
          <svg
            width="12"
            height="12"
            viewBox="0 0 24 24"
            fill="none"
            stroke="currentColor"
            strokeWidth="2.4"
            aria-hidden="true"
            className={`${styles.chevron} ${open ? styles.chevronOpen : ""}`}
          >
            <path d="M9 6l6 6-6 6" />
          </svg>
          <span aria-live="polite">Watching · {watching.length}</span>
        </button>
        {actions && <div className={styles.actions}>{actions}</div>}
      </div>

      {open && (
        <div id={bodyId} className={styles.disclosureBody} data-stage-watching-body>
          {showFilter && (
            <input
              type="search"
              className={styles.filterInput}
              value={query}
              placeholder="Find a name"
              aria-label="Find a name"
              data-stage-watching-filter
              onChange={(event) => setQuery(event.target.value)}
            />
          )}
          {filtered.length > 0 ? (
            <div
              ref={scrollRef}
              className={styles.virtualScroll}
              style={{ maxHeight: WATCHING_LIST_MAX_HEIGHT }}
              data-stage-watching-scroll
              onScroll={(event) => setScrollTop(event.currentTarget.scrollTop)}
            >
              <ul
                className={styles.virtualList}
                aria-label={`${filtered.length} watching`}
                style={{ paddingTop: win.topPad, paddingBottom: win.bottomPad }}
              >
                {slice.map((person) => (
                  <li key={person.key} className={styles.virtualRow} data-stage-watching-row>
                    <span className={styles.who}>
                      <span className={styles.name} data-stage-watching-name>
                        {person.name}
                      </span>
                      {person.isAdmin && (
                        <span className={styles.adminBadge} data-stage-watching-admin>
                          Admin
                        </span>
                      )}
                    </span>
                  </li>
                ))}
              </ul>
            </div>
          ) : (
            <p className={styles.empty} data-stage-watching-empty>
              {query.trim()
                ? "No matching names."
                : loading
                  ? "Loading viewers…"
                  : emptyText}
            </p>
          )}
        </div>
      )}

      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}

export default function StageAttendeesPanel({
  room,
  live,
  viewers,
  accountId,
  mode = "stage",
  expandSignal = 0,
}: {
  room: ChatRoom;
  live: boolean;
  viewers: number | null;
  accountId?: string | null;
  /** "stage" switches to Who watched when not live; "host-panel" keeps Watching ("Nobody is watching") + Past webinars. */
  mode?: "stage" | "host-panel";
  expandSignal?: number;
}) {
  const timeZone = useChatTimeZone();
  const [overview, setOverview] = useState<StageAttendeesLiveResponse | null>(null);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [historyMode, setHistoryMode] = useState(false);
  const [report, setReport] = useState<StageBroadcastAttendeesResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const debounce = useRef<ReturnType<typeof setTimeout>>(undefined);

  const loadOverview = useCallback(
    async (signal?: AbortSignal) => {
      try {
        const res = await fetch(`/api/chat/stage/attendees?room=${encodeURIComponent(room)}`, {
          cache: "no-store",
          signal,
        });
        if (!res.ok) throw new Error("failed");
        const body = (await res.json()) as StageAttendeesLiveResponse;
        if (signal?.aborted) return;
        setOverview(body);
        setError("");
        setSelectedId((current) => {
          if (current && body.broadcasts.some((b) => b.id === current)) return current;
          const ended = body.broadcasts.find((b) => b.endedAt !== null);
          return ended?.id ?? body.broadcasts[0]?.id ?? null;
        });
      } catch {
        if (!signal?.aborted) setError("Couldn’t load attendees.");
      } finally {
        if (!signal?.aborted) setLoading(false);
      }
    },
    [room],
  );

  // Initial load and reload on room/live/viewers changes (debounced lightly to coalesce bursts).
  useEffect(() => {
    const controller = new AbortController();
    clearTimeout(debounce.current);
    debounce.current = setTimeout(() => {
      void loadOverview(controller.signal);
    }, 120);
    return () => {
      clearTimeout(debounce.current);
      controller.abort();
    };
  }, [loadOverview, live, viewers]);

  // Refresh when LiveKit webhooks signal an attendee join/leave or broadcast start/end, or tab returns.
  useEffect(() => {
    const controller = new AbortController();
    const trigger = () => {
      clearTimeout(debounce.current);
      debounce.current = setTimeout(() => void loadOverview(controller.signal), 200);
    };
    const onStage = (event: Event) => {
      const detail = (event as CustomEvent<ChatStageEventDetail>).detail;
      if (detail?.room !== room || detail.onScreen || detail.hands) return;
      trigger();
    };
    const onVisible = () => {
      if (document.visibilityState === "visible") trigger();
    };
    window.addEventListener(CHAT_STAGE_EVENT, onStage);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      clearTimeout(debounce.current);
      controller.abort();
      window.removeEventListener(CHAT_STAGE_EVENT, onStage);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, [room, loadOverview]);

  const isLiveBroadcast = (live || overview?.live !== null) && overview?.live !== null;
  const showWatching = !historyMode && (mode === "host-panel" || isLiveBroadcast);

  // Load the selected broadcast's "Who watched" list when viewing history (or when not live in stage mode).
  useEffect(() => {
    if (showWatching || !selectedId) {
      setReport(null);
      return;
    }
    const controller = new AbortController();
    fetch(`/api/chat/stage/attendees?room=${encodeURIComponent(room)}&broadcast=${encodeURIComponent(selectedId)}`, {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : null))
      .then((body: StageBroadcastAttendeesResponse | null) => {
        if (!controller.signal.aborted && body) setReport(body);
      })
      .catch(() => undefined);
    return () => controller.abort();
  }, [room, showWatching, selectedId, overview]);

  if (showWatching) {
    const watching = overview?.live?.watching ?? [];
    const showPastButton = mode === "host-panel" || (overview?.broadcasts.length ?? 0) > 0;
    return (
      <StageWatchingDisclosure
        watching={watching}
        accountId={accountId}
        loading={loading}
        emptyText={isLiveBroadcast ? "Nobody is watching yet." : "Nobody is watching."}
        error={error}
        expandSignal={expandSignal}
        actions={
          showPastButton ? (
            <button
              type="button"
              className={styles.button}
              data-stage-past-broadcasts
              onClick={() => setHistoryMode(true)}
            >
              Past webinars
            </button>
          ) : undefined
        }
      />
    );
  }

  const broadcasts = overview?.broadcasts ?? [];
  const attendees = report?.attendees ?? [];
  return (
    <section className={styles.panel} aria-label="Who watched" data-stage-who-watched-panel>
      <div className={styles.head}>
        <h2 className={styles.title} aria-live="polite" data-stage-who-watched-count>
          Who watched{report ? ` · ${report.totalCount}` : ""}
        </h2>
        <div className={styles.actions}>
          {(mode === "host-panel" || overview?.live) && (
            <button type="button" className={styles.button} data-stage-back-to-watching onClick={() => setHistoryMode(false)}>
              {overview?.live ? "Live now" : "Watching"}
            </button>
          )}
          {report && <CopyListButton attendees={attendees} />}
        </div>
      </div>
      {broadcasts.length > 0 ? (
        <>
          <select
            className={styles.select}
            aria-label="Choose a past broadcast"
            data-stage-broadcast-select
            value={selectedId ?? ""}
            onChange={(event) => setSelectedId(event.target.value)}
          >
            {broadcasts.map((b) => (
              <option key={b.id} value={b.id}>
                {chatTimestamp(b.startedAt, undefined, timeZone ? { withDate: true, timeZone } : { withDate: true })}
                {b.endedAt ? "" : " (live)"} · {b.attendeeCount} {b.attendeeCount === 1 ? "viewer" : "viewers"}
              </option>
            ))}
          </select>
          {attendees.length > 0 ? (
            <ul className={styles.list} aria-label={`${attendees.length} watched`}>
              {attendees.map((person) => (
                <li key={person.key} className={styles.row} data-stage-who-watched-row>
                  <span className={styles.who}>
                    <span className={styles.name} data-stage-who-watched-name>
                      {person.name}
                    </span>
                    {person.isAdmin && (
                      <span className={styles.adminBadge} data-stage-who-watched-admin>
                        Admin
                      </span>
                    )}
                  </span>
                  <span className={styles.meta}>
                    <time dateTime={person.firstJoinedAt} title={chatTimestampTitle(person.firstJoinedAt, timeZone)}>
                      {chatTimestamp(person.firstJoinedAt, undefined, timeZone ? { timeZone } : undefined)}
                    </time>
                    <span data-stage-who-watched-minutes>{formatMinutesWatched(person.secondsWatched)}</span>
                  </span>
                </li>
              ))}
            </ul>
          ) : (
            <p className={styles.empty}>{loading ? "Loading…" : "No viewers recorded for this broadcast."}</p>
          )}
        </>
      ) : (
        <p className={styles.empty}>{loading ? "Loading…" : "No past broadcasts recorded yet."}</p>
      )}
      {error && (
        <p className={styles.error} role="alert">
          {error}
        </p>
      )}
    </section>
  );
}
