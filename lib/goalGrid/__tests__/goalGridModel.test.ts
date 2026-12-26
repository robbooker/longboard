import { describe, expect, it } from "vitest";
import {
  GOAL_GRID_CELL_MAX,
  GOAL_GRID_MAX_BYTES,
  addGoalGridAction,
  addGoalGridArea,
  cleanGoalGridText,
  emptyGoalGrid,
  goalGridActionCounts,
  goalGridBytes,
  goalGridCellAt,
  goalGridCellText,
  goalGridFilledCount,
  isWellFormedGoalGridText,
  moveInGoalGrid,
  nextEmptyGoalGridAction,
  nextEmptyGoalGridArea,
  parseGoalGrid,
  replaceGoalGridCell,
  setGoalGridCellText,
  toggleGoalGridDone,
  type GoalGrid,
  type GoalGridCell,
} from "@/lib/goalGrid/model";

const at = (block: number, pos: number) => goalGridCellAt(block, pos) as GoalGridCell;
const full = (): GoalGrid => ({ v: 1, goal: "Goal", areas: Array.from({ length: 8 }, (_, a) => ({ name: `Area ${a}`, actions: Array.from({ length: 8 }, (_, i) => ({ t: `Action ${a}.${i}`, d: false })) })) });
const copy = (grid: GoalGrid) => JSON.parse(JSON.stringify(grid));

