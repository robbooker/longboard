"use client";

import { useCallback, useEffect, useId, useMemo, useRef, useState, type MouseEvent } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import { addCalendarDays, formatSeriesScheduleInZone, parseDateParts } from "@/lib/webinarCalendar/ics";
import type { MemberWebinarRoomCard } from "@/lib/webinarCalendar/memberCalendar";
import {
  WEEKDAY_HEADERS,
  buildMonthGrid,
  formatAgendaDayHeading,
  formatChipAriaLabel,
  formatPopoverDate,
  formatShortChipTime,
  formatTime12hMinutes,
  formatTimeRangeInZone,
  projectCalendarToZone,
  shiftMonth,
  type ProjectedCalendarOccurrence,
} from "@/lib/webinarCalendar/monthGrid";
import type { CalendarOccurrence } from "@/lib/webinarCalendar/rangeOccurrences";
import styles from "./WebinarCalendarView.module.css";

const MAX_CHIPS_PER_CELL = 3;
const PALETTE_SIZE = 8;
const POPOVER_WIDTH = 296;

type Props = {
  rooms: MemberWebinarRoomCard[];
  occurrences: CalendarOccurrence[];
  todayCentral: string;
  nowMinutesCentral?: number;
  timeZone?: string | null;
  /** Optional server-computed short zone label so SSR and client hydration never diverge. */
  zoneLabel?: string | null;
  onOpenRoom?: (room: ChatRoom) => void;
};

type LegendItem = {
  key: string;
  colorIdx: number;
  title: string;
  schedulePlain: string;
};

type ActivePopover = {
  key: string;
  occ: ProjectedCalendarOccurrence;
  colorIdx: number;
  top: number;
  left: number;
  placeAbove: boolean;
};

function occurrenceKey(occ: CalendarOccurrence, idx: number): string {
  return `${occ.date}|${occ.startMinutes}|${occ.roomSlug}|${occ.kind}|${occ.title}|${idx}`;
}

function isOccurrencePast(
  occ: CalendarOccurrence,
  todayCentral: string,
  nowMinutesCentral: number | undefined,
): boolean {
  if (occ.date < todayCentral) return true;
  if (occ.date === todayCentral && nowMinutesCentral !== undefined) {
    return occ.startMinutes + occ.durationMinutes <= nowMinutesCentral;
  }
  return false;
}

