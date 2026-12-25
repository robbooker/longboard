// /api/health (the outside uptime check's door) and /api/cron/watchdog (the cron's door). The
// watchdog's rules and its run are tested in opsWatchdog.test.ts and opsWatchdogServer.test.ts.
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mocks = vi.hoisted(() => ({
  client: null as unknown,
  run: vi.fn(),
  post: vi.fn(),
}));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => mocks.client }));
vi.mock("@/lib/opsWatchdogServer", () => ({ runWatchdog: mocks.run }));
vi.mock("@/lib/chatMgmtBotPost", () => ({ postMgmtRoomAsBot: mocks.post }));

/** A stand-in database for the health read: answers, errors, or never answers until its signal fires. */
function healthDb(mode: "ok" | "error" | "throws" | "hangs" | "slow") {
  const seen = { table: "", columns: "", limit: 0, reads: 0, signal: null as AbortSignal | null };
  const chain = {
    select: (columns: string) => ((seen.columns = columns), chain),
    limit: (n: number) => ((seen.limit = n), chain),
    abortSignal(signal: AbortSignal) {
      seen.signal = signal;
      seen.reads++;
      if (mode === "throws") return Promise.reject(new Error("fetch failed"));
      if (mode === "slow") return new Promise((resolve) => setTimeout(() => resolve({ data: [{ room_slug: "main" }], error: null }), 50));
      if (mode === "hangs") return new Promise((resolve) => signal.addEventListener("abort", () => resolve({ data: null, error: { message: "aborted" } })));
      return Promise.resolve(mode === "ok" ? { data: [{ room_slug: "main" }], error: null } : { data: null, error: { message: "connection refused: secret-host" } });
    },
  };
  return { seen, db: { from: (table: string) => ((seen.table = table), chain) } };
}

describe("/api/health", () => {
  const health = async () => {
    const { GET } = await import("@/app/api/health/route");
    const response = await GET();
    return { status: response.status, body: await response.json(), cache: response.headers.get("cache-control"), text: JSON.stringify([...response.headers]) };
  };
  beforeEach(() => {
    vi.resetModules();
  });
  afterEach(() => {
    vi.useRealTimers();
  });

  it("answers 200 with a tiny body after one trivial read", async () => {
    const { db, seen } = healthDb("ok");
    mocks.client = db;
    expect(await health()).toMatchObject({ status: 200, body: { ok: true }, cache: "no-store" });
    expect(seen).toMatchObject({ table: "longboard_chat_room_state", columns: "room_slug", limit: 1, reads: 1 });
  });
  it("answers 503 when the database errors, throws or is not set up, and says nothing about why", async () => {
    for (const mode of ["error", "throws"] as const) {
      vi.resetModules();
      mocks.client = healthDb(mode).db;
      const answer = await health();
      expect(answer).toMatchObject({ status: 503, body: { ok: false }, cache: "no-store" });
      expect(Object.keys(answer.body)).toEqual(["ok"]);
    }
    vi.resetModules();
    mocks.client = null;
    expect(await health()).toMatchObject({ status: 503, body: { ok: false } });
  });
  it("gives up after 3 seconds when the database does not answer", async () => {
    vi.useFakeTimers();
    const { db, seen } = healthDb("hangs");
    mocks.client = db;
    const pending = health();
    await vi.advanceTimersByTimeAsync(2900);
    expect(seen.signal?.aborted).toBe(false);
    await vi.advanceTimersByTimeAsync(200);
    expect(await pending).toMatchObject({ status: 503, body: { ok: false } });
  });
  it("keeps its answer for 5 seconds, so a burst of requests costs one read", async () => {
    vi.useFakeTimers();
    const { db, seen } = healthDb("ok");
    mocks.client = db;
    const { GET } = await import("@/app/api/health/route");
    for (let i = 0; i < 20; i++) expect((await GET()).status).toBe(200);
    expect(seen.reads).toBe(1);
    await vi.advanceTimersByTimeAsync(5001);
    mocks.client = healthDb("error").db;
    expect((await GET()).status).toBe(503);
  });
  it("shares a read that is under way: a burst on a cold or expired answer still costs one read", async () => {
    const { db, seen } = healthDb("slow");
    mocks.client = db;
    const { GET } = await import("@/app/api/health/route");
    const burst = await Promise.all(Array.from({ length: 25 }, () => GET()));
    expect(burst.map((response) => response.status)).toEqual(Array(25).fill(200));
    expect(seen.reads).toBe(1);
    // Expired: again one read for the whole burst.
    vi.useFakeTimers({ toFake: ["Date"] });
    vi.setSystemTime(Date.now() + 5001);
    const again = await Promise.all(Array.from({ length: 25 }, () => GET()));
    expect(again.every((response) => response.status === 200)).toBe(true);
    expect(seen.reads).toBe(2);
  });
  it("tells no version, key or member detail, and is not behind the sign-in check", async () => {
    process.env.VERCEL_GIT_COMMIT_SHA = "abc123synthetic";
    try {
      mocks.client = healthDb("ok").db;
      const answer = await health();
      expect(JSON.stringify(answer.body) + answer.text).not.toMatch(/abc123synthetic|secret|version/i);
    } finally {
      delete process.env.VERCEL_GIT_COMMIT_SHA;
    }
    const middleware = readFileSync("middleware.ts", "utf8");
    expect(middleware).not.toContain("/api/health");
    const source = readFileSync("app/api/health/route.ts", "utf8");
    expect(source).not.toMatch(/process\.env|console\./);
  });
});

