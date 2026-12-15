// Pure weekly crossword types, validation, numbering, date/publish logic, letters helpers,
// progress reconciliation, and keyboard navigation. Zero server or browser imports.

export type CrosswordDirection = "across" | "down";

export type CrosswordClue = {
  num: number;
  row: number;
  col: number;
  answer: string;
  clue: string;
};

export type CrosswordPuzzleInput = {
  size: number;
  grid: string[];
  across: CrosswordClue[];
  down: CrosswordClue[];
};

export type CrosswordPuzzle = CrosswordPuzzleInput & {
  id: string;
  publishOn: string;
  title: string;
  upcoming?: boolean;
};

export type CrosswordStatus = "new" | "started" | "solved";

export type CrosswordSummary = {
  id: string;
  publishOn: string;
  title: string;
  size: number;
  status: CrosswordStatus;
  seconds: number;
  solvedAt: string | null;
  upcoming?: boolean;
};

export type CrosswordProgress = {
  letters: string;
  revealed?: string;
  seconds: number;
  checks: number;
  reveals: number;
  solvedAt: string | null;
  updatedAt?: string | null;
  changedAt?: string | null;
};

export type CrosswordDetailResponse = {
  accountId?: string;
  puzzle: CrosswordPuzzle;
  progress: CrosswordProgress | null;
};

export type CrosswordCellCoord = {
  row: number;
  col: number;
};

export type CrosswordSelection = {
  row: number;
  col: number;
  direction: CrosswordDirection;
};

export type NumberedSlot = {
  num: number;
  row: number;
  col: number;
  answer: string;
};

export type CrosswordNumbering = {
  cellNumbers: number[][];
  across: NumberedSlot[];
  down: NumberedSlot[];
};

