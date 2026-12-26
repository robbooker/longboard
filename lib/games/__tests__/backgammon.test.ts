import { describe, expect, it } from "vitest";
import {
  CHECKERS,
  allHome,
  applyMove,
  applyMoves,
  chooseMoves,
  countAt,
  diceToPlay,
  evaluate,
  gameResult,
  indexOf,
  legalNextMoves,
  legalSequences,
  openingRoll,
  pipCount,
  pointNumber,
  rollDie,
  singleMoves,
  startingBoard,
  type Board,
  type Move,
  type Side,
} from "@/lib/games/backgammon";

type Spec = { me?: Record<number, number>; cpu?: Record<number, number>; bar?: [number, number]; off?: [number, number] };
/** A board from each side's own point numbers (1 = its last point before home is cleared, 24 = furthest back). */
function board(spec: Spec): Board {
  const points = Array<number>(24).fill(0);
  for (const [p, n] of Object.entries(spec.me ?? {})) points[indexOf(0, Number(p))] += n;
  for (const [p, n] of Object.entries(spec.cpu ?? {})) points[indexOf(1, Number(p))] -= n;
  return { points, bar: spec.bar ?? [0, 0], off: spec.off ?? [0, 0] };
}
/** A move written in the mover's own point numbers: "bar", a point, or "off". */
const show = (side: Side, m: Move) => `${m.from === "bar" ? "bar" : pointNumber(side, m.from)}/${m.to === "off" ? "off" : pointNumber(side, m.to)}${m.hit ? "*" : ""}`;
const plays = (b: Board, side: Side, dice: number[]) => legalSequences(b, side, dice).map((s) => s.map((m) => show(side, m)).join(" "));
const total = (b: Board, side: Side) => b.bar[side] + b.off[side] + b.points.reduce((sum, _, i) => sum + countAt(b, side, i), 0);

describe("the start", () => {
  it("is the standard position: fifteen each, 167 pips each, mirrored", () => {
    const b = startingBoard();
    for (const side of [0, 1] as const) {
      expect(total(b, side)).toBe(CHECKERS);
      expect(pipCount(b, side)).toBe(167);
      expect([24, 13, 8, 6].map((p) => countAt(b, side, indexOf(side, p)))).toEqual([2, 5, 3, 5]);
    }
    expect(b.bar).toEqual([0, 0]);
    expect(b.off).toEqual([0, 0]);
  });

  it("numbers the points from each side's own end", () => {
    expect(pointNumber(0, 0)).toBe(1);
    expect(pointNumber(1, 0)).toBe(24);
    for (const side of [0, 1] as const) for (let p = 1; p <= 24; p++) expect(pointNumber(side, indexOf(side, p))).toBe(p);
  });

  it("a double is played four times", () => {
    expect(diceToPlay(3, 3)).toEqual([3, 3, 3, 3]);
    expect(diceToPlay(6, 1)).toEqual([6, 1]);
  });
});

describe("plain moves", () => {
  it("a checker moves down by the die, each side in its own direction", () => {
    const b = startingBoard();
    expect(singleMoves(b, 0, 3).map((m) => show(0, m)).sort()).toEqual(["13/10", "24/21", "6/3", "8/5"].sort());
    expect(singleMoves(b, 1, 3).map((m) => show(1, m)).sort()).toEqual(["13/10", "24/21", "6/3", "8/5"].sort());
    // The two sides really move opposite ways on the board.
    const mine = singleMoves(b, 0, 3).find((m) => show(0, m) === "24/21")!;
    const theirs = singleMoves(b, 1, 3).find((m) => show(1, m) === "24/21")!;
    expect([mine.from, mine.to]).toEqual([23, 20]);
    expect([theirs.from, theirs.to]).toEqual([0, 3]);
  });

  it("cannot land on a point the other side holds with two or more", () => {
    const b = startingBoard();
    // With a 5: 24/19 lands on the computer's 6 point (five checkers) and 6/1 on its 24 point (two).
    expect(singleMoves(b, 0, 5).map((m) => show(0, m)).sort()).toEqual(["13/8", "8/3"]);
  });

  it("the opening 6-5 has the plays a player expects, and both dice are always used", () => {
    const all = plays(startingBoard(), 0, [6, 5]);
    expect(all).toContain("24/18 18/13");
    expect(all).toContain("13/7 13/8");
    expect(all.every((p) => p.split(" ").length === 2)).toBe(true);
    // 24/19 is blocked, so "24/19 19/13" (five first) is not offered.
    expect(all).not.toContain("24/19 19/13");
  });

  it("applying a move keeps fifteen checkers a side", () => {
    let b = startingBoard();
    for (const seq of legalSequences(b, 0, [4, 2]).slice(0, 5)) {
      const after = applyMoves(b, 0, seq);
      expect(total(after, 0)).toBe(15);
      expect(total(after, 1)).toBe(15);
      expect(pipCount(after, 0)).toBe(167 - 6);
    }
    b = applyMoves(b, 0, legalSequences(b, 0, [4, 2])[0]);
    expect(b.points.filter((n) => n > 0).reduce((a, n) => a + n, 0)).toBe(15);
  });
});

