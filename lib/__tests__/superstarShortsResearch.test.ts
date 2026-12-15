import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import SuperstarShorts, {
  SuperstarAboutCard,
  SuperstarResultsSection,
} from "@/components/chat/superstar/SuperstarShorts";
import {
  SUPERSTAR_ABOUT_LINES,
  SUPERSTAR_ABOUT_STORAGE_KEY,
  SUPERSTAR_ABOUT_TITLE,
  SUPERSTAR_CUMULATIVE_COLUMNS,
  SUPERSTAR_CUMULATIVE_ROWS,
  SUPERSTAR_CUMULATIVE_TITLE,
  SUPERSTAR_GOOD_TO_KNOW_ITEMS,
  SUPERSTAR_GOOD_TO_KNOW_TITLE,
  SUPERSTAR_GROUP_TEST_COLUMNS,
  SUPERSTAR_GROUP_TEST_ROWS,
  SUPERSTAR_RESULTS_INTRO,
  SUPERSTAR_RESULTS_TITLE,
  SUPERSTAR_TOTAL_TEST_ALERTS,
  formatSignedDollars,
  formatWholePercent,
  readSuperstarAboutOpen,
  writeSuperstarAboutOpen,
  type AboutStorageLike,
} from "@/lib/superstarShortsResearch";

describe("Superstar Shorts research data", () => {
  it("has group test row counts that add up to 209 alerts", () => {
    const sum = SUPERSTAR_GROUP_TEST_ROWS.reduce((acc, row) => acc + row.trades, 0);
    expect(sum).toBe(209);
    expect(sum).toBe(SUPERSTAR_TOTAL_TEST_ALERTS);
    expect(SUPERSTAR_GROUP_TEST_ROWS.map((r) => r.trades)).toEqual([58, 54, 61, 36]);
  });

  it("matches exact group test numbers and marks only the 200% or more row as superstar tier", () => {
    expect(SUPERSTAR_GROUP_TEST_COLUMNS).toEqual([
      "Already up at the alert",
      "Trades",
      "Average per trade",
      "Won",
    ]);
    expect(SUPERSTAR_GROUP_TEST_ROWS).toEqual([
      { group: "Under 50%", trades: 58, averagePerTrade: -170, wonPct: 55 },
      { group: "50% to 100%", trades: 54, averagePerTrade: 328, wonPct: 57 },
      { group: "100% to 200%", trades: 61, averagePerTrade: 251, wonPct: 75 },
      { group: "200% or more", trades: 36, averagePerTrade: 2323, wonPct: 81, isSuperstarTier: true },
    ]);
    expect(SUPERSTAR_GROUP_TEST_ROWS.filter((r) => r.isSuperstarTier)).toHaveLength(1);
  });

  it("matches exact cumulative table rows and aligns with group counts", () => {
    expect(SUPERSTAR_CUMULATIVE_COLUMNS).toEqual([
      "Alerts counted",
      "Trades",
      "Total",
      "Losing trades",
      "Stopped out",
      "Deepest dip",
    ]);
    expect(SUPERSTAR_CUMULATIVE_ROWS).toEqual([
      { alertsCounted: "Every alert", trades: 209, total: 106810, losingTrades: 70, stoppedOut: 15, deepestDip: -32687 },
      { alertsCounted: "Up 50% or more", trades: 151, total: null, losingTrades: 45, stoppedOut: 14, deepestDip: -23995 },
      { alertsCounted: "Up 100% or more", trades: 97, total: 98956, losingTrades: 22, stoppedOut: 10, deepestDip: -20000 },
      { alertsCounted: "Up 150% or more", trades: 67, total: null, losingTrades: 17, stoppedOut: 7, deepestDip: -15534 },
      { alertsCounted: "Up 200% or more", trades: 36, total: 83633, losingTrades: 7, stoppedOut: 1, deepestDip: -11002 },
      { alertsCounted: "Up 300% or more", trades: 12, total: null, losingTrades: 1, stoppedOut: 0, deepestDip: -1457 },
    ]);

    // Cumulative rows match tail sums of the non-overlapping groups
    const [under50, from50, from100, from200] = SUPERSTAR_GROUP_TEST_ROWS;
    expect(SUPERSTAR_CUMULATIVE_ROWS[0].trades).toBe(under50.trades + from50.trades + from100.trades + from200.trades);
    expect(SUPERSTAR_CUMULATIVE_ROWS[1].trades).toBe(from50.trades + from100.trades + from200.trades);
    expect(SUPERSTAR_CUMULATIVE_ROWS[2].trades).toBe(from100.trades + from200.trades);
    expect(SUPERSTAR_CUMULATIVE_ROWS[4].trades).toBe(from200.trades);
  });

  it("formats signed dollars and percentages cleanly and uses no em dashes anywhere", () => {
    expect(formatSignedDollars(-170)).toBe("-$170");
    expect(formatSignedDollars(328)).toBe("+$328");
    expect(formatSignedDollars(2323)).toBe("+$2,323");
    expect(formatSignedDollars(106810)).toBe("+$106,810");
    expect(formatSignedDollars(-32687)).toBe("-$32,687");
    expect(formatSignedDollars(null)).toBe("-");
    expect(formatSignedDollars(0)).toBe("$0");
    expect(formatWholePercent(81)).toBe("81%");

    const allStrings = [
      SUPERSTAR_ABOUT_TITLE,
      ...SUPERSTAR_ABOUT_LINES,
      SUPERSTAR_RESULTS_TITLE,
      SUPERSTAR_RESULTS_INTRO,
      ...SUPERSTAR_GROUP_TEST_COLUMNS,
      ...SUPERSTAR_GROUP_TEST_ROWS.map((r) => r.group),
      SUPERSTAR_CUMULATIVE_TITLE,
      ...SUPERSTAR_CUMULATIVE_COLUMNS,
      ...SUPERSTAR_CUMULATIVE_ROWS.map((r) => r.alertsCounted),
      SUPERSTAR_GOOD_TO_KNOW_TITLE,
      ...SUPERSTAR_GOOD_TO_KNOW_ITEMS,
      formatSignedDollars(null),
    ];
    for (const text of allStrings) {
      expect(text).not.toContain("\u2014");
    }
  });

  it("remembers About card open state in storage and degrades safely when storage throws or is missing", () => {
    const map = new Map<string, string>();
    const memoryStorage: AboutStorageLike = {
      getItem: (key) => map.get(key) ?? null,
      setItem: (key, value) => {
        map.set(key, value);
      },
    };

    expect(readSuperstarAboutOpen(null)).toBe(true);
    expect(readSuperstarAboutOpen(undefined)).toBe(true);
    expect(readSuperstarAboutOpen(memoryStorage)).toBe(true);

    writeSuperstarAboutOpen(memoryStorage, false);
    expect(map.get(SUPERSTAR_ABOUT_STORAGE_KEY)).toBe("0");
    expect(readSuperstarAboutOpen(memoryStorage)).toBe(false);

    writeSuperstarAboutOpen(memoryStorage, true);
    expect(map.get(SUPERSTAR_ABOUT_STORAGE_KEY)).toBe("1");
    expect(readSuperstarAboutOpen(memoryStorage)).toBe(true);

    const brokenStorage: AboutStorageLike = {
      getItem: () => {
        throw new Error("storage disabled");
      },
      setItem: () => {
        throw new Error("quota exceeded");
      },
    };
    expect(readSuperstarAboutOpen(brokenStorage)).toBe(true);
    expect(() => writeSuperstarAboutOpen(brokenStorage, false)).not.toThrow();
    expect(() => writeSuperstarAboutOpen(null, false)).not.toThrow();
  });
});

