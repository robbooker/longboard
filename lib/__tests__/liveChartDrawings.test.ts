import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MINUTE } from "@/lib/liveChart/bars";
import { arrowHead, gripAt, indexAt, momentAt, placeAt, timeAt, type Change, type Drawing, type Note } from "@/lib/liveChart/drawings";

const OPEN = Date.parse("2026-12-30T14:30:00Z");
// Three candles, a halt of ten candles, then two more.
const CANDLE = 2 * MINUTE;
const candles = [0, 1, 2, 13, 14].map((i) => ({ t: OPEN + i * CANDLE }));

describe("live chart drawings", () => {
  it("points an arrow where it ends, with a smaller head on a short one", () => {
    expect(arrowHead({ x: 0, y: 5 }, { x: 100, y: 5 }, 10)).toEqual([{ x: 100, y: 5 }, { x: 90, y: 9.5 }, { x: 90, y: 0.5 }]);
    expect(arrowHead({ x: 0, y: 8 }, { x: 0, y: 0 }, 10)).toEqual([{ x: 0, y: 0 }, { x: 1.8, y: 4 }, { x: -1.8, y: 4 }]);
    expect(arrowHead({ x: 3, y: 3 }, { x: 3, y: 3 }, 10)).toBeNull();
  });

  it("stands on its candle, across a halt, and past both ends", () => {
    expect(candles.map(({ t }) => indexAt(candles, t))).toEqual([0, 1, 2, 3, 4]);
    expect(indexAt(candles, OPEN + 5 * CANDLE)).toBe(2);
    for (const index of [-30, -1, 0, 3, 4, 5, 40]) expect(indexAt(candles, timeAt(candles, index))).toBe(index);
    expect(timeAt(candles, 6)).toBe(OPEN + 16 * CANDLE);
    expect([indexAt([], OPEN), timeAt([], 3)]).toEqual([0, 0]);
    // A time inside a long candle is on that candle, the newest one too.
    const long = [0, 1, 2].map((i) => ({ t: OPEN + i * 240 * MINUTE }));
    expect([indexAt(long, OPEN + 239 * MINUTE, 240), indexAt(long, OPEN + 700 * MINUTE, 240), indexAt(long, OPEN + 720 * MINUTE, 240), indexAt(long, OPEN - MINUTE, 240)]).toEqual([0, 2, 3, -1]);
  });

  it("stays on its candle when newer ones arrive", () => {
    const ahead = timeAt(candles, 7);
    const later = [...candles, ...[15, 16, 17, 18].map((i) => ({ t: OPEN + i * CANDLE }))];
    expect(indexAt(later, ahead)).toBe(7);
  });

  it("holds a note between two candles, on its candle in a longer time frame, and past both ends", () => {
    for (const place of [-3.25, 0, 1.5, 2.75, 4.5, 9.25]) expect(placeAt(candles, momentAt(candles, place))).toBeCloseTo(place, 3);
    const long = [0, 1].map((i) => ({ t: OPEN + i * 60 * MINUTE }));
    expect(placeAt(long, OPEN + 30 * MINUTE, 60)).toBe(0.5);
    expect(placeAt(candles, OPEN + 10 * CANDLE)).toBeLessThan(3); // in the halt
  });

  it("is taken by its corners, its line or its edges, and by nothing else", () => {
    const a = { x: 10, y: 10 }, b = { x: 110, y: 60 };
    expect(gripAt("line", { x: 12, y: 11 }, a, b, 6)).toBe("a");
    expect(gripAt("line", { x: 108, y: 62 }, a, b, 6)).toBe("b");
    expect(gripAt("line", { x: 60, y: 38 }, a, b, 6)).toBe("all");
    expect(gripAt("line", { x: 60, y: 55 }, a, b, 6)).toBeNull();
    expect([{ x: 12, y: 11 }, { x: 108, y: 62 }, { x: 60, y: 38 }, { x: 60, y: 55 }].map((p) => gripAt("arrow", p, a, b, 6))).toEqual(["a", "b", "all", null]);
    expect(gripAt("line", { x: 160, y: 85 }, a, b, 6)).toBeNull(); // on the line, but past its end
    expect(gripAt("box", { x: 60, y: 12 }, a, b, 6)).toBe("all");
    expect(gripAt("box", { x: 60, y: 35 }, a, b, 6)).toBeNull(); // inside
    expect(gripAt("level", { x: 900, y: 14 }, a, a, 6)).toBe("all");
    expect(gripAt("level", { x: 900, y: 20 }, a, a, 6)).toBeNull();
    expect(gripAt("line", { x: 10, y: 30 }, a, a, 6)).toBeNull(); // both ends in one place
  });
});

