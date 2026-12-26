import { describe, it, expect, vi, beforeEach } from "vitest";
import { NextRequest } from "next/server";
const { auth, admin, origin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), origin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));
import { GET } from "@/app/api/chat/theme/route";
import * as textSizeRoute from "@/app/api/chat/text-size/route";
const { POST } = textSizeRoute;

const member = { ok: true, user: { id: "acct-1" }, access: { longboard: true, shortscout: false, admin: false } };
/**
 * A stand-in for the preferences table. `row` is what the account has saved; "down" fails every
 * call; "no-column" behaves like a database the text size migration has not reached yet (naming
 * the column is an error, everything else works).
 */
function fakeDb(row: { theme?: unknown; palette?: unknown; text_size?: unknown } | null = null, mode: "ok" | "down" | "no-column" = "ok") {
  const down = { message: "down" },
    missing = { message: 'column "text_size" does not exist' };
  const fails = (names: string) => (mode === "down" ? down : mode === "no-column" && names.includes("text_size") ? missing : null);
  const upsert = vi.fn((values: Record<string, unknown>, _options: Record<string, unknown>) => Promise.resolve({ error: fails(Object.keys(values).join(",")) }));
  const eq = vi.fn(),
    select = vi.fn();
  const from = vi.fn(() => {
    let columns = "";
    const query = {
      select: (list: string) => (select(list), (columns = list), query),
      eq: (...args: unknown[]) => (eq(...args), query),
      maybeSingle: () => Promise.resolve(fails(columns) ? { data: null, error: fails(columns) } : { data: row, error: null }),
      upsert,
    };
    return query;
  });
  return { db: { from }, upsert, eq, select, from };
}
const post = (body: unknown) =>
  POST(new NextRequest("https://chat.test/api/chat/text-size", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
// The size is read with the theme: one request per page load, one row.
const get = () => GET(new NextRequest("https://chat.test/api/chat/theme"));

describe("chat text size route", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    origin.mockReturnValue(true);
    auth.mockResolvedValue(member);
  });

  it("refuses signed-out callers before touching the database", async () => {
    auth.mockResolvedValue({ ok: false, status: 401, error: "unauthorized" });
    expect((await post({ textSize: "xl" })).status).toBe(401);
    expect(admin).not.toHaveBeenCalled();
  });

  it("refuses writes from another site", async () => {
    origin.mockReturnValue(false);
    expect((await post({ textSize: "xl" })).status).toBe(403);
    expect(auth).not.toHaveBeenCalled();
  });

  it("is read with the theme, in the theme route's one answer; the text size route only saves", async () => {
    expect(Object.keys(textSizeRoute).sort()).toEqual(["POST", "dynamic"]);
    const saved = fakeDb({ theme: "terminal", palette: null, text_size: "xl" });
    admin.mockReturnValue(saved.db);
    const response = await get();
    expect(await response.json()).toEqual({ theme: "terminal", palette: null, textSize: "xl" });
    expect(response.headers.get("Cache-Control")).toBe("private, no-store");
    expect(saved.from).toHaveBeenCalledTimes(1);
    expect(saved.select).toHaveBeenCalledWith("theme,palette,text_size");
    expect(saved.eq).toHaveBeenCalledWith("account_id", "acct-1");
  });

  it("reads null when no size was chosen, or the saved value is not a size any more", async () => {
    admin.mockReturnValue(fakeDb().db);
    expect(await (await get()).json()).toEqual({ theme: null, palette: null, textSize: null });
    admin.mockReturnValue(fakeDb({ theme: "dark", palette: "ocean", text_size: null }).db);
    expect(await (await get()).json()).toEqual({ theme: "dark", palette: "ocean", textSize: null });
    admin.mockReturnValue(fakeDb({ theme: "light", palette: null, text_size: "huge" }).db);
    expect(await (await get()).json()).toEqual({ theme: "light", palette: null, textSize: null });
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

  it("before the migration: the theme still reads (with no size), and a save answers unavailable, which the page ignores", async () => {
    const old = fakeDb({ theme: "light", palette: "paper" }, "no-column");
    admin.mockReturnValue(old.db);
    const read = await get();
    expect(read.status).toBe(200);
    expect(await read.json()).toEqual({ theme: "light", palette: "paper", textSize: null });
    expect(old.select.mock.calls).toEqual([["theme,palette,text_size"], ["theme,palette"]]);
    const write = await post({ textSize: "xl" });
    expect(write.status).toBe(503);
    expect(await write.json()).toEqual({ error: "text_size_unavailable" });
  });

  it("answers unavailable when the database is down, not configured, or throws", async () => {
    admin.mockReturnValue(fakeDb(null, "down").db);
    expect((await post({ textSize: "l" })).status).toBe(503);
    admin.mockReturnValue(null);
    expect((await post({ textSize: "l" })).status).toBe(503);
    admin.mockReturnValue({
      from: () => {
        throw new Error("boom");
      },
    });
    expect((await post({ textSize: "l" })).status).toBe(503);
  });
});
