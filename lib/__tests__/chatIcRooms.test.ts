// #550 IC Short Sellers: four rooms (ic-chat, ic-webinar, ic-announcements, short-selling-news),
// access rule, bot/admin write & 6,000-character digest in short-selling-news, notice isolation, and /join/ic door.
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  origin: vi.fn(() => true),
  auth: vi.fn(),
  rpc: vi.fn(),
  db: vi.fn(),
  sendEmail: vi.fn(async () => "sent"),
  createCode: vi.fn(async () => ({ ok: true as const, code: "73910456" })),
  redeemCode: vi.fn(async () => "ok" as const),
  claimIpSlot: vi.fn(async (): Promise<"ok" | "ip_rate_limited" | "unavailable"> => "ok"),
  joinStatus: vi.fn(async (): Promise<{ status: "ready" | "pending" | "none" | "longboard" }> => ({ status: "ready" })),
}));

vi.mock("next/server", async (original) => {
  const real = await original<typeof import("next/server")>();
  return { ...real, after: vi.fn() };
});
vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => mocks.db(),
  requestOriginAllowed: () => mocks.origin(),
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({ rpc: mocks.rpc }),
}));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEventAfterResponse: vi.fn() }));
vi.mock("@/lib/chatPush", () => ({ processChatPushJobs: vi.fn(async () => {}) }));
vi.mock("@/lib/members/join", async (original) => {
  const real = await original<typeof import("@/lib/members/join")>();
  return {
    ...real,
    sendJoinCodeEmail: mocks.sendEmail,
    createJoinCode: mocks.createCode,
    redeemJoinCode: mocks.redeemCode,
    claimJoinIpSlot: mocks.claimIpSlot,
    joinStatus: mocks.joinStatus,
  };
});