describe("hitting", () => {
  it("landing on a single checker sends it to the bar", () => {
    const b = board({ me: { 13: 2, 6: 13 }, cpu: { 15: 1, 6: 14 } });
    // The computer's 15 point is the member's 10 point.
    const hit = singleMoves(b, 0, 3).find((m) => show(0, m) === "13/10*")!;
    expect(hit.hit).toBe(true);
    const after = applyMove(b, 0, hit);
    expect(after.bar).toEqual([0, 1]);
    expect(countAt(after, 0, indexOf(0, 10))).toBe(1);
    expect(countAt(after, 1, indexOf(0, 10))).toBe(0);
    expect(total(after, 1)).toBe(15);
    expect(pipCount(after, 1)).toBe(pipCount(b, 1) - 15 + 25);
  });

  it("a move to an empty point or onto your own is not a hit", () => {
    expect(singleMoves(startingBoard(), 0, 2).every((m) => !m.hit)).toBe(true);
  });

  it("can hit twice in one turn, and hit and move on", () => {
    const b = board({ me: { 13: 2, 6: 13 }, cpu: { 15: 1, 17: 1, 6: 13 } });
    // The computer's 15 and 17 points are the member's 10 and 8.
    expect(plays(b, 0, [3, 2])).toContain("13/10* 10/8*");
    const after = applyMoves(b, 0, legalSequences(b, 0, [3, 2]).find((s) => s.map((m) => show(0, m)).join(" ") === "13/10* 10/8*")!);
    expect(after.bar).toEqual([0, 2]);
  });
});

