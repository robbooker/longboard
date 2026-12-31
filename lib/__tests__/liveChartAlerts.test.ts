import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { alertSound } from "@/components/chat/liveChart/alertSound";
import { NextRequest } from "next/server";
import { checkPrice, sideOf, type Armed } from "@/lib/liveChart/alerts";
import { claim, watchAlerts } from "@/lib/liveChart/alerts.server";
import { GET, POST, DELETE, PATCH } from "@/app/api/chat/live-chart/alerts/route";
import { GET as cron } from "@/app/api/cron/chart-alerts/route";

const { auth, admin, origin, snapshots, publish, channel, later, quotes, drain } = vi.hoisted(() => ({
  auth: vi.fn(), admin: vi.fn(), origin: vi.fn(), snapshots: vi.fn(), publish: vi.fn(), channel: vi.fn(), later: vi.fn(), quotes: vi.fn(), drain: vi.fn(),
}));
vi.mock("next/server", async (original) => ({ ...await original<typeof import("next/server")>(), after: later }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatPush", () => ({ drainChatPushJobs: drain }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));
vi.mock("@/lib/liveChart/quotes.server", () => ({ snapshots, loadQuotes: quotes }));
vi.mock("@/lib/chatRealtimePublish", () => ({ chatRealtimePublisher: () => ({ channels: { get: channel } }) }));

const now = Date.parse("2026-12-31T15:30:10Z");
const id = "00000000-0000-4000-8000-000000000001";
const member = "00000000-0000-4000-8000-000000000002";
const alert = { id, symbol: "DFLI", price: 5 };
const row: Armed = { ...alert, account_id: "one", armed_at: new Date(now - 80000).toISOString(), side: "up" };
const tick = (fmv: number, time = now) => ({ ticker: "DFLI", fmv, fmv_last_updated: time * 1e6 });
const request = (body: unknown = alert) => new NextRequest("https://test.invalid/?id=" + id, { method: "POST", body: JSON.stringify(body) });

function database(...results: unknown[]) {
  const chain = {
    select: vi.fn().mockReturnThis(), update: vi.fn().mockReturnThis(), insert: vi.fn().mockReturnThis(),
    delete: vi.fn().mockReturnThis(), eq: vi.fn().mockReturnThis(), neq: vi.fn().mockReturnThis(),
    is: vi.fn().mockReturnThis(), order: vi.fn().mockReturnThis(), limit: vi.fn().mockReturnThis(),
    gte: vi.fn().mockReturnThis(), maybeSingle: vi.fn().mockReturnThis(), in: vi.fn().mockReturnThis(), not: vi.fn().mockReturnThis(),
    then: (resolve: (answer: unknown) => void) => resolve({ data: results.shift(), error: null }),
  };
  admin.mockReturnValue({ from: () => chain, rpc: vi.fn(() => ({ abortSignal: async () => ({ error: null }) })) });
  return chain;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers();
  vi.setSystemTime(now);
  origin.mockReturnValue(true);
  auth.mockResolvedValue({ ok: true, user: { id: "one" }, access: { admin: true } });
  quotes.mockResolvedValue({ DFLI: { price: 4 } });
  channel.mockReturnValue({ publish });
});
afterEach(() => { vi.useRealTimers(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); vi.restoreAllMocks(); });

describe("price crossings", () => {
  it("counts touches and gaps in the armed direction only", () => {
    expect([4, 5, 6].map((n) => checkPrice(row, tick(n), now).firedPrice)).toEqual([null, 5, 6]);
    expect([4, 5, 6].map((n) => checkPrice({ ...row, side: "down" }, tick(n), now).firedPrice)).toEqual([4, 5, null]);
    expect([4, 5, 6, null].map((n) => sideOf(5, n))).toEqual(["up", null, "down", null]);
  });
  it("waits for the first different price and ignores old or pre-arm prices", () => {
    const unknown = { ...row, side: null };
    expect(checkPrice(unknown, tick(5), now)).toEqual({ side: null, firedPrice: null });
    expect(checkPrice(unknown, tick(6), now)).toEqual({ side: "down", firedPrice: null });
    expect(checkPrice(row, tick(6, now - 30001), now).firedPrice).toBeNull();
    expect(checkPrice(row, tick(6, now - 30000), now).firedPrice).toBe(6);
    for (const t of [now - 1001, now - 1000]) {
      expect(checkPrice({ ...row, armed_at: new Date(now - 1000).toISOString() }, tick(6, t), now).firedPrice).toBeNull();
    }
  });
  it("counts a wick only when the entire minute followed arming", () => {
    const minute = { last_minute: { last_updated: (now - 9000) * 1e6, high: 6, low: 3, close: 4 } };
    expect(checkPrice(row, { ...tick(4.2), ...minute }, now).firedPrice).toBe(4.2);
    expect(checkPrice({ ...row, side: "down" }, minute, now).firedPrice).toBe(4);
    expect(checkPrice({ ...row, armed_at: new Date(now - 65000).toISOString() }, minute, now).firedPrice).toBeNull();
  });
});

describe("the account route", () => {
  it("hides every method from signed-out and ineligible accounts and checks write origins", async () => {
    for (const answer of [{ ok: false }, { ok: true, access: {} }, { ok: true, access: { admin: true }, apiToken: true }]) {
      auth.mockResolvedValue(answer);
      expect((await GET()).status).toBe(404);
      for (const write of [POST, PATCH, DELETE]) expect((await write(request())).status).toBe(404);
    }
    origin.mockReturnValue(false);
    for (const write of [POST, PATCH, DELETE]) expect((await write(request())).status).toBe(403);
    expect(admin).not.toHaveBeenCalled();
  });
  it("returns only the account's pending and recent unseen alerts", async () => {
    const recent = { ...alert, id: member, fired_price: "5.1", fired_at: new Date(now).toISOString() };
    const db = database([alert, recent], [recent]);
    const answer = await GET();
    expect(answer.headers.get("cache-control")).toContain("no-store");
    expect(await answer.json()).toEqual({ me: "one", waiting: [alert], fired: [
      { ...alert, id: member, firedPrice: 5.1, firedAt: recent.fired_at },
    ] });
    expect(db.eq.mock.calls).toEqual([["account_id", "one"], ["account_id", "one"]]);
    expect(db.is).toHaveBeenCalledWith("seen_at", null);
    expect(db.gte).toHaveBeenCalledWith("fired_at", new Date(now - 86400000).toISOString());
    expect(db.limit).toHaveBeenCalledWith(10);
  });
  it("rejects a foreign id, a switched account and a 51st line", async () => {
    database({ account_id: "other" });
    expect((await POST(request())).status).toBe(404);
    expect((await POST(request({ ...alert, me: "another" }))).status).toBe(409);
    const db = database(null, Array(50).fill(row));
    const answer = await POST(request());
    expect(answer.status).toBe(409);
    expect(await answer.json()).toEqual({ error: "full" });
    expect(db.insert).not.toHaveBeenCalled();
  });
  it("starts the first watch, retries safely and rearms a move", async () => {
    const db = database(null, [], [], [row], [], row, row, [row]);
    expect((await POST(request())).ok).toBe(true);
    expect(later).toHaveBeenCalledOnce();
    expect(db.insert).toHaveBeenCalledWith({ ...row, armed_at: new Date(now).toISOString() });
    expect((await POST(request())).ok).toBe(true);
    expect(db.update).not.toHaveBeenCalled();
    expect((await POST(request({ ...alert, price: 3 }))).ok).toBe(true);
    expect(db.update).toHaveBeenCalledWith({ symbol: "DFLI", price: 3, side: "down", armed_at: new Date(now).toISOString() });
  });
  it("scopes both dismissal and removal to this account", async () => {
    const db = database([], [row]);
    expect((await PATCH(request({ seen: [id] }))).ok).toBe(true);
    expect((await DELETE(request())).ok).toBe(true);
    expect(db.eq.mock.calls.filter(([key]) => key === "account_id")).toEqual([["account_id", "one"], ["account_id", "one"]]);
  });
});

describe("the watcher", () => {
  it("claims the exact arming once", async () => {
    const db = database([row], []);
    expect(await claim(admin(), row, 6, now)).toBe(true);
    expect(await claim(admin(), row, 6, now)).toBe(false);
    expect(db.eq).toHaveBeenCalledWith("id", id);
    expect(db.eq).toHaveBeenCalledWith("armed_at", row.armed_at);
    expect(db.is).toHaveBeenCalledWith("fired_at", null);
  });
  it("sends just an id to the member of the winning account", async () => {
    const db = database([row, { ...row, id: member }], [row], [], { id: member }, []);
    snapshots.mockResolvedValue([tick(6)]);
    const run = watchAlerts();
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(snapshots.mock.calls).toEqual([[["DFLI"]]]);
    expect(db.eq).toHaveBeenCalledWith("user_id", "one");
    expect(admin().rpc.mock.calls).toEqual([["queue_chat_chart_push", {
      actor: row.account_id, p_alert: id, p_armed: row.armed_at, p_fired: new Date(now).toISOString(),
      p_symbol: row.symbol, p_price: row.price,
    }]]);
    expect(drain).toHaveBeenCalledTimes(1); // sent now, not at the next minute
    expect(channel.mock.calls[0][0]).toContain(member);
    expect(publish.mock.calls).toEqual([["chart-alert", { id }]]);
  });
  it("shares one push run between alerts that fire together, with a last pass for the late ones", async () => {
    const many = Array.from({ length: 20 }, (_, i) => ({ ...row, id: `${i}`, account_id: `${i}` }));
    database(many, ...many.map(() => [row]), ...many.map(() => ({ id: member })), []);
    snapshots.mockResolvedValue([tick(6)]);
    let active = 0, most = 0;
    drain.mockImplementation(async () => {
      most = Math.max(most, ++active);
      await new Promise((resolve) => setTimeout(resolve, 500));
      active--;
    });
    const run = watchAlerts();
    await vi.advanceTimersByTimeAsync(4000);
    await run;
    expect(admin().rpc).toHaveBeenCalledTimes(20);
    expect(most).toBe(1);
    expect(drain).toHaveBeenCalledTimes(2);
    drain.mockReset();
  });
  it("still tells both members when queueing fails", async () => {
    database([row, { ...row, id: member, account_id: "two" }], [row], [row], { id: member }, { id }, []);
    admin().rpc.mockImplementation(() => { throw new Error("unavailable"); });
    snapshots.mockResolvedValue([tick(6)]);
    const run = watchAlerts();
    await vi.advanceTimersByTimeAsync(2000);
    await run;
    expect(publish).toHaveBeenCalledTimes(2);
    expect(admin().rpc).toHaveBeenCalledTimes(2);
    expect(drain).not.toHaveBeenCalled();
  });
  it("goes on looking while a signal hangs, and ends in time all the same", async () => {
    database([row, { ...row, id: member, symbol: "SPY" }], [row], { id: member }, [{ ...row, id: member, symbol: "SPY" }], []);
    publish.mockReturnValue(new Promise(() => {}));
    snapshots.mockResolvedValueOnce([tick(6)]).mockResolvedValue([]);
    let over = false;
    const run = watchAlerts(Date.now() + 5000).then(() => { over = true; });
    await vi.advanceTimersByTimeAsync(2100);
    expect(snapshots).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(6000);
    expect(over).toBe(true);
    await run;
  });
  it("logs only a status and retries a failed look two seconds later", async () => {
    const log = vi.spyOn(console, "info").mockImplementation(() => {});
    database([row], [row], []);
    snapshots.mockRejectedValueOnce(new Error("503")).mockResolvedValueOnce([tick(4)]);
    const run = watchAlerts();
    await vi.advanceTimersByTimeAsync(4000);
    await run;
    expect(snapshots).toHaveBeenCalledTimes(2);
    expect(log.mock.calls).toEqual([["[chart-alerts]", "503"]]);
  });
  it("requires the cron secret and stops immediately outside hours or without work", async () => {
    vi.stubEnv("CRON_SECRET", "fixture");
    expect((await cron(request())).status).toBe(401);
    const signed = new Request("https://test.invalid", { headers: { authorization: "Bearer fixture" } });
    for (const time of ["2026-12-31T08:59Z", "2027-01-01T01:00Z", "2027-01-02T16:00Z"]) {
      vi.setSystemTime(new Date(time));
      expect((await cron(signed)).ok).toBe(true);
    }
    expect(admin).not.toHaveBeenCalled();
    vi.setSystemTime(now);
    database([]);
    expect((await cron(signed)).ok).toBe(true);
    expect(admin).toHaveBeenCalledOnce();
    expect(snapshots).not.toHaveBeenCalled();
  });
});

it("a locked window leaves the sound for a window that can play it", async () => {
  const events = new EventTarget(), items = new Map<string, string>();
  vi.stubGlobal("window", events);
  vi.stubGlobal("localStorage", { getItem: (key: string) => items.get(key), setItem: (key: string, value: string) => items.set(key, value) });
  vi.stubGlobal("navigator", { locks: { request: async (_: string, run: () => void) => run() } });
  const start = vi.fn(), frequency = { setValueAtTime: vi.fn() };
  vi.stubGlobal("AudioContext", class {
    state = "running";
    currentTime = 0;
    createOscillator() { return { start, frequency, connect: vi.fn(), stop: vi.fn() }; }
    createGain() { return { gain: { setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }, connect: vi.fn() }; }
    close() {}
  });
  const unlocked = alertSound();
  events.dispatchEvent(new Event("keydown"));
  const locked = alertSound();
  locked.update([id]);
  expect(items.size).toBe(0);
  unlocked.update([id]);
  events.dispatchEvent(new Event("pointerdown"));
  expect(start).toHaveBeenCalledOnce();
  expect(frequency.setValueAtTime.mock.calls.map(([hz]) => hz)).toEqual([659, 988, 659, 988, 659, 988]);
  locked.stop();
  unlocked.stop();
});
