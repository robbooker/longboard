import { describe, expect, it } from "vitest";
import { openingLandsOnHeldPage, openingPageHolds } from "../chatOpeningPage";
import { aroundNewerRows, aroundOlderRows, ROOM_PAGE } from "../chatRoomPages";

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
  // Rows in room order, numbered as the server numbers them.
  const numbered = (from: number, to: number) => Array.from({ length: to - from + 1 }, (_, i) => ({ id: `m${from + i}`, unread_seq: from + i }));
  const gone = (id: string, seq: number) => ({ id, unread_seq: seq, removed: true });
  const newest = numbered(41, 120);
  it("a page around a message has room for 39 newer rows, by the server's own numbers", () => {
    expect(ROOM_PAGE).toBe(80);
    expect(aroundOlderRows(ROOM_PAGE)).toBe(40);
    expect(aroundNewerRows(ROOM_PAGE)).toBe(39);
    // The same split the read around a message makes (lib/chatReads/window.ts): older, itself, newer.
    for (const limit of [1, 2, 50, 80, 81]) expect(aroundOlderRows(limit) + 1 + aroundNewerRows(limit)).toBe(limit);
  });
  it("target in the newest page with no more newer rows than a page around it returns: no read around it", () => {
    expect(openingLandsOnHeldPage(newest, newest, "m120")).toBe(true);
    expect(openingLandsOnHeldPage(newest, newest, "m100")).toBe(true);
    expect(openingLandsOnHeldPage(newest, newest, "m81")).toBe(true); // exactly 39 newer
  });
  it("target in the newest page with more newer rows than that: the read around it is made, as before", () => {
    expect(openingLandsOnHeldPage(newest, newest, "m80")).toBe(false); // 40 newer
    expect(openingLandsOnHeldPage(newest, newest, "m41")).toBe(false);
  });
  it("counts the newer rows the list holds too (messages that arrived live after the page was read)", () => {
    const live = [...newest, { id: "m121", unread_seq: 121 }];
    expect(openingLandsOnHeldPage(newest, live, "m81")).toBe(false); // 39 in the page + 1 live
    expect(openingLandsOnHeldPage(newest, live, "m82")).toBe(true);
    // A row in both is one row; removed and unsaved rows are not messages below the landing row.
    expect(openingLandsOnHeldPage(newest, [...newest, gone("x", 130), { id: "pending-1" }], "m81")).toBe(true);
  });
  it("target in the newest page, list not drawn from it yet: still no read (the page is what the list becomes)", () => {
    expect(openingLandsOnHeldPage(newest, [], "m100")).toBe(true);
  });
  it("target not in the newest page (an unread older than the loaded window): the read around it, as before", () => {
    expect(openingLandsOnHeldPage(newest, newest, "m20")).toBe(false);
  });
  it("a list that holds the target is not enough without a newest page read in this opening", () => {
    // A copy kept on the device, or a page read some other way, is never trusted.
    expect(openingLandsOnHeldPage(null, newest, "m100")).toBe(false);
  });
  it("a target that arrived live after the page was read is read around, as before", () => {
    expect(openingLandsOnHeldPage(newest, [...newest, { id: "m121", unread_seq: 121 }], "m121")).toBe(false);
  });
  it("no unread: nothing to land at, so nothing is read either way", () => {
    expect(openingLandsOnHeldPage(newest, newest, null)).toBe(false);
  });
  it("a target the list has since seen removed is read around, which answers as before", () => {
    const seen = newest.map((m) => (m.id === "m100" ? { ...m, removed: true } : m));
    expect(openingLandsOnHeldPage(newest, seen, "m100")).toBe(false);
    // Another message removed between the two reads changes nothing.
    const other = newest.map((m) => (m.id === "m90" ? { ...m, removed: true } : m));
    expect(openingLandsOnHeldPage(newest, other, "m100")).toBe(true);
  });
  it("a target removed before the page was read is not held by the page", () => {
    const page = newest.map((m) => (m.id === "m100" ? { ...m, removed: true } : m));
    expect(openingLandsOnHeldPage(page, page, "m100")).toBe(false);
  });
  it("a target whose place in the room is unknown is read around", () => {
    expect(openingLandsOnHeldPage([{ id: "a" }, { id: "b" }], [], "a")).toBe(false);
  });
  it("the limit is the caller's when given", () => {
    expect(openingLandsOnHeldPage(newest, newest, "m118", 1)).toBe(false);
    expect(openingLandsOnHeldPage(newest, newest, "m119", 1)).toBe(true);
  });
});
