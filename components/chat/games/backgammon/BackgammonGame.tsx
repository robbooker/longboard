"use client";

import { useEffect, useMemo, useReducer, useState } from "react";
import {
  CHECKERS,
  applyMove,
  chooseMoves,
  countAt,
  diceToPlay,
  gameResult,
  legalNextMoves,
  openingRoll,
  pipCount,
  rollDie,
  startingBoard,
  type Board,
  type Move,
  type Result,
  type Side,
} from "@/lib/games/backgammon";
import { encodeSavedGame, parseSavedGame, type SavedGame } from "@/lib/games/backgammonSave";
import styles from "./Backgammon.module.css";

/** This device's tally of finished games against the computer. */
const RECORD_KEY = "longboard-games-backgammon-record-v1";
type Tally = { wins: number; losses: number };
/** This device's game in progress, so a reload picks it up where it was. */
const SAVE_KEY = "longboard-games-backgammon-game-v1";

const YOU: Side = 0;
const CPU: Side = 1;
/** How long the computer waits before rolling, between its moves, and before handing over (ms). */
const CPU_PAUSE = 650;

type Phase = "start" | "roll" | "move" | "cpu" | "over";
type Spot = number | "bar";

type Game = {
  board: Board;
  phase: Phase;
  /** The roll on the table (two numbers), and whose it is. */
  dice: [number, number] | null;
  diceSide: Side;
  /** Dice not yet played this turn (four for a double). */
  left: number[];
  /** The member's moves so far this turn, for Undo: the position and dice before each. */
  undo: Array<{ board: Board; left: number[] }>;
  selected: Spot | null;
  /** The computer's moves still to be shown, and the ones it has made this turn. */
  plan: Move[] | null;
  cpuPlayed: Move[];
  opening: [number, number] | null;
  result: Result | null;
};

type Act =
  | { type: "new" }
  | { type: "restore"; saved: SavedGame }
  | { type: "opening"; dice: [number, number]; first: Side }
  | { type: "roll"; dice: [number, number] }
  | { type: "select"; spot: Spot | null }
  | { type: "play"; move: Move }
  | { type: "undo" }
  | { type: "done" }
  | { type: "cpu-roll"; dice: [number, number] }
  | { type: "cpu-plan" }
  | { type: "cpu-step" }
  | { type: "cpu-done" };

function fresh(): Game {
  return { board: startingBoard(), phase: "start", dice: null, diceSide: YOU, left: [], undo: [], selected: null, plan: null, cpuPlayed: [], opening: null, result: null };
}

function without(dice: number[], die: number): number[] {
  const i = dice.indexOf(die);
  return [...dice.slice(0, i), ...dice.slice(i + 1)];
}

/** The game after a turn ends: over, or the other side's turn. */
function handOver(game: Game, to: Side): Game {
  const result = gameResult(game.board);
  if (result) return { ...game, phase: "over", result, left: [], undo: [], selected: null, plan: null };
  return to === CPU
    ? { ...game, phase: "cpu", dice: null, diceSide: CPU, left: [], undo: [], selected: null, plan: null, cpuPlayed: [], opening: null }
    : { ...game, phase: "roll", left: [], undo: [], selected: null, plan: null, opening: null };
}

