import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import type { WebinarSeriesRecord } from "@/lib/webinarCalendar/ics";

const mocks = vi.hoisted(() => ({
  requireChatUser: vi.fn(),
  loadMemberWebinarSchedule: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({
  requireChatUser: mocks.requireChatUser,
}));

vi.mock("@/lib/webinarCalendar/load", () => ({
  loadMemberWebinarSchedule: mocks.loadMemberWebinarSchedule,
}));

import { GET } from "@/app/api/chat/pages/webinar-calendar/route";

const CLUB_SERIES: WebinarSeriesRecord = {
  id: "11111111-1111-4111-8111-111111111111",
  room_slug: "club",
  title: "Weekly Market Briefing",
  weekdays: [1, 3, 5],
  start_time: "07:15:00",
  duration_minutes: 30,
  timezone: "America/Chicago",
  starts_on: "2026-12-01",
  ends_on: null,
  active: true,
  updated_at: "2026-12-01T15:00:00.000Z",
};

const MAIN_SERIES: WebinarSeriesRecord = {
  id: "22222222-2222-4222-8222-222222222222",
  room_slug: "main",
  title: "Boardroom Morning Call",
  weekdays: [2, 4],
  start_time: "08:30:00",
  duration_minutes: 45,
  timezone: "America/Chicago",
  starts_on: "2026-12-01",
  ends_on: null,
  active: true,
  updated_at: "2026-12-01T15:00:00.000Z",
};

const SS_SERIES: WebinarSeriesRecord = {
  id: "33333333-3333-4333-8333-333333333333",
  room_slug: "shortscout",
  title: "Mastermind Live Trading",
  weekdays: [1, 2, 3],
  start_time: "07:15:00",
  duration_minutes: 30,
  timezone: "America/Chicago",
  starts_on: "2026-12-01",
  ends_on: null,
  active: true,
  updated_at: "2026-12-01T15:00:00.000Z",
};

describe("GET /api/chat/pages/webinar-calendar (#584)", () => {
  beforeEach(() => {
    mocks.requireChatUser.mockReset();
    mocks.loadMemberWebinarSchedule.mockReset();
  });

  it("returns 401 with Cache-Control: no-store when signed out", async () => {
    mocks.requireChatUser.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const req = new NextRequest("https://chat.robbooker.com/api/chat/pages/webinar-calendar");
    const res = await GET(req);
    expect(res.status).toBe(401);
    expect(res.headers.get("cache-control")).toBe("no-store");
    expect(mocks.loadMemberWebinarSchedule).not.toHaveBeenCalled();
  });

  it("returns only rooms the signed-in member can open, with real webinar names and no-store", async () => {
    // Member with Longboard Boardroom access (has club + main, NOT shortscout).
    mocks.requireChatUser.mockResolvedValue({
      ok: true,
      user: { id: "00000000-0000-4000-8000-000000000002", email: "bob@example.test", role: "user" },
      access: { longboard: true, boardroom: true, shortscout: false, admin: false },
    });
    mocks.loadMemberWebinarSchedule.mockImplementation(async (allowedSlugs: string[]) => {
      // Confirm shortscout is never even requested for this member.
      expect(allowedSlugs).not.toContain("shortscout");
      expect(allowedSlugs).toContain("club");
      expect(allowedSlugs).toContain("main");
      return {
        ok: true,
        data: {
          series: [CLUB_SERIES, MAIN_SERIES, SS_SERIES].filter((s) => allowedSlugs.includes(s.room_slug)),
          dates: [],
        },
      };
    });

    const req = new NextRequest("https://chat.robbooker.com/api/chat/pages/webinar-calendar");
    const res = await GET(req);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");

    const body = await res.json();
    expect(body.rooms.map((r: { slug: string }) => r.slug)).toEqual(["club", "main"]);
    expect(body.rooms[0]).toMatchObject({
      slug: "club",
      roomLabel: "Booker Stock Club",
      displayName: "Weekly Market Briefing",
      openRoomHref: "/chat?room=club",
      links: {
        webcalUrl: "webcal://chat.robbooker.com/calendar/club.ics",
        httpsUrl: "https://chat.robbooker.com/calendar/club.ics",
      },
    });
    expect(body.rooms[1]).toMatchObject({
      slug: "main",
      roomLabel: "LB",
      displayName: "Boardroom Morning Call",
      openRoomHref: "/chat?room=main",
    });
    expect(typeof body.todayCentral).toBe("string");
    expect(body.todayCentral).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    expect(Array.isArray(body.occurrences)).toBe(true);
    expect(body.occurrences.length).toBeGreaterThan(0);
    expect(body.occurrences.every((o: { roomSlug: string }) => ["club", "main"].includes(o.roomSlug))).toBe(true);
    expect(JSON.stringify(body)).not.toContain("shortscout");
    expect(JSON.stringify(body)).not.toContain("Mastermind Live Trading");
    expect(JSON.stringify(body)).not.toContain("bob@example.test");
  });

  it("returns 503 with no-store when schedule loading fails", async () => {
    mocks.requireChatUser.mockResolvedValue({
      ok: true,
      user: { id: "00000000-0000-4000-8000-000000000002", email: "bob@example.test", role: "user" },
      access: { longboard: true, boardroom: true, shortscout: false, admin: false },
    });
    mocks.loadMemberWebinarSchedule.mockResolvedValue({ ok: false });

    const req = new NextRequest("https://chat.robbooker.com/api/chat/pages/webinar-calendar");
    const res = await GET(req);
    expect(res.status).toBe(503);
    expect(res.headers.get("cache-control")).toBe("no-store");
  });
});