export default function WebinarCalendarView({
  rooms,
  occurrences,
  todayCentral,
  nowMinutesCentral,
  timeZone = null,
  zoneLabel = null,
  onOpenRoom,
}: Props) {
  const projected = useMemo(
    () =>
      projectCalendarToZone({
        occurrences,
        todayCentral,
        nowMinutesCentral,
        timeZone,
        zoneLabel,
      }),
    [occurrences, todayCentral, nowMinutesCentral, timeZone, zoneLabel],
  );
  const displayToday = projected.today;
  const displayNowMinutes = projected.nowMinutes;
  const displayOccurrences = projected.occurrences;
  const todayParts = useMemo(() => parseDateParts(displayToday), [displayToday]);
  const [monthOffset, setMonthOffset] = useState(0);
  const [expandedDays, setExpandedDays] = useState<ReadonlySet<string>>(() => new Set());
  const [extendedAgenda, setExtendedAgenda] = useState(false);
  const [activePopover, setActivePopover] = useState<ActivePopover | null>(null);

  const tableWrapRef = useRef<HTMLDivElement | null>(null);
  const popoverRef = useRef<HTMLDivElement | null>(null);
  const triggerRef = useRef<HTMLButtonElement | null>(null);
  const popoverTitleId = useId();

  const displayedMonth = useMemo(
    () => shiftMonth(todayParts.year, todayParts.month, monthOffset),
    [todayParts.year, todayParts.month, monthOffset],
  );

  const grid = useMemo(
    () => buildMonthGrid(displayedMonth.year, displayedMonth.month),
    [displayedMonth.year, displayedMonth.month],
  );

  // Assign a steady palette colour (0..7) per webinar in member list order.
  const { legendItems, colorForOccurrence } = useMemo(() => {
    const seriesColorMap = new Map<string, number>();
    const roomColorMap = new Map<string, number>();
    const items: LegendItem[] = [];
    let nextIdx = 0;

    for (const room of rooms) {
      if (room.series.length > 0) {
        for (const s of room.series) {
          const colorIdx = nextIdx % PALETTE_SIZE;
          nextIdx++;
          seriesColorMap.set(`${room.slug}::${s.title.trim()}`, colorIdx);
          if (!roomColorMap.has(room.slug)) {
            roomColorMap.set(room.slug, colorIdx);
          }
          items.push({
            key: s.id,
            colorIdx,
            title: s.title,
            schedulePlain:
              !zoneLabel && projected.zoneShort && timeZone && s.weekdays && s.startTime
                ? formatSeriesScheduleInZone(
                    { weekdays: s.weekdays, start_time: s.startTime, timezone: s.timezone },
                    timeZone,
                  )
                : s.schedulePlain,
          });
        }
      } else {
        const colorIdx = nextIdx % PALETTE_SIZE;
        nextIdx++;
        roomColorMap.set(room.slug, colorIdx);
        items.push({
          key: room.slug,
          colorIdx,
          title: room.displayName,
          schedulePlain: "Special one-time webinar",
        });
      }
    }

    const resolveColor = (occ: CalendarOccurrence): number => {
      const exact = seriesColorMap.get(`${occ.roomSlug}::${occ.title.trim()}`);
      if (exact !== undefined) return exact;
      return roomColorMap.get(occ.roomSlug) ?? 0;
    };

    return { legendItems: items, colorForOccurrence: resolveColor };
  }, [rooms, timeZone, zoneLabel, projected.zoneShort]);

  // Group occurrences by YYYY-MM-DD (input is already sorted chronologically).
  const occurrencesByDate = useMemo(() => {
    const map = new Map<string, ProjectedCalendarOccurrence[]>();
    for (const occ of displayOccurrences) {
      const list = map.get(occ.date);
      if (list) list.push(occ);
      else map.set(occ.date, [occ]);
    }
    return map;
  }, [displayOccurrences]);

  // Agenda groups: next 14 days starting today (or 28 days once extended).
  const agendaGroups = useMemo(() => {
    const spanDays = extendedAgenda ? 28 : 14;
    const endDate = addCalendarDays(displayToday, spanDays - 1);
    const groups: { date: string; heading: string; items: ProjectedCalendarOccurrence[] }[] = [];
    let cursor = displayToday;
    while (cursor <= endDate) {
      const items = occurrencesByDate.get(cursor);
      if (items && items.length > 0) {
        groups.push({
          date: cursor,
          heading: formatAgendaDayHeading(cursor, displayToday),
          items,
        });
      }
      cursor = addCalendarDays(cursor, 1);
    }
    return groups;
  }, [extendedAgenda, occurrencesByDate, displayToday]);

  const closePopover = useCallback((returnFocus: boolean) => {
    setActivePopover(null);
    if (returnFocus && triggerRef.current) {
      triggerRef.current.focus({ preventScroll: true });
    }
  }, []);

  // Move focus into the popover when it opens.
  useEffect(() => {
    if (!activePopover) return;
    popoverRef.current?.focus({ preventScroll: true });
  }, [activePopover]);

  // Dismiss popover on Escape or clicking outside.
  useEffect(() => {
    if (!activePopover) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        event.preventDefault();
        closePopover(true);
      }
    };

    const handlePointerDown = (event: PointerEvent) => {
      const target = event.target as Node | null;
      if (!target) return;
      if (popoverRef.current?.contains(target)) return;
      if (triggerRef.current?.contains(target)) return;
      const isInteractive =
        target instanceof HTMLElement &&
        Boolean(target.closest("a, button, input, select, textarea, [tabindex]"));
      closePopover(!isInteractive);
    };

    document.addEventListener("keydown", handleKeyDown);
    document.addEventListener("pointerdown", handlePointerDown);
    return () => {
      document.removeEventListener("keydown", handleKeyDown);
      document.removeEventListener("pointerdown", handlePointerDown);
    };
  }, [activePopover, closePopover]);

  const handleChipClick = (
    occ: ProjectedCalendarOccurrence,
    key: string,
    colorIdx: number,
    buttonEl: HTMLButtonElement,
  ) => {
    if (activePopover?.key === key) {
      closePopover(true);
      return;
    }

    triggerRef.current = buttonEl;

    const wrapEl = tableWrapRef.current;
    let top = 8;
    let left = 8;
    let placeAbove = false;

    if (wrapEl) {
      const wrapRect = wrapEl.getBoundingClientRect();
      const btnRect = buttonEl.getBoundingClientRect();
      const relTop = btnRect.top - wrapRect.top;
      const relBottom = btnRect.bottom - wrapRect.top;
      const relLeft = btnRect.left - wrapRect.left;

      const maxLeft = Math.max(8, wrapRect.width - POPOVER_WIDTH - 8);
      left = Math.min(Math.max(8, relLeft), maxLeft);

      const spaceBelow = wrapRect.height - relBottom;
      if (spaceBelow < 190 && relTop > 180) {
        placeAbove = true;
        top = Math.max(8, relTop - 8);
      } else {
        top = relBottom + 6;
      }
    }

    setActivePopover({ key, occ, colorIdx, top, left, placeAbove });
  };

  const toggleExpandDay = (dateStr: string) => {
    setExpandedDays((prev) => {
      const next = new Set(prev);
      if (next.has(dateStr)) next.delete(dateStr);
      else next.add(dateStr);
      return next;
    });
  };

  const handlePrevMonth = () => {
    setActivePopover(null);
    setMonthOffset((m) => Math.max(0, m - 1));
  };

  const handleNextMonth = () => {
    setActivePopover(null);
    setMonthOffset((m) => Math.min(2, m + 1));
  };

  const handleToday = () => {
    setActivePopover(null);
    setMonthOffset(0);
  };

  const handleRoomLinkClick = (event: MouseEvent<HTMLAnchorElement>, roomSlug: string) => {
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
    setActivePopover(null);
    onOpenRoom(roomSlug as ChatRoom);
  };

  return (
    <section
      className={styles.calendarRoot}
      aria-label="Webinar calendar"
      data-webinar-calendar-view="true"
    >
      {/* Desktop / wide container (>= 720px): Monday-first month grid */}
      <div className={styles.gridRegion} data-calendar-layout="grid">
        <div className={styles.gridHeader}>
          <div className={styles.headerTitles}>
            <h3 className={styles.monthTitle} data-calendar-month-label="true">
              {grid.label}
            </h3>
            <p className={styles.tzNote}>{projected.tzNote}</p>
          </div>
          <div className={styles.navControls} role="group" aria-label="Calendar navigation">
            <button
              type="button"
              className={styles.navBtn}
              aria-label="Previous month"
              disabled={monthOffset <= 0}
              onClick={handlePrevMonth}
              data-calendar-prev="true"
            >
              ‹
            </button>
            <button
              type="button"
              className={styles.todayBtn}
              aria-label="Go to current month"
              onClick={handleToday}
              data-calendar-today-btn="true"
            >
              Today
            </button>
            <button
              type="button"
              className={styles.navBtn}
              aria-label="Next month"
              disabled={monthOffset >= 2}
              onClick={handleNextMonth}
              data-calendar-next="true"
            >
              ›
            </button>
          </div>
        </div>

        <div className={styles.gridTableWrap} ref={tableWrapRef}>
          <div className={styles.tableFrame}>
          <table className={styles.monthTable} data-calendar-grid="true">
            <caption className={styles.srOnly}>
              {grid.label} webinar schedule, all times in {projected.captionTz}
            </caption>
            <thead>
              <tr>
                {WEEKDAY_HEADERS.map((wd) => (
                  <th
                    key={wd.iso}
                    scope="col"
                    aria-label={wd.full}
                    className={wd.isWeekend ? styles.thWeekend : styles.thWeekday}
                  >
                    {wd.short}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {grid.weeks.map((week) => (
                <tr key={week[0].date}>
                  {week.map((day) => {
                    const isToday = day.date === displayToday;
                    const dayOccs = occurrencesByDate.get(day.date) ?? [];
                    const isExpanded = expandedDays.has(day.date);
                    const visibleOccs =
                      !isExpanded && dayOccs.length > MAX_CHIPS_PER_CELL
                        ? dayOccs.slice(0, MAX_CHIPS_PER_CELL)
                        : dayOccs;
                    const hiddenCount = dayOccs.length - visibleOccs.length;

                    const cellClasses = [
                      styles.dayCell,
                      day.isWeekend ? styles.dayWeekend : "",
                      !day.inCurrentMonth ? styles.dayOtherMonth : "",
                      isToday ? styles.dayToday : "",
                    ]
                      .filter(Boolean)
                      .join(" ");

                    return (
                      <td
                        key={day.date}
                        className={cellClasses}
                        data-calendar-date={day.date}
                        data-in-month={day.inCurrentMonth ? "true" : "false"}
                        data-today={isToday ? "true" : undefined}
                        data-weekend={day.isWeekend ? "true" : undefined}
                      >
                        <div className={styles.dayHead}>
                          <span
                            className={isToday ? styles.dayNumToday : styles.dayNum}
                            aria-current={isToday ? "date" : undefined}
                          >
                            {day.day}
                            {isToday && <span className={styles.srOnly}> Today</span>}
                          </span>
                        </div>

                        {visibleOccs.length > 0 && (
                          <div className={styles.dayEvents}>
                            {visibleOccs.map((occ, idx) => {
                              const key = occurrenceKey(occ, idx);
                              const colorIdx = colorForOccurrence(occ);
                              const past = isOccurrencePast(occ, displayToday, displayNowMinutes);
                              const selected = activePopover?.key === key;
                              return (
                                <button
                                  key={key}
                                  type="button"
                                  className={styles.chip}
                                  data-calendar-chip="true"
                                  data-color={String(colorIdx)}
                                  data-occurrence-date={occ.date}
                                  data-occurrence-kind={occ.kind}
                                  data-room-slug={occ.roomSlug}
                                  data-past={past ? "true" : undefined}
                                  aria-label={formatChipAriaLabel(occ, occ.zoneShort)}
                                  aria-haspopup="dialog"
                                  aria-expanded={selected}
                                  onClick={(event) =>
                                    handleChipClick(occ, key, colorIdx, event.currentTarget)
                                  }
                                >
                                  <span className={styles.chipTime}>
                                    {formatShortChipTime(occ.startMinutes)}
                                  </span>
                                  <span className={styles.chipTitle}>{occ.title}</span>
                                  {occ.kind === "extra" && (
                                    <span className={styles.oneTimeTag} data-one-time="true">
                                      one-time
                                    </span>
                                  )}
                                </button>
                              );
                            })}

                            {hiddenCount > 0 && (
                              <button
                                type="button"
                                className={styles.moreBtn}
                                data-calendar-more={day.date}
                                aria-label={`Show ${hiddenCount} more ${hiddenCount === 1 ? "webinar" : "webinars"} on ${formatPopoverDate(day.date, todayParts.year)}`}
                                onClick={() => toggleExpandDay(day.date)}
                              >
                                +{hiddenCount} more
                              </button>
                            )}

                            {isExpanded && dayOccs.length > MAX_CHIPS_PER_CELL && (
                              <button
                                type="button"
                                className={styles.moreBtn}
                                onClick={() => toggleExpandDay(day.date)}
                              >
                                Show less
                              </button>
                            )}
                          </div>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          </div>

          {activePopover && (
            <div
              ref={popoverRef}
              role="dialog"
              aria-modal="false"
              aria-labelledby={popoverTitleId}
              tabIndex={-1}
              className={
                activePopover.placeAbove ? styles.popoverAbove : styles.popoverBelow
              }
              style={{
                top: `${activePopover.top}px`,
                left: `${activePopover.left}px`,
              }}
              data-calendar-popover="true"
            >
              <div className={styles.popoverHead}>
                <span
                  className={styles.popoverDot}
                  data-color={String(activePopover.colorIdx)}
                  aria-hidden="true"
                />
                <h4 id={popoverTitleId} className={styles.popoverTitle}>
                  {activePopover.occ.title}
                </h4>
                <button
                  type="button"
                  className={styles.popoverClose}
                  aria-label="Close webinar details"
                  onClick={() => closePopover(true)}
                >
                  ×
                </button>
              </div>

              {activePopover.occ.kind === "extra" && (
                <p className={styles.popoverOneTime}>One-time webinar</p>
              )}

              <p className={styles.popoverMeta}>
                {formatPopoverDate(activePopover.occ.date, todayParts.year)}
              </p>
              <p className={styles.popoverMeta}>
                {formatTimeRangeInZone(
                  activePopover.occ.startMinutes,
                  activePopover.occ.durationMinutes,
                  activePopover.occ.zoneShort,
                )}
              </p>

              {activePopover.occ.note && (
                <p className={styles.popoverNote}>{activePopover.occ.note}</p>
              )}

              <a
                href={`/chat?room=${activePopover.occ.roomSlug}`}
                className={styles.popoverRoomLink}
                data-popover-open-room={activePopover.occ.roomSlug}
                onClick={(event) => handleRoomLinkClick(event, activePopover.occ.roomSlug)}
              >
                Open {activePopover.occ.roomLabel} →
              </a>
            </div>
          )}
        </div>

        {legendItems.length > 0 && (
          <ul
            className={styles.legend}
            aria-label="Webinar legend"
            data-calendar-legend="true"
          >
            {legendItems.map((item) => (
              <li key={item.key} className={styles.legendItem}>
                <span
                  className={styles.legendDot}
                  data-color={String(item.colorIdx)}
                  aria-hidden="true"
                />
                <span className={styles.legendText}>
                  <strong className={styles.legendName}>{item.title}</strong>
                  <span className={styles.legendSchedule}> — {item.schedulePlain}</span>
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>

      {/* Narrow / phone container (< 720px): 14-day (extendable to 28-day) agenda */}
      <div className={styles.agendaRegion} data-calendar-layout="agenda">
        <div className={styles.agendaHeader}>
          <h3 className={styles.agendaTitle}>Upcoming webinars</h3>
          <p className={styles.tzNote}>{projected.tzNote}</p>
        </div>

        {agendaGroups.length === 0 ? (
          <p className={styles.agendaEmpty} data-agenda-empty="true">
            {extendedAgenda
              ? "No webinars in the next four weeks."
              : "No webinars in the next two weeks."}
          </p>
        ) : (
          <div className={styles.agendaDays}>
            {agendaGroups.map((group) => (
              <div key={group.date} className={styles.agendaDay} data-agenda-date={group.date}>
                <h4 className={styles.agendaDayHeading}>{group.heading}</h4>
                <ul className={styles.agendaList}>
                  {group.items.map((occ, idx) => {
                    const key = occurrenceKey(occ, idx);
                    const colorIdx = colorForOccurrence(occ);
                    const past = isOccurrencePast(occ, displayToday, displayNowMinutes);
                    return (
                      <li key={key} className={styles.agendaListItem}>
                        <a
                          href={`/chat?room=${occ.roomSlug}`}
                          className={styles.agendaRow}
                          data-agenda-row="true"
                          data-room-slug={occ.roomSlug}
                          data-occurrence-kind={occ.kind}
                          data-past={past ? "true" : undefined}
                          onClick={(event) => handleRoomLinkClick(event, occ.roomSlug)}
                        >
                          <span
                            className={styles.agendaDot}
                            data-color={String(colorIdx)}
                            aria-hidden="true"
                          />
                          <span className={styles.agendaTime}>
                            {formatTime12hMinutes(occ.startMinutes)}
                          </span>
                          <span className={styles.agendaRowBody}>
                            <span className={styles.agendaRowTitle}>
                              {occ.title}
                              {occ.kind === "extra" && (
                                <span className={styles.oneTimeTag} data-one-time="true">
                                  one-time
                                </span>
                              )}
                            </span>
                            {occ.note && <span className={styles.agendaRowNote}>{occ.note}</span>}
                          </span>
                          <span className={styles.agendaArrow} aria-hidden="true">
                            →
                          </span>
                        </a>
                      </li>
                    );
                  })}
                </ul>
              </div>
            ))}
          </div>
        )}

        {!extendedAgenda && (
          <button
            type="button"
            className={styles.extendBtn}
            data-agenda-extend="true"
            onClick={() => setExtendedAgenda(true)}
          >
            Show two more weeks
          </button>
        )}
      </div>
    </section>
  );
}
