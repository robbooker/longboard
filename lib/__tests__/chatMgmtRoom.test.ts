// The private Mgmt chat room ("mgmt"): only the people holding the "mgmt-team" grant, and a bot
// account that lists the room. The admin role alone does not open it.
import { describe, expect, it } from "vitest";
import {
  allowedChatRooms,
  allowedChatSearchRooms,
  allowedSummaryRooms,
  canAccessChatRoom,
  canStartChatPost,
  canWriteChatRoom,
  mgmtRoomAccess,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import { CHAT_HELPER_ROOMS } from "@/lib/chatHelperActions";
import { ANNOUNCE_ROOMS, parseAnnouncementRequest } from "@/lib/chatLongboardBot";
import { chatPushNotification } from "@/lib/chatPushPreview";
import { sidebarGroupsFor } from "@/lib/chatSidebarGroups";
import { stageCopyRooms } from "@/lib/chatStageNotify";
import { isStageRoom, isWebinarScheduleRoom } from "@/lib/chatStageLive";
import { buildGoLiveWebinars } from "@/lib/chatWebinarSchedule";
import { buildWebinarFacts } from "@/lib/chatHelperWebinars";
import { STAGE_ROOM_OPTIONS, validateDateCreate, validateSeriesCreate, validateSeriesUpdate } from "@/lib/webinarCalendar/validate";
import { parseSummaryCommand } from "@/lib/chatSummaryCommand";
import { ENTITLEMENTS } from "@/lib/memberAccess";
import { KNOWN_ACCESS_KEYS, accessLabel } from "@/lib/members/labels";
import { CHAT_ROOMS, isAnnouncementRoom, parseChatRoom, roomHasSummaries, roomHiddenWhenLocked } from "@/lib/publicChat";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const admin: ChatEntitlements = { longboard: true, boardroom: true, shortscout: true, admin: true };
const team: ChatEntitlements = { ...admin, member: ["mgmt-team"] };
const outsiders: Array<[string, ChatEntitlements]> = [
  ["an admin without the grant", admin],
  ["an admin with every other grant", { ...admin, member: ["rockwell", "ic", "ss-mastermind", "club-room", "gainers", "reader", "public-webinar"] }],
  ["a Boardroom member", { longboard: true, boardroom: true, shortscout: false, admin: false }],
  ["a ShortScout mastermind", { ...none, shortscout: true }],
  ["a Rockwell member", { ...none, member: ["rockwell"] }],
  ["an IC member", { ...none, member: ["ic"] }],
  ["a club member", { ...none, member: ["gainers", "club-room"] }],
  ["a public webinar guest", { ...none, member: ["public-webinar"] }],
  ["a bot that does not list it", { ...none, botRooms: ["developers"] }],
  ["a bot handed the grant", { ...none, botRooms: ["developers"], member: ["mgmt-team"] }],
  ["nobody", none],
];
const browser = { apiToken: false };

describe("the room", () => {
  it("is a known room named Mgmt chat", () => {
    expect(CHAT_ROOMS.find((room) => room.slug === "mgmt")?.label).toBe("Mgmt chat");
    expect(parseChatRoom("mgmt")).toBe("mgmt");
    expect(ENTITLEMENTS.mgmtTeam).toBe("mgmt-team");
  });
});

describe("who can open it", () => {
  it.each(outsiders)("%s cannot", (_name, access) => {
    expect(mgmtRoomAccess(access)).toBe(false);
    expect(canAccessChatRoom(access, "mgmt")).toBe(false);
    expect(allowedChatRooms(access)).not.toContain("mgmt");
    expect(canWriteChatRoom(access, "mgmt", browser)).toBe(false);
    expect(sidebarGroupsFor(allowedChatRooms(access), { isAdmin: access.admin }).flatMap((g) => g.rows.map((r) => r.slug))).not.toContain("mgmt");
  });
  it("an admin with the grant can, and keeps every other room in the same order", () => {
    expect(mgmtRoomAccess(team)).toBe(true);
    expect(allowedChatRooms(team)).toEqual(CHAT_ROOMS.map((room) => room.slug));
    expect(allowedChatRooms(admin)).toEqual(CHAT_ROOMS.map((room) => room.slug).filter((slug) => slug !== "mgmt"));
    expect(canWriteChatRoom(team, "mgmt", browser)).toBe(true);
    expect(canStartChatPost(team, "mgmt", browser)).toBe(true);
  });
  it("a non-admin with the grant can, and it is never their first room", () => {
    const member: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false, member: ["mgmt-team"] };
    expect(allowedChatRooms(member).at(-1)).toBe("mgmt");
    expect(allowedChatRooms(member)[0]).toBe("main");
    expect(canWriteChatRoom(member, "mgmt", browser)).toBe(true);
    expect(allowedChatRooms(member)).not.toContain("admins");
  });
  it("a bot account that lists it can open it and post there (Booker Bot)", () => {
    const bot: ChatEntitlements = { ...none, botRooms: ["mgmt"] };
    expect(allowedChatRooms(bot)).toEqual(["mgmt"]);
    expect(canWriteChatRoom(bot, "mgmt")).toBe(true);
    expect(canStartChatPost(bot, "mgmt")).toBe(true);
  });
});

