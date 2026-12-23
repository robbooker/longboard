import { describe, expect, it, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
import {
  escapeIcsText,
  foldIcsLine,
  formatOccurrenceCentral,
  formatSeriesSchedulePlain,
  generateRoomIcs,
  listNextOccurrences,
  localWallTimeToUtc,
  roomCalendarDisplayName,
  roomCalendarLinks,
  utcToLocalParts,
  type WebinarDateRecord,
  type WebinarSeriesRecord,
} from "@/lib/webinarCalendar/ics";

const mocks = vi.hoisted(() => ({
  loadRoom: vi.fn(),
}));

vi.mock("@/lib/webinarCalendar/load", () => ({
  loadRoomWebinarSchedule: mocks.loadRoom,
}));

import { GET as getCalendarFeed } from "@/app/calendar/[file]/route";

const SERIES_ID = "11111111-1111-4111-8111-111111111111";
const EXTRA_ID = "22222222-2222-4222-8222-222222222222";
const CANCEL_ID = "33333333-3333-4333-8333-333333333333";

function makeSeries(overrides: Partial<WebinarSeriesRecord> = {}): WebinarSeriesRecord {
  return {
    id: SERIES_ID,
    room_slug: "shortscout",
    title: "Mastermind Live Trading",
    weekdays: [1, 2, 3],
    start_time: "07:15:00",
    duration_minutes: 30,
    timezone: "America/Chicago",
    starts_on: "2026-12-07", // Monday
    ends_on: null,
    active: true,
    updated_at: "2026-12-01T15:00:00.000Z",
    ...overrides,
  };
}

function unfoldIcs(ics: string): string[] {
  return ics.replace(/\r\n[ \t]/g, "").split("\r\n");
}

describe("webinarCalendar/ics pure generator", () => {
  it("renders the exact expected VEVENT and calendar headers for a weekly Mon/Tue/Wed 7:15 30-min series", () => {
    const now = new Date("2026-12-01T15:30:00Z");
    const series = makeSeries();
    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [series],
      dates: [],
      now,
    });
    expect(ics).not.toBeNull();
    const text = ics!;

    // Every line ends with CRLF; zero bare LF or bare CR.
    expect(text.endsWith("\r\n")).toBe(true);
    expect(text.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);

    const lines = unfoldIcs(text);
    expect(lines).toContain("BEGIN:VCALENDAR");
    expect(lines).toContain("VERSION:2.0");
    expect(lines).toContain("PRODID:-//Rob Booker Chat//Webinar Calendar//EN");
    expect(lines).toContain("CALSCALE:GREGORIAN");
    expect(lines).toContain("METHOD:PUBLISH");
    expect(lines).toContain("X-WR-CALNAME:Mastermind Live Trading");
    expect(lines).toContain("REFRESH-INTERVAL;VALUE=DURATION:PT1H");
    expect(lines).toContain("X-PUBLISHED-TTL:PT1H");

    // VTIMEZONE for America/Chicago with 2nd Sunday in March & 1st Sunday in November.
    expect(lines).toContain("BEGIN:VTIMEZONE");
    expect(lines).toContain("TZID:America/Chicago");
    expect(lines).toContain("RRULE:FREQ=YEARLY;BYMONTH=3;BYDAY=2SU");
    expect(lines).toContain("RRULE:FREQ=YEARLY;BYMONTH=11;BYDAY=1SU");
    expect(lines).toContain("END:VTIMEZONE");

    // Extract VEVENT block and verify exact lines.
    const startIdx = lines.indexOf("BEGIN:VEVENT");
    const endIdx = lines.indexOf("END:VEVENT");
    const vevent = lines.slice(startIdx, endIdx + 1);
    expect(vevent).toEqual([
      "BEGIN:VEVENT",
      `UID:series-${SERIES_ID}@chat.robbooker.com`,
      "DTSTAMP:20261201T153000Z",
      `SEQUENCE:${Math.floor(Date.parse(series.updated_at) / 1000)}`,
      "DTSTART;TZID=America/Chicago:20261207T071500",
      "DTEND;TZID=America/Chicago:20261207T074500",
      "RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE",
      "SUMMARY:Mastermind Live Trading",
      "URL:https://chat.robbooker.com/chat?room=shortscout",
      "DESCRIPTION:Opens in Rob Booker Chat. Sign in to watch.\\nhttps://chat.robbooker.com/chat?room=shortscout",
      "BEGIN:VALARM",
      "TRIGGER:-PT10M",
      "ACTION:DISPLAY",
      "DESCRIPTION:Mastermind Live Trading",
      "END:VALARM",
      "END:VEVENT",
    ]);
  });

  it("advances DTSTART to the first matching weekday when starts_on is not in weekdays", () => {
    // 2026-12-06 is Sunday; weekdays are Mon/Tue/Wed -> first valid instance is Monday 2026-12-07.
    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [makeSeries({ starts_on: "2026-12-06" })],
      dates: [],
      now: new Date("2026-12-01T15:00:00Z"),
    })!;
    const lines = unfoldIcs(ics);
    expect(lines).toContain("DTSTART;TZID=America/Chicago:20261207T071500");
    expect(lines).toContain("DTEND;TZID=America/Chicago:20261207T074500");
  });

  it("keeps 7:15 AM America/Chicago local time across both March and November DST transitions", () => {
    // Spring forward 2026: Sunday March 8 (2nd Sunday of March).
    // Mon/Tue/Wed before = Mar 2, 3, 4 (CST, UTC-6 => 13:15Z).
    // Mon/Tue/Wed after  = Mar 9, 10, 11 (CDT, UTC-5 => 12:15Z).
    const springSeries = makeSeries({ starts_on: "2026-03-01" });
    const springOccs = listNextOccurrences({
      series: [springSeries],
      dates: [],
      now: new Date("2026-03-02T00:00:00Z"),
      count: 6,
    });
    expect(springOccs.map((o) => o.date)).toEqual([
      "2026-03-02",
      "2026-03-03",
      "2026-03-04",
      "2026-03-09",
      "2026-03-10",
      "2026-03-11",
    ]);
    // Pre-DST: 13:15 UTC; Post-DST: 12:15 UTC; ALL are 07:15 America/Chicago.
    expect(springOccs[0].startUtc.toISOString()).toBe("2026-03-02T13:15:00.000Z");
    expect(springOccs[2].startUtc.toISOString()).toBe("2026-03-04T13:15:00.000Z");
    expect(springOccs[3].startUtc.toISOString()).toBe("2026-03-09T12:15:00.000Z");
    expect(springOccs[5].startUtc.toISOString()).toBe("2026-03-11T12:15:00.000Z");
    for (const occ of springOccs) {
      const local = utcToLocalParts(occ.startUtc, "America/Chicago");
      expect([local.hour, local.minute]).toEqual([7, 15]);
    }

    // Fall back 2026: Sunday November 1 (1st Sunday of November).
    // Mon/Tue/Wed before = Oct 26, 27, 28 (CDT, UTC-5 => 12:15Z).
    // Mon/Tue/Wed after  = Nov 2, 3, 4 (CST, UTC-6 => 13:15Z).
    const fallSeries = makeSeries({ starts_on: "2026-10-25" });
    const fallOccs = listNextOccurrences({
      series: [fallSeries],
      dates: [],
      now: new Date("2026-10-26T00:00:00Z"),
      count: 6,
    });
    expect(fallOccs.map((o) => o.date)).toEqual([
      "2026-10-26",
      "2026-10-27",
      "2026-10-28",
      "2026-11-02",
      "2026-11-03",
      "2026-11-04",
    ]);
    expect(fallOccs[0].startUtc.toISOString()).toBe("2026-10-26T12:15:00.000Z");
    expect(fallOccs[2].startUtc.toISOString()).toBe("2026-10-28T12:15:00.000Z");
    expect(fallOccs[3].startUtc.toISOString()).toBe("2026-11-02T13:15:00.000Z");
    expect(fallOccs[5].startUtc.toISOString()).toBe("2026-11-04T13:15:00.000Z");
    for (const occ of fallOccs) {
      const local = utcToLocalParts(occ.startUtc, "America/Chicago");
      expect([local.hour, local.minute]).toEqual([7, 15]);
    }

    // Sanity check direct helper on transition neighbors.
    expect(localWallTimeToUtc("2026-03-07", "07:15", "America/Chicago").toISOString()).toBe("2026-03-07T13:15:00.000Z");
    expect(localWallTimeToUtc("2026-03-09", "07:15", "America/Chicago").toISOString()).toBe("2026-03-09T12:15:00.000Z");
    expect(localWallTimeToUtc("2026-10-31", "07:15", "America/Chicago").toISOString()).toBe("2026-10-31T12:15:00.000Z");
    expect(localWallTimeToUtc("2026-11-02", "07:15", "America/Chicago").toISOString()).toBe("2026-11-02T13:15:00.000Z");
  });

  it("emits EXDATE for a cancelled date and drops it from listNextOccurrences", () => {
    const series = makeSeries({ starts_on: "2026-12-07" });
    const cancelled: WebinarDateRecord = {
      id: CANCEL_ID,
      series_id: SERIES_ID,
      room_slug: "shortscout",
      kind: "cancelled",
      on_date: "2026-12-08", // Tuesday cancelled
      start_time: null,
      duration_minutes: null,
      title: null,
      note: "Holiday",
    };

    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [series],
      dates: [cancelled],
      now: new Date("2026-12-01T15:00:00Z"),
    })!;
    const lines = unfoldIcs(ics);
    expect(lines).toContain("EXDATE;TZID=America/Chicago:20261208T071500");

    const next = listNextOccurrences({
      series: [series],
      dates: [cancelled],
      now: new Date("2026-12-07T00:00:00Z"),
      count: 3,
    });
    expect(next.map((o) => o.date)).toEqual(["2026-12-07", "2026-12-09", "2026-12-14"]);
  });

  it("renders a one-off webinar once with its own UID and includes it in next occurrences", () => {
    const extra: WebinarDateRecord = {
      id: EXTRA_ID,
      series_id: null,
      room_slug: "shortscout",
      kind: "extra",
      on_date: "2026-12-10",
      start_time: "14:00:00",
      duration_minutes: 45,
      title: "Special Year-End Q&A",
      note: null,
      created_at: "2026-12-01T12:00:00Z",
    };

    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [],
      dates: [extra],
      now: new Date("2026-12-01T15:00:00Z"),
    })!;
    const lines = unfoldIcs(ics);
    expect(lines.filter((l) => l === "BEGIN:VEVENT")).toHaveLength(1);
    expect(lines).toContain(`UID:extra-${EXTRA_ID}@chat.robbooker.com`);
    expect(lines).toContain("DTSTART;TZID=America/Chicago:20261210T140000");
    expect(lines).toContain("DTEND;TZID=America/Chicago:20261210T144500");
    expect(lines).toContain("SUMMARY:Special Year-End Q&A");
    expect(lines.some((l) => l.startsWith("RRULE:FREQ=WEEKLY"))).toBe(false);

    const next = listNextOccurrences({
      series: [],
      dates: [extra],
      now: new Date("2026-12-01T15:00:00Z"),
      count: 5,
    });
    expect(next).toHaveLength(1);
    expect(next[0].kind).toBe("extra");
    expect(next[0].date).toBe("2026-12-10");
    expect(next[0].title).toBe("Special Year-End Q&A");
  });

  it("converts ends_on into a UTC UNTIL on RRULE and stops occurrences after ends_on", () => {
    const series = makeSeries({ starts_on: "2026-12-07", ends_on: "2026-12-09" });
    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [series],
      dates: [],
      now: new Date("2026-12-01T15:00:00Z"),
    })!;
    const lines = unfoldIcs(ics);
    // 2026-12-09 23:59:59 America/Chicago (CST, UTC-6) = 2026-12-10T05:59:59Z
    expect(lines).toContain("RRULE:FREQ=WEEKLY;BYDAY=MO,TU,WE;UNTIL=20261210T055959Z");

    const next = listNextOccurrences({
      series: [series],
      dates: [],
      now: new Date("2026-12-07T00:00:00Z"),
      count: 10,
    });
    expect(next.map((o) => o.date)).toEqual(["2026-12-07", "2026-12-08", "2026-12-09"]);
  });

  it("omits paused series from both the ICS feed and next occurrences", () => {
    const paused = makeSeries({ active: false });
    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [paused],
      dates: [],
      now: new Date("2026-12-01T15:00:00Z"),
    });
    expect(ics).toBeNull();

    const next = listNextOccurrences({
      series: [paused],
      dates: [],
      now: new Date("2026-12-01T15:00:00Z"),
      count: 5,
    });
    expect(next).toEqual([]);
  });

  it("folds lines at 75 UTF-8 octets without splitting multi-byte characters or emojis", () => {
    // 4-byte emoji + 3-byte em-dash + 2-byte accented characters.
    const multiByteLine = "SUMMARY:" + "Café — 📈 Live Trading Session ".repeat(5);
    const folded = foldIcsLine(multiByteLine);
    const parts = folded.split("\r\n");
    expect(parts.length).toBeGreaterThan(2);

    const enc = new TextEncoder();
    for (let i = 0; i < parts.length; i++) {
      expect(enc.encode(parts[i]).length).toBeLessThanOrEqual(75);
      if (i > 0) expect(parts[i].startsWith(" ")).toBe(true);
      // No lone surrogates / replacement characters from broken multi-byte splits.
      expect(parts[i]).not.toContain("\uFFFD");
    }
    // Unfolding reproduces the original string verbatim.
    expect(folded.replace(/\r\n /g, "")).toBe(multiByteLine);
  });

  it("escapes comma, semicolon, backslash, and newlines in titles and uses CRLF everywhere", () => {
    expect(escapeIcsText("A\\B; C, D\nLine 2\r\nLine 3")).toBe("A\\\\B\\; C\\, D\\nLine 2\\nLine 3");

    const title = "Q&A: Stocks, Options; Risks \\ Rewards\nBring Charts";
    const ics = generateRoomIcs({
      roomSlug: "shortscout",
      roomLabel: "SS",
      series: [makeSeries({ title })],
      dates: [],
      now: new Date("2026-12-01T15:00:00Z"),
    })!;

    // CRLF everywhere; every physical line <= 75 UTF-8 octets.
    expect(ics.replace(/\r\n/g, "")).not.toMatch(/[\r\n]/);
    const enc = new TextEncoder();
    for (const rawLine of ics.split("\r\n")) {
      expect(enc.encode(rawLine).length).toBeLessThanOrEqual(75);
    }

    const lines = unfoldIcs(ics);
    expect(lines).toContain("SUMMARY:Q&A: Stocks\\, Options\\; Risks \\\\ Rewards\\nBring Charts");
  });

  it("keeps UID stable across edits while increasing SEQUENCE", () => {
    const v1 = makeSeries({
      title: "Morning Session",
      updated_at: "2026-12-01T15:00:00.000Z",
    });
    const v2 = makeSeries({
      title: "Morning Live Session",
      start_time: "07:30:00",
      updated_at: "2026-12-02T16:45:00.000Z",
    });

    const lines1 = unfoldIcs(
      generateRoomIcs({ roomSlug: "shortscout", roomLabel: "SS", series: [v1], dates: [], now: new Date("2026-12-01T15:00:00Z") })!,
    );
    const lines2 = unfoldIcs(
      generateRoomIcs({ roomSlug: "shortscout", roomLabel: "SS", series: [v2], dates: [], now: new Date("2026-12-02T16:45:00Z") })!,
    );

    const uid1 = lines1.find((l) => l.startsWith("UID:"));
    const uid2 = lines2.find((l) => l.startsWith("UID:"));
    const seq1 = Number(lines1.find((l) => l.startsWith("SEQUENCE:"))?.split(":")[1]);
    const seq2 = Number(lines2.find((l) => l.startsWith("SEQUENCE:"))?.split(":")[1]);

    expect(uid1).toBe(`UID:series-${SERIES_ID}@chat.robbooker.com`);
    expect(uid2).toBe(uid1);
    expect(seq2).toBeGreaterThan(seq1);
  });

  it("formats plain-English schedules, Central-time dates, and calendar links", () => {
    expect(formatSeriesSchedulePlain({ weekdays: [1, 2, 3], start_time: "07:15:00" })).toBe(
      "Mondays, Tuesdays and Wednesdays at 7:15 AM Central",
    );
    expect(formatSeriesSchedulePlain({ weekdays: [4], start_time: "19:00" })).toBe(
      "Thursdays at 7:00 PM Central",
    );
    expect(
      formatOccurrenceCentral(
        { startUtc: new Date("2026-12-07T13:15:00Z") },
        new Date("2026-12-01T15:00:00Z"),
      ),
    ).toBe("Mon, Dec 7 at 7:15 AM Central time");

    const links = roomCalendarLinks("shortscout");
    expect(links.webcalUrl).toBe("webcal://chat.robbooker.com/calendar/shortscout.ics");
    expect(links.httpsUrl).toBe("https://chat.robbooker.com/calendar/shortscout.ics");
    expect(links.googleUrl).toBe(
      "https://calendar.google.com/calendar/r?cid=webcal%3A%2F%2Fchat.robbooker.com%2Fcalendar%2Fshortscout.ics",
    );
  });

  describe("roomCalendarDisplayName and X-WR-CALNAME (#584)", () => {
    const SERIES_ID_2 = "44444444-4444-4444-8444-444444444444";

    it("uses the trimmed title when all active series share one title", () => {
      const s1 = makeSeries({ title: "  Mastermind Live Trading  " });
      const s2 = makeSeries({ id: SERIES_ID_2, title: "Mastermind Live Trading", weekdays: [4] });
      expect(roomCalendarDisplayName({ roomSlug: "shortscout", roomLabel: "SS", series: [s1] })).toBe(
        "Mastermind Live Trading",
      );
      expect(roomCalendarDisplayName({ roomSlug: "shortscout", roomLabel: "SS", series: [s1, s2] })).toBe(
        "Mastermind Live Trading",
      );

      const ics = generateRoomIcs({
        roomSlug: "shortscout",
        roomLabel: "SS",
        series: [s1, s2],
        dates: [],
        now: new Date("2026-12-01T15:00:00Z"),
      })!;
      const lines = unfoldIcs(ics);
      expect(lines).toContain("X-WR-CALNAME:Mastermind Live Trading");
      // UIDs stay unchanged
      expect(lines).toContain("UID:series-11111111-1111-4111-8111-111111111111@chat.robbooker.com");
      expect(lines).toContain("UID:series-44444444-4444-4444-8444-444444444444@chat.robbooker.com");
    });

    it("falls back to '<roomLabel> webinars' when a room has several distinct active series titles", () => {
      const s1 = makeSeries({ title: "Morning Live Trading" });
      const s2 = makeSeries({ id: SERIES_ID_2, title: "Afternoon Chart Review", weekdays: [4] });
      expect(roomCalendarDisplayName({ roomSlug: "shortscout", roomLabel: "SS", series: [s1, s2] })).toBe(
        "SS webinars",
      );

      const ics = generateRoomIcs({
        roomSlug: "shortscout",
        roomLabel: "SS",
        series: [s1, s2],
        dates: [],
        now: new Date("2026-12-01T15:00:00Z"),
      })!;
      const lines = unfoldIcs(ics);
      expect(lines).toContain("X-WR-CALNAME:SS webinars");
      expect(lines).toContain("UID:series-11111111-1111-4111-8111-111111111111@chat.robbooker.com");
      expect(lines).toContain("UID:series-44444444-4444-4444-8444-444444444444@chat.robbooker.com");
    });

    it("falls back to '<roomLabel> webinars' when a room has only one-off dates", () => {
      const extra: WebinarDateRecord = {
        id: EXTRA_ID,
        series_id: null,
        room_slug: "shortscout",
        kind: "extra",
        on_date: "2026-12-10",
        start_time: "14:00:00",
        duration_minutes: 45,
        title: "Special Year-End Q&A",
        note: null,
        created_at: "2026-12-01T12:00:00Z",
      };
      expect(roomCalendarDisplayName({ roomSlug: "shortscout", roomLabel: "SS", series: [] })).toBe(
        "SS webinars",
      );

      const ics = generateRoomIcs({
        roomSlug: "shortscout",
        roomLabel: "SS",
        series: [],
        dates: [extra],
        now: new Date("2026-12-01T15:00:00Z"),
      })!;
      const lines = unfoldIcs(ics);
      expect(lines).toContain("X-WR-CALNAME:SS webinars");
      expect(lines).toContain("UID:extra-22222222-2222-4222-8222-222222222222@chat.robbooker.com");
    });

    it("ignores paused series when choosing the calendar display name", () => {
      const active = makeSeries({ title: "Mastermind Live Trading", active: true });
      const paused = makeSeries({ id: SERIES_ID_2, title: "Old Discontinued Show", active: false });
      expect(roomCalendarDisplayName({ roomSlug: "shortscout", roomLabel: "SS", series: [active, paused] })).toBe(
        "Mastermind Live Trading",
      );
      expect(roomCalendarDisplayName({ roomSlug: "shortscout", roomLabel: "SS", series: [paused] })).toBe(
        "SS webinars",
      );

      const ics = generateRoomIcs({
        roomSlug: "shortscout",
        roomLabel: "SS",
        series: [active, paused],
        dates: [],
        now: new Date("2026-12-01T15:00:00Z"),
      })!;
      const lines = unfoldIcs(ics);
      expect(lines).toContain("X-WR-CALNAME:Mastermind Live Trading");
      expect(lines).toContain("UID:series-11111111-1111-4111-8111-111111111111@chat.robbooker.com");
    });
  });
});

