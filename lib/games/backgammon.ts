// Backgammon: the rules and the computer opponent for Games (components/chat/games/backgammon/).
// Everything here is a pure function of what it is given: no browser and no dice of its own (the
// page rolls with rollDie and passes the numbers in), so every rule can be tested with set dice.
//
// The game played: the standard start, hitting, the bar and coming back in, bearing off, doubles
// played four times, and the rule that as many dice as possible must be played (and the higher one
// when only one can be). A win is single, a gammon or a backgammon. There is no doubling cube.

/** 0 is the member (moves from the 24 point down to the 1 point); 1 is the computer (the other way). */
export type Side = 0 | 1;

export type Board = {
  /** The 24 points, index 0 = the member's 1 point. Above zero: the member's checkers; below: the computer's. */
  points: number[];
  /** Checkers waiting on the bar, by side. */
  bar: [number, number];
  /** Checkers borne off, by side. */
  off: [number, number];
};

/** Where a checker moves from and to: a point's index (0 to 23), the bar, or off the board. */
export type Move = { from: number | "bar"; to: number | "off"; die: number; hit: boolean };

export const CHECKERS = 15;

export function other(side: Side): Side {
  return side === 0 ? 1 : 0;
}

export function startingBoard(): Board {
  const points = Array<number>(24).fill(0);
  // The member: two on the 24 point, five on the 13, three on the 8, five on the 6.
  points[23] = 2;
  points[12] = 5;
  points[7] = 3;
  points[5] = 5;
  // The computer: the same, seen from its side.
  points[0] = -2;
  points[11] = -5;
  points[16] = -3;
  points[18] = -5;
  return { points, bar: [0, 0], off: [0, 0] };
}

export function cloneBoard(board: Board): Board {
  return { points: [...board.points], bar: [board.bar[0], board.bar[1]], off: [board.off[0], board.off[1]] };
}

/** A side's own number for a point: how many pips that checker is from being borne off (1 to 24). */
export function pointNumber(side: Side, index: number): number {
  return side === 0 ? index + 1 : 24 - index;
}

/** The index of a side's point number. */
export function indexOf(side: Side, point: number): number {
  return side === 0 ? point - 1 : 24 - point;
}

/** How many of a side's checkers sit on an index. */
export function countAt(board: Board, side: Side, index: number): number {
  const n = board.points[index];
  return side === 0 ? Math.max(n, 0) : Math.max(-n, 0);
}

/** The total distance a side still has to travel (a checker on the bar counts 25). */
export function pipCount(board: Board, side: Side): number {
  let pips = board.bar[side] * 25;
  for (let i = 0; i < 24; i++) pips += countAt(board, side, i) * pointNumber(side, i);
  return pips;
}

/** Every checker of a side is in its home board (points 1 to 6) or already off. */
export function allHome(board: Board, side: Side): boolean {
  if (board.bar[side] > 0) return false;
  for (let i = 0; i < 24; i++) if (countAt(board, side, i) > 0 && pointNumber(side, i) > 6) return false;
  return true;
}

/** The one move a die allows from a place, or null. `from` is a side's point number, or 25 for the bar. */
function moveFrom(board: Board, side: Side, from: number, die: number): Move | null {
  const foe = other(side);
  const target = from - die;
  const fromIndex: number | "bar" = from === 25 ? "bar" : indexOf(side, from);
  if (target >= 1) {
    const index = indexOf(side, target);
    const foes = countAt(board, foe, index);
    if (foes >= 2) return null;
    return { from: fromIndex, to: index, die, hit: foes === 1 };
  }
  // Bearing off: only with every checker home; a bigger number may be used only from the highest point.
  if (from === 25 || !allHome(board, side)) return null;
  if (target < 0) for (let higher = from + 1; higher <= 6; higher++) if (countAt(board, side, indexOf(side, higher)) > 0) return null;
  return { from: fromIndex, to: "off", die, hit: false };
}

/** Every single move one die allows, before the "play as many dice as you can" rule. */
export function singleMoves(board: Board, side: Side, die: number): Move[] {
  if (board.bar[side] > 0) {
    const entry = moveFrom(board, side, 25, die);
    return entry ? [entry] : [];
  }
  const moves: Move[] = [];
  for (let point = 24; point >= 1; point--) {
    if (countAt(board, side, indexOf(side, point)) === 0) continue;
    const move = moveFrom(board, side, point, die);
    if (move) moves.push(move);
  }
  return moves;
}

