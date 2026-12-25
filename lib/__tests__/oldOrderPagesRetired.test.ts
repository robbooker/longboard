import { describe, expect, it, vi } from "vitest";
import { existsSync, readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import * as nextStaticInfo from "next/dist/build/analysis/get-page-static-info";

// Next's own matcher compiler (it is there at run time; its type file does not list it).
const { getMiddlewareMatchers } = nextStaticInfo as unknown as { getMiddlewareMatchers: (matchers: string[], config: { basePath: string }) => { regexp: string }[] };

// The old /alpaca and /tradezero order screens are retired: they could send the same order twice
// (no order id of our own, no time limit). Members trade through the Trading Desk in the chat.
// Nothing under the old addresses may place, change or cancel an order again, and the two pages
// only send a signed-in visitor to the chat.

vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect:${to}`);
  },
}));

import AlpacaPage from "@/app/alpaca/page";
import TradeZeroPage from "@/app/tradezero/page";
import { config as middlewareConfig } from "@/middleware";
import * as alpacaRoute from "@/app/api/alpaca/route";
import * as alpacaPositionsRoute from "@/app/api/alpaca/positions/route";
import * as tradeZeroRoute from "@/app/api/tradezero/route";

const OLD_API_DIRS = ["app/api/alpaca", "app/api/tradezero"];
// The read-only routes that still have a caller: the Workspace and Surf portfolio panel
// (/api/alpaca, /api/tradezero) and the positions list on the stacked charts (/api/alpaca/positions).
const KEPT_ROUTES = ["app/api/alpaca/positions/route.ts", "app/api/alpaca/route.ts", "app/api/tradezero/route.ts"];

function filesUnder(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.posix.join(dir, entry.name);
    return entry.isDirectory() ? filesUnder(full) : [full];
  });
}

describe("the old order pages are retired", () => {
  it("leaves only the read-only routes under the old addresses", () => {
    expect(OLD_API_DIRS.flatMap(filesUnder).sort()).toEqual(KEPT_ROUTES);
    for (const gone of ["app/api/alpaca/orders/route.ts", "app/api/alpaca/orders/[id]/route.ts", "app/api/tradezero/orders/route.ts"]) expect(existsSync(gone), gone).toBe(false);
  });

  it("the routes that stay can only read: GET alone, and no request to a broker that is not a GET", () => {
    for (const route of [alpacaRoute, alpacaPositionsRoute, tradeZeroRoute]) expect(Object.keys(route)).toEqual(["GET"]);
    for (const file of KEPT_ROUTES) {
      const source = readFileSync(file, "utf8");
      expect(source, file).not.toMatch(/method\s*:/);
      expect(source, file).not.toMatch(/\/orders?\b/);
    }
  });

  it("sends a signed-in visitor of either old page to the chat, where the Trading Desk is", () => {
    expect(() => AlpacaPage()).toThrow("redirect:/chat");
    expect(() => TradeZeroPage()).toThrow("redirect:/chat");
    for (const page of ["app/alpaca/page.tsx", "app/tradezero/page.tsx"]) {
      const source = readFileSync(page, "utf8");
      expect(source, page).not.toContain("use client");
      expect(source, page).not.toContain("fetch(");
    }
  });

  it("still asks for a sign-in on the old pages and on every route that is left", () => {
    const matchers = getMiddlewareMatchers(middlewareConfig.matcher.filter((entry): entry is string => typeof entry === "string"), { basePath: "" }).map((matcher) => new RegExp(matcher.regexp));
    for (const pathname of ["/alpaca", "/tradezero", "/api/alpaca", "/api/alpaca/positions", "/api/tradezero", "/api/alpaca/orders", "/api/tradezero/orders"]) expect(matchers.some((matcher) => matcher.test(pathname)), pathname).toBe(true);
  });

  it("no longer offers the old pages in the top menu, and nothing else in the app calls a removed route", () => {
    const nav = readFileSync("components/DashboardNav.tsx", "utf8");
    expect(nav).not.toMatch(/["'`]\/(alpaca|tradezero)["'`]/);
    const removed = /\/api\/(alpaca\/(orders|account|activities)|tradezero\/(orders|account|accounts|positions|routes))\b/;
    const sources = ["app", "components", "lib"].flatMap(filesUnder).filter((file) => /\.(ts|tsx)$/.test(file) && !file.includes("/__tests__/"));
    expect(sources.filter((file) => removed.test(readFileSync(file, "utf8")))).toEqual([]);
  });
});
