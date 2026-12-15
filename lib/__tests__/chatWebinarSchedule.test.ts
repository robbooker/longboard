import { describe, expect, it } from "vitest";
import { isStageRoom, STAGE_ROOMS } from "@/lib/chatStageLive";
import {
  WEBINAR_ROOM_SLUGS,
  WEBINAR_SCHEDULE,
  chicagoWeekday,
  orderedWebinars,
  webinarGoLiveHref,
  webinarGoesLiveInStudio,
  webinarHostHref,
  webinarRunsToday,
  webinarStatusMark,
  webinarWhenLabel,
} from "@/lib/chatWebinarSchedule";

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

describe("chatWebinarSchedule (#563)", () => {
  it("lists the four webinars and every slug is a stage room", () => {
    expect(WEBINAR_SCHEDULE).toHaveLength(4);
    expect(WEBINAR_ROOM_SLUGS).toEqual([
      "club",
      "shortscout",
      "rockwell",
      "ic-webinar",
    ]);
    const thu = WEBINAR_SCHEDULE.find((item) => item.slug === "ic-webinar");
    expect(thu).toEqual({
      name: "IC Short Sellers Webinar",
      slug: "ic-webinar",
      days: [4],
      time: "7:15 AM",
      minutes: 7 * 60 + 15,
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
    expect(slugsAt(DAY.Sun)).toEqual(["club", "shortscout", "rockwell", "ic-webinar"]);
    expect(slugsAt(DAY.Mon)).toEqual(["club", "shortscout", "rockwell", "ic-webinar"]);
    expect(slugsAt(DAY.Tue)).toEqual(["shortscout", "rockwell", "ic-webinar", "club"]);
    expect(slugsAt(DAY.Wed)).toEqual(["shortscout", "ic-webinar", "club", "rockwell"]);
    expect(slugsAt(DAY.Thu)).toEqual(["ic-webinar", "club", "shortscout", "rockwell"]);
    expect(slugsAt(DAY.Fri)).toEqual(["club", "shortscout", "rockwell", "ic-webinar"]);
    expect(slugsAt(DAY.Sat)).toEqual(["club", "shortscout", "rockwell", "ic-webinar"]);
  });

  it("follows America/Chicago across UTC midnight in both standard time (CST) and daylight time (CDT)", () => {
    // 2026-12-01 03:00 UTC is Monday Nov 30 9:00 PM CST (still Monday in Chicago).
    const monLateCst = Date.parse("2026-12-01T03:00:00Z");
    expect(chicagoWeekday(monLateCst)).toBe(1);
    expect(orderedWebinars(monLateCst).slice(0, 2).map((w) => w.slug)).toEqual(["club", "shortscout"]);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[0], monLateCst)).toBe(true);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[2], monLateCst)).toBe(false);

    // 2026-12-01 06:00 UTC is Tuesday Dec 1 12:00 AM CST (now Tuesday in Chicago).
    const tueStartCst = Date.parse("2026-12-01T06:00:00Z");
    expect(chicagoWeekday(tueStartCst)).toBe(2);
    expect(orderedWebinars(tueStartCst).slice(0, 2).map((w) => w.slug)).toEqual(["shortscout", "rockwell"]);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[0], tueStartCst)).toBe(false);
    expect(webinarRunsToday(WEBINAR_SCHEDULE[2], tueStartCst)).toBe(true);

    // 2026-07-01 04:30 UTC is Tuesday June 30 11:30 PM CDT; 05:30 UTC is Wednesday July 1 12:30 AM CDT.
    const tueLateCdt = Date.parse("2026-07-01T04:30:00Z");
    const wedStartCdt = Date.parse("2026-07-01T05:30:00Z");
    expect(chicagoWeekday(tueLateCdt)).toBe(2);
    expect(chicagoWeekday(wedStartCdt)).toBe(3);
  });

  it("formats short Central-time labels, marking today's rows Today and leaving undated rows blank", () => {
    const bySlug = Object.fromEntries(WEBINAR_SCHEDULE.map((item) => [item.slug, item]));

    // On Monday: club and shortscout run today.
    expect(webinarWhenLabel(bySlug.club, DAY.Mon)).toBe("Today 7:00 AM");
    expect(webinarWhenLabel(bySlug.shortscout, DAY.Mon)).toBe("Today 7:15 AM");
    expect(webinarWhenLabel(bySlug.rockwell, DAY.Mon)).toBe("Tue 10:00 AM");
    expect(webinarWhenLabel(bySlug["ic-webinar"], DAY.Mon)).toBe("Thu 7:15 AM");

    // On Thursday: ic-webinar runs today; multi-day shortscout shows Mon-Wed.
    expect(webinarWhenLabel(bySlug.club, DAY.Thu)).toBe("Mon 7:00 AM");
    expect(webinarWhenLabel(bySlug.shortscout, DAY.Thu)).toBe("Mon\u2013Wed 7:15 AM");
    expect(webinarWhenLabel(bySlug.rockwell, DAY.Thu)).toBe("Tue 10:00 AM");
    expect(webinarWhenLabel(bySlug["ic-webinar"], DAY.Thu)).toBe("Today 7:15 AM");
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
  const rooms = ["club", "shortscout"] as const;
  it("opens the Studio only for the owner in a room whose members can watch it", () => {
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: true, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(true);
    expect(webinarGoesLiveInStudio("club", { studioHost: true, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(false);
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: true, allowedRooms: rooms })).toBe(false);
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: false, allowedRooms: rooms, studioMemberRooms: ["shortscout"] })).toBe(false);
    expect(webinarGoesLiveInStudio("shortscout", { studioHost: true, allowedRooms: ["club"], studioMemberRooms: ["shortscout"] })).toBe(false);
  });
});
