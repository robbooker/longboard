// #541: the two Rockwell rooms. "rockwell" is a webinar room with open chat (as Webinars, #537);
// "rockwell-announcements" is its announcement room (as LB and SS Announcements), which also holds
// the recordings of Rockwell's webinars. The rules in lib/chatAccess.ts and the room lists; the
// database has the same rules (scripts/tests/chat-rockwell-rooms-database.mjs checks the real functions).
//  - who can open them: a member with the LB chat (Longboard, in the Boardroom), a member with the
//    SS chat (the ShortScout mastermind), a member with the "rockwell" entitlement, an admin. Not a
//    Longboard profile outside the Boardroom alone, not a ShortScout member of another paid tier
//    alone, not a Booker Stock Club buyer alone, not a bot account, nobody signed out;
//  - Rockwell: everyone who can open it posts and replies; it offers live video, search and summaries;
//  - Rockwell Announcements: admins post, members read and react; no live video, search or summaries;
//    a video link in a post there gets a player and becomes the recording on Rockwell's last notice;
//  - the live notice is told in Rockwell and, by one silent copy, in Rockwell Announcements, and
//    nowhere else; the Webinars every-room notice is not copied into either;
//  - a member without the rooms never sees them, not even as a locked row.
import { describe, expect, it } from "vitest";
import {
  allowedChatRooms,
  allowedChatSearchRooms,
  allowedSummaryRooms,
  canAccessChatRoom,
  canStartChatPost,
  canWriteChatRoom,
  rockwellRoomAccess,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import { AGENT_ROOMS } from "@/lib/chatAgents";
import { CARD_DEFINITIONS } from "@/lib/chatCards";
import { ANNOUNCE_ROOMS } from "@/lib/chatLongboardBot";
import { ENTITLEMENTS, isEntitlementKey } from "@/lib/memberAccess";
import { quadChoices } from "@/lib/chatQuad";
import { recordingVideosFromText } from "@/lib/chatRecordingVideos";
import { chatSearchScopes } from "@/lib/chatSearchScopes";
import { isStageRoom } from "@/lib/chatStageLive";
import { composeStageEndedNotice, composeStageLiveNotice, stageEndedNotice, stageLiveNotice, stageLivePush, stageWatchPath } from "@/lib/chatStageNotice";
import { stageRoomName } from "@/lib/chatStageNotify";
import { stageRecordingFromPost, stageRecordingRooms } from "@/lib/chatStageRecording";
import { parseSummaryCommand } from "@/lib/chatSummaryCommand";
import {
  CHAT_ROOMS,
  isAnnouncementRoom,
  isRecordingRoom,
  messageRepliesOff,
  parseChatRoom,
  roomHasSummaries,
  roomHiddenWhenLocked,
  roomPlaysRecordings,
  roomRepliesOff,
} from "@/lib/publicChat";

const ROOMS = ["rockwell", "rockwell-announcements"] as const;
const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const lb: ChatEntitlements = { ...none, longboard: true, boardroom: true };
const ss: ChatEntitlements = { ...none, shortscout: true };
const both: ChatEntitlements = { ...none, longboard: true, boardroom: true, shortscout: true };
const granted: ChatEntitlements = { ...none, member: ["rockwell"] };
const admin: ChatEntitlements = { ...none, longboard: true, admin: true };
const members: [string, ChatEntitlements][] = [
  ["an LB-only member in the Boardroom", lb],
  ["an SS-only (mastermind) member", ss],
  ["a Longboard profile outside the Boardroom with the SS chat", { ...none, longboard: true, shortscout: true }],
  ["a Longboard profile outside the Boardroom granted the entitlement", { ...none, longboard: true, member: ["rockwell"] }],
  ["a member with both the LB chat and the SS chat", both],
  ["a member granted the rockwell entitlement and nothing else", granted],
  ["an SS member of another paid tier granted the entitlement", { ...none, shortscoutMember: true, member: ["rockwell"] }],
  ["a Booker Stock Club buyer granted the entitlement", { ...none, member: ["club-room", "gainers", "rockwell"] }],
];
const outsiders: [string, ChatEntitlements][] = [
  ["someone with no membership (signed out resolves to no access at all)", none],
  ["a Longboard profile outside the Boardroom (no LB room)", { ...none, longboard: true, boardroom: false }],
  ["a Longboard profile whose Boardroom answer is missing (fails closed)", { ...none, longboard: true }],
  ["a Boardroom flag without a Longboard profile", { ...none, boardroom: true }],
  ["a Longboard profile outside the Boardroom on another paid ShortScout tier", { ...none, longboard: true, shortscoutMember: true }],
  ["an SS member of another paid tier only (Social, but no SS room)", { ...none, shortscoutMember: true }],
  ["a Booker Stock Club buyer only (club-room)", { ...none, member: ["club-room"] }],
  ["a Booker Stock Club buyer only (the Gainers rule)", { ...none, member: ["gainers", "reader"] }],
  ["an SS member of another paid tier who is also a club buyer", { ...none, shortscoutMember: true, member: ["club-room", "gainers"] }],
  ["a bot account that does not list the rooms, whatever its owner has", { ...both, member: ["rockwell"], botRooms: ["developers", "social"] }],
  ["an admin's bot account", { ...admin, botRooms: ["developers"] }],
];
const browser = {};
const token = { apiToken: true };
const agent = { apiToken: true, agent: { id: "a1" } };

describe("the rooms", () => {
  it("are known rooms, named Rockwell Webinar and Rockwell Announcements everywhere a room is named in full", () => {
    expect(CHAT_ROOMS.find((room) => room.slug === "rockwell")?.label).toBe("Rockwell Webinar");
    expect(chatSearchScopes(["rockwell"]).map((scope) => scope.label)).toEqual(["Rockwell Webinar"]);
    expect(CARD_DEFINITIONS.room.sources?.({ rooms: ["rockwell", "rockwell-announcements"], conversations: [] } as never).map((source) => source.label)).toEqual(["Rockwell Webinar", "Rockwell Announcements"]);
    expect(CARD_DEFINITIONS.video.sources?.({ rooms: ["rockwell"], conversations: [], stageVideo: true } as never).map((source) => source.label)).toEqual(["Rockwell Webinar live video"]);
    expect(CHAT_ROOMS.find((room) => room.slug === "rockwell-announcements")?.label).toBe("Rockwell Announcements");
    for (const room of ROOMS) expect(parseChatRoom(room)).toBe(room);
    expect(parseChatRoom("rockwell-recordings")).toBeNull();
  });
  it("the stage link is /chat?room=rockwell&stage=1, and the notice reads Rockwell Webinar is live now", () => {
    expect(composeStageLiveNotice(stageRoomName("rockwell"), "https://chat.example.test", "rockwell")).toBe("🔴 Rockwell Webinar is live now. Watch live: https://chat.example.test/chat?room=rockwell&stage=1");
    expect(composeStageEndedNotice(stageRoomName("rockwell"))).toBe("The live video in Rockwell Webinar has ended. The recording will follow.");
    expect(stageEndedNotice("The live video in Rockwell Webinar has ended. Watch the recording: https://streamyard.com/ecvw755fxizy")).toEqual({ roomName: "Rockwell Webinar", recordingUrl: "https://streamyard.com/ecvw755fxizy" });
    expect(stageLivePush(stageRoomName("rockwell"), "rockwell")).toMatchObject({ title: "Rockwell Webinar is live now", url: "/chat?room=rockwell&stage=1" });
    expect(stageWatchPath("rockwell")).toBe("/chat?room=rockwell&stage=1");
    expect(stageLiveNotice("🔴 Rockwell Webinar is live now. Watch live: https://chat.example.test/chat?room=rockwell&stage=1")).toMatchObject({ room: "rockwell", href: "/chat?room=rockwell&stage=1", roomName: "Rockwell Webinar" });
  });
  it("the entitlement key is 'rockwell'", () => {
    expect(ENTITLEMENTS.rockwell).toBe("rockwell");
    expect(isEntitlementKey("rockwell")).toBe(true);
  });
});

describe("who can open them: one rule for both rooms", () => {
  it.each(members)("%s has both", (_name, access) => {
    expect(rockwellRoomAccess(access)).toBe(true);
    for (const room of ROOMS) expect(canAccessChatRoom(access, room)).toBe(true);
  });
  it.each(outsiders)("%s has neither", (_name, access) => {
    expect(rockwellRoomAccess(access)).toBe(false);
    for (const room of ROOMS) {
      expect(canAccessChatRoom(access, room)).toBe(false);
      expect(canWriteChatRoom(access, room, browser)).toBe(false);
    }
    expect(allowedChatRooms(access).some((room) => room.startsWith("rockwell"))).toBe(false);
    expect(allowedChatSearchRooms(access)).not.toContain("rockwell");
  });
  it("an admin has both, as every room", () => {
    for (const room of ROOMS) expect(canAccessChatRoom(admin, room)).toBe(true);
  });
  it("the rule is either chat: the LB room alone is enough, the SS room alone is enough, and nothing less is", () => {
    expect(rockwellRoomAccess(lb)).toBe(true);
    expect(rockwellRoomAccess(ss)).toBe(true);
    expect(rockwellRoomAccess(both)).toBe(true);
    expect(rockwellRoomAccess({ ...none, longboard: true })).toBe(false);
    expect(rockwellRoomAccess({ ...none, shortscoutMember: true })).toBe(false);
    expect(rockwellRoomAccess({ ...none, member: ["club-room", "gainers"] })).toBe(false);
    // Without a grant it is exactly "has the LB room or has the SS room", whoever it is.
    for (const access of [none, lb, ss, both, { ...none, longboard: true }, { ...none, longboard: true, boardroom: false }, { ...none, boardroom: true }, { ...lb, shortscoutMember: true }, { ...none, shortscoutMember: true }, { ...none, member: ["club-room"] }] as ChatEntitlements[])
      expect(rockwellRoomAccess(access)).toBe(canAccessChatRoom(access, "main") || canAccessChatRoom(access, "shortscout"));
    // Everyone who has Webinars but not Rockwell: Longboard profiles outside the Boardroom, the other paid tiers and the club's buyers.
    for (const access of [{ ...none, longboard: true }, { ...none, shortscoutMember: true }, { ...none, member: ["club-room"] }, { ...none, member: ["gainers", "reader"] }] as ChatEntitlements[]) {
      expect(canAccessChatRoom(access, "webinars")).toBe(true);
      expect(rockwellRoomAccess(access)).toBe(false);
    }
  });
  it("an entitlement that was taken back or ended is no longer in the list, so the rooms go with it", () => {
    expect(rockwellRoomAccess({ ...none, member: [] })).toBe(false);
    expect(rockwellRoomAccess({ ...none, member: ["rockwells", "rock"] })).toBe(false);
  });
  it("a bot account has a room only when its own list names it (the existing rule); agents cannot be given either", () => {
    expect(canAccessChatRoom({ ...none, longboard: true, botRooms: ["rockwell"] }, "rockwell")).toBe(true);
    expect(rockwellRoomAccess({ ...both, botRooms: ["rockwell"] })).toBe(false);
    for (const room of ROOMS) expect(AGENT_ROOMS as readonly string[]).not.toContain(room);
  });
  it("the rooms come after the ones a member already had, so nobody's first room changes", () => {
    const rooms = allowedChatRooms(both);
    expect(rooms.slice(-9)).toEqual(["rockwell", "rockwell-announcements", "ic-chat", "ic-webinar", "ic-announcements", "short-selling-news", "options-alerts","sol-alerts", "public-webinar"]);
    expect(rooms[0]).toBe("main");
    expect(allowedChatRooms(granted)).toEqual(["rockwell", "rockwell-announcements", "options-alerts", "public-webinar"]);
  });
  it("a member without them never sees them, not even as a locked row; Admins, Mgmt chat, IC and Options Alerts are the only other such rooms", () => {
    expect(CHAT_ROOMS.map((room) => room.slug).filter(roomHiddenWhenLocked)).toEqual(["rockwell", "rockwell-announcements", "ic-chat", "ic-webinar", "ic-announcements", "short-selling-news", "options-alerts","sol-alerts", "bsc-inner-circle", "admins", "mgmt"]);
  });
});

describe("Rockwell: chat is open", () => {
  it.each([...members, ["an admin", admin] as [string, ChatEntitlements]])("%s posts and replies there", (_name, access) => {
    expect(canWriteChatRoom(access, "rockwell", browser)).toBe(true);
    expect(canStartChatPost(access, "rockwell", browser)).toBe(true);
  });
  it("is an ordinary room: not an announcement room, replies on, under any post", () => {
    expect(isAnnouncementRoom("rockwell")).toBe(false);
    expect(isRecordingRoom("rockwell")).toBe(false);
    expect(roomRepliesOff("rockwell")).toBe(false);
    expect(messageRepliesOff("rockwell", { bot_slug: null })).toBe(false);
  });
  it("as in Webinars, a member's own API token posts as the member; an agent cannot be given the room", () => {
    expect(canWriteChatRoom(granted, "rockwell", token)).toBe(true);
    expect(canWriteChatRoom({ ...granted, botRooms: ["social"] }, "rockwell", agent)).toBe(false);
  });
  it("offers live video, search and summaries, as Webinars does", () => {
    expect(isStageRoom("rockwell")).toBe(true);
    expect(allowedChatSearchRooms(granted)).toEqual(["rockwell", "public-webinar"]);
    expect(chatSearchScopes(allowedChatRooms(granted)).map((scope) => scope.value)).toEqual(["public-webinar", "rockwell"]);
    expect(chatSearchScopes(allowedChatRooms({ ...none, shortscoutMember: true })).map((scope) => scope.value)).not.toContain("rockwell");
    expect(roomHasSummaries("rockwell")).toBe(true);
    expect(allowedSummaryRooms(granted)).toContain("rockwell");
    expect(parseSummaryCommand("/summary rockwell", "social")).toEqual({ room: "rockwell" });
  });
  it("is offered in Dual, Quad and Six view and as a live-video card, only to those who have it", () => {
    const rooms = allowedChatRooms(granted);
    expect(quadChoices(rooms, [], [], true).map((choice) => choice.key)).toEqual(expect.arrayContaining(["room:rockwell", "video:rockwell", "room:rockwell-announcements"]));
    for (const outsider of [{ ...none, shortscoutMember: true }, { ...none, member: ["club-room", "gainers"] }] as ChatEntitlements[]) {
      const keys = quadChoices(allowedChatRooms(outsider), [], [], true).map((choice) => choice.key);
      expect(keys.some((key) => key.includes("rockwell"))).toBe(false);
      const options = { rooms: allowedChatRooms(outsider), conversations: [], stageVideo: true } as never;
      expect(CARD_DEFINITIONS.room.sources?.(options).some((source) => source.source.startsWith("rockwell"))).toBe(false);
      expect(CARD_DEFINITIONS.video.sources?.(options).some((source) => source.source.startsWith("rockwell"))).toBe(false);
    }
    const options = { rooms, conversations: [], stageVideo: true } as never;
    expect(CARD_DEFINITIONS.room.sources?.(options).map((source) => source.source)).toEqual(["public-webinar", "rockwell", "rockwell-announcements", "options-alerts"]);
    // (A live-video card is offered for every room a member can read; only a stage room is ever live.)
    expect(CARD_DEFINITIONS.video.sources?.(options).map((source) => source.source)).toContain("rockwell");
  });
});

describe("Rockwell Announcements: admins post", () => {
  it("is an announcement room like LB and SS Announcements, not a recordings room: no live video, search or summaries of its own", () => {
    expect(isAnnouncementRoom("rockwell-announcements")).toBe(true);
    expect(isRecordingRoom("rockwell-announcements")).toBe(false);
    expect(isStageRoom("rockwell-announcements")).toBe(false);
    expect(allowedChatSearchRooms(admin)).not.toContain("rockwell-announcements");
    expect(parseSummaryCommand("/summary rockwell-announcements", "social")).toHaveProperty("error");
    // Replies follow the other announcement rooms: the room allows them, and only an admin can write one.
    expect(roomRepliesOff("rockwell-announcements")).toBe(roomRepliesOff("lb-announcements"));
  });
  it.each(members)("%s cannot post or reply there", (_name, access) => {
    expect(canAccessChatRoom(access, "rockwell-announcements")).toBe(true);
    expect(canWriteChatRoom(access, "rockwell-announcements", browser)).toBe(false);
    expect(canStartChatPost(access, "rockwell-announcements", browser)).toBe(false);
    expect(canWriteChatRoom(access, "rockwell-announcements", token)).toBe(false);
  });
  it("an admin posts there", () => {
    expect(canWriteChatRoom(admin, "rockwell-announcements", browser)).toBe(true);
    expect(canStartChatPost(admin, "rockwell-announcements", browser)).toBe(true);
  });
  it("a video link in a post there gets a player card, as in the recordings rooms; a trade idea gets none", () => {
    expect(roomPlaysRecordings("rockwell-announcements")).toBe(true);
    expect(roomPlaysRecordings("rockwell")).toBe(false);
    for (const room of ["lb-announcements", "ss-announcements", "whats-new", "webinars", "social"] as const) expect(roomPlaysRecordings(room), room).toBe(false);
    for (const room of ["lb-recordings", "ss-recordings", "club-recordings"] as const) expect(roomPlaysRecordings(room), room).toBe(true);
    expect(recordingVideosFromText("rockwell-announcements", "12/1/26 | ROCKWELL WEBINAR: https://streamyard.com/ecvw755fxizy")).toEqual([
      { kind: "streamyard", id: "ecvw755fxizy", start: 0, embedUrl: "https://streamyard.com/e/ecvw755fxizy", label: "StreamYard video", title: "12/1/26 | ROCKWELL WEBINAR" },
    ]);
    expect(recordingVideosFromText("rockwell-announcements", "Replay https://youtu.be/dQw4w9WgXcQ").map((video) => video.kind)).toEqual(["youtube"]);
    expect(recordingVideosFromText("rockwell-announcements", "Trade idea: long ABCD over 4.20, stop 3.95. Chart: https://www.tradingview.com/x/abc123/")).toEqual([]);
    expect(recordingVideosFromText("rockwell", "Replay https://youtu.be/dQw4w9WgXcQ")).toEqual([]);
    expect(recordingVideosFromText("lb-announcements", "Replay https://youtu.be/dQw4w9WgXcQ")).toEqual([]);
  });
  it("holds the recordings of Rockwell's webinars, and of no other room; a post without a video link is left alone", () => {
    expect(stageRecordingRooms("rockwell-announcements")).toEqual(["rockwell"]);
    expect(stageRecordingRooms("rockwell")).toEqual([]);
    expect(stageRecordingRooms("club-recordings")).toEqual(["webinars", "club", "public-webinar"]);
    expect(stageRecordingFromPost("rockwell-announcements", "Tuesday's webinar https://youtu.be/dQw4w9WgXcQ")).toEqual({ room: "rockwell", url: "https://www.youtube.com/watch?v=dQw4w9WgXcQ" });
    expect(stageRecordingFromPost("rockwell-announcements", "Trade idea: long ABCD over 4.20, stop 3.95.")).toBeNull();
    expect(stageRecordingFromPost("rockwell-announcements", "Chart: https://www.tradingview.com/x/abc123/")).toBeNull();
    expect(stageRecordingFromPost("rockwell", "Replay https://youtu.be/dQw4w9WgXcQ")).toBeNull();
    // The other announcement rooms are still not recordings rooms.
    expect(stageRecordingFromPost("lb-announcements", "Replay https://youtu.be/dQw4w9WgXcQ")).toBeNull();
  });
  it("Longboard Bot may post in both rooms (that is how the live notice and its copy get there)", () => {
    for (const room of ROOMS) expect(ANNOUNCE_ROOMS).toContain(room);
  });
});
