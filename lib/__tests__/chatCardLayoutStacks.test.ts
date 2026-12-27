import { describe, it, expect } from "vitest";
import { defaultSixLayout, isCardLayoutShape, layoutToStacks, savedSlotToStack, stackToSavedSlot, stacksToLayout, validateCardLayout, type CardOptions, type CardSlot } from "../chatCards";
import type { DirectConversation } from "../chatDirectMessages";

const dm = { id: "22222222-2222-4222-8222-222222222220", otherId: "friend", otherName: "Friend", status: "accepted", blockedByMe: false, unavailable: false, system: false } as DirectConversation;
const options: CardOptions = { rooms: ["main", "gainers", "social"], conversations: [dm], gainersTable: true, apps: ["reader"] };
const room = (source: string): CardSlot => ({ type: "room", source });
const table: CardSlot = { type: "gainers-table", source: "" };

describe("Six card stacks: how a spot is saved", () => {
  it("saves a spot with one card exactly as before stacks, and an empty one as null", () => {
    expect(stackToSavedSlot({ cards: [room("main")], at: 0 })).toEqual({ type: "room", source: "main" });
    expect(stackToSavedSlot({ cards: [], at: 0 })).toBeNull();
    // A spot on its new card page is saved on its last card.
    expect(stackToSavedSlot({ cards: [room("main")], at: 1 })).toEqual(room("main"));
  });

  it("saves a stack with the card being shown first, so code from before stacks still reads a card", () => {
    const saved = stackToSavedSlot({ cards: [room("main"), table, room("social")], at: 1 });
    expect(saved).toEqual({ type: "gainers-table", source: "", stack: [room("main"), table, room("social")], at: 1 });
    expect(savedSlotToStack(saved)).toEqual({ cards: [room("main"), table, room("social")], at: 1 });
    expect(stackToSavedSlot({ cards: [room("main"), table], at: 2 })).toMatchObject({ type: "gainers-table", at: 1 });
  });

  it("reads a layout from before stacks as one card per spot", () => {
    const old = [room("main"), null, { type: "dm" as const, source: dm.id }, table, null, room("social")];
    const stacks = layoutToStacks(validateCardLayout(old, options));
    expect(stacks.map((s) => s.cards.length)).toEqual([1, 0, 1, 1, 0, 1]);
    expect(stacksToLayout(stacks)).toEqual(old);
  });

  it("keeps a valid stack as it is, and the same card in two spots", () => {
    const layout = [{ ...room("social"), stack: [room("main"), room("social"), table], at: 1 }, room("main"), { ...table, stack: [table, room("main")], at: 0 }, null, null, null];
    expect(validateCardLayout(layout, options)).toEqual(layout);
    expect(isCardLayoutShape(layout)).toBe(true);
  });

  it("drops from a stack the cards the member can no longer open", () => {
    const stacked = { ...room("gainers"), stack: [room("main"), room("gainers"), table, room("social")], at: 1 };
    const noGainers: CardOptions = { ...options, rooms: ["main", "social"], gainersTable: false };
    // The card on screen is lost: the one before it shows.
    expect(validateCardLayout([stacked], noGainers)[0]).toEqual({ ...room("main"), stack: [room("main"), room("social")], at: 0 });
    // One card left: a plain card again. None left: an empty spot.
    expect(validateCardLayout([stacked], { ...noGainers, rooms: ["social"] })[0]).toEqual(room("social"));
    expect(validateCardLayout([stacked], { ...noGainers, rooms: [] })[0]).toBeNull();
    // What the stack says wins over the card written beside it (they cannot disagree after this).
    expect(validateCardLayout([{ ...room("shortscout"), stack: [room("main"), room("social")], at: 1 }], options)[0]).toEqual({ ...room("social"), stack: [room("main"), room("social")], at: 1 });
  });

  it("tidies a stack that was saved wrong: repeats, junk, too many, a place out of range", () => {
    const messy = { ...room("main"), stack: [room("main"), room("main"), "x", null, { type: "chart", source: "AAPL" }, room("social"), { type: "room" }], at: 5 };
    expect(validateCardLayout([messy], options)[0]).toEqual({ ...room("social"), stack: [room("main"), room("social")], at: 1 });
    // A place past the end is brought back to the last card; one that is not a whole number, to the first.
    expect(validateCardLayout([{ ...room("main"), stack: [room("main"), room("social")], at: 99 }], options)[0]).toMatchObject({ source: "social", at: 1 });
    expect(validateCardLayout([{ ...room("main"), stack: [room("main"), room("social")], at: "1" }], options)[0]).toMatchObject({ source: "main", at: 0 });
    expect(validateCardLayout([{ ...room("main"), stack: [] }], options)[0]).toBeNull();
    const everything: CardSlot[] = [room("main"), room("social"), room("gainers"), table, { type: "news", source: "" }, { type: "app", source: "reader" }, { type: "dm", source: dm.id }];
    const wide: CardOptions = { ...options, stageVideo: true, dms: true };
    const many = [...everything, { type: "dms" as const, source: "" }, { type: "video" as const, source: "main" }, { type: "video" as const, source: "social" }];
    expect(validateCardLayout([{ ...many[0], stack: many, at: 0 }], wide)[0]?.stack).toHaveLength(8);
  });

  it("accepts only well-formed stacks from a browser", () => {
    const good = { ...room("social"), stack: [room("main"), room("social")], at: 1 };
    expect(isCardLayoutShape([good, null, room("main")])).toBe(true);
    expect(isCardLayoutShape([{ ...good, at: 2 }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, at: -1 }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, at: 0.5 }])).toBe(false);
    expect(isCardLayoutShape([{ ...room("main"), stack: [room("main")] }])).toBe(false);
    expect(isCardLayoutShape([{ ...room("main"), at: 0 }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, stack: [] }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, stack: "x" }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, stack: [room("main"), { ...room("social"), stack: [], at: 0 }] }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, stack: [room("main"), { type: "room", source: "x".repeat(81) }] }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, stack: Array(9).fill(room("main")), at: 0 }])).toBe(false);
    expect(isCardLayoutShape([{ ...good, extra: 1 }])).toBe(false);
  });

  it("still starts a first Six with each of Quad's cards once", () => {
    expect(defaultSixLayout(["room:main", "room:main", "room:social", ""], options).slice(0, 4)).toEqual([room("main"), room("social"), table, room("gainers")]);
  });
});
