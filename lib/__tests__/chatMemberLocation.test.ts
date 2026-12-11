import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  auth: vi.fn(),
  origin: vi.fn(),
  admin: vi.fn(),
  findMember: vi.fn(),
  findLocation: vi.fn(),
  clearMissingMemo: vi.fn(),
  forgetUser: vi.fn(),
  rpc: vi.fn(),
  blocks: vi.fn(),
}));

vi.mock("server-only", () => ({}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatAdmin", () => ({
  requestOriginAllowed: mocks.origin,
  createChatAdminClient: mocks.admin,
}));
vi.mock("@/lib/chatMembers", () => ({
  CHAT_UUID: /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  findChatMember: mocks.findMember,
  findChatMemberLocation: mocks.findLocation,
  clearLocationColumnsMissingMemo: mocks.clearMissingMemo,
}));
vi.mock("@/lib/chatSessionCache", () => ({ forgetChatUser: mocks.forgetUser }));

import { GET, POST } from "@/app/api/chat/member/location/route";
import { GET as getMemberRoute } from "@/app/api/chat/member/route";
import { chatApiRouteAllowed } from "@/lib/chatApiToken";
import { chatAgentRouteAllowed } from "@/lib/chatAgents";
import {
  PUBLIC_CITY_LIMIT,
  PUBLIC_CITY_WINDOW_MS,
  buildTimeZoneOptionGroups,
  parseLocationPayload,
  publicCityAllowed,
  resetPublicCityLimit,
  resolveBalloonsPlace,
  validPlaceId,
  validPlaceName,
  validTimeZone,
  validTimeZoneShape,
} from "@/lib/chatMemberLocation";
import { newerChatMember, validChatMember } from "@/lib/chatMemberName";
import { resetPlaceSearch } from "@/lib/gainerBalloons/places.server";
import {
  formatOccurrenceInZone,
  formatSeriesScheduleInZone,
  localWallTimeToUtc,
} from "@/lib/webinarCalendar/ics";
import {
  formatChipAriaLabel,
  formatTimeRangeInZone,
  projectCalendarToZone,
} from "@/lib/webinarCalendar/monthGrid";
import { chatDayLabel, chatMessagePlacement, chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";

const accountId = "11111111-1111-4111-8111-111111111111";
const memberId = "22222222-2222-4222-8222-222222222222";
const otherMemberId = "33333333-3333-4333-8333-333333333333";

const signedInMember = {
  ok: true as const,
  user: { id: accountId, email: "alice@example.test", role: "user" as const },
  access: { longboard: true, boardroom: false, shortscout: false, admin: false },
  serverSession: false,
};

function postReq(body: unknown) {
  return POST(
    new NextRequest("https://chat.example.test/api/chat/member/location", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: typeof body === "string" ? body : JSON.stringify(body),
    }),
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  resetPlaceSearch();
  resetPublicCityLimit();
  mocks.origin.mockReturnValue(true);
  mocks.auth.mockResolvedValue(signedInMember);
  mocks.blocks.mockResolvedValue({ data: [], error: null });
  mocks.admin.mockReturnValue({
    rpc: mocks.rpc,
    from: vi.fn(() => ({
      select: () => ({
        or: () => ({
          limit: mocks.blocks,
        }),
      }),
    })),
  });
  mocks.findMember.mockResolvedValue({
    id: memberId,
    display_name: "Alice",
    accepts_requests: true,
    name_revision: 1,
  });
  mocks.findLocation.mockResolvedValue({});
});

