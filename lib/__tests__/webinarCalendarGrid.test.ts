import { describe, expect, it } from "vitest";
import type { WebinarDateRecord, WebinarSeriesRecord } from "@/lib/webinarCalendar/ics";
import {
  MAX_CALENDAR_OCCURRENCES,
  centralCalendarWindow,
  listOccurrencesInRange,
} from "@/lib/webinarCalendar/rangeOccurrences";
import {
  buildMonthGrid,
  formatAgendaDayHeading,
  formatChipAriaLabel,
  formatPopoverDate,
  formatShortChipTime,
  formatTimeRangeCentral,
  shiftMonth,
} from "@/lib/webinarCalendar/monthGrid";

const SERIES_A = "11111111-1111-4111-8111-111111111111";
const SERIES_B = "22222222-2222-4222-8222-222222222222";
const SERIES_C = "33333333-3333-4333-8333-333333333333";

function makeSeries(overrides: Partial<WebinarSeriesRecord> = {}): WebinarSeriesRecord {
  return {
    id: SERIES_A,
    room_slug: "club",
    title: "Weekly Market Briefing",
    weekdays: [1, 3, 5],
    start_time: "07:15:00",
    duration_minutes: 30,
    timezone: "America/Chicago",
    starts_on: "2026-01-01",
    ends_on: null,
    active: true,
    updated_at: "2026-01-01T15:00:00.000Z",
    ...overrides,
  };
}

