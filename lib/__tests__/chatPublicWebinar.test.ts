// #549 Public Webinar room ('public-webinar'), open door (/join/webinar), and public-only restrictions.
import { createHash } from "node:crypto";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  origin: vi.fn(() => true),
  db: vi.fn(),
  auth: vi.fn(),
  sendEmail: vi.fn(async () => "sent"),
  createCode: vi.fn(async () => ({ ok: true as const, code: "48291073" })),
  redeemCode: vi.fn(async () => "ok" as const),
  claimIpSlot: vi.fn(async (): Promise<"ok" | "ip_rate_limited" | "unavailable"> => "ok"),
  isLongboard: vi.fn(async () => false),
  claimSlot: vi.fn(async (): Promise<"ok" | "ip_rate_limited" | "global_rate_limited" | "unavailable"> => "ok"),
  joinStatus: vi.fn(async () => ({ status: "ready" as const })),
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => mocks.db(),
  requestOriginAllowed: () => mocks.origin(),
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/members/join", async (original) => {
  const real = await original<typeof import("@/lib/members/join")>();
  return {
    ...real,
    sendJoinCodeEmail: mocks.sendEmail,
    createJoinCode: mocks.createCode,
    redeemJoinCode: mocks.redeemCode,
    claimJoinIpSlot: mocks.claimIpSlot,
    isLongboardEmail: mocks.isLongboard,
    claimOpenDoorCodeSlot: mocks.claimSlot,
    joinStatus: mocks.joinStatus,
  };
});