describe("location and time zone validation", () => {
  it("validates place ids and names", () => {
    expect(validPlaceId("tx:austin")).toBe("tx:austin");
    expect(validPlaceId("ny:new york")).toBe("ny:new york");
    expect(validPlaceId("TX:Austin")).toBeNull();
    expect(validPlaceId("austin")).toBeNull();
    expect(validPlaceId("tx:" + "a".repeat(80))).toBeNull();
    expect(validPlaceId(null)).toBeNull();

    expect(validPlaceName("Austin, TX")).toBe("Austin, TX");
    expect(validPlaceName("  ")).toBeNull();
    expect(validPlaceName("x".repeat(81))).toBeNull();
  });

  it("validates IANA time zones including cross-engine aliases via Intl.DateTimeFormat", () => {
    for (const tz of [
      "America/New_York",
      "America/Chicago",
      "America/Phoenix",
      "America/Indiana/Indianapolis",
      "Pacific/Honolulu",
      "Europe/London",
      "Europe/Kyiv",
      "Asia/Kolkata",
      "Asia/Calcutta",
      "Asia/Tokyo",
      "Australia/Sydney",
      "UTC",
    ]) {
      expect(validTimeZone(tz), tz).toBe(tz);
    }
    for (const bad of [
      "",
      " ",
      " America/Chicago",
      "America/Not_A_City",
      "Mars/Olympus_Mons",
      "EST",
      "../etc/passwd",
      "a".repeat(65),
      null,
      123,
    ]) {
      expect(validTimeZone(bad), String(bad)).toBeNull();
    }
  });

  it("keeps validChatMember true with a well-shaped zone this engine cannot format", () => {
    expect(validTimeZoneShape("Mars/Olympus_Mons")).toBe("Mars/Olympus_Mons");
    expect(validTimeZone("Mars/Olympus_Mons")).toBeNull();
    expect(
      validChatMember({
        id: memberId,
        display_name: "Alice",
        accepts_requests: true,
        name_revision: 1,
        time_zone: "Mars/Olympus_Mons",
        profile_revision: 2,
      }),
    ).toBe(true);
    expect(
      validChatMember({
        id: memberId,
        display_name: "Alice",
        accepts_requests: true,
        time_zone: "not valid!",
      }),
    ).toBe(false);
    expect(
      validChatMember({
        id: memberId,
        display_name: "Alice",
        accepts_requests: true,
        profile_revision: -1,
      }),
    ).toBe(false);
  });

  it("merges name_revision and profile_revision independently in newerChatMember", () => {
    const saved = {
      id: memberId,
      display_name: "Alice",
      accepts_requests: true,
      name_revision: 1,
      place_id: "tx:austin",
      place_name: "Austin, TX",
      time_zone: "America/Chicago",
      show_city: true,
      profile_revision: 2,
    };
    // Stale cached row from another instance (lower profile_revision) cannot overwrite Austin.
    const stale = {
      id: memberId,
      display_name: "Alice",
      accepts_requests: true,
      name_revision: 1,
      place_id: "co:denver",
      place_name: "Denver, CO",
      time_zone: "America/Denver",
      profile_revision: 1,
    };
    expect(newerChatMember(saved, stale)).toEqual(saved);

    // Clearing bumps profile_revision: a stale cache with the old city cannot resurrect it.
    const cleared = {
      id: memberId,
      display_name: "Alice",
      accepts_requests: true,
      name_revision: 1,
      profile_revision: 3,
    };
    expect(newerChatMember(cleared, saved)).toEqual(cleared);

    // Rename response (higher name_revision, no location/profile_revision) preserves saved location.
    const renamed = {
      id: memberId,
      display_name: "Alice New",
      accepts_requests: true,
      name_revision: 2,
    };
    expect(newerChatMember(saved, renamed)).toEqual({
      ...saved,
      display_name: "Alice New",
      name_revision: 2,
    });
  });

  it("parses and normalizes location payloads", () => {
    expect(
      parseLocationPayload({
        place: { id: "tx:austin", name: "Ignored Client Name" },
        timeZone: "Asia/Kolkata",
        showCity: true,
      }),
    ).toEqual({ ok: true, placeId: "tx:austin", timeZone: "Asia/Kolkata", showCity: true });

    // Non-US member: time zone without city forces showCity false.
    expect(
      parseLocationPayload({ place: null, timeZone: "Europe/Kyiv", showCity: true }),
    ).toEqual({ ok: true, placeId: null, timeZone: "Europe/Kyiv", showCity: false });

    // Clearing sets all three to null/false.
    expect(parseLocationPayload({ action: "clear" })).toEqual({
      ok: true,
      placeId: null,
      timeZone: null,
      showCity: false,
    });

    // Automatic (empty string) clears time zone.
    expect(parseLocationPayload({ place: null, timeZone: "", showCity: false })).toEqual({
      ok: true,
      placeId: null,
      timeZone: null,
      showCity: false,
    });

    // Rejects invalid time zone, invalid place id, non-boolean showCity.
    expect(parseLocationPayload({ place: null, timeZone: "Mars/Base", showCity: false }).ok).toBe(false);
    expect(parseLocationPayload({ place: { id: "BAD" }, timeZone: null, showCity: false }).ok).toBe(false);
    expect(parseLocationPayload({ place: null, timeZone: null, showCity: "yes" }).ok).toBe(false);
  });

  it("groups IANA zones with browser zone first, no duplicates, and preserves unlisted saved zones", () => {
    const groups = buildTimeZoneOptionGroups(
      "Europe/London",
      "Mars/Olympus_Mons",
      new Date("2026-12-15T12:00:00Z"),
    );
    expect(groups[0].label).toBe("This device");
    expect(groups[0].options).toHaveLength(1);
    expect(groups[0].options[0].value).toBe("Europe/London");
    expect(groups[1].label).toBe("United States");
    const values = groups.flatMap((g) => g.options.map((o) => o.value));
    expect(new Set(values).size).toBe(values.length);
    expect(values).toContain("America/Chicago");
    expect(values).toContain("Mars/Olympus_Mons");
    expect(values).toContain("UTC");
  });
});

