// Blocks: the rules of the falling-blocks puzzle in Games (components/chat/games/blocks/). Pieces of
// four squares fall into a well ten squares wide; a full row clears. Everything here is a pure
// function of the state it is given: no browser, no clock, no randomness of its own (the order of
// the pieces comes from the seed), so the same seed and the same moves always give the same game.

export const WELL_WIDTH = 10;
/** Rows the player sees. */
export const WELL_ROWS = 20;
/** Rows above the visible well: room for a piece at the very top to turn. Never shown. */
export const HIDDEN_ROWS = 2;
export const WELL_HEIGHT = WELL_ROWS + HIDDEN_ROWS;
/** How many upcoming pieces the state always keeps ready (the page shows the first three). */
export const QUEUE_LENGTH = 5;
export const LINES_PER_LEVEL = 10;

export const PIECE_KINDS = ["bar", "square", "tee", "ell", "jay", "ess", "zed"] as const;
export type PieceKind = (typeof PIECE_KINDS)[number];

/** Each piece drawn in its box, as it first appears. "#" is a filled square. */
const SHAPES: Record<PieceKind, readonly string[]> = {
  bar: ["....", "####", "....", "...."],
  square: ["##", "##"],
  tee: [".#.", "###", "..."],
  ell: ["..#", "###", "..."],
  jay: ["#..", "###", "..."],
  ess: [".##", "##.", "..."],
  zed: ["##.", ".##", "..."],
};

export type Square = { x: number; y: number };

function shapeSquares(rows: readonly string[]): Square[] {
  const out: Square[] = [];
  rows.forEach((row, y) => [...row].forEach((ch, x) => ch === "#" && out.push({ x, y })));
  return out;
}

/** A quarter turn clockwise inside a box `size` squares wide. */
function turned(squares: Square[], size: number): Square[] {
  return squares.map(({ x, y }) => ({ x: size - 1 - y, y: x }));
}

/** The four facings of every piece, worked out once from the drawings above. */
const FACINGS: Record<PieceKind, Square[][]> = Object.fromEntries(
  PIECE_KINDS.map((kind) => {
    const size = SHAPES[kind].length;
    const all = [shapeSquares(SHAPES[kind])];
    for (let i = 1; i < 4; i++) all.push(turned(all[i - 1], size));
    return [kind, all];
  }),
) as Record<PieceKind, Square[][]>;

export type ActivePiece = { kind: PieceKind; facing: number; x: number; y: number };

/** 0 is empty; otherwise the piece kind's place in PIECE_KINDS plus one. */
export type WellCell = number;

export type BlocksState = {
  /** WELL_HEIGHT rows from the top (the hidden rows first), each WELL_WIDTH cells. */
  well: WellCell[][];
  active: ActivePiece | null;
  queue: PieceKind[];
  held: PieceKind | null;
  /** One swap with the held piece per falling piece. */
  canHold: boolean;
  /** The random number generator's place; with the queue it decides every later piece. */
  rng: number;
  score: number;
  lines: number;
  level: number;
  over: boolean;
};

/** A small seeded generator (mulberry32): the next state and a number from 0 up to (not including) 1. */
export function nextRandom(state: number): { state: number; value: number } {
  const next = (state + 0x6d2b79f5) >>> 0;
  let t = next;
  t = Math.imul(t ^ (t >>> 15), t | 1);
  t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
  return { state: next, value: ((t ^ (t >>> 14)) >>> 0) / 4294967296 };
}

/** One bag: all seven pieces, shuffled. Every piece comes once before any comes again. */
export function shuffledBag(rng: number): { bag: PieceKind[]; rng: number } {
  const bag: PieceKind[] = [...PIECE_KINDS];
  let state = rng;
  for (let i = bag.length - 1; i > 0; i--) {
    const roll = nextRandom(state);
    state = roll.state;
    const j = Math.floor(roll.value * (i + 1));
    [bag[i], bag[j]] = [bag[j], bag[i]];
  }
  return { bag, rng: state };
}