describe("the bar", () => {
  it("a checker on the bar must come in before anything else moves", () => {
    const b = board({ me: { 13: 5, 6: 9 }, cpu: { 1: 15 }, bar: [1, 0] });
    for (const seq of legalSequences(b, 0, [4, 2])) expect(seq[0].from).toBe("bar");
    expect(singleMoves(b, 0, 4).map((m) => show(0, m))).toEqual(["bar/21"]);
    expect(plays(b, 0, [4, 2])).toContain("bar/21 13/11");
    expect(plays(b, 0, [4, 2])).toContain("bar/23 13/9");
  });

  it("with two on the bar both must come in first", () => {
    const b = board({ me: { 13: 5, 6: 8 }, cpu: { 1: 15 }, bar: [2, 0] });
    expect(plays(b, 0, [4, 2]).sort()).toEqual(["bar/21 bar/23", "bar/23 bar/21"].sort());
  });

  it("coming in is blocked by a made point, and a fully closed board means no move", () => {
    // The computer holds its 6, 5 and 4 points: the member's 19, 20 and 21.
    const partly = board({ me: { 6: 14 }, cpu: { 6: 2, 5: 2, 4: 2, 13: 9 }, bar: [1, 0] });
    expect(singleMoves(partly, 0, 6)).toEqual([]);
    expect(singleMoves(partly, 0, 5)).toEqual([]);
    expect(singleMoves(partly, 0, 4)).toEqual([]);
    expect(singleMoves(partly, 0, 3).map((m) => show(0, m))).toEqual(["bar/22"]);
    // Rolling 6-5: nothing comes in, so nothing at all may move.
    expect(legalSequences(partly, 0, [6, 5])).toEqual([[]]);
    expect(legalNextMoves(partly, 0, [6, 5])).toEqual([]);
    // 6-3: the three comes in, then the six: the 6 point checkers cannot bear off, and 22/16 is open.
    expect(plays(partly, 0, [6, 3])).toEqual(["bar/22 22/16"]);

    const closed = board({ me: { 6: 14 }, cpu: { 6: 2, 5: 2, 4: 2, 3: 2, 2: 2, 1: 2, 13: 3 }, bar: [1, 0] });
    for (let a = 1; a <= 6; a++) for (let c = 1; c <= 6; c++) expect(legalSequences(closed, 0, diceToPlay(a, c))).toEqual([[]]);
  });

  it("one checker in, the other still out: the second die is lost", () => {
    const b = board({ me: { 6: 13 }, cpu: { 6: 2, 5: 2, 4: 2, 2: 2, 1: 2, 13: 5 }, bar: [2, 0] });
    // Only a 3 comes in. With 3-1: one checker enters, the other is still on the bar and the 1 is blocked.
    expect(plays(b, 0, [3, 1])).toEqual(["bar/22"]);
    // A double 3 brings both in, then plays on.
    expect(legalSequences(b, 0, [3, 3, 3, 3]).every((s) => s.length === 4 && s[0].from === "bar" && s[1].from === "bar")).toBe(true);
  });

  it("coming in can hit", () => {
    const b = board({ me: { 6: 14 }, cpu: { 4: 1, 13: 14 }, bar: [1, 0] });
    const entry = singleMoves(b, 0, 4)[0];
    expect(show(0, entry)).toBe("bar/21*");
    expect(applyMove(b, 0, entry).bar).toEqual([0, 1]);
  });

  it("the computer comes in on the member's home board", () => {
    const b = board({ me: { 6: 2, 13: 13 }, cpu: { 6: 14 }, bar: [0, 1] });
    expect(singleMoves(b, 1, 6)).toEqual([]);
    const entry = singleMoves(b, 1, 2)[0];
    expect(show(1, entry)).toBe("bar/23");
    expect(entry.to).toBe(1);
  });
});

