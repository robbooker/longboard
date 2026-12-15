import { describe, expect, it } from "vitest";
import examplePuzzle from "./fixtures/crossword-example.json";
import {
  cleanLetters,
  countFilledLetters,
  crosswordNumbering,
  emptyLetters,
  formatCrosswordTime,
  formatPublishDate,
  getActiveClue,
  initialSelection,
  isGridFull,
  isPublished,
  isSolved,
  moveByArrow,
  nextCellAfterType,
  nextUnfinishedClue,
  pickFurtherProgress,
  progressStatus,
  selectCell,
  solutionLetters,
  stepBackspace,
  stepClue,
  toggleDirection,
  validateCrossword,
  type CrosswordPuzzleInput,
} from "@/lib/crossword";

function cloneExample(): CrosswordPuzzleInput {
  return {
    size: examplePuzzle.size,
    grid: [...examplePuzzle.grid],
    across: examplePuzzle.across.map((c) => ({ ...c })),
    down: examplePuzzle.down.map((c) => ({ ...c })),
  };
}

describe("validateCrossword", () => {
  it("accepts the real fixture puzzle (ignoring extra theme fields)", () => {
    expect(validateCrossword(examplePuzzle)).toEqual([]);
  });

  it("reports non-square grid, size mismatch, and invalid characters", () => {
    const wrongSize = cloneExample();
    wrongSize.size = 7;
    expect(validateCrossword(wrongSize).some((m) => /rows/i.test(m))).toBe(true);

    const badChar = cloneExample();
    badChar.grid[0] = "rid#ERAS";
    expect(validateCrossword(badChar).some((m) => /invalid characters/i.test(m))).toBe(true);
  });

  it("reports an unchecked cell", () => {
    // 5x5 grid with a single cell at (0,0) only belonging to Across (black square below it).
    const broken: CrosswordPuzzleInput = {
      size: 5,
      grid: [
        "APPLE",
        "#POOL",
        "#AREA",
        "#RATE",
        "#EATS",
      ],
      across: [
        { num: 1, row: 0, col: 0, answer: "APPLE", clue: "Fruit" },
        { num: 6, row: 1, col: 1, answer: "POOL", clue: "Swim spot" },
        { num: 7, row: 2, col: 1, answer: "AREA", clue: "Region" },
        { num: 8, row: 3, col: 1, answer: "RATE", clue: "Pace" },
        { num: 9, row: 4, col: 1, answer: "EATS", clue: "Dines" },
      ],
      down: [
        { num: 2, row: 0, col: 1, answer: "PPARE", clue: "Test word" },
        { num: 3, row: 0, col: 2, answer: "PORAT", clue: "Test word" },
        { num: 4, row: 0, col: 3, answer: "LEATS", clue: "Test word" },
        { num: 5, row: 0, col: 4, answer: "ELATE", clue: "Test word" },
      ],
    };
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /unchecked cell at row 0, col 0/i.test(m))).toBe(true);
  });

  it("reports a 2-letter word", () => {
    const broken = cloneExample();
    // Put a black square at (0,2) so 1-Across becomes "RI" (2 letters).
    broken.grid[0] = "RI##ERAS";
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /shorter than 3 letters/i.test(m))).toBe(true);
  });

  it("reports a disconnected white region", () => {
    // Two separate 3x3 blocks separated by a full black row and column.
    const broken: CrosswordPuzzleInput = {
      size: 7,
      grid: [
        "CAT####",
        "ARE####",
        "TEN####",
        "#######",
        "####DOG",
        "####ONE",
        "####GET",
      ],
      across: [],
      down: [],
    };
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /connected region/i.test(m))).toBe(true);
  });

  it("reports answer mismatch between grid and clue entry", () => {
    const broken = cloneExample();
    broken.across[0].answer = "ROD";
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /does not match grid/i.test(m))).toBe(true);
  });

  it("reports wrong clue numbering", () => {
    const broken = cloneExample();
    broken.across[1].num = 99;
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /has number 99, expected 4/i.test(m))).toBe(true);
  });

  it("reports duplicate answers", () => {
    const broken = cloneExample();
    // Make 20-Across and 1-Across share the same answer by altering grid + clue, or duplicate entry check.
    broken.down[0].answer = "RID";
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /duplicate answer "RID"/i.test(m))).toBe(true);
  });

  it("reports a clue that contains its own answer", () => {
    const broken = cloneExample();
    broken.across[4].clue = "An increase from $20 to $25 a share";
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /contains its own answer "INCREASE"/i.test(m))).toBe(true);
  });
});

describe("crosswordNumbering", () => {
  it("computes standard numbering matching the fixture puzzle", () => {
    const num = crosswordNumbering(examplePuzzle.grid);
    expect(num.across).toEqual(
      examplePuzzle.across.map(({ num: n, row, col, answer }) => ({ num: n, row, col, answer })),
    );
    expect(num.down).toEqual(
      examplePuzzle.down.map(({ num: n, row, col, answer }) => ({ num: n, row, col, answer })),
    );
    expect(num.cellNumbers[0][0]).toBe(1);
    expect(num.cellNumbers[3][2]).toBe(12);
    expect(num.cellNumbers[7][5]).toBe(21);
  });
});

