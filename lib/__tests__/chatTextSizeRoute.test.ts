import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
const { auth, admin, origin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), origin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));
import { GET, POST } from "@/app/api/chat/text-size/route";

const member = { ok: true, user: { id: "acct-1" }, access: { longboard: true, shortscout: false, admin: false } };
/**
 * A stand-in for the preferences table. `row` is what the account has saved; "down" fails every
 * call; "no-column" behaves like a database the text size migration has not reached yet.
 */
function fakeDb(row: { text_size?: unknown } | null = null, mode: "ok" | "down" | "no-column" = "ok") {
  const failure = mode === "down" ? { message: "down" } : mode === "no-column" ? { message: 'column "text_size" does not exist' } : null;
  const upsert = vi.fn((_values: Record<string, unknown>, _options: Record<string, unknown>) => Promise.resolve({ error: failure }));
  const eq = vi.fn(),
    select = vi.fn();
  const from = vi.fn(() => {
    const query = {
      select: (list: string) => (select(list), query),
      eq: (...args: unknown[]) => (eq(...args), query),
      maybeSingle: () => Promise.resolve(failure ? { data: null, error: failure } : { data: row, error: null }),
      upsert,
    };
    return query;
  });
  return { db: { from }, upsert, eq, select, from };
}
const post = (body: unknown) =>
  POST(new NextRequest("https://chat.test/api/chat/text-size", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
const get = () => GET(new NextRequest("https://chat.test/api/chat/text-size"));

describe("chat text size route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    origin.mockReturnValue(true);
    auth.mockResolvedValue(member);
  });

  it("refuses signed-out callers before touching the database", async () => {
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });
    expect((await get()).status).toBe(401);
    expect((await post({ textSize: "xl" })).status).toBe(401);
    expect(admin).not.toHaveBeenCalled();
  });

  it("refuses writes from another site", async () => {
    origin.mockReturnValue(false);
    expect((await post({ textSize: "xl" })).status).toBe(403);
    expect(auth).not.toHaveBeenCalled();
  });

  it("reads the signed-in account's size, null when never chosen", async () => {
    const saved = fakeDb({ text_size: "xl" });
    admin.mockReturnValue(saved.db);
    const response = await get();
    expect(await response.json()).toEqual({ textSize: "xl" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(saved.from).toHaveBeenCalledWith("chat_activity_preferences");
    expect(saved.select).toHaveBeenCalledWith("text_size");
    expect(saved.eq).toHaveBeenCalledWith("account_id", "acct-1");
    admin.mockReturnValue(fakeDb().db);
    expect(await (await get()).json()).toEqual({ textSize: null });
    admin.mockReturnValue(fakeDb({ text_size: null }).db);
    expect(await (await get()).json()).toEqual({ textSize: null });
    // A value that isn't a size any more reads as not chosen.
    admin.mockReturnValue(fakeDb({ text_size: "huge" }).db);
    expect(await (await get()).json()).toEqual({ textSize: null });
  });

  it("saves only the size, for the signed-in account and never one named in the body", async () => {
    const { db, upsert } = fakeDb();
    admin.mockReturnValue(db);
    const response = await post({ textSize: "xxl", account_id: "someone-else", theme: "light" });
    expect(response.status).toBe(200);
    expect(await response.json()).toEqual({ textSize: "xxl" });
    expect(upsert).toHaveBeenCalledTimes(1);
    expect(upsert).toHaveBeenCalledWith({ account_id: "acct-1", text_size: "xxl" }, { onConflict: "account_id" });
  });

  it("saves each of the five sizes, Default included", async () => {
    for (const textSize of ["s", "m", "l", "xl", "xxl"]) {
      const { db, upsert } = fakeDb();
      admin.mockReturnValue(db);
      expect((await post({ textSize })).status).toBe(200);
      expect(upsert.mock.calls[0][0]).toEqual({ account_id: "acct-1", text_size: textSize });
    }
  });

  it("refuses anything that is not one of the five sizes, without touching the database", async () => {
    for (const body of [{ textSize: "bigger" }, { textSize: "XL" }, { textSize: 1.4 }, { textSize: null }, {}, { size: "xl" }, "not json", "[]"]) {
      const response = await post(body);
      expect(response.status).toBe(400);
      expect(await response.json()).toEqual({ error: "invalid_text_size" });
    }
    expect(admin).not.toHaveBeenCalled();
  });

  it("before the migration: answers unavailable, which the page ignores (the size stays on the device)", async () => {
    admin.mockReturnValue(fakeDb(null, "no-column").db);
    const read = await get();
    expect(read.status).toBe(503);
    expect(await read.json()).toEqual({ error: "text_size_unavailable" });
    const write = await post({ textSize: "xl" });
    expect(write.status).toBe(503);
    expect(await write.json()).toEqual({ error: "text_size_unavailable" });
  });

  it("answers unavailable when the database is down, not configured, or throws", async () => {
    admin.mockReturnValue(fakeDb(null, "down").db);
    expect((await get()).status).toBe(503);
    expect((await post({ textSize: "l" })).status).toBe(503);
    admin.mockReturnValue(null);
    expect((await get()).status).toBe(503);
    expect((await post({ textSize: "l" })).status).toBe(503);
    admin.mockReturnValue({
      from: () => {
        throw new Error("boom");
      },
    });
    expect((await get()).status).toBe(503);
    expect((await post({ textSize: "l" })).status).toBe(503);
  });
});
