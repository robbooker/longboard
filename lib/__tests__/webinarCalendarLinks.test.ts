import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/webinar/calendar/route";
import { buildWebinarCalendarLinks } from "@/lib/webinar/calendarLinks";
import { buildWebinarConfirmationEmail } from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";

const JOIN = "https://chat.robbooker.com/join/webinar?stage=1";
const config = { title: 'The "Second Paycheck" Protocol', startsAtIso: "2026-12-16T17:00:00Z", durationMinutes: 90 };

describe("webinar calendar links", () => {
  it("returns null when there is no start time", () => {
    expect(buildWebinarCalendarLinks({ ...config, startsAtIso: null }, JOIN)).toBeNull();
    expect(buildWebinarCalendarLinks({ ...config, startsAtIso: "nonsense" }, JOIN)).toBeNull();
  });

  it("builds a Google Calendar link with UTC start and end 90 minutes apart", () => {
    const links = buildWebinarCalendarLinks(config, JOIN)!;
    const u = new URL(links.google);
    expect(u.origin + u.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(u.searchParams.get("action")).toBe("TEMPLATE");
    expect(u.searchParams.get("text")).toBe(config.title);
    expect(u.searchParams.get("dates")).toBe("20261216T170000Z/20261216T183000Z");
    expect(u.searchParams.get("details")).toContain(JOIN);
    expect(u.searchParams.get("location")).toBe(JOIN);
  });

  it("builds an Outlook link and a calendar-file link", () => {
    const links = buildWebinarCalendarLinks(config, JOIN, "https://chat.robbooker.com/")!;
    const u = new URL(links.outlook);
    expect(u.hostname).toBe("outlook.live.com");
    expect(u.searchParams.get("subject")).toBe(config.title);
    expect(u.searchParams.get("startdt")).toBe("2026-12-16T17:00:00.000Z");
    expect(u.searchParams.get("enddt")).toBe("2026-12-16T18:30:00.000Z");
    expect(links.file).toBe("https://chat.robbooker.com/api/webinar/calendar");
  });

  it("serves the calendar file as text/calendar with the event in it", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    expect(res.headers.get("content-disposition")).toContain("second-paycheck.ics");
    const body = await res.text();
    expect(body).toContain("BEGIN:VEVENT");
    expect(body).toContain("DTSTART:20261216T170000Z");
    expect(body).toContain("\r\n");
  });

  it("puts the calendar links in the confirmation email", () => {
    const mail = buildWebinarConfirmationEmail("Alice", SECOND_PAYCHECK_WEBINAR, () => "https://chat.robbooker.com");
    expect(mail.text).toContain("https://chat.robbooker.com/api/webinar/calendar");
    expect(mail.text).toContain("https://calendar.google.com/calendar/render");
    expect(mail.html).toContain(">Apple</a>");
    expect(mail.html).toContain(">Google</a>");
    expect(mail.html).toContain(">Outlook</a>");
  });
});
