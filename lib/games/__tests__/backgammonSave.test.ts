import { describe, expect, it } from "vitest";
import { applyMoves, legalSequences, startingBoard, type Board } from "@/lib/games/backgammon";
import { checkSavedGame, encodeSavedGame, isValidBoard, parseSavedGame, type SavedGame } from "@/lib/games/backgammonSave";
import { chatReturnPath, gameLink, gamesReturnRoom, withReturnRoom } from "@/lib/games/returnRoom";

const mid = (): Board => applyMoves(startingBoard(), 0, legalSequences(startingBoard(), 0, [3, 1])[0]);
const save = (patch: Partial<SavedGame> = {}): SavedGame => ({ board: mid(), phase: "move", dice: [6, 4], diceSide: 0, left: [6, 4], ...patch });
const round = (game: SavedGame) => parseSavedGame(encodeSavedGame(game));

describe("a saved Backgammon game", () => {
  it("comes back exactly as it was saved", () => {
    expect(round(save())).toEqual(save());
    expect(round(save({ left: [4] }))).toEqual(save({ left: [4] }));
    expect(round(save({ left: [] }))).toEqual(save({ left: [] }));
    expect(round(save({ dice: [5, 5], left: [5, 5, 5] }))).toEqual(save({ dice: [5, 5], left: [5, 5, 5] }));
    expect(round(save({ phase: "cpu", dice: null, diceSide: 1, left: [] }))).toEqual(save({ phase: "cpu", dice: null, diceSide: 1, left: [] }));
    expect(round(save({ phase: "cpu", dice: [2, 1], diceSide: 1, left: [1] }))).toEqual(save({ phase: "cpu", dice: [2, 1], diceSide: 1, left: [1] }));
    expect(round(save({ phase: "roll", dice: [2, 1], diceSide: 1, left: [] }))).toEqual(save({ phase: "roll", dice: [2, 1], diceSide: 1, left: [] }));
    expect(round(save({ phase: "roll", dice: null, diceSide: 1, left: [] }))).toEqual(save({ phase: "roll", dice: null, diceSide: 1, left: [] }));
  });

  it("is dropped when the text is missing, damaged or from another version", () => {
    for (const text of [null, undefined, "", "not json", "null", "[]", "42", '{"v":1}', JSON.stringify({ ...JSON.parse(encodeSavedGame(save())), v: 2 })]) expect(parseSavedGame(text)).toBeNull();
  });

  it("is dropped when the board is not one the game could show", () => {
    const board = (change: (b: Board) => void) => {
      const b = mid();
      change(b);
      return b;
    };
    const bad: Board[] = [
      board((b) => (b.points[5] += 1)), // sixteen checkers
      board((b) => (b.points[5] -= 1)), // fourteen
      board((b) => (b.points[18] -= 1)), // sixteen of the computer's
      board((b) => (b.points = b.points.slice(0, 23))),
      board((b) => (b.points[5] = 4.5)),
      board((b) => ((b.bar as number[]) = [-1, 0])),
      board((b) => ((b.off as number[]) = [0])),
      board((b) => ((b.points as unknown) = "x")),
    ];
    for (const b of bad) {
      expect(isValidBoard(b)).toBe(false);
      expect(round(save({ board: b }))).toBeNull();
    }
    expect(isValidBoard(mid())).toBe(true);
    expect(isValidBoard(startingBoard())).toBe(true);
    expect(isValidBoard(null)).toBe(false);
    // Checkers on the bar and off the board count toward the fifteen.
    const hit = mid();
    hit.points[5] -= 1;
    hit.bar = [1, 0];
    expect(isValidBoard(hit)).toBe(true);
  });

  it("is dropped when the dice do not fit the turn", () => {
    for (const patch of [
      { left: [5] }, // a die that was not rolled
      { left: [6, 6] }, // more of a die than was rolled
      { left: [6, 4, 4] },
      { dice: [7, 1] as [number, number], left: [1] },
      { dice: [0, 3] as [number, number], left: [3] },
      { dice: null }, // moving with no roll
      { diceSide: 1 as const }, // moving on the computer's roll
      { dice: [3, 3] as [number, number], left: [3, 3, 3, 3, 3] },
      { phase: "cpu" as const, diceSide: 0 as const }, // the computer playing the member's roll
      { phase: "roll" as const, diceSide: 0 as const }, // about to roll with a roll of their own on the table
      { phase: "over" as never },
      { phase: "start" as never },
      { left: "6,4" as never },
    ]) expect(round(save(patch)), JSON.stringify(patch)).toBeNull();
  });

  it("a finished game is not a game in progress", () => {
    const done: Board = { points: Array<number>(24).fill(0), bar: [0, 0], off: [15, 3] };
    done.points[20] = -12;
    expect(isValidBoard(done)).toBe(true);
    expect(checkSavedGame(save({ board: done, phase: "roll", dice: null, diceSide: 1, left: [] }))).toBeNull();
  });

  it("what comes back shares nothing with what was passed in", () => {
    const original = save();
    const checked = checkSavedGame(original)!;
    checked.board.points[0] = 99;
    checked.left.push(1);
    expect(original.board.points[0]).not.toBe(99);
    expect(original.left).toEqual([6, 4]);
  });
});

describe("the room to go back to", () => {
  it("is a known room name or nothing", () => {
    expect(gamesReturnRoom("club")).toBe("club");
    expect(gamesReturnRoom("social")).toBe("social");
    for (const value of [undefined, null, "", "nope", "https://evil.example", "//evil.example", "club&x=1", "club/../x", ["club"], 3]) expect(gamesReturnRoom(value), String(value)).toBeNull();
  });

  it("rides on the Games links and names the room on the way back", () => {
    expect(withReturnRoom("/chat/games", "club")).toBe("/chat/games?from=club");
    expect(withReturnRoom("/chat/games", null)).toBe("/chat/games");
    expect(gameLink("/chat/games/blocks", "club")).toBe("/chat/games/blocks?from=club");
    expect(gameLink("/chat/games/blocks", null)).toBe("/chat/games/blocks");
    // The Crossword opens in the chat, in the room the member came from.
    expect(gameLink("/chat?page=crossword", "club")).toBe("/chat?page=crossword&room=club");
    expect(gameLink("/chat?page=crossword", null)).toBe("/chat?page=crossword");
    expect(chatReturnPath("gainers")).toBe("/chat?room=gainers");
    expect(chatReturnPath(null)).toBe("/chat");
  });
});