describe("the 9x9", () => {
  it("has one goal, eight areas shown twice each, and sixty-four actions", () => {
    const kinds = { goal: 0, area: 0, action: 0 };
    const actions = new Set<string>();
    for (let block = 0; block < 9; block++)
      for (let pos = 0; pos < 9; pos++) {
        const cell = at(block, pos);
        kinds[cell.kind]++;
        if (cell.kind === "action") actions.add(`${cell.area}.${cell.action}`);
      }
    expect(kinds).toEqual({ goal: 1, area: 16, action: 64 });
    expect(actions.size).toBe(64);
    expect(at(4, 4)).toEqual({ kind: "goal" });
    expect(goalGridCellAt(9, 0)).toBeNull();
    expect(goalGridCellAt(0, -1)).toBeNull();
  });

  it("links an area's cell in the centre block to the middle of its own block, both ways", () => {
    // Area 0: top left of the centre block, and the middle of block 0. Area 4 comes after the centre: block 5.
    expect(at(4, 0)).toEqual({ kind: "area", area: 0 });
    expect(at(0, 4)).toEqual({ kind: "area", area: 0 });
    expect(at(4, 5)).toEqual({ kind: "area", area: 4 });
    expect(at(5, 4)).toEqual({ kind: "area", area: 4 });
    expect(at(8, 4)).toEqual({ kind: "area", area: 7 });
    let grid = setGoalGridCellText(emptyGoalGrid(), at(4, 5), "Sleep");
    expect(goalGridCellText(grid, at(5, 4))).toBe("Sleep");
    grid = setGoalGridCellText(grid, at(5, 4), "Rest");
    expect(goalGridCellText(grid, at(4, 5))).toBe("Rest");
    expect(grid.areas.map((area) => area.name)).toEqual(["", "", "", "", "Rest", "", "", ""]);
    // An action in block 5 belongs to that same area.
    grid = setGoalGridCellText(grid, at(5, 0), "Dark room");
    expect(grid.areas[4].actions[0]).toEqual({ t: "Dark room", d: false });
    expect(at(5, 8)).toEqual({ kind: "action", area: 4, action: 7 });
  });

  it("never changes the grid it was given", () => {
    const grid = emptyGoalGrid();
    const before = copy(grid);
    setGoalGridCellText(grid, at(4, 4), "Goal");
    setGoalGridCellText(grid, at(0, 0), "Act");
    toggleGoalGridDone(grid, 0, 0);
    addGoalGridArea(grid, "Money");
    expect(grid).toEqual(before);
  });

  it("keeps a cell to one line of at most 80 characters", () => {
    expect(cleanGoalGridText("one\r\n two\tthree")).toBe("one two three");
    expect(cleanGoalGridText("x".repeat(200))).toHaveLength(GOAL_GRID_CELL_MAX);
    expect(goalGridCellText(setGoalGridCellText(emptyGoalGrid(), at(4, 4), "a\nb"), at(4, 4))).toBe("a b");
  });

  it("cuts on whole characters: an emoji at the 80th place is never cut in half, and a stray half is dropped", () => {
    const smile = "\ud83d\ude00";
    // 79 letters and an emoji is 81 units: the emoji does not fit, so it goes whole.
    const cut = cleanGoalGridText("x".repeat(79) + smile);
    expect(cut).toBe("x".repeat(79));
    expect(isWellFormedGoalGridText(cut)).toBe(true);
    expect(cleanGoalGridText("x".repeat(78) + smile + "y")).toBe("x".repeat(78) + smile);
    expect(cleanGoalGridText(smile.repeat(60))).toBe(smile.repeat(40));
    // Half an emoji on its own (a bad paste, or a browser that cut at 80) is dropped.
    expect(cleanGoalGridText("a\ud83db")).toBe("ab");
    expect(cleanGoalGridText("a\ude00b")).toBe("ab");
    expect(isWellFormedGoalGridText("a\ud83d")).toBe(false);
    expect(isWellFormedGoalGridText("\ude00\ud83d")).toBe(false);
    expect(isWellFormedGoalGridText(`ok ${smile}`)).toBe(true);
    // What a cell ends up holding always passes the server's check and stores as JSON text.
    const grid = setGoalGridCellText(emptyGoalGrid(), at(4, 4), "x".repeat(79) + smile + "\ud83d");
    expect(parseGoalGrid(copy(grid))).toEqual(grid);
  });

  it("counts cells filled of 81: an area's name fills its two cells", () => {
    expect(goalGridFilledCount(emptyGoalGrid())).toBe(0);
    let grid = setGoalGridCellText(emptyGoalGrid(), at(4, 4), "Goal");
    expect(goalGridFilledCount(grid)).toBe(1);
    grid = setGoalGridCellText(grid, at(4, 0), "Sleep");
    expect(goalGridFilledCount(grid)).toBe(3);
    grid = setGoalGridCellText(grid, at(0, 0), "Dark room");
    grid = setGoalGridCellText(grid, at(0, 1), "   ");
    expect(goalGridFilledCount(grid)).toBe(4);
    expect(goalGridFilledCount(full())).toBe(81);
  });

  it("marks a written action done and back, never an empty one, and an emptied action is no longer done", () => {
    let grid = setGoalGridCellText(emptyGoalGrid(), at(0, 0), "Dark room");
    grid = toggleGoalGridDone(grid, 0, 0);
    expect(grid.areas[0].actions[0].d).toBe(true);
    expect(goalGridActionCounts(grid)).toEqual({ written: 1, done: 1 });
    expect(goalGridActionCounts(grid, 1)).toEqual({ written: 0, done: 0 });
    expect(toggleGoalGridDone(grid, 0, 0).areas[0].actions[0].d).toBe(false);
    expect(toggleGoalGridDone(grid, 0, 1).areas[0].actions[1].d).toBe(false);
    expect(setGoalGridCellText(grid, at(0, 0), " ").areas[0].actions[0].d).toBe(false);
  });
});