describe("listOccurrencesInRange", () => {
  it("expands a weekly series across a month starting mid-week (Dec 2026 starts Tuesday)", () => {
    const occs = listOccurrencesInRange({
      series: [makeSeries({ weekdays: [1, 3, 5], starts_on: "2026-12-01" })],
      dates: [],
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
      roomLabels: { club: "Booker Stock Club" },
    });

    // Dec 2026: Mon/Wed/Fri are 2,4, 7,9,11, 14,16,18, 21,23,25, 28,30 -> 13 dates.
    expect(occs.map((o) => o.date)).toEqual([
      "2026-12-02",
      "2026-12-04",
      "2026-12-07",
      "2026-12-09",
      "2026-12-11",
      "2026-12-14",
      "2026-12-16",
      "2026-12-18",
      "2026-12-21",
      "2026-12-23",
      "2026-12-25",
      "2026-12-28",
      "2026-12-30",
    ]);
    expect(occs[0]).toEqual({
      date: "2026-12-02",
      startMinutes: 7 * 60 + 15,
      durationMinutes: 30,
      title: "Weekly Market Briefing",
      roomSlug: "club",
      roomLabel: "Booker Stock Club",
      kind: "series",
    });
  });

  it("removes cancelled dates and includes extra one-off webinars with their notes", () => {
    const dates: WebinarDateRecord[] = [
      {
        id: "cancel-1",
        series_id: SERIES_A,
        room_slug: "club",
        kind: "cancelled",
        on_date: "2026-12-09",
        start_time: null,
        duration_minutes: null,
        title: null,
        note: "Travel day",
      },
      {
        id: "extra-1",
        series_id: null,
        room_slug: "club",
        kind: "extra",
        on_date: "2026-12-08",
        start_time: "14:00:00",
        duration_minutes: 45,
        title: "Special Market Q&A",
        note: "Open Q&A session",
      },
      {
        id: "extra-2",
        series_id: null,
        room_slug: "club",
        kind: "extra",
        on_date: "2026-12-10",
        start_time: "10:00:00",
        duration_minutes: 60,
        title: "Year-End Review",
        note: null,
      },
    ];

    const occs = listOccurrencesInRange({
      series: [makeSeries({ weekdays: [1, 3, 5], starts_on: "2026-12-01" })],
      dates,
      fromDate: "2026-12-07",
      toDate: "2026-12-11",
      roomLabels: { club: "Booker Stock Club" },
    });

    expect(occs.map((o) => `${o.date} ${o.kind} ${o.title}`)).toEqual([
      "2026-12-07 series Weekly Market Briefing",
      "2026-12-08 extra Special Market Q&A",
      "2026-12-10 extra Year-End Review",
      "2026-12-11 series Weekly Market Briefing",
    ]);

    // Cancelled Wednesday 2026-12-09 is absent.
    expect(occs.some((o) => o.date === "2026-12-09")).toBe(false);

    // Extra with note carries note; extra without note omits it.
    const qa = occs.find((o) => o.title === "Special Market Q&A");
    expect(qa).toEqual({
      date: "2026-12-08",
      startMinutes: 14 * 60,
      durationMinutes: 45,
      title: "Special Market Q&A",
      roomSlug: "club",
      roomLabel: "Booker Stock Club",
      kind: "extra",
      note: "Open Q&A session",
    });

    const review = occs.find((o) => o.title === "Year-End Review");
    expect(review?.note).toBeUndefined();
    expect("note" in (review ?? {})).toBe(false);
  });

  it("respects ends_on and omits paused series", () => {
    const activeEnded = makeSeries({
      id: SERIES_A,
      weekdays: [1, 3, 5],
      starts_on: "2026-12-01",
      ends_on: "2026-12-09",
      active: true,
    });
    const paused = makeSeries({
      id: SERIES_B,
      room_slug: "main",
      title: "Paused Webinar",
      weekdays: [2, 4],
      starts_on: "2026-12-01",
      ends_on: null,
      active: false,
    });

    const occs = listOccurrencesInRange({
      series: [activeEnded, paused],
      dates: [],
      fromDate: "2026-12-01",
      toDate: "2026-12-31",
      roomLabels: { club: "Booker Stock Club", main: "LB" },
    });

    expect(occs.map((o) => o.date)).toEqual([
      "2026-12-02",
      "2026-12-04",
      "2026-12-07",
      "2026-12-09",
    ]);
    expect(occs.every((o) => o.title !== "Paused Webinar")).toBe(true);
  });

  it("keeps 7:15 AM Central wall-clock time across both March spring-forward and November fall-back DST changes", () => {
    const series = makeSeries({
      weekdays: [1, 2, 3, 4, 5, 6, 7],
      start_time: "07:15:00",
      starts_on: "2026-01-01",
      timezone: "America/Chicago",
    });

    // 2026 US DST spring-forward is Sunday March 8, 2026.
    const spring = listOccurrencesInRange({
      series: [series],
      dates: [],
      fromDate: "2026-03-06",
      toDate: "2026-03-10",
    });
    expect(spring.map((o) => o.date)).toEqual([
      "2026-03-06",
      "2026-03-07",
      "2026-03-08",
      "2026-03-09",
      "2026-03-10",
    ]);
    expect(spring.every((o) => o.startMinutes === 7 * 60 + 15)).toBe(true);

    // 2026 US DST fall-back is Sunday November 1, 2026.
    const fall = listOccurrencesInRange({
      series: [series],
      dates: [],
      fromDate: "2026-10-30",
      toDate: "2026-11-03",
    });
    expect(fall.map((o) => o.date)).toEqual([
      "2026-10-30",
      "2026-10-31",
      "2026-11-01",
      "2026-11-02",
      "2026-11-03",
    ]);
    expect(fall.every((o) => o.startMinutes === 7 * 60 + 15)).toBe(true);
  });

  it("enforces the default 400 occurrence cap in chronological order", () => {
    // 5 daily series over 100 days = 500 raw occurrences -> capped at 400.
    const seriesList: WebinarSeriesRecord[] = Array.from({ length: 5 }, (_, i) =>
      makeSeries({
        id: `00000000-0000-4000-8000-00000000000${i + 1}`,
        title: `Daily Session ${i + 1}`,
        weekdays: [1, 2, 3, 4, 5, 6, 7],
        start_time: `${String(8 + i).padStart(2, "0")}:00:00`,
        starts_on: "2026-01-01",
      }),
    );

    const occs = listOccurrencesInRange({
      series: seriesList,
      dates: [],
      fromDate: "2026-01-01",
      toDate: "2026-04-10",
    });

    expect(occs).toHaveLength(MAX_CALENDAR_OCCURRENCES);
    expect(occs[0].date).toBe("2026-01-01");
    expect(occs[0].startMinutes).toBe(8 * 60);
    // 400 occurrences / 5 per day = 80 days (Jan 1 + 79 days = Mar 21).
    expect(occs[399].date).toBe("2026-03-21");
    expect(occs[399].startMinutes).toBe(12 * 60);
  });

  it("filters both series and extras strictly to allowedRooms", () => {
    const clubSeries = makeSeries({ id: SERIES_A, room_slug: "club", title: "Club Call", weekdays: [1] });
    const ssSeries = makeSeries({
      id: SERIES_C,
      room_slug: "shortscout",
      title: "Secret Mastermind",
      weekdays: [1],
    });
    const dates: WebinarDateRecord[] = [
      {
        id: "extra-ss",
        series_id: null,
        room_slug: "shortscout",
        kind: "extra",
        on_date: "2026-12-08",
        start_time: "15:00:00",
        duration_minutes: 30,
        title: "Secret Extra",
        note: "Members only",
      },
      {
        id: "extra-club",
        series_id: null,
        room_slug: "club",
        kind: "extra",
        on_date: "2026-12-08",
        start_time: "14:00:00",
        duration_minutes: 30,
        title: "Club Extra",
        note: null,
      },
    ];

    const occs = listOccurrencesInRange({
      series: [clubSeries, ssSeries],
      dates,
      fromDate: "2026-12-07",
      toDate: "2026-12-13",
      allowedRooms: ["club"],
      roomLabels: { club: "Booker Stock Club", shortscout: "SS" },
    });

    expect(occs.every((o) => o.roomSlug === "club")).toBe(true);
    expect(occs.map((o) => o.title)).toEqual(["Club Call", "Club Extra"]);
  });

  it("computes centralCalendarWindow starting on the 1st of the current Central month through 3 months ahead", () => {
    // 2026-12-02T16:21:00Z = 2026-12-02 10:21 AM CST (America/Chicago)
    const win = centralCalendarWindow(new Date("2026-12-02T16:21:00Z"));
    expect(win.todayCentral).toBe("2026-12-02");
    expect(win.nowMinutesCentral).toBe(10 * 60 + 21);
    expect(win.fromDate).toBe("2026-12-01");
    // Feb 28, 2027 is a Sunday, so no trailing March days needed.
    expect(win.toDate).toBe("2027-02-28");
  });
});

