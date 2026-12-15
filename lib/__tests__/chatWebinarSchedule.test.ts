import { describe, expect, it, vi } from "vitest";
import { isStageRoom, STAGE_ROOMS } from "@/lib/chatStageLive";
import {
  WEBINAR_ROOM_SLUGS,
  WEBINAR_SCHEDULE,
  buildGoLiveWebinars,
  chicagoDateKey,
  chicagoWeekday,
  orderedWebinars,
  resolveGoLiveWebinars,
  webinarGoLiveHref,
  webinarGoesLiveInStudio,
  webinarHostHref,
  webinarRunsToday,
  webinarStatusMark,
  webinarWhenLabel,
} from "@/lib/chatWebinarSchedule";
import { loadGoLiveScheduleData, loadGoLiveWebinars } from "@/lib/chatWebinarScheduleServer";
import type { WebinarDateRecord, WebinarSeriesRecord } from "@/lib/webinarCalendar/ics";

// Fixed midday Central timestamps (18:00 UTC = 12:00 PM CST) for one full week:
// 2026-11-29 is Sunday through 2026-12-05 Saturday.
const DAY = {
  Sun: Date.parse("2026-11-29T18:00:00Z"),
  Mon: Date.parse("2026-11-30T18:00:00Z"),
  Tue: Date.parse("2026-12-01T18:00:00Z"),
  Wed: Date.parse("2026-12-02T18:00:00Z"),
  Thu: Date.parse("2026-12-03T18:00:00Z"),
  Fri: Date.parse("2026-12-04T18:00:00Z"),
  Sat: Date.parse("2026-12-05T18:00:00Z"),
} as const;

function makeSeries(overrides: Partial<WebinarSeriesRecord> = {}): WebinarSeriesRecord {
  return {
    id: "series-1",
    room_slug: "main",
    title: "Longboard AI Webinar",
    weekdays: [1, 3, 4],
    start_time: "10:00:00",
    duration_minutes: 60,
    timezone: "America/Chicago",
    starts_on: "2026-01-01",
    ends_on: null,
    active: true,
    updated_at: "2026-11-01T00:00:00Z",
    ...overrides,
  };
}

function makeDate(overrides: Partial<WebinarDateRecord> = {}): WebinarDateRecord {
  return {
    id: "date-1",
    series_id: null,
    room_slug: "main",
    kind: "extra",
    on_date: "2026-12-15",
    start_time: "09:30:00",
    duration_minutes: 60,
    title: "Longboard AI Webinar",
    note: null,
    ...overrides,
  };
}

