// The Goal Grid (the Japanese 9x9 goal grid, a Mandala chart): one main goal in the centre, eight
// supporting areas around it, and eight actions for each area. 81 cells in nine blocks of nine.
//
// An area's name is kept once. It shows in two cells (the centre block's ring and the middle of the
// area's own block), so editing either one edits both. No database, no network, no browser here:
// the page, both routes and the tests all use this one file.

export const GOAL_GRID_AREAS = 8;
export const GOAL_GRID_ACTIONS = 8;
export const GOAL_GRID_CELLS = 81;
/** The most characters one cell holds. */
export const GOAL_GRID_CELL_MAX = 80;
/** The most bytes a saved grid may take as JSON. A full grid of the widest characters is under 20,000. */
export const GOAL_GRID_MAX_BYTES = 24_000;
/** The centre block, and the centre cell of any block. */
export const GOAL_GRID_CENTRE = 4;

export type GoalGridAction = { t: string; d: boolean };
export type GoalGridArea = { name: string; actions: GoalGridAction[] };
export type GoalGrid = { v: 1; goal: string; areas: GoalGridArea[] };

/** What one cell of the 9x9 shows. */
export type GoalGridCell = { kind: "goal" } | { kind: "area"; area: number } | { kind: "action"; area: number; action: number };

export function emptyGoalGrid(): GoalGrid {
  return { v: 1, goal: "", areas: Array.from({ length: GOAL_GRID_AREAS }, () => ({ name: "", actions: Array.from({ length: GOAL_GRID_ACTIONS }, () => ({ t: "", d: false })) })) };
}

/** Positions 0 to 8 around a centre (4) map to the eight things around it, in reading order. */
const around = (position: number) => (position < GOAL_GRID_CENTRE ? position : position - 1);
const position = (index: number) => (index < GOAL_GRID_CENTRE ? index : index + 1);
const inNine = (n: number) => Number.isInteger(n) && n >= 0 && n < 9;
const inEight = (n: unknown): n is number => typeof n === "number" && Number.isInteger(n) && n >= 0 && n < 8;

/** The cell at a block (0 to 8, reading order) and a position inside it (0 to 8). */
export function goalGridCellAt(block: number, pos: number): GoalGridCell | null {
  if (!inNine(block) || !inNine(pos)) return null;
  if (block === GOAL_GRID_CENTRE) return pos === GOAL_GRID_CENTRE ? { kind: "goal" } : { kind: "area", area: around(pos) };
  return pos === GOAL_GRID_CENTRE ? { kind: "area", area: around(block) } : { kind: "action", area: around(block), action: around(pos) };
}

/** The block that holds an area's eight actions. */
export const goalGridAreaBlock = (area: number) => position(area);
/** Where an action sits inside its area's block. */
export const goalGridActionPosition = (action: number) => position(action);

/** One line of text for a cell: line breaks and runs of spaces become one space, cut to the cell's size. */
export function cleanGoalGridText(value: string): string {
  // eslint-disable-next-line no-control-regex
  const oneLine = value.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/ {2,}/g, " ");
  // Whole characters only. An emoji is two units: one cut in half at the 80th, or half of one pasted
  // in, is text the database refuses to store. A stray half is dropped, and the cut stops before a pair.
  let text = "";
  for (const character of oneLine) {
    if (!isWellFormedGoalGridText(character)) continue;
    if (text.length + character.length > GOAL_GRID_CELL_MAX) break;
    text += character;
  }
  return text;
}