function refill(queue: PieceKind[], rng: number): { queue: PieceKind[]; rng: number } {
  let out = queue,
    state = rng;
  while (out.length < QUEUE_LENGTH + 1) {
    const next = shuffledBag(state);
    out = [...out, ...next.bag];
    state = next.rng;
  }
  return { queue: out, rng: state };
}

export function emptyWell(): WellCell[][] {
  return Array.from({ length: WELL_HEIGHT }, () => Array<WellCell>(WELL_WIDTH).fill(0));
}

/** The squares a piece covers in the well. */
export function pieceSquares(piece: ActivePiece): Square[] {
  return FACINGS[piece.kind][piece.facing & 3].map(({ x, y }) => ({ x: x + piece.x, y: y + piece.y }));
}

/** A piece's squares in its starting facing, moved to start at 0,0 (for the Next and Hold boxes). */
export function previewSquares(kind: PieceKind): Square[] {
  const squares = FACINGS[kind][0];
  const minX = Math.min(...squares.map((s) => s.x)),
    minY = Math.min(...squares.map((s) => s.y));
  return squares.map(({ x, y }) => ({ x: x - minX, y: y - minY }));
}

export function fits(well: WellCell[][], piece: ActivePiece): boolean {
  return pieceSquares(piece).every(({ x, y }) => x >= 0 && x < WELL_WIDTH && y >= 0 && y < WELL_HEIGHT && well[y][x] === 0);
}

function spawnPiece(kind: PieceKind): ActivePiece {
  const size = SHAPES[kind].length;
  // Centred, with its top squares in the first row the player sees, so it is in view at once.
  const top = Math.min(...FACINGS[kind][0].map((s) => s.y));
  return { kind, facing: 0, x: Math.floor((WELL_WIDTH - size) / 2), y: HIDDEN_ROWS - top };
}

/** Takes the next piece from the queue. The game is over when it has no room to appear. */
function spawnNext(state: BlocksState): BlocksState {
  const [kind, ...rest] = state.queue;
  const filled = refill(rest, state.rng);
  const piece = spawnPiece(kind);
  const base = { ...state, queue: filled.queue, rng: filled.rng, canHold: true };
  if (!fits(state.well, piece)) return { ...base, active: null, over: true };
  return { ...base, active: piece };
}

export function newGame(seed: number): BlocksState {
  const filled = refill([], seed >>> 0);
  return spawnNext({
    well: emptyWell(),
    active: null,
    queue: filled.queue,
    held: null,
    canHold: true,
    rng: filled.rng,
    score: 0,
    lines: 0,
    level: 1,
    over: false,
  });
}

/** Points for clearing 1, 2, 3 or 4 rows at once, times the level. */
export const LINE_POINTS = [0, 100, 300, 500, 800] as const;
export const SOFT_DROP_POINTS = 1;
export const HARD_DROP_POINTS = 2;

export function levelForLines(lines: number): number {
  return Math.floor(lines / LINES_PER_LEVEL) + 1;
}

/** Milliseconds between one-row falls at a level: quicker each level, never under 70. */
export function dropInterval(level: number): number {
  return Math.max(70, Math.round(800 * Math.pow(0.82, Math.max(1, level) - 1)));
}

/** Removes every full row and adds empty rows on top. */
export function clearFullRows(well: WellCell[][]): { well: WellCell[][]; cleared: number } {
  const kept = well.filter((row) => row.some((cell) => cell === 0));
  const cleared = well.length - kept.length;
  if (!cleared) return { well, cleared: 0 };
  return { well: [...Array.from({ length: cleared }, () => Array<WellCell>(WELL_WIDTH).fill(0)), ...kept], cleared };
}