describe("using the dice", () => {
  it("both dice must be played when there is a way to", () => {
    const open = board({ me: { 11: 1, 8: 1, 3: 13 }, cpu: { 3: 2, 2: 13 } });
    for (const seq of legalSequences(open, 0, [5, 2])) expect(seq).toHaveLength(2);
  });

  it("an order that uses both dice is required over one that uses only one", () => {
    // The member has one checker on the 13 and one on the 9; the rest are off. The computer holds
    // the member's 7 point (its 18) and 4 point (its 21). With 6-2: 13/7 and 9/7 are blocked, so the
    // two may only be played 13/11 or (after 9/3) 3/1. A play of only one die is never offered.
    const b = board({ me: { 13: 1, 9: 1 }, cpu: { 18: 2, 21: 2, 2: 11 }, off: [13, 0] });
    const all = plays(b, 0, [6, 2]);
    expect(all.every((p) => p.split(" ").length === 2)).toBe(true);
    expect(all.sort()).toEqual(["13/11 11/5", "13/11 9/3", "9/3 13/11", "9/3 3/1"].sort());
  });

  it("when only one of two dice can be played, it must be the higher", () => {
    // Checkers on the 20 and the 8. The computer holds the member's 14 and 17 points (its 11 and 8),
    // so the 20 cannot move. 8/2 (the six) and 8/5 (the three) are both open, but after either one the
    // other die has no move: bearing off is not allowed with a checker still on the 20.
    // So exactly one die can be played, either one: the six is forced.
    const c = board({ me: { 20: 1, 8: 1 }, cpu: { 11: 2, 8: 2, 22: 2, 2: 9 }, off: [13, 0] });
    expect(singleMoves(c, 0, 6).map((m) => show(0, m))).toEqual(["8/2"]);
    expect(singleMoves(c, 0, 3).map((m) => show(0, m))).toEqual(["8/5"]);
    expect(plays(c, 0, [6, 3])).toEqual(["8/2"]);
    expect(plays(c, 0, [3, 6])).toEqual(["8/2"]);
    expect(legalNextMoves(c, 0, [3, 6]).map((m) => m.die)).toEqual([6]);
  });

  it("when only the lower die can be played, it is played", () => {
    const b = board({ me: { 20: 1 }, cpu: { 11: 2, 2: 13 }, off: [14, 0] });
    // 20/14 (six) is blocked; 20/17 (three) is open; then 17/11 with the six is open too. So both.
    expect(plays(b, 0, [6, 3])).toEqual(["20/17 17/11"]);
    const c = board({ me: { 20: 1 }, cpu: { 11: 2, 14: 2, 2: 11 }, off: [14, 0] });
    // The computer's 11 and 14 are the member's 14 and 11: six blocked now and after the three.
    expect(plays(c, 0, [6, 3])).toEqual(["20/17"]);
  });

  it("a double plays as many of the four as fit", () => {
    const b = board({ me: { 13: 1 }, cpu: { 24: 2, 2: 13 }, off: [14, 0] });
    // One checker on the 13: 13/9, 9/5, then 5/1 is blocked (the computer's 24 is the member's 1).
    expect(plays(b, 0, [4, 4, 4, 4])).toEqual(["13/9 9/5"]);
    expect(legalSequences(startingBoard(), 0, [1, 1, 1, 1]).every((s) => s.length === 4)).toBe(true);
  });

  it("nothing to play: one empty sequence, so the turn passes", () => {
    // Two checkers back behind six points in a row.
    const stuck = board({ me: { 24: 2 }, cpu: { 2: 2, 3: 2, 4: 2, 5: 2, 6: 2, 7: 2, 12: 3 }, off: [13, 0] });
    for (let a = 1; a <= 6; a++) for (let c = 1; c <= 6; c++) {
      expect(legalSequences(stuck, 0, diceToPlay(a, c)), `${a}-${c}`).toEqual([[]]);
      expect(legalNextMoves(stuck, 0, diceToPlay(a, c))).toEqual([]);
    }
  });

  it("mid-turn, the moves offered are the ones that still finish a full play", () => {
    const b = board({ me: { 13: 1, 9: 1 }, cpu: { 18: 2, 21: 2, 2: 11 }, off: [13, 0] });
    const first = legalNextMoves(b, 0, [6, 2]);
    expect(first.map((m) => show(0, m)).sort()).toEqual(["13/11", "9/3"]);
    const after = applyMove(b, 0, first.find((m) => show(0, m) === "13/11")!);
    expect(legalNextMoves(after, 0, [6]).map((m) => show(0, m)).sort()).toEqual(["11/5", "9/3"]);
    expect(legalNextMoves(after, 0, [])).toEqual([]);
    expect(legalSequences(after, 0, [])).toEqual([[]]);
  });
});