function reduce(game: Game, act: Act): Game {
  switch (act.type) {
    case "new":
      return fresh();
    case "restore":
      // Only into a game not yet begun, and only a position the rules allow (checked when read).
      if (game.phase !== "start") return game;
      // Before the member's roll the table is shown clear (the computer's last roll is not kept).
      return { ...fresh(), board: act.saved.board, phase: act.saved.phase, dice: act.saved.phase === "roll" ? null : act.saved.dice, diceSide: act.saved.diceSide, left: act.saved.left };
    case "opening": {
      if (game.phase !== "start") return game;
      const base = { ...game, dice: act.dice, diceSide: act.first, left: diceToPlay(act.dice[0], act.dice[1]), opening: act.dice };
      return act.first === YOU ? { ...base, phase: "move" } : { ...base, phase: "cpu", plan: null, cpuPlayed: [] };
    }
    case "roll":
      if (game.phase !== "roll") return game;
      return { ...game, phase: "move", dice: act.dice, diceSide: YOU, left: diceToPlay(act.dice[0], act.dice[1]), undo: [], selected: null, cpuPlayed: [] };
    case "select":
      return game.phase === "move" ? { ...game, selected: act.spot } : game;
    case "play": {
      if (game.phase !== "move") return game;
      // Only a move the rules allow right now is ever played.
      const legal = legalNextMoves(game.board, YOU, game.left).find((m) => m.from === act.move.from && m.to === act.move.to && m.die === act.move.die);
      if (!legal) return game;
      const board = applyMove(game.board, YOU, legal);
      // Bearing off the last checker ends the game there and then.
      if (gameResult(board)) return handOver({ ...game, board }, CPU);
      return { ...game, board, left: without(game.left, legal.die), undo: [...game.undo, { board: game.board, left: game.left }], selected: null };
    }
    case "undo": {
      if (game.phase !== "move" || !game.undo.length) return game;
      const last = game.undo[game.undo.length - 1];
      return { ...game, board: last.board, left: last.left, undo: game.undo.slice(0, -1), selected: null };
    }
    case "done":
      // The turn ends only when nothing more can be played.
      if (game.phase !== "move" || legalNextMoves(game.board, YOU, game.left).length) return game;
      return handOver(game, CPU);
    case "cpu-roll":
      if (game.phase !== "cpu" || game.dice) return game;
      return { ...game, dice: act.dice, diceSide: CPU, left: diceToPlay(act.dice[0], act.dice[1]) };
    case "cpu-plan":
      if (game.phase !== "cpu" || !game.dice || game.plan) return game;
      return { ...game, plan: chooseMoves(game.board, CPU, game.left) };
    case "cpu-step": {
      if (game.phase !== "cpu" || !game.plan?.length) return game;
      const [move, ...rest] = game.plan;
      const board = applyMove(game.board, CPU, move);
      if (gameResult(board)) return handOver({ ...game, board, cpuPlayed: [...game.cpuPlayed, move] }, YOU);
      return { ...game, board, left: without(game.left, move.die), plan: rest, cpuPlayed: [...game.cpuPlayed, move] };
    }
    case "cpu-done":
      if (game.phase !== "cpu" || !game.plan || game.plan.length) return game;
      return handOver(game, YOU);
  }
}

function readTally(): Tally {
  try {
    const value = JSON.parse(window.localStorage.getItem(RECORD_KEY) ?? "null") as Partial<Tally> | null;
    const count = (n: unknown) => (typeof n === "number" && Number.isFinite(n) && n > 0 ? Math.floor(n) : 0);
    return { wins: count(value?.wins), losses: count(value?.losses) };
  } catch {
    return { wins: 0, losses: 0 };
  }
}

/** A point's number as the member counts them (24 down to 1), for the labels and the move notes. */
const label = (spot: number | "bar" | "off") => (spot === "bar" ? "bar" : spot === "off" ? "off" : String(spot + 1));

const PIPS: Record<number, number[]> = { 1: [4], 2: [0, 8], 3: [0, 4, 8], 4: [0, 2, 6, 8], 5: [0, 2, 4, 6, 8], 6: [0, 2, 3, 5, 6, 8] };

function Die({ value, spent }: { value: number; spent: boolean }) {
  return (
    <span className={styles.die} data-die={value} data-spent={spent || undefined} role="img" aria-label={`A ${value}${spent ? ", played" : ""}`}>
      {Array.from({ length: 9 }, (_, i) => (
        <span key={i} data-on={PIPS[value].includes(i) || undefined} />
      ))}
    </span>
  );
}

const WIN_WORDS: Record<Result["kind"], string> = { single: "", gammon: " a gammon", backgammon: " a backgammon" };

// The board as it is drawn: the member's 13 to 24 along the top (left to right), 12 down to 1 along
// the bottom, the bar between the two halves, and the borne-off checkers in a tray on the right.
const TOP = [12, 13, 14, 15, 16, 17, 18, 19, 20, 21, 22, 23];
const BOTTOM = [11, 10, 9, 8, 7, 6, 5, 4, 3, 2, 1, 0];

