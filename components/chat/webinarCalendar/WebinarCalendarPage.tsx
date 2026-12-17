"use client";

import { useEffect, useId, useState } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import {
  formatOccurrenceInZone,
  formatSeriesScheduleInZone,
  formatShortZoneLabel,
} from "@/lib/webinarCalendar/ics";
import { centralCalendarWindow } from "@/lib/webinarCalendar/rangeOccurrences";
import type {
  CalendarOccurrence,
  MemberWebinarRoomCard,
} from "@/lib/webinarCalendar/memberCalendar";
import { useChatTimeZone } from "../ChatUpdates";
import WebinarCalendarView from "./WebinarCalendarView";
import styles from "./WebinarCalendarPage.module.css";

type LoadState =
  | { kind: "loading" }
  | { kind: "error" }
  | {
      kind: "ready";
      rooms: MemberWebinarRoomCard[];
      occurrences: CalendarOccurrence[];
      todayCentral: string;
      nowMinutesCentral?: number;
    };

type Props = {
  onOpenRoom?: (room: ChatRoom) => void;
  /** On a Six card or Quad pane: tighter spacing and a smaller title. */
  compact?: boolean;
};

/**
 * #584 In-chat "Calendar of Events" built-in page.
 * Renders the member's webinar rooms natively inside the chat using the chat's own theme tokens.
 */