describe("bearing off", () => {
  it("is not allowed until every checker is home", () => {
    const b = board({ me: { 7: 1, 6: 2, 1: 12 }, cpu: { 1: 15 } });
    expect(allHome(b, 0)).toBe(false);
    expect(singleMoves(b, 0, 6).some((m) => m.to === "off")).toBe(false);
    expect(singleMoves(b, 0, 1).map((m) => show(0, m)).sort()).toEqual(["6/5", "7/6"]);
    const home = applyMove(b, 0, singleMoves(b, 0, 1).find((m) => show(0, m) === "7/6")!);
    expect(allHome(home, 0)).toBe(true);
    expect(singleMoves(home, 0, 6).map((m) => show(0, m))).toEqual(["6/off"]);
  });

  it("is not allowed with a checker on the bar", () => {
    const b = board({ me: { 6: 14 }, cpu: { 13: 15 }, bar: [1, 0] });
    expect(allHome(b, 0)).toBe(false);
    expect(singleMoves(b, 0, 6).map((m) => show(0, m))).toEqual(["bar/19"]);
  });

  it("an exact number bears a checker off", () => {
    const b = board({ me: { 6: 2, 4: 3, 1: 2 }, cpu: { 1: 15 }, off: [8, 0] });
    expect(singleMoves(b, 0, 4).map((m) => show(0, m)).sort()).toEqual(["4/off", "6/2"]);
    const after = applyMove(b, 0, singleMoves(b, 0, 4).find((m) => m.to === "off")!);
    expect(after.off[0]).toBe(9);
    expect(countAt(after, 0, indexOf(0, 4))).toBe(2);
  });

  it("a higher number bears off from the highest point only when nothing is further back", () => {
    const b = board({ me: { 4: 2, 2: 3 }, cpu: { 1: 15 }, off: [10, 0] });
    // A 6 and a 5: no checker on the 6 or 5, so each takes one off the 4 (the highest).
    expect(singleMoves(b, 0, 6).map((m) => show(0, m))).toEqual(["4/off"]);
    expect(singleMoves(b, 0, 5).map((m) => show(0, m))).toEqual(["4/off"]);
    // A 3: the 4 point checker must move 4/1; the 2 point checkers may not bear off with it.
    expect(singleMoves(b, 0, 3).map((m) => show(0, m))).toEqual(["4/1"]);
    // A 2: either move 4/2 or bear off exactly from the 2.
    expect(singleMoves(b, 0, 2).map((m) => show(0, m)).sort()).toEqual(["2/off", "4/2"]);
  });

  it("a number with no checker on its point must be moved inside when a higher point is held", () => {
    const b = board({ me: { 6: 1, 3: 2 }, cpu: { 1: 15 }, off: [12, 0] });
    // A 5: the 6 point checker moves 6/1; the 3s cannot bear off with the 5.
    expect(singleMoves(b, 0, 5).map((m) => show(0, m))).toEqual(["6/1"]);
    // A 4: 6/2 only.
    expect(singleMoves(b, 0, 4).map((m) => show(0, m))).toEqual(["6/2"]);
  });

  it("the computer bears off from its own home board", () => {
    const b = board({ me: { 1: 15 }, cpu: { 5: 2, 3: 1 }, off: [0, 12] });
    expect(allHome(b, 1)).toBe(true);
    expect(singleMoves(b, 1, 6).map((m) => show(1, m))).toEqual(["5/off"]);
    expect(plays(b, 1, [5, 5, 5, 5])).toEqual(["5/off 5/off 3/off"]);
  });

  it("a checker hit while bearing off stops the bearing off", () => {
    const b = board({ me: { 5: 1, 2: 1 }, cpu: { 24: 1, 23: 1 }, bar: [1, 0], off: [12, 13] });
    expect(singleMoves(b, 0, 5).every((m) => m.from === "bar")).toBe(true);
  });

  it("the last two checkers come off with a double, using only what is needed", () => {
    const b = board({ me: { 2: 2 }, cpu: { 1: 15 }, off: [13, 0] });
    expect(plays(b, 0, [3, 3, 3, 3])).toEqual(["2/off 2/off"]);
    const done = applyMoves(b, 0, legalSequences(b, 0, [3, 3, 3, 3])[0]);
    expect(done.off[0]).toBe(15);
  });
});

describe("how a game ends", () => {
  it("no result while both sides still have checkers on the board", () => {
    expect(gameResult(startingBoard())).toBeNull();
    expect(gameResult(board({ me: { 1: 1 }, cpu: { 1: 1 }, off: [14, 14] }))).toBeNull();
  });

  it("a single game: the loser has borne off at least one", () => {
    expect(gameResult(board({ cpu: { 3: 14 }, off: [15, 1] }))).toEqual({ winner: 0, kind: "single" });
    expect(gameResult(board({ me: { 24: 14 }, off: [1, 15] }))).toEqual({ winner: 1, kind: "single" });
  });

  it("a gammon: the loser has borne off none", () => {
    expect(gameResult(board({ cpu: { 3: 15 }, off: [15, 0] }))).toEqual({ winner: 0, kind: "gammon" });
    expect(gameResult(board({ me: { 18: 15 }, off: [0, 15] }))).toEqual({ winner: 1, kind: "gammon" });
  });

  it("a backgammon: none off, and a checker on the bar or in the winner's home board", () => {
    // The computer's 24 to 19 points are the member's home board.
    expect(gameResult(board({ cpu: { 3: 14, 19: 1 }, off: [15, 0] }))).toEqual({ winner: 0, kind: "backgammon" });
    expect(gameResult(board({ cpu: { 3: 14 }, bar: [0, 1], off: [15, 0] }))).toEqual({ winner: 0, kind: "backgammon" });
    // One point outside the winner's home board is only a gammon.
    expect(gameResult(board({ cpu: { 3: 14, 18: 1 }, off: [15, 0] }))).toEqual({ winner: 0, kind: "gammon" });
    expect(gameResult(board({ me: { 6: 14, 22: 1 }, off: [0, 15] }))).toEqual({ winner: 1, kind: "backgammon" });
    // A checker in the winner's home board with one already off is still a single game.
    expect(gameResult(board({ cpu: { 3: 13, 24: 1 }, off: [15, 1] }))).toEqual({ winner: 0, kind: "single" });
  });
});

