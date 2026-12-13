import { describe, expect, it } from "vitest";
import { GET } from "@/app/api/webinar/calendar/route";
import { buildWebinarCalendarLinks } from "@/lib/webinar/calendarLinks";
import { buildWebinarConfirmationEmail } from "@/lib/webinar/register";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";

const WATCH_URL = "https://chat.robbooker.com/webinar/watch";
const SAMPLE_TOKEN = "a".repeat(64);
const config = {
  title: 'The "Second Paycheck" Protocol',
  startsAtIso: "2026-12-16T17:00:00Z",
  durationMinutes: 90,
};

describe("webinar calendar links", () => {
  it("returns null when there is no start time", () => {
    expect(buildWebinarCalendarLinks({ ...config, startsAtIso: null }, WATCH_URL)).toBeNull();
    expect(buildWebinarCalendarLinks({ ...config, startsAtIso: "nonsense" }, WATCH_URL)).toBeNull();
  });

  it("builds a Google Calendar link with UTC start and end 90 minutes apart and watch URL", () => {
    const links = buildWebinarCalendarLinks(config, WATCH_URL)!;
    const u = new URL(links.google);
    expect(u.origin + u.pathname).toBe("https://calendar.google.com/calendar/render");
    expect(u.searchParams.get("action")).toBe("TEMPLATE");
    expect(u.searchParams.get("text")).toBe(config.title);
    expect(u.searchParams.get("dates")).toBe("20261216T170000Z/20261216T183000Z");
    expect(u.searchParams.get("details")).toContain(
      "Use the link in your confirmation email to open the briefing.",
    );
    expect(u.searchParams.get("location")).toBe(WATCH_URL);
    expect(links.google).not.toContain(SAMPLE_TOKEN);
  });

  it("builds an Outlook link and a calendar-file link without any token", () => {
    const links = buildWebinarCalendarLinks(config, WATCH_URL, "https://chat.robbooker.com/")!;
    const u = new URL(links.outlook);
    expect(u.hostname).toBe("outlook.live.com");
    expect(u.searchParams.get("subject")).toBe(config.title);
    expect(u.searchParams.get("startdt")).toBe("2026-12-16T17:00:00.000Z");
    expect(u.searchParams.get("enddt")).toBe("2026-12-16T18:30:00.000Z");
    expect(u.searchParams.get("body")).toContain(
      "Use the link in your confirmation email to open the briefing.",
    );
    expect(u.searchParams.get("location")).toBe(WATCH_URL);
    expect(links.file).toBe("https://chat.robbooker.com/api/webinar/calendar");
  });

  it("serves the calendar file as text/calendar pointing to /webinar/watch with no token", async () => {
    const res = await GET();
    expect(res.status).toBe(200);
    expect(res.headers.get("content-type")).toContain("text/calendar");
    expect(res.headers.get("content-disposition")).toContain("second-paycheck.ics");
    const body = await res.text();
    expect(body).toContain("BEGIN:VEVENT");
    expect(body).toContain("DTSTART:20261216T170000Z");
    expect(body).toContain("LOCATION:https://chat.robbooker.com/webinar/watch");
    expect(body).toContain("URL:https://chat.robbooker.com/webinar/watch");
    expect(body).toContain("Use the link in your confirmation email to open the briefing.");
    expect(body).not.toContain("/webinar/w/");
    expect(body).not.toContain("/join/webinar");
    expect(body).toContain("\r\n");
  });

  it("puts the personal token link and token-free calendar links in the confirmation email", () => {
    const mail = buildWebinarConfirmationEmail(
      "Alice",
      SECOND_PAYCHECK_WEBINAR,
      SAMPLE_TOKEN,
      () => "https://chat.robbooker.com",
      new Date("2026-12-12T15:00:00Z"),
    );
    expect(mail.text).toContain(`https://chat.robbooker.com/webinar/w/${SAMPLE_TOKEN}`);
    expect(mail.text).toContain("Open your briefing page");
    expect(mail.text).toContain("It opens Wednesday, December 16 at 12:00 PM Eastern.");
    expect(mail.text).toContain("https://chat.robbooker.com/api/webinar/calendar");
    expect(mail.text).toContain("https://calendar.google.com/calendar/render");
    expect(mail.html).toContain(">Open your briefing page</a>");
    expect(mail.html).toContain(">Apple</a>");
    expect(mail.html).toContain(">Google</a>");
    expect(mail.html).toContain(">Outlook</a>");
    // Calendar URL inside the email must never contain the personal token.
    const googleMatch = mail.text.match(/https:\/\/calendar\.google\.com\/\S+/);
    expect(googleMatch?.[0]).toBeTruthy();
    expect(googleMatch?.[0]).not.toContain(SAMPLE_TOKEN);
  });
});