describe("drawings on the account", () => {
  const load = () => (vi.resetModules(), import("@/lib/liveChart/drawings"));
  const level = (price = 4, id = crypto.randomUUID() as string): Drawing => ({ id, kind: "level", a: { t: OPEN, price }, b: { t: OPEN, price } });
  const key = "liveChart.drawings";
  let me: string, kept: string | null, refuse: boolean, full: boolean, server: Record<string, Drawing[]>, sent: Change[][], other: (event: { key: string }) => void;
  beforeEach(() => {
    me = "first"; kept = null; refuse = full = false; server = {}; sent = [];
    vi.stubGlobal("localStorage", { getItem: () => kept, setItem: (_: string, value: string) => { if (full) throw new Error(); kept = value; } });
    vi.stubGlobal("addEventListener", (_: string, tell: typeof other) => { other = tell; });
    vi.stubGlobal("removeEventListener", vi.fn());
    vi.stubGlobal("fetch", vi.fn(async (path: string, { body }: { body?: string }) => {
      if (!body) {
        const symbols = path.split("=")[1].split(",");
        return Response.json({ me, drawings: Object.fromEntries(symbols.map((s) => [s, server[s] ?? []])) });
      }
      const payload = JSON.parse(body);
      expect(payload.me).toBe(me);
      sent.push(payload.changes);
      if (refuse) return Response.json({ me, error: "full" }, { status: 409 });
      for (const { symbol, id, drawing } of payload.changes) {
        const list = server[symbol] ??= [], i = list.findIndex((one) => one.id === id);
        if (drawing) list[i < 0 ? list.length : i] = drawing;
        else if (i >= 0) list.splice(i, 1);
      }
      return Response.json({ me });
    }));
  });
  afterEach(() => vi.unstubAllGlobals());

  it("moves old notes and shapes once, including unseen stocks, and keeps their new ids after a refusal", async () => {
    const note: Note = { id: "old", kind: "text", text: "Watch VWAP", x: 412, y: 90.5, w: 280 };
    const one = level();
    kept = JSON.stringify({ DFLI: [one, note, { ...note, x: -4 }, null, { ...note, w: undefined }], SPY: [level(2, "old")] });
    refuse = true;
    let chart = await load();
    await chart.syncDrawings("DFLI");
    const id = chart.drawingsOf("DFLI")[1].id;
    expect(chart.uuid(id)).toBe(true);
    expect(chart.drawingsOf("DFLI")).toEqual([one, { ...note, id }]);
    const spy = chart.drawingsOf("SPY");
    expect(chart.uuid(spy[0].id)).toBe(true);
    chart = await load();
    expect(chart.drawingsOf("DFLI")).toEqual([]);
    refuse = false;
    await chart.syncDrawings("DFLI");
    expect(server).toEqual({ DFLI: [one, { ...note, id }], SPY: spy });
    sent = [];
    await chart.syncDrawings("DFLI");
    expect(sent).toEqual([]);
  });

  it("overlays just the last edit and removal, preserving another device's additions", async () => {
    const a = level(), b = level(), c = level(), moved = level(8, a.id);
    server.DFLI = [a, b];
    const chart = await load();
    await chart.syncDrawings("DFLI");
    refuse = true;
    chart.changeDrawings("DFLI", [level(6, a.id), b]);
    chart.changeDrawings("DFLI", [moved]);
    await chart.syncDrawings("DFLI");
    expect(chart.drawingsOf("DFLI")).toEqual([moved]);
    server.DFLI.push(c);
    refuse = false;
    sent = [];
    await chart.syncDrawings("DFLI");
    expect(sent).toEqual([[{ symbol: "DFLI", id: b.id, drawing: null }, { symbol: "DFLI", id: a.id, drawing: moved }]]);
    expect(chart.drawingsOf("DFLI")).toEqual([moved, c]);
    expect(chart.canUndo("DFLI")).toBe(false);
  });

  it("never shows or sends someone else's waiting work and recovers it when they return", async () => {
    const a = level(), b = level();
    let chart = await load();
    refuse = true;
    chart.changeDrawings("SPY", [a]);
    await chart.syncDrawings("SPY");
    me = "second"; refuse = false; sent = [];
    chart = await load();
    await chart.syncDrawings("SPY");
    expect([sent, chart.drawingsOf("SPY")]).toEqual([[], []]);
    chart.changeDrawings("SPY", [b]);
    await chart.syncDrawings("SPY");
    expect(server.SPY).toEqual([b]);
    me = "first"; server = {};
    await chart.syncDrawings("SPY");
    expect(server.SPY).toEqual([a]);
    expect(chart.canUndo("SPY")).toBe(false);
  });

  it("undo survives a round trip and a full device, and sends a deletion", async () => {
    full = true;
    const chart = await load(), a = level();
    await chart.syncDrawings("SPY");
    chart.changeDrawings("SPY", [a]);
    expect(chart.drawingsOf("SPY")).toEqual([a]);
    await chart.syncDrawings("SPY");
    expect(chart.canUndo("SPY")).toBe(true);
    chart.undoDrawings("SPY");
    await chart.syncDrawings("SPY");
    expect([server.SPY, chart.drawingsOf("SPY"), kept]).toEqual([[], [], null]);
  });

  it("does not acknowledge a later move while saving the first one", async () => {
    const chart = await load(), a = level(), moved = level(9, a.id);
    await chart.syncDrawings("SPY");
    const send = vi.mocked(fetch).getMockImplementation()!;
    let move = true;
    vi.mocked(fetch).mockImplementation(async (path, options) => {
      if (move && options?.body) {
        move = false;
        chart.changeDrawings("SPY", [moved]);
      }
      return send(path, options);
    });
    chart.changeDrawings("SPY", [a]);
    await chart.syncDrawings("SPY");
    await chart.syncDrawings("SPY");
    expect(sent.map(([one]) => one.drawing)).toEqual([a, moved]);
    expect(server.SPY).toEqual([moved]);
  });

  it("retries an interrupted migration in batches even when another stock is open", async () => {
    const list = Array.from({ length: 205 }, () => level());
    kept = JSON.stringify({ SPY: list });
    const chart = await load();
    const send = vi.mocked(fetch).getMockImplementation()!;
    vi.mocked(fetch).mockImplementation(async (path, options) => {
      if (options?.body && sent.length === 1) throw new Error("offline");
      return send(path, options);
    });
    await chart.syncDrawings("DFLI");
    expect(server.SPY).toHaveLength(100);
    vi.mocked(fetch).mockImplementation(send);
    const reopened = await load();
    await reopened.syncDrawings("DFLI");
    expect(sent.map((batch) => batch.length)).toEqual([100, 100, 5]);
    expect(server.SPY).toEqual(list);
  });

  it("keeps everything while the server can't say who is signed in", async () => {
    const chart = await load(), hear = vi.fn(), a = level(), b = level();
    await chart.syncDrawings("SPY");
    chart.changeDrawings("SPY", [a]);
    await chart.syncDrawings("SPY");
    const deaf = chart.hearDrawings(hear), works = vi.mocked(fetch).getMockImplementation()!;
    for (const status of [503, 404]) {
      vi.mocked(fetch).mockImplementation(async () => Response.json({ me: null }, { status }));
      await chart.syncDrawings("SPY");
      expect(chart.drawingsOf("SPY")).toEqual([a]);
    }
    chart.changeDrawings("SPY", [a, b]);
    await chart.syncDrawings("SPY");
    expect(hear.mock.calls.some(([, switched]) => switched)).toBe(false);
    expect(kept).toContain(b.id);
    vi.mocked(fetch).mockImplementation(works);
    await chart.syncDrawings("SPY");
    expect(server.SPY).toEqual([a, b]);
    deaf();
  });

  it("takes in what a window with the older version leaves beside the accounts", async () => {
    const chart = await load(), a = level(), b = level();
    await chart.syncDrawings("SPY");
    chart.changeDrawings("SPY", [a]);
    await chart.syncDrawings("SPY");
    const deaf = chart.hearDrawings(() => {});
    kept = JSON.stringify({ ...JSON.parse(kept!), SPY: [b] });
    other({ key });
    expect(chart.drawingsOf("SPY")).toEqual([a, b]);
    await chart.syncDrawings("SPY");
    expect(server.SPY).toEqual([a, b]);
    expect(Object.keys(JSON.parse(kept!))).toEqual(["accounts"]);
    deaf();
  });

  it("takes another tab's changes without stepping back over them", async () => {
    const chart = await load(), hear = vi.fn(), b = level();
    await chart.syncDrawings("SPY");
    const deaf = chart.hearDrawings(hear);
    chart.changeDrawings("SPY", [level()]);
    await chart.syncDrawings("SPY");
    kept = JSON.stringify({ accounts: { first: { lists: { SPY: [b] }, changes: [] } } });
    other({ key });
    expect([chart.drawingsOf("SPY"), chart.canUndo("SPY")]).toEqual([[b], false]);
    expect(hear).toHaveBeenLastCalledWith(null);
    deaf();
  });
});
