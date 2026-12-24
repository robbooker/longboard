import { describe, expect, it } from "vitest";
import {
  HIDDEN_ROWS,
  PIECE_KINDS,
  QUEUE_LENGTH,
  WELL_HEIGHT,
  WELL_WIDTH,
  clearFullRows,
  dropInterval,
  emptyWell,
  fits,
  hardDrop,
  hold,
  isResting,
  landing,
  levelForLines,
  move,
  newGame,
  pieceSquares,
  previewSquares,
  rotate,
  shuffledBag,
  softDrop,
  tick,
  type ActivePiece,
  type BlocksState,
  type PieceKind,
} from "@/lib/games/blocks";

/** A game with a chosen falling piece and an empty (or given) well. */
function gameWith(kind: PieceKind, patch: Partial<BlocksState> = {}): BlocksState {
  const base = newGame(1);
  return { ...base, well: emptyWell(), active: { kind, facing: 0, x: 3, y: 0 }, ...patch };
}
const xs = (piece: ActivePiece) => pieceSquares(piece).map((s) => s.x);
const ys = (piece: ActivePiece) => pieceSquares(piece).map((s) => s.y);
/** A well whose bottom `rows` rows are full except the columns in `gaps`. */
function wellWithRows(rows: number, gaps: number[]): number[][] {
  const well = emptyWell();
  for (let r = 0; r < rows; r++) for (let x = 0; x < WELL_WIDTH; x++) if (!gaps.includes(x)) well[WELL_HEIGHT - 1 - r][x] = 1;
  return well;
}

describe("the pieces", () => {
  it("are seven shapes of four squares each, in all four facings", () => {
    expect(PIECE_KINDS).toHaveLength(7);
    for (const kind of PIECE_KINDS) {
      for (let facing = 0; facing < 4; facing++) {
        const squares = pieceSquares({ kind, facing, x: 0, y: 0 });
        expect(squares, `${kind} ${facing}`).toHaveLength(4);
        expect(new Set(squares.map((s) => `${s.x},${s.y}`)).size).toBe(4);
      }
      const preview = previewSquares(kind);
      expect(Math.min(...preview.map((s) => s.x))).toBe(0);
      expect(Math.min(...preview.map((s) => s.y))).toBe(0);
    }
  });

  it("no two kinds are the same shape", () => {
    const shape = (kind: PieceKind) => previewSquares(kind).map((s) => `${s.x},${s.y}`).sort().join(" ");
    expect(new Set(PIECE_KINDS.map(shape)).size).toBe(7);
  });
});

describe("the seeded bag", () => {
  it("deals every piece once per bag", () => {
    let rng = 42;
    for (let i = 0; i < 20; i++) {
      const next = shuffledBag(rng);
      expect([...next.bag].sort()).toEqual([...PIECE_KINDS].sort());
      rng = next.rng;
    }
  });

  it("gives the same pieces for the same seed and different ones for another", () => {
    const deal = (seed: number) => {
      let state = newGame(seed);
      const kinds: string[] = [];
      for (let i = 0; i < 21; i++) {
        kinds.push(state.active!.kind);
        state = { ...hardDrop(state), well: emptyWell(), over: false };
        if (!state.active) break;
      }
      return kinds;
    };
    expect(deal(7)).toEqual(deal(7));
    expect(deal(7)).not.toEqual(deal(8));
    // The first 21 pieces are three whole bags.
    const dealt = deal(7);
    for (let bag = 0; bag < 3; bag++) expect(dealt.slice(bag * 7, bag * 7 + 7).sort()).toEqual([...PIECE_KINDS].sort());
  });

  it("always keeps the upcoming pieces ready", () => {
    let state = newGame(3);
    for (let i = 0; i < 30; i++) {
      expect(state.queue.length).toBeGreaterThanOrEqual(QUEUE_LENGTH);
      state = { ...hardDrop(state), well: emptyWell(), over: false };
    }
  });
});

