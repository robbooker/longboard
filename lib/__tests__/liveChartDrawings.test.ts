import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { MINUTE } from "@/lib/liveChart/bars";
import { arrowHead, gripAt, indexAt, timeAt, type Drawing, type Note } from "@/lib/liveChart/drawings";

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

describe("live chart drawings kept on the device", () => {
  let kept: Map<string, string>, full: boolean, other: (event: { key: string | null }) => void;
  const level = (id: string, price = 4): Drawing => ({ id, kind: "level", a: { t: OPEN, price }, b: { t: OPEN, price } });
  const load = () => (vi.resetModules(), import("@/lib/liveChart/drawings"));
  beforeEach(() => {
    kept = new Map();
    full = false;
    vi.stubGlobal("localStorage", { getItem: (key: string) => kept.get(key) ?? null, setItem: (key: string, value: string) => { if (full) throw new Error("full"); kept.set(key, value); } });
    vi.stubGlobal("addEventListener", (_: string, tell: typeof other) => { other = tell; });
    vi.stubGlobal("removeEventListener", vi.fn());
  });
  afterEach(() => vi.unstubAllGlobals());

  it("keeps each stock's own, steps back through changes, and reads them again later", async () => {
    let store = await load();
    const heard: (string | null)[] = [];
    const deaf = store.hearDrawings((symbol) => heard.push(symbol));
    store.changeDrawings("DFLI", [level("one")]);
    store.changeDrawings("DFLI", [level("one"), level("two")]);
    store.changeDrawings("AAPL", [level("three")]);
    store.changeDrawings("DFLI", []);
    expect([store.drawingsOf("DFLI"), store.canUndo("DFLI")]).toEqual([[], true]);
    store.undoDrawings("DFLI");
    expect(store.drawingsOf("DFLI").map(({ id }) => id)).toEqual(["one", "two"]);
    deaf();
    store.undoDrawings("AAPL");
    store.undoDrawings("AAPL"); // nothing left to undo
    expect(heard).toEqual(["DFLI", "DFLI", "AAPL", "DFLI", "DFLI"]);
    store = await load();
    expect(store.drawingsOf("DFLI").map(({ id }) => id)).toEqual(["one", "two"]);
    expect([store.drawingsOf("AAPL"), store.canUndo("DFLI")]).toEqual([[], false]);
  });

  it("takes another tab's changes, and does not step back over them", async () => {
    const store = await load();
    const heard: (string | null)[] = [];
    store.hearDrawings((symbol) => heard.push(symbol));
    store.changeDrawings("DFLI", [level("mine")]);
    kept.set("liveChart.drawings", JSON.stringify({ DFLI: [level("theirs")] }));
    other({ key: "something else" });
    expect(store.drawingsOf("DFLI")[0].id).toBe("mine");
    other({ key: "liveChart.drawings" });
    expect([store.drawingsOf("DFLI")[0].id, store.canUndo("DFLI"), heard]).toEqual(["theirs", false, ["DFLI", null]]);
  });

  it("keeps notes beside the shapes, each at its place in pixels", async () => {
    const note = (id: string, x: number, y: number): Note => ({ id, kind: "text", text: "Watch VWAP", x, y, w: 280 });
    kept.set("liveChart.drawings", JSON.stringify({ DFLI: [level("one"), note("two", 412, 90.5), note("out", -4, 20), { ...note("no width", 5, 5), w: undefined }, { ...note("none", 0, 0), y: null }, { ...note("wordless", 0, 0), text: 4 }] }));
    const store = await load();
    expect(store.drawingsOf("DFLI").map(({ id }) => id)).toEqual(["one", "two"]);
    expect([store.drawingsOf("DFLI").filter(store.isShape).length, store.drawingsOf("DFLI").filter(store.isNote)]).toEqual([1, [note("two", 412, 90.5)]]);
  });

  it("leaves out what is not a drawing, and goes on without storage", async () => {
    kept.set("liveChart.drawings", JSON.stringify({ DFLI: [level("good"), { id: "bad", kind: "circle" }, null, { ...level("worse"), a: { t: "x" } }] }));
    let store = await load();
    expect(store.drawingsOf("DFLI").map(({ id }) => id)).toEqual(["good"]);
    kept.set("liveChart.drawings", "not json");
    full = true;
    store = await load();
    expect(store.drawingsOf("DFLI")).toEqual([]);
    store.changeDrawings("DFLI", [level("here")]);
    expect(store.drawingsOf("DFLI").map(({ id }) => id)).toEqual(["here"]);
  });
});