/** Sets the falling piece into the well, clears rows, scores, and brings the next piece. */
function lock(state: BlocksState): BlocksState {
  if (!state.active) return state;
  const well = state.well.map((row) => [...row]);
  const mark = PIECE_KINDS.indexOf(state.active.kind) + 1;
  for (const { x, y } of pieceSquares(state.active)) well[y][x] = mark;
  const result = clearFullRows(well);
  const lines = state.lines + result.cleared;
  const score = state.score + LINE_POINTS[result.cleared] * state.level;
  const next = { ...state, well: result.well, active: null, lines, score, level: levelForLines(lines) };
  // A piece that came to rest entirely above the visible well ends the game.
  if (!result.cleared && pieceSquares(state.active).every(({ y }) => y < HIDDEN_ROWS)) return { ...next, over: true };
  return spawnNext(next);
}

function playing(state: BlocksState): state is BlocksState & { active: ActivePiece } {
  return !state.over && !!state.active;
}

/** One square left (-1) or right (1). Nothing changes when the way is blocked. */
export function move(state: BlocksState, dx: -1 | 1): BlocksState {
  if (!playing(state)) return state;
  const moved = { ...state.active, x: state.active.x + dx };
  return fits(state.well, moved) ? { ...state, active: moved } : state;
}

/**
 * Where a turn may settle when the plain turn is blocked, tried in order: a nudge away from a wall
 * or a neighbour, then up one row (off the floor). The long bar may shift two.
 */
export function kickOffsets(kind: PieceKind): ReadonlyArray<readonly [number, number]> {
  const basic: Array<readonly [number, number]> = [[0, 0], [-1, 0], [1, 0], [0, -1], [-1, -1], [1, -1]];
  return kind === "bar" ? [...basic, [-2, 0], [2, 0], [0, -2]] : basic;
}

/** A quarter turn clockwise (1) or counter-clockwise (-1), nudged off walls when needed. */
export function rotate(state: BlocksState, turn: -1 | 1): BlocksState {
  if (!playing(state)) return state;
  if (state.active.kind === "square") return state;
  const facing = (state.active.facing + turn + 4) & 3;
  for (const [dx, dy] of kickOffsets(state.active.kind)) {
    const tried = { ...state.active, facing, x: state.active.x + dx, y: state.active.y + dy };
    if (fits(state.well, tried)) return { ...state, active: tried };
  }
  return state;
}

/** Whether the falling piece is resting on something. */
export function isResting(state: BlocksState): boolean {
  return playing(state) && !fits(state.well, { ...state.active, y: state.active.y + 1 });
}

/** Gravity: the piece falls one row, or sets in place when it is resting. */
export function tick(state: BlocksState): BlocksState {
  if (!playing(state)) return state;
  const down = { ...state.active, y: state.active.y + 1 };
  return fits(state.well, down) ? { ...state, active: down } : lock(state);
}

/** The player pushes the piece down one row (one point). A resting piece stays until gravity sets it. */
export function softDrop(state: BlocksState): BlocksState {
  if (!playing(state)) return state;
  const down = { ...state.active, y: state.active.y + 1 };
  return fits(state.well, down) ? { ...state, active: down, score: state.score + SOFT_DROP_POINTS } : state;
}

/** Where the piece would land if dropped now (the outline shown in the well). */
export function landing(state: BlocksState): ActivePiece | null {
  if (!playing(state)) return null;
  let piece = state.active;
  while (fits(state.well, { ...piece, y: piece.y + 1 })) piece = { ...piece, y: piece.y + 1 };
  return piece;
}

/** Drops the piece straight down and sets it at once (two points a row). */
export function hardDrop(state: BlocksState): BlocksState {
  if (!playing(state)) return state;
  const landed = landing(state)!;
  return lock({ ...state, active: landed, score: state.score + (landed.y - state.active.y) * HARD_DROP_POINTS });
}

/** Sets the falling piece aside (or swaps it with the one set aside). Once per piece. */
export function hold(state: BlocksState): BlocksState {
  if (!playing(state) || !state.canHold) return state;
  const kind = state.active.kind;
  if (state.held === null) return { ...spawnNext({ ...state, held: kind }), canHold: false };
  const piece = spawnPiece(state.held);
  if (!fits(state.well, piece)) return { ...state, held: kind, active: null, canHold: false, over: true };
  return { ...state, held: kind, active: piece, canHold: false };
}