describe("resolveBalloonsPlace (pure decision)", () => {
  const austin = { id: "tx:austin", name: "Austin, TX" };
  const denver = { id: "co:denver", name: "Denver", zone: "America/Denver" };

  it("lets a device local choice win over a saved profile city", () => {
    expect(resolveBalloonsPlace({ local: true }, austin)).toEqual({ kind: "local" });
  });

  it("lets a device typed place win over a saved profile city", () => {
    expect(resolveBalloonsPlace({ local: false, place: denver }, austin)).toEqual({
      kind: "device-place",
      place: denver,
    });
  });

  it("uses the saved profile city without attaching any separate saved time_zone", () => {
    const result = resolveBalloonsPlace({}, austin);
    expect(result).toEqual({
      kind: "profile-place",
      place: { id: "tx:austin", name: "Austin, TX" },
    });
    expect("zone" in (result as { place: Record<string, unknown> }).place).toBe(false);
  });

  it("treats saved New York, NY or nothing saved as default", () => {
    expect(resolveBalloonsPlace({}, { id: "ny:new york", name: "New York, NY" })).toEqual({
      kind: "default",
    });
    expect(resolveBalloonsPlace({}, null)).toEqual({ kind: "default" });
    expect(resolveBalloonsPlace({}, undefined)).toEqual({ kind: "default" });
  });
});

