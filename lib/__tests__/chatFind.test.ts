import { describe, expect, it } from "vitest";
import { chatFind, type FindItem } from "@/lib/chatFind";

const item = (label: string, fullLabel?: string): FindItem => ({
  label, fullLabel, hint: "LB Boardroom", select: () => {},
});

describe("sidebar Find", () => {
  it("ranks word starts above substrings, preserves hints and matches full labels", () => {
    const items = [item("Rechat"), item("Trading Chat"), item("Chat + Webinars", "LB")];
    const { options, initial } = chatFind("  CHat ", items, true);
    expect(options.slice(0, 3)).toEqual([items[1], items[2], items[0]].map((item) => ({ kind: "name", item })));
    expect(initial).toBe(0);
    expect(chatFind("lb", items, false).options[0]).toMatchObject({ item: { label: "Chat + Webinars", hint: "LB Boardroom" } });
    expect(chatFind("trading   chat", items, false).options[0]).toEqual({ kind: "name", item: items[1] });
  });

  it("omits locked rows and limits names to six before search and Booker Bot", () => {
    const items = Array.from({ length: 8 }, (_, i) => item("Room " + i));
    const { options } = chatFind("room", [{ ...item("Room hidden"), locked: true }, ...items], true);
    expect(options).toEqual([
      ...items.slice(0, 6).map((item) => ({ kind: "name", item })),
      { kind: "search", query: "room" }, { kind: "helper", query: "room" },
    ]);
  });

  it("defaults to Ask Booker Bot without matches, otherwise search when unavailable", () => {
    const locked = [{ ...item("Secret"), locked: true }];
    expect(chatFind("Secret", locked, true)).toEqual({
      options: [{ kind: "search", query: "Secret" }, { kind: "helper", query: "Secret" }], initial: 1,
    });
    expect(chatFind("Secret", locked, false)).toEqual({ options: [{ kind: "search", query: "Secret" }], initial: 0 });
  });

  it("offers only names for one trimmed character and actions from two", () => {
    const room = item("Recordings");
    for (const helper of [true, false]) {
      expect(chatFind(" r ", [room], helper)).toEqual({ options: [{ kind: "name", item: room }], initial: 0 });
      expect(chatFind(" z ", [room], helper)).toEqual({ options: [], initial: -1 });
    }
    expect(chatFind(" re ", [room], true).options.map((option) => option.kind)).toEqual(["name", "search", "helper"]);
    expect(chatFind(" zz ", [room], false)).toEqual({ options: [{ kind: "search", query: "zz" }], initial: 0 });
  });

  it("ignores whitespace alone and caps input at 200 characters", () => {
    expect(chatFind("   ", [item("Test")], true)).toEqual({ options: [], initial: -1 });
    expect(chatFind("x".repeat(220), [], false).options[0]).toEqual({ kind: "search", query: "x".repeat(200) });
  });
});