/** The board after a move. The move is trusted to be legal. */
export function applyMove(board: Board, side: Side, move: Move): Board {
  const next = cloneBoard(board);
  const sign = side === 0 ? 1 : -1;
  if (move.from === "bar") next.bar[side] -= 1;
  else next.points[move.from] -= sign;
  if (move.to === "off") next.off[side] += 1;
  else {
    if (move.hit) {
      next.points[move.to] = 0;
      next.bar[other(side)] += 1;
    }
    next.points[move.to] += sign;
  }
  return next;
}

export function applyMoves(board: Board, side: Side, moves: readonly Move[]): Board {
  return moves.reduce((b, m) => applyMove(b, side, m), board);
}

/** The dice to play for a roll: a double is played four times. */
export function diceToPlay(a: number, b: number): number[] {
  return a === b ? [a, a, a, a] : [a, b];
}

function withoutOne(dice: readonly number[], die: number): number[] {
  const i = dice.indexOf(die);
  return [...dice.slice(0, i), ...dice.slice(i + 1)];
}

function everySequence(board: Board, side: Side, dice: readonly number[], soFar: Move[], out: Move[][]): void {
  let moved = false;
  for (const die of new Set(dice)) {
    for (const move of singleMoves(board, side, die)) {
      moved = true;
      everySequence(applyMove(board, side, move), side, withoutOne(dice, die), [...soFar, move], out);
    }
  }
  if (!moved) out.push(soFar);
}

/**
 * Every legal way to play the dice still in hand, each as the moves in order. The rules it applies:
 * play as many dice as possible; and when a roll of two different numbers allows only one of them,
 * the higher must be played if it can be. An empty list of moves (one sequence, no moves) means
 * nothing can be played. Pass the dice not yet played, so it also answers mid-turn.
 */
export function legalSequences(board: Board, side: Side, dice: readonly number[]): Move[][] {
  if (!dice.length) return [[]];
  const all: Move[][] = [];
  everySequence(board, side, dice, [], all);
  const longest = Math.max(...all.map((s) => s.length));
  let best = all.filter((s) => s.length === longest);
  if (longest === 1 && dice.length === 2 && dice[0] !== dice[1]) {
    const high = Math.max(dice[0], dice[1]);
    if (best.some((s) => s[0].die === high)) best = best.filter((s) => s[0].die === high);
  }
  return best;
}

function sameMove(a: Move, b: Move): boolean {
  return a.from === b.from && a.to === b.to && a.die === b.die;
}

/** The moves that may be played next with the dice still in hand (each one starts a legal sequence). */
export function legalNextMoves(board: Board, side: Side, dice: readonly number[]): Move[] {
  const next: Move[] = [];
  for (const sequence of legalSequences(board, side, dice)) {
    const first = sequence[0];
    if (first && !next.some((m) => sameMove(m, first))) next.push(first);
  }
  return next;
}

export type WinKind = "single" | "gammon" | "backgammon";
export type Result = { winner: Side; kind: WinKind };

/**
 * The result once a side has borne off all fifteen, else null. A gammon: the loser has borne off
 * none. A backgammon: and the loser still has a checker on the bar or in the winner's home board.
 */
export function gameResult(board: Board): Result | null {
  const winner: Side | null = board.off[0] >= CHECKERS ? 0 : board.off[1] >= CHECKERS ? 1 : null;
  if (winner === null) return null;
  const loser = other(winner);
  if (board.off[loser] > 0) return { winner, kind: "single" };
  let inWinnersHome = board.bar[loser] > 0;
  for (let point = 1; point <= 6 && !inWinnersHome; point++) if (countAt(board, loser, indexOf(winner, point)) > 0) inWinnersHome = true;
  return { winner, kind: inWinnersHome ? "backgammon" : "gammon" };
}

/** One die, 1 to 6, from random bytes (the browser's crypto by default), with no bias. */
export function rollDie(randomByte: () => number = cryptoByte): number {
  for (;;) {
    const byte = randomByte() & 255;
    // 252 is the largest multiple of 6 under 256; a byte at or above it is thrown again.
    if (byte < 252) return (byte % 6) + 1;
  }
}

function cryptoByte(): number {
  const bytes = new Uint8Array(1);
  globalThis.crypto.getRandomValues(bytes);
  return bytes[0];
}

/** The opening roll: one die each, thrown again on a tie; the higher number starts and plays both. */
export function openingRoll(randomByte?: () => number): { dice: [number, number]; first: Side; rolls: Array<[number, number]> } {
  const rolls: Array<[number, number]> = [];
  for (;;) {
    const mine = rollDie(randomByte),
      theirs = rollDie(randomByte);
    rolls.push([mine, theirs]);
    if (mine !== theirs) return { dice: [mine, theirs], first: mine > theirs ? 0 : 1, rolls };
  }
}

