import { describe, expect, it } from "vitest";
import { buildWebinarIcs, escapeIcsText, icsDownloadFilename } from "@/lib/webinar/ics";
import type { WebinarConfig } from "@/lib/webinar/secondPaycheck";

const NULL_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol',
  dateLabel: "Wednesday, December 16",
  startsAtIso: null,
  timeLabel: null,
  durationMinutes: 90,
  joinPath: "/join/webinar?stage=1",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

const SET_TIME_CONFIG: WebinarConfig = {
  slug: "second-paycheck",
  title: 'The "Second Paycheck" Protocol, Live Edition',
  dateLabel: "Wednesday, December 16",
  startsAtIso: "2026-12-16T12:00:00-05:00",
  timeLabel: "12:00 PM Eastern",
  durationMinutes: 90,
  joinPath: "/join/webinar?stage=1",
  registrationOpen: true,
  googleTagId: null,
  metaPixelId: null,
};

describe("webinar ICS calendar builder", () => {
  it("returns null when startsAtIso is null", () => {
    expect(buildWebinarIcs(NULL_TIME_CONFIG)).toBeNull();
  });

  it("builds valid UTC stamps, 90-minute end time, and escaped commas for a known start time", () => {
    const ics = buildWebinarIcs(SET_TIME_CONFIG, {
      joinUrl: "https://chat.robbooker.com/join/webinar?stage=1",
      dtStamp: new Date("2026-12-12T16:30:00Z"),
    });

    expect(ics).not.toBeNull();
    const lines = ics!.split("\r\n");
    expect(lines[0]).toBe("BEGIN:VCALENDAR");
    expect(lines[lines.length - 2]).toBe("END:VCALENDAR");
    expect(lines[lines.length - 1]).toBe("");

    // 12:00 EST (-05:00) = 17:00 UTC; +90 minutes = 18:30 UTC.
    expect(lines).toContain("DTSTAMP:20261212T163000Z");
    expect(lines).toContain("DTSTART:20261216T170000Z");
    expect(lines).toContain("DTEND:20261216T183000Z");
    expect(lines).toContain('SUMMARY:The "Second Paycheck" Protocol\\, Live Edition');
    expect(
      lines.some(
        (line) =>
          line.startsWith("DESCRIPTION:") &&
          line.includes("hosted by Rob Booker.") &&
          line.includes("On the day\\, join here: https://chat.robbooker.com/join/webinar?stage=1"),
      ),
    ).toBe(true);
    expect(lines).toContain("LOCATION:https://chat.robbooker.com/join/webinar?stage=1");
    expect(lines).toContain("URL:https://chat.robbooker.com/join/webinar?stage=1");
  });

  it("escapes backslashes, semicolons, commas, and newlines per RFC 5545", () => {
    expect(escapeIcsText("A, B; C\\D\nLine 2")).toBe("A\\, B\\; C\\\\D\\nLine 2");
    expect(icsDownloadFilename("second-paycheck")).toBe("second-paycheck.ics");
  });
});
