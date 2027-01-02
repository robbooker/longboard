import { expect, it, vi } from "vitest";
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
  mocks.prices.mockImplementation(async (path: string) => {
    if (path.includes("/NVDA/")) throw Error("no prices");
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
  const rows = await response.json();
  expect(rows).toHaveLength(20);
  for (const row of rows) expect(row.stats === null).toBe([row.a, row.b].includes("NVDA"));
});
