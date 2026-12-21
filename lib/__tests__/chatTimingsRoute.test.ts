import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const mock = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), insert: vi.fn(), rpc: vi.fn(), requireAdmin: vi.fn(), del: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/auth", () => ({ requireAdmin: mock.requireAdmin }));
vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: mock.admin,
  requestOriginAllowed: (req: NextRequest) => !req.headers.get("origin") || req.headers.get("origin") === "https://longboard.test",
}));

const batch = { device: "desktop", rows: [{ m: "room_switch", v: 180, r: "social" }, { m: "wrong_landing", v: 0, r: "main" }] };
let ip = 0;
function post(body: string, origin = "https://longboard.test", forwarded = `10.0.0.${++ip}`) {
  return new NextRequest("https://longboard.test/api/chat/timings", {
    method: "POST",
    headers: { "Content-Type": "text/plain;charset=UTF-8", origin, "x-forwarded-for": forwarded },
    body,
  });
}

beforeEach(() => {
  vi.resetModules();
  vi.clearAllMocks();
  mock.auth.mockResolvedValue({ ok: true, user: { id: "u1", email: "a@example.invalid", role: "user" } });
  mock.insert.mockResolvedValue({ error: null });
  mock.del.mockResolvedValue({ error: null, count: 3 });
  mock.admin.mockReturnValue({
    from: () => ({ delete: () => ({ lt: mock.del }) }),
    rpc: (name: string, args: unknown) => (name === "record_chat_timings" ? mock.insert(name, args) : mock.rpc(name, args)),
  });
});