describe("adding a suggestion", () => {
  it("puts an area in the next empty area cell, skipping filled ones", () => {
    let grid = setGoalGridCellText(emptyGoalGrid(), at(4, 0), "Sleep");
    grid = setGoalGridCellText(grid, at(4, 2), "Money");
    expect(nextEmptyGoalGridArea(grid)).toBe(1);
    const first = addGoalGridArea(grid, "  Food \n");
    expect(first?.cell).toEqual({ kind: "area", area: 1 });
    const second = addGoalGridArea(first!.grid, "Joy");
    expect(second?.cell).toEqual({ kind: "area", area: 3 });
    expect(second!.grid.areas.map((area) => area.name)).toEqual(["Sleep", "Food", "Money", "Joy", "", "", "", ""]);
  });

  it("puts an action in that area's next empty action cell", () => {
    let grid = setGoalGridCellText(emptyGoalGrid(), { kind: "action", area: 2, action: 0 }, "Budget");
    expect(nextEmptyGoalGridAction(grid, 2)).toBe(1);
    const added = addGoalGridAction(grid, 2, "Save 10%");
    expect(added?.cell).toEqual({ kind: "action", area: 2, action: 1 });
    grid = added!.grid;
    expect(grid.areas[2].actions.slice(0, 3)).toEqual([{ t: "Budget", d: false }, { t: "Save 10%", d: false }, { t: "", d: false }]);
    expect(grid.areas[1].actions.every((action) => action.t === "")).toBe(true);
  });

  it("never writes over a filled cell: a full grid, a full area, empty text and a bad area all add nothing", () => {
    const grid = full();
    expect(addGoalGridArea(grid, "New area")).toBeNull();
    expect(addGoalGridAction(grid, 3, "New action")).toBeNull();
    expect(nextEmptyGoalGridArea(grid)).toBeNull();
    expect(nextEmptyGoalGridAction(grid, 3)).toBeNull();
    expect(addGoalGridArea(emptyGoalGrid(), "   ")).toBeNull();
    expect(addGoalGridAction(emptyGoalGrid(), 8, "x")).toBeNull();
    expect(addGoalGridAction(emptyGoalGrid(), 1.5, "x")).toBeNull();
    expect(grid).toEqual(full());
  });

  it("replaces a cell only when asked to, and a replaced action starts as not done", () => {
    let grid = toggleGoalGridDone(full(), 3, 2);
    grid = replaceGoalGridCell(grid, { kind: "action", area: 3, action: 2 }, "Walk 20 minutes");
    expect(grid.areas[3].actions[2]).toEqual({ t: "Walk 20 minutes", d: false });
    expect(replaceGoalGridCell(grid, { kind: "area", area: 0 }, "Health").areas[0].name).toBe("Health");
    expect(replaceGoalGridCell(grid, { kind: "area", area: 0 }, "  ")).toBe(grid);
  });
});