describe("isPublished (New York calendar date)", () => {
  it("publishes at 12:00 am New York time during EST (winter)", () => {
    // Sunday 2026-12-20 00:00:00 EST is 2026-12-20T05:00:00Z.
    expect(isPublished("2026-12-20", new Date("2026-12-20T04:59:59Z"))).toBe(false);
    expect(isPublished("2026-12-20", new Date("2026-12-20T05:00:00Z"))).toBe(true);
  });

  it("publishes at 12:00 am New York time during EDT (summer)", () => {
    // Sunday 2026-06-14 00:00:00 EDT is 2026-06-14T04:00:00Z.
    expect(isPublished("2026-06-14", new Date("2026-06-14T03:59:59Z"))).toBe(false);
    expect(isPublished("2026-06-14", new Date("2026-06-14T04:00:00Z"))).toBe(true);
  });

  it("handles DST transition Sundays accurately", () => {
    // Spring forward Sunday 2026-03-08: midnight is still EST (UTC-5 -> 05:00:00Z).
    expect(isPublished("2026-03-08", new Date("2026-03-08T04:59:59Z"))).toBe(false);
    expect(isPublished("2026-03-08", new Date("2026-03-08T05:00:00Z"))).toBe(true);
    // Fall back Sunday 2026-11-01: midnight is still EDT (UTC-4 -> 04:00:00Z).
    expect(isPublished("2026-11-01", new Date("2026-11-01T03:59:59Z"))).toBe(false);
    expect(isPublished("2026-11-01", new Date("2026-11-01T04:00:00Z"))).toBe(true);
  });

  it("rejects invalid date formats and formats publish dates and times", () => {
    expect(isPublished("not-a-date", new Date("2026-12-20T12:00:00Z"))).toBe(false);
    expect(formatPublishDate("2026-12-20")).toBe("Sunday, December 20");
    expect(formatCrosswordTime(252)).toBe("4:12");
    expect(formatCrosswordTime(5)).toBe("0:05");
  });
});

