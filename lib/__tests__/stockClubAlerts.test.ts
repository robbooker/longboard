import { describe, expect, it } from "vitest";
import { alertDayLabel, alertTime, groupClubAlerts, newYorkDay, readClubAlerts, type ClubAlertRow } from "@/lib/club/stockClubAlerts";

const NOW = new Date("2026-12-21T18:00:00Z");
const row = (day: string | null, ticker: string | null, created_at: string | null, source: string | null = "auto"): ClubAlertRow => ({ day, ticker, source, created_at });

describe("Stock Club alerts list", () => {
  it("shows the posting time on the New York clock on both sides of the clock change", () => {
    // Daylight time until Sunday November 1, 2026; standard time after it; daylight again from March 14, 2027.
    expect(alertTime("2026-10-30T11:45:00Z")).toBe("7:45 AM ET");
    expect(alertTime("2026-11-02T12:45:00Z")).toBe("7:45 AM ET");
    expect(alertTime("2026-11-02T11:45:00Z")).toBe("6:45 AM ET");
    expect(alertTime("2027-03-12T12:45:00Z")).toBe("7:45 AM ET");
    expect(alertTime("2027-03-15T11:45:00Z")).toBe("7:45 AM ET");
    expect(alertTime("2026-12-21T17:05:09Z")).toBe("12:05 PM ET");
    expect(alertTime("2026-12-21T20:00:00Z")).toBe("3:00 PM ET");
    expect(alertTime("2026-12-21T05:30:00Z")).toBe("12:30 AM ET");
  });

  it("shows a dash for a missing or unreadable time", () => {
    expect(alertTime(null)).toBe("-");
    expect(alertTime("not a time")).toBe("-");
  });

  it("labels a day without shifting it, and adds the year only for another year", () => {
    expect(alertDayLabel("2026-12-21", "2026")).toBe("Mon Dec 21");
    expect(alertDayLabel("2026-11-09", "2026")).toBe("Mon Nov 9");
    expect(alertDayLabel("2026-12-31", "2027")).toBe("Thu Dec 31, 2026");
    expect(alertDayLabel("nope", "2026")).toBe("-");
  });

  it("reads the New York day of an instant, not the UTC day", () => {
    expect(newYorkDay(Date.parse("2026-12-22T03:30:00Z"))).toBe("2026-12-21");
    expect(newYorkDay(Date.parse("2026-11-01T04:30:00Z"))).toBe("2026-11-01");
    expect(newYorkDay(Date.parse("2026-11-02T04:30:00Z"))).toBe("2026-11-01");
  });

  it("groups by day, newest day first, alerts in posting order, and marks the ones posted by hand", () => {
    const days = groupClubAlerts(
      [
        row("2026-12-18", "BBB", "2026-12-18T14:10:00Z", "admin"),
        row("2026-12-21", "DDD", "2026-12-21T13:15:00Z"),
        row("2026-12-18", "AAA", "2026-12-18T12:45:00Z"),
        row("2026-12-21", "CCC", "2026-12-21T12:45:00Z"),
        row("2026-11-09", "EEE", "2026-11-09T14:00:00Z"),
      ],
      NOW,
    );
    expect(days).toEqual([
      { day: "2026-12-21", label: "Mon Dec 21", alerts: [{ ticker: "CCC", time: "7:45 AM ET", byHand: false }, { ticker: "DDD", time: "8:15 AM ET", byHand: false }] },
      { day: "2026-12-18", label: "Fri Dec 18", alerts: [{ ticker: "AAA", time: "7:45 AM ET", byHand: false }, { ticker: "BBB", time: "9:10 AM ET", byHand: true }] },
      { day: "2026-11-09", label: "Mon Nov 9", alerts: [{ ticker: "EEE", time: "9:00 AM ET", byHand: false }] },
    ]);
  });

  it("uses the New York day it was posted when an alert has no day, and dashes for anything missing", () => {
    const days = groupClubAlerts([row(null, "LATE", "2026-12-22T03:30:00Z"), row("2026-12-21", null, null), row(null, "LOST", null)], NOW);
    expect(days.map((d) => d.day)).toEqual(["2026-12-21", ""]);
    expect(days[0].alerts).toEqual([
      { ticker: "LATE", time: "10:30 PM ET", byHand: false },
      { ticker: "-", time: "-", byHand: false },
    ]);
    expect(days[1]).toEqual({ day: "", label: "-", alerts: [{ ticker: "LOST", time: "-", byHand: false }] });
    expect(groupClubAlerts([], NOW)).toEqual([]);
  });

  it("reads every page of alerts and fails loudly when the read fails", async () => {
    const all = Array.from({ length: 1001 }, (_, i) => row("2026-12-21", "AAA", new Date(Date.parse("2026-12-21T12:00:00Z") + i * 1000).toISOString()));
    const ranges: [number, number][] = [];
    const fake = (fail: boolean) => {
      const q = {
        select: () => q,
        order: () => q,
        range: async (from: number, to: number) => {
          ranges.push([from, to]);
          return fail ? { data: null, error: { message: "down" } } : { data: all.slice(from, to + 1), error: null };
        },
      };
      return { from: (table: string) => (expect(table).toBe("chat_club_picks"), q) } as never;
    };
    expect(await readClubAlerts(fake(false))).toHaveLength(1001);
    expect(ranges).toEqual([[0, 999], [1000, 1999]]);
    await expect(readClubAlerts(fake(true))).rejects.toThrow("club_alerts_unavailable");
  });
});