describe("buildMonthGrid and calendar formatters", () => {
  it("builds a 4-row Monday-first grid for a 28-day month starting on Monday (Feb 2027)", () => {
    const grid = buildMonthGrid(2027, 2);
    expect(grid.label).toBe("February 2027");
    expect(grid.weeks).toHaveLength(4);
    expect(grid.weeks.every((w) => w.length === 7)).toBe(true);
    expect(grid.weeks[0][0]).toMatchObject({ date: "2027-02-01", weekday: 1, inCurrentMonth: true });
    expect(grid.weeks[3][6]).toMatchObject({
      date: "2027-02-28",
      weekday: 7,
      isWeekend: true,
      inCurrentMonth: true,
    });
  });

  it("handles leading and trailing days for 30-day and 31-day months", () => {
    // April 2026: 30 days, Apr 1 is Wednesday (2 leading days: Mar 30, 31; 3 trailing: May 1..3) -> 5 rows.
    const apr = buildMonthGrid(2026, 4);
    expect(apr.label).toBe("April 2026");
    expect(apr.weeks).toHaveLength(5);
    expect(apr.weeks[0][0]).toMatchObject({ date: "2026-03-30", inCurrentMonth: false, weekday: 1 });
    expect(apr.weeks[0][2]).toMatchObject({ date: "2026-04-01", inCurrentMonth: true, weekday: 3 });
    expect(apr.weeks[4][6]).toMatchObject({ date: "2026-05-03", inCurrentMonth: false, weekday: 7 });

    // December 2026: 31 days, Dec 1 is Tuesday (1 leading: Nov 30; 3 trailing: Jan 1..3 2027) -> 5 rows.
    const dec = buildMonthGrid(2026, 12);
    expect(dec.label).toBe("December 2026");
    expect(dec.weeks).toHaveLength(5);
    expect(dec.weeks[0][0]).toMatchObject({ date: "2026-11-30", inCurrentMonth: false, weekday: 1 });
    expect(dec.weeks[0][1]).toMatchObject({ date: "2026-12-01", inCurrentMonth: true, weekday: 2 });
    expect(dec.weeks[4][6]).toMatchObject({ date: "2027-01-03", inCurrentMonth: false, weekday: 7 });
  });

  it("builds a 6-row grid when a month spans six Monday-first weeks (Aug 2026 & Nov 2026)", () => {
    // August 2026: Aug 1 is Saturday -> 5 leading + 31 days = 36 -> 6 trailing -> 42 cells (6 rows).
    const aug = buildMonthGrid(2026, 8);
    expect(aug.weeks).toHaveLength(6);
    expect(aug.weeks[0][0]).toMatchObject({ date: "2026-07-27", inCurrentMonth: false });
    expect(aug.weeks[0][5]).toMatchObject({ date: "2026-08-01", inCurrentMonth: true, isWeekend: true });
    expect(aug.weeks[5][0]).toMatchObject({ date: "2026-08-31", inCurrentMonth: true, weekday: 1 });
    expect(aug.weeks[5][6]).toMatchObject({ date: "2026-09-06", inCurrentMonth: false, weekday: 7 });

    // November 2026: Nov 1 is Sunday -> 6 leading + 30 days = 36 -> 6 trailing -> 6 rows.
    const nov = buildMonthGrid(2026, 11);
    expect(nov.weeks).toHaveLength(6);
    expect(nov.weeks[0][6]).toMatchObject({ date: "2026-11-01", inCurrentMonth: true, weekday: 7 });
    expect(nov.weeks[5][0]).toMatchObject({ date: "2026-11-30", inCurrentMonth: true, weekday: 1 });
  });

  it("handles leap year February (29 days in 2028)", () => {
    const feb28 = buildMonthGrid(2028, 2);
    const inMonth = feb28.weeks.flat().filter((d) => d.inCurrentMonth);
    expect(inMonth).toHaveLength(29);
    expect(inMonth[28].date).toBe("2028-02-29");
  });

  it("shifts months across year boundaries cleanly", () => {
    expect(shiftMonth(2026, 12, 1)).toEqual({ year: 2027, month: 1 });
    expect(shiftMonth(2026, 12, 2)).toEqual({ year: 2027, month: 2 });
    expect(shiftMonth(2027, 1, -1)).toEqual({ year: 2026, month: 12 });
  });

  it("formats chip times, popover ranges, dates, ARIA labels, and agenda headings", () => {
    expect(formatShortChipTime(7 * 60 + 15)).toBe("7:15a");
    expect(formatShortChipTime(10 * 60)).toBe("10a");
    expect(formatShortChipTime(12 * 60)).toBe("12p");
    expect(formatShortChipTime(14 * 60)).toBe("2p");
    expect(formatShortChipTime(0)).toBe("12a");

    expect(formatTimeRangeCentral(7 * 60 + 15, 30)).toBe("7:15 to 7:45 AM Central time");
    expect(formatTimeRangeCentral(11 * 60 + 30, 60)).toBe("11:30 AM to 12:30 PM Central time");

    expect(formatPopoverDate("2026-12-09", 2026)).toBe("Wednesday, December 9");
    expect(formatPopoverDate("2027-01-06", 2026)).toBe("Wednesday, January 6, 2027");

    expect(
      formatChipAriaLabel({
        title: "Booker Mastermind Live Trading Webinar",
        date: "2026-12-09",
        startMinutes: 7 * 60 + 15,
        kind: "series",
      }),
    ).toBe("Booker Mastermind Live Trading Webinar, Wednesday December 9, 7:15 AM Central");

    expect(
      formatChipAriaLabel({
        title: "Special Market Q&A",
        date: "2026-12-08",
        startMinutes: 14 * 60,
        kind: "extra",
      }),
    ).toBe("Special Market Q&A, Tuesday December 8, 2:00 PM Central, one-time");

    expect(formatAgendaDayHeading("2026-12-02", "2026-12-02")).toBe("Today · Wed, Dec 2");
    expect(formatAgendaDayHeading("2026-12-03", "2026-12-02")).toBe("Tomorrow · Thu, Dec 3");
    expect(formatAgendaDayHeading("2026-12-04", "2026-12-02")).toBe("Fri, Dec 4");
  });
});
