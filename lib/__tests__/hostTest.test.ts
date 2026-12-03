import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { authMock } = vi.hoisted(() => ({
  authMock: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: authMock }));

import { POST } from "@/app/api/chat/host-test/token/route";
import { CHAT_OWNER_ENV } from "@/lib/chatOwner";
import { STAGE_BROADCAST_IDENTITY, chatRoomOfStageVideoRoom, stageWebhookChange } from "@/lib/chatStageVideo";
import {
  HOST_TEST_CLOCK_EPOCH_MS,
  HOST_TEST_CLOCK_MAX_OFFSET_MS,
  HOST_TEST_CLOCK_TOTAL_CELLS,
  HOST_TEST_ROOM,
  HOST_TEST_SEND_IDENTITY,
  HOST_TEST_TOKEN_TTL_SECONDS,
  computeBitrateBps,
  computeClockSample,
  computeDeltaAverageMs,
  computeOneWayDelayMs,
  decodeClockBits,
  decodeClockLumas,
  encodeClockBits,
  parseClockMessage,
  parseHostTestMode,
  parseHostTestRole,
  pickBestClockSync,
  summarizeWindow,
} from "@/lib/hostTest";
import { hostTestGrant } from "@/lib/hostTestLiveKit";

const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
const OTHER_ADMIN = "6ad10d99-0000-4000-8000-0000000000bb";
const MEMBER_ID = "88b3e210-0000-4000-8000-0000000000cc";
const LK_URL = "wss://fake.livekit.test";
const LK_KEY = "APIfakehosttestkey";
const LK_SECRET = "fake-host-test-secret-0123456789abcdef";

const adminAccess = { longboard: true, boardroom: true, shortscout: false, admin: true };
const memberAccess = { longboard: true, boardroom: true, shortscout: false, admin: false };

const robAuth = (id = ROB) => ({
  ok: true as const,
  user: { id, email: "rob@example.test", role: "admin" as const },
  access: adminAccess,
  serverSession: false,
});

const postToken = (body: unknown, headers: Record<string, string> = {}) =>
  new NextRequest("https://chat.robbooker.com/api/chat/host-test/token", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      host: "chat.robbooker.com",
      origin: "https://chat.robbooker.com",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });

const jwtPayload = (jwt: string) =>
  JSON.parse(Buffer.from(jwt.split(".")[1], "base64url").toString("utf8")) as Record<string, unknown>;

describe("host test room isolation", () => {
  it("uses room 'hosttest' without a 'chat-' prefix so existing stage code ignores it", () => {
    expect(HOST_TEST_ROOM).toBe("hosttest");
    expect(HOST_TEST_ROOM.startsWith("chat-")).toBe(false);
    expect(chatRoomOfStageVideoRoom(HOST_TEST_ROOM)).toBeNull();
  });

  it("stageWebhookChange returns null for every webhook event on 'hosttest'", () => {
    const events = [
      "ingress_started",
      "ingress_ended",
      "room_started",
      "room_finished",
      "track_published",
      "participant_left",
    ];
    for (const event of events) {
      expect(
        stageWebhookChange({
          id: `EV_${event}`,
          event,
          room: HOST_TEST_ROOM,
          participant: STAGE_BROADCAST_IDENTITY,
        }),
      ).toBeNull();
      expect(
        stageWebhookChange({
          id: `EV_send_${event}`,
          event,
          room: HOST_TEST_ROOM,
          participant: HOST_TEST_SEND_IDENTITY,
        }),
      ).toBeNull();
    }
  });
});