describe("/api/chat/member/location route and token isolation", () => {
  it("is excluded from personal API token and agent token allow-lists", () => {
    expect(chatApiRouteAllowed("/api/chat/member/location")).toBe(false);
    expect(chatAgentRouteAllowed("/api/chat/member/location")).toBe(false);
  });

  it("reads the member's own saved location on GET via findChatMemberLocation", async () => {
    mocks.findLocation.mockResolvedValue({
      place_id: "tx:austin",
      place_name: "Austin, TX",
      time_zone: "Asia/Kolkata",
      show_city: true,
      profile_revision: 2,
    });
    const res = await GET(new NextRequest("https://chat.example.test/api/chat/member/location"));
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({
      place: { id: "tx:austin", name: "Austin, TX" },
      timeZone: "Asia/Kolkata",
      showCity: true,
    });
  });

  it("never returns private location fields from GET /api/chat/member for API or agent tokens", async () => {
    mocks.auth.mockResolvedValue({ ...signedInMember, apiToken: true });
    const res = await getMemberRoute(new NextRequest("https://chat.example.test/api/chat/member"));
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.member).toEqual({
      id: memberId,
      display_name: "Alice",
      accepts_requests: true,
      name_revision: 1,
    });
    for (const key of ["place_id", "place_name", "time_zone", "show_city", "profile_revision"]) {
      expect(body.member[key]).toBeUndefined();
    }
    expect(mocks.findLocation).not.toHaveBeenCalled();
  });

  it("saves a valid city taking the canonical name from the site's list, bumps profile_revision, and clears missing memo", async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        id: memberId,
        display_name: "Alice",
        accepts_requests: true,
        name_revision: 1,
        avatar_path: null,
        place_id: "tx:austin",
        place_name: "Austin, TX",
        time_zone: "Asia/Kolkata",
        show_city: true,
        profile_revision: 3,
      },
      error: null,
    });
    const res = await postReq({
      place: { id: "tx:austin", name: "Forged City Name" },
      timeZone: "Asia/Kolkata",
      showCity: true,
    });
    expect(res.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("chat_member_set_location", {
      p_account: accountId,
      p_place_id: "tx:austin",
      p_place_name: "Austin, TX",
      p_time_zone: "Asia/Kolkata",
      p_show_city: true,
    });
    expect(mocks.clearMissingMemo).toHaveBeenCalledTimes(1);
    expect(mocks.forgetUser).toHaveBeenCalledWith(accountId);
    const body = await res.json();
    expect(body.place).toEqual({ id: "tx:austin", name: "Austin, TX" });
    expect(body.timeZone).toBe("Asia/Kolkata");
    expect(body.showCity).toBe(true);
    expect(body.member.profile_revision).toBe(3);
  });

  it("returns 400 (not 503) on a Postgres check-constraint violation even if message names a column", async () => {
    mocks.rpc.mockResolvedValue({
      data: null,
      error: { code: "23514", message: 'new row violates check constraint "longboard_chat_members_time_zone_check"' },
    });
    const res = await postReq({ place: null, timeZone: "UTC", showCity: false });
    expect(res.status).toBe(400);
  });

  it("rejects unknown place ids and invalid time zones with 400", async () => {
    expect((await postReq({ place: { id: "tx:not a real town" }, timeZone: null, showCity: false })).status).toBe(400);
    expect((await postReq({ place: null, timeZone: "Fake/Zone", showCity: false })).status).toBe(400);
    expect(mocks.rpc).not.toHaveBeenCalled();
  });

  it("clears all three fields back to null/false and keeps profile_revision", async () => {
    mocks.rpc.mockResolvedValue({
      data: {
        id: memberId,
        display_name: "Alice",
        accepts_requests: true,
        name_revision: 1,
        avatar_path: null,
        place_id: null,
        place_name: null,
        time_zone: null,
        show_city: false,
        profile_revision: 4,
      },
      error: null,
    });
    const res = await postReq({ action: "clear" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.place).toBeNull();
    expect(body.timeZone).toBeNull();
    expect(body.showCity).toBe(false);
    expect(body.member.profile_revision).toBe(4);
  });

  it("searches U.S. places via POST body for any chat member without requiring Gainers", async () => {
    const res = await postReq({ action: "search", q: "Austin, TX" });
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.places).toEqual([{ id: "tx:austin", name: "Austin", label: "Austin, TX" }]);
    expect(JSON.stringify(body).toLowerCase()).not.toMatch(/census|gazetteer|source/);
  });

  it("returns public city only when visible and not blocked, and enforces per-user rate limit", async () => {
    mocks.rpc.mockResolvedValue({ data: [{ member_id: otherMemberId, place_name: "Austin, TX" }], error: null });
    const res = await postReq({ action: "public_city", memberId: otherMemberId });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ city: "Austin, TX" });

    // Blocked in either direction -> returns { city: null } and skips RPC.
    mocks.rpc.mockClear();
    mocks.blocks.mockResolvedValueOnce({ data: [{ blocker_id: otherMemberId }], error: null });
    const blocked = await postReq({ action: "public_city", memberId: otherMemberId });
    expect(blocked.status).toBe(200);
    expect(await blocked.json()).toEqual({ city: null });
    expect(mocks.rpc).not.toHaveBeenCalled();

    // Per-user rate limit: 60 lookups per minute, 61st returns 429.
    resetPublicCityLimit();
    for (let i = 0; i < PUBLIC_CITY_LIMIT; i++) {
      expect((await postReq({ action: "public_city", memberId: otherMemberId })).status).toBe(200);
    }
    expect((await postReq({ action: "public_city", memberId: otherMemberId })).status).toBe(429);
    const now = Date.now();
    expect(publicCityAllowed("other-user", now)).toBe(true);
    expect(publicCityAllowed(accountId, now + PUBLIC_CITY_WINDOW_MS + 1)).toBe(true);
  });

  it("blocks signed-out, cross-origin, bot, API token, and agent token callers on GET and POST", async () => {
    mocks.origin.mockReturnValueOnce(false);
    expect((await postReq({ action: "clear" })).status).toBe(403);

    mocks.auth.mockResolvedValueOnce({ ok: false, status: 401, error: "sign_in_required" });
    expect((await postReq({ action: "clear" })).status).toBe(401);

    for (const authOverride of [
      { ...signedInMember, access: { ...signedInMember.access, botRooms: ["social"] } },
      { ...signedInMember, apiToken: true },
      { ...signedInMember, agent: { id: "ag1", name: "Agent", ownerId: accountId } },
    ]) {
      mocks.auth.mockResolvedValueOnce(authOverride);
      expect((await GET(new NextRequest("https://chat.example.test/api/chat/member/location"))).status).toBe(403);
      mocks.auth.mockResolvedValueOnce(authOverride);
      expect((await postReq({ action: "clear" })).status).toBe(403);
      mocks.auth.mockResolvedValueOnce(authOverride);
      expect((await postReq({ action: "public_city", memberId: otherMemberId })).status).toBe(403);
    }
  });
});

