import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const { auth, admin, origin } = vi.hoisted(() => ({ auth: vi.fn(), admin: vi.fn(), origin: vi.fn() }));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: auth }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: admin, requestOriginAllowed: origin }));
import { GET, POST } from "@/app/api/chat/live-chart/watchlist/route";
import { MOST_WATCHED, watchable, withChanges } from "@/lib/liveChart/quotes";

const member = (access = {}, extra = {}) => ({ ok: true, user: { id: "acct-1" }, access: { longboard: false, shortscout: false, admin: false, ...access }, ...extra });
const circle = member({ member: ["bsc-inner-circle"] });
const post = (body: unknown) => POST(new NextRequest("https://chat.test/api/chat/live-chart/watchlist", { method: "POST", body: typeof body === "string" ? body : JSON.stringify(body) }));
/** One row of the table, as Postgres would treat it: a write goes through only when its conditions still hold. */
function database(row: { chart_watchlist: string[] | null } | null, { error = null, meanwhile }: { error?: unknown; meanwhile?: () => void } = {}) {
  const state = { row, writes: 0 }, eq = vi.fn();
  const from = () => ({
    select: () => ({ eq: (...args: unknown[]) => (eq(...args), { maybeSingle: async () => {
      const data = state.row && { ...state.row };
      meanwhile?.();
      return { data: error ? null : data, error };
    } }) }),
    update: (values: { chart_watchlist: string[] }) => {
      let fits = !!state.row;
      const query = {
        eq: (column: string, value: string) => { if (column === "account_id") eq(column, value); else fits &&= `{${state.row?.chart_watchlist?.map((one) => `"${one}"`).join()}}` === value; return query; },
        is: () => { fits &&= state.row?.chart_watchlist === null; return query; },
        select: async () => { if (fits) { state.row = values; state.writes++; } return { data: fits ? [{}] : [], error }; },
      };
      return query;
    },
    upsert: (values: { account_id: string; chart_watchlist: string[] }) => ({ select: async () => {
      const fits = !state.row;
      if (fits) { eq("account_id", values.account_id); state.row = { chart_watchlist: values.chart_watchlist }; state.writes++; }
      return { data: fits ? [{}] : [], error };
    } }),
  });
  admin.mockReturnValue({ from });
  return { state, eq };
}
const add = (symbol: string) => ({ symbol, add: true }), drop = (symbol: string) => ({ symbol, add: false });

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

  it("applies changes in order: a stock keeps its place, and a full list takes no more", () => {
    expect(withChanges(["A", "B"], [add("C"), add("A"), drop("B"), drop("X")])).toEqual(["A", "C"]);
    const full = Array.from({ length: MOST_WATCHED }, (_, i) => `S${i}`);
    expect(withChanges(full, [add("NEW")])).toEqual(full);
  });

  it("changes the list of the account that is signed in, whatever the request says", async () => {
    const { state, eq } = database({ chart_watchlist: ["JOBY", "DFLI"] });
    expect(await (await GET()).json()).toEqual({ me: "acct-1", symbols: ["JOBY", "DFLI"] });
    expect(await (await post({ me: "acct-1", account_id: "acct-2", changes: [add("aapl"), drop("JOBY")] })).json()).toEqual({ me: "acct-1", symbols: ["DFLI", "AAPL"] });
    expect(state.row).toEqual({ chart_watchlist: ["DFLI", "AAPL"] });
    expect(new Set(eq.mock.calls.map(([, who]) => who))).toEqual(new Set(["acct-1"]));
    for (const none of [null, { chart_watchlist: null }]) {
      const { state: fresh } = database(none);
      expect(await (await GET()).json()).toEqual({ me: "acct-1", symbols: [] });
      expect((await post({ me: "acct-1", changes: [add("DFLI")] })).status).toBe(200);
      expect(fresh.row).toEqual({ chart_watchlist: ["DFLI"] });
    }
  });

  it("keeps what another device did at the same moment", async () => {
    let first = true;
    const { state } = database({ chart_watchlist: ["DFLI"] }, { meanwhile: () => { if (first) { first = false; state.row = { chart_watchlist: ["DFLI", "NVDA"] }; } } });
    expect(await (await post({ me: "acct-1", changes: [add("TSLA")] })).json()).toEqual({ me: "acct-1", symbols: ["DFLI", "NVDA", "TSLA"] });
  });

  it("refuses changes made by someone who was signed in here before", async () => {
    const { state } = database({ chart_watchlist: ["DFLI"] });
    const response = await post({ me: "acct-0", changes: [add("NVDA")] });
    expect([response.status, await response.json()]).toEqual([409, { error: "another_account", me: "acct-1" }]);
    expect(state.writes).toBe(0);
  });

  it("is closed to those who may not open the chart, other sites and bad changes", async () => {
    const { state } = database(null), changes = [add("DFLI")];
    for (const who of [{ ok: false, status: 401 }, member(), member({ member: ["rockwell"] }), member({ admin: true }, { apiToken: true }), member({ admin: true }, { agent: { id: "x" } })]) {
      auth.mockResolvedValue(who);
      expect([(await GET()).status, (await post({ me: "acct-1", changes })).status]).toEqual([404, 404]);
    }
    auth.mockResolvedValue(circle);
    for (const wrong of [undefined, "DFLI", [add("<b>")], [{ symbol: "DFLI" }], Array(101).fill(add("A"))]) expect((await post({ me: "acct-1", changes: wrong })).status).toBe(400);
    expect((await post("{")).status).toBe(409);
    origin.mockReturnValue(false);
    expect((await post({ me: "acct-1", changes })).status).toBe(403);
    expect(state.writes).toBe(0);
  });

  it("says so when the account cannot be reached, or has no place for the list yet", async () => {
    database(null, { error: { message: "no column" } });
    const answers = [await GET(), await post({ me: "acct-1", changes: [add("DFLI")] })];
    expect(await Promise.all(answers.map(async (one) => [one.status, await one.json()]))).toEqual(Array(2).fill([503, { error: "unavailable", me: "acct-1" }]));
  });
});

