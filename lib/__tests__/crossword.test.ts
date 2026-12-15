import { describe, expect, it } from "vitest";
import examplePuzzle from "./fixtures/crossword-example.json";
import {
  CROSSWORD_MAX_COUNTER,
  CROSSWORD_MAX_SECONDS,
  cleanLetters,
  cleanRevealed,
  countFilledLetters,
  crosswordNumbering,
  emptyLetters,
  emptyRevealed,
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
  parseCrosswordInt,
  pickFurtherProgress,
  progressStatus,
  revealedSetFromString,
  revealedStringFromSet,
  selectCell,
  solutionLetters,
  stepBackspace,
  stepClue,
  stepEmptyCell,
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
    broken.grid[0] = "RI##ERAS";
    const problems = validateCrossword(broken);
    expect(problems.some((m) => /shorter than 3 letters/i.test(m))).toBe(true);
  });

  it("reports a disconnected white region", () => {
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
    expect(isPublished("2026-12-20", new Date("2026-12-20T04:59:59Z"))).toBe(false);
    expect(isPublished("2026-12-20", new Date("2026-12-20T05:00:00Z"))).toBe(true);
  });

  it("publishes at 12:00 am New York time during EDT (summer)", () => {
    expect(isPublished("2026-06-14", new Date("2026-06-14T03:59:59Z"))).toBe(false);
    expect(isPublished("2026-06-14", new Date("2026-06-14T04:00:00Z"))).toBe(true);
  });

  it("handles DST transition Sundays accurately", () => {
    expect(isPublished("2026-03-08", new Date("2026-03-08T04:59:59Z"))).toBe(false);
    expect(isPublished("2026-03-08", new Date("2026-03-08T05:00:00Z"))).toBe(true);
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

describe("letters, revealed, and bounds helpers", () => {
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
    expect(cleanLetters(grid, "ABC")).toBeNull();
    expect(cleanLetters(grid, "1" + sol.slice(1))).toBeNull();
    expect(cleanLetters(grid, "#" + sol.slice(1))).toBeNull();
  });

  it("cleanRevealed validates 0/1 bitstrings and forces black squares to 0", () => {
    const emptyRev = emptyRevealed(grid);
    expect(emptyRev).toBe("0".repeat(64));
    expect(cleanRevealed(grid, "")).toBe(emptyRev);
    // Index 3 is a black square (#) -> forced to '0'; index 0 is white -> stays '1'.
    const withBlackSet = "1001" + "0".repeat(60);
    expect(cleanRevealed(grid, withBlackSet)).toBe("1000" + "0".repeat(60));
    expect(cleanRevealed(grid, "102" + "0".repeat(61))).toBeNull();
    expect(cleanRevealed(grid, "101")).toBeNull();

    const set = revealedSetFromString("101" + "0".repeat(61));
    expect([...set]).toEqual([0, 2]);
    expect(revealedStringFromSet(grid, new Set([0, 2, 3]))).toBe("1010" + "0".repeat(60));
  });

  it("parseCrosswordInt enforces integer bounds and rejects NaN, Infinity, floats, and negatives", () => {
    expect(parseCrosswordInt(0, CROSSWORD_MAX_SECONDS)).toBe(0);
    expect(parseCrosswordInt(86_400, CROSSWORD_MAX_SECONDS)).toBe(86_400);
    expect(parseCrosswordInt(86_401, CROSSWORD_MAX_SECONDS)).toBeNull();
    expect(parseCrosswordInt(10_000, CROSSWORD_MAX_COUNTER)).toBe(10_000);
    expect(parseCrosswordInt(10_001, CROSSWORD_MAX_COUNTER)).toBeNull();
    expect(parseCrosswordInt(-1, CROSSWORD_MAX_COUNTER)).toBeNull();
    expect(parseCrosswordInt(1.5, CROSSWORD_MAX_COUNTER)).toBeNull();
    expect(parseCrosswordInt(Number.NaN, CROSSWORD_MAX_COUNTER)).toBeNull();
    expect(parseCrosswordInt(Number.POSITIVE_INFINITY, CROSSWORD_MAX_COUNTER)).toBeNull();
    expect(parseCrosswordInt("12", CROSSWORD_MAX_COUNTER)).toBeNull();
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

describe("pickFurtherProgress (solved wins, otherwise most recently changed)", () => {
  const grid = examplePuzzle.grid;
  const empty = emptyLetters(grid);
  const emptyRev = emptyRevealed(grid);
  const sol = solutionLetters(grid);
  const twoLetters = "RI." + empty.slice(3);
  const threeLetters = "RID" + empty.slice(3);

  it("prefers solved over unsolved even if the unsolved copy has a newer timestamp", () => {
    const serverSolved = {
      letters: sol,
      revealed: emptyRev,
      seconds: 120,
      checks: 1,
      reveals: 0,
      solvedAt: "2026-12-20T12:00:00Z",
      updatedAt: "2026-12-20T12:00:00Z",
    };
    const localNewerUnsolved = {
      letters: empty,
      revealed: emptyRev,
      seconds: 150,
      checks: 2,
      reveals: 0,
      solvedAt: null,
      changedAt: "2026-12-20T12:05:00Z",
    };
    const picked = pickFurtherProgress(grid, serverSolved, localNewerUnsolved);
    expect(picked.solvedAt).toBe("2026-12-20T12:00:00Z");
    expect(picked.letters).toBe(sol);
    expect(picked.seconds).toBe(120);

    const localSolved = {
      letters: sol,
      revealed: emptyRev,
      seconds: 90,
      checks: 0,
      reveals: 1,
      solvedAt: "2026-12-20T12:01:00Z",
      changedAt: "2026-12-20T12:01:00Z",
    };
    const serverUnsolved = {
      letters: threeLetters,
      revealed: emptyRev,
      seconds: 100,
      checks: 2,
      reveals: 0,
      solvedAt: null,
      updatedAt: "2026-12-20T12:02:00Z",
    };
    const pickedLocal = pickFurtherProgress(grid, serverUnsolved, localSolved);
    expect(pickedLocal.letters).toBe(sol);
    expect(pickedLocal.seconds).toBe(100);
    expect(pickedLocal.checks).toBe(2);
    expect(pickedLocal.reveals).toBe(1);
  });

  it("uses the most recently changed copy so Clear puzzle and deletions are not undone", () => {
    const serverOlder = {
      letters: threeLetters,
      revealed: "100" + "0".repeat(61),
      seconds: 50,
      checks: 2,
      reveals: 1,
      solvedAt: null,
      updatedAt: "2026-12-20T12:00:00Z",
    };
    // Clear puzzle happened locally after server save: 0 letters but newer changedAt.
    const localCleared = {
      letters: empty,
      revealed: emptyRev,
      seconds: 55,
      checks: 2,
      reveals: 1,
      solvedAt: null,
      changedAt: "2026-12-20T12:01:00Z",
    };
    const pickedClear = pickFurtherProgress(grid, serverOlder, localCleared);
    expect(pickedClear.letters).toBe(empty);
    expect(pickedClear.revealed).toBe(emptyRev);
    expect(pickedClear.seconds).toBe(55);

    // Deleting a letter locally (2 letters) with newer changedAt beats older server copy (3 letters).
    const localDeleted = {
      letters: twoLetters,
      revealed: emptyRev,
      seconds: 52,
      checks: 2,
      reveals: 1,
      solvedAt: null,
      changedAt: "2026-12-20T12:00:30Z",
    };
    expect(pickFurtherProgress(grid, serverOlder, localDeleted).letters).toBe(twoLetters);

    // Conversely, a newer server edit (2 letters) beats an older local copy (3 letters).
    const serverNewer = {
      letters: twoLetters,
      revealed: emptyRev,
      seconds: 60,
      checks: 2,
      reveals: 1,
      solvedAt: null,
      updatedAt: "2026-12-20T12:02:00Z",
    };
    const localOlder = {
      letters: threeLetters,
      revealed: emptyRev,
      seconds: 40,
      checks: 1,
      reveals: 0,
      solvedAt: null,
      changedAt: "2026-12-20T12:00:00Z",
    };
    const pickedServer = pickFurtherProgress(grid, serverNewer, localOlder);
    expect(pickedServer.letters).toBe(twoLetters);
    expect(pickedServer.seconds).toBe(60);
  });
});

describe("keyboard navigation pure functions", () => {
  const puzzle = cloneExample();
  const empty = emptyLetters(puzzle.grid);

  it("initialSelection picks the first empty cell of 1 Across", () => {
    expect(initialSelection(puzzle, empty)).toEqual({ row: 0, col: 0, direction: "across" });
    const firstFilled = "R" + empty.slice(1);
    expect(initialSelection(puzzle, firstFilled)).toEqual({ row: 0, col: 1, direction: "across" });
    const allOneAcrossFilled = "RID" + empty.slice(3);
    expect(initialSelection(puzzle, allOneAcrossFilled)).toEqual({ row: 0, col: 0, direction: "across" });
  });

  it("selectCell selects white cells, switches direction on re-tap, and ignores black squares", () => {
    const first = initialSelection(puzzle)!;
    expect(first).toEqual({ row: 0, col: 0, direction: "across" });
    expect(selectCell(puzzle.grid, first, 0, 0)).toEqual({ row: 0, col: 0, direction: "down" });
    expect(selectCell(puzzle.grid, first, 0, 3)).toEqual(first);
    expect(toggleDirection(puzzle.grid, first)).toEqual({ row: 0, col: 0, direction: "down" });
  });

  it("nextCellAfterType steps through a word and jumps to the next unfinished clue when finished", () => {
    let sel = initialSelection(puzzle)!;
    let letters = "R" + empty.slice(1);
    sel = nextCellAfterType(puzzle, sel, letters, true);
    expect(sel).toEqual({ row: 0, col: 1, direction: "across" });

    letters = "RI" + empty.slice(2);
    sel = nextCellAfterType(puzzle, sel, letters, true);
    expect(sel).toEqual({ row: 0, col: 2, direction: "across" });

    letters = "RID" + empty.slice(3);
    sel = nextCellAfterType(puzzle, sel, letters, true);
    expect(sel).toEqual({ row: 0, col: 4, direction: "across" });
    expect(getActiveClue(puzzle, sel)?.num).toBe(4);
  });

  it("moveByArrow switches direction first when pressing perpendicular to current direction", () => {
    const start = { row: 0, col: 0, direction: "across" as const };
    const switched = moveByArrow(puzzle.grid, start, "ArrowDown");
    expect(switched).toEqual({ row: 0, col: 0, direction: "down" });
    expect(moveByArrow(puzzle.grid, switched, "ArrowDown")).toEqual({ row: 1, col: 0, direction: "down" });
    expect(moveByArrow(puzzle.grid, { row: 0, col: 2, direction: "across" }, "ArrowRight")).toEqual({
      row: 0,
      col: 4,
      direction: "across",
    });
  });

  it("stepBackspace clears filled cells in place and steps back from empty cells", () => {
    const letters = "R." + empty.slice(2);
    expect(stepBackspace(puzzle, { row: 0, col: 0, direction: "across" }, letters)).toEqual({
      selection: { row: 0, col: 0, direction: "across" },
      clearIndex: 0,
    });
    expect(stepBackspace(puzzle, { row: 0, col: 1, direction: "across" }, letters)).toEqual({
      selection: { row: 0, col: 0, direction: "across" },
      clearIndex: 0,
    });
  });

  it("stepEmptyCell walks the rest of the word, then the following clues, to the next empty square", () => {
    const at = (row: number, col: number, direction: "across" | "down") => ({ row, col, direction });
    // The rest of the current word first.
    expect(stepEmptyCell(puzzle, at(0, 0, "across"), empty, 1)).toEqual(at(0, 1, "across"));
    // Filled squares are skipped.
    expect(stepEmptyCell(puzzle, at(0, 0, "across"), "RI" + empty.slice(2), 1)).toEqual(at(0, 2, "across"));
    // Word finished: on to the next clue.
    expect(stepEmptyCell(puzzle, at(0, 0, "across"), "RID" + empty.slice(3), 1)).toEqual(at(0, 4, "across"));
    // Next clue's own filled squares are skipped too.
    expect(stepEmptyCell(puzzle, at(0, 2, "across"), "RID#E" + empty.slice(5), 1)).toEqual(at(0, 5, "across"));
    // From the last Across square it crosses over to the first Down clue, turning Down.
    expect(stepEmptyCell(puzzle, at(7, 7, "across"), empty, 1)).toEqual(at(0, 0, "down"));
    // From the last Down square it wraps to 1 Across.
    expect(stepEmptyCell(puzzle, at(7, 7, "down"), empty, 1)).toEqual(at(0, 0, "across"));
  });

  it("stepEmptyCell goes backwards with Shift+Tab", () => {
    const at = (row: number, col: number, direction: "across" | "down") => ({ row, col, direction });
    expect(stepEmptyCell(puzzle, at(0, 2, "across"), empty, -1)).toEqual(at(0, 1, "across"));
    expect(stepEmptyCell(puzzle, at(0, 2, "across"), ".I" + empty.slice(2), -1)).toEqual(at(0, 0, "across"));
    // From the first square it wraps back to the last square of the last Down clue.
    expect(stepEmptyCell(puzzle, at(0, 0, "across"), empty, -1)).toEqual(at(7, 7, "down"));
    // From the first Down clue it crosses back to the last Across clue.
    expect(stepEmptyCell(puzzle, at(0, 0, "down"), empty, -1)).toEqual(at(7, 7, "across"));
    // Forward then back returns to where it started.
    const letters = "RI" + empty.slice(2);
    const there = stepEmptyCell(puzzle, at(0, 2, "across"), letters, 1);
    expect(there).toEqual(at(0, 4, "across"));
    expect(stepEmptyCell(puzzle, there, letters, -1)).toEqual(at(0, 2, "across"));
  });

  it("stepEmptyCell stays put on a full grid, and a wrong letter counts as filled", () => {
    const start = { row: 0, col: 4, direction: "across" as const };
    const full = solutionLetters(puzzle.grid);
    expect(stepEmptyCell(puzzle, start, full, 1)).toBe(start);
    expect(stepEmptyCell(puzzle, start, full, -1)).toBe(start);
    const wrong = "X" + full.slice(1);
    expect(stepEmptyCell(puzzle, start, wrong, 1)).toBe(start);
    // The current square being the only empty one is also "nowhere else to go".
    const onlyHere = full.slice(0, 4) + "." + full.slice(5);
    expect(stepEmptyCell(puzzle, start, onlyHere, 1)).toBe(start);
    // One empty square elsewhere is found from either side.
    const oneLeft = "." + full.slice(1);
    expect(stepEmptyCell(puzzle, { row: 0, col: 2, direction: "across" }, oneLeft, -1)).toEqual({ row: 0, col: 0, direction: "across" });
    expect(stepEmptyCell(puzzle, { row: 0, col: 2, direction: "across" }, oneLeft, 1)).toEqual({ row: 0, col: 0, direction: "down" });
  });

  it("stepClue and nextUnfinishedClue cycle cleanly across Across and Down clues", () => {
    const start = initialSelection(puzzle)!;
    const next = stepClue(puzzle, start, 1);
    expect(next).toEqual({ row: 0, col: 4, direction: "across" });
    const prev = stepClue(puzzle, start, -1);
    expect(prev).toEqual({ row: 5, col: 7, direction: "down" });

    const withFourFilled = "RID#ERAS" + empty.slice(8);
    expect(nextUnfinishedClue(puzzle, start, withFourFilled)).toEqual({
      row: 1,
      col: 0,
      direction: "across",
    });
  });
});
