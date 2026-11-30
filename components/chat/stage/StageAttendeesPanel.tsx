"use client";
// #570 Webinar attendees: admin-only host panel (dynamically imported, never downloaded by members).
// While live: shows alphabetical "Watching" list (admins marked), refreshing via CHAT_STAGE_EVENT
// and LiveKit viewer-count changes (no per-second polling).
// When not live (or when "Past webinars" is picked): shows "Who watched" for any of the room's
// last 20 broadcasts with first-joined time, minutes watched, total count, and "Copy list".
import { useCallback, useEffect, useRef, useState } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import {
  attendeeCopyText,
  formatMinutesWatched,
  type StageAttendee,
  type StageAttendeesLiveResponse,
  type StageBroadcastAttendeesResponse,
} from "@/lib/chatStageAttendees";
import { CHAT_STAGE_EVENT, type ChatStageEventDetail } from "@/lib/chatStageLive";
import { chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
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

export default function StageAttendeesPanel({
  room,
  live,
  viewers,
}: {
  room: ChatRoom;
  live: boolean;
  viewers: number | null;
}) {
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
      if (detail?.room !== room || detail.onScreen) return;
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

  const showLive = (live || overview?.live !== null) && !historyMode && overview?.live !== null;

  // Load the selected broadcast's "Who watched" list when viewing history (or when not live).
  useEffect(() => {
    if (showLive || !selectedId) {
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
  }, [room, showLive, selectedId, overview]);

  if (showLive) {
    const watching = overview?.live?.watching ?? [];
    return (
      <section className={styles.panel} aria-label="Watching" data-stage-watching={watching.length}>
        <div className={styles.head}>
          <h2 className={styles.title} aria-live="polite">
            Watching{watching.length > 0 ? ` · ${watching.length}` : ""}
          </h2>
          <div className={styles.actions}>
            {(overview?.broadcasts.length ?? 0) > 0 && (
              <button
                type="button"
                className={styles.button}
                data-stage-past-broadcasts
                onClick={() => setHistoryMode(true)}
              >
                Past webinars
              </button>
            )}
          </div>
        </div>
        {watching.length > 0 ? (
          <ul className={styles.list} aria-label={`${watching.length} watching`}>
            {watching.map((person) => (
              <li key={person.key} className={styles.row} data-stage-watching-row>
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
        ) : (
          <p className={styles.empty}>{loading ? "Loading viewers…" : "Nobody is watching yet."}</p>
        )}
        {error && (
          <p className={styles.error} role="alert">
            {error}
          </p>
        )}
      </section>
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
          {overview?.live && (
            <button type="button" className={styles.button} onClick={() => setHistoryMode(false)}>
              Live now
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
                {chatTimestamp(b.startedAt, undefined, { withDate: true })}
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
                    <time dateTime={person.firstJoinedAt} title={chatTimestampTitle(person.firstJoinedAt)}>
                      {chatTimestamp(person.firstJoinedAt)}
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