describe("a new game", () => {
  it("starts empty at level 1 with a piece in view at the top of the well", () => {
    const state = newGame(5);
    expect(state.well).toHaveLength(WELL_HEIGHT);
    expect(state.well.every((row) => row.length === WELL_WIDTH && row.every((c) => c === 0))).toBe(true);
    expect(state).toMatchObject({ score: 0, lines: 0, level: 1, over: false, held: null, canHold: true });
    expect(Math.min(...ys(state.active!))).toBe(HIDDEN_ROWS);
    // Every kind appears with its top squares in the first visible row, centred.
    for (let seed = 1; seed < 40; seed++) {
      const piece = newGame(seed).active!;
      expect(Math.min(...ys(piece)), piece.kind).toBe(HIDDEN_ROWS);
      expect(Math.min(...xs(piece))).toBeGreaterThanOrEqual(3);
      expect(Math.max(...xs(piece))).toBeLessThanOrEqual(6);
    }
  });
});

describe("moving", () => {
  it("moves one square left and right", () => {
    const state = gameWith("tee");
    expect(move(state, -1).active!.x).toBe(2);
    expect(move(state, 1).active!.x).toBe(4);
  });

  it("stops at the walls", () => {
    let state = gameWith("tee");
    for (let i = 0; i < 20; i++) state = move(state, -1);
    expect(Math.min(...xs(state.active!))).toBe(0);
    for (let i = 0; i < 20; i++) state = move(state, 1);
    expect(Math.max(...xs(state.active!))).toBe(WELL_WIDTH - 1);
  });

  it("stops at a filled square", () => {
    const well = emptyWell();
    well[1][2] = 1;
    const state = gameWith("tee", { well });
    expect(move(state, -1)).toBe(state);
  });

  it("does nothing once the game is over", () => {
    const state = { ...gameWith("tee"), over: true };
    expect(move(state, 1)).toBe(state);
    expect(rotate(state, 1)).toBe(state);
    expect(tick(state)).toBe(state);
    expect(hardDrop(state)).toBe(state);
    expect(softDrop(state)).toBe(state);
    expect(hold(state)).toBe(state);
  });
});

describe("turning", () => {
  it("four quarter turns bring a piece back", () => {
    for (const kind of PIECE_KINDS) {
      let state = gameWith(kind, { active: { kind, facing: 0, x: 3, y: 8 } });
      const before = pieceSquares(state.active!);
      for (let i = 0; i < 4; i++) state = rotate(state, 1);
      expect(pieceSquares(state.active!), kind).toEqual(before);
    }
  });

  it("clockwise then counter-clockwise is no change", () => {
    const state = gameWith("ell", { active: { kind: "ell", facing: 0, x: 3, y: 8 } });
    expect(pieceSquares(rotate(rotate(state, 1), -1).active!)).toEqual(pieceSquares(state.active!));
  });

  it("the square never changes", () => {
    const state = gameWith("square");
    expect(rotate(state, 1)).toBe(state);
  });

  it("is nudged off the left wall", () => {
    // A bar standing upright against the left wall has no room to lie flat without a nudge.
    let state = gameWith("bar", { active: { kind: "bar", facing: 1, x: 0, y: 8 } });
    for (let i = 0; i < 5; i++) state = move(state, -1);
    expect(Math.min(...xs(state.active!))).toBe(0);
    const turnedPiece = rotate(state, 1).active!;
    expect(turnedPiece.facing).toBe(2);
    expect(Math.min(...xs(turnedPiece))).toBeGreaterThanOrEqual(0);
    expect(new Set(ys(turnedPiece)).size).toBe(1);
  });

  it("is nudged off the right wall", () => {
    // An upright tee whose box hangs one column into the right wall.
    let state = gameWith("tee", { active: { kind: "tee", facing: 3, x: 3, y: 8 } });
    for (let i = 0; i < 10; i++) state = move(state, 1);
    expect(state.active!.x).toBe(WELL_WIDTH - 2);
    const after = rotate(state, 1).active!;
    expect(after.facing).toBe(0);
    expect(Math.max(...xs(after))).toBe(WELL_WIDTH - 1);
    expect(fits(state.well, after)).toBe(true);
  });

  it("is lifted off the floor when that is the only room", () => {
    let state = gameWith("bar", { active: { kind: "bar", facing: 0, x: 3, y: 8 } });
    state = { ...state, active: landing(state)! };
    const after = rotate(state, 1).active!;
    expect(after.facing).toBe(1);
    expect(Math.max(...ys(after))).toBe(WELL_HEIGHT - 1);
  });

  it("stays as it is when there is no room at all", () => {
    // An upright bar in a one-wide shaft.
    const well = emptyWell();
    for (let y = 0; y < WELL_HEIGHT; y++) for (let x = 0; x < WELL_WIDTH; x++) if (x !== 5) well[y][x] = 1;
    const state = gameWith("bar", { well, active: { kind: "bar", facing: 1, x: 3, y: 6 } });
    expect(xs(state.active!).every((x) => x === 5)).toBe(true);
    expect(rotate(state, 1)).toBe(state);
    expect(rotate(state, -1)).toBe(state);
  });
});