describe("GET /calendar/[file] public feed route", () => {
  beforeEach(() => {
    mocks.loadRoom.mockReset();
  });

  it("returns 404 for an unknown room, non-stage room, or missing .ics extension", async () => {
    // "mgmt.ics": the private Mgmt chat room is a stage room with no schedule and no public calendar file.
    for (const file of ["not-a-room.ics", "gainers.ics", "webinars.ics", "mgmt.ics", "shortscout", "shortscout.txt"]) {
      const req = new NextRequest(`https://chat.robbooker.com/calendar/${file}`);
      const res = await getCalendarFeed(req, { params: Promise.resolve({ file }) });
      expect(res.status, file).toBe(404);
    }
    expect(mocks.loadRoom).not.toHaveBeenCalled();
  });

  it("returns 404 for a valid stage room with nothing scheduled", async () => {
    mocks.loadRoom.mockResolvedValue({ ok: true, data: { series: [], dates: [] } });
    const req = new NextRequest("https://chat.robbooker.com/calendar/shortscout.ics");
    const res = await getCalendarFeed(req, { params: Promise.resolve({ file: "shortscout.ics" }) });
    expect(res.status).toBe(404);
  });

  it("serves text/calendar publicly without sign-in and includes only schedule fields", async () => {
    mocks.loadRoom.mockResolvedValue({
      ok: true,
      data: {
        series: [makeSeries()],
        dates: [],
      },
    });
    const req = new NextRequest("https://chat.robbooker.com/calendar/shortscout.ics");
    const res = await getCalendarFeed(req, { params: Promise.resolve({ file: "shortscout.ics" }) });
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toBe("text/calendar; charset=utf-8");
    expect(res.headers.get("cache-control")).toBe("public, max-age=900");

    const body = await res.text();
    expect(body).toContain("BEGIN:VCALENDAR\r\n");
    expect(body).toContain("SUMMARY:Mastermind Live Trading\r\n");
    expect(body).toContain("URL:https://chat.robbooker.com/chat?room=shortscout\r\n");
    expect(body).not.toContain("ATTENDEE");
    expect(body).not.toContain("ORGANIZER");
    expect(body).not.toContain("@example");
  });
});