describe("chatWebinarSchedule (#563)", () => {
  it("lists the five fallback webinars (including Longboard) and every slug is a stage room", () => {
    expect(WEBINAR_SCHEDULE).toHaveLength(5);
    expect(WEBINAR_ROOM_SLUGS).toEqual([
      "club",
      "shortscout",
      "rockwell",
      "ic-webinar",
      "main",
    ]);
    const thu = WEBINAR_SCHEDULE.find((item) => item.slug === "ic-webinar");
    expect(thu).toEqual({
      name: "IC Short Sellers Webinar",
      slug: "ic-webinar",
      days: [4],
      time: "7:15 AM",
      minutes: 7 * 60 + 15,
    });
    const main = WEBINAR_SCHEDULE.find((item) => item.slug === "main");
    expect(main).toEqual({
      name: "Longboard AI Webinar",
      slug: "main",
      days: [1, 3, 4],
      time: "10:00 AM",
      minutes: 10 * 60,
    });
    expect(WEBINAR_ROOM_SLUGS).not.toContain("public-webinar");
    expect(WEBINAR_ROOM_SLUGS).not.toContain("ic-chat");
    for (const item of WEBINAR_SCHEDULE) {
      expect(isStageRoom(item.slug)).toBe(true);
      expect(STAGE_ROOMS).toContain(item.slug);
      expect(webinarHostHref(item.slug)).toBe(`/chat?room=${item.slug}&stage=1`);
    }
  });

  it("orders webinars for every weekday: today first in time order, then upcoming days starting tomorrow", () => {
    const slugsAt = (now: number) => orderedWebinars(now).map((item) => item.slug);
    expect(slugsAt(DAY.Sun)).toEqual(["club", "shortscout", "main", "rockwell", "ic-webinar"]);
    expect(slugsAt(DAY.Mon)).toEqual(["club", "shortscout", "main", "rockwell", "ic-webinar"]);
    expect(slugsAt(DAY.Tue)).toEqual(["shortscout", "rockwell", "main", "ic-webinar", "club"]);
    expect(slugsAt(DAY.Wed)).toEqual(["shortscout", "main", "ic-webinar", "club", "rockwell"]);
    expect(slugsAt(DAY.Thu)).toEqual(["ic-webinar", "main", "club", "shortscout", "rockwell"]);
    expect(slugsAt(DAY.Fri)).toEqual(["club", "shortscout", "main", "rockwell", "ic-webinar"]);
    expect(slugsAt(DAY.Sat)).toEqual(["club", "shortscout", "main", "rockwell", "ic-webinar"]);
  });

  it("follows America/Chicago across UTC midnight in both standard time (CST) and daylight time (CDT)", () => {
    // 2026-12-01 03:00 UTC is Monday Nov 30 9:00 PM CST (still Monday in Chicago).
    const monLateCst = Date.parse("2026-12-01T03:00:00Z");
    expect(chicagoWeekday(monLateCst)).toBe(1);
    expect(chicagoDateKey(monLateCst)).toBe("2026-11-30");
    expect(orderedWebinars(monLateCst).slice(0, 3).map((w) => w.slug)).toEqual(["club", "shortscout", "main"]);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[0], monLateCst)).toBe(true);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[2], monLateCst)).toBe(false);

    // 2026-12-01 06:00 UTC is Tuesday Dec 1 12:00 AM CST (now Tuesday in Chicago).
    const tueStartCst = Date.parse("2026-12-01T06:00:00Z");
    expect(chicagoWeekday(tueStartCst)).toBe(2);
    expect(chicagoDateKey(tueStartCst)).toBe("2026-12-01");
    expect(orderedWebinars(tueStartCst).slice(0, 2).map((w) => w.slug)).toEqual(["shortscout", "rockwell"]);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[0], tueStartCst)).toBe(false);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[2], tueStartCst)).toBe(true);

    // 2026-07-01 04:30 UTC is Tuesday June 30 11:30 PM CDT; 05:30 UTC is Wednesday July 1 12:30 AM CDT.
    const tueLateCdt = Date.parse("2026-07-01T04:30:00Z");
    const wedStartCdt = Date.parse("2026-07-01T05:30:00Z");
    expect(chicagoWeekday(tueLateCdt)).toBe(2);
    expect(chicagoDateKey(tueLateCdt)).toBe("2026-06-30");
    expect(chicagoWeekday(wedStartCdt)).toBe(3);
    expect(chicagoDateKey(wedStartCdt)).toBe("2026-07-01");
  });

  it("formats short Central-time labels, marking today's rows Today and leaving undated rows blank", () => {
    const bySlug = Object.fromEntries(WEBINAR_SCHEDULE.map((item) => [item.slug, item]));

    // On Monday: club, shortscout, and main run today.
    expect(webinarWhenLabel(bySlug.club, DAY.Mon)).toBe("Today 7:00 AM");
    expect(webinarWhenLabel(bySlug.shortscout, DAY.Mon)).toBe("Today 7:15 AM");
    expect(webinarWhenLabel(bySlug.main, DAY.Mon)).toBe("Today 10:00 AM");
    expect(webinarWhenLabel(bySlug.rockwell, DAY.Mon)).toBe("Tue 10:00 AM");
    expect(webinarWhenLabel(bySlug["ic-webinar"], DAY.Mon)).toBe("Thu 7:15 AM");

    // On Thursday: ic-webinar and main run today; multi-day shortscout shows Mon-Wed.
    expect(webinarWhenLabel(bySlug.club, DAY.Thu)).toBe("Mon 7:00 AM");
    expect(webinarWhenLabel(bySlug.shortscout, DAY.Thu)).toBe("Mon\u2013Wed 7:15 AM");
    expect(webinarWhenLabel(bySlug.rockwell, DAY.Thu)).toBe("Tue 10:00 AM");
    expect(webinarWhenLabel(bySlug["ic-webinar"], DAY.Thu)).toBe("Today 7:15 AM");
    expect(webinarWhenLabel(bySlug.main, DAY.Thu)).toBe("Today 10:00 AM");
    // On Tuesday: main is not running today.
    expect(webinarWhenLabel(bySlug.main, DAY.Tue)).toBe("Mon, Wed, Thu 10:00 AM");
    // Undated items still render blank.
    expect(webinarWhenLabel({ name: "Ad hoc", slug: "ic-chat", days: [], time: "", minutes: null }, DAY.Mon)).toBe("");
  });

  it("maps stage states to status marks and returns null while unknown", () => {
    expect(webinarStatusMark("live")).toEqual({ kind: "live", label: "Live" });
    expect(webinarStatusMark("waiting")).toEqual({ kind: "ready", label: "Ready" });
    expect(webinarStatusMark("off")).toEqual({ kind: "setup", label: "Needs stream key" });
    expect(webinarStatusMark(undefined)).toBeNull();
  });

  it("points webinarGoLiveHref at Studio only when studio is enabled for a stage room, keeping webinarHostHref unchanged", () => {
    for (const item of WEBINAR_SCHEDULE) {
      expect(webinarHostHref(item.slug)).toBe(`/chat?room=${item.slug}&stage=1`);
      expect(webinarGoLiveHref(item.slug, { studio: true })).toBe(`/chat/studio?room=${item.slug}`);
      expect(webinarGoLiveHref(item.slug, { studio: false })).toBe(`/chat?room=${item.slug}&stage=1`);
      expect(webinarGoLiveHref(item.slug)).toBe(`/chat?room=${item.slug}&stage=1`);
    }
    // Non-studio rooms never produce a /chat/studio link even if studio: true is passed.
    expect(webinarGoLiveHref("gainers", { studio: true })).toBe("/chat?room=gainers&stage=1");
    expect(webinarGoLiveHref("whats-new", { studio: true })).toBe("/chat?room=whats-new&stage=1");
  });
});