describe("falling and landing", () => {
  it("gravity moves the piece down one row", () => {
    const state = gameWith("tee");
    expect(tick(state).active!.y).toBe(1);
    expect(tick(state).score).toBe(0);
  });

  it("a soft drop moves down one row for one point and never sets the piece", () => {
    let state = gameWith("tee");
    state = softDrop(state);
    expect(state.active!.y).toBe(1);
    expect(state.score).toBe(1);
    state = { ...state, active: landing(state)! };
    expect(isResting(state)).toBe(true);
    expect(softDrop(state)).toBe(state);
  });

  it("gravity sets a resting piece and brings the next one", () => {
    let state = gameWith("square");
    const next = state.queue[0];
    state = { ...state, active: landing(state)! };
    const after = tick(state);
    expect(after.well[WELL_HEIGHT - 1].filter((c) => c !== 0)).toHaveLength(2);
    expect(after.well[WELL_HEIGHT - 2].filter((c) => c !== 0)).toHaveLength(2);
    expect(after.active!.kind).toBe(next);
    expect(after.queue[0]).toBe(state.queue[1]);
  });

  it("a hard drop lands on the floor, sets at once and pays two points a row", () => {
    const state = gameWith("square");
    const rows = landing(state)!.y - state.active!.y;
    expect(rows).toBe(WELL_HEIGHT - 2);
    const after = hardDrop(state);
    expect(after.score).toBe(rows * 2);
    expect(after.well.flat().filter((c) => c !== 0)).toHaveLength(4);
    expect(after.well[WELL_HEIGHT - 1][4]).toBe(PIECE_KINDS.indexOf("square") + 1);
  });

  it("a hard drop lands on top of what is already there", () => {
    const well = wellWithRows(3, [0]);
    const after = hardDrop(gameWith("square", { well }));
    expect(after.well[WELL_HEIGHT - 4][4]).not.toBe(0);
    expect(after.well[WELL_HEIGHT - 5][4]).not.toBe(0);
    expect(after.well[WELL_HEIGHT - 6][4]).toBe(0);
  });
});