// The computer opponent: it looks at every legal way to play its roll and keeps the position it
// likes best. No learning and nothing downloaded: a hand-written score of the things a player
// watches (the race, checkers left alone, points made, blocks in a row, the bar, home).

/** Whether any of the foe's checkers is still behind this point (so a checker here can be hit). */
function foeBehind(board: Board, side: Side, point: number): { any: boolean; direct: boolean; far: boolean } {
  const foe = other(side);
  // In the foe's own numbers, this point is 25 - point; a foe checker further back can reach it.
  const target = 25 - point;
  let any = false,
    direct = false,
    far = false;
  const note = (foePoint: number) => {
    const gap = foePoint - target;
    if (gap <= 0) return;
    any = true;
    if (gap <= 6) direct = true;
    else if (gap <= 12) far = true;
  };
  if (board.bar[foe] > 0) note(25);
  for (let p = 1; p <= 24; p++) if (countAt(board, foe, indexOf(foe, p)) > 0) note(p);
  return { any, direct, far };
}

/** Whether the two sides can still block or hit each other (some checker has a foe still to pass). */
export function inContact(board: Board, side: Side): boolean {
  const foe = other(side);
  if (board.bar[0] > 0 || board.bar[1] > 0) return true;
  let myFurthest = 0,
    foeFurthest = 0;
  for (let point = 1; point <= 24; point++) {
    if (countAt(board, side, indexOf(side, point)) > 0) myFurthest = point;
    if (countAt(board, foe, indexOf(foe, point)) > 0) foeFurthest = point;
  }
  // My furthest-back checker at point p sits on the foe's point 25 - p.
  return myFurthest + foeFurthest > 24;
}

/** How good a position is for a side: higher is better. Used to choose between legal plays. */
export function evaluate(board: Board, side: Side): number {
  const foe = other(side);
  const result = gameResult(board);
  if (result) return (result.winner === side ? 1 : -1) * (result.kind === "single" ? 10000 : result.kind === "gammon" ? 20000 : 30000);

  let score = (pipCount(board, foe) - pipCount(board, side)) * 1.0;
  // Once the two sides have passed each other it is only a race: get home, then get off.
  if (!inContact(board, side)) {
    let outside = 0;
    for (let point = 7; point <= 24; point++) outside += countAt(board, side, indexOf(side, point));
    return score + board.off[side] * 10 - outside * 2;
  }
  score += board.off[side] * 3;
  score -= board.bar[side] * 10;

  let homePoints = 0,
    run = 0,
    longestRun = 0;
  for (let point = 1; point <= 24; point++) {
    const mine = countAt(board, side, indexOf(side, point));
    if (mine >= 2) {
      score += 3;
      if (point <= 6) {
        score += 2.5;
        homePoints += 1;
      } else if (point === 7) score += 2;
      else if (point >= 19) score += 2;
      if (mine > 4) score -= mine - 4;
    }
    // Blocks in a row, counted across the home board and the outer board next to it.
    if (point <= 12) {
      run = mine >= 2 ? run + 1 : 0;
      longestRun = Math.max(longestRun, run);
    }
    if (mine === 1) {
      const danger = foeBehind(board, side, point);
      if (danger.any) {
        // Being hit costs the ground the checker has covered, so one near home is worth more care.
        const cost = 4 + (25 - point) * 0.35;
        score -= cost * (danger.direct ? 1.8 : danger.far ? 1.0 : 0.4);
      }
    }
  }
  if (longestRun >= 2) score += longestRun * longestRun * 1.2;
  // A foe on the bar is worth more the more of the home board is closed to it.
  score += board.bar[foe] * (8 + homePoints * 1.5);
  return score;
}

function boardKey(board: Board): string {
  return `${board.points.join(",")}|${board.bar.join(",")}|${board.off.join(",")}`;
}

/** The computer's play for a roll: the legal sequence whose final position scores best for it. */
export function chooseMoves(board: Board, side: Side, dice: readonly number[]): Move[] {
  let best: Move[] = [],
    bestScore = -Infinity;
  const seen = new Set<string>();
  for (const sequence of legalSequences(board, side, dice)) {
    const after = applyMoves(board, side, sequence);
    const key = boardKey(after);
    if (seen.has(key)) continue;
    seen.add(key);
    const score = evaluate(after, side);
    if (score > bestScore) {
      bestScore = score;
      best = sequence;
    }
  }
  return best;
}
