"use client";

import { useCallback, useEffect, useMemo, useReducer, useRef, useState, type PointerEvent as ReactPointerEvent } from "react";
import {
  HIDDEN_ROWS,
  PIECE_KINDS,
  WELL_ROWS,
  WELL_WIDTH,
  dropInterval,
  hardDrop,
  hold,
  landing,
  move,
  newGame,
  pieceSquares,
  previewSquares,
  rotate,
  softDrop,
  tick,
  type BlocksState,
  type PieceKind,
} from "@/lib/games/blocks";
import styles from "./Blocks.module.css";

/** This device's best score. */
const BEST_KEY = "longboard-games-blocks-best-v1";

type Action = "left" | "right" | "turn" | "turn-back" | "down" | "drop" | "hold" | "tick";
type GameAction = { type: Action } | { type: "new"; seed: number };

function reduce(state: BlocksState, action: GameAction): BlocksState {
  switch (action.type) {
    case "new":
      return newGame(action.seed);
    case "left":
      return move(state, -1);
    case "right":
      return move(state, 1);
    case "turn":
      return rotate(state, 1);
    case "turn-back":
      return rotate(state, -1);
    case "down":
      return softDrop(state);
    case "drop":
      return hardDrop(state);
    case "hold":
      return hold(state);
    case "tick":
      return tick(state);
  }
}

function freshSeed(): number {
  const words = new Uint32Array(1);
  crypto.getRandomValues(words);
  return words[0];
}

function readBest(): number {
  try {
    const value = Number(window.localStorage.getItem(BEST_KEY));
    return Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  } catch {
    return 0;
  }
}

const KEYS: Record<string, Action> = {
  ArrowLeft: "left",
  ArrowRight: "right",
  ArrowUp: "turn",
  x: "turn",
  z: "turn-back",
  ArrowDown: "down",
  " ": "drop",
  c: "hold",
};
/** Keys that act once per press, however long they are held. */
const ONCE = new Set<Action>(["turn", "turn-back", "drop", "hold"]);

function Preview({ kind, label }: { kind: PieceKind | null; label: string }) {
  const squares = kind ? previewSquares(kind) : [];
  return (
    <div className={styles.preview} role="img" aria-label={kind ? `${label}: the ${kind} piece` : `${label}: empty`} data-piece={kind ?? ""}>
      {squares.map(({ x, y }) => (
        <span key={`${x}-${y}`} className={styles.square} data-k={kind} style={{ gridColumn: x + 1, gridRow: y + 1 }} />
      ))}
    </div>
  );
}

