// The BSC Inner Circle room ("bsc-inner-circle"): the members-only Q&A and masterclasses.
import { describe, expect, it } from "vitest";
import {
  allowedChatRooms,
  allowedChatSearchRooms,
  canAccessChatRoom,
  canWriteChatRoom,
  innerCircleRoomAccess,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import { innerCircleReturnPath } from "@/lib/chatLoginPage";
import { chatPushNotification } from "@/lib/chatPushPreview";
import { sidebarGroupsFor } from "@/lib/chatSidebarGroups";
import { isStageRoom, isWebinarScheduleRoom } from "@/lib/chatStageLive";
import { stageCopyRooms } from "@/lib/chatStageNotify";
import { INNER_CIRCLE_ENTITLEMENT } from "@/lib/memberAccess";
import { parseJoinNext } from "@/lib/members/doors";
import { CHAT_ROOMS, isAnnouncementRoom, parseChatRoom, roomHiddenWhenLocked, roomRepliesOff } from "@/lib/publicChat";
import { STAGE_ROOM_OPTIONS } from "@/lib/webinarCalendar/validate";

const ROOM = "bsc-inner-circle" as const;
const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const club = ["gainers", "club-room", "reader"];
const innerCircle: ChatEntitlements = { ...none, member: [...club, INNER_CIRCLE_ENTITLEMENT] };
const browser = {};

describe("who can open it", () => {
  it("an Inner Circle member reads, posts and searches there, and still lands in the club room first", () => {
    expect(innerCircleRoomAccess(innerCircle)).toBe(true);
    expect(canAccessChatRoom(innerCircle, ROOM)).toBe(true);
    expect(canWriteChatRoom(innerCircle, ROOM, browser)).toBe(true);
    expect(allowedChatSearchRooms(innerCircle)).toContain(ROOM);
    const before = allowedChatRooms({ ...innerCircle, member: club });
    expect(allowedChatRooms(innerCircle).filter((room) => room !== ROOM)).toEqual(before);
    expect(allowedChatRooms(innerCircle)[0]).toBe(before[0]);
  });
  it("an admin can open it", () => {
    expect(canAccessChatRoom({ longboard: true, shortscout: false, admin: true }, ROOM)).toBe(true);
  });
  it.each<[string, ChatEntitlements]>([
    ["the club without the Inner Circle", { ...none, member: club }],
    ["IC Short Sellers", { ...none, member: ["ic"] }],
    ["Longboard", { ...none, longboard: true, boardroom: true }],
    ["SS Mastermind", { ...none, shortscout: true, shortscoutMember: true }],
    ["Longboard and SS Mastermind", { ...none, longboard: true, boardroom: true, shortscout: true }],
    ["Rockwell", { ...none, member: ["rockwell"] }],
    ["a webinar guest", { ...none, member: ["public-webinar"] }],
    ["nobody", none],
    ["a bot with the key but not the room", { ...innerCircle, botRooms: ["main"] }],
  ])("%s cannot, and never sees that it is there", (_name, access) => {
    expect(innerCircleRoomAccess(access)).toBe(false);
    expect(canAccessChatRoom(access, ROOM)).toBe(false);
    expect(canWriteChatRoom(access, ROOM, browser)).toBe(false);
    expect(allowedChatSearchRooms(access)).not.toContain(ROOM);
    const rows = sidebarGroupsFor(allowedChatRooms(access)).flatMap((group) => group.rows.map((row) => row.slug));
    expect(rows).not.toContain(ROOM);
  });
});

describe("what kind of room", () => {
  it("is a conversation room with live video, under Booker Stock Club", () => {
    expect(parseChatRoom(ROOM)).toBe(ROOM);
    expect(CHAT_ROOMS.find((room) => room.slug === ROOM)?.label).toBe("BSC Inner Circle");
    expect(roomHiddenWhenLocked(ROOM)).toBe(true);
    expect(isAnnouncementRoom(ROOM)).toBe(false);
    expect(roomRepliesOff(ROOM)).toBe(false);
    expect(isStageRoom(ROOM)).toBe(true);
    expect(isWebinarScheduleRoom(ROOM)).toBe(true);
    expect(STAGE_ROOM_OPTIONS).toContainEqual({ slug: ROOM, label: "BSC Inner Circle" });
    const group = sidebarGroupsFor(allowedChatRooms(innerCircle)).find((known) => known.fold === "club");
    expect(group?.rows.map((row) => [row.slug, row.short ?? row.label, row.locked])).toEqual([
      ["club", "Alerts + Webinars", false],
      [ROOM, "BSC Inner Circle", false],
      ["club-recordings", "Recordings", false],
    ]);
  });
  it("its live notice stays in the room, and no other room's notice is copied in", () => {
    expect(stageCopyRooms(ROOM)).toEqual([]);
    for (const room of CHAT_ROOMS) expect(stageCopyRooms(room.slug), room.slug).not.toContain(ROOM);
  });
  it("a phone alert names it", () => {
    expect(chatPushNotification({ preview: "sender", kind: "room", room: ROOM, category: "reply", sender: "Rob" }).title).toContain("BSC Inner Circle");
  });
});

describe("the link members get by email", () => {
  it("rides through the club's email sign-in, with and without live video", () => {
    expect(innerCircleReturnPath(ROOM, undefined)).toBe("/chat?room=bsc-inner-circle");
    expect(innerCircleReturnPath(ROOM, "1")).toBe("/chat?room=bsc-inner-circle&stage=1");
    expect(parseJoinNext(innerCircleReturnPath(ROOM, undefined))).toBe("/chat?room=bsc-inner-circle");
    expect(parseJoinNext(innerCircleReturnPath(ROOM, "1"))).toBe("/chat?room=bsc-inner-circle&stage=1");
  });
  it("no other room and no longer address does", () => {
    expect(innerCircleReturnPath("club", "1")).toBeNull();
    for (const bad of ["/chat?room=admins", "/chat?room=bsc-inner-circle&stage=2", "/chat?room=bsc-inner-circle&next=//x.test", "https://x.test/chat?room=bsc-inner-circle"]) expect(parseJoinNext(bad)).toBeNull();
  });
});
