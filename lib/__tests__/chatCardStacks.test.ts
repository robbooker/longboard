import { describe, it, expect } from "vitest";
import {
  STACK_CAP,
  STACK_FULL_NOTE,
  applyStackEdit,
  keepStackPositions,
  stacksStructure,
  emptyStack,
  isStackShape,
  onNewCardPage,
  stackAdd,
  stackFilter,
  stackGo,
  stackIndexOf,
  stackIsFull,
  stackOf,
  stackPageLabel,
  stackPages,
  stackPlace,
  stackRemove,
  stackReplace,
  stackStep,
  visibleCard,
  type CardStack,
} from "../chatCardStacks";

const key = (card: string) => card;
const stack = (cards: string[], at = 0): CardStack<string> => ({ cards, at });
const letters = (count: number) => Array.from({ length: count }, (_, i) => String.fromCharCode(97 + i));

describe("card stacks", () => {
  it("an empty stack is only its new card page", () => {
    const empty = emptyStack<string>();
    expect(visibleCard(empty)).toBeNull();
    expect(onNewCardPage(empty)).toBe(true);
    expect(stackPages(empty)).toBe(1);
    expect(stackStep(empty, 1)).toBe(empty);
    expect(stackStep(empty, -1)).toBe(empty);
  });

  it("steps along the cards and stops at both ends: the first card, and one past the last", () => {
    let s = stack(["a", "b", "c"]);
    expect(stackStep(s, -1)).toBe(s);
    s = stackStep(s, 1);
    expect(visibleCard(s)).toBe("b");
    s = stackStep(stackStep(s, 1), 1);
    expect(s.at).toBe(3);
    expect(visibleCard(s)).toBeNull();
    expect(onNewCardPage(s)).toBe(true);
    expect(stackStep(s, 1)).toBe(s);
    expect(visibleCard(stackStep(s, -1))).toBe("c");
    expect(stackGo(s, 99).at).toBe(3);
    expect(stackGo(s, -4).at).toBe(0);
    expect(stackPages(s)).toBe(4);
  });

  it("adds a card at the end and shows it; one already there is just shown", () => {
    const start = stack(["a", "b"], 2);
    const added = stackAdd(start, "c", key);
    expect(added).toEqual({ stack: { cards: ["a", "b", "c"], at: 2 }, result: "added" });
    expect(start.cards).toEqual(["a", "b"]);
    expect(stackAdd(added.stack, "a", key)).toEqual({ stack: { cards: ["a", "b", "c"], at: 0 }, result: "shown" });
    expect(stackAdd(emptyStack<string>(), "x", key).stack).toEqual({ cards: ["x"], at: 0 });
  });

  it("holds eight cards and no more, with a plain note for the ninth", () => {
    expect(STACK_CAP).toBe(8);
    const full = stack(letters(8), 3);
    expect(stackIsFull(full)).toBe(true);
    expect(stackIsFull(stack(letters(7)))).toBe(false);
    const refused = stackAdd(full, "z", key);
    expect(refused.result).toBe("full");
    expect(refused.stack).toBe(full);
    // A card it already has can still be shown.
    expect(stackAdd(full, "h", key)).toEqual({ stack: { cards: letters(8), at: 7 }, result: "shown" });
    // On its new card page, the pane's own picker cannot push it past eight either.
    expect(stackReplace(stackGo(full, 8), "z", key).result).toBe("full");
    expect(STACK_FULL_NOTE).toBe("That's 8 cards here, which is the most one spot holds. Remove one to add another.");
    expect(STACK_FULL_NOTE).not.toContain("—");
  });

  it("puts a card in place of the one showing, without making a second copy in the stack", () => {
    const s = stack(["a", "b", "c"], 1);
    expect(stackReplace(s, "x", key)).toEqual({ stack: { cards: ["a", "x", "c"], at: 1 }, result: "replaced" });
    // Already in this stack: it is shown where it is and nothing is lost.
    expect(stackReplace(s, "c", key)).toEqual({ stack: { cards: ["a", "b", "c"], at: 2 }, result: "shown" });
    expect(stackReplace(s, "b", key).stack).toEqual(s);
    // On the new card page it adds.
    expect(stackReplace(stack(["a"], 1), "b", key)).toEqual({ stack: { cards: ["a", "b"], at: 1 }, result: "added" });
  });

  it("always finds room for a card that has to go somewhere, and says truthfully what it did", () => {
    expect(stackPlace(stack(["a", "b"], 0), "b", key)).toEqual({ stack: { cards: ["a", "b"], at: 1 }, result: "shown" });
    expect(stackPlace(stack(["a", "b"], 0), "c", key)).toEqual({ stack: { cards: ["a", "b", "c"], at: 2 }, result: "added" });
    expect(stackPlace(emptyStack<string>(), "c", key)).toEqual({ stack: { cards: ["c"], at: 0 }, result: "added" });
    // Full: in place of the card showing.
    const full = stack(letters(8), 3);
    const swapped = stackPlace(full, "z", key);
    expect(swapped.result).toBe("replaced");
    expect(swapped.stack).toEqual({ cards: ["a", "b", "c", "z", "e", "f", "g", "h"], at: 3 });
    // Full and on its "full" page, where no card is showing: in place of the last card, which then
    // shows. The card is really there afterwards (this once answered "done" having placed nothing).
    const onPage = stackPlace(stackGo(full, 8), "z", key);
    expect(onPage.result).toBe("replaced");
    expect(onPage.stack).toEqual({ cards: ["a", "b", "c", "d", "e", "f", "g", "z"], at: 7 });
    expect(visibleCard(onPage.stack)).toBe("z");
    // Full, but the card is in it: shown, nothing replaced.
    expect(stackPlace(stackGo(full, 8), "b", key)).toEqual({ stack: { cards: letters(8), at: 1 }, result: "shown" });
  });

  it("removes a card: the next one slides in, the last one falls back, and an emptied stack shows its picker", () => {
    expect(stackRemove(stack(["a", "b", "c"], 1))).toEqual({ cards: ["a", "c"], at: 1 });
    expect(stackRemove(stack(["a", "b", "c"], 2))).toEqual({ cards: ["a", "b"], at: 1 });
    expect(stackRemove(stack(["a", "b", "c"], 0))).toEqual({ cards: ["b", "c"], at: 0 });
    const emptied = stackRemove(stack(["a"], 0));
    expect(emptied).toEqual({ cards: [], at: 0 });
    expect(onNewCardPage(emptied)).toBe(true);
    // A card other than the one showing: the one showing stays the one shown.
    expect(stackRemove(stack(["a", "b", "c"], 2), 0)).toEqual({ cards: ["b", "c"], at: 1 });
    expect(stackRemove(stack(["a", "b", "c"], 0), 2)).toEqual({ cards: ["a", "b"], at: 0 });
    // Nothing to remove on the new card page, or out of range.
    const page = stack(["a", "b"], 2);
    expect(stackRemove(page)).toBe(page);
    expect(stackRemove(page, 7)).toBe(page);
    expect(stackRemove(page, 0)).toEqual({ cards: ["b"], at: 1 });
  });

  it("drops cards the member can no longer open, keeping the one on screen on screen", () => {
    const s = stack(["a", "b", "c", "d"], 2);
    expect(stackFilter(s, () => true)).toBe(s);
    expect(stackFilter(s, (card) => card !== "a")).toEqual({ cards: ["b", "c", "d"], at: 1 });
    expect(stackFilter(s, (card) => card !== "d")).toEqual({ cards: ["a", "b", "c"], at: 2 });
    // The card on screen is the one lost: the nearest one before it shows, else the first.
    expect(stackFilter(s, (card) => card !== "c")).toEqual({ cards: ["a", "b", "d"], at: 1 });
    expect(stackFilter(stack(["a", "b"], 0), (card) => card !== "a")).toEqual({ cards: ["b"], at: 0 });
    // Every card lost: an empty stack, which shows the picker.
    expect(stackFilter(s, () => false)).toEqual({ cards: [], at: 0 });
    // On the new card page, it stays there.
    expect(stackFilter(stack(["a", "b"], 2), (card) => card !== "a")).toEqual({ cards: ["b"], at: 1 });
  });

  it("builds a safe stack from whatever was saved", () => {
    expect(stackOf(["a", "b", "c"], 1, key)).toEqual({ cards: ["a", "b", "c"], at: 1 });
    // Repeats within one stack are dropped; the card that was showing still shows.
    expect(stackOf(["a", "a", "b", "a", "c"], 4, key)).toEqual({ cards: ["a", "b", "c"], at: 2 });
    expect(stackOf(["a", "b", "b"], 2, key)).toEqual({ cards: ["a", "b"], at: 1 });
    // Never more than eight, never on the new card page, never out of range.
    expect(stackOf(letters(12), 11, key)).toEqual({ cards: letters(8), at: 7 });
    expect(stackOf(["a", "b"], 2, key).at).toBe(1);
    for (const bad of [-1, 9, 1.5, "1", null, undefined, NaN, {}]) expect(stackOf(["a", "b"], bad, key).at).toBeLessThan(2);
    expect(stackOf(["a", "b"], "1", key).at).toBe(0);
    expect(stackOf([], 3, key)).toEqual({ cards: [], at: 0 });
  });

  it("finds a card, and tells a saved stack from anything else", () => {
    expect(stackIndexOf(stack(["a", "b"]), "b", key)).toBe(1);
    expect(stackIndexOf(stack(["a", "b"]), "z", key)).toBe(-1);
    expect(isStackShape({ cards: [], at: 0 })).toBe(true);
    for (const bad of [null, undefined, "room:main", 4, [], ["room:main"], {}, { cards: "a" }]) expect(isStackShape(bad)).toBe(false);
  });

  describe("an edit done again on a newer copy of the stack (the member's other device saved meanwhile)", () => {
    it("on the stack the member was looking at, does exactly what the plain operations do", () => {
      const s = stack(["a", "b", "c"], 1);
      expect(applyStackEdit(s, { kind: "add", card: "x" }, "b", key)).toEqual(stackAdd(s, "x", key));
      expect(applyStackEdit(s, { kind: "replace", card: "x" }, "b", key)).toEqual(stackReplace(s, "x", key));
      expect(applyStackEdit(s, { kind: "place", card: "x" }, "b", key)).toEqual(stackPlace(s, "x", key));
      expect(applyStackEdit(s, { kind: "remove" }, "b", key)).toEqual({ stack: stackRemove(s), result: "removed" });
      const page = stack(["a", "b"], 2);
      expect(applyStackEdit(page, { kind: "add", card: "x" }, null, key)).toEqual(stackAdd(page, "x", key));
      expect(applyStackEdit(page, { kind: "replace", card: "x" }, null, key)).toEqual(stackReplace(page, "x", key));
      expect(applyStackEdit(page, { kind: "remove" }, null, key)).toEqual({ stack: page, result: "none" });
    });

    it("adds to the newer stack, keeping the cards the other device added", () => {
      // Here the member saw [a, b] and added x; the other device had already added y and z.
      const newer = stack(["a", "b", "y", "z"], 0);
      expect(applyStackEdit(newer, { kind: "add", card: "x" }, "b", key)).toEqual({ stack: { cards: ["a", "b", "y", "z", "x"], at: 4 }, result: "added" });
      // The other device added the same card: it is shown, not added twice.
      expect(applyStackEdit(stack(["a", "b", "x"], 0), { kind: "add", card: "x" }, "b", key)).toEqual({ stack: { cards: ["a", "b", "x"], at: 2 }, result: "shown" });
      // The other device filled the stack: nothing is pushed out.
      const full = stack(letters(8), 0);
      expect(applyStackEdit(full, { kind: "add", card: "x" }, "b", key)).toMatchObject({ result: "full", stack: { cards: letters(8) } });
    });

    it("replaces and removes the card the member meant, wherever it is now", () => {
      // They were looking at b (then second of two); the other device put y in front.
      const newer = stack(["y", "a", "b"], 0);
      expect(applyStackEdit(newer, { kind: "replace", card: "x" }, "b", key)).toEqual({ stack: { cards: ["y", "a", "x"], at: 2 }, result: "replaced" });
      expect(applyStackEdit(newer, { kind: "remove" }, "b", key)).toEqual({ stack: { cards: ["y", "a"], at: 0 }, result: "removed" });
      // Removing a card further along than the one showing leaves the one showing in view.
      expect(applyStackEdit(stack(["y", "a", "b"], 2), { kind: "remove" }, "y", key)).toEqual({ stack: { cards: ["a", "b"], at: 1 }, result: "removed" });
    });

    it("never takes out or overwrites some other card when the one meant has already gone", () => {
      const newer = stack(["a", "y"], 1);
      expect(applyStackEdit(newer, { kind: "remove" }, "b", key)).toEqual({ stack: newer, result: "none" });
      // Replacing a card that is gone adds the new one; y, which the other device chose, stays.
      expect(applyStackEdit(newer, { kind: "replace", card: "x" }, "b", key)).toEqual({ stack: { cards: ["a", "y", "x"], at: 2 }, result: "added" });
      expect(applyStackEdit(stack(letters(8), 0), { kind: "replace", card: "x" }, "gone", key).result).toBe("full");
      // "place" never refuses: in a full newer stack it takes the place of the card that was showing here.
      expect(applyStackEdit(stack(letters(8), 0), { kind: "place", card: "x" }, "c", key)).toEqual({ stack: { cards: ["a", "b", "x", "d", "e", "f", "g", "h"], at: 2 }, result: "replaced" });
    });
  });

  it("keeps this device's place in each stack when a newer copy of the stacks arrives", () => {
    const fresh = [stack(["a", "b", "c"], 0), stack(["d", "e"], 1), stack(["f"], 0), emptyStack<string>()];
    const mine = [stack(["a", "c"], 1), stack(["e", "gone"], 1), stack(["f", "g"], 2), stack(["h"], 0)];
    expect(keepStackPositions(fresh, mine, key)).toEqual([
      { cards: ["a", "b", "c"], at: 2 }, // still on c, which moved along
      fresh[1], // the card shown here has gone: the newer copy's place stands
      fresh[2], // this device was on the new card page: the newer copy's place stands
      fresh[3],
    ]);
    // Nothing to move: the same objects come back.
    const same = keepStackPositions(fresh, fresh, key);
    same.forEach((each, i) => expect(each).toBe(fresh[i]));
    // Fewer stacks here than there (never expected, but harmless).
    expect(keepStackPositions(fresh, [], key)).toEqual(fresh);
  });

  it("tells a change of cards from a mere flip through them", () => {
    const before = [stack(["a", "b"], 0), emptyStack<string>()];
    expect(stacksStructure([stack(["a", "b"], 1), stack([], 0)], key)).toBe(stacksStructure(before, key));
    expect(stacksStructure([stack(["a", "b"], 2), emptyStack<string>()], key)).toBe(stacksStructure(before, key));
    expect(stacksStructure([stack(["b", "a"], 0), emptyStack<string>()], key)).not.toBe(stacksStructure(before, key));
    expect(stacksStructure([stack(["a"], 0), stack(["b"], 0)], key)).not.toBe(stacksStructure(before, key));
  });

  it("names each page for screen readers", () => {
    expect(stackPageLabel(1, ["LB", "ShortScout room", "Bob", "Gainers"])).toBe("Card 2 of 4: ShortScout room");
    expect(stackPageLabel(0, ["LB"])).toBe("Card 1 of 1: LB");
    expect(stackPageLabel(1, ["LB"])).toBe("New card");
    expect(stackPageLabel(0, [])).toBe("New card");
  });
});
