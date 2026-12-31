import { NextRequest } from "next/server";
import { beforeEach, expect, it, vi } from "vitest";
import { GET } from "@/app/api/chat/gainers/symbols/route";

const mock = vi.hoisted(() => ({ auth: vi.fn(), table: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: mock.auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({}) }));
vi.mock("@/lib/chatGainersTableShared", () => ({ sharedGainersTable: mock.table }));

const get = () => GET(new NextRequest("https://chat.test/api/chat/gainers/symbols"));
const signIn = (access: Record<string, unknown>) =>
  mock.auth.mockResolvedValue({ ok: true, user: { id: "a" }, access: { admin: false, longboard: false, shortscout: false, ...access } });

beforeEach(() => {
  mock.auth.mockReset();
  mock.table.mockReset().mockResolvedValue({ day: "2026-12-31", rows: ["WXYZ", "ABCD", "MNOP", "ABCD"].map((sym) => ({ sym })) });
});

it("gives today's symbols A to Z, once each, and the newest one, to whoever has the Gainers room", async () => {
  for (const access of [{ longboard: true }, { member: ["ic"] }, { member: ["gainers"] }]) {
    signIn(access);
    const res = await get();
    expect(res.headers.get("cache-control")).toBe("private, no-store");
    expect(await res.json()).toEqual({ symbols: ["ABCD", "MNOP", "WXYZ"], latest: "WXYZ" });
  }
});
it("has no newest one before the first alert of the day", async () => {
  signIn({ longboard: true });
  mock.table.mockResolvedValue({ day: "2026-12-31", rows: [] });
  expect(await (await get()).json()).toEqual({ symbols: [], latest: null });
});
it("reads nothing for anyone else", async () => {
  signIn({ member: ["rockwell"] });
  expect((await get()).status).toBe(403);
  mock.auth.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });
  expect((await get()).status).toBe(401);
  expect(mock.table).not.toHaveBeenCalled();
});
it("says so when the table cannot be read", async () => {
  signIn({ longboard: true });
  mock.table.mockRejectedValue(new Error("down"));
  expect((await get()).status).toBe(503);
});
