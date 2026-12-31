import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, admin, origin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), origin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));
import { GET, POST } from "@/app/api/chat/live-chart/watchlist/route";
import { MOST_WATCHED, watchable } from "@/lib/liveChart/quotes";

const member = (access = {}, extra = {}) => ({ ok: true, user: { id: "acct-1" }, access: { longboard: false, shortscout: false, admin: false, ...access }, ...extra });
const circle = member({ member: ["bsc-inner-circle"] });
const post = (body: unknown) => POST(new NextRequest("https://chat.test/api/chat/live-chart/watchlist", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
function database(row: { chart_watchlist: unknown } | null, error: unknown = null) {
  const upsert = vi.fn(async (_values: unknown, _options: unknown) => ({ error })), eq = vi.fn();
  const query = { select: () => query, eq: (...args: unknown[]) => (eq(...args), query), maybeSingle: async () => ({ data: error ? null : row, error }), upsert };
  admin.mockReturnValue({ from: () => query });
  return { upsert, eq };
}

describe("live chart watchlist", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    origin.mockReturnValue(true);
    auth.mockResolvedValue(circle);
  });

  it("takes a list of symbols, each once, and nothing else", () => {
    expect(watchable(["dfli", "$JOBY", "DFLI", "brk-b"])).toEqual(["DFLI", "JOBY", "BRK.B"]);
    expect(watchable([])).toEqual([]);
    expect([null, "DFLI", ["DFLI", 5], ["not a symbol!"], Array(MOST_WATCHED + 1).fill("A")].map(watchable)).toEqual(Array(5).fill(null));
  });

  it("reads and keeps the list of the account that is signed in, whatever the request says", async () => {
    const { upsert, eq } = database({ chart_watchlist: ["JOBY", "DFLI"] });
    expect(await (await GET()).json()).toEqual({ symbols: ["JOBY", "DFLI"] });
    expect(eq).toHaveBeenCalledWith("account_id", "acct-1");
    expect(await (await post({ symbols: ["aapl", "DFLI"], account_id: "acct-2" })).json()).toEqual({ symbols: ["AAPL", "DFLI"] });
    expect(upsert.mock.calls).toEqual([[{ account_id: "acct-1", chart_watchlist: ["AAPL", "DFLI"] }, { onConflict: "account_id" }]]);
    database(null);
    expect(await (await GET()).json()).toEqual({ symbols: [] });
  });

  it("is closed to those who may not open the chart, other sites and bad lists", async () => {
    const { upsert } = database(null);
    for (const who of [{ ok: false, status: 401 }, member(), member({ member: ["rockwell"] }), member({ admin: true }, { apiToken: true }), member({ admin: true }, { agent: { id: "x" } })]) {
      auth.mockResolvedValue(who);
      expect([(await GET()).status, (await post({ symbols: ["DFLI"] })).status]).toEqual([404, 404]);
    }
    auth.mockResolvedValue(circle);
    for (const wrong of ["{", {}, { symbols: "DFLI" }, { symbols: ["<b>"] }]) expect((await post(wrong)).status).toBe(400);
    origin.mockReturnValue(false);
    expect((await post({ symbols: ["DFLI"] })).status).toBe(403);
    expect(upsert).not.toHaveBeenCalled();
  });

  it("says so when the account cannot be reached, or has no place for the list yet", async () => {
    database(null, { message: "no column" });
    expect([(await GET()).status, (await post({ symbols: [] })).status]).toEqual([503, 503]);
  });
});