describe("webinarGoesLiveInStudio", () => {
  const rooms = ["club", "shortscout", "main"] as const;
  it("opens the Studio only for the owner in a room whose members can watch it", () => {
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: true, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(true);
    expect(webinarGoesLiveInStudio("club", { studioHost: true, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(false);
    expect(webinarGoesLiveInStudio("main", { studioHost: true, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(false);
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: true, allowedRooms: rooms })).toBe(false);
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: false, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(false);
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: true, allowedRooms: ["club"], studioMemberRooms: ["shortscout"] })).toBe(false);
  });
});

describe("buildGoLiveWebinars (real database schedule)", () => {
  const baseSeries: WebinarSeriesRecord[] = [
    makeSeries({ id: "s-club", room_slug: "club", title: "Booker Stock Club Live", weekdays: [1], start_time: "07:00:00" }),
    makeSeries({ id: "s-ss", room_slug: "shortscout", title: "Mastermind Live Trading", weekdays: [1, 2, 3], start_time: "07:15:00" }),
    makeSeries({ id: "s-main", room_slug: "main", title: "Longboard AI Webinar", weekdays: [1, 3, 4], start_time: "10:00:00" }),
    makeSeries({ id: "s-rw", room_slug: "rockwell", title: "Rockwell Team Meeting", weekdays: [2], start_time: "10:00:00" }),
    makeSeries({ id: "s-ic", room_slug: "ic-webinar", title: "IC Short Sellers Webinar", weekdays: [4], start_time: "07:15:00" }),
  ];

  it("includes Longboard and orders today's webinars first by Central time, then upcoming days", () => {
    const monRows = buildGoLiveWebinars(baseSeries, [], DAY.Mon);
    expect(monRows.map((r) => ({ slug: r.slug, name: r.name, when: r.when, today: r.today }))).toEqual([
      { slug: "club", name: "Booker Stock Club Live", when: "Today 7:00 AM", today: true },
      { slug: "shortscout", name: "Mastermind Live Trading", when: "Today 7:15 AM", today: true },
      { slug: "main", name: "Longboard AI Webinar", when: "Today 10:00 AM", today: true },
      { slug: "rockwell", name: "Rockwell Team Meeting", when: "Tue 10:00 AM", today: false },
      { slug: "ic-webinar", name: "IC Short Sellers Webinar", when: "Thu 7:15 AM", today: false },
    ]);
  });

  it("lets a one-off extra date today override the usual schedule (off-day or same-day time change)", () => {
    // Tuesday Dec 15, 2026 at 9:33 AM CST: Longboard has a one-off at 9:30 AM (usual series is Mon/Wed/Thu 10:00 AM).
    const tueDec15 = Date.parse("2026-12-15T15:33:00Z");
    const extraToday = makeDate({
      id: "d-main-today",
      room_slug: "main",
      kind: "extra",
      on_date: "2026-12-15",
      start_time: "09:30:00",
      title: "Longboard AI Webinar",
    });
    const rows = buildGoLiveWebinars(baseSeries, [extraToday], tueDec15);
    expect(rows.slice(0, 3).map((r) => ({ slug: r.slug, when: r.when, today: r.today }))).toEqual([
      { slug: "shortscout", when: "Today 7:15 AM", today: true },
      { slug: "main", when: "Today 9:30 AM", today: true },
      { slug: "rockwell", when: "Today 10:00 AM", today: true },
    ]);

    // Same-day one-off on a regular day (even if later than the usual 10:00 AM and not cancelled) overrides the usual time.
    const monOverride = makeDate({
      id: "d-main-mon",
      room_slug: "main",
      kind: "extra",
      on_date: "2026-11-30",
      start_time: "11:30:00",
      title: "Longboard Special Session",
    });
    const monRows = buildGoLiveWebinars(baseSeries, [monOverride], DAY.Mon);
    const mainRow = monRows.find((r) => r.slug === "main");
    expect(mainRow).toMatchObject({
      slug: "main",
      name: "Longboard Special Session",
      when: "Today 11:30 AM",
      today: true,
      nextDate: "2026-11-30",
    });
  });

  it("moves a cancelled date today to the next real occurrence", () => {
    const cancelledMainMon = makeDate({
      id: "d-cancel-main",
      series_id: "s-main",
      room_slug: "main",
      kind: "cancelled",
      on_date: "2026-11-30",
      start_time: null,
      duration_minutes: null,
      title: null,
    });
    const cancelledClubMon = makeDate({
      id: "d-cancel-club",
      series_id: "s-club",
      room_slug: "club",
      kind: "cancelled",
      on_date: "2026-11-30",
      start_time: null,
      duration_minutes: null,
      title: null,
    });

    const rows = buildGoLiveWebinars(baseSeries, [cancelledMainMon, cancelledClubMon], DAY.Mon);
    expect(rows.map((r) => ({ slug: r.slug, when: r.when, today: r.today, nextDate: r.nextDate }))).toEqual([
      { slug: "shortscout", when: "Today 7:15 AM", today: true, nextDate: "2026-11-30" },
      { slug: "rockwell", when: "Tue 10:00 AM", today: false, nextDate: "2026-12-01" },
      { slug: "main", when: "Wed 10:00 AM", today: false, nextDate: "2026-12-02" },
      { slug: "ic-webinar", when: "Thu 7:15 AM", today: false, nextDate: "2026-12-03" },
      { slug: "club", when: "Dec 7, 7:00 AM", today: false, nextDate: "2026-12-07" },
    ]);
  });

  it("collapses a room with two active series into one row using the nearest time", () => {
    const twoSeries: WebinarSeriesRecord[] = [
      makeSeries({ id: "s-main-late", room_slug: "main", title: "Longboard AI Webinar", weekdays: [1, 3], start_time: "10:00:00" }),
      makeSeries({ id: "s-main-early", room_slug: "main", title: "Longboard Open Bell", weekdays: [1], start_time: "08:30:00" }),
    ];

    // On Monday: both run today, so the earlier 8:30 AM series wins.
    const monRows = buildGoLiveWebinars(twoSeries, [], DAY.Mon);
    expect(monRows).toHaveLength(1);
    expect(monRows[0]).toMatchObject({
      slug: "main",
      name: "Longboard Open Bell",
      when: "Today 8:30 AM",
      today: true,
      nextDate: "2026-11-30",
    });

    // On Tuesday: Wednesday 10:00 AM is closer than next Monday 8:30 AM.
    const tueRows = buildGoLiveWebinars(twoSeries, [], DAY.Tue);
    expect(tueRows).toHaveLength(1);
    expect(tueRows[0]).toMatchObject({
      slug: "main",
      name: "Longboard AI Webinar",
      when: "Wed 10:00 AM",
      today: false,
      nextDate: "2026-12-02",
    });
  });

  it("leaves out inactive series and ended series", () => {
    const mixed: WebinarSeriesRecord[] = [
      makeSeries({ id: "s-active", room_slug: "main", title: "Longboard AI Webinar", weekdays: [1], start_time: "10:00:00", active: true }),
      makeSeries({ id: "s-inactive", room_slug: "club", title: "Paused Club", weekdays: [1], start_time: "07:00:00", active: false }),
      makeSeries({
        id: "s-ended-past",
        room_slug: "rockwell",
        title: "Ended Rockwell",
        weekdays: [2],
        start_time: "10:00:00",
        starts_on: "2026-01-01",
        ends_on: "2026-11-29",
        active: true,
      }),
      makeSeries({
        id: "s-ended-no-match",
        room_slug: "shortscout",
        title: "Ends Today Wrong Weekday",
        weekdays: [2],
        start_time: "07:15:00",
        starts_on: "2026-01-01",
        ends_on: "2026-11-30",
        active: true,
      }),
    ];

    const rows = buildGoLiveWebinars(mixed, [], DAY.Mon);
    expect(rows.map((r) => r.slug)).toEqual(["main"]);
  });

  it("includes extra-only rooms when the extra date is today or later this week, and omits past or far-future extras", () => {
    const extras: WebinarDateRecord[] = [
      makeDate({ id: "e-past", room_slug: "club", on_date: "2026-11-29", start_time: "07:00:00", title: "Yesterday Club" }),
      makeDate({ id: "e-week", room_slug: "public-webinar", on_date: "2026-12-03", start_time: "14:00:00", title: "Special Public Webinar" }),
      makeDate({ id: "e-far", room_slug: "rockwell", on_date: "2026-12-07", start_time: "10:00:00", title: "Next Week Rockwell" }),
    ];

    const rows = buildGoLiveWebinars([], extras, DAY.Mon);
    expect(rows.map((r) => ({ slug: r.slug, name: r.name, when: r.when, today: r.today }))).toEqual([
      { slug: "public-webinar", name: "Special Public Webinar", when: "Thu 2:00 PM", today: false },
    ]);
  });

  it("keeps America/Chicago math DST-safe across spring forward, fall back, and non-Central series", () => {
    // Spring forward day in America/Chicago: Sunday 2026-03-08 (clocks jump 2:00 AM -> 3:00 AM CDT).
    const springMorning = Date.parse("2026-03-08T14:00:00Z"); // 9:00 AM CDT
    const easternSeries = makeSeries({
      id: "s-et",
      room_slug: "main",
      title: "Eastern Morning Show",
      weekdays: [7],
      start_time: "10:00:00",
      timezone: "America/New_York",
    });
    const springRows = buildGoLiveWebinars([easternSeries], [], springMorning);
    expect(springRows[0]).toMatchObject({
      slug: "main",
      when: "Today 9:00 AM",
      today: true,
      nextDate: "2026-03-08",
    });

    // Fall back day in America/Chicago: Sunday 2026-11-01 (clocks fall back 2:00 AM -> 1:00 AM CST).
    const fallLate = Date.parse("2026-11-02T04:30:00Z"); // 10:30 PM CST on Sunday Nov 1
    const fallRows = buildGoLiveWebinars([easternSeries], [], fallLate);
    expect(fallRows[0]).toMatchObject({
      slug: "main",
      when: "Today 9:00 AM",
      today: true,
      nextDate: "2026-11-01",
    });
  });
});

