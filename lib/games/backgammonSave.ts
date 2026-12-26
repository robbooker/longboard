// A Backgammon game in progress, as it is kept on the device so a reload does not lose it
// (components/chat/games/backgammon/). Reading it back trusts nothing: the saved text is checked
// against the rules (lib/games/backgammon.ts) and anything that is not a position the game could
// be in is thrown away, so a damaged or hand-edited save starts a new game instead.
// No browser here: the page passes the text in and out.

import { CHECKERS, diceToPlay, gameResult, type Board, type Side } from "@/lib/games/backgammon";

/** Whose turn it is and what they are doing. A finished game and one not yet begun are not saved. */
export type SavedPhase = "roll" | "move" | "cpu";

export type SavedGame = {
  board: Board;
  phase: SavedPhase;
  /** The roll on the table, and whose it is. */
  dice: [number, number] | null;
  diceSide: Side;
  /** Dice not yet played this turn. */
  left: number[];
};

const VERSION = 1;

const isCount = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n <= CHECKERS;
const isDie = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 1 && n <= 6;

/** A board the game could show: 24 points, whole numbers, and exactly fifteen checkers a side. */
export function isValidBoard(value: unknown): value is Board {
  const board = value as Board | null;
  if (!board || typeof board !== "object") return false;
  if (!Array.isArray(board.points) || board.points.length !== 24) return false;
  if (!board.points.every((n) => typeof n === "number" && Number.isInteger(n) && Math.abs(n) <= CHECKERS)) return false;
  for (const pair of [board.bar, board.off]) if (!Array.isArray(pair) || pair.length !== 2 || !pair.every(isCount)) return false;
  const mine = board.points.reduce((sum, n) => sum + Math.max(n, 0), 0) + board.bar[0] + board.off[0];
  const theirs = board.points.reduce((sum, n) => sum + Math.max(-n, 0), 0) + board.bar[1] + board.off[1];
  return mine === CHECKERS && theirs === CHECKERS;
}

/** The dice still in hand are some of the dice the roll gave (all four for a double, down to none). */
function leftFitsRoll(dice: [number, number], left: unknown): left is number[] {
  if (!Array.isArray(left) || !left.every(isDie)) return false;
  const pool = diceToPlay(dice[0], dice[1]);
  for (const die of left) {
    const i = pool.indexOf(die);
    if (i < 0) return false;
    pool.splice(i, 1);
  }
  return true;
}

/** The game if it is one that could really be in progress, else null. */
export function checkSavedGame(value: unknown): SavedGame | null {
  const game = value as SavedGame | null;
  if (!game || typeof game !== "object") return null;
  if (!isValidBoard(game.board)) return null;
  // A finished game is not a game in progress.
  if (gameResult(game.board)) return null;
  if (game.diceSide !== 0 && game.diceSide !== 1) return null;
  const dice = game.dice;
  if (dice !== null && !(Array.isArray(dice) && dice.length === 2 && dice.every(isDie))) return null;
  const board: Board = { points: [...game.board.points], bar: [game.board.bar[0], game.board.bar[1]], off: [game.board.off[0], game.board.off[1]] };
  switch (game.phase) {
    case "roll":
      // The member is about to roll: nothing in hand. (The computer's last roll may still be on the table.)
      if (dice !== null && game.diceSide !== 1) return null;
      return { board, phase: "roll", dice: dice ? [dice[0], dice[1]] : null, diceSide: 1, left: [] };
    case "move":
      // The member is playing a roll of their own.
      if (dice === null || game.diceSide !== 0 || !leftFitsRoll(dice, game.left)) return null;
      return { board, phase: "move", dice: [dice[0], dice[1]], diceSide: 0, left: [...game.left] };
    case "cpu":
      // The computer has yet to roll, or is part-way through a roll of its own.
      if (dice === null) return { board, phase: "cpu", dice: null, diceSide: 1, left: [] };
      if (game.diceSide !== 1 || !leftFitsRoll(dice, game.left)) return null;
      return { board, phase: "cpu", dice: [dice[0], dice[1]], diceSide: 1, left: [...game.left] };
    default:
      return null;
  }
}

/** The text to keep for a game in progress. */
export function encodeSavedGame(game: SavedGame): string {
  return JSON.stringify({ v: VERSION, board: game.board, phase: game.phase, dice: game.dice, diceSide: game.diceSide, left: game.left });
}

/** A saved game read back, or null when the text is missing, damaged, or not a legal position. */
export function parseSavedGame(text: string | null | undefined): SavedGame | null {
  if (!text) return null;
  try {
    const value = JSON.parse(text) as { v?: unknown } | null;
    if (!value || typeof value !== "object" || value.v !== VERSION) return null;
    return checkSavedGame(value);
  } catch {
    return null;
  }
}