describe("what kind of room", () => {
  it("is an ordinary conversation room, hidden from everyone who cannot open it", () => {
    expect(isAnnouncementRoom("mgmt")).toBe(false);
    expect(roomHiddenWhenLocked("mgmt")).toBe(true);
  });
  it("offers live video (for test broadcasts), told in the room alone", () => {
    expect(isStageRoom("mgmt")).toBe(true);
    expect(stageCopyRooms("mgmt")).toEqual([]);
  });
  it("has no webinar schedule: not an option, refused when asked for, ignored if a row ever names it", () => {
    expect(isWebinarScheduleRoom("mgmt")).toBe(false);
    expect(STAGE_ROOM_OPTIONS.map((option) => option.slug)).not.toContain("mgmt");
    expect(STAGE_ROOM_OPTIONS.map((option) => option.slug)).toContain("admins");
    const series = { room_slug: "mgmt", title: "Private test", weekdays: [1], start_time: "07:00", duration_minutes: 30, starts_on: "2026-12-21" };
    expect(validateSeriesCreate(series)).toMatchObject({ ok: false, error: "invalid_room" });
    expect(validateSeriesCreate({ ...series, room_slug: "club" })).toMatchObject({ ok: true });
    expect(validateSeriesUpdate({ room_slug: "mgmt" }, { starts_on: "2026-12-21", ends_on: null })).toMatchObject({ ok: false, error: "invalid_room" });
    expect(validateDateCreate({ kind: "extra", room_slug: "mgmt", title: "Private test", on_date: "2026-12-22", start_time: "19:00", duration_minutes: 30 })).toMatchObject({ ok: false, error: "invalid_room" });
    // A row that named the room anyway makes no "Go live" row (that list is read by every admin).
    const row = { id: "s-mgmt", room_slug: "mgmt", title: "Private test", weekdays: [1, 2, 3, 4, 5, 6, 7], start_time: "07:00:00", duration_minutes: 30, timezone: "America/Chicago", starts_on: "2026-11-01", ends_on: null, active: true, updated_at: "2026-11-01T00:00:00.000Z" };
    const now = Date.parse("2026-12-01T18:00:00Z");
    expect(buildGoLiveWebinars([row], [], now)).toEqual([]);
    expect(buildGoLiveWebinars([{ ...row, room_slug: "club" }], [], now).map((item) => item.slug)).toEqual(["club"]);
    // The Helper is told nothing about the room, even for someone who can open it and while it is live.
    const facts = buildWebinarFacts([], ["mgmt", "club"], new Date(now), new Set(["mgmt"]));
    expect(facts).not.toMatch(/mgmt/i);
  });
  it("has no summaries and no search", () => {
    expect(roomHasSummaries("mgmt")).toBe(false);
    expect(allowedSummaryRooms(team)).not.toContain("mgmt");
    expect(allowedChatSearchRooms(team)).not.toContain("mgmt");
    expect(parseSummaryCommand("/summary", "mgmt")).toEqual({ error: "Summaries are off for the Mgmt chat room." });
  });
  it("takes no announcements and no copied live-video notices, and the helper never names it", () => {
    expect(ANNOUNCE_ROOMS).not.toContain("mgmt");
    expect(parseAnnouncementRequest({ rooms: ["mgmt"], body: "Hi" })).toEqual({ ok: false, error: "room_not_allowed" });
    for (const room of CHAT_ROOMS) expect(stageCopyRooms(room.slug), room.slug).not.toContain("mgmt");
    expect(CHAT_HELPER_ROOMS.map((room) => room.slug)).not.toContain("mgmt");
  });
  it("names itself in a phone alert", () => {
    expect(chatPushNotification({ kind: "room", room: "mgmt", category: "mention", preview: "sender", sender: "Booker Bot" }).title).toBe("Mgmt chat mention - Booker Bot");
  });
  it("its grant can be given by hand on the members page", () => {
    expect(KNOWN_ACCESS_KEYS).toContain("mgmt-team");
    expect(accessLabel("mgmt-team")).toBe("Mgmt chat room");
  });
});