describe("webinar calendar and message timestamps with saved time zone", () => {
  it("formats webinar occurrences and schedules in Central when null or unsupported, and in saved zone when valid", () => {
    const now = new Date("2026-12-10T18:00:00Z");
    const startUtc = localWallTimeToUtc("2026-12-14", "07:15:00", "America/Chicago");
    expect(formatOccurrenceInZone({ startUtc }, now, null)).toBe("Mon, Dec 14 at 7:15 AM Central time");
    expect(formatOccurrenceInZone({ startUtc }, now, "Mars/Olympus_Mons")).toBe("Mon, Dec 14 at 7:15 AM Central time");
    expect(formatOccurrenceInZone({ startUtc }, now, "America/New_York")).toBe("Mon, Dec 14 at 8:15 AM EST");
    expect(formatOccurrenceInZone({ startUtc }, now, "America/Los_Angeles")).toBe("Mon, Dec 14 at 5:15 AM PST");

    const series = { weekdays: [1, 3], start_time: "07:15:00", timezone: "America/Chicago" };
    expect(formatSeriesScheduleInZone(series, null, now)).toBe("Mondays and Wednesdays at 7:15 AM Central");
    expect(formatSeriesScheduleInZone(series, "Mars/Olympus_Mons", now)).toBe("Mondays and Wednesdays at 7:15 AM Central");
    expect(formatSeriesScheduleInZone(series, "America/New_York", now)).toBe("Mondays and Wednesdays at 8:15 AM EST");

    expect(formatTimeRangeInZone(7 * 60 + 15, 30, null)).toBe("7:15 to 7:45 AM Central time");
    expect(formatTimeRangeInZone(8 * 60 + 15, 30, "EST")).toBe("8:15 to 8:45 AM EST");

    const occ = {
      date: "2026-12-14",
      startMinutes: 22 * 60, // 10:00 PM Central = 04:00 next day in Europe/London (winter)
      durationMinutes: 60,
      title: "Late Session",
      roomSlug: "main",
      roomLabel: "LB",
      kind: "series" as const,
    };
    const fallbackBadZone = projectCalendarToZone({
      occurrences: [occ],
      todayCentral: "2026-12-14",
      nowMinutesCentral: 12 * 60,
      timeZone: "Mars/Olympus_Mons",
    });
    expect(fallbackBadZone.tzNote).toBe("All times in Central time");
    expect(fallbackBadZone.occurrences[0].date).toBe("2026-12-14");
    expect(fallbackBadZone.occurrences[0].startMinutes).toBe(22 * 60);

    const london = projectCalendarToZone({
      occurrences: [occ],
      todayCentral: "2026-12-14",
      nowMinutesCentral: 12 * 60,
      timeZone: "Europe/London",
      zoneLabel: "GMT",
    });
    expect(london.tzNote).toBe("All times in GMT");
    expect(london.captionTz).toBe("GMT");
    expect(london.occurrences[0].date).toBe("2026-12-15");
    expect(london.occurrences[0].startMinutes).toBe(4 * 60);
    expect(london.occurrences[0].zoneShort).toBe("GMT");
    expect(formatChipAriaLabel(london.occurrences[0], london.occurrences[0].zoneShort)).toContain("4:00 AM GMT");
  });

  it("formats chat timestamps and day dividers in a saved time zone when provided", () => {
    const now = new Date("2026-10-14T18:00:00Z"); // 14:00 EDT / 18:00 UTC / 03:00 Oct 15 Tokyo
    const iso = "2026-10-14T16:05:00Z"; // 12:05 EDT, 01:05 Oct 15 Tokyo
    expect(chatTimestamp(iso, now, { timeZone: "America/New_York" })).toBe("12:05");
    expect(chatTimestamp(iso, now, { timeZone: "Asia/Tokyo" })).toBe("01:05");
    expect(chatTimestamp(iso, now, { withDate: true, timeZone: "Asia/Tokyo" })).toBe("Oct 15, 01:05");
    expect(chatTimestampTitle(iso, "UTC")).toContain("UTC");

    // 2026-10-14T02:00:00Z is Oct 13 22:00 in New York ("Yesterday"), but Oct 14 02:00 in UTC ("Today").
    const boundary = "2026-10-14T02:00:00Z";
    expect(chatDayLabel(boundary, now, "America/New_York")).toBe("Yesterday");
    expect(chatDayLabel(boundary, now, "UTC")).toBe("Today");

    const placementNy = chatMessagePlacement(
      { created_at: "2026-10-14T03:58:00Z", member_id: "m1" }, // Oct 13 23:58 EDT
      { created_at: "2026-10-14T04:01:00Z", member_id: "m1" }, // Oct 14 00:01 EDT
      { timeZone: "America/New_York" },
    );
    expect(placementNy.continued).toBe(false);
    expect(placementNy.day).not.toBeNull();

    const placementUtc = chatMessagePlacement(
      { created_at: "2026-10-14T03:58:00Z", member_id: "m1" },
      { created_at: "2026-10-14T04:01:00Z", member_id: "m1" },
      { timeZone: "UTC" },
    );
    expect(placementUtc.continued).toBe(true);
    expect(placementUtc.day).toBeNull();
  });
});