describe("/api/cron/watchdog", () => {
  const SECRET = "w".repeat(40);
  const call = async (token: string | null) => {
    const { GET } = await import("@/app/api/cron/watchdog/route");
    return GET(new NextRequest("https://longboard.test/api/cron/watchdog", { headers: token ? { authorization: `Bearer ${token}` } : {} }));
  };
  beforeEach(() => {
    mocks.run.mockReset();
    mocks.post.mockReset();
    mocks.client = { marker: "db" };
  });
  afterEach(() => {
    delete process.env.CRON_SECRET;
  });

  it("is for the cron only", async () => {
    expect((await call(SECRET)).status).toBe(500); // no secret set: closed
    process.env.CRON_SECRET = SECRET;
    expect((await call(null)).status).toBe(401);
    expect((await call("x".repeat(40))).status).toBe(401);
    expect(mocks.run).not.toHaveBeenCalled();
  });
  it("runs the watchdog, posting through the Mgmt room's Booker Bot path", async () => {
    process.env.CRON_SECRET = SECRET;
    mocks.run.mockImplementation(async ({ post }) => {
      await post("Watchdog:\n\nSomething.", "00000000-0000-4000-8000-000000000001");
      return { status: "posted", checked: ["cron"], unread: [], said: ["x"] };
    });
    mocks.post.mockResolvedValue({ status: "posted", messageId: "m1" });
    const response = await call(SECRET);
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    expect(await response.json()).toMatchObject({ status: "posted" });
    expect(mocks.post).toHaveBeenCalledWith(mocks.client, { body: "Watchdog:\n\nSomething.", clientId: "00000000-0000-4000-8000-000000000001" });
  });
  it("answers 200 when quiet and 503 when it could not do its work", async () => {
    process.env.CRON_SECRET = SECRET;
    mocks.run.mockResolvedValue({ status: "quiet", checked: [], unread: [] });
    expect((await call(SECRET)).status).toBe(200);
    for (const status of ["unavailable", "post_failed", "save_failed"]) {
      mocks.run.mockResolvedValue({ status });
      expect((await call(SECRET)).status, status).toBe(503);
    }
    mocks.run.mockRejectedValue(new Error("boom"));
    expect((await call(SECRET)).status).toBe(500);
    mocks.client = null;
    expect((await call(SECRET)).status).toBe(503);
  });
  it("is scheduled every five minutes, and AI Insights has its retry hour", () => {
    const crons = JSON.parse(readFileSync("vercel.json", "utf8")).crons as { path: string; schedule: string }[];
    expect(crons.find((cron) => cron.path === "/api/cron/watchdog")?.schedule).toBe("*/5 * * * *");
    // 00:30 and 01:30 UTC are 8:30 PM New York in summer and winter; 01:30 and 02:30 are the hour after.
    expect(crons.find((cron) => cron.path === "/api/cron/ai-insights")?.schedule).toBe("30 0,1,2 * * 2-6");
    expect(new Set(crons.map((cron) => cron.path)).size).toBe(crons.length);
  });
});
