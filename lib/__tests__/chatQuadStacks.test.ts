import { describe, it, expect } from "vitest";
import { quadChoices, quadLayoutStorageKey, quadStacksFromSaved, quadStacksStorageKey, quadStacksToSaved, validateQuadStacks } from "../chatQuad";
import type { DirectConversation } from "../chatDirectMessages";

const dm = { id: "dm-1", otherId: "friend", otherName: "Friend", status: "accepted", blockedByMe: false, unavailable: false, system: false } as DirectConversation;
const choices = quadChoices(["main", "shortscout", "gainers"], [dm], ["reader"]);
const one = (key: string) => ({ cards: [key], at: 0 });
const none = { cards: [], at: 0 };

describe("Dual and Quad card stacks: saving and the move from the old layout", () => {
  it("turns a layout saved before stacks into one card per pane, losing nothing", () => {
    const old = ["room:main", "room:shortscout", "dm:dm-1", "app:reader"];
    expect(quadStacksFromSaved(null, old, choices)).toEqual(old.map(one));
    // An empty pane stays empty; a pane the old code never filled is empty too.
    expect(quadStacksFromSaved(null, ["room:main", "", "dm:dm-1"], choices)).toEqual([one("room:main"), none, one("dm:dm-1"), none]);
    // Dual: two panes.
    expect(quadStacksFromSaved(null, ["room:gainers", "room:main", "room:shortscout"], choices, 2)).toEqual([one("room:gainers"), one("room:main")]);
    // The old rule cleared a card that was on two panes; it is allowed now, so it is kept.
    expect(quadStacksFromSaved(undefined, ["room:main", "room:main"], choices, 2)).toEqual([one("room:main"), one("room:main")]);
  });

  it("drops what the member can no longer open while moving the old layout over", () => {
    expect(quadStacksFromSaved(null, ["room:main", "room:social", "dm:gone", "app:chess"], choices)).toEqual([one("room:main"), none, none, none]);
  });

  it("prefers the saved stacks once there are some, with each pane's place in its stack", () => {
    const saved = { v: 2, panes: [{ cards: ["room:main", "room:gainers"], at: 1 }, { cards: ["dm:dm-1"], at: 0 }, { cards: [], at: 0 }, { cards: ["room:main", "app:reader", "room:shortscout"], at: 2 }] };
    expect(quadStacksFromSaved(saved, ["room:gainers", "dm:dm-1", "", "room:shortscout"], choices)).toEqual(saved.panes);
    expect(quadStacksFromSaved(saved, null, choices)).toEqual(saved.panes);
    // Saving and reading again gives the same stacks.
    expect(quadStacksFromSaved(JSON.parse(JSON.stringify(quadStacksToSaved(saved.panes))), null, choices)).toEqual(saved.panes);
  });

  it("follows the older key where a version from before stacks changed a pane since, and throws no card away", () => {
    const saved = { v: 2, panes: [{ cards: ["room:main", "room:gainers"], at: 0 }, { cards: ["dm:dm-1"], at: 0 }, { cards: ["room:main", "app:reader"], at: 1 }, { cards: ["room:shortscout"], at: 0 }] };
    // Pane 1: a card already in its stack is shown. Pane 2: a new card joins the stack and shows.
    // Pane 3: the same as the stack shows, so nothing moves. Pane 4: the old version emptied the pane.
    expect(quadStacksFromSaved(saved, ["room:gainers", "room:shortscout", "app:reader", ""], choices)).toEqual([
      { cards: ["room:main", "room:gainers"], at: 1 },
      { cards: ["dm:dm-1", "room:shortscout"], at: 1 },
      { cards: ["room:main", "app:reader"], at: 1 },
      none,
    ]);
    // Emptying a pane takes only the card that was showing; the rest of its stack stays.
    expect(quadStacksFromSaved(saved, ["room:main", "dm:dm-1", "", "room:shortscout"], choices)[2]).toEqual(one("room:main"));
    // A card the member cannot open, chosen by the older key: the pane's showing card goes (as the
    // old version would have left it empty) and nothing unreadable comes in.
    expect(quadStacksFromSaved(saved, ["room:social", "dm:dm-1", "app:reader", "room:shortscout"], choices)).toEqual([one("room:gainers"), saved.panes[1], saved.panes[2], saved.panes[3]]);
    // A shorter or missing older list: missing panes read as emptied only if they were showing something.
    expect(quadStacksFromSaved({ v: 2, panes: [none, none, none, none] }, [], choices)).toEqual([none, none, none, none]);
    // A full stack: the card takes the place of the one showing.
    const wide = quadChoices(["main", "shortscout", "gainers"], [dm], ["reader"], true, true);
    const eight = wide.slice(0, 8).map((c) => c.key);
    const full = quadStacksFromSaved({ v: 2, panes: [{ cards: eight, at: 2 }] }, [wide[8].key], wide, 1);
    expect(full[0].cards).toHaveLength(8);
    expect(full[0].cards[2]).toBe(wide[8].key);
    expect(full[0].at).toBe(2);
  });

  it("starts someone with nothing saved from the first layout it is given", () => {
    expect(quadStacksFromSaved(null, null, choices, 2, ["room:main", "room:shortscout", "room:gainers"])).toEqual([one("room:main"), one("room:shortscout")]);
    expect(quadStacksFromSaved(null, null, choices, 2)).toEqual([none, none]);
    // Anything saved wins over the first layout.
    expect(quadStacksFromSaved(null, ["room:gainers"], choices, 2, ["room:main"])).toEqual([one("room:gainers"), none]);
    expect(quadStacksFromSaved({ v: 2, panes: [] }, null, choices, 2, ["room:main"])).toEqual([none, none]);
  });

  it("checks saved stacks against what the member can open now", () => {
    const saved = { v: 2, panes: [{ cards: ["room:social", "room:main", "room:gainers"], at: 2 }, { cards: ["dm:gone"], at: 0 }, { cards: ["room:main", "dm:gone", "app:reader"], at: 1 }] };
    expect(quadStacksFromSaved(saved, null, choices)).toEqual([{ cards: ["room:main", "room:gainers"], at: 1 }, none, { cards: ["room:main", "app:reader"], at: 0 }, none]);
    // Later, a room is lost: its cards leave their stacks and the rest stay where they are.
    const stacks = [{ cards: ["room:main", "room:gainers"], at: 0 }, one("room:gainers"), { cards: ["dm:dm-1", "room:gainers", "room:main"], at: 2 }, none];
    const fewer = quadChoices(["main"], [dm]);
    expect(validateQuadStacks(stacks, fewer)).toEqual([one("room:main"), none, { cards: ["dm:dm-1", "room:main"], at: 1 }, none]);
    // Nothing lost: the very same list comes back, so the page has nothing to redraw or save.
    expect(validateQuadStacks(stacks, choices)).toBe(stacks);
  });

  it("survives corrupt, oversized and missing saved data", () => {
    const empty = [none, none, none, none];
    for (const bad of [null, undefined, 1, "x", {}, { v: 2 }, { panes: "x" }, { panes: {} }]) expect(quadStacksFromSaved(bad, null, choices)).toEqual(empty);
    // Wrong things inside the panes: each bad pane is empty, each bad card is dropped.
    const messy = { v: 2, panes: [null, { cards: "room:main", at: 0 }, { cards: ["room:main", 4, null, "", {}, "room:main", "room:gainers"], at: "2" }, { cards: ["room:main"], at: 99 }, { cards: ["room:gainers"], at: 0 }] };
    expect(quadStacksFromSaved(messy, null, choices)).toEqual([none, none, { cards: ["room:main", "room:gainers"], at: 0 }, one("room:main")]);
    // More than eight cards saved in one pane: eight are kept.
    const many = { v: 2, panes: [{ cards: [...choices.map((c) => c.key), ...quadChoices(["main", "shortscout", "gainers"], [], [], true).map((c) => c.key)], at: 0 }] };
    const wide = quadChoices(["main", "shortscout", "gainers"], [dm], ["reader"], true, true);
    expect(many.panes[0].cards.length).toBeGreaterThan(8);
    expect(quadStacksFromSaved(many, null, wide)[0].cards).toHaveLength(8);
    // A stacks value that is a bare list (not ours) falls back to the old layout.
    expect(quadStacksFromSaved(["room:main"], ["room:gainers"], choices)[0]).toEqual(one("room:gainers"));
  });

  it("saves a pane that is on its new card page as being on its last card", () => {
    expect(quadStacksToSaved([{ cards: ["room:main", "room:gainers"], at: 2 }, { cards: [], at: 0 }])).toEqual({ v: 2, panes: [{ cards: ["room:main", "room:gainers"], at: 1 }, { cards: [], at: 0 }] });
  });

  it("keeps the stacks beside the older key, which still says what each pane shows", () => {
    expect(quadLayoutStorageKey("acct", false)).toBe("rb-chat-quad-v1:acct");
    expect(quadLayoutStorageKey("acct", true)).toBe("rb-chat-dual-v1:acct");
    expect(quadStacksStorageKey("acct", false)).toBe("rb-chat-quad-stacks-v1:acct");
    expect(quadStacksStorageKey("acct", true)).toBe("rb-chat-dual-stacks-v1:acct");
  });
});
