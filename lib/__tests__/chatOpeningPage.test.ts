import { describe, expect, it } from "vitest";
import { openingLandsOnHeldPage, openingPageHolds } from "../chatOpeningPage";

const row = (id: string, removed = false) => ({ id, ...(removed ? { removed: true } : {}) });
const page = (...ids: string[]) => ids.map((id) => row(id));

describe("openingPageHolds: the rule the server's first page and a room switch share", () => {
  it("holds a landing message that is in the newest page, wherever it sits", () => {
    expect(openingPageHolds(page("a", "b", "c"), "a")).toBe(true);
    expect(openingPageHolds(page("a", "b", "c"), "b")).toBe(true);
    expect(openingPageHolds(page("a", "b", "c"), "c")).toBe(true);
  });
  it("does not hold one that is not in the page (an unread older than the loaded window)", () => {
    expect(openingPageHolds(page("a", "b", "c"), "older")).toBe(false);
    expect(openingPageHolds([], "a")).toBe(false);
  });
  it("holds nothing when there is no unread message to land at", () => {
    expect(openingPageHolds(page("a", "b"), null)).toBe(false);
    expect(openingPageHolds(page("a", "b"), undefined)).toBe(false);
    expect(openingPageHolds(page("a", "b"), "")).toBe(false);
  });
  it("holds nothing when no newest page has been read yet", () => {
    expect(openingPageHolds(null, "a")).toBe(false);
    expect(openingPageHolds(undefined, "a")).toBe(false);
  });
  it("never lands on a removed row (deletion evidence the page carries for known messages)", () => {
    expect(openingPageHolds([row("a"), row("b", true)], "b")).toBe(false);
    expect(openingPageHolds([row("a"), { id: "b", removed: null }], "b")).toBe(true);
  });
  it("is exactly the server's earlier test on a page with no removed rows", () => {
    const latest = page("m1", "m2", "m3");
    for (const id of ["m1", "m2", "m3", "m0", "m4"])
      expect(openingPageHolds(latest, id)).toBe(latest.some((m) => m.id === id));
  });
});

describe("openingLandsOnHeldPage: a room switch in the browser", () => {
  const newest = page("a", "b", "c");
  it("target in the newest page and in the list: no read around it", () => {
    expect(openingLandsOnHeldPage(newest, page("a", "b", "c"), "b")).toBe(true);
  });
  it("target in the newest page, list not drawn from it yet: still no read (the page is what the list becomes)", () => {
    expect(openingLandsOnHeldPage(newest, [], "b")).toBe(true);
    expect(openingLandsOnHeldPage(newest, page("x", "y"), "b")).toBe(true);
  });
  it("target not in the newest page: the read around it happens, as before", () => {
    expect(openingLandsOnHeldPage(newest, page("a", "b", "c"), "older")).toBe(false);
  });
  it("a list that holds the target is not enough without a newest page read in this opening", () => {
    // A copy kept on the device, or a page read some other way, is never trusted.
    expect(openingLandsOnHeldPage(null, page("a", "b", "c"), "b")).toBe(false);
  });
  it("a target that arrived live after the page was read is read around, as before", () => {
    expect(openingLandsOnHeldPage(newest, page("a", "b", "c", "live"), "live")).toBe(false);
  });
  it("no unread: nothing to land at, so nothing is read either way", () => {
    expect(openingLandsOnHeldPage(newest, page("a", "b", "c"), null)).toBe(false);
  });
  it("a target the list has since seen removed is read around, which answers as before", () => {
    expect(openingLandsOnHeldPage(newest, [row("a"), row("b", true), row("c")], "b")).toBe(false);
    // Another message removed between the two reads changes nothing.
    expect(openingLandsOnHeldPage(newest, [row("a", true), row("b"), row("c")], "b")).toBe(true);
  });
  it("a target removed before the page was read is not held by the page", () => {
    expect(openingLandsOnHeldPage([row("a"), row("b", true)], [row("a"), row("b", true)], "b")).toBe(false);
  });
});