describe("loadGoLiveWebinars fallback", () => {
  it("falls back to WEBINAR_SCHEDULE (including Longboard) when the database loader throws", async () => {
    const throwingLoader = async () => {
      throw new Error("database unavailable");
    };
    expect(await loadGoLiveScheduleData(throwingLoader, DAY.Mon)).toBeNull();

    const rows = await loadGoLiveWebinars(DAY.Mon, throwingLoader);
    expect(rows.map((r) => r.slug)).toEqual(["club", "shortscout", "main", "rockwell", "ic-webinar"]);
    expect(rows.find((r) => r.slug === "main")).toMatchObject({
      name: "Longboard AI Webinar",
      when: "Today 10:00 AM",
      today: true,
    });
  });

  it("falls back to WEBINAR_SCHEDULE when the database loader returns ok: false", async () => {
    const failedLoader = async () => ({ ok: false as const });
    expect(await loadGoLiveScheduleData(failedLoader, DAY.Tue)).toBeNull();

    const rows = await loadGoLiveWebinars(DAY.Tue, failedLoader);
    expect(rows.map((r) => r.slug)).toEqual(["shortscout", "rockwell", "main", "ic-webinar", "club"]);
    expect(resolveGoLiveWebinars(undefined, DAY.Tue).map((r) => r.slug)).toEqual(rows.map((r) => r.slug));
  });

  it("uses the real schedule when the loader succeeds, trimming historical dates and inactive series", async () => {
    const okLoader = async () => ({
      ok: true as const,
      data: {
        series: [
          makeSeries({ id: "s-main", room_slug: "main", title: "Longboard AI Webinar", weekdays: [1, 3, 4], start_time: "10:00:00" }),
          makeSeries({ id: "s-old", room_slug: "club", title: "Inactive", weekdays: [1], start_time: "07:00:00", active: false }),
        ],
        dates: [
          makeDate({ id: "d-ancient", room_slug: "rockwell", on_date: "2026-01-10", start_time: "10:00:00", title: "Old Extra" }),
          makeDate({ id: "d-today", room_slug: "main", on_date: "2026-12-01", start_time: "09:30:00", title: "Longboard One-Off" }),
        ],
      },
    });

    const data = await loadGoLiveScheduleData(okLoader, DAY.Tue);
    expect(data).not.toBeNull();
    expect(data!.series).toHaveLength(1);
    expect(data!.dates).toHaveLength(1);

    const rows = await loadGoLiveWebinars(DAY.Tue, okLoader);
    expect(rows).toEqual([
      {
        slug: "main",
        name: "Longboard One-Off",
        when: "Today 9:30 AM",
        today: true,
        nextDate: "2026-12-01",
        minutes: 9 * 60 + 30,
      },
    ]);
  });

  it("falls back to WEBINAR_SCHEDULE when the database schedule gives no row (empty or all paused)", async () => {
    const emptyLoader = async () => ({ ok: true as const, data: { series: [], dates: [] } });
    const rows = await loadGoLiveWebinars(DAY.Mon, emptyLoader);
    expect(rows.map((r) => r.slug)).toEqual(["club", "shortscout", "main", "rockwell", "ic-webinar"]);

    const paused = [makeSeries({ id: "s-paused", room_slug: "main", title: "Paused", weekdays: [1], start_time: "10:00:00", active: false })];
    expect(resolveGoLiveWebinars({ series: paused, dates: [] }, DAY.Mon).map((r) => r.slug)).toContain("main");
    expect(resolveGoLiveWebinars({ series: paused, dates: [] }, DAY.Mon)).toHaveLength(5);
  });

  it("treats a database read that hangs as failed, so the chat page does not wait on it", async () => {
    vi.useFakeTimers();
    try {
      const hangingLoader = () => new Promise<never>(() => undefined);
      const pending = loadGoLiveScheduleData(hangingLoader, DAY.Mon);
      await vi.advanceTimersByTimeAsync(3_000);
      expect(await pending).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});
