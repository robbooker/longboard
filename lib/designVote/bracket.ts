import { createHash } from "node:crypto";

// The design vote's knockout, for one voter on one screen. Pure: no database, no network, no clock.
//
// Nothing about a voter's bracket is stored. The saved picks are the only record, and the bracket
// is worked out again from them on every request:
//   1. The designs are put in an order that is fixed for this voter and screen (bracketOrder).
//   2. They are paired off in that order. With an odd number the last one sits the round out (a
//      bye) and goes to the front of the next round, so it plays next and never gets two byes.
//   3. Each pair is looked up in the saved picks. Found: its winner goes through. Not found: that
//      pair is the next one to show, and the walk stops there. Which of the two is shown on the
//      left is a coin of its own, fixed for that voter and pair, so the side a design appears on
//      has nothing to do with its place in the knockout.
// So n designs always take n - 1 picks, a voter can stop and come back at any point, and a saved
// pick that does not belong to the bracket (a removed design, a forged pair) is simply never used.
//
// A skip (no winner) still has to move the knockout on, so one of the two goes through, chosen by
// a coin that is fixed for that voter and pair. A skip counts as a win for neither. If the last
// pair of a screen is skipped, the voter has no favourite for that screen.

export type BracketPick = { a: string; b: string; winner: string | null };
/**
 * One pair the voter answered. `round` counts from 1; the last round is the final and the one
 * before it the semi-final. `pick` is the saved pick it came from, as it was handed in.
 */
export type BracketStep = { a: string; b: string; winner: string | null; advanced: string; round: number; pick: BracketPick };
export type Bracket = {
  /** Picks the whole screen takes: one fewer than its designs (0 for an empty or one-design screen). */
  total: number;
  /** The saved picks that belong to this bracket, in the order they were played. */
  steps: BracketStep[];
  /** The pair to show next (left, right), or null when the screen is finished. */
  next: [string, string] | null;
  finished: boolean;
  /** The voter's favourite: the last design left, when the final pair was a real choice. */
  champion: string | null;
};

const digest = (text: string) => createHash("sha256").update(text).digest("hex");

/** One key for a pair, whichever way round it is given. */
export function pairKey(a: string, b: string): string {
  return a < b ? `${a}|${b}` : `${b}|${a}`;
}

/** The pair as the table stores it: the smaller id first. */
export function canonicalPair(a: string, b: string): [string, string] {
  return a < b ? [a, b] : [b, a];
}

/** The order a voter meets a screen's designs in: random-looking, and the same every time for one seed. */
export function bracketOrder(ids: readonly string[], seed: string): string[] {
  return [...new Set(ids)]
    .map((id) => ({ id, key: digest(`${seed}:order:${id}`) }))
    .sort((x, y) => (x.key < y.key ? -1 : x.key > y.key ? 1 : x.id < y.id ? -1 : 1))
    .map((item) => item.id);
}

/** The pair as it is shown: [left, right]. A coin fixed for this voter and pair decides the sides. */
export function shownPair(a: string, b: string, seed: string): [string, string] {
  const [low, high] = canonicalPair(a, b);
  return parseInt(digest(`${seed}:side:${low}|${high}`).slice(0, 2), 16) % 2 === 0 ? [low, high] : [high, low];
}

function skipAdvances(a: string, b: string, seed: string): string {
  const [low, high] = canonicalPair(a, b);
  return parseInt(digest(`${seed}:skip:${low}|${high}`).slice(0, 2), 16) % 2 === 0 ? low : high;
}

/** Works out where a voter is on one screen from their saved picks. See the notes at the top. */
export function replayBracket(ids: readonly string[], picks: readonly BracketPick[], seed: string): Bracket {
  const order = bracketOrder(ids, seed);
  const total = Math.max(0, order.length - 1);
  const saved = new Map<string, BracketPick>();
  for (const pick of picks) {
    const key = pairKey(pick.a, pick.b);
    if (pick.a !== pick.b && !saved.has(key)) saved.set(key, pick);
  }
  const steps: BracketStep[] = [];
  let round = order;
  for (let number = 1; round.length > 1; number++) {
    const odd = round.length % 2 === 1;
    const following: string[] = odd ? [round[round.length - 1]] : [];
    for (let i = 0; i + 1 < round.length; i += 2) {
      const a = round[i];
      const b = round[i + 1];
      const pick = saved.get(pairKey(a, b));
      if (!pick) return { total, steps, next: shownPair(a, b, seed), finished: false, champion: null };
      const winner = pick.winner === a || pick.winner === b ? pick.winner : null;
      const advanced = winner ?? skipAdvances(a, b, seed);
      steps.push({ a, b, winner, advanced, round: number, pick });
      following.push(advanced);
    }
    round = following;
  }
  const last = steps[steps.length - 1];
  return { total, steps, next: null, finished: true, champion: last?.winner ?? null };
}