import {
  allowedChatRooms,
  allowedChatSearchRooms,
  allowedSummaryRooms,
  canAccessChatRoom,
  canChatInLivePublicWebinar,
  canCreateChatPolls,
  canStartChatPost,
  canUploadChatAttachments,
  canUseChatAi,
  canUseDirectMessages,
  canWriteChatRoom,
  hasNonPublicMembership,
  isPublicOnlyAccount,
  publicWebinarRoomAccess,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import { canUseChatPages } from "@/lib/chatPages";
import { chatPushNotification } from "@/lib/chatPushPreview";
import { chatSearchScopes } from "@/lib/chatSearchScopes";
import { isStageRoom } from "@/lib/chatStageLive";
import { stageCopyRooms } from "@/lib/chatStageNotify";
import { stageWatchPath } from "@/lib/chatStageNotice";
import { stageRecordingRooms } from "@/lib/chatStageRecording";
import { parseSummaryCommand } from "@/lib/chatSummaryCommand";
import { CHAT_ROOMS, parseChatRoom } from "@/lib/publicChat";
import { canUseReader } from "@/lib/readerAccess";
import {
  JOIN_DOORS,
  doorLandingPath,
  doorLongboardLoginHref,
  parseJoinDoor,
  parseOpenDoorName,
} from "@/lib/members/doors";
import { clientIpFromHeaders } from "@/lib/clientIp";
import {
  buildJoinCodeEmail,
  OPEN_DOOR_GLOBAL_PER_HOUR,
  OPEN_DOOR_IP_PER_HOUR,
  openDoorIpHash,
} from "@/lib/members/join";
import { POST as codePost } from "@/app/api/members/join/code/route";
import { POST as verifyPost } from "@/app/api/members/join/verify/route";
import { POST as attachPost } from "@/app/api/chat/attachments/route";
import { POST as transcriptPost } from "@/app/api/chat/attachments/[id]/transcript/route";
import { POST as chatPost } from "@/app/api/chat/route";
import { GET as inboxGet, POST as inboxPost } from "@/app/api/chat/inbox/route";
import { GET as dmMembersGet } from "@/app/api/chat/dm-members/route";
import { POST as summaryPost } from "@/app/api/chat/summary/route";
import { GET as searchGet } from "@/app/api/chat/search/route";
import { POST as pollsPost } from "@/app/api/chat/polls/route";
import { POST as clarityTransformPost } from "@/app/api/chat/clarity/transform/route";
import { POST as clarityTranscribePost } from "@/app/api/chat/clarity/transcribe/route";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const publicOnly: ChatEntitlements = { ...none, member: ["public-webinar"] };
const rockwellOnly: ChatEntitlements = { ...none, member: ["rockwell"] };
const clubOnly: ChatEntitlements = { ...none, member: ["gainers", "club-room", "reader"] };
const lbMember: ChatEntitlements = { ...none, longboard: true, boardroom: true };
const lbNonBoardroom: ChatEntitlements = { ...none, longboard: true, boardroom: false };
const ssMastermind: ChatEntitlements = { ...none, shortscout: true };
const ssOtherTier: ChatEntitlements = { ...none, shortscoutMember: true };
const admin: ChatEntitlements = { ...none, longboard: true, admin: true };
const bot: ChatEntitlements = { ...none, longboard: true, botRooms: ["social"] };
const browser = {};

const postJson = (path: string, body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest(`https://chat.example.test${path}`, {
    method: "POST",
    headers: { "content-type": "application/json", ...headers },
    body: JSON.stringify(body),
  });

beforeEach(() => {
  vi.clearAllMocks();
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://supabase.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  mocks.origin.mockReturnValue(true);
  mocks.sendEmail.mockResolvedValue("sent");
  mocks.createCode.mockResolvedValue({ ok: true, code: "48291073" });
  mocks.redeemCode.mockResolvedValue("ok");
  mocks.claimIpSlot.mockResolvedValue("ok");
  mocks.isLongboard.mockResolvedValue(false);
  mocks.claimSlot.mockResolvedValue("ok");
  mocks.joinStatus.mockResolvedValue({ status: "ready" });
  mocks.db.mockReturnValue({
    rpc: vi.fn(async () => ({ data: { status: "ok", account: "acct-pub", member: false, name: "Casey Guest" }, error: null })),
  });
});

describe("#549 Public Webinar room", () => {
  it("is a known stage room directly after Webinars, searchable, with summaries, recordings and push labels", () => {
    const slugs = CHAT_ROOMS.map((r) => r.slug);
    expect(slugs.indexOf("public-webinar")).toBe(slugs.indexOf("webinars") + 1);
    expect(CHAT_ROOMS.find((r) => r.slug === "public-webinar")?.label).toBe("Public Webinar");
    expect(parseChatRoom("public-webinar")).toBe("public-webinar");
    expect(isStageRoom("public-webinar")).toBe(true);
    expect(stageWatchPath("public-webinar")).toBe("/chat?room=public-webinar&stage=1");
    expect(stageRecordingRooms("club-recordings")).toEqual(["webinars", "club", "public-webinar"]);
    expect(parseSummaryCommand("/summary public-webinar", "social")).toEqual({ room: "public-webinar" });
    expect(chatSearchScopes(["public-webinar"]).map((s) => s.label)).toEqual(["Public Webinar"]);
    expect(chatPushNotification({ preview: "sender", kind: "room", room: "public-webinar", category: "mention", sender: "Rob" }).title).toBe(
      "Public Webinar mention - Rob",
    );
  });

  it("live notice copies to member rooms (including Webinars), never Admins or Rockwell; Webinars does not copy into Public Webinar", () => {
    const copies = stageCopyRooms("public-webinar");
    expect(copies).toContain("main");
    expect(copies).toContain("social");
    expect(copies).toContain("webinars");
    expect(copies).toContain("club");
    expect(copies).toContain("club-recordings");
    expect(copies).not.toContain("public-webinar");
    expect(copies).not.toContain("admins");
    expect(copies).not.toContain("gainers");
    expect(copies).not.toContain("rockwell");
    expect(copies).not.toContain("rockwell-announcements");
    expect(stageCopyRooms("webinars")).not.toContain("public-webinar");
  });

  it("access: every signed-in non-bot with a real membership or entitlement gets public-webinar; public-only gets ONLY public-webinar", () => {
    for (const access of [lbMember, lbNonBoardroom, ssMastermind, ssOtherTier, clubOnly, rockwellOnly, publicOnly, admin]) {
      expect(publicWebinarRoomAccess(access)).toBe(true);
      expect(canAccessChatRoom(access, "public-webinar")).toBe(true);
      // #568: non-admins chat in Public Webinar only while a webinar is live (canChatInLivePublicWebinar + DB check);
      // only browser-signed-in admins have standing write access when closed.
      expect(canChatInLivePublicWebinar(access, browser)).toBe(true);
      expect(canWriteChatRoom(access, "public-webinar", browser)).toBe(access.admin);
      expect(canStartChatPost(access, "public-webinar", browser)).toBe(access.admin);
    }
    expect(allowedChatRooms(publicOnly)).toEqual(["public-webinar"]);
    expect(allowedChatSearchRooms(publicOnly)).toEqual(["public-webinar"]);
    expect(allowedSummaryRooms(publicOnly)).toEqual([]);
    expect(allowedSummaryRooms(clubOnly)).toContain("public-webinar");
    expect(allowedSummaryRooms(lbMember)).toContain("public-webinar");
    // Revoked / orphaned / bot accounts get false.
    expect(publicWebinarRoomAccess(none)).toBe(false);
    expect(publicWebinarRoomAccess({ ...none, member: [] })).toBe(false);
    expect(publicWebinarRoomAccess(bot)).toBe(false);
    expect(canAccessChatRoom(none, "public-webinar")).toBe(false);
    expect(canAccessChatRoom(bot, "public-webinar")).toBe(false);
  });
});

describe("#549 Public-only restrictions (Reader, DMs, attachments, AI, polls, pages, other rooms)", () => {
  it("blocks Reader, DMs, attachments, AI, poll creation and Pages for public-only while keeping every real member unchanged", async () => {
    expect(hasNonPublicMembership(publicOnly)).toBe(false);
    expect(await canUseReader("acct-pub", publicOnly)).toBe(false);
    expect(canUseDirectMessages(publicOnly)).toBe(false);
    expect(canUploadChatAttachments(publicOnly)).toBe(false);
    expect(canUseChatAi(publicOnly)).toBe(false);
    expect(canCreateChatPolls(publicOnly)).toBe(false);
    expect(canUseChatPages(publicOnly)).toBe(false);

    for (const access of [lbMember, lbNonBoardroom, ssMastermind, ssOtherTier, clubOnly, rockwellOnly, admin]) {
      expect(hasNonPublicMembership(access)).toBe(true);
      expect(await canUseReader("acct-m", access)).toBe(true);
      expect(canUseDirectMessages(access)).toBe(true);
      expect(canUploadChatAttachments(access)).toBe(true);
      expect(canUseChatAi(access)).toBe(true);
      expect(canCreateChatPolls(access)).toBe(true);
    }
    // Combination: existing member + public-webinar keeps full privileges.
    const clubPlusPublic: ChatEntitlements = { ...clubOnly, member: ["club-room", "gainers", "public-webinar", "reader"] };
    expect(hasNonPublicMembership(clubPlusPublic)).toBe(true);
    expect(await canUseReader("acct-c", clubPlusPublic)).toBe(true);
    expect(canUseDirectMessages(clubPlusPublic)).toBe(true);
    expect(canUploadChatAttachments(clubPlusPublic)).toBe(true);
    expect(canUseChatAi(clubPlusPublic)).toBe(true);
    expect(canCreateChatPolls(clubPlusPublic)).toBe(true);
  });

  it("matches main's gate behaviour for every account kind except public-only guests and empty access", async () => {
    const emptyAccess = {} as ChatEntitlements;
    const memberApiTokenAuth = { ok: true as const, user: { id: "acct-tok", role: "user" }, access: lbMember, apiToken: true };
    const agentAuth = {
      ok: true as const,
      user: { id: "acct-agent", role: "user" },
      access: lbMember,
      apiToken: true,
      agent: { id: "agent-1", name: "Helper", ownerId: "acct-agent", readRooms: ["social"], postRooms: ["social"], dm: false, react: false, thread: false, perMinute: 10, perDay: 100, maxTurns: 6 },
    };

    const matrix: Array<{
      kind: string;
      access: ChatEntitlements;
      publicOnly: boolean;
      reader: boolean;
      dm: boolean;
      attach: boolean;
      ai: boolean;
      polls: boolean;
      summaryRoomsNonEmpty: boolean;
    }> = [
      { kind: "Longboard member", access: lbMember, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Longboard non-boardroom", access: lbNonBoardroom, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "SS mastermind", access: ssMastermind, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Other SS tier", access: ssOtherTier, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Club buyer", access: clubOnly, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Rockwell-only", access: rockwellOnly, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "IC-only", access: { ...none, member: ["ic"] }, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Public-only guest", access: publicOnly, publicOnly: true, reader: false, dm: false, attach: false, ai: false, polls: false, summaryRoomsNonEmpty: false },
      { kind: "Empty access ({})", access: emptyAccess, publicOnly: true, reader: false, dm: false, attach: false, ai: false, polls: false, summaryRoomsNonEmpty: false },
      { kind: "No-entitlement access", access: none, publicOnly: true, reader: false, dm: false, attach: false, ai: false, polls: false, summaryRoomsNonEmpty: false },
      { kind: "Admin", access: admin, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Bot account", access: bot, publicOnly: false, reader: false, dm: false, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Member API token", access: memberApiTokenAuth.access, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
      { kind: "Agent", access: agentAuth.access, publicOnly: false, reader: true, dm: true, attach: true, ai: true, polls: true, summaryRoomsNonEmpty: true },
    ];

    for (const row of matrix) {
      expect(isPublicOnlyAccount(row.access), `${row.kind}: isPublicOnlyAccount`).toBe(row.publicOnly);
      expect(await canUseReader("acct-x", row.access), `${row.kind}: canUseReader`).toBe(row.reader);
      expect(canUseDirectMessages(row.access), `${row.kind}: canUseDirectMessages`).toBe(row.dm);
      expect(canUploadChatAttachments(row.access), `${row.kind}: canUploadChatAttachments`).toBe(row.attach);
      expect(canUseChatAi(row.access), `${row.kind}: canUseChatAi`).toBe(row.ai);
      expect(canCreateChatPolls(row.access), `${row.kind}: canCreateChatPolls`).toBe(row.polls);
      expect(allowedSummaryRooms(row.access).length > 0, `${row.kind}: allowedSummaryRooms`).toBe(row.summaryRoomsNonEmpty);
    }
    // Missing/undefined access fails closed as public-only.
    expect(isPublicOnlyAccount(undefined as unknown as ChatEntitlements)).toBe(true);
    expect(canUploadChatAttachments(undefined as unknown as ChatEntitlements)).toBe(false);
    expect(canUseChatAi(undefined as unknown as ChatEntitlements)).toBe(false);
    expect(canCreateChatPolls(undefined as unknown as ChatEntitlements)).toBe(false);
  });

  it("enforces attachment, DM, AI, poll-create and search-scope blocks on the server routes", async () => {
    mocks.auth.mockResolvedValue({ ok: true, user: { id: "acct-pub", role: "user" }, access: publicOnly });
    expect((await attachPost(postJson("/api/chat/attachments", { room: "public-webinar", filename: "a.png", mime_type: "image/png", byte_size: 123 }))).status).toBe(403);
    expect(
      (
        await chatPost(
          postJson("/api/chat", {
            room: "public-webinar",
            action: "send",
            body: "hi",
            attachmentIds: ["11111111-1111-4111-8111-111111111111"],
          }),
        )
      ).status,
    ).toBe(403);
    expect((await inboxGet(new NextRequest("https://chat.example.test/api/chat/inbox"))).status).toBe(403);
    expect(
      (
        await inboxPost(
          postJson("/api/chat/inbox", {
            action: "request",
            target: "11111111-1111-4111-8111-111111111111",
            body: "hi",
            clientId: "22222222-2222-4222-8222-222222222222",
          }),
        )
      ).status,
    ).toBe(403);
    expect((await dmMembersGet(new NextRequest("https://chat.example.test/api/chat/dm-members?q=Bob"))).status).toBe(403);
    // Summaries blocked both on other rooms AND on public-webinar itself.
    expect(
      (
        await summaryPost(
          postJson("/api/chat/summary", {
            room: "social",
            clientId: "22222222-2222-4222-8222-222222222222",
          }),
        )
      ).status,
    ).toBe(403);
    const pubSummary = await summaryPost(
      postJson("/api/chat/summary", {
        room: "public-webinar",
        clientId: "22222222-2222-4222-8222-222222222222",
      }),
    );
    expect(pubSummary.status).toBe(403);
    expect((await pubSummary.json()).error).toMatch(/webinar-only/i);

    // Search: semantic mode (paid OpenAI embeddings) -> 403; other rooms & 'all' -> 403; keyword search in public-webinar -> 200.
    const semRes = await searchGet(new NextRequest("https://chat.example.test/api/chat/search?room=public-webinar&q=hello&mode=meaning"));
    expect(semRes.status).toBe(403);
    expect(await semRes.json()).toEqual({ error: "semantic_search_unavailable" });
    expect((await searchGet(new NextRequest("https://chat.example.test/api/chat/search?room=all&q=hello&mode=keywords"))).status).toBe(403);
    expect((await searchGet(new NextRequest("https://chat.example.test/api/chat/search?room=social&q=hello&mode=keywords"))).status).toBe(403);
    const searchRpc = vi.fn(async () => ({ data: [], error: null }));
    mocks.db.mockReturnValueOnce({ rpc: searchRpc });
    const kwRes = await searchGet(new NextRequest("https://chat.example.test/api/chat/search?room=public-webinar&q=hello&mode=keywords"));
    expect(kwRes.status).toBe(200);
    expect(searchRpc).toHaveBeenCalledWith("search_longboard_chat", expect.objectContaining({ p_room: "public-webinar", p_query: "hello" }));

    // Polls: create -> 403; read in public-webinar -> 200.
    const pollCreate = await pollsPost(
      postJson("/api/chat/polls", {
        action: "create",
        room: "public-webinar",
        question: "Which stock?",
        options: ["AAPL", "MSFT"],
      }),
    );
    expect(pollCreate.status).toBe(403);
    expect((await pollCreate.json()).error).toBe("polls_not_allowed");
    const pollRpc = vi.fn(async () => ({ data: [], error: null }));
    mocks.db.mockReturnValueOnce({ rpc: pollRpc });
    const pollRead = await pollsPost(
      postJson("/api/chat/polls", {
        action: "read",
        room: "public-webinar",
        messageIds: ["11111111-1111-4111-8111-111111111111"],
      }),
    );
    expect(pollRead.status).toBe(200);

    // Clarity AI transform & dictate -> 404 belt-and-suspenders (feature stays hidden).
    expect(
      (
        await clarityTransformPost(
          postJson("/api/chat/clarity/transform", {
            conversationId: "11111111-1111-4111-8111-111111111111",
            draft: "hello there",
          }),
        )
      ).status,
    ).toBe(404);
    expect(
      (
        await clarityTranscribePost(
          new NextRequest("https://chat.example.test/api/chat/clarity/transcribe", { method: "POST" }),
        )
      ).status,
    ).toBe(404);

    // Voice transcription POST on a member's voice message in public-webinar -> 403 (never calls Whisper).
    const voiceId = "33333333-3333-4333-8333-333333333333";
    const msgId = "44444444-4444-4444-8444-444444444444";
    const chain = (data: unknown) => ({
      select: () => chain(data),
      eq: () => chain(data),
      contains: () => chain(data),
      maybeSingle: async () => ({ data, error: null }),
    });
    mocks.db.mockReturnValueOnce({
      from: (table: string) =>
        table === "chat_attachments"
          ? chain({
              id: voiceId,
              status: "attached",
              mime_type: "audio/wav",
              object_path: "public-webinar/voice.wav",
              room_slug: "public-webinar",
              room_message_id: msgId,
              conversation_id: null,
              dm_message_id: null,
              byte_size: 4096,
            })
          : table === "longboard_chat_members"
            ? chain({ id: "mem-pub", user_id: "acct-pub", display_name: "Casey Guest" })
            : chain({ id: msgId }),
    });
    const transcriptRes = await transcriptPost(
      new NextRequest(`https://chat.example.test/api/chat/attachments/${voiceId}/transcript`, { method: "POST" }),
      { params: Promise.resolve({ id: voiceId }) },
    );
    expect(transcriptRes.status).toBe(403);
  });
});

describe("#549 Open public door (/join/webinar)", () => {
  it("door config, landing path, name validation and webinar email copy", () => {
    expect(parseJoinDoor("public")).toBe("public");
    expect(JOIN_DOORS.public.open).toBe(true);
    expect(JOIN_DOORS.public.collectsName).toBe(true);
    expect(doorLandingPath("public", false)).toBe("/chat?room=public-webinar");
    expect(doorLandingPath("public", true)).toBe("/chat?room=public-webinar&stage=1");
    expect(doorLongboardLoginHref("public", true)).toBe("/login?next=%2Fchat%3Froom%3Dpublic-webinar%26stage%3D1");

    expect(parseOpenDoorName("Casey Guest")).toBe("Casey Guest");
    expect(parseOpenDoorName("J. O'Neil")).toBe("J. O'Neil");
    expect(parseOpenDoorName("A")).toBe("A");
    expect(parseOpenDoorName("Christopher Bartholomew Montgomery")).toBe("Christopher Bartholomew Montgomery");
    for (const bad of ["", "   ", "x".repeat(61), "https://spam.example", "visit spam.com now", "www.evil.org", "Buddy", "Longboard Bot", "Bad<script>"]) {
      expect(parseOpenDoorName(bad), bad).toBeNull();
    }

    const email = buildJoinCodeEmail("48291073", "public");
    expect(email.subject).toBe("48291073 is your webinar sign-in code");
    expect(email.text).toMatch(/webinar sign-in/i);
    expect(email.text).toMatch(/ignore this email/i);
    expect(email.html).toContain("Rob Booker · Webinar");
    expect(email.text + email.html + email.subject).not.toMatch(/Booker Stock Club|Rockwell/i);

    expect(OPEN_DOOR_IP_PER_HOUR).toBe(8);
    expect(OPEN_DOOR_GLOBAL_PER_HOUR).toBe(2000);
    expect(clientIpFromHeaders(new Headers({ "x-forwarded-for": "203.0.113.5, 10.0.0.1" }))).toBe("203.0.113.5");
    expect(clientIpFromHeaders(new Headers({ "x-real-ip": "198.51.100.9" }))).toBe("198.51.100.9");

    // Keyed HMAC-SHA256 for stored IP hash (not plain SHA-256; varies with secret; fails closed without secret).
    const h = new Headers({ "x-forwarded-for": "203.0.113.5" });
    const digestA = openDoorIpHash(h, "secret-a");
    const digestB = openDoorIpHash(h, "secret-b");
    expect(digestA).toMatch(/^[0-9a-f]{64}$/);
    expect(digestA).not.toBe(createHash("sha256").update("203.0.113.5").digest("hex"));
    expect(digestA).not.toBe(createHash("sha256").update("open-door-ip:203.0.113.5").digest("hex"));
    expect(digestA).not.toBe(digestB);
    expect(openDoorIpHash(h, "")).toBeNull();
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    expect(openDoorIpHash(h)).toBeNull();
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";
  });

  it("/api/members/join/code fails closed (503) if the HMAC secret is missing, and enforces limits & redirects", async () => {
    // Missing server secret -> 503 unavailable without claiming a slot or sending email.
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const noSecretRes = await codePost(postJson("/api/members/join/code", { door: "public", email: "new@example.test", name: "Casey Guest" }));
    expect(noSecretRes.status).toBe(503);
    expect(await noSecretRes.json()).toEqual({ error: "unavailable" });
    expect(mocks.claimSlot).not.toHaveBeenCalled();
    expect(mocks.sendEmail).not.toHaveBeenCalled();
    process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-role-key";

    // Missing or link name rejected.
    expect((await codePost(postJson("/api/members/join/code", { door: "public", email: "new@example.test", name: "" }))).status).toBe(400);
    expect((await codePost(postJson("/api/members/join/code", { door: "public", email: "new@example.test", name: "https://evil.test" }))).status).toBe(400);

    // Per-IP limit -> 429 too_many_codes before checking Longboard email.
    mocks.claimSlot.mockResolvedValueOnce("ip_rate_limited");
    const ipRes = await codePost(postJson("/api/members/join/code", { door: "public", email: "new@example.test", name: "Casey Guest" }));
    expect(ipRes.status).toBe(429);
    expect(await ipRes.json()).toEqual({ error: "too_many_codes" });
    expect(mocks.isLongboard).not.toHaveBeenCalled();

    // Global safety cap -> 429 door_busy.
    mocks.claimSlot.mockResolvedValueOnce("global_rate_limited");
    const globalRes = await codePost(postJson("/api/members/join/code", { door: "public", email: "new@example.test", name: "Casey Guest" }));
    expect(globalRes.status).toBe(429);
    expect(await globalRes.json()).toEqual({ error: "door_busy" });
    expect(mocks.sendEmail).not.toHaveBeenCalled();

    // Longboard email -> 409 longboard_account with stage preserved, no email sent.
    mocks.isLongboard.mockResolvedValueOnce(true);
    const lbRes = await codePost(postJson("/api/members/join/code", { door: "public", stage: "1", email: "lb@example.test", name: "LB User" }));
    expect(lbRes.status).toBe(409);
    expect(await lbRes.json()).toEqual({ error: "longboard_account", loginUrl: "/login?next=%2Fchat%3Froom%3Dpublic-webinar%26stage%3D1" });
    expect(mocks.sendEmail).not.toHaveBeenCalled();

    // Brand-new email -> sends code via public door without calling closed-door joinStatus.
    const okRes = await codePost(postJson("/api/members/join/code", { door: "public", stage: "1", email: "casey@example.test", name: "Casey Guest" }));
    expect(okRes.status).toBe(200);
    expect(await okRes.json()).toEqual({ sent: true });
    expect(mocks.joinStatus).not.toHaveBeenCalled();
    expect(mocks.sendEmail).toHaveBeenCalledWith("casey@example.test", "48291073", "public");
  });

  it("/api/members/join/verify creates/grants via member_open_public_door_session, prefills name, and preserves stage=1", async () => {
    const rpc = vi.fn(async (): Promise<{ data: Record<string, unknown>; error: null }> => ({ data: { status: "ok", account: "acct-pub", member: false, name: "Casey Guest" }, error: null }));
    mocks.db.mockReturnValue({ rpc });

    const res = await verifyPost(
      postJson("/api/members/join/verify", {
        door: "public",
        stage: "1",
        email: "casey@example.test",
        name: "Casey Guest",
        code: "48291073",
      }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      needsName: true,
      name: "Casey Guest",
      next: "/chat?room=public-webinar&stage=1",
    });
    expect(res.cookies.get("lb-chat-session")?.value).toBeTruthy();
    expect(rpc).toHaveBeenCalledWith(
      "member_open_public_door_session",
      expect.objectContaining({
        p_email: "casey@example.test",
        p_name: "Casey Guest",
        p_entitlement: "public-webinar",
        p_note: "Public webinar sign-up",
      }),
    );

    // Longboard account on verify -> 409, no cookie.
    rpc.mockResolvedValueOnce({ data: { status: "longboard_account" }, error: null });
    const lbRes = await verifyPost(
      postJson("/api/members/join/verify", {
        door: "public",
        email: "lb@example.test",
        name: "LB User",
        code: "48291073",
      }),
    );
    expect(lbRes.status).toBe(409);
    expect(lbRes.cookies.get("lb-chat-session")).toBeUndefined();
  });

  it("/api/members/join/verify on the open door counts each code entry per address and refuses past the limit before checking the code", async () => {
    const rpc = vi.fn(async (): Promise<{ data: Record<string, unknown>; error: null }> => ({ data: { status: "ok", account: "acct-pub", member: false, name: "Casey Guest" }, error: null }));
    mocks.db.mockReturnValue({ rpc });
    const body = { door: "public", email: "casey@example.test", name: "Casey Guest", code: "48291073" };

    const ok = await verifyPost(postJson("/api/members/join/verify", body, { "x-forwarded-for": "203.0.113.5" }));
    expect(ok.status).toBe(200);
    expect(mocks.claimIpSlot).toHaveBeenCalledTimes(1);
    expect((mocks.claimIpSlot.mock.calls[0] as unknown[]).slice(1, 3)).toEqual(["verify", "public"]);

    mocks.claimIpSlot.mockResolvedValueOnce("ip_rate_limited");
    mocks.redeemCode.mockClear();
    rpc.mockClear();
    const limited = await verifyPost(postJson("/api/members/join/verify", body, { "x-forwarded-for": "203.0.113.5" }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "too_many_tries" });
    expect(limited.cookies.get("lb-chat-session")).toBeUndefined();
    expect(mocks.redeemCode).not.toHaveBeenCalled();
    expect(rpc).not.toHaveBeenCalled();

    // The limiter cannot answer: refuse, as the open door's code limiter does.
    mocks.claimIpSlot.mockResolvedValueOnce("unavailable");
    const down = await verifyPost(postJson("/api/members/join/verify", body));
    expect(down.status).toBe(503);
    expect(mocks.redeemCode).not.toHaveBeenCalled();
  });
});