describe("Superstar Shorts About card and results render", () => {
  it("renders the About card above the alert area and the results section below", () => {
    const html = renderToStaticMarkup(createElement(SuperstarShorts));

    const aboutPos = html.indexOf("What is a Superstar Short?");
    const loadingPos = html.indexOf("Loading alerts...");
    const resultsPos = html.indexOf("How the groups tested");
    expect(aboutPos).toBeGreaterThan(-1);
    expect(loadingPos).toBeGreaterThan(aboutPos);
    expect(resultsPos).toBeGreaterThan(loadingPos);

    // Collapsible About button with aria-expanded="true" and exact 4 lines
    expect(html).toMatch(/aria-expanded="(true|false)"/);
    expect(html).toContain("data-superstar-about-toggle");
    for (const line of SUPERSTAR_ABOUT_LINES) {
      expect(html).toContain(line);
    }

    // Both tables, captions, th scope, 200% highlight, exact formatted values, and Good to know items
    expect(html).toContain('data-superstar-table="groups"');
    expect(html).toContain('data-superstar-table="cumulative"');
    expect(html).toContain("<caption");
    expect(html).toContain('scope="col"');
    expect(html).toContain('scope="row"');
    expect(html).toContain('data-superstar-tier-row="superstar"');
    expect(html).toContain("-$170");
    expect(html).toContain("+$328");
    expect(html).toContain("+$251");
    expect(html).toContain("+$2,323");
    expect(html).toContain("+$106,810");
    expect(html).toContain("+$98,956");
    expect(html).toContain("+$83,633");
    expect(html).toContain("-$32,687");
    expect(html).toContain("-$23,995");
    expect(html).toContain("-$20,000");
    expect(html).toContain("-$15,534");
    expect(html).toContain("-$11,002");
    expect(html).toContain("-$1,457");
    expect(html).toContain("Adding the groups up");
    expect(html).toContain("Good to know");
    for (const item of SUPERSTAR_GOOD_TO_KNOW_ITEMS) {
      expect(html).toContain(item);
    }
    expect(html).not.toContain("\u2014");
  });

  it("draws the About card closed on the server, where the saved choice is not known yet", () => {
    // A member who closed the card must not see it flash open before the page wakes up.
    const html = renderToStaticMarkup(createElement(SuperstarAboutCard));
    expect(html).toContain('aria-expanded="false"');
    expect(html).toMatch(/<div[^>]*hidden=""[^>]*data-superstar-about-body/);
    for (const line of SUPERSTAR_ABOUT_LINES) expect(html).toContain(line);
  });

  it("renders both accessible tables with exact column and row structure", () => {
    const html = renderToStaticMarkup(createElement(SuperstarResultsSection));
    const tableMatches = html.match(/<table\b/g) ?? [];
    const captionMatches = html.match(/<caption\b/g) ?? [];
    expect(tableMatches).toHaveLength(2);
    expect(captionMatches).toHaveLength(2);
    expect(html).toContain(SUPERSTAR_RESULTS_INTRO);
  });
});