describe("POST /api/chat/timings", () => {
  it("stores only metric, value, room and device", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    const response = await POST(post(JSON.stringify(batch)));
    expect(response.status).toBe(204);
    expect(mock.insert).toHaveBeenCalledWith("record_chat_timings", {
      p_device: "desktop",
      p_rows: [{ m: "room_switch", v: 180, r: "social" }, { m: "wrong_landing", v: 0, r: "main" }],
    });
  });
  it("passes the stream tag through (the old record_chat_timings ignores it)", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    const tagged = { device: "phone", rows: [{ m: "delivery_lag", v: 90, r: "main", s: "on" }, { m: "tap_response", v: 12, r: "main", s: "off" }, { m: "room_switch", v: 300, r: "social" }] };
    expect((await POST(post(JSON.stringify(tagged)))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledWith("record_chat_timings", { p_device: "phone", p_rows: tagged.rows });
    // #392: the return mark passes through too (the old record_chat_timings ignores it).
    mock.insert.mockClear();
    const back = { device: "phone", rows: [{ m: "delivery_lag", v: 420, r: "main", s: "off", a: "back" }] };
    expect((await POST(post(JSON.stringify(back)))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledWith("record_chat_timings", { p_device: "phone", p_rows: back.rows });
    // Anything but "on" or "off" rejects the batch.
    mock.insert.mockClear();
    const bad = { device: "phone", rows: [{ m: "delivery_lag", v: 90, r: "main", s: "alice" }] };
    expect((await POST(post(JSON.stringify(bad)))).status).toBe(204);
    expect(mock.insert).not.toHaveBeenCalled();
  });
  it("stores the open breakdown and drops metric names it does not know (#495)", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    const rows = [
      { m: "open_first_message", v: 2400, r: "main", s: "on" },
      { m: "open_ably_connect", v: 1900, r: "main", s: "on" },
      { m: "open_catchup", v: 2300, r: "main", s: "on" },
    ];
    const sent = { device: "phone", rows: [...rows, { m: "open_from_the_future", v: 5, r: "main", s: "on" }] };
    expect((await POST(post(JSON.stringify(sent)))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(1);
    expect(mock.insert).toHaveBeenCalledWith("record_chat_timings", { p_device: "phone", p_rows: rows });
  });
  it("keeps the rest of a batch when the database does not take the breakdown yet (#495)", async () => {
    mock.insert.mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } });
    const { POST } = await import("@/app/api/chat/timings/route");
    const rows = [
      { m: "open_first_message", v: 2400, r: "main", s: "on" },
      { m: "open_ably_connect", v: 1900, r: "main", s: "on" },
      { m: "open_catchup", v: 2300, r: "main", s: "on" },
    ];
    expect((await POST(post(JSON.stringify({ device: "phone", rows })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(2);
    expect(mock.insert).toHaveBeenLastCalledWith("record_chat_timings", { p_device: "phone", p_rows: [rows[0]] });
    // A batch with nothing new is not stored twice.
    mock.insert.mockClear();
    mock.insert.mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } });
    expect((await POST(post(JSON.stringify(batch)))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(1);
  });
  it("stores delivery path metrics and falls back cleanly on an unmigrated database (#605)", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    const rows = [
      { m: "delivery_lag", v: 320, r: "main", s: "on" },
      { m: "delivery_lag_ably", v: 320, r: "main", s: "on" },
      { m: "delivery_lag_catchup", v: 410, r: "main", s: "on", a: "back" },
      { m: "delivery_lag_postgres", v: 210, r: "social", s: "off" },
      { m: "delivery_lag_poll_create", v: 90, r: "social", s: "off" },
    ];
    expect((await POST(post(JSON.stringify({ device: "desktop", rows })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledWith("record_chat_timings", { p_device: "desktop", p_rows: rows });

    // DB has #495 (open breakdown) but not #605: strips only delivery_lag_* and keeps delivery_lag + open_catchup.
    mock.insert.mockClear();
    mock.insert.mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } });
    const mixed = [
      { m: "delivery_lag", v: 320, r: "main", s: "on" },
      { m: "delivery_lag_ably", v: 320, r: "main", s: "on" },
      { m: "open_catchup", v: 900, r: "main", s: "on" },
    ];
    expect((await POST(post(JSON.stringify({ device: "phone", rows: mixed })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(2);
    expect(mock.insert).toHaveBeenLastCalledWith("record_chat_timings", {
      p_device: "phone",
      p_rows: [mixed[0], mixed[2]],
    });

    // DB lacks both #605 and #495: strips delivery_lag_* first, then open_* as well.
    mock.insert.mockClear();
    mock.insert
      .mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } })
      .mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } });
    expect((await POST(post(JSON.stringify({ device: "phone", rows: mixed })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(3);
    expect(mock.insert).toHaveBeenLastCalledWith("record_chat_timings", {
      p_device: "phone",
      p_rows: [mixed[0]],
    });
  });
  it("stores the realtime connection stages and strips them first on a database without them (#652)", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    const rows = [
      { m: "open_first_message", v: 2400, r: "main", s: "on" },
      { m: "open_ably_connect", v: 1900, r: "main", s: "on" },
      { m: "open_ably_token_start", v: 120, r: "main", s: "on" },
      { m: "open_ably_token", v: 480, r: "main", s: "on" },
      { m: "open_ably_library", v: 900, r: "main", s: "on" },
      { m: "delivery_lag_ably", v: 200, r: "main", s: "on" },
    ];
    expect((await POST(post(JSON.stringify({ device: "desktop", rows })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledWith("record_chat_timings", { p_device: "desktop", p_rows: rows });

    // A database with #605 but not #652: only the three stages go.
    mock.insert.mockClear();
    mock.insert.mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } });
    expect((await POST(post(JSON.stringify({ device: "desktop", rows })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(2);
    expect(mock.insert).toHaveBeenLastCalledWith("record_chat_timings", { p_device: "desktop", p_rows: [rows[0], rows[1], rows[5]] });

    // Lacking #652, #605 and #495: each generation goes in turn, newest first.
    mock.insert.mockClear();
    mock.insert
      .mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } })
      .mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } })
      .mockResolvedValueOnce({ error: { code: "23514", message: "violates check constraint" } });
    expect((await POST(post(JSON.stringify({ device: "desktop", rows })))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(4);
    expect(mock.insert).toHaveBeenLastCalledWith("record_chat_timings", { p_device: "desktop", p_rows: [rows[0]] });
  });
  it("quietly ignores invalid batches before auth or the database", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    const text = JSON.stringify({ device: "desktop", rows: [{ m: "room_switch", v: 1, r: "main", body: "secret message" }] });
    expect((await POST(post(text))).status).toBe(204);
    expect(mock.auth).not.toHaveBeenCalled();
    expect(mock.insert).not.toHaveBeenCalled();
  });
  it("rejects foreign origins", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    expect((await POST(post(JSON.stringify(batch), "https://evil.test"))).status).toBe(403);
    expect(mock.insert).not.toHaveBeenCalled();
  });
  it("drops batches from signed-out callers", async () => {
    mock.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const { POST } = await import("@/app/api/chat/timings/route");
    expect((await POST(post(JSON.stringify(batch)))).status).toBe(204);
    expect(mock.insert).not.toHaveBeenCalled();
  });
  it("rate-limits one caller", async () => {
    const { POST } = await import("@/app/api/chat/timings/route");
    for (let i = 0; i < 20; i++) await POST(post(JSON.stringify(batch), "https://longboard.test", "10.9.9.9"));
    expect(mock.insert).toHaveBeenCalledTimes(12);
  });
  it("stays quiet and backs off while the table does not exist", async () => {
    mock.insert.mockResolvedValue({ error: { code: "PGRST202", message: "missing" } });
    const { POST } = await import("@/app/api/chat/timings/route");
    expect((await POST(post(JSON.stringify(batch)))).status).toBe(204);
    expect((await POST(post(JSON.stringify(batch)))).status).toBe(204);
    expect(mock.insert).toHaveBeenCalledTimes(1);
  });
  it("GET returns the server clock", async () => {
    const { GET } = await import("@/app/api/chat/timings/route");
    const body = await (await GET()).json();
    expect(Math.abs(body.now - Date.now())).toBeLessThan(1000);
  });
});

describe("GET /api/chat/timings/stats", () => {
  const get = (auth?: string) =>
    new NextRequest("https://longboard.test/api/chat/timings/stats?days=7", { headers: auth ? { authorization: auth } : {} });
  it("needs the read token or an admin", async () => {
    vi.stubEnv("CHAT_TIMINGS_READ_TOKEN", "read-token-for-tests");
    mock.requireAdmin.mockResolvedValue({ ok: false, status: 401, error: "unauthenticated" });
    const { GET } = await import("@/app/api/chat/timings/stats/route");
    expect((await GET(get("Bearer wrong"))).status).toBe(401);
    expect((await GET(get())).status).toBe(401);
    expect(mock.rpc).not.toHaveBeenCalled();
  });
  it("returns daily median and p95 per metric and device", async () => {
    vi.stubEnv("CHAT_TIMINGS_READ_TOKEN", "read-token-for-tests");
    mock.rpc.mockImplementation(async (name: string) =>
      name === "chat_timings_daily"
        ? {
            data: [
              { day: "2026-10-15", metric: "send_visible", device: "phone", samples: "40", median: 412.5, p95: 1210.2, wrong_share: 1 },
              { day: "2026-10-15", metric: "wrong_landing", device: "desktop", samples: 9, median: 0, p95: 36, wrong_share: 0.111 },
            ],
            error: null,
          }
        : name === "chat_timings_daily_by_return"
          ? {
              data: [
                { day: "2026-10-15", metric: "delivery_lag", device: "phone", stream: "off", back: false, samples: 20, median: 300, p95: 800, wrong_share: 1 },
                { day: "2026-10-15", metric: "delivery_lag", device: "phone", stream: "off", back: true, samples: 5, median: 400, p95: 1500.4, wrong_share: 1 },
                { day: "2026-10-15", metric: "delivery_lag", device: "phone", stream: null, back: false, samples: 3, median: 40000, p95: 90000, wrong_share: 1 },
              ],
              error: null,
            }
          : {
            data: [
              { day: "2026-10-15", metric: "send_visible", device: "phone", stream: "off", samples: 30, median: 450, p95: 1300, wrong_share: 1 },
              { day: "2026-10-15", metric: "send_visible", device: "phone", stream: "on", samples: 6, median: 300, p95: 700, wrong_share: 1 },
              { day: "2026-10-15", metric: "send_visible", device: "phone", stream: null, samples: 4, median: 400, p95: 900, wrong_share: 1 },
            ],
            error: null,
          },
    );
    const { GET } = await import("@/app/api/chat/timings/stats/route");
    const response = await GET(get("Bearer read-token-for-tests"));
    expect(response.status).toBe(200);
    expect(mock.rpc).toHaveBeenCalledWith("chat_timings_daily", { p_days: 7 });
    expect(mock.rpc).toHaveBeenCalledWith("chat_timings_daily_by_stream", { p_days: 7 });
    expect(mock.rpc).toHaveBeenCalledWith("chat_timings_daily_by_return", { p_days: 7 });
    expect(await response.json()).toEqual({
      days: 7,
      timezone: "America/Chicago",
      ready: true,
      // Unchanged for the dashboard's Chat speed page.
      rows: [
        { day: "2026-10-15", metric: "send_visible", device: "phone", samples: 40, median: 413, p95: 1210 },
        { day: "2026-10-15", metric: "wrong_landing", device: "desktop", samples: 9, median: 0, p95: 36, wrongShare: 0.111 },
      ],
      // EVENT-STREAM step 3: the same split by whether the stream was on for the sample.
      streamReady: true,
      byStream: [
        { day: "2026-10-15", metric: "send_visible", device: "phone", stream: "off", samples: 30, median: 450, p95: 1300 },
        { day: "2026-10-15", metric: "send_visible", device: "phone", stream: "on", samples: 6, median: 300, p95: 700 },
        { day: "2026-10-15", metric: "send_visible", device: "phone", stream: "unknown", samples: 4, median: 400, p95: 900 },
      ],
      // #392: split again by whether the timing was taken just after a return from the background.
      returnReady: true,
      byReturn: [
        { day: "2026-10-15", metric: "delivery_lag", device: "phone", stream: "off", back: false, samples: 20, median: 300, p95: 800 },
        { day: "2026-10-15", metric: "delivery_lag", device: "phone", stream: "off", back: true, samples: 5, median: 400, p95: 1500 },
        { day: "2026-10-15", metric: "delivery_lag", device: "phone", stream: "unknown", back: false, samples: 3, median: 40000, p95: 90000 },
      ],
    });
  });
  it("keeps the unsplit rows before the stream tag's migration", async () => {
    vi.stubEnv("CHAT_TIMINGS_READ_TOKEN", "read-token-for-tests");
    mock.rpc.mockImplementation(async (name: string) =>
      name === "chat_timings_daily"
        ? { data: [{ day: "2026-10-15", metric: "tap_response", device: "desktop", samples: 3, median: 20, p95: 40, wrong_share: 1 }], error: null }
        : { data: null, error: { code: "PGRST202" } },
    );
    const { GET } = await import("@/app/api/chat/timings/stats/route");
    expect(await (await GET(get("Bearer read-token-for-tests"))).json()).toEqual({
      days: 7,
      timezone: "America/Chicago",
      ready: true,
      rows: [{ day: "2026-10-15", metric: "tap_response", device: "desktop", samples: 3, median: 20, p95: 40 }],
      streamReady: false,
      byStream: [],
      returnReady: false,
      byReturn: [],
    });
  });
  it("reports not ready before the migration", async () => {
    mock.requireAdmin.mockResolvedValue({ ok: true, user: { id: "a", email: "a@example.invalid", role: "admin" } });
    mock.rpc.mockResolvedValue({ data: null, error: { code: "PGRST202" } });
    const { GET } = await import("@/app/api/chat/timings/stats/route");
    expect(await (await GET(get())).json()).toMatchObject({ ready: false, rows: [] });
  });
});

describe("GET /api/cron/chat-timings", () => {
  it("deletes rows older than 30 days with the cron secret", async () => {
    vi.stubEnv("CRON_SECRET", "cron-for-tests");
    const { GET } = await import("@/app/api/cron/chat-timings/route");
    const unauthorized = await GET(new NextRequest("https://longboard.test/api/cron/chat-timings"));
    expect(unauthorized.status).toBe(401);
    const response = await GET(
      new NextRequest("https://longboard.test/api/cron/chat-timings", { headers: { authorization: "Bearer cron-for-tests" } }),
    );
    expect(await response.json()).toEqual({ deleted: 3 });
    const cutoff = Date.parse(mock.del.mock.calls[0][1]);
    expect(Math.abs(Date.now() - 30 * 86_400_000 - cutoff)).toBeLessThan(5_000);
    expect(mock.del.mock.calls[0][0]).toBe("created_at");
  });
});
