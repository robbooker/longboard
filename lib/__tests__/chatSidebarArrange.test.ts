import { describe, expect, it } from "vitest";
import {
  foldedSidebarGroups,
  parseSidebarFoldChoices,
  setSidebarFoldChoice,
  sidebarFoldChoiceKey,
  sidebarFoldKey,
  SIDEBAR_FOLD_GROUPS,
} from "@/lib/chatSidebarFold";
import {
  SIDEBAR_SECTIONS,
  moveSidebarSection,
  orderSidebarSections,
  parseSidebarOrder,
  sidebarOrderKey,
  type SidebarSection,
} from "@/lib/chatSidebarOrder";

// #663: groups start folded, a saved choice wins, and each person can order the sections.
describe("fold choices", () => {
  it("folds every group when nothing is saved, except the one holding what is on screen", () => {
    const none = parseSidebarFoldChoices("", "");
    expect(none).toEqual({ open: [], closed: [] });
    expect([...foldedSidebarGroups(none)]).toEqual([...SIDEBAR_FOLD_GROUPS]);
    const folded = foldedSidebarGroups(none, ["lb"]);
    expect(folded.has("lb")).toBe(false);
    expect(folded.size).toBe(SIDEBAR_FOLD_GROUPS.length - 1);
  });
  it("keeps a list saved before the change exactly as it was left", () => {
    const before = parseSidebarFoldChoices("", '["ss","dms"]');
    expect(before.closed).toEqual(["ss", "dms"]);
    expect([...foldedSidebarGroups(before)]).toEqual(["ss", "dms", "more"]);
    // Folded once and opened again: still a saved list, with every original group open.
    expect([...foldedSidebarGroups(parseSidebarFoldChoices(null, "[]"))]).toEqual(["more"]);
  });
  it("lets a saved choice win over the default both ways", () => {
    let raw = setSidebarFoldChoice(parseSidebarFoldChoices("", ""), "pages", false);
    expect(foldedSidebarGroups(parseSidebarFoldChoices(raw, "")).has("pages")).toBe(false);
    // A group the person folded stays folded even while it holds what is on screen.
    raw = setSidebarFoldChoice(parseSidebarFoldChoices(raw, ""), "lb", true);
    const choices = parseSidebarFoldChoices(raw, "");
    expect(choices).toEqual({ open: ["pages"], closed: ["lb"] });
    expect(foldedSidebarGroups(choices, ["lb"]).has("lb")).toBe(true);
    raw = setSidebarFoldChoice(choices, "lb", false);
    expect(parseSidebarFoldChoices(raw, "")).toEqual({ open: ["lb", "pages"], closed: [] });
  });
  it("prefers the new value over the older one and carries the older one into the first save", () => {
    expect(parseSidebarFoldChoices('{"open":["dms"],"closed":["lb"]}', '["dms"]')).toEqual({ open: ["dms"], closed: ["lb"] });
    const raw = setSidebarFoldChoice(parseSidebarFoldChoices("", '["ss"]'), "apps", true);
    const next = parseSidebarFoldChoices(raw, '["ss"]');
    expect(next.closed).toEqual(["ss", "apps"]);
    expect(next.open).toContain("lb");
    expect(foldedSidebarGroups(next).has("more")).toBe(true);
  });
  it("reads junk as no choices and drops unknown groups", () => {
    for (const raw of ["not json", "[]", "42", "null", '"x"']) expect(parseSidebarFoldChoices(raw, "")).toEqual({ open: [], closed: [] });
    expect(parseSidebarFoldChoices('{"open":["nope","lb"],"closed":["lb",3]}', "")).toEqual({ open: [], closed: ["lb"] });
  });
  it("keeps the pre-#663 default when asked to (older browser tests)", () => {
    expect([...foldedSidebarGroups(parseSidebarFoldChoices("", ""), [], true)]).toEqual([]);
    expect([...foldedSidebarGroups(parseSidebarFoldChoices('{"closed":["ss"]}', ""), [], true)]).toEqual(["ss"]);
  });
  it("keeps one value per person, apart from the older key", () => {
    expect(sidebarFoldChoiceKey("a")).not.toBe(sidebarFoldChoiceKey("b"));
    expect(sidebarFoldChoiceKey("a")).not.toBe(sidebarFoldKey("a"));
    expect(sidebarFoldChoiceKey(null)).toBe(sidebarFoldChoiceKey(undefined));
  });
});

describe("section order", () => {
  const present: SidebarSection[] = ["pinned", "top", "lb", "community", "apps", "pages", "more", "dms"];
  it("is the standard order when nothing is saved", () => {
    expect(orderSidebarSections([], present)).toEqual(present);
    expect(orderSidebarSections(parseSidebarOrder("junk"), present)).toEqual(present);
    expect(orderSidebarSections([])).toEqual([...SIDEBAR_SECTIONS]);
  });
  it("moves a section among those on screen and stores the whole list", () => {
    let raw = moveSidebarSection([], present, "dms", -1);
    expect(orderSidebarSections(parseSidebarOrder(raw), present)).toEqual(["pinned", "top", "lb", "community", "apps", "pages", "dms", "more"]);
    for (let i = 0; i < 6; i++) raw = moveSidebarSection(parseSidebarOrder(raw), present, "dms", -1);
    expect(orderSidebarSections(parseSidebarOrder(raw), present)[0]).toBe("dms");
    expect(parseSidebarOrder(raw)).toHaveLength(SIDEBAR_SECTIONS.length);
    expect(moveSidebarSection(parseSidebarOrder(raw), present, "dms", -1)).toBeNull();
    expect(moveSidebarSection([], present, "dms", 1)).toBeNull();
  });
  it("stores nothing once the order is the standard one again", () => {
    const raw = moveSidebarSection([], present, "apps", 1);
    expect(raw).not.toBe("");
    expect(moveSidebarSection(parseSidebarOrder(raw), present, "apps", -1)).toBe("");
  });
  it("puts a section missing from a saved order in its standard place", () => {
    // Saved before "apps" and "ic" existed: Apps lands after Community, IC after LB.
    const saved: SidebarSection[] = ["dms", "pinned", "top", "lb", "community", "pages", "more"];
    expect(orderSidebarSections(saved, [...present, "ic"])).toEqual(["dms", "pinned", "top", "lb", "ic", "community", "apps", "pages", "more"]);
    // Nothing before it in the standard order is on screen: it goes first.
    expect(orderSidebarSections(["dms", "pages"], ["golive", "pages", "dms"])).toEqual(["golive", "dms", "pages"]);
  });
  it("never shows a section that is not on screen for this person, wherever it was saved", () => {
    expect(orderSidebarSections(["admin", "dms", "lb"], ["lb", "dms"])).toEqual(["dms", "lb"]);
  });
  it("drops unknown and repeated entries and keeps one value per person", () => {
    expect(parseSidebarOrder('["dms","nope","dms",3,"lb"]')).toEqual(["dms", "lb"]);
    expect(parseSidebarOrder('{"a":1}')).toEqual([]);
    expect(sidebarOrderKey("a")).not.toBe(sidebarOrderKey("b"));
  });
});