describe("checking a grid from outside", () => {
  it("accepts an empty grid and a full one, and returns the same grid", () => {
    expect(parseGoalGrid(copy(emptyGoalGrid()))).toEqual(emptyGoalGrid());
    expect(parseGoalGrid(copy(full()))).toEqual(full());
  });

  it("refuses anything that is not exactly a grid", () => {
    const change = (edit: (grid: any) => void) => {
      const grid = copy(full());
      edit(grid);
      return parseGoalGrid(grid);
    };
    for (const value of [null, undefined, "grid", 7, [], {}]) expect(parseGoalGrid(value)).toBeNull();
    expect(change((g) => (g.v = 2))).toBeNull();
    expect(change((g) => delete g.goal)).toBeNull();
    expect(change((g) => (g.goal = 5))).toBeNull();
    expect(change((g) => (g.extra = "x"))).toBeNull();
    expect(change((g) => g.areas.pop())).toBeNull();
    expect(change((g) => g.areas.push(g.areas[0]))).toBeNull();
    expect(change((g) => (g.areas = "none"))).toBeNull();
    expect(change((g) => (g.areas[2] = null))).toBeNull();
    expect(change((g) => (g.areas[2].owner = "someone"))).toBeNull();
    expect(change((g) => (g.areas[2].name = ["x"]))).toBeNull();
    expect(change((g) => g.areas[2].actions.pop())).toBeNull();
    expect(change((g) => (g.areas[2].actions[0] = "do it"))).toBeNull();
    expect(change((g) => (g.areas[2].actions[0].d = "yes"))).toBeNull();
    expect(change((g) => (g.areas[2].actions[0].note = "x"))).toBeNull();
    expect(change((g) => delete g.areas[2].actions[0].d)).toBeNull();
  });

  it("refuses a cell that is too long or more than one line", () => {
    const withGoal = (goal: string) => parseGoalGrid({ ...copy(emptyGoalGrid()), goal });
    expect(withGoal("x".repeat(GOAL_GRID_CELL_MAX))).not.toBeNull();
    expect(withGoal("x".repeat(GOAL_GRID_CELL_MAX + 1))).toBeNull();
    expect(withGoal("two\nlines")).toBeNull();
    expect(withGoal("a\u0000b")).toBeNull();
    // Half an emoji: the database would refuse it, so the check does first.
    expect(withGoal("half \ud83d")).toBeNull();
    expect(withGoal("\ude00 half")).toBeNull();
    expect(withGoal("x".repeat(79) + "\ud83d")).toBeNull();
    expect(withGoal("whole \ud83d\ude00")).not.toBeNull();
  });

  it("never keeps an empty action as done", () => {
    const grid = copy(emptyGoalGrid());
    grid.areas[0].actions[0] = { t: " ", d: true };
    grid.areas[0].actions[1] = { t: "Read", d: true };
    const parsed = parseGoalGrid(grid)!;
    expect(parsed.areas[0].actions[0].d).toBe(false);
    expect(parsed.areas[0].actions[1].d).toBe(true);
  });

  it("holds every grid under the size cap: the widest full grid fits, and the cap is what the check uses", () => {
    // 80 characters of the widest kind (three bytes each) in all 73 texts.
    const wide = "\u20ac".repeat(GOAL_GRID_CELL_MAX);
    const widest: GoalGrid = { v: 1, goal: wide, areas: Array.from({ length: 8 }, () => ({ name: wide, actions: Array.from({ length: 8 }, () => ({ t: wide, d: true })) })) };
    expect(goalGridBytes(widest)).toBeGreaterThan(17_000);
    expect(goalGridBytes(widest)).toBeLessThanOrEqual(GOAL_GRID_MAX_BYTES);
    expect(parseGoalGrid(copy(widest))).toEqual(widest);
    expect(goalGridBytes(emptyGoalGrid())).toBeLessThan(2_000);
    // Pairs of surrogates count two characters and four bytes, so they cannot pass the cap either.
    const emoji = "\ud83d\ude00".repeat(GOAL_GRID_CELL_MAX / 2);
    const emojis: GoalGrid = { v: 1, goal: emoji, areas: Array.from({ length: 8 }, () => ({ name: emoji, actions: Array.from({ length: 8 }, () => ({ t: emoji, d: true })) })) };
    expect(goalGridBytes(emojis)).toBeLessThanOrEqual(GOAL_GRID_MAX_BYTES);
  });
});

describe("moving with the keyboard", () => {
  it("moves across the whole 9x9 with the arrows, from one block into the next", () => {
    expect(moveInGoalGrid(4, 4, "up")).toEqual({ block: 4, pos: 1 });
    expect(moveInGoalGrid(4, 1, "up")).toEqual({ block: 1, pos: 7 });
    expect(moveInGoalGrid(4, 5, "right")).toEqual({ block: 5, pos: 3 });
    expect(moveInGoalGrid(0, 2, "right")).toEqual({ block: 1, pos: 0 });
    expect(moveInGoalGrid(3, 6, "down")).toEqual({ block: 6, pos: 0 });
    expect(moveInGoalGrid(8, 0, "left")).toEqual({ block: 7, pos: 2 });
  });

  it("stops at the edges of the grid", () => {
    expect(moveInGoalGrid(0, 0, "up")).toEqual({ block: 0, pos: 0 });
    expect(moveInGoalGrid(0, 0, "left")).toEqual({ block: 0, pos: 0 });
    expect(moveInGoalGrid(8, 8, "down")).toEqual({ block: 8, pos: 8 });
    expect(moveInGoalGrid(8, 8, "right")).toEqual({ block: 8, pos: 8 });
  });

  it("walks a block in reading order with Enter, then goes on to the next block", () => {
    expect(moveInGoalGrid(0, 0, "next")).toEqual({ block: 0, pos: 1 });
    expect(moveInGoalGrid(0, 8, "next")).toEqual({ block: 1, pos: 0 });
    expect(moveInGoalGrid(1, 0, "previous")).toEqual({ block: 0, pos: 8 });
    expect(moveInGoalGrid(8, 8, "next")).toEqual({ block: 8, pos: 8 });
    expect(moveInGoalGrid(0, 0, "previous")).toEqual({ block: 0, pos: 0 });
  });
});