describe("POST /api/chat/host-test/token — owner guard, origin check, config, grants", () => {
  beforeEach(() => {
    vi.stubEnv(CHAT_OWNER_ENV, ROB);
    vi.stubEnv("LIVEKIT_URL", LK_URL);
    vi.stubEnv("LIVEKIT_API_KEY", LK_KEY);
    vi.stubEnv("LIVEKIT_API_SECRET", LK_SECRET);
    vi.stubEnv("CHAT_STAGE_MODE", "on");
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    authMock.mockReset();
  });

  it("answers the same 404 not_found with private, no-store to every non-owner case", async () => {
    const nonOwners = [
      { ok: false, status: 401, error: "unauthenticated" },
      { ok: false, status: 503, error: "chat_unavailable" },
      { ...robAuth(), user: { ...robAuth().user, id: OTHER_ADMIN } },
      { ok: true, user: { id: MEMBER_ID, email: "m@example.test", role: "user" }, access: memberAccess, serverSession: false },
      { ...robAuth(), access: { ...adminAccess, botRooms: ["developers"] } },
      { ...robAuth(), apiToken: true },
      { ...robAuth(), agent: { id: "agent-1" } },
    ];

    for (const caller of nonOwners) {
      authMock.mockResolvedValue(caller);
      const res = await POST(postToken({ role: "send" }));
      expect(res.status).toBe(404);
      expect(res.headers.get("cache-control")).toBe("private, no-store");
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("fails closed with 404 when CHAT_OWNER_ACCOUNT_ID is unset or malformed", async () => {
    authMock.mockResolvedValue(robAuth());
    for (const badOwner of ["", "not-a-uuid"]) {
      vi.stubEnv(CHAT_OWNER_ENV, badOwner);
      const res = await POST(postToken({ role: "send" }));
      expect(res.status).toBe(404);
      expect(await res.json()).toEqual({ error: "not_found" });
    }
  });

  it("applies stageOriginAllowed and rejects cross-origin or headerless requests with 403", async () => {
    authMock.mockResolvedValue(robAuth());
    const badOrigin = await POST(postToken({ role: "send" }, { origin: "https://evil.test" }));
    expect(badOrigin.status).toBe(403);
    expect(await badOrigin.json()).toEqual({ error: "origin_not_allowed" });

    const bare = new NextRequest("https://chat.robbooker.com/api/chat/host-test/token", {
      method: "POST",
      headers: { "Content-Type": "application/json", host: "chat.robbooker.com" },
      body: JSON.stringify({ role: "send" }),
    });
    const noOrigin = await POST(bare);
    expect(noOrigin.status).toBe(403);
    expect(await noOrigin.json()).toEqual({ error: "origin_not_allowed" });
  });

  it("rejects missing or invalid roles with 400", async () => {
    authMock.mockResolvedValue(robAuth());
    for (const badBody of [{}, { role: "admin" }, { role: "" }, { role: 123 }, "not-json"]) {
      const res = await POST(postToken(badBody));
      expect(res.status).toBe(400);
      expect(await res.json()).toEqual({ error: "invalid_role" });
    }
  });

  it("answers 404 video_off when LiveKit config is missing or CHAT_STAGE_MODE=off", async () => {
    authMock.mockResolvedValue(robAuth());
    vi.stubEnv("LIVEKIT_API_SECRET", "");
    const missing = await POST(postToken({ role: "send" }));
    expect(missing.status).toBe(404);
    expect(await missing.json()).toEqual({ error: "video_off" });

    vi.stubEnv("LIVEKIT_API_SECRET", LK_SECRET);
    vi.stubEnv("CHAT_STAGE_MODE", "off");
    const off = await POST(postToken({ role: "watch" }));
    expect(off.status).toBe(404);
    expect(await off.json()).toEqual({ error: "video_off" });
  });

  it("mints send and watch tokens with the exact grants, identities, TTL, and no secret leakage", async () => {
    // Use a distinct valid owner UUID so rate-limit state stays isolated from other tests.
    const ownerId = "11111111-1111-4111-8111-111111111111";
    vi.stubEnv(CHAT_OWNER_ENV, ownerId);
    authMock.mockResolvedValue(robAuth(ownerId));

    const before = Math.floor(Date.now() / 1000);
    const sendRes = await POST(postToken({ role: "send" }));
    expect(sendRes.status).toBe(200);
    expect(sendRes.headers.get("cache-control")).toBe("private, no-store");
    const sendJson = (await sendRes.json()) as { url: string; token: string };
    expect(sendJson.url).toBe(LK_URL);
    expect(sendJson.token).not.toContain(LK_SECRET);

    const sendClaims = jwtPayload(sendJson.token);
    expect(sendClaims.sub).toBe(HOST_TEST_SEND_IDENTITY);
    expect(sendClaims.iss).toBe(LK_KEY);
    expect(sendClaims.video).toEqual(hostTestGrant("send"));
    expect(sendClaims.video).toEqual({
      room: "hosttest",
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: false,
    });
    expect((sendClaims.exp as number) - before).toBeGreaterThanOrEqual(HOST_TEST_TOKEN_TTL_SECONDS - 5);
    expect((sendClaims.exp as number) - before).toBeLessThanOrEqual(HOST_TEST_TOKEN_TTL_SECONDS + 5);

    const watchRes1 = await POST(postToken({ role: "watch" }));
    const watchRes2 = await POST(postToken({ role: "watch" }));
    expect(watchRes1.status).toBe(200);
    expect(watchRes2.status).toBe(200);
    const watchJson1 = (await watchRes1.json()) as { url: string; token: string };
    const watchJson2 = (await watchRes2.json()) as { url: string; token: string };

    const watchClaims1 = jwtPayload(watchJson1.token);
    const watchClaims2 = jwtPayload(watchJson2.token);
    expect(watchClaims1.sub).toMatch(/^host-test-watch-[0-9a-f]{8}$/);
    expect(watchClaims2.sub).toMatch(/^host-test-watch-[0-9a-f]{8}$/);
    expect(watchClaims1.sub).not.toBe(watchClaims2.sub);
    expect(watchClaims1.video).toEqual(hostTestGrant("watch"));
    // Watch can NEVER publish media tracks.
    expect((watchClaims1.video as Record<string, unknown>).canPublish).toBe(false);
    expect((watchClaims1.video as Record<string, unknown>).canSubscribe).toBe(true);
    expect((watchClaims1.video as Record<string, unknown>).canPublishData).toBe(true);
    expect((watchClaims1.video as Record<string, unknown>).room).toBe("hosttest");

    for (const forbidden of ["roomAdmin", "roomCreate", "roomList", "roomRecord", "ingressAdmin", "hidden", "recorder"]) {
      expect((sendClaims.video as Record<string, unknown>)[forbidden]).toBeUndefined();
      expect((watchClaims1.video as Record<string, unknown>)[forbidden]).toBeUndefined();
    }
  });

  it("rate limits excessive token requests per owner account", async () => {
    const rateOwnerId = "22222222-2222-4222-8222-222222222222";
    vi.stubEnv(CHAT_OWNER_ENV, rateOwnerId);
    authMock.mockResolvedValue(robAuth(rateOwnerId));

    for (let i = 0; i < 20; i++) {
      expect((await POST(postToken({ role: "watch" }))).status).toBe(200);
    }
    const limited = await POST(postToken({ role: "watch" }));
    expect(limited.status).toBe(429);
    expect(await limited.json()).toEqual({ error: "rate_limited" });
  });
});

describe("coded clock encode / decode round trip", () => {
  it("round-trips exact timestamps across 2020..2054 through 40 data bits + guard patterns", () => {
    const samples = [
      HOST_TEST_CLOCK_EPOCH_MS,
      HOST_TEST_CLOCK_EPOCH_MS + 1,
      Date.UTC(2023, 10, 14, 22, 13, 20, 456),
      Date.UTC(2026, 11, 2, 20, 13, 41, 789),
      HOST_TEST_CLOCK_EPOCH_MS + HOST_TEST_CLOCK_MAX_OFFSET_MS,
    ];
    for (const ts of samples) {
      const bits = encodeClockBits(ts);
      expect(bits).not.toBeNull();
      expect(bits).toHaveLength(HOST_TEST_CLOCK_TOTAL_CELLS);
      expect(decodeClockBits(bits!)).toBe(ts);
    }
  });

  it("rejects out-of-range timestamps, bad lengths, and corrupted guard bits", () => {
    expect(encodeClockBits(HOST_TEST_CLOCK_EPOCH_MS - 1)).toBeNull();
    expect(encodeClockBits(HOST_TEST_CLOCK_EPOCH_MS + HOST_TEST_CLOCK_MAX_OFFSET_MS + 1)).toBeNull();
    expect(encodeClockBits(Number.NaN)).toBeNull();

    const valid = encodeClockBits(Date.UTC(2026, 11, 2, 15, 0, 0, 123))!;
    expect(decodeClockBits(valid.slice(0, -1))).toBeNull();

    // Flip each guard position and ensure it is rejected.
    for (const idx of [0, 1, 2, 3, valid.length - 4, valid.length - 3, valid.length - 2, valid.length - 1]) {
      const corrupted = [...valid];
      corrupted[idx] = corrupted[idx] === 1 ? 0 : 1;
      expect(decodeClockBits(corrupted)).toBeNull();
    }
  });

  it("decodes video-range and slightly noisy cell lumas while rejecting flat/low-contrast frames", () => {
    const ts = Date.UTC(2026, 11, 2, 20, 30, 5, 912);
    const bits = encodeClockBits(ts)!;
    // Simulate limited-range YUV (16..235) with small compression noise (+/- 12).
    const lumas = bits.map((b, i) => (b === 1 ? 225 - (i % 9) : 22 + (i % 9)));
    expect(decodeClockLumas(lumas)).toBe(ts);

    // Blank black frame, blank white frame, and low-contrast gray frame all return null.
    expect(decodeClockLumas(new Array(HOST_TEST_CLOCK_TOTAL_CELLS).fill(0))).toBeNull();
    expect(decodeClockLumas(new Array(HOST_TEST_CLOCK_TOTAL_CELLS).fill(255))).toBeNull();
    expect(decodeClockLumas(bits.map((b) => (b === 1 ? 140 : 120)))).toBeNull();
  });
});

describe("clock offset, one-way delay, and stats math", () => {
  it("computes offset = t1 - (t0 + rtt/2) and picks the smallest RTT reply", () => {
    // True skew: sender clock is +1250ms ahead of watch clock.
    // Burst of 10 replies with varying jitter/RTT.
    const rtts = [64, 48, 30, 18, 42, 26, 55, 22, 36, 40];
    const samples = rtts.map((rtt, idx) => {
      const t0 = 10_000 + idx * 100;
      const t2 = t0 + rtt;
      const t1 = t0 + rtt / 2 + 1250;
      return computeClockSample(t0, t1, t2)!;
    });

    expect(samples).toHaveLength(10);
    const best = pickBestClockSync(samples)!;
    expect(best.rttMs).toBe(18);
    expect(best.offsetMs).toBe(1250);

    // Video frame drawn at sender time 20_000 (= watch time 18_750), rendered 185ms later at watch 18_935.
    expect(computeOneWayDelayMs(20_000, 18_935, best.offsetMs)).toBe(185);
  });

  it("handles negative clock skew (sender behind watch) accurately", () => {
    // Sender is 400ms behind watch.
    const sample = computeClockSample(5_000, 5_020 - 400, 5_040)!;
    expect(sample.rttMs).toBe(40);
    expect(sample.offsetMs).toBe(-400);
    // Frame drawn at sender time 9_600 (= watch 10_000), seen at watch 10_220 -> delay = 220ms.
    expect(computeOneWayDelayMs(9_600, 10_220, sample.offsetMs)).toBe(220);
  });

  it("rejects impossible RTT values", () => {
    expect(computeClockSample(1000, 1000, 999)).toBeNull();
    expect(computeClockSample(1000, 1000, 20_000)).toBeNull();
    expect(pickBestClockSync([])).toBeNull();
  });

  it("summarizes 30s delay window with current, min, median, max", () => {
    expect(summarizeWindow([])).toBeNull();
    expect(summarizeWindow([210, 180, 240, 190, 205])).toEqual({
      count: 5,
      current: 205,
      min: 180,
      median: 205,
      max: 240,
    });
    expect(summarizeWindow([100, 200, 300, 400])).toEqual({
      count: 4,
      current: 400,
      min: 100,
      median: 250,
      max: 400,
    });
  });

  it("computes bitrate and delta averages (encode ms/frame and jitter buffer delay)", () => {
    // 500_000 bytes over 1000ms = 4_000_000 bps (4 Mbps)
    expect(computeBitrateBps(100_000, 600_000, 1_000, 2_000)).toBe(4_000_000);
    expect(computeBitrateBps(600_000, 500_000, 1_000, 2_000)).toBeNull();
    expect(computeBitrateBps(100_000, 200_000, 2_000, 2_000)).toBeNull();

    // +0.30s encode time over +30 frames = 10.0 ms/frame
    expect(computeDeltaAverageMs(1.2, 1.5, 100, 130)).toBeCloseTo(10, 6);
    expect(computeDeltaAverageMs(1.2, 1.2, 100, 100)).toBeNull();
  });

  it("parses roles, modes, and clock ping/pong messages strictly", () => {
    expect(parseHostTestRole("send")).toBe("send");
    expect(parseHostTestRole("watch")).toBe("watch");
    for (const bad of ["", "host", null, undefined, 1]) expect(parseHostTestRole(bad)).toBeNull();

    expect(parseHostTestMode("watch")).toBe("watch");
    expect(parseHostTestMode("send")).toBe("send");
    expect(parseHostTestMode(undefined)).toBe("send");

    expect(parseClockMessage('{"type":"ping","id":1,"t0":1000}')).toEqual({ type: "ping", id: 1, t0: 1000 });
    expect(parseClockMessage('{"type":"pong","id":1,"t0":1000,"t1":1010}')).toEqual({
      type: "pong",
      id: 1,
      t0: 1000,
      t1: 1010,
    });
    expect(parseClockMessage('{"type":"pong","id":1,"t0":1000}')).toBeNull();
    expect(parseClockMessage("not-json")).toBeNull();
  });
});