import {
  allowedChatRooms,
  allowedChatSearchRooms,
  allowedSummaryRooms,
  canAccessChatRoom,
  canCreateChatPolls,
  canStartChatPost,
  canUploadChatAttachments,
  canUseChatAi,
  canUseDirectMessages,
  canWriteChatRoom,
  icRoomAccess,
  isPublicOnlyAccount,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import { AGENT_ROOMS } from "@/lib/chatAgents";
import { CHAT_MESSAGE_MAX_LENGTH } from "@/lib/chatMessageLimit";
import { chatPushNotification } from "@/lib/chatPushPreview";
import { chatSearchScopes } from "@/lib/chatSearchScopes";
import { isStageRoom } from "@/lib/chatStageLive";
import { IC_ROOMS, stageCopyRooms } from "@/lib/chatStageNotify";
import { stageWatchPath } from "@/lib/chatStageNotice";
import { stageRecordingRooms } from "@/lib/chatStageRecording";
import { parseSummaryCommand } from "@/lib/chatSummaryCommand";
import {
  CHAT_ROOMS,
  isAnnouncementRoom,
  isRecordingRoom,
  parseChatRoom,
  roomHiddenWhenLocked,
  roomPlaysRecordings,
  roomRepliesOff,
} from "@/lib/publicChat";
import { canUseReader } from "@/lib/readerAccess";
import {
  JOIN_DOORS,
  doorHasEntitlement,
  doorLandingPath,
  doorLongboardLoginHref,
  parseJoinDoor,
} from "@/lib/members/doors";
import { buildJoinCodeEmail } from "@/lib/members/join";
import { POST as chatPost } from "@/app/api/chat/route";
import { POST as messagePost } from "@/app/api/chat/message/route";
import { POST as summaryPost } from "@/app/api/chat/summary/route";
import { POST as codePost } from "@/app/api/members/join/code/route";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const icOnly: ChatEntitlements = { ...none, member: ["ic"] };
const ssMastermind: ChatEntitlements = { ...none, shortscout: true };
const ssOtherTier: ChatEntitlements = { ...none, shortscoutMember: true };
const lbBoardroom: ChatEntitlements = { ...none, longboard: true, boardroom: true };
const lbOther: ChatEntitlements = { ...none, longboard: true, boardroom: false };
const clubOnly: ChatEntitlements = { ...none, member: ["gainers", "club-room", "reader"] };
const rockwellOnly: ChatEntitlements = { ...none, member: ["rockwell"] };
const publicOnly: ChatEntitlements = { ...none, member: ["public-webinar"] };
const admin: ChatEntitlements = { ...none, longboard: true, admin: true };
const newsBot: ChatEntitlements = { ...none, longboard: true, botRooms: ["short-selling-news", "shortscout"] };
const devBot: ChatEntitlements = { ...none, longboard: true, botRooms: ["developers"] };
const browser = {};

const postJson = (path: string, body: unknown) =>
  new NextRequest(`https://chat.example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  mocks.origin.mockReturnValue(true);
  mocks.joinStatus.mockResolvedValue({ status: "ready" });
  mocks.claimIpSlot.mockResolvedValue("ok");
  mocks.db.mockReturnValue({ rpc: mocks.rpc });
  mocks.rpc.mockImplementation(async (name: string, args: Record<string, unknown>) => {
    if (name === "send_chat_room_message") {
      return {
        data: {
          status: "sent",
          message: {
            id: "11111111-1111-4111-8111-111111111111",
            room_slug: args.p_room,
            body: args.p_body,
            author_label: "IC News Bot",
            created_at: new Date().toISOString(),
            memberships: ["bot"],
          },
        },
        error: null,
      };
    }
    return { data: { id: "11111111-1111-4111-8111-111111111111", body: args.p_body }, error: null };
  });
});

describe("#550 IC Short Sellers rooms & metadata", () => {
  it("registers all four rooms in order with expected labels, visibility, stage, recordings, search, summaries and push labels", () => {
    const slugs = CHAT_ROOMS.map((r) => r.slug);
    const start = slugs.indexOf("ic-chat");
    expect(slugs.slice(start, start + 4)).toEqual(["ic-chat", "ic-webinar", "ic-announcements", "short-selling-news"]);
    expect(CHAT_ROOMS.find((r) => r.slug === "ic-chat")?.label).toBe("IC Short Sellers Chat");
    expect(CHAT_ROOMS.find((r) => r.slug === "ic-webinar")?.label).toBe("IC Short Sellers Webinar");
    expect(CHAT_ROOMS.find((r) => r.slug === "ic-announcements")?.label).toBe("IC Short Sellers Announcements");
    expect(CHAT_ROOMS.find((r) => r.slug === "short-selling-news")?.label).toBe("Short Selling News");

    for (const slug of IC_ROOMS) {
      expect(parseChatRoom(slug)).toBe(slug);
      expect(roomHiddenWhenLocked(slug)).toBe(true);
      expect(AGENT_ROOMS as readonly string[]).not.toContain(slug);
    }

    expect(isStageRoom("ic-chat")).toBe(true);
    expect(isStageRoom("ic-webinar")).toBe(true);
    expect(isStageRoom("ic-announcements")).toBe(false);
    expect(isStageRoom("short-selling-news")).toBe(false);
    expect(stageWatchPath("ic-chat")).toBe("/chat?room=ic-chat&stage=1");
    expect(stageWatchPath("ic-webinar")).toBe("/chat?room=ic-webinar&stage=1");

    expect(isAnnouncementRoom("ic-chat")).toBe(false);
    expect(isAnnouncementRoom("ic-webinar")).toBe(false);
    expect(isAnnouncementRoom("ic-announcements")).toBe(true);
    expect(isAnnouncementRoom("short-selling-news")).toBe(true);

    expect(isRecordingRoom("ic-announcements")).toBe(false);
    expect(roomPlaysRecordings("ic-announcements")).toBe(true);
    expect(roomPlaysRecordings("short-selling-news")).toBe(false);
    expect(stageRecordingRooms("ic-announcements")).toEqual(["ic-chat"]);

    expect(roomRepliesOff("ic-chat")).toBe(false);
    expect(roomRepliesOff("ic-webinar")).toBe(false);
    expect(roomRepliesOff("ic-announcements")).toBe(false);
    expect(roomRepliesOff("short-selling-news")).toBe(true);

    expect(parseSummaryCommand("/summary ic-chat", "social")).toEqual({ room: "ic-chat" });
    expect(parseSummaryCommand("/summary ic-webinar", "social")).toEqual({ room: "ic-webinar" });
    expect(parseSummaryCommand("/summary ic-announcements", "social")).toHaveProperty("error");
    expect(parseSummaryCommand("/summary short-selling-news", "social")).toHaveProperty("error");
    expect(chatSearchScopes(IC_ROOMS).map((s) => s.value)).toEqual(["ic-chat", "ic-webinar"]);
    expect(chatPushNotification({ preview: "sender", kind: "room", room: "ic-chat", category: "mention", sender: "Rob" }).title).toBe(
      "IC Short Sellers Chat mention - Rob",
    );
    expect(chatPushNotification({ preview: "sender", kind: "room", room: "ic-webinar", category: "reply", sender: "Rob" }).title).toBe(
      "IC Short Sellers Webinar reply - Rob",
    );
  });
});

describe("#550 Access matrix & #549 gates", () => {
  it("grants ic-chat, ic-announcements, short-selling-news to IC-only, SS mastermind, and admins; opens ic-webinar to those plus all Longboard members; bots follow botRooms only", async () => {
    for (const [label, access, icExpected, webinarExpected] of [
      ["IC-only", icOnly, true, true],
      ["SS mastermind", ssMastermind, true, true],
      ["Admin", admin, true, true],
      ["Longboard boardroom", lbBoardroom, false, true],
      ["Longboard non-boardroom", lbOther, false, true],
      ["Other SS tier", ssOtherTier, false, false],
      ["Club buyer", clubOnly, false, false],
      ["Rockwell-only", rockwellOnly, false, false],
      ["Public guest", publicOnly, false, false],
      ["Empty/none", none, false, false],
    ] as const) {
      for (const room of IC_ROOMS) {
        const expected = room === "ic-webinar" ? webinarExpected : icExpected;
        expect(canAccessChatRoom(access, room), `${label} -> ${room}`).toBe(expected);
      }
      if (label !== "Admin") expect(icRoomAccess(access), `${label}: icRoomAccess`).toBe(icExpected);
    }
    // Longboard members (including Boardroom) can write in ic-webinar, not in the other 3 IC rooms.
    for (const lb of [lbBoardroom, lbOther]) {
      expect(canWriteChatRoom(lb, "ic-webinar", browser)).toBe(true);
      expect(canStartChatPost(lb, "ic-webinar", browser)).toBe(true);
      expect(canWriteChatRoom(lb, "ic-chat", browser)).toBe(false);
      expect(canWriteChatRoom(lb, "ic-announcements", browser)).toBe(false);
      expect(canWriteChatRoom(lb, "short-selling-news", browser)).toBe(false);
    }

    // Bots follow only botRooms.
    expect(icRoomAccess(newsBot)).toBe(false);
    expect(canAccessChatRoom(newsBot, "short-selling-news")).toBe(true);
    expect(canAccessChatRoom(newsBot, "shortscout")).toBe(true);
    expect(canAccessChatRoom(newsBot, "ic-chat")).toBe(false);
    expect(canAccessChatRoom(newsBot, "ic-announcements")).toBe(false);
    expect(canAccessChatRoom(devBot, "short-selling-news")).toBe(false);

    // Default landing room for IC-only is ic-chat; #597 also opens Gainers (read-only); search includes ic-chat and ic-webinar (plus public-webinar);
    // summaries follow Rockwell: allowedSummaryRooms includes ic-chat & ic-webinar while POST /api/chat/summary refuses announcement rooms with 400.
    expect(allowedChatRooms(icOnly)).toEqual(["ic-chat", "ic-webinar", "ic-announcements", "short-selling-news", "gainers", "sol-alerts", "public-webinar"]);
    expect(allowedChatSearchRooms(icOnly)).toEqual(["ic-chat", "ic-webinar", "public-webinar"]);
    expect(allowedSummaryRooms(icOnly)).toEqual(expect.arrayContaining(["ic-chat", "ic-webinar"]));
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "ic-1", role: "user" }, access: icOnly });
    for (const ro of ["ic-announcements", "short-selling-news"] as const) {
      const res = await summaryPost(postJson("/api/chat/summary", { room: ro, clientId: "11111111-1111-4111-8111-111111111111" }));
      expect(res.status, `summary refused for ${ro}`).toBe(400);
    }

    // IC-only is a real member for all #549 gates.
    expect(isPublicOnlyAccount(icOnly)).toBe(false);
    expect(await canUseReader("acct-ic", icOnly)).toBe(true);
    expect(canUseDirectMessages(icOnly)).toBe(true);
    expect(canUploadChatAttachments(icOnly)).toBe(true);
    expect(canUseChatAi(icOnly)).toBe(true);
    expect(canCreateChatPolls(icOnly)).toBe(true);
  });
});

describe("#550 Write rules & 6,000-char digests in short-selling-news", () => {
  it("enforces per-room write permissions across members, admins and bots", () => {
    for (const member of [icOnly, ssMastermind]) {
      expect(canWriteChatRoom(member, "ic-chat", browser)).toBe(true);
      expect(canWriteChatRoom(member, "ic-webinar", browser)).toBe(true);
      expect(canStartChatPost(member, "ic-chat", browser)).toBe(true);
      expect(canWriteChatRoom(member, "ic-announcements", browser)).toBe(false);
      expect(canWriteChatRoom(member, "short-selling-news", browser)).toBe(false);
    }
    for (const room of IC_ROOMS) {
      expect(canWriteChatRoom(admin, room, browser), `admin -> ${room}`).toBe(true);
    }
    expect(canWriteChatRoom(newsBot, "short-selling-news")).toBe(true);
    expect(canWriteChatRoom(newsBot, "ic-announcements")).toBe(false);
    expect(canWriteChatRoom(newsBot, "ic-chat")).toBe(false);
    expect(canWriteChatRoom(devBot, "short-selling-news")).toBe(false);
  });

  it("allows allowed bot and admin to post 6,000-char digest in short-selling-news via POST /api/chat; refuses members, replies and >10,000 chars", async () => {
    const digest6k = "SHORT SELLING DIGEST\n" + "x".repeat(5979);
    expect(digest6k.length).toBe(6000);
    expect(CHAT_MESSAGE_MAX_LENGTH).toBe(10_000);

    // Allowed bot posts 6,000-char digest.
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "bot-ic", role: "user" }, access: newsBot, apiToken: true });
    const botRes = await chatPost(postJson("/api/chat", { room: "short-selling-news", action: "send", body: digest6k }));
    expect(botRes.status).toBe(200);
    expect(mocks.rpc).toHaveBeenCalledWith("send_chat_room_message", expect.objectContaining({ p_room: "short-selling-news", p_body: digest6k }));

    // Allowed bot can edit its own post in short-selling-news.
    const editRes = await messagePost(
      postJson("/api/chat/message", {
        room: "short-selling-news",
        messageId: "11111111-1111-4111-8111-111111111111",
        action: "edit",
        body: digest6k,
        expectedBody: digest6k,
      }),
    );
    expect(editRes.status).toBe(200);

    // Admin posts 6,000-char digest.
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "admin-1", role: "admin" }, access: admin });
    const adminRes = await chatPost(postJson("/api/chat", { room: "short-selling-news", action: "send", body: digest6k }));
    expect(adminRes.status).toBe(200);

    // Replies in short-selling-news are refused even for admin/bot.
    const replyRes = await chatPost(
      postJson("/api/chat", {
        room: "short-selling-news",
        action: "send",
        body: "reply",
        replyTo: "11111111-1111-4111-8111-111111111111",
      }),
    );
    expect(replyRes.status).toBe(403);

    // Over 10,000 chars refused.
    const overRes = await chatPost(postJson("/api/chat", { room: "short-selling-news", action: "send", body: "z".repeat(10_001) }));
    expect(overRes.status).toBe(400);

    // IC member refused from posting in ic-announcements & short-selling-news.
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "ic-1", role: "user" }, access: icOnly });
    expect((await chatPost(postJson("/api/chat", { room: "ic-announcements", action: "send", body: "hi" }))).status).toBe(403);
    expect((await chatPost(postJson("/api/chat", { room: "short-selling-news", action: "send", body: "hi" }))).status).toBe(403);
  });
});

describe("#550/#546 Live notice copy isolation", () => {
  it("ic-chat copies ONLY into ic-announcements; retired ic-webinar and non-IC webinars never copy into IC rooms", () => {
    expect(stageCopyRooms("ic-chat")).toEqual(["ic-announcements"]);
    expect(stageCopyRooms("ic-webinar")).toEqual([]);
    expect(stageCopyRooms("ic-announcements")).toEqual([]);
    expect(stageCopyRooms("short-selling-news")).toEqual([]);
    for (const src of ["webinars", "public-webinar", "rockwell"] as const) {
      const targets = stageCopyRooms(src);
      for (const icRoom of IC_ROOMS) {
        expect(targets, `${src} must not copy to ${icRoom}`).not.toContain(icRoom);
      }
    }
  });
});

describe("#550/#546 Closed IC door (/join/ic)", () => {
  it("door config, landing paths, cross-door entitlement checks, and code email wording", async () => {
    expect(parseJoinDoor("ic")).toBe("ic");
    expect(JOIN_DOORS.ic.open).toBe(false);
    expect(JOIN_DOORS.ic.collectsName).toBe(false);
    expect(doorLandingPath("ic", false)).toBe("/chat?room=ic-chat");
    expect(doorLandingPath("ic", true)).toBe("/chat?room=ic-webinar&stage=1");
    expect(doorLongboardLoginHref("ic", false)).toBe("/login?next=%2Fchat%3Froom%3Dic-chat");
    expect(doorLongboardLoginHref("ic", true)).toBe("/login?next=%2Fchat%3Froom%3Dic-webinar%26stage%3D1");

    // Strict entitlement matching (no cross-door leaks).
    expect(doorHasEntitlement("ic", ["ic"])).toBe(true);
    expect(doorHasEntitlement("ic", ["rockwell"])).toBe(false);
    expect(doorHasEntitlement("ic", ["gainers", "club-room", "reader"])).toBe(false);
    expect(doorHasEntitlement("ic", ["public-webinar"])).toBe(false);
    expect(doorHasEntitlement("club", ["ic"])).toBe(false);
    expect(doorHasEntitlement("rockwell", ["ic"])).toBe(false);

    const email = buildJoinCodeEmail("73910456", "ic");
    expect(email.subject).toBe("73910456 is your IC Short Sellers code");
    expect(email.html).toContain("IC Short Sellers");
    expect(email.subject + email.text + email.html).not.toMatch(/Rockwell|Booker Stock Club/i);

    // Closed door: non-entitled email gets 404 no_purchase without sending email.
    mocks.joinStatus.mockResolvedValueOnce({ status: "pending" });
    const denied = await codePost(postJson("/api/members/join/code", { door: "ic", email: "outsider@example.test" }));
    expect(denied.status).toBe(404);
    expect(mocks.sendEmail).not.toHaveBeenCalled();

    // Entitled email sends IC code.
    const ok = await codePost(postJson("/api/members/join/code", { door: "ic", stage: "1", email: "iris@example.test" }));
    expect(ok.status).toBe(200);
    expect(mocks.sendEmail).toHaveBeenCalledWith("iris@example.test", "73910456", "ic");
  });
});
