import { unpack } from "@/lib/pairs/payload";
import { afterEach, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { GET } from "@/app/api/chat/pairs/route";
import PairsPage from "@/app/chat/pairs/page";
import { favorites } from "@/lib/pairs/favorites";

const mocks = vi.hoisted(() => ({ auth: vi.fn(), prices: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mocks.auth }));
vi.mock("@/lib/chatRole", () => ({ isChatAdmin: (a: { admin: boolean }) => a.admin }));
vi.mock("@/lib/polygon-api", () => ({ polygonFetch: mocks.prices }));
vi.mock("next/cache", () => ({ unstable_cache: (f: unknown) => f }));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw Error("not found");
  },
  redirect: (path: string) => {
    throw Error(path);
  },
}));
vi.mock("@/app/chat/pairs/Board", () => ({ default: () => null }));
afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllEnvs();
  vi.useRealTimers();
});
const request = new NextRequest("http://localhost/api/chat/pairs");
it("denies members, tokens and agents before fetching", async () => {
  for (const role of [{ admin: false }, { admin: true, apiToken: true }, { admin: true, agent: true }]) {
    mocks.auth.mockResolvedValue({ ok: true, ...role });
    await expect(PairsPage()).rejects.toThrow("not found");
    expect((await GET(request)).status).toBe(404);
  }
  expect(mocks.prices).not.toHaveBeenCalled();
});
it("redirects signed-out visitors to chat login", async () => {
  mocks.auth.mockResolvedValue({ ok: false, status: 401, error: "signed_out" });
  await expect(PairsPage()).rejects.toThrow("/chat/login");
  expect((await GET(request)).status).toBe(401);
});
it("allows admins, loads each symbol once and isolates a price failure", async () => {
  mocks.auth.mockResolvedValue({ ok: true, admin: true });
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  vi.stubEnv("POLYGON_API_KEY", "synthetic-secret");
  mocks.prices.mockImplementation(async (path: string) => {
    if (path.includes("/NVDA/")) throw Error("no prices synthetic-secret");
    return {
      results: Array.from({ length: 700 }, (_, i) => ({
        t: Date.UTC(2022, 0, i + 1),
        c: 80 + i / 10 + Math.cos(i),
      })),
    };
  });
  expect(await PairsPage()).toBeTruthy();
  const response = await GET(request);
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("no-store");
  expect(mocks.auth).toHaveBeenLastCalledWith(request, undefined, { fresh: true });
  expect(mocks.prices).toHaveBeenCalledTimes(new Set(favorites.flatMap((p) => [p.a, p.b])).size);
  expect(warn).toHaveBeenCalledTimes(1);
  expect(warn).toHaveBeenCalledWith("Pairs prices", "NVDA", "no prices [redacted]");
  const payload = await response.json();
  const rows = unpack(payload);
  const cad = rows.find((p) => p.id === "aud-cad")!;
  expect(cad.stats!.days[0].b).toBe(Number((1 / 81).toPrecision(5)));
  expect(cad.stats!.days[309].stretch).toBeNull();
  expect(cad.stats!.days[310].stretch).toBeTypeOf("number");
  expect(cad.stats!.days.at(-1)!.rolling).toBe(cad.stats!.recent);
  expect(rows).toHaveLength(20);
  for (const row of rows) expect(row.stats === null).toBe([row.a, row.b].includes("NVDA"));
});
it.each([
  ["2026-07-07T19:59:00Z", "2026-07-06"],
  ["2026-07-07T20:00:00Z", "2026-07-07"],
  ["2026-11-27T17:59:00Z", "2026-11-26"],
  ["2026-11-27T18:00:00Z", "2026-11-27"],
  ["2026-07-08T01:00:00Z", "2026-07-07"],
])("includes only finished daily bars at %s", async (now, stockDay) => {
  vi.useFakeTimers({ toFake: ["Date"] });
  vi.setSystemTime(new Date(now));
  mocks.auth.mockResolvedValue({ ok: true, admin: true });
  mocks.prices.mockResolvedValue({
    results: Array.from({ length: 320 }, (_, i) => ({
      t: Date.parse(now.slice(0, 10)) - (319 - i) * 86400000,
      c: 50 + i / 10,
    })),
  });
  const rows = unpack(await (await GET(request)).json());
  const latest = (id: string) => rows.find((p) => p.id === id)!.stats!.days.at(-1)!.date;
  expect(latest("nvda-tsla")).toBe(stockDay);
  const yesterday = new Date(Date.parse(now) - 86400000).toISOString().slice(0, 10);
  expect(latest("eth-btc")).toBe(yesterday);
  expect(latest("aud-cad")).toBe(yesterday);
});