describe("the copy of the watchlist on a device", () => {
  let kept: Map<string, string>, server: { me: string; symbols: string[] }, up: boolean, sent: unknown[], full: boolean;
  const open = async () => { vi.resetModules(); return import("@/lib/liveChart/watchlist"); };
  beforeEach(() => {
    kept = new Map(); server = { me: "ann", symbols: ["DFLI"] }; up = true; sent = []; full = false;
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { if (full) throw new Error("full"); kept.set(key, value); } });
    vi.stubGlobal("window", new EventTarget());
    vi.stubGlobal("fetch", vi.fn(async (_path: string, { body }: { body?: string }) => {
      if (!up) return Response.json({ error: "unavailable", me: server.me }, { status: 503 });
      if (body) {
        const { me, changes } = JSON.parse(body);
        sent.push(changes);
        if (me !== server.me) return Response.json({ error: "another_account", me: server.me }, { status: 409 });
        server.symbols = withChanges(server.symbols, changes);
      }
      return Response.json(server);
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("sends only what changed, so another device's stocks stay", async () => {
    const { changeWatch, keptWatch, syncWatch } = await open();
    await syncWatch();
    expect(keptWatch().symbols).toEqual(["DFLI"]);
    server.symbols = ["DFLI", "NVDA"]; // on another device
    changeWatch("TSLA", true);
    expect(keptWatch().symbols).toEqual(["DFLI", "TSLA"]);
    await syncWatch();
    expect(sent).toEqual([[add("TSLA")]]);
    expect(keptWatch().symbols).toEqual(["DFLI", "NVDA", "TSLA"]);
  });

  it("keeps a change that could not be sent, and sends it later", async () => {
    let { changeWatch, keptWatch, syncWatch } = await open();
    await syncWatch();
    up = false;
    changeWatch("TSLA", true);
    await syncWatch();
    ({ keptWatch, syncWatch } = await open());
    await syncWatch();
    expect(keptWatch().symbols).toEqual(["DFLI", "TSLA"]);
    up = true;
    await syncWatch();
    expect(server.symbols).toEqual(["DFLI", "TSLA"]);
  });

  it("never shows or sends what another account left behind", async () => {
    let { changeWatch, keptWatch, syncWatch } = await open();
    await syncWatch();
    up = false;
    changeWatch("TSLA", true);
    await syncWatch();
    server = { me: "bob", symbols: ["AAPL"] }; up = true;
    ({ changeWatch, keptWatch, syncWatch } = await open());
    expect(keptWatch().symbols).toEqual([]);
    await syncWatch();
    expect([keptWatch().symbols, server.symbols, sent]).toEqual([["AAPL"], ["AAPL"], []]);
    // Signed in as someone else in another tab: the change here is not put on their list.
    server = { me: "cat", symbols: ["F"] };
    changeWatch("GM", true);
    await syncWatch();
    expect([keptWatch().symbols, server.symbols]).toEqual([["F"], ["F"]]);
  });

  it("keeps what is added before the account has answered, and only that", async () => {
    let { changeWatch, keptWatch, syncWatch } = await open();
    up = false;
    await syncWatch();
    changeWatch("TSLA", true); // ann's, never sent
    server.me = "bob"; server.symbols = ["AAPL"]; up = true;
    ({ changeWatch, keptWatch, syncWatch } = await open());
    changeWatch("NVDA", true);
    await syncWatch();
    expect([keptWatch().symbols, server.symbols]).toEqual([["AAPL", "NVDA"], ["AAPL", "NVDA"]]);
  });

  it("works for as long as the page is open when the device keeps nothing", async () => {
    const { changeWatch, keptWatch, openWatch, syncWatch } = await open();
    full = true;
    await syncWatch();
    openWatch(true);
    changeWatch("TSLA", true);
    await syncWatch();
    expect(keptWatch()).toEqual({ symbols: ["DFLI", "TSLA"], open: true });
  });
});