describe("letters helpers", () => {
  const grid = examplePuzzle.grid;

  it("builds emptyLetters with dots for white cells and # for black cells", () => {
    const empty = emptyLetters(grid);
    expect(empty.length).toBe(64);
    expect(empty.slice(0, 8)).toBe("...#....");
    expect(countFilledLetters(grid, empty)).toBe(0);
    expect(isSolved(grid, empty)).toBe(false);
    expect(isGridFull(grid, empty)).toBe(false);
  });

  it("cleanLetters uppercases, forces black cells to #, and rejects invalid lengths or characters", () => {
    const sol = solutionLetters(grid);
    const lowerWithDotsOnBlack = sol.toLowerCase().replace(/#/g, ".");
    expect(cleanLetters(grid, lowerWithDotsOnBlack)).toBe(sol);

    // Wrong length
    expect(cleanLetters(grid, "ABC")).toBeNull();
    // Invalid character
    expect(cleanLetters(grid, "1" + sol.slice(1))).toBeNull();
    // '#' placed on a white cell
    expect(cleanLetters(grid, "#" + sol.slice(1))).toBeNull();
  });

  it("detects solved, full-with-mistakes, and archive status", () => {
    const sol = solutionLetters(grid);
    expect(isSolved(grid, sol)).toBe(true);
    expect(isGridFull(grid, sol)).toBe(true);
    expect(progressStatus(grid, { letters: sol, solvedAt: "2026-12-20T12:00:00Z" })).toBe("solved");

    const almost = "X" + sol.slice(1);
    expect(isSolved(grid, almost)).toBe(false);
    expect(isGridFull(grid, almost)).toBe(true);
    expect(progressStatus(grid, { letters: almost, solvedAt: null })).toBe("started");
    expect(progressStatus(grid, null)).toBe("new");
  });
});

describe("pickFurtherProgress", () => {
  const grid = examplePuzzle.grid;
  const empty = emptyLetters(grid);
  const sol = solutionLetters(grid);
  const oneLetter = "R" + empty.slice(1);
  const threeLetters = "RID" + empty.slice(3);

  it("prefers solved over unsolved regardless of side", () => {
    const serverSolved = { letters: sol, seconds: 120, checks: 1, reveals: 0, solvedAt: "2026-12-20T12:00:00Z" };
    const localUnsolved = { letters: threeLetters, seconds: 150, checks: 2, reveals: 0, solvedAt: null };
    expect(pickFurtherProgress(grid, serverSolved, localUnsolved).solvedAt).toBe("2026-12-20T12:00:00Z");

    const localSolved = { letters: sol, seconds: 90, checks: 0, reveals: 1, solvedAt: "2026-12-20T12:01:00Z" };
    const serverUnsolved = { letters: oneLetter, seconds: 100, checks: 2, reveals: 0, solvedAt: null };
    const picked = pickFurtherProgress(grid, serverUnsolved, localSolved);
    expect(picked.letters).toBe(sol);
    expect(picked.seconds).toBe(100);
    expect(picked.checks).toBe(2);
    expect(picked.reveals).toBe(1);
  });

  it("otherwise prefers whichever side has more filled cells while keeping max counters", () => {
    const server = { letters: oneLetter, seconds: 50, checks: 2, reveals: 0, solvedAt: null };
    const local = { letters: threeLetters, seconds: 40, checks: 1, reveals: 1, solvedAt: null };
    const picked = pickFurtherProgress(grid, server, local);
    expect(picked.letters).toBe(threeLetters);
    expect(picked.seconds).toBe(50);
    expect(picked.checks).toBe(2);
    expect(picked.reveals).toBe(1);
  });
});

describe("keyboard navigation pure functions", () => {
  const puzzle = cloneExample();
  const empty = emptyLetters(puzzle.grid);

  it("selectCell selects white cells, switches direction on re-tap, and ignores black squares", () => {
    const first = initialSelection(puzzle)!;
    expect(first).toEqual({ row: 0, col: 0, direction: "across" });
    // Re-tap toggles direction.
    expect(selectCell(puzzle.grid, first, 0, 0)).toEqual({ row: 0, col: 0, direction: "down" });
    // Black square (0, 3) is ignored.
    expect(selectCell(puzzle.grid, first, 0, 3)).toEqual(first);
    // Space toggles direction too.
    expect(toggleDirection(puzzle.grid, first)).toEqual({ row: 0, col: 0, direction: "down" });
  });

  it("nextCellAfterType steps through a word and jumps to the next unfinished clue when finished", () => {
    let sel = initialSelection(puzzle)!; // 1 Across: RID at (0,0)..(0,2)
    let letters = "R" + empty.slice(1);
    sel = nextCellAfterType(puzzle, sel, letters, true);
    expect(sel).toEqual({ row: 0, col: 1, direction: "across" });

    letters = "RI" + empty.slice(2);
    sel = nextCellAfterType(puzzle, sel, letters, true);
    expect(sel).toEqual({ row: 0, col: 2, direction: "across" });

    letters = "RID" + empty.slice(3);
    sel = nextCellAfterType(puzzle, sel, letters, true);
    // Word 1 Across finished -> jumps to 4 Across at (0,4)!
    expect(sel).toEqual({ row: 0, col: 4, direction: "across" });
    expect(getActiveClue(puzzle, sel)?.num).toBe(4);
  });

  it("moveByArrow switches direction first when pressing perpendicular to current direction", () => {
    const start = { row: 0, col: 0, direction: "across" as const };
    // ArrowDown while moving across switches to down on the same square first.
    const switched = moveByArrow(puzzle.grid, start, "ArrowDown");
    expect(switched).toEqual({ row: 0, col: 0, direction: "down" });
    // Pressing ArrowDown again moves to row 1.
    expect(moveByArrow(puzzle.grid, switched, "ArrowDown")).toEqual({ row: 1, col: 0, direction: "down" });
    // Pressing ArrowRight along across skips black square (0,3) to (0,4).
    expect(moveByArrow(puzzle.grid, { row: 0, col: 2, direction: "across" }, "ArrowRight")).toEqual({
      row: 0,
      col: 4,
      direction: "across",
    });
  });

  it("stepBackspace clears filled cells in place and steps back from empty cells", () => {
    const letters = "R." + empty.slice(2);
    // On filled cell (0,0), clears (0,0) and stays.
    expect(stepBackspace(puzzle, { row: 0, col: 0, direction: "across" }, letters)).toEqual({
      selection: { row: 0, col: 0, direction: "across" },
      clearIndex: 0,
    });
    // On empty cell (0,1), steps back to (0,0) and clears it.
    expect(stepBackspace(puzzle, { row: 0, col: 1, direction: "across" }, letters)).toEqual({
      selection: { row: 0, col: 0, direction: "across" },
      clearIndex: 0,
    });
  });

  it("stepClue and nextUnfinishedClue cycle cleanly across Across and Down clues", () => {
    const start = initialSelection(puzzle)!;
    const next = stepClue(puzzle, start, 1);
    expect(next).toEqual({ row: 0, col: 4, direction: "across" });
    const prev = stepClue(puzzle, start, -1);
    // Wraps to last Down clue (17 Down at row 5, col 7).
    expect(prev).toEqual({ row: 5, col: 7, direction: "down" });

    // If 4 Across is already filled, nextUnfinishedClue from 1 Across skips to 8 Across at (1,0).
    const withFourFilled = "RID#ERAS" + empty.slice(8);
    expect(nextUnfinishedClue(puzzle, start, withFourFilled)).toEqual({
      row: 1,
      col: 0,
      direction: "across",
    });
  });
});
