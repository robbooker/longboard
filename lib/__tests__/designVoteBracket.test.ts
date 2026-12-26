import { describe, expect, it } from "vitest";
import { bracketOrder, canonicalPair, pairKey, replayBracket, shownPair, type Bracket, type BracketPick } from "../designVote/bracket";

const ids = (n: number) => Array.from({ length: n }, (_, i) => `e${i + 1}`);

/** A pair whichever side each design is shown on (the side is a coin of its own, tested below). */
const pair = (a: string, b: string) => [a, b].sort();
/** A bracket without the saved-pick objects its steps point back to. */
const plain = (bracket: Bracket) => ({ ...bracket, steps: bracket.steps.map(({ pick: _pick, ...step }) => step) });

/** Plays a whole screen, choosing with `choose`, the way a voter would: one shown pair at a time. */
function play(entries: string[], seed: string, choose: (a: string, b: string) => string | null, stopAfter = Infinity): BracketPick[] {
  const picks: BracketPick[] = [];
  for (let bracket = replayBracket(entries, picks, seed); bracket.next && picks.length < stopAfter; bracket = replayBracket(entries, picks, seed)) {
    const [a, b] = bracket.next;
    picks.push({ a, b, winner: choose(a, b) });
  }
  return picks;
}

describe("design vote bracket: order", () => {
  it("is the same every time for one voter and screen, and holds every design once", () => {
    const order = bracketOrder(ids(9), "voter-1:screen");
    expect(bracketOrder(ids(9), "voter-1:screen")).toEqual(order);
    expect(bracketOrder([...ids(9)].reverse(), "voter-1:screen")).toEqual(order);
    expect([...order].sort()).toEqual([...ids(9)].sort());
  });

  it("differs between voters and between screens", () => {
    const orders = new Set(Array.from({ length: 30 }, (_, i) => bracketOrder(ids(6), `voter-${i}:screen`).join(",")));
    expect(orders.size).toBeGreaterThan(10);
    expect(bracketOrder(ids(6), "voter-1:one")).not.toEqual(bracketOrder(ids(6), "voter-1:two"));
  });

  it("gives every design a fair share of first places", () => {
    const first = new Map<string, number>();
    for (let i = 0; i < 3000; i++) {
      const id = bracketOrder(ids(3), `voter-${i}:screen`)[0];
      first.set(id, (first.get(id) ?? 0) + 1);
    }
    for (const id of ids(3)) expect(first.get(id)).toBeGreaterThan(850);
  });

  it("names a pair the same way whichever way round it is given", () => {
    expect(pairKey("b", "a")).toBe(pairKey("a", "b"));
    expect(canonicalPair("b", "a")).toEqual(["a", "b"]);
  });
});

describe("design vote bracket: advance", () => {
  it("takes n - 1 picks for n designs, for every size from 2 to 12", () => {
    for (let n = 2; n <= 12; n++) {
      const picks = play(ids(n), `voter:${n}`, (a) => a);
      const bracket = replayBracket(ids(n), picks, `voter:${n}`);
      expect(picks.length).toBe(n - 1);
      expect(bracket.total).toBe(n - 1);
      expect(bracket.finished).toBe(true);
      expect(bracket.next).toBeNull();
    }
  });

  it("the design a voter always picks wins, and a design that loses is never shown again", () => {
    for (let n = 2; n <= 9; n++) {
      const picks = play(ids(n), "voter:fav", (a, b) => (a === "e2" || b === "e2" ? "e2" : a));
      expect(replayBracket(ids(n), picks, "voter:fav").champion).toBe("e2");
      const lost = new Set<string>();
      for (const pick of picks) {
        expect(lost.has(pick.a) || lost.has(pick.b)).toBe(false);
        lost.add(pick.winner === pick.a ? pick.b : pick.a);
      }
    }
  });

  it("shows the first pair of the order first", () => {
    const order = bracketOrder(ids(4), "voter:first");
    expect(pair(...(replayBracket(ids(4), [], "voter:first").next as [string, string]))).toEqual(pair(order[0], order[1]));
  });

  it("with an odd count the last design gets a bye and plays first in the next round", () => {
    const seed = "voter:odd";
    const order = bracketOrder(ids(5), seed);
    const picks = play(ids(5), seed, (a) => a);
    // Round 1: (0,1) and (2,3), 4 sits out. Round 2: 4 meets the first winner; the second winner sits out.
    // (The voter here always takes the design on the left, so who goes through follows the side coin.)
    const first = picks[0].winner as string;
    const second = picks[1].winner as string;
    const third = picks[2].winner as string;
    expect(picks.map((pick) => pair(pick.a, pick.b))).toEqual([pair(order[0], order[1]), pair(order[2], order[3]), pair(order[4], first), pair(second, third)]);
    // Nobody is in more picks than a full knockout needs, and nobody sat out twice in a row.
    const three = play(ids(3), seed, (a) => a);
    const o3 = bracketOrder(ids(3), seed);
    expect(three.map((pick) => pair(pick.a, pick.b))).toEqual([pair(o3[0], o3[1]), pair(o3[2], three[0].winner as string)]);
  });

  it("an empty or one-design screen has nothing to pick and no favourite", () => {
    expect(replayBracket([], [], "s")).toMatchObject({ total: 0, finished: true, next: null, champion: null });
    expect(replayBracket(["only"], [], "s")).toMatchObject({ total: 0, finished: true, next: null, champion: null });
  });
});