describe("dice", () => {
  it("rolls 1 to 6 from a byte, throwing again on a byte that would tilt the odds", () => {
    const from = (bytes: number[]) => {
      let i = 0;
      return rollDie(() => bytes[i++]);
    };
    expect(from([0])).toBe(1);
    expect(from([5])).toBe(6);
    expect(from([6])).toBe(1);
    expect(from([251])).toBe(6);
    expect(from([252, 255, 3])).toBe(4);
    const counts = Array<number>(7).fill(0);
    for (let byte = 0; byte < 252; byte++) counts[from([byte])] += 1;
    expect(counts.slice(1)).toEqual([42, 42, 42, 42, 42, 42]);
  });

  it("rolls with the system's random numbers by default", () => {
    for (let i = 0; i < 200; i++) {
      const die = rollDie();
      expect(Number.isInteger(die) && die >= 1 && die <= 6).toBe(true);
    }
  });

  it("the opening roll: the higher die starts, a tie is thrown again", () => {
    const bytes = [2, 2, 4, 0];
    let i = 0;
    const opening = openingRoll(() => bytes[i++]);
    expect(opening.rolls).toEqual([[3, 3], [5, 1]]);
    expect(opening.dice).toEqual([5, 1]);
    expect(opening.first).toBe(0);
    let j = 0;
    expect(openingRoll(() => [0, 4][j++]).first).toBe(1);
  });
});

describe("the computer opponent", () => {
  it("always plays a legal sequence", () => {
    let b = startingBoard();
    let side: Side = 1;
    let seed = 12345;
    const die = () => {
      seed = (seed * 1103515245 + 12345) & 0x7fffffff;
      return (seed % 6) + 1;
    };
    // Two computers play a whole game against each other: every play is legal and the game ends.
    let turns = 0;
    while (!gameResult(b) && turns++ < 600) {
      const dice = diceToPlay(die(), die());
      const chosen = chooseMoves(b, side, dice);
      const legal = legalSequences(b, side, dice).map((s) => JSON.stringify(s));
      expect(legal).toContain(JSON.stringify(chosen));
      b = applyMoves(b, side, chosen);
      expect(total(b, 0)).toBe(15);
      expect(total(b, 1)).toBe(15);
      side = side === 0 ? 1 : 0;
    }
    expect(gameResult(b)).not.toBeNull();
  });

  it("makes its 5 point with an opening 3-1", () => {
    const chosen = chooseMoves(startingBoard(), 1, [3, 1]).map((m) => show(1, m)).sort();
    expect(chosen).toEqual(["6/5", "8/5"]);
  });

  it("hits a checker left alone in its home board when it safely can", () => {
    const b = board({ me: { 20: 1, 6: 14 }, cpu: { 8: 3, 6: 5, 13: 5, 7: 2 } });
    // The member's 20 point is the computer's 5 point. A 3-1 makes the point on top of the checker.
    const chosen = chooseMoves(b, 1, [3, 1]);
    expect(chosen.some((m) => m.hit)).toBe(true);
  });

  it("bears off rather than shuffling inside when the race is on", () => {
    const b = board({ me: { 1: 4 }, cpu: { 6: 2, 5: 2 }, off: [11, 11] });
    const chosen = chooseMoves(b, 1, [6, 5]);
    expect(chosen.map((m) => show(1, m)).sort()).toEqual(["5/off", "6/off"]);
  });

  it("prefers a position with fewer checkers left alone in reach", () => {
    const safe = board({ me: { 24: 2, 6: 13 }, cpu: { 8: 2, 6: 13 } });
    const loose = board({ me: { 24: 2, 6: 13 }, cpu: { 8: 1, 7: 1, 6: 13 } });
    expect(evaluate(safe, 1)).toBeGreaterThan(evaluate(loose, 1) - 1);
  });

  it("scores a won game above everything", () => {
    expect(evaluate(board({ cpu: { 3: 14 }, off: [15, 1] }), 0)).toBeGreaterThan(5000);
    expect(evaluate(board({ cpu: { 3: 14 }, off: [15, 1] }), 1)).toBeLessThan(-5000);
  });
});