describe("clearing rows and scoring", () => {
  it("removes full rows and drops what is above", () => {
    const well = wellWithRows(2, []);
    well[WELL_HEIGHT - 3][4] = 3;
    const result = clearFullRows(well);
    expect(result.cleared).toBe(2);
    expect(result.well).toHaveLength(WELL_HEIGHT);
    expect(result.well[WELL_HEIGHT - 1][4]).toBe(3);
    expect(result.well.flat().filter((c) => c !== 0)).toHaveLength(1);
  });

  it("leaves a well with no full row untouched", () => {
    const well = wellWithRows(2, [9]);
    expect(clearFullRows(well)).toEqual({ well, cleared: 0 });
  });

  /** Fills `rows` rows except column 9, then drops an upright bar down that column. */
  const clearWithBar = (rows: number, level = 1, lines = 0) => {
    const state = gameWith("bar", { well: wellWithRows(rows, [9]), level, lines, active: { kind: "bar", facing: 1, x: 7, y: 0 } });
    expect(xs(state.active!).every((x) => x === 9)).toBe(true);
    return hardDrop(state);
  };

  it("pays 100, 300, 500 and 800 for one to four rows, on top of the drop", () => {
    for (const [rows, points] of [[1, 100], [2, 300], [3, 500], [4, 800]] as const) {
      const after = clearWithBar(rows);
      expect(after.lines, `${rows} rows`).toBe(rows);
      expect(after.score).toBe(points + (WELL_HEIGHT - 4) * 2);
      // What is left of the bar after the rows are gone.
      expect(after.well.flat().filter((c) => c !== 0)).toHaveLength(4 - rows);
    }
  });

  it("multiplies row points by the level", () => {
    expect(clearWithBar(4, 3, 20).score).toBe(800 * 3 + (WELL_HEIGHT - 4) * 2);
  });

  it("goes up a level every ten rows", () => {
    expect(levelForLines(0)).toBe(1);
    expect(levelForLines(9)).toBe(1);
    expect(levelForLines(10)).toBe(2);
    expect(levelForLines(35)).toBe(4);
    const after = clearWithBar(4, 1, 8);
    expect(after.lines).toBe(12);
    expect(after.level).toBe(2);
  });

  it("falls faster each level, down to a floor", () => {
    expect(dropInterval(1)).toBe(800);
    for (let level = 1; level < 30; level++) expect(dropInterval(level + 1)).toBeLessThanOrEqual(dropInterval(level));
    expect(dropInterval(2)).toBeLessThan(800);
    expect(dropInterval(99)).toBe(70);
  });
});

describe("hold", () => {
  it("sets the piece aside and brings the next; once per piece", () => {
    const state = gameWith("tee");
    const next = state.queue[0];
    const held = hold(state);
    expect(held.held).toBe("tee");
    expect(held.active!.kind).toBe(next);
    expect(held.canHold).toBe(false);
    expect(hold(held)).toBe(held);
  });

  it("swaps with the held piece, and is allowed again after a piece lands", () => {
    let state = hold(gameWith("tee"));
    state = hardDrop(state);
    expect(state.canHold).toBe(true);
    const falling = state.active!.kind;
    const queue = state.queue;
    const swapped = hold(state);
    expect(swapped.active!.kind).toBe("tee");
    expect(swapped.held).toBe(falling);
    expect(swapped.queue).toEqual(queue);
    expect(Math.min(...ys(swapped.active!))).toBe(HIDDEN_ROWS);
  });
});

describe("game over", () => {
  it("ends when the next piece has no room to appear", () => {
    const well = emptyWell();
    // The top two visible rows are taken where a new piece appears.
    for (let y = HIDDEN_ROWS; y < HIDDEN_ROWS + 2; y++) for (let x = 3; x <= 6; x++) well[y][x] = 1;
    // The falling piece is in the open right column; when it lands, the next cannot appear.
    const state = gameWith("bar", { well, active: { kind: "bar", facing: 1, x: 7, y: 0 } });
    const after = hardDrop(state);
    expect(after.over).toBe(true);
    expect(after.active).toBeNull();
    expect(hardDrop(after)).toBe(after);
  });

  it("ends when a piece comes to rest wholly above the visible well", () => {
    const well = emptyWell();
    for (let y = HIDDEN_ROWS; y < WELL_HEIGHT; y++) for (let x = 3; x < 6; x++) well[y][x] = 1;
    const state = gameWith("tee", { well });
    const after = tick(state);
    expect(after.over).toBe(true);
  });

  it("a whole game played by dropping pieces ends, with a score", () => {
    let state = newGame(11);
    let guard = 0;
    while (!state.over && guard++ < 500) state = hardDrop(state);
    expect(state.over).toBe(true);
    expect(state.score).toBeGreaterThan(0);
  });
});