/** No half of a surrogate pair on its own (what String.prototype.isWellFormed checks, for browsers without it). */
export function isWellFormedGoalGridText(value: string): boolean {
  for (let index = 0; index < value.length; index++) {
    const unit = value.charCodeAt(index);
    if (unit >= 0xd800 && unit <= 0xdbff) {
      const next = value.charCodeAt(index + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false;
      index++;
    } else if (unit >= 0xdc00 && unit <= 0xdfff) return false;
  }
  return true;
}

export const goalGridFilled = (text: string) => text.trim().length > 0;

export function goalGridCellText(grid: GoalGrid, cell: GoalGridCell): string {
  if (cell.kind === "goal") return grid.goal;
  if (cell.kind === "area") return grid.areas[cell.area].name;
  return grid.areas[cell.area].actions[cell.action].t;
}

const withArea = (grid: GoalGrid, area: number, change: (current: GoalGridArea) => GoalGridArea): GoalGrid => ({ ...grid, areas: grid.areas.map((current, index) => (index === area ? change(current) : current)) });
const withAction = (grid: GoalGrid, area: number, action: number, change: (current: GoalGridAction) => GoalGridAction): GoalGrid =>
  withArea(grid, area, (current) => ({ ...current, actions: current.actions.map((item, index) => (index === action ? change(item) : item)) }));

/** A new grid with one cell's text changed. An action that is emptied is no longer done. */
export function setGoalGridCellText(grid: GoalGrid, cell: GoalGridCell, value: string): GoalGrid {
  const text = cleanGoalGridText(value);
  if (cell.kind === "goal") return { ...grid, goal: text };
  if (cell.kind === "area") return withArea(grid, cell.area, (current) => ({ ...current, name: text }));
  return withAction(grid, cell.area, cell.action, (current) => ({ t: text, d: current.d && goalGridFilled(text) }));
}

/** Marks an action done, or not done. An empty action cannot be done. */
export function toggleGoalGridDone(grid: GoalGrid, area: number, action: number): GoalGrid {
  return withAction(grid, area, action, (current) => ({ ...current, d: goalGridFilled(current.t) && !current.d }));
}

/** Cells filled, of 81. An area's name fills two cells: its place in the centre block and the middle of its own block. */
export function goalGridFilledCount(grid: GoalGrid): number {
  let count = goalGridFilled(grid.goal) ? 1 : 0;
  for (const area of grid.areas) count += (goalGridFilled(area.name) ? 2 : 0) + area.actions.filter((action) => goalGridFilled(action.t)).length;
  return count;
}

/** Actions written and actions done, for the whole grid or one area. */
export function goalGridActionCounts(grid: GoalGrid, area?: number): { written: number; done: number } {
  const actions = (area === undefined ? grid.areas : [grid.areas[area]]).flatMap((item) => item.actions).filter((action) => goalGridFilled(action.t));
  return { written: actions.length, done: actions.filter((action) => action.d).length };
}

export const goalGridIsEmpty = (grid: GoalGrid) => goalGridFilledCount(grid) === 0;

/** The first area with no name, or null when all eight are named. */
export function nextEmptyGoalGridArea(grid: GoalGrid): number | null {
  const index = grid.areas.findIndex((area) => !goalGridFilled(area.name));
  return index < 0 ? null : index;
}

/** The first empty action of an area, or null when all eight are written. */
export function nextEmptyGoalGridAction(grid: GoalGrid, area: number): number | null {
  const index = grid.areas[area]?.actions.findIndex((action) => !goalGridFilled(action.t)) ?? -1;
  return index < 0 ? null : index;
}

export type GoalGridAdd = { grid: GoalGrid; cell: GoalGridCell } | null;

/**
 * Puts a suggested area in the next empty area cell. Null when all eight are named (or the text is
 * empty): a filled cell is never written over here. Replacing one is the member's own, separate choice.
 */
export function addGoalGridArea(grid: GoalGrid, value: string): GoalGridAdd {
  const area = nextEmptyGoalGridArea(grid);
  const text = cleanGoalGridText(value).trim();
  if (area === null || !text) return null;
  const cell: GoalGridCell = { kind: "area", area };
  return { grid: setGoalGridCellText(grid, cell, text), cell };
}

/** Puts a suggested action in the area's next empty action cell. Null when the area's eight are written. */
export function addGoalGridAction(grid: GoalGrid, area: number, value: string): GoalGridAdd {
  if (!inEight(area)) return null;
  const action = nextEmptyGoalGridAction(grid, area);
  const text = cleanGoalGridText(value).trim();
  if (action === null || !text) return null;
  const cell: GoalGridCell = { kind: "action", area, action };
  return { grid: setGoalGridCellText(grid, cell, text), cell };
}

/** The member chose to replace a filled cell with a suggestion. A replaced action starts as not done. */
export function replaceGoalGridCell(grid: GoalGrid, cell: GoalGridCell, value: string): GoalGrid {
  const text = cleanGoalGridText(value).trim();
  if (!text) return grid;
  const next = setGoalGridCellText(grid, cell, text);
  return cell.kind === "action" ? withAction(next, cell.area, cell.action, (current) => ({ ...current, d: false })) : next;
}

export const goalGridBytes = (grid: GoalGrid) => new TextEncoder().encode(JSON.stringify(grid)).length;

const isRecord = (value: unknown): value is Record<string, unknown> => !!value && typeof value === "object" && !Array.isArray(value);
const hasOnly = (value: Record<string, unknown>, keys: string[]) => Object.keys(value).length === keys.length && keys.every((key) => key in value);
const isCellText = (value: unknown): value is string => typeof value === "string" && value.length <= GOAL_GRID_CELL_MAX && isWellFormedGoalGridText(value) && cleanGoalGridText(value) === value;

/**
 * A grid from outside (a request, a saved row), or null when it is not exactly a grid: the version,
 * the goal, eight areas of eight actions, no other fields, every text one line of at most 80
 * characters made of whole characters, and the whole thing within the size cap. Nothing is repaired except one thing a
 * client cannot be trusted with: an empty action is never done.
 */
export function parseGoalGrid(value: unknown): GoalGrid | null {
  if (!isRecord(value) || !hasOnly(value, ["v", "goal", "areas"]) || value.v !== 1 || !isCellText(value.goal)) return null;
  if (!Array.isArray(value.areas) || value.areas.length !== GOAL_GRID_AREAS) return null;
  const areas: GoalGridArea[] = [];
  for (const area of value.areas as unknown[]) {
    if (!isRecord(area) || !hasOnly(area, ["name", "actions"]) || !isCellText(area.name)) return null;
    if (!Array.isArray(area.actions) || area.actions.length !== GOAL_GRID_ACTIONS) return null;
    const actions: GoalGridAction[] = [];
    for (const action of area.actions as unknown[]) {
      if (!isRecord(action) || !hasOnly(action, ["t", "d"]) || !isCellText(action.t) || typeof action.d !== "boolean") return null;
      actions.push({ t: action.t, d: action.d && goalGridFilled(action.t) });
    }
    areas.push({ name: area.name, actions });
  }
  const grid: GoalGrid = { v: 1, goal: value.goal, areas };
  return goalGridBytes(grid) <= GOAL_GRID_MAX_BYTES ? grid : null;
}

export type GoalGridMove = "up" | "down" | "left" | "right" | "next" | "previous";

/**
 * Where a key press lands, as a block and a position. The arrows move across the whole 9x9 and stop
 * at its edges. "next" and "previous" (Enter and Shift+Enter) walk the cells of a block in reading
 * order, then go on to the next block, and stop at the grid's first and last cell.
 */
export function moveInGoalGrid(block: number, pos: number, move: GoalGridMove): { block: number; pos: number } {
  if (!inNine(block) || !inNine(pos)) return { block: GOAL_GRID_CENTRE, pos: GOAL_GRID_CENTRE };
  if (move === "next" || move === "previous") {
    const index = block * 9 + pos + (move === "next" ? 1 : -1);
    return index < 0 || index >= GOAL_GRID_CELLS ? { block, pos } : { block: Math.floor(index / 9), pos: index % 9 };
  }
  let row = Math.floor(block / 3) * 3 + Math.floor(pos / 3);
  let column = (block % 3) * 3 + (pos % 3);
  if (move === "up") row -= 1;
  if (move === "down") row += 1;
  if (move === "left") column -= 1;
  if (move === "right") column += 1;
  if (row < 0 || row > 8 || column < 0 || column > 8) return { block, pos };
  return { block: Math.floor(row / 3) * 3 + Math.floor(column / 3), pos: (row % 3) * 3 + (column % 3) };
}