export default function BlocksGame() {
  // The first game is dealt from a fixed seed so the server's page and the browser's agree; each
  // game the member starts is dealt from fresh random numbers.
  const [game, dispatch] = useReducer(reduce, 1, newGame);
  const [started, setStarted] = useState(false);
  const [paused, setPaused] = useState(false);
  /** The best score this device had before the game being played. */
  const [earlier, setEarlier] = useState(0);
  const running = started && !paused && !game.over;
  // Best is worked out as the page is drawn, from the same score it shows, so the two never disagree.
  const best = started ? Math.max(earlier, game.score) : earlier;

  useEffect(() => setEarlier(readBest()), []);

  // A new best is saved as soon as it is reached, so closing the page mid-game does not lose it.
  useEffect(() => {
    if (!started || game.score <= earlier) return;
    try {
      if (game.score > readBest()) window.localStorage.setItem(BEST_KEY, String(game.score));
    } catch {
      // Private browsing: the best score simply is not kept.
    }
  }, [started, game.score, earlier]);

  const start = useCallback(() => {
    // The game just played (if any) now counts as an earlier one.
    setEarlier((value) => Math.max(value, readBest()));
    dispatch({ type: "new", seed: freshSeed() });
    setStarted(true);
    setPaused(false);
  }, []);

  const act = useCallback(
    (action: Action) => {
      if (running) dispatch({ type: action });
    },
    [running],
  );

  // Gravity. The loop runs only while a game is being played; it stops when the game is paused,
  // over, or the tab is hidden (which also pauses the game, so nothing falls while nobody looks).
  const level = game.level;
  useEffect(() => {
    if (!running) return;
    let frame = 0,
      last = performance.now(),
      owed = 0;
    const interval = dropInterval(level);
    const loop = (now: number) => {
      // A long gap (a stalled tab) counts as one frame, never a burst of falls.
      owed += Math.min(now - last, 100);
      last = now;
      while (owed >= interval) {
        owed -= interval;
        dispatch({ type: "tick" });
      }
      frame = requestAnimationFrame(loop);
    };
    frame = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(frame);
  }, [running, level]);

  useEffect(() => {
    const onHide = () => {
      if (document.hidden) setPaused(true);
    };
    document.addEventListener("visibilitychange", onHide);
    return () => document.removeEventListener("visibilitychange", onHide);
  }, []);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.metaKey || event.ctrlKey || event.altKey) return;
      const target = event.target as HTMLElement | null;
      // Space and Enter on a focused button press that button.
      if (target?.closest("button, a, input, textarea, select") && (event.key === " " || event.key === "Enter")) return;
      const key = event.key.length === 1 ? event.key.toLowerCase() : event.key;
      // A key is taken from the page only when the game uses it: before Play, when paused and
      // after the game is over, the arrows and Space scroll the page as they do anywhere.
      if (key === "p" || key === "Escape") {
        if (!started || game.over) return;
        if (!event.repeat) setPaused((value) => !value);
        event.preventDefault();
        return;
      }
      if (key === "Enter" && (!started || game.over)) {
        start();
        event.preventDefault();
        return;
      }
      const action = KEYS[key];
      if (!action || !running) return;
      event.preventDefault();
      if (event.repeat && ONCE.has(action)) return;
      act(action);
    };
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [act, game.over, running, start, started]);

  // Touch on the well: drag sideways to move, drag down to push down, flick down to drop, tap to turn.
  const drag = useRef<{ id: number; x: number; y: number; startY: number; at: number; moved: boolean } | null>(null);
  const wellRef = useRef<HTMLDivElement | null>(null);
  const onPointerDown = (event: ReactPointerEvent<HTMLDivElement>) => {
    if (event.pointerType === "mouse" && event.button !== 0) return;
    // Not over the Play and Resume buttons: capturing the pointer there would swallow their click.
    if (!running || (event.target as HTMLElement).closest("button")) return;
    drag.current = { id: event.pointerId, x: event.clientX, y: event.clientY, startY: event.clientY, at: performance.now(), moved: false };
    event.currentTarget.setPointerCapture?.(event.pointerId);
  };
  const onPointerMove = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    const cell = (wellRef.current?.clientWidth ?? 280) / WELL_WIDTH;
    while (event.clientX - d.x >= cell) {
      d.x += cell;
      d.moved = true;
      act("right");
    }
    while (d.x - event.clientX >= cell) {
      d.x -= cell;
      d.moved = true;
      act("left");
    }
    while (event.clientY - d.y >= cell) {
      d.y += cell;
      d.moved = true;
      act("down");
    }
  };
  const onPointerUp = (event: ReactPointerEvent<HTMLDivElement>) => {
    const d = drag.current;
    if (!d || d.id !== event.pointerId) return;
    drag.current = null;
    const cell = (wellRef.current?.clientWidth ?? 280) / WELL_WIDTH;
    const elapsed = performance.now() - d.at;
    // A quick flick down, three squares or more: drop.
    if (event.clientY - d.startY >= cell * 3 && elapsed < 260) act("drop");
    else if (!d.moved && elapsed < 400) act("turn");
  };

  // What the well shows: settled squares, the outline where the piece would land, the piece itself.
  const cells = useMemo(() => {
    const shown: Array<{ kind: PieceKind | null; active: boolean; ghost: boolean }> = [];
    for (let y = HIDDEN_ROWS; y < HIDDEN_ROWS + WELL_ROWS; y++)
      for (let x = 0; x < WELL_WIDTH; x++) {
        const mark = game.well[y][x];
        shown.push({ kind: mark ? PIECE_KINDS[mark - 1] : null, active: false, ghost: false });
      }
    const put = (x: number, y: number, patch: { kind: PieceKind; active: boolean; ghost: boolean }) => {
      if (y >= HIDDEN_ROWS) shown[(y - HIDDEN_ROWS) * WELL_WIDTH + x] = patch;
    };
    const ghost = landing(game);
    if (game.active && ghost) {
      for (const { x, y } of pieceSquares(ghost)) put(x, y, { kind: game.active.kind, active: false, ghost: true });
      for (const { x, y } of pieceSquares(game.active)) put(x, y, { kind: game.active.kind, active: true, ghost: false });
    }
    return shown;
  }, [game]);

  const state = !started ? "ready" : game.over ? "over" : paused ? "paused" : "playing";
  const pad = (action: Action, label: string, glyph: string) => (
    <button type="button" className={styles.pad} data-blocks-pad={action} aria-label={label} disabled={!running} onClick={() => act(action)}>
      <span aria-hidden="true">{glyph}</span>
    </button>
  );

  return (
    <section className={styles.blocks} data-blocks data-blocks-state={state} aria-label="Blocks">
      <div className={styles.board}>
        <div
          ref={wellRef}
          className={styles.well}
          data-blocks-well
          role="img"
          aria-label={`The well. Score ${game.score}, level ${game.level}.`}
          onPointerDown={onPointerDown}
          onPointerMove={onPointerMove}
          onPointerUp={onPointerUp}
          onPointerCancel={() => (drag.current = null)}
        >
          {cells.map((cell, i) => (
            <span
              key={i}
              className={styles.square}
              data-x={i % WELL_WIDTH}
              data-y={Math.floor(i / WELL_WIDTH)}
              data-k={cell.kind ?? ""}
              data-active={cell.active || undefined}
              data-ghost={cell.ghost || undefined}
              data-filled={(!!cell.kind && !cell.ghost && !cell.active) || undefined}
            />
          ))}
          {state !== "playing" && (
            <div className={styles.cover} data-blocks-cover={state}>
              {state === "ready" && (
                <>
                  <p>Clear rows by filling them from wall to wall.</p>
                  <button type="button" className={styles.primary} data-blocks-start onClick={start}>
                    Play
                  </button>
                </>
              )}
              {state === "paused" && (
                <>
                  <p>Paused</p>
                  <button type="button" className={styles.primary} data-blocks-resume onClick={() => setPaused(false)}>
                    Resume
                  </button>
                </>
              )}
              {state === "over" && (
                <>
                  <p>
                    <strong>Game over</strong>
                    <span data-blocks-final>
                      {game.score.toLocaleString("en-US")} points{game.score > earlier ? ", your best yet" : ""}
                    </span>
                  </p>
                  <button type="button" className={styles.primary} data-blocks-start onClick={start}>
                    Play again
                  </button>
                </>
              )}
            </div>
          )}
        </div>

        <aside className={styles.side}>
          <dl className={styles.stats}>
            <div>
              <dt>Score</dt>
              <dd data-blocks-score>{game.score.toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt>Best</dt>
              <dd data-blocks-best>{best.toLocaleString("en-US")}</dd>
            </div>
            <div>
              <dt>Level</dt>
              <dd data-blocks-level>{game.level}</dd>
            </div>
            <div>
              <dt>Rows</dt>
              <dd data-blocks-lines>{game.lines}</dd>
            </div>
          </dl>
          <div className={styles.box}>
            <h2>Next</h2>
            <div className={styles.nextList} data-blocks-next={game.queue.slice(0, 3).join(",")}>
              {game.queue.slice(0, 3).map((kind, i) => (
                <Preview key={i} kind={started ? kind : null} label={i === 0 ? "Next" : "Then"} />
              ))}
            </div>
          </div>
          <div className={styles.box}>
            <h2>Hold</h2>
            <div data-blocks-hold={game.held ?? ""}>
              <Preview kind={game.held} label="Held" />
            </div>
          </div>
          <div className={styles.actions}>
            <button type="button" className={styles.secondary} data-blocks-pause disabled={!started || game.over} onClick={() => setPaused((value) => !value)}>
              {paused ? "Resume" : "Pause"}
            </button>
            <button type="button" className={styles.secondary} data-blocks-new disabled={!started} onClick={start}>
              New game
            </button>
          </div>
        </aside>
      </div>

      <div className={styles.pads} data-blocks-pads>
        {pad("left", "Move left", "\u2190")}
        {pad("right", "Move right", "\u2192")}
        {pad("turn", "Turn", "\u21bb")}
        {pad("down", "Push down", "\u2193")}
        {pad("drop", "Drop", "\u2913")}
        {pad("hold", "Hold", "H")}
      </div>

      <p className={styles.help} data-blocks-help>
        <span className={styles.helpKeys}>Arrow keys move and turn. Space drops. C holds a piece for later. P pauses.</span>
        <span className={styles.helpTouch}>Drag in the well to move, tap to turn, flick down to drop.</span>
      </p>
    </section>
  );
}