export const CROSSWORD_TIMEZONE = "America/New_York";
export const CROSSWORD_MAX_BODY_BYTES = 4_096;
export const CROSSWORD_MAX_SECONDS = 86_400;
export const CROSSWORD_MAX_COUNTER = 10_000;
export const CROSSWORD_MAX_SECONDS_SLACK = 120;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const GRID_ROW_RE = /^[A-Z#]+$/;

/** Computes standard newspaper crossword numbering and extracted grid answers. */
export function crosswordNumbering(grid: readonly string[]): CrosswordNumbering {
  const size = grid.length;
  const cellNumbers: number[][] = Array.from({ length: size }, () => Array<number>(size).fill(0));
  const across: NumberedSlot[] = [];
  const down: NumberedSlot[] = [];
  let nextNum = 1;

  for (let r = 0; r < size; r++) {
    const rowStr = grid[r] ?? "";
    for (let c = 0; c < size; c++) {
      if (rowStr[c] === "#" || rowStr[c] === undefined) continue;
      const startsAcross = (c === 0 || rowStr[c - 1] === "#") && c + 1 < size && rowStr[c + 1] !== "#";
      const startsDown = (r === 0 || (grid[r - 1]?.[c] ?? "#") === "#") && r + 1 < size && (grid[r + 1]?.[c] ?? "#") !== "#";
      if (!startsAcross && !startsDown) continue;
      const num = nextNum++;
      cellNumbers[r][c] = num;
      if (startsAcross) {
        let answer = "";
        let cc = c;
        while (cc < size && rowStr[cc] !== "#") {
          answer += rowStr[cc];
          cc++;
        }
        across.push({ num, row: r, col: c, answer });
      }
      if (startsDown) {
        let answer = "";
        let rr = r;
        while (rr < size && (grid[rr]?.[c] ?? "#") !== "#") {
          answer += grid[rr][c];
          rr++;
        }
        down.push({ num, row: r, col: c, answer });
      }
    }
  }

  return { cellNumbers, across, down };
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function clueContainsAnswer(clue: string, answer: string): boolean {
  const cleanAnswer = answer.trim().toUpperCase();
  if (!cleanAnswer) return false;
  const escaped = escapeRegExp(cleanAnswer);
  const wordRe = new RegExp(`(^|[^A-Z0-9])${escaped}($|[^A-Z0-9])`);
  const upperClue = clue.toUpperCase();
  if (wordRe.test(upperClue)) return true;
  const dehyphenated = upperClue.replace(/[-']/g, "");
  return wordRe.test(dehyphenated);
}

/** Validates a crossword puzzle and returns a list of human-readable problems (empty means valid). */
export function validateCrossword(puzzle: CrosswordPuzzleInput): string[] {
  const problems: string[] = [];
  if (!puzzle || typeof puzzle !== "object") return ["Puzzle must be an object."];

  const { size, grid, across, down } = puzzle;
  if (!Number.isInteger(size) || size < 3) {
    problems.push("Size must be an integer of at least 3.");
    return problems;
  }
  if (!Array.isArray(grid) || grid.length !== size) {
    problems.push(`Grid must have ${size} rows.`);
    return problems;
  }

  let shapeValid = true;
  for (let r = 0; r < size; r++) {
    const row = grid[r];
    if (typeof row !== "string" || row.length !== size) {
      problems.push(`Row ${r} must be a string of length ${size}.`);
      shapeValid = false;
      continue;
    }
    if (!GRID_ROW_RE.test(row)) {
      problems.push(`Row ${r} contains invalid characters (only A-Z and # are allowed).`);
      shapeValid = false;
    }
  }
  if (!shapeValid) return problems;

  // Check every white cell is in both an Across and a Down word, and collect white cells.
  const whiteCells: CrosswordCellCoord[] = [];
  for (let r = 0; r < size; r++) {
    for (let c = 0; c < size; c++) {
      if (grid[r][c] === "#") continue;
      whiteCells.push({ row: r, col: c });
      const hasAcross = (c > 0 && grid[r][c - 1] !== "#") || (c + 1 < size && grid[r][c + 1] !== "#");
      const hasDown = (r > 0 && grid[r - 1][c] !== "#") || (r + 1 < size && grid[r + 1][c] !== "#");
      if (!hasAcross || !hasDown) {
        problems.push(`Unchecked cell at row ${r}, col ${c}: every white cell must belong to both an Across and a Down word.`);
      }
    }
  }

  if (whiteCells.length === 0) {
    problems.push("Grid must contain at least one white cell.");
    return problems;
  }

  // Check connectivity of white cells via BFS.
  const visited = new Set<number>();
  const queue: CrosswordCellCoord[] = [whiteCells[0]];
  visited.add(whiteCells[0].row * size + whiteCells[0].col);
  while (queue.length > 0) {
    const cur = queue.shift()!;
    const neighbors: CrosswordCellCoord[] = [
      { row: cur.row - 1, col: cur.col },
      { row: cur.row + 1, col: cur.col },
      { row: cur.row, col: cur.col - 1 },
      { row: cur.row, col: cur.col + 1 },
    ];
    for (const next of neighbors) {
      if (next.row < 0 || next.row >= size || next.col < 0 || next.col >= size) continue;
      if (grid[next.row][next.col] === "#") continue;
      const key = next.row * size + next.col;
      if (!visited.has(key)) {
        visited.add(key);
        queue.push(next);
      }
    }
  }
  if (visited.size !== whiteCells.length) {
    problems.push("White cells must form a single connected region.");
  }

  // Compute expected numbering and check minimum word length (3+).
  const numbering = crosswordNumbering(grid);
  for (const slot of numbering.across) {
    if (slot.answer.length < 3) {
      problems.push(`Across word ${slot.num} (${slot.answer}) is shorter than 3 letters.`);
    }
  }
  for (const slot of numbering.down) {
    if (slot.answer.length < 3) {
      problems.push(`Down word ${slot.num} (${slot.answer}) is shorter than 3 letters.`);
    }
  }

  if (!Array.isArray(across) || !Array.isArray(down)) {
    problems.push("Across and Down clue lists must be arrays.");
    return problems;
  }

  const checkDirection = (dirLabel: "Across" | "Down", expected: NumberedSlot[], actual: CrosswordClue[]) => {
    const expectedByPos = new Map<string, NumberedSlot>();
    for (const slot of expected) expectedByPos.set(`${slot.row},${slot.col}`, slot);
    const seenPos = new Set<string>();

    for (const entry of actual) {
      const posKey = `${entry.row},${entry.col}`;
      const slot = expectedByPos.get(posKey);
      if (!slot) {
        problems.push(`${dirLabel} clue ${entry.num} at (${entry.row}, ${entry.col}) does not match any ${dirLabel.toLowerCase()} word start in the grid.`);
        continue;
      }
      if (seenPos.has(posKey)) {
        problems.push(`Duplicate ${dirLabel.toLowerCase()} entry at (${entry.row}, ${entry.col}).`);
        continue;
      }
      seenPos.add(posKey);
      if (entry.num !== slot.num) {
        problems.push(`${dirLabel} clue at (${entry.row}, ${entry.col}) has number ${entry.num}, expected ${slot.num}.`);
      }
      if (typeof entry.answer !== "string" || entry.answer !== slot.answer) {
        problems.push(`${dirLabel} ${slot.num} answer "${entry.answer}" does not match grid "${slot.answer}".`);
      }
      if (typeof entry.clue !== "string" || !entry.clue.trim()) {
        problems.push(`${dirLabel} ${slot.num} is missing clue text.`);
      } else if (typeof entry.answer === "string" && clueContainsAnswer(entry.clue, entry.answer)) {
        problems.push(`${dirLabel} ${slot.num} clue contains its own answer "${entry.answer}".`);
      }
    }

    for (const slot of expected) {
      if (!seenPos.has(`${slot.row},${slot.col}`)) {
        problems.push(`Missing ${dirLabel.toLowerCase()} clue for ${slot.num} at (${slot.row}, ${slot.col}).`);
      }
    }
  };

  checkDirection("Across", numbering.across, across);
  checkDirection("Down", numbering.down, down);

  // Check duplicate answers across the entire puzzle.
  const seenAnswers = new Map<string, string>();
  const recordAnswer = (label: string, answer: string) => {
    if (typeof answer !== "string" || !answer) return;
    const key = answer.toUpperCase();
    const prev = seenAnswers.get(key);
    if (prev) {
      problems.push(`Duplicate answer "${key}" used in both ${prev} and ${label}.`);
    } else {
      seenAnswers.set(key, label);
    }
  };
  for (const entry of across) recordAnswer(`${entry.num} Across`, entry.answer);
  for (const entry of down) recordAnswer(`${entry.num} Down`, entry.answer);

  return problems;
}

/** Returns YYYY-MM-DD in America/New_York for a given Date. */
export function nyCalendarDate(now: Date = new Date()): string {
  const parts = new Intl.DateTimeFormat("en-US", {
    timeZone: CROSSWORD_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).formatToParts(now);
  const year = parts.find((p) => p.type === "year")?.value ?? "";
  const month = parts.find((p) => p.type === "month")?.value ?? "";
  const day = parts.find((p) => p.type === "day")?.value ?? "";
  return `${year}-${month}-${day}`;
}

/** True once the New York calendar date reaches or passes publishOn (12:00 am New York time). */
export function isPublished(publishOn: string, now: Date = new Date()): boolean {
  if (typeof publishOn !== "string" || !DATE_RE.test(publishOn)) return false;
  return publishOn <= nyCalendarDate(now);
}

/** Formats YYYY-MM-DD as "Sunday, December 20". */
export function formatPublishDate(publishOn: string): string {
  if (!DATE_RE.test(publishOn)) return publishOn;
  const [y, m, d] = publishOn.split("-").map(Number);
  const utcNoon = new Date(Date.UTC(y, m - 1, d, 12, 0, 0));
  return new Intl.DateTimeFormat("en-US", {
    weekday: "long",
    month: "long",
    day: "numeric",
    timeZone: "UTC",
  }).format(utcNoon);
}

/** Formats elapsed seconds as m:ss (e.g. 252 -> "4:12"). */
export function formatCrosswordTime(seconds: number): string {
  const safe = Number.isFinite(seconds) && seconds > 0 ? Math.floor(seconds) : 0;
  const mins = Math.floor(safe / 60);
  const secs = safe % 60;
  return `${mins}:${String(secs).padStart(2, "0")}`;
}

/** Flattens grid rows into a single string of length size*size. */
export function solutionLetters(grid: readonly string[]): string {
  return grid.join("");
}

/** Builds an empty letters string for a grid ('.' for white cells, '#' for black). */
export function emptyLetters(grid: readonly string[]): string {
  return grid.join("").replace(/[^#]/g, ".");
}

/** Builds an all-zero revealed bitstring for a grid (size*size characters of '0'). */
export function emptyRevealed(grid: readonly string[]): string {
  return "0".repeat(solutionLetters(grid).length);
}

/**
 * Validates and normalizes a revealed bitstring against the grid:
 * forces black cells to '0', accepts '0'/'1' only, rejects wrong length or invalid characters.
 */
export function cleanRevealed(grid: readonly string[], input: unknown): string | null {
  if (typeof input !== "string") return null;
  const sol = solutionLetters(grid);
  if (sol.length === 0) return null;
  if (input === "") return "0".repeat(sol.length);
  if (input.length !== sol.length) return null;
  let out = "";
  for (let i = 0; i < sol.length; i++) {
    const ch = input[i];
    if (ch !== "0" && ch !== "1") return null;
    out += sol[i] === "#" ? "0" : ch;
  }
  return out;
}

/** Converts a revealed bitstring ('0'/'1') into a set of revealed cell indices. */
export function revealedSetFromString(revealed: string | null | undefined): Set<number> {
  const out = new Set<number>();
  if (typeof revealed !== "string") return out;
  for (let i = 0; i < revealed.length; i++) {
    if (revealed[i] === "1") out.add(i);
  }
  return out;
}

/** Converts a set of revealed cell indices into a normalized '0'/'1' bitstring. */
export function revealedStringFromSet(grid: readonly string[], set: ReadonlySet<number>): string {
  const sol = solutionLetters(grid);
  let out = "";
  for (let i = 0; i < sol.length; i++) {
    out += sol[i] !== "#" && set.has(i) ? "1" : "0";
  }
  return out;
}

/** Parses a bounded non-negative integer for crossword counters (rejects NaN, floats, negatives, > max). */
export function parseCrosswordInt(value: unknown, max: number): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) return null;
  if (value < 0 || value > max) return null;
  return value;
}

/**
 * Validates and normalizes a letters string against the grid:
 * forces black cells to '#', uppercases A-Z, rejects wrong length or invalid characters.
 */
export function cleanLetters(grid: readonly string[], input: unknown): string | null {
  if (typeof input !== "string") return null;
  const sol = solutionLetters(grid);
  if (sol.length === 0 || input.length !== sol.length) return null;
  const upper = input.toUpperCase();
  let out = "";
  for (let i = 0; i < sol.length; i++) {
    const ch = upper[i];
    if (sol[i] === "#") {
      if (ch !== "#" && ch !== "." && !(ch >= "A" && ch <= "Z")) return null;
      out += "#";
    } else if (ch === "." || (ch >= "A" && ch <= "Z")) {
      out += ch;
    } else {
      return null;
    }
  }
  return out;
}

/** True when every white cell in letters matches the grid solution. */
export function isSolved(grid: readonly string[], letters: string): boolean {
  const cleaned = cleanLetters(grid, letters);
  return cleaned !== null && cleaned === solutionLetters(grid);
}

/** Counts how many white cells are currently filled with A-Z. */
export function countFilledLetters(grid: readonly string[], letters: string): number {
  const cleaned = cleanLetters(grid, letters);
  if (!cleaned) return 0;
  const sol = solutionLetters(grid);
  let count = 0;
  for (let i = 0; i < sol.length; i++) {
    if (sol[i] !== "#" && cleaned[i] !== ".") count++;
  }
  return count;
}

/** True when every white cell has a letter (no '.' remaining). */
export function isGridFull(grid: readonly string[], letters: string): boolean {
  const cleaned = cleanLetters(grid, letters);
  if (!cleaned) return false;
  const sol = solutionLetters(grid);
  for (let i = 0; i < sol.length; i++) {
    if (sol[i] !== "#" && cleaned[i] === ".") return false;
  }
  return true;
}

/** Derives archive status from saved progress. */
export function progressStatus(
  grid: readonly string[],
  progress: { letters?: string | null; solvedAt?: string | null } | null,
): CrosswordStatus {
  if (!progress) return "new";
  if (progress.solvedAt) return "solved";
  if (typeof progress.letters === "string" && isSolved(grid, progress.letters)) return "solved";
  if (typeof progress.letters === "string" && countFilledLetters(grid, progress.letters) > 0) return "started";
  return "new";
}

function parseIsoMs(value: string | null | undefined): number | null {
  if (typeof value !== "string" || !value) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

function sanitizeProgress(grid: readonly string[], p: CrosswordProgress | null | undefined): CrosswordProgress | null {
  if (!p || typeof p !== "object") return null;
  const cleaned = cleanLetters(grid, p.letters);
  if (!cleaned) return null;
  const cleanedRev =
    typeof p.revealed === "string"
      ? (cleanRevealed(grid, p.revealed) ?? emptyRevealed(grid))
      : emptyRevealed(grid);
  return {
    letters: cleaned,
    revealed: cleanedRev,
    seconds: Number.isFinite(p.seconds) && p.seconds >= 0 ? Math.min(CROSSWORD_MAX_SECONDS, Math.floor(p.seconds)) : 0,
    checks: Number.isFinite(p.checks) && p.checks >= 0 ? Math.min(CROSSWORD_MAX_COUNTER, Math.floor(p.checks)) : 0,
    reveals: Number.isFinite(p.reveals) && p.reveals >= 0 ? Math.min(CROSSWORD_MAX_COUNTER, Math.floor(p.reveals)) : 0,
    solvedAt: typeof p.solvedAt === "string" && p.solvedAt ? p.solvedAt : null,
    updatedAt: typeof p.updatedAt === "string" && p.updatedAt ? p.updatedAt : null,
    changedAt: typeof p.changedAt === "string" && p.changedAt ? p.changedAt : null,
  };
}

/**
 * Picks whichever of server or local progress should be used on load:
 * solved always wins (server is authoritative when solved); otherwise the most recently
 * changed copy wins (comparing local changedAt against server updatedAt), so Clear puzzle
 * and deletions are never undone by an older copy.
 */
export function pickFurtherProgress(
  grid: readonly string[],
  server: CrosswordProgress | null | undefined,
  local: CrosswordProgress | null | undefined,
): CrosswordProgress {
  const s = sanitizeProgress(grid, server);
  const l = sanitizeProgress(grid, local);
  if (!s && !l) {
    return {
      letters: emptyLetters(grid),
      revealed: emptyRevealed(grid),
      seconds: 0,
      checks: 0,
      reveals: 0,
      solvedAt: null,
    };
  }
  if (s && !l) return s;
  if (!s && l) return l;

  const sSolved = Boolean(s!.solvedAt) || isSolved(grid, s!.letters);
  const lSolved = Boolean(l!.solvedAt) || isSolved(grid, l!.letters);
  if (sSolved) return s!;
  if (lSolved) {
    return {
      ...l!,
      seconds: Math.max(s!.seconds, l!.seconds),
      checks: Math.max(s!.checks, l!.checks),
      reveals: Math.max(s!.reveals, l!.reveals),
    };
  }

  const sMs = parseIsoMs(s!.updatedAt ?? s!.changedAt);
  const lMs = parseIsoMs(l!.changedAt ?? l!.updatedAt);
  const localNewer = lMs !== null && (sMs === null || lMs > sMs);
  const winner = localNewer ? l! : s!;
  return {
    ...winner,
    seconds: Math.max(s!.seconds, l!.seconds),
    checks: Math.max(s!.checks, l!.checks),
    reveals: Math.max(s!.reveals, l!.reveals),
    solvedAt: null,
  };
}

/** Returns all cells belonging to the word containing (row, col) in the given direction. */
export function getWordCells(
  grid: readonly string[],
  row: number,
  col: number,
  direction: CrosswordDirection,
): CrosswordCellCoord[] {
  const size = grid.length;
  if (row < 0 || row >= size || col < 0 || col >= size || grid[row][col] === "#") return [];
  const cells: CrosswordCellCoord[] = [];
  if (direction === "across") {
    let start = col;
    while (start > 0 && grid[row][start - 1] !== "#") start--;
    let c = start;
    while (c < size && grid[row][c] !== "#") {
      cells.push({ row, col: c });
      c++;
    }
  } else {
    let start = row;
    while (start > 0 && grid[start - 1][col] !== "#") start--;
    let r = start;
    while (r < size && grid[r][col] !== "#") {
      cells.push({ row: r, col });
      r++;
    }
  }
  return cells;
}

/** Finds the clue covering (selection.row, selection.col) in selection.direction. */
export function getActiveClue(
  puzzle: CrosswordPuzzleInput,
  selection: CrosswordSelection | null,
): CrosswordClue | null {
  if (!selection) return null;
  const cells = getWordCells(puzzle.grid, selection.row, selection.col, selection.direction);
  if (cells.length === 0) return null;
  const start = cells[0];
  const list = selection.direction === "across" ? puzzle.across : puzzle.down;
  return list.find((c) => c.row === start.row && c.col === start.col) ?? null;
}

/** True if every cell of the clue has a letter in `letters`. */
export function isClueFilled(
  grid: readonly string[],
  letters: string,
  clue: CrosswordClue,
  direction: CrosswordDirection,
): boolean {
  const size = grid.length;
  const cells = getWordCells(grid, clue.row, clue.col, direction);
  if (cells.length === 0) return false;
  return cells.every((cell) => {
    const ch = letters[cell.row * size + cell.col];
    return ch !== undefined && ch !== "." && ch !== "#";
  });
}

/** Initial selection for a puzzle: first empty cell of 1 Across (falling back to its start cell). */
export function initialSelection(puzzle: CrosswordPuzzleInput, letters?: string): CrosswordSelection | null {
  if (puzzle.across.length > 0) {
    const first = puzzle.across[0];
    if (typeof letters === "string" && letters.length === puzzle.size * puzzle.size) {
      const cells = getWordCells(puzzle.grid, first.row, first.col, "across");
      const emptyCell = cells.find((c) => letters[c.row * puzzle.size + c.col] === ".");
      if (emptyCell) return { row: emptyCell.row, col: emptyCell.col, direction: "across" };
    }
    return { row: first.row, col: first.col, direction: "across" };
  }
  if (puzzle.down.length > 0) {
    return { row: puzzle.down[0].row, col: puzzle.down[0].col, direction: "down" };
  }
  for (let r = 0; r < puzzle.size; r++) {
    for (let c = 0; c < puzzle.size; c++) {
      if (puzzle.grid[r][c] !== "#") return { row: r, col: c, direction: "across" };
    }
  }
  return null;
}

/** Click or tap on a cell: selects it, or toggles direction if already selected. */
export function selectCell(
  grid: readonly string[],
  current: CrosswordSelection | null,
  row: number,
  col: number,
): CrosswordSelection | null {
  const size = grid.length;
  if (row < 0 || row >= size || col < 0 || col >= size || grid[row][col] === "#") return current;
  const hasAcross = getWordCells(grid, row, col, "across").length >= 2;
  const hasDown = getWordCells(grid, row, col, "down").length >= 2;

  if (current && current.row === row && current.col === col) {
    const other: CrosswordDirection = current.direction === "across" ? "down" : "across";
    if ((other === "across" && hasAcross) || (other === "down" && hasDown)) {
      return { row, col, direction: other };
    }
    return current;
  }

  const desired: CrosswordDirection = current?.direction ?? "across";
  if (desired === "across" && !hasAcross && hasDown) return { row, col, direction: "down" };
  if (desired === "down" && !hasDown && hasAcross) return { row, col, direction: "across" };
  return { row, col, direction: desired };
}

/** Switches between Across and Down on the current cell (Space key). */
export function toggleDirection(grid: readonly string[], current: CrosswordSelection): CrosswordSelection {
  const other: CrosswordDirection = current.direction === "across" ? "down" : "across";
  if (getWordCells(grid, current.row, current.col, other).length >= 2) {
    return { row: current.row, col: current.col, direction: other };
  }
  return current;
}

type OrderedClue = { direction: CrosswordDirection; clue: CrosswordClue };

function orderedClues(puzzle: CrosswordPuzzleInput): OrderedClue[] {
  return [
    ...puzzle.across.map((clue): OrderedClue => ({ direction: "across", clue })),
    ...puzzle.down.map((clue): OrderedClue => ({ direction: "down", clue })),
  ];
}

/** Moves to the next (delta = 1) or previous (delta = -1) clue in Across-then-Down order. */
export function stepClue(
  puzzle: CrosswordPuzzleInput,
  current: CrosswordSelection,
  delta: 1 | -1,
): CrosswordSelection {
  const all = orderedClues(puzzle);
  if (all.length === 0) return current;
  const active = getActiveClue(puzzle, current);
  const idx = active
    ? all.findIndex((item) => item.direction === current.direction && item.clue.num === active.num)
    : -1;
  const nextIdx = idx === -1 ? 0 : (idx + delta + all.length) % all.length;
  const next = all[nextIdx];
  return { row: next.clue.row, col: next.clue.col, direction: next.direction };
}

/**
 * Tab / Shift+Tab: the next (delta = 1) or previous (delta = -1) square with no letter. Walks the
 * rest of the current word, then the other clues in stepClue's order (Across then Down, wrapping,
 * taking each clue's direction), and last the part of the current word on the other side.
 * A wrong letter counts as filled. With no other empty square, returns `current` itself.
 */
export function stepEmptyCell(
  puzzle: CrosswordPuzzleInput,
  current: CrosswordSelection,
  letters: string,
  delta: 1 | -1,
): CrosswordSelection {
  const all = orderedClues(puzzle);
  if (all.length === 0) return current;
  const active = getActiveClue(puzzle, current);
  const idx = active
    ? all.findIndex((item) => item.direction === current.direction && item.clue.num === active.num)
    : -1;

  // Every square to look at, in forward order starting just after the current one.
  const path: CrosswordSelection[] = [];
  const add = (cells: CrosswordCellCoord[], direction: CrosswordDirection) => {
    for (const cell of cells) path.push({ row: cell.row, col: cell.col, direction });
  };
  const own = idx === -1 ? [] : getWordCells(puzzle.grid, current.row, current.col, current.direction);
  const pos = own.findIndex((c) => c.row === current.row && c.col === current.col);
  add(own.slice(pos + 1), current.direction);
  for (let offset = 1; offset <= (idx === -1 ? all.length : all.length - 1); offset++) {
    const item = all[(idx + offset + all.length) % all.length];
    add(getWordCells(puzzle.grid, item.clue.row, item.clue.col, item.direction), item.direction);
  }
  add(own.slice(0, Math.max(pos, 0)), current.direction);

  // Backwards is the same ring of squares walked the other way.
  if (delta === -1) path.reverse();
  // The current square also sits in a crossing word; it is never its own "next" square.
  const found = path.find(
    (sel) => !(sel.row === current.row && sel.col === current.col) && letters[sel.row * puzzle.size + sel.col] === ".",
  );
  return found ?? current;
}

/** Finds the first empty cell of the next unfinished clue after the current clue. */
export function nextUnfinishedClue(
  puzzle: CrosswordPuzzleInput,
  current: CrosswordSelection,
  letters: string,
): CrosswordSelection {
  const all = orderedClues(puzzle);
  if (all.length === 0) return current;
  const active = getActiveClue(puzzle, current);
  const startIdx = active
    ? all.findIndex((item) => item.direction === current.direction && item.clue.num === active.num)
    : -1;

  for (let offset = 1; offset <= all.length; offset++) {
    const item = all[(startIdx + offset + all.length) % all.length];
    const cells = getWordCells(puzzle.grid, item.clue.row, item.clue.col, item.direction);
    const firstEmpty = cells.find((cell) => letters[cell.row * puzzle.size + cell.col] === ".");
    if (firstEmpty) {
      return { row: firstEmpty.row, col: firstEmpty.col, direction: item.direction };
    }
  }
  return current;
}

/**
 * Computes the next selection after typing a letter into `current` (where `letters` already has
 * the typed letter written). Finishing a word jumps to the next unfinished clue.
 */
export function nextCellAfterType(
  puzzle: CrosswordPuzzleInput,
  current: CrosswordSelection,
  letters: string,
  wasEmptyBefore = true,
): CrosswordSelection {
  const cells = getWordCells(puzzle.grid, current.row, current.col, current.direction);
  const pos = cells.findIndex((c) => c.row === current.row && c.col === current.col);
  if (pos === -1) return current;

  const size = puzzle.size;
  const wordComplete = cells.every((c) => letters[c.row * size + c.col] !== ".");
  if (wordComplete) {
    if (pos === cells.length - 1 || wasEmptyBefore) {
      return nextUnfinishedClue(puzzle, current, letters);
    }
    const next = cells[pos + 1];
    return { row: next.row, col: next.col, direction: current.direction };
  }

  for (let i = pos + 1; i < cells.length; i++) {
    if (letters[cells[i].row * size + cells[i].col] === ".") {
      return { row: cells[i].row, col: cells[i].col, direction: current.direction };
    }
  }
  if (pos + 1 < cells.length) {
    return { row: cells[pos + 1].row, col: cells[pos + 1].col, direction: current.direction };
  }
  const firstEmpty = cells.find((c) => letters[c.row * size + c.col] === ".");
  if (firstEmpty) {
    return { row: firstEmpty.row, col: firstEmpty.col, direction: current.direction };
  }
  return current;
}

/**
 * Computes Backspace behavior: if the current cell has a letter, clears it and stays;
 * if the current cell is empty, steps back in the word (or previous clue) and clears that cell.
 */
export function stepBackspace(
  puzzle: CrosswordPuzzleInput,
  current: CrosswordSelection,
  letters: string,
): { selection: CrosswordSelection; clearIndex: number | null } {
  const size = puzzle.size;
  const currentIdx = current.row * size + current.col;
  if (letters[currentIdx] && letters[currentIdx] !== "." && letters[currentIdx] !== "#") {
    return { selection: current, clearIndex: currentIdx };
  }
  const cells = getWordCells(puzzle.grid, current.row, current.col, current.direction);
  const pos = cells.findIndex((c) => c.row === current.row && c.col === current.col);
  if (pos > 0) {
    const prev = cells[pos - 1];
    return {
      selection: { row: prev.row, col: prev.col, direction: current.direction },
      clearIndex: prev.row * size + prev.col,
    };
  }
  const prevClueSel = stepClue(puzzle, current, -1);
  const prevCells = getWordCells(puzzle.grid, prevClueSel.row, prevClueSel.col, prevClueSel.direction);
  if (prevCells.length > 0) {
    const last = prevCells[prevCells.length - 1];
    return {
      selection: { row: last.row, col: last.col, direction: prevClueSel.direction },
      clearIndex: last.row * size + last.col,
    };
  }
  return { selection: current, clearIndex: null };
}

/**
 * Arrow key navigation: an arrow across the current direction switches direction first;
 * an arrow along the current direction moves to the next white cell in that line.
 */
export function moveByArrow(
  grid: readonly string[],
  current: CrosswordSelection,
  key: "ArrowUp" | "ArrowDown" | "ArrowLeft" | "ArrowRight",
): CrosswordSelection {
  const isHorizontal = key === "ArrowLeft" || key === "ArrowRight";
  const wantDirection: CrosswordDirection = isHorizontal ? "across" : "down";
  if (current.direction !== wantDirection) {
    if (getWordCells(grid, current.row, current.col, wantDirection).length >= 2) {
      return { row: current.row, col: current.col, direction: wantDirection };
    }
  }
  const size = grid.length;
  const dr = key === "ArrowDown" ? 1 : key === "ArrowUp" ? -1 : 0;
  const dc = key === "ArrowRight" ? 1 : key === "ArrowLeft" ? -1 : 0;
  let r = current.row + dr;
  let c = current.col + dc;
  while (r >= 0 && r < size && c >= 0 && c < size) {
    if (grid[r][c] !== "#") {
      return { row: r, col: c, direction: wantDirection };
    }
    r += dr;
    c += dc;
  }
  return current;
}
