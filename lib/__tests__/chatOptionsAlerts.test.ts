import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({
  rpc: vi.fn(),
  publish: vi.fn(),
  dbAvailable: true,
}));

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => (mock.dbAvailable ? { rpc: mock.rpc } : null),
  requestOriginAllowed: () => true,
}));
vi.mock("@/lib/chatRealtimePublish", () => ({
  publishRoomEventAfterResponse: (...args: unknown[]) => mock.publish(...args),
}));

import { POST } from "@/app/api/chat/options/ingest/route";
import { optionsAuthorized, parseOptionsAlert, parseOptionsAlertResult } from "@/lib/chatOptions";
import {
  allowedChatRooms,
  allowedChatSearchRooms,
  canAccessChatRoom,
  canStartChatPost,
  canWriteChatRoom,
  rockwellRoomAccess,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import {
  CHAT_ROOMS,
  isAnnouncementRoom,
  isRecordingRoom,
  messageRepliesOff,
  parseChatRoom,
  roomHiddenWhenLocked,
  roomPlaysRecordings,
  roomRepliesOff,
} from "@/lib/publicChat";
import { isStageRoom } from "@/lib/chatStageLive";
import { stageCopyRooms } from "@/lib/chatStageNotify";

const TOKEN = "o".repeat(64);
const CHANNEL = "-1003249968485";
const START = "2026-11-01T00:00:00Z";
const NOW = Date.now();
const SAMPLE_BODY =
  "TRADE ALERT FOR NOVEMBER 27, 2026\n\nSell to close the second half of the DIA December 11, 2026 500 calls for a win. From an entry price of $8.05, the calls are now up to $12.80. We're just protecting wins.";

const baseAlert = {
  sourceChannelId: CHANNEL,
  sourceMessageId: 101,
  postedAt: new Date(NOW).toISOString(),
  body: SAMPLE_BODY,
};

function makeRequest(
  payload: unknown = baseAlert,
  opts: { auth?: string; contentType?: string; rawBody?: string } = {},
) {
  return new NextRequest("http://localhost/api/chat/options/ingest", {
    method: "POST",
    headers: {
      authorization: opts.auth ?? `Bearer ${TOKEN}`,
      "content-type": opts.contentType ?? "application/json",
    },
    body: opts.rawBody ?? JSON.stringify(payload),
  });
}

beforeEach(() => {
  vi.clearAllMocks();
  mock.dbAvailable = true;
  vi.stubEnv("CHAT_OPTIONS_INGEST_TOKEN", TOKEN);
  vi.stubEnv("CHAT_OPTIONS_TELEGRAM_CHANNEL_ID", CHANNEL);
  vi.stubEnv("CHAT_OPTIONS_START_AT", START);
  mock.rpc.mockReset().mockResolvedValue({ data: { messageId: "msg-1", duplicate: false }, error: null });
});

afterEach(() => {
  vi.unstubAllEnvs();
});

describe("The Options Guy Alerts room metadata & access rules", () => {
  const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
  const lbBoardroom: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: false };
  const lbNoBoardroom: ChatEntitlements = { longboard: true, boardroom: false, shortscout: false, admin: false };
  const ssMastermind: ChatEntitlements = { longboard: false, shortscout: true, admin: false };
  const ssMonthly: ChatEntitlements = { longboard: false, shortscout: false, shortscoutMember: true, admin: false };
  const rockwellOnly: ChatEntitlements = { ...none, member: ["rockwell"] };
  const icOnly: ChatEntitlements = { ...none, member: ["ic"] };
  const clubOnly: ChatEntitlements = { ...none, member: ["club-room", "gainers"] };
  const publicOnly: ChatEntitlements = { ...none, member: ["public-webinar"] };
  const admin: ChatEntitlements = { longboard: true, boardroom: true, shortscout: false, admin: true };
  const browser = {};

  it("registers options-alerts as a private, read-only, non-stage, no-replies announcement room", () => {
    expect(CHAT_ROOMS.find((r) => r.slug === "options-alerts")).toEqual({
      slug: "options-alerts",
      label: "The Options Guy Alerts",
    });
    expect(parseChatRoom("options-alerts")).toBe("options-alerts");
    expect(isAnnouncementRoom("options-alerts")).toBe(true);
    expect(roomHiddenWhenLocked("options-alerts")).toBe(true);
    expect(roomRepliesOff("options-alerts")).toBe(true);
    expect(messageRepliesOff("options-alerts", { bot_slug: null })).toBe(true);
    expect(messageRepliesOff("options-alerts", { bot_slug: "options" })).toBe(true);
    expect(isRecordingRoom("options-alerts")).toBe(false);
    expect(roomPlaysRecordings("options-alerts")).toBe(false);
    expect(isStageRoom("options-alerts")).toBe(false);
    expect(allowedChatSearchRooms(admin)).not.toContain("options-alerts");
    for (const src of ["webinars", "public-webinar", "rockwell", "ic-chat", "ic-webinar"] as const) {
      expect(stageCopyRooms(src)).not.toContain("options-alerts");
    }
  });

  it("reuses the exact Rockwell access rule (LB Boardroom, SS mastermind, Rockwell entitlement, admin)", () => {
    for (const access of [lbBoardroom, ssMastermind, rockwellOnly, admin]) {
      expect(canAccessChatRoom(access, "options-alerts")).toBe(true);
      expect(allowedChatRooms(access)).toContain("options-alerts");
    }
    for (const access of [none, lbNoBoardroom, ssMonthly, icOnly, clubOnly, publicOnly]) {
      expect(rockwellRoomAccess(access)).toBe(false);
      expect(canAccessChatRoom(access, "options-alerts")).toBe(false);
      expect(allowedChatRooms(access)).not.toContain("options-alerts");
    }
    // Bot accounts see it only if explicitly listed in botRooms.
    expect(canAccessChatRoom({ ...none, botRooms: ["developers"] }, "options-alerts")).toBe(false);
    expect(canAccessChatRoom({ ...none, botRooms: ["options-alerts"] }, "options-alerts")).toBe(true);
  });

  it("allows posting only for browser-signed-in chat admins (never members, API tokens, agents, or bots)", () => {
    expect(canWriteChatRoom(admin, "options-alerts", browser)).toBe(true);
    expect(canStartChatPost(admin, "options-alerts", browser)).toBe(true);

    expect(canWriteChatRoom(admin, "options-alerts")).toBe(false);
    expect(canWriteChatRoom(admin, "options-alerts", { apiToken: true })).toBe(false);
    expect(canWriteChatRoom(admin, "options-alerts", { agent: { id: "a1" } })).toBe(false);
    expect(canWriteChatRoom({ ...admin, botRooms: ["options-alerts"] }, "options-alerts", browser)).toBe(false);

    for (const access of [lbBoardroom, ssMastermind, rockwellOnly, lbNoBoardroom, icOnly, clubOnly, none]) {
      expect(canWriteChatRoom(access, "options-alerts", browser)).toBe(false);
    }
  });
});

