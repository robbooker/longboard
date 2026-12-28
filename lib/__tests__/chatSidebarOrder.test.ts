import { expect, it } from "vitest";
import { SIDEBAR_SECTIONS, moveSidebarSection, orderSidebarSections, parseSidebarOrder, sidebarZoneStarts } from "@/lib/chatSidebarOrder";

it("skips an unowned product in saved order and inserts More after Pages as one movable section", () => {
  const saved = parseSidebarOrder('["ss","club","pages","search","dms"]');
  expect(saved).toEqual(["ss", "club", "pages", "dms"]);
  const present = ["club", "pages", "more", "dms"] as const;
  expect(orderSidebarSections(saved, present)).toEqual(present);
  const moved = parseSidebarOrder(moveSidebarSection(saved, present, "more", -1));
  expect(orderSidebarSections(moved, present)).toEqual(["club", "more", "pages", "dms"]);
  expect(orderSidebarSections(saved, [...present, "lb"])).toEqual(["lb", ...present]);
});

it("marks only changes between the five zones in the standard order", () => {
  expect(sidebarZoneStarts(SIDEBAR_SECTIONS)).toEqual(["lb", "gainers", "more", "dms"]);
  expect(sidebarZoneStarts(["club", "gainers", "free", "apps", "more", "dms"])).toEqual(["gainers", "more", "dms"]);
  expect(sidebarZoneStarts(["top", "lb", "ss", "admin", "pages", "dms"])).toEqual(["lb", "admin", "dms"]);
});

it("uses the visible order, even when a zone is split by a move", () => {
  expect(sidebarZoneStarts(["club", "apps", "lb", "top", "pinned", "dms"])).toEqual(["apps", "lb", "top", "dms"]);
  expect(sidebarZoneStarts(["gainers", "pages"])).toEqual([]);
  expect(sidebarZoneStarts(["more"])).toEqual([]);
  expect(sidebarZoneStarts([])).toEqual([]);
});