describe("design vote bracket: resume from saved picks", () => {
  it("picks up exactly where the voter stopped, at every point", () => {
    const seed = "voter:resume";
    const full = play(ids(7), seed, (a, b) => (a < b ? a : b));
    for (let stop = 0; stop <= full.length; stop++) {
      const bracket = replayBracket(ids(7), full.slice(0, stop), seed);
      expect(bracket.steps.length).toBe(stop);
      if (stop < full.length) expect(bracket.next).toEqual([full[stop].a, full[stop].b]);
      else expect(bracket.finished).toBe(true);
    }
  });

  it("does not care what order the saved picks come back in, or which way round a pair was stored", () => {
    const seed = "voter:shuffle";
    const full = play(ids(6), seed, (a) => a);
    const stored = [...full].reverse().map((pick) => ({ a: pick.b, b: pick.a, winner: pick.winner }));
    expect(plain(replayBracket(ids(6), stored, seed))).toEqual(plain(replayBracket(ids(6), full, seed)));
  });

  it("ignores saved picks that are not part of the bracket", () => {
    const seed = "voter:stray";
    const order = bracketOrder(ids(4), seed);
    // A final nobody has reached yet, a removed design, a design against itself: none is used.
    const stray: BracketPick[] = [{ a: order[0], b: order[2], winner: order[2] }, { a: "gone", b: order[1], winner: "gone" }, { a: order[0], b: order[0], winner: order[0] }];
    const bracket = replayBracket(ids(4), stray, seed);
    expect(bracket.steps).toEqual([]);
    expect(pair(...(bracket.next as [string, string]))).toEqual(pair(order[0], order[1]));
  });

  it("keeps the first answer when a pair was somehow saved twice", () => {
    const seed = "voter:twice";
    const [a, b] = replayBracket(ids(2), [], seed).next as [string, string];
    expect(replayBracket(ids(2), [{ a, b, winner: a }, { a, b, winner: b }], seed).champion).toBe(a);
  });

  it("a winner that is neither design counts as a skip", () => {
    const [a, b] = replayBracket(ids(2), [], "s").next as [string, string];
    expect(replayBracket(ids(2), [{ a, b, winner: "someone-else" }], "s")).toMatchObject({ finished: true, champion: null });
  });
});

describe("design vote bracket: left and right", () => {
  it("which design is on the left is the same every time for one voter and pair, whichever way round it is asked", () => {
    expect(shownPair("a", "b", "voter:side")).toEqual(shownPair("b", "a", "voter:side"));
    expect([...shownPair("a", "b", "voter:side")].sort()).toEqual(["a", "b"]);
    expect(replayBracket(["a", "b"], [], "voter:side").next).toEqual(shownPair("a", "b", "voter:side"));
  });

  it("the side is a fair coin, and has nothing to do with a design's place in the knockout", () => {
    let lowLeft = 0;
    let firstLeft = 0;
    for (let i = 0; i < 2000; i++) {
      const seed = `voter-${i}:screen`;
      if (shownPair("a", "b", seed)[0] === "a") lowLeft++;
      const order = bracketOrder(ids(4), seed);
      if ((replayBracket(ids(4), [], seed).next as [string, string])[0] === order[0]) firstLeft++;
    }
    for (const count of [lowLeft, firstLeft]) {
      expect(count).toBeGreaterThan(880);
      expect(count).toBeLessThan(1120);
    }
  });

  it("numbers the rounds, so the final and the semi-finals can be told apart", () => {
    const rounds = (n: number) => replayBracket(ids(n), play(ids(n), "voter:rounds", (a) => a), "voter:rounds").steps.map((step) => step.round);
    expect(rounds(4)).toEqual([1, 1, 2]);
    expect(rounds(8)).toEqual([1, 1, 1, 1, 2, 2, 3]);
    expect(rounds(10)).toEqual([1, 1, 1, 1, 1, 2, 2, 3, 4]);
    expect(rounds(3)).toEqual([1, 2]);
  });
});

describe("design vote bracket: skips", () => {
  it("a skip still moves the knockout on, to one of the two, the same one every time", () => {
    const seed = "voter:skip";
    const picks = play(ids(8), seed, () => null);
    expect(picks.length).toBe(7);
    const bracket = replayBracket(ids(8), picks, seed);
    expect(bracket.finished).toBe(true);
    for (const step of bracket.steps) {
      expect(step.winner).toBeNull();
      expect([step.a, step.b]).toContain(step.advanced);
    }
    expect(replayBracket(ids(8), picks, seed)).toEqual(bracket);
  });

  it("the coin is fair enough: across voters each side of a skipped pair goes through", () => {
    let low = 0;
    for (let i = 0; i < 1000; i++) if (replayBracket(["a", "b"], [{ a: "a", b: "b", winner: null }], `voter-${i}`).steps[0].advanced === "a") low++;
    expect(low).toBeGreaterThan(400);
    expect(low).toBeLessThan(600);
  });

  it("skipping the last pair leaves the screen finished with no favourite", () => {
    const seed = "voter:final-skip";
    const picks = play(ids(4), seed, (a) => a, 2);
    const [a, b] = replayBracket(ids(4), picks, seed).next as [string, string];
    expect(replayBracket(ids(4), [...picks, { a, b, winner: null }], seed)).toMatchObject({ finished: true, champion: null });
  });

  it("a skipped early pair does not stop a later favourite", () => {
    const seed = "voter:early-skip";
    let first = true;
    const picks = play(ids(4), seed, (a) => (first ? ((first = false), null) : a));
    const bracket = replayBracket(ids(4), picks, seed);
    expect(bracket.champion).toBe(picks[picks.length - 1].a);
  });
});