describe("POST /api/chat/options/ingest", () => {
  it("fails closed with 503 ingest_not_configured when required env vars or DB are missing", async () => {
    for (const [key, value] of [
      ["CHAT_OPTIONS_INGEST_TOKEN", ""],
      ["CHAT_OPTIONS_INGEST_TOKEN", "too-short"],
      ["CHAT_OPTIONS_TELEGRAM_CHANNEL_ID", ""],
      ["CHAT_OPTIONS_START_AT", ""],
      ["CHAT_OPTIONS_START_AT", "not-a-date"],
    ]) {
      vi.stubEnv(key, value);
      const res = await POST(makeRequest());
      expect(res.status, `${key}=${value}`).toBe(503);
      expect(await res.json()).toEqual({ error: "ingest_not_configured" });
      vi.stubEnv("CHAT_OPTIONS_INGEST_TOKEN", TOKEN);
      vi.stubEnv("CHAT_OPTIONS_TELEGRAM_CHANNEL_ID", CHANNEL);
      vi.stubEnv("CHAT_OPTIONS_START_AT", START);
    }
    mock.dbAvailable = false;
    const res = await POST(makeRequest());
    expect(res.status).toBe(503);
    expect(await res.json()).toEqual({ error: "ingest_not_configured" });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("enforces constant-time bearer auth before parsing or DB access", async () => {
    for (const auth of ["", "Bearer wrong", `Basic ${TOKEN}`, `Bearer ${TOKEN}x`]) {
      const res = await POST(makeRequest(baseAlert, { auth }));
      expect(res.status).toBe(401);
      expect(await res.json()).toEqual({ error: "unauthorized" });
    }
    expect(optionsAuthorized(`Bearer ${TOKEN}`, undefined)).toBe(false);
    expect(optionsAuthorized(`Bearer ${TOKEN}`, TOKEN)).toBe(true);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("rejects non-JSON content types, malformed JSON, and bodies over 32 KB", async () => {
    expect((await POST(makeRequest(baseAlert, { contentType: "text/plain" }))).status).toBe(415);
    expect((await POST(makeRequest(baseAlert, { rawBody: "{bad json" }))).status).toBe(400);
    const tooBig = await POST(makeRequest({ ...baseAlert, body: "x".repeat(32769) }));
    expect(tooBig.status).toBe(413);
    expect(await tooBig.json()).toEqual({ error: "payload_too_large" });
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("refuses empty or media-only messages with a clear text_required error", async () => {
    for (const badBody of ["", "   \n\t  ", null, undefined, 123]) {
      const res = await POST(makeRequest({ ...baseAlert, body: badBody }));
      expect(res.status).toBe(400);
      const data = await res.json();
      expect(data.error).toBe("text_required");
      expect(data.message).toMatch(/plain text/i);
    }
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("accepts up to 10,000 characters with line breaks and refuses > 10,000 characters", async () => {
    const exact10k = "TRADE ALERT\n\n" + "a".repeat(10_000 - 13);
    expect(Array.from(exact10k).length).toBe(10_000);
    const okRes = await POST(makeRequest({ ...baseAlert, body: exact10k }));
    expect(okRes.status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith("ingest_chat_options_alert", {
      p_channel: CHANNEL,
      p_source_id: 101,
      p_posted_at: baseAlert.postedAt,
      p_body: exact10k,
    });
    expect(mock.publish).toHaveBeenCalledWith("options-alerts", { kind: "changed", topics: ["history"] });

    mock.rpc.mockClear();
    const over10k = await POST(makeRequest({ ...baseAlert, body: "a".repeat(10_001) }));
    expect(over10k.status).toBe(400);
    expect((await over10k.json()).error).toBe("body_too_long");
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it.each([
    { sourceChannelId: "-1009999999999" },
    { sourceMessageId: 0 },
    { sourceMessageId: -5 },
    { sourceMessageId: 1.5 },
    { sourceMessageId: Number.MAX_SAFE_INTEGER + 1 },
    { postedAt: "2026-10-31T23:59:59Z" },
    { postedAt: new Date(NOW + 600_000).toISOString() },
    { postedAt: "not-a-timestamp" },
    { body: "bad\0null" },
    { room: "main" },
    { author: "Admin" },
    { media: "photo.jpg" },
  ])("rejects invalid or impersonating payload %j", async (patch) => {
    const res = await POST(makeRequest({ ...baseAlert, ...patch }));
    expect(res.status).toBe(400);
    expect(mock.rpc).not.toHaveBeenCalled();
  });

  it("handles idempotent duplicates, 409 conflicts, and 503 transient DB failures cleanly", async () => {
    mock.rpc.mockResolvedValueOnce({ data: { messageId: "same-id", duplicate: true }, error: null });
    const dupRes = await POST(makeRequest());
    expect(dupRes.status).toBe(200);
    expect(await dupRes.json()).toEqual({ messageId: "same-id", duplicate: true });
    expect(mock.publish).not.toHaveBeenCalled();

    mock.rpc.mockResolvedValueOnce({ data: null, error: { message: "options_source_conflict" } });
    const conflictRes = await POST(makeRequest());
    expect(conflictRes.status).toBe(409);
    expect(await conflictRes.json()).toEqual({ error: "source_conflict" });

    mock.rpc.mockResolvedValueOnce({ data: null, error: { message: "internal secret details" } });
    const errRes = await POST(makeRequest());
    expect(errRes.status).toBe(503);
    expect(await errRes.json()).toEqual({ error: "ingest_unavailable" });
  });

  it("supports historical November backfill timestamps at or after START_AT", () => {
    const nov27 = parseOptionsAlert(
      { ...baseAlert, postedAt: "2026-11-27T15:30:00Z" },
      CHANNEL,
      START,
      NOW,
    );
    expect(nov27?.postedAt).toBe("2026-11-27T15:30:00.000Z");
    const oct31 = parseOptionsAlertResult(
      { ...baseAlert, postedAt: "2026-10-31T23:59:59Z" },
      CHANNEL,
      START,
      NOW,
    );
    expect(oct31).toEqual({ ok: false, error: "invalid_alert" });
  });
});