export default function WebinarCalendarPage({ onOpenRoom, compact = false }: Props) {
  const timeZone = useChatTimeZone();
  // The page and a card can be on screen together, so heading ids are unique per copy.
  const idPrefix = `chat-cal-${useId().replace(/[^a-zA-Z0-9_-]/g, "")}`;
  const [state, setState] = useState<LoadState>({ kind: "loading" });

  useEffect(() => {
    const controller = new AbortController();
    fetch("/api/chat/pages/webinar-calendar", {
      cache: "no-store",
      signal: controller.signal,
    })
      .then((res) => (res.ok ? res.json() : Promise.reject(new Error("unavailable"))))
      .then(
        (data: {
          rooms?: unknown;
          occurrences?: unknown;
          todayCentral?: unknown;
          nowMinutesCentral?: unknown;
        }) => {
          if (controller.signal.aborted) return;
          if (!Array.isArray(data?.rooms)) {
            setState({ kind: "error" });
            return;
          }
          const fallback = centralCalendarWindow();
          setState({
            kind: "ready",
            rooms: data.rooms as MemberWebinarRoomCard[],
            occurrences: Array.isArray(data.occurrences)
              ? (data.occurrences as CalendarOccurrence[])
              : [],
            todayCentral:
              typeof data.todayCentral === "string" ? data.todayCentral : fallback.todayCentral,
            nowMinutesCentral:
              typeof data.nowMinutesCentral === "number"
                ? data.nowMinutesCentral
                : fallback.nowMinutesCentral,
          });
        },
      )
      .catch(() => {
        if (!controller.signal.aborted) setState({ kind: "error" });
      });
    return () => controller.abort();
  }, []);

  return (
    <div
      className={compact ? `${styles.page} ${styles.compact}` : styles.page}
      data-webinar-calendar={state.kind}
      data-webinar-calendar-compact={compact ? "true" : undefined}
    >
      <div className={styles.inner}>
        <header className={styles.header}>
          <h2 className={styles.title}>Calendar of Events</h2>
          <p className={styles.lede}>
            Add your webinar rooms to Apple Calendar, Outlook or Google Calendar and get a reminder
            10 minutes before each session starts. Times below are shown in{" "}
            {timeZone ? formatShortZoneLabel(timeZone) : "US Central time"} — your calendar app will
            convert them to your local time automatically.
          </p>
        </header>

        {state.kind === "loading" ? (
          <p className={styles.status} role="status">
            Loading webinar calendar…
          </p>
        ) : state.kind === "error" ? (
          <section className={styles.empty}>
            <h3>Calendar temporarily unavailable</h3>
            <p>Please refresh this page in a moment to view your webinar schedule.</p>
          </section>
        ) : state.rooms.length === 0 ? (
          <section className={styles.empty}>
            <h3>No webinars scheduled yet</h3>
            <p>
              When webinars are scheduled for your rooms, their dates and calendar links will appear
              here.
            </p>
          </section>
        ) : (
          <>
            <WebinarCalendarView
              rooms={state.rooms}
              occurrences={state.occurrences}
              todayCentral={state.todayCentral}
              nowMinutesCentral={state.nowMinutesCentral}
              timeZone={timeZone}
              onOpenRoom={onOpenRoom}
            />

            <section
              className={styles.subscribeSection}
              aria-labelledby={`${idPrefix}-subscribe-heading`}
            >
              <h3 id={`${idPrefix}-subscribe-heading`} className={styles.sectionHeading}>
                Add these to your own calendar
              </h3>
              <div className={styles.cards}>
                {state.rooms.map((card) => (
                  <section
                    key={card.slug}
                    className={styles.card}
                    data-calendar-room={card.slug}
                    aria-labelledby={`${idPrefix}-room-${card.slug}`}
                  >
                    <div className={styles.cardHead}>
                      <h3 id={`${idPrefix}-room-${card.slug}`} className={styles.roomName}>
                        {card.displayName}
                      </h3>
                      <a
                        href={card.openRoomHref}
                        className={styles.openRoomLink}
                        onClick={(event) => {
                          if (
                            !onOpenRoom ||
                            event.metaKey ||
                            event.ctrlKey ||
                            event.shiftKey ||
                            event.altKey ||
                            event.button !== 0
                          ) {
                            return;
                          }
                          event.preventDefault();
                          onOpenRoom(card.slug as ChatRoom);
                        }}
                      >
                        Open {card.roomLabel} →
                      </a>
                    </div>

                    <div className={styles.scheduleList}>
                      {card.series.length > 0 ? (
                        card.series.map((s) => (
                          <p key={s.id} className={styles.scheduleItem}>
                            {s.title.trim() !== card.displayName && (
                              <>
                                <span className={styles.scheduleTitle}>{s.title}:</span>{" "}
                              </>
                            )}
                            {timeZone && s.weekdays && s.startTime
                              ? formatSeriesScheduleInZone(
                                  { weekdays: s.weekdays, start_time: s.startTime, timezone: s.timezone },
                                  timeZone,
                                )
                              : s.schedulePlain}{" "}
                            ({s.durationMinutes} min)
                          </p>
                        ))
                      ) : (
                        <p className={styles.scheduleItem}>Upcoming special webinar</p>
                      )}
                    </div>

                    {card.nextDates.length > 0 && (
                      <div className={styles.nextBlock}>
                        <p className={styles.nextHeading}>Next dates</p>
                        <ul className={styles.nextList}>
                          {card.nextDates.map((occ) => (
                            <li key={occ.key}>
                              {timeZone && occ.startUtc
                                ? formatOccurrenceInZone(
                                    { startUtc: new Date(occ.startUtc) },
                                    new Date(),
                                    timeZone,
                                  )
                                : occ.formattedCentral}
                              {occ.showTitle ? ` — ${occ.title}` : ""}
                            </li>
                          ))}
                        </ul>
                      </div>
                    )}

                    <div className={styles.actions}>
                      <a href={card.links.webcalUrl} className={styles.btnPrimary}>
                        Apple Calendar / Outlook
                      </a>
                      <a
                        href={card.links.googleUrl}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.btnSecondary}
                      >
                        Google Calendar
                      </a>
                      <a
                        href={card.links.httpsUrl}
                        download={`${card.slug}-webinars.ics`}
                        target="_blank"
                        rel="noopener noreferrer"
                        className={styles.btnSecondary}
                      >
                        Download file
                      </a>
                    </div>

                    <p className={styles.note}>
                      Subscribe once. If a webinar moves or is cancelled, your calendar updates by
                      itself (it can take up to a day).
                    </p>
                  </section>
                ))}
              </div>
            </section>
          </>
        )}
      </div>
    </div>
  );
}