export default function BackgammonGame() {
  const [game, dispatch] = useReducer(reduce, null, fresh);
  const [tally, setTally] = useState<Tally>({ wins: 0, losses: 0 });
  useEffect(() => setTally(readTally()), []);

  // A game in progress is kept on this device and picked up again after a reload. What is read
  // back is checked against the rules first; anything else is dropped and a new game starts.
  const [loaded, setLoaded] = useState(false);
  useEffect(() => {
    try {
      const saved = parseSavedGame(window.localStorage.getItem(SAVE_KEY));
      if (saved) dispatch({ type: "restore", saved });
      else window.localStorage.removeItem(SAVE_KEY);
    } catch {
      // Private browsing: nothing is kept.
    }
    setLoaded(true);
  }, []);
  useEffect(() => {
    if (!loaded) return;
    try {
      if (game.phase === "roll" || game.phase === "move" || game.phase === "cpu") window.localStorage.setItem(SAVE_KEY, encodeSavedGame({ board: game.board, phase: game.phase, dice: game.dice, diceSide: game.diceSide, left: game.left }));
      else window.localStorage.removeItem(SAVE_KEY);
    } catch {
      // Private browsing: nothing is kept.
    }
  }, [loaded, game.board, game.phase, game.dice, game.diceSide, game.left]);

  // A finished game is added to this device's tally, once.
  const result = game.result;
  useEffect(() => {
    if (!result) return;
    const before = readTally();
    const after = result.winner === YOU ? { ...before, wins: before.wins + 1 } : { ...before, losses: before.losses + 1 };
    setTally(after);
    try {
      window.localStorage.setItem(RECORD_KEY, JSON.stringify(after));
    } catch {
      // Private browsing: the tally simply is not kept.
    }
  }, [result]);

  // The computer's turn, one step at a time so each can be seen: roll, think, move, move, hand over.
  useEffect(() => {
    if (game.phase !== "cpu") return;
    const step = (): Act => {
      if (!game.dice) return { type: "cpu-roll", dice: [rollDie(), rollDie()] };
      if (!game.plan) return { type: "cpu-plan" };
      return game.plan.length ? { type: "cpu-step" } : { type: "cpu-done" };
    };
    // Thinking takes no time worth showing; everything else waits a beat.
    const timer = window.setTimeout(() => dispatch(step()), game.dice && !game.plan ? 0 : CPU_PAUSE);
    return () => window.clearTimeout(timer);
  }, [game.phase, game.dice, game.plan, game.cpuPlayed.length]);

  const myMove = game.phase === "move";
  const legal = useMemo(() => (myMove ? legalNextMoves(game.board, YOU, game.left) : []), [myMove, game.board, game.left]);
  const movable = useMemo(() => new Set<Spot>(legal.map((m) => m.from)), [legal]);
  // A checker on the bar has to come in first, so it is picked up without being asked.
  const selected: Spot | null = game.selected ?? (movable.has("bar") ? "bar" : null);
  const targets = useMemo(() => legal.filter((m) => m.from === selected), [legal, selected]);
  const canFinish = myMove && legal.length === 0;

  /** The move to a target from the selected checker. Two dice can both bear a checker off: the exact one, else the bigger. */
  const moveTo = (to: number | "off"): Move | null => {
    const options = targets.filter((m) => m.to === to);
    if (options.length < 2 || selected === "bar" || selected === null) return options[0] ?? null;
    const exact = options.find((m) => m.die === (selected as number) + 1);
    return exact ?? options.reduce((a, b) => (b.die > a.die ? b : a));
  };

  const press = (spot: number) => {
    if (!myMove) return;
    const move = selected !== null ? moveTo(spot) : null;
    if (move) dispatch({ type: "play", move });
    else if (movable.has(spot)) dispatch({ type: "select", spot: selected === spot ? null : spot });
    else dispatch({ type: "select", spot: null });
  };

  const start = () => {
    const opening = openingRoll();
    dispatch({ type: "opening", dice: opening.dice, first: opening.first });
  };

  const status = ((): string => {
    switch (game.phase) {
      case "start":
        return "Each side rolls one die. The higher number goes first and plays both.";
      case "roll":
        return game.cpuPlayed.length ? `The computer played ${game.cpuPlayed.map((m) => `${label(m.from)} to ${label(m.to)}${m.hit ? " (hit)" : ""}`).join(", ")}. Your roll.` : game.dice && game.diceSide === CPU ? "The computer had no move. Your roll." : "Your roll.";
      case "move":
        if (canFinish) return game.undo.length ? "That is your turn. Press Done, or Undo to change it." : "No move can be played with this roll. Press Done to pass.";
        if (selected === "bar") return "Your checker on the bar comes in first. Tap where it goes.";
        if (selected !== null) return "Now tap where it goes.";
        return game.opening && !game.undo.length ? `You rolled ${game.opening[0]}, the computer ${game.opening[1]}: you start. Tap a checker to move it.` : "Tap a checker to move it.";
      case "cpu":
        if (!game.dice) return "The computer is rolling.";
        return game.opening && !game.cpuPlayed.length ? `You rolled ${game.opening[0]}, the computer ${game.opening[1]}: the computer starts.` : "The computer is moving.";
      case "over":
        return game.result!.winner === YOU ? `You win${WIN_WORDS[game.result!.kind]}.` : `The computer wins${WIN_WORDS[game.result!.kind]}.`;
    }
  })();

  // Which dice are already played, for the roll on the table.
  const spent = ((): boolean[] => {
    if (!game.dice) return [];
    const [a, b] = game.dice;
    if (a === b) return [game.left.length < 2, game.left.length < 1];
    return [!game.left.includes(a), !game.left.includes(b)];
  })();

  const point = (index: number, row: "top" | "bottom") => {
    const mine = countAt(game.board, YOU, index),
      theirs = countAt(game.board, CPU, index);
    const count = mine || theirs;
    const owner = mine ? "you" : theirs ? "cpu" : "";
    const target = selected !== null && targets.some((m) => m.to === index);
    const shown = Math.min(count, 5);
    const name = `Point ${index + 1}: ${count ? `${count} ${mine ? "of yours" : "of the computer's"}` : "empty"}${target ? ", a place to move to" : movable.has(index) ? ", can move" : ""}`;
    return (
      <button
        key={index}
        type="button"
        className={styles.point}
        data-row={row}
        data-shade={index % 2 ? "a" : "b"}
        data-point={index + 1}
        data-owner={owner}
        data-count={count}
        data-movable={(myMove && movable.has(index)) || undefined}
        data-selected={selected === index || undefined}
        data-target={target || undefined}
        aria-label={name}
        onClick={() => press(index)}
      >
        <span className={styles.number} aria-hidden="true">
          {index + 1}
        </span>
        <span className={styles.stack} aria-hidden="true">
          {Array.from({ length: shown }, (_, i) => (
            <span key={i} className={styles.checker} data-owner={owner}>
              {i === shown - 1 && count > 5 ? count : ""}
            </span>
          ))}
        </span>
      </button>
    );
  };

  const barCheckers = (side: Side) => {
    const count = game.board.bar[side];
    return (
      <span className={styles.stack} aria-hidden="true">
        {Array.from({ length: Math.min(count, 4) }, (_, i) => (
          <span key={i} className={styles.checker} data-owner={side === YOU ? "you" : "cpu"}>
            {i === Math.min(count, 4) - 1 && count > 4 ? count : ""}
          </span>
        ))}
      </span>
    );
  };

  const offTarget = selected !== null && targets.some((m) => m.to === "off");

  return (
    <section className={styles.backgammon} data-bg data-bg-ready={loaded || undefined} data-bg-phase={game.phase} data-bg-turn={game.phase === "cpu" ? "cpu" : game.phase === "roll" || game.phase === "move" ? "you" : ""} aria-label="Backgammon">
      <div className={styles.scoreline}>
        <span data-bg-pips="cpu">
          <i className={styles.checker} data-owner="cpu" aria-hidden="true" /> Computer: {pipCount(game.board, CPU)} to go
        </span>
        <span data-bg-pips="you">
          <i className={styles.checker} data-owner="you" aria-hidden="true" /> You: {pipCount(game.board, YOU)} to go
        </span>
        <span data-bg-tally>
          Won {tally.wins}, lost {tally.losses}
        </span>
      </div>

      <div className={styles.board} data-bg-board>
        <div className={styles.half} data-row="top">
          {TOP.slice(0, 6).map((i) => point(i, "top"))}
          <div className={styles.bar} data-row="top" data-bg-bar="cpu" data-count={game.board.bar[CPU]} role="img" aria-label={`The bar: ${game.board.bar[CPU]} of the computer's`}>
            {barCheckers(CPU)}
          </div>
          {TOP.slice(6).map((i) => point(i, "top"))}
          <div className={styles.tray} data-row="top" data-bg-off="cpu" data-count={game.board.off[CPU]} role="img" aria-label={`Computer: ${game.board.off[CPU]} of ${CHECKERS} off`}>
            <span>{game.board.off[CPU]}</span>
            <small>off</small>
          </div>
        </div>
        <div className={styles.half} data-row="bottom">
          {BOTTOM.slice(0, 6).map((i) => point(i, "bottom"))}
          <button
            type="button"
            className={styles.bar}
            data-row="bottom"
            data-bg-bar="you"
            data-count={game.board.bar[YOU]}
            data-movable={(myMove && movable.has("bar")) || undefined}
            data-selected={selected === "bar" || undefined}
            disabled={!(myMove && movable.has("bar"))}
            aria-label={`The bar: ${game.board.bar[YOU]} of yours${myMove && movable.has("bar") ? ", must come in first" : ""}`}
            onClick={() => dispatch({ type: "select", spot: "bar" })}
          >
            {barCheckers(YOU)}
          </button>
          {BOTTOM.slice(6).map((i) => point(i, "bottom"))}
          <button
            type="button"
            className={styles.tray}
            data-row="bottom"
            data-bg-off="you"
            data-count={game.board.off[YOU]}
            data-target={offTarget || undefined}
            disabled={!offTarget}
            aria-label={`You: ${game.board.off[YOU]} of ${CHECKERS} off${offTarget ? ", bear off here" : ""}`}
            onClick={() => {
              const move = moveTo("off");
              if (move) dispatch({ type: "play", move });
            }}
          >
            <span>{game.board.off[YOU]}</span>
            <small>off</small>
          </button>
        </div>
      </div>

      <div className={styles.table}>
        <div className={styles.roll} data-bg-dice={game.dice ? game.dice.join(",") : ""} data-bg-dice-side={game.dice ? (game.diceSide === YOU ? "you" : "cpu") : ""}>
          {game.dice ? (
            <>
              <span className={styles.rollWho}>{game.diceSide === YOU ? "Your roll" : "Computer's roll"}</span>
              <Die value={game.dice[0]} spent={spent[0]} />
              <Die value={game.dice[1]} spent={spent[1]} />
              {game.dice[0] === game.dice[1] && <span className={styles.rollWho}>Doubles: played four times</span>}
            </>
          ) : (
            <span className={styles.rollWho}>No roll yet</span>
          )}
        </div>
        <div className={styles.buttons}>
          {game.phase === "start" && (
            <button type="button" className={styles.primary} data-bg-start onClick={start}>
              Roll to start
            </button>
          )}
          {game.phase === "roll" && (
            <button type="button" className={styles.primary} data-bg-roll onClick={() => dispatch({ type: "roll", dice: [rollDie(), rollDie()] })}>
              Roll
            </button>
          )}
          {game.phase === "move" && (
            <>
              <button type="button" className={styles.secondary} data-bg-undo disabled={!game.undo.length} onClick={() => dispatch({ type: "undo" })}>
                Undo
              </button>
              <button type="button" className={styles.primary} data-bg-done disabled={!canFinish} onClick={() => dispatch({ type: "done" })}>
                Done
              </button>
            </>
          )}
          {game.phase === "over" && (
            <button type="button" className={styles.primary} data-bg-new onClick={() => dispatch({ type: "new" })}>
              Play again
            </button>
          )}
        </div>
      </div>

      <p className={styles.status} role="status" data-bg-status>
        {status}
      </p>

      <p className={styles.rules}>
        You play the light checkers, from the 24 point around to the 1 point, then off. Every die that can be played must be. No doubling cube.
        {game.phase !== "start" && game.phase !== "over" && (
          <>
            {" "}
            <button type="button" className={styles.link} data-bg-restart onClick={() => dispatch({ type: "new" })}>
              Start over
            </button>
          </>
        )}
      </p>
    </section>
  );
}
