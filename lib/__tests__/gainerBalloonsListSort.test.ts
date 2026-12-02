import { describe, expect, it } from "vitest";
import {
  compareSortValues,
  firstListSortDir,
  nextListSort,
  parseListSort,
  parseSortableNumber,
  sameListRows,
  sortBalloonsListRows,
  type BalloonsListRow,
} from "@/lib/gainerBalloons/listSort";

const row = (ticker: string, pctChange: number | null, volume: number | null): BalloonsListRow => ({
  ticker,
  pctChange,
  volume,
});

describe("Gainer Balloons fallback table sorting (#591)", () => {
  describe("parseSortableNumber", () => {
    it("parses raw numbers, percents, prices, commas, and K/M/B/T suffixes", () => {
      expect(parseSortableNumber(45.2)).toBe(45.2);
      expect(parseSortableNumber(-3.2)).toBe(-3.2);
      expect(parseSortableNumber(0)).toBe(0);
      expect(parseSortableNumber("+45.0%")).toBe(45);
      expect(parseSortableNumber("-12.3%")).toBe(-12.3);
      expect(parseSortableNumber("0.0%")).toBe(0);
      expect(parseSortableNumber("$2.50")).toBe(2.5);
      expect(parseSortableNumber("$0.4512")).toBe(0.4512);
      expect(parseSortableNumber("$1,234.50")).toBe(1234.5);
      expect(parseSortableNumber("949.2K")).toBe(949_200);
      expect(parseSortableNumber("1.20M")).toBe(1_200_000);
      expect(parseSortableNumber("2.5B")).toBe(2_500_000_000);
      expect(parseSortableNumber("1.1T")).toBe(1_100_000_000_000);
      expect(parseSortableNumber("400,000")).toBe(400_000);
      expect(parseSortableNumber("12.4k")).toBe(12_400);
    });

    it("treats dashes, empty strings, null, undefined, and non-finite numbers as missing", () => {
      for (const missing of [null, undefined, "", "   ", "-", "—", "–", Number.NaN, Infinity, -Infinity, "abc"]) {
        expect(parseSortableNumber(missing), String(missing)).toBeNull();
      }
    });
  });

  describe("compareSortValues", () => {
    it("sorts numbers numerically (including K/M/B magnitudes) and puts dashes/null last both ways", () => {
      const volumes = ["950K", "1.20M", "—", "2.5B", "400", "-"];
      const desc = [...volumes].sort((a, b) =>
        compareSortValues(parseSortableNumber(a), parseSortableNumber(b), "desc"),
      );
      const asc = [...volumes].sort((a, b) =>
        compareSortValues(parseSortableNumber(a), parseSortableNumber(b), "asc"),
      );
      expect(desc).toEqual(["2.5B", "1.20M", "950K", "400", "—", "-"]);
      expect(asc).toEqual(["400", "950K", "1.20M", "2.5B", "—", "-"]);
    });

    it("sorts text alphabetically and puts empty/dash values last both ways", () => {
      const tickers = ["USCC", "—", "CHNA", "", "HKGO"];
      expect([...tickers].sort((a, b) => compareSortValues(a, b, "asc"))).toEqual([
        "CHNA",
        "HKGO",
        "USCC",
        "—",
        "",
      ]);
      expect([...tickers].sort((a, b) => compareSortValues(a, b, "desc"))).toEqual([
        "USCC",
        "HKGO",
        "CHNA",
        "—",
        "",
      ]);
    });
  });

  describe("sortBalloonsListRows", () => {
    const sample: BalloonsListRow[] = [
      row("USBB", 12.0, 420_000),
      row("CHNA", 190.0, 4_200_000),
      row("DOWN", null, null),
      row("ISRL", 118.2, 6_000_000),
      row("FADE", -8.5, 2_000_000),
      row("MEGA", 45.0, 1_500_000_000),
      row("ZERO", 0.0, 950_000),
    ];

    it("keeps the default order (biggest volume first, then ticker A–Z, missing last) without mutating input", () => {
      const before = sample.map((r) => r.ticker);
      const sorted = sortBalloonsListRows(sample, null);
      expect(sorted.map((r) => r.ticker)).toEqual(["MEGA", "ISRL", "CHNA", "FADE", "ZERO", "USBB", "DOWN"]);
      expect(sample.map((r) => r.ticker)).toEqual(before);
    });

    it("sorts Change numerically both ways with negatives, zero, and dashes last", () => {
      expect(sortBalloonsListRows(sample, { key: "change", dir: "desc" }).map((r) => r.ticker)).toEqual([
        "CHNA",
        "ISRL",
        "MEGA",
        "USBB",
        "ZERO",
        "FADE",
        "DOWN",
      ]);
      expect(sortBalloonsListRows(sample, { key: "change", dir: "asc" }).map((r) => r.ticker)).toEqual([
        "FADE",
        "ZERO",
        "USBB",
        "MEGA",
        "ISRL",
        "CHNA",
        "DOWN",
      ]);
    });

    it("sorts Volume numerically across K/M/B magnitudes with dashes last both ways", () => {
      expect(sortBalloonsListRows(sample, { key: "volume", dir: "desc" }).map((r) => r.ticker)).toEqual([
        "MEGA",
        "ISRL",
        "CHNA",
        "FADE",
        "ZERO",
        "USBB",
        "DOWN",
      ]);
      expect(sortBalloonsListRows(sample, { key: "volume", dir: "asc" }).map((r) => r.ticker)).toEqual([
        "USBB",
        "ZERO",
        "FADE",
        "CHNA",
        "ISRL",
        "MEGA",
        "DOWN",
      ]);
    });

    it("sorts Ticker alphabetically both ways", () => {
      expect(sortBalloonsListRows(sample, { key: "symbol", dir: "asc" }).map((r) => r.ticker)).toEqual([
        "CHNA",
        "DOWN",
        "FADE",
        "ISRL",
        "MEGA",
        "USBB",
        "ZERO",
      ]);
      expect(sortBalloonsListRows(sample, { key: "symbol", dir: "desc" }).map((r) => r.ticker)).toEqual([
        "ZERO",
        "USBB",
        "MEGA",
        "ISRL",
        "FADE",
        "DOWN",
        "CHNA",
      ]);
    });

    it("keeps ties stable (preserving input order for equal values and multiple dashes)", () => {
      const tied: BalloonsListRow[] = [
        row("ZETA", 50.0, 100_000),
        row("MISS1", null, null),
        row("ALPHA", 50.0, 900_000),
        row("MISS2", null, null),
        row("MID", 50.0, 500_000),
      ];
      expect(sortBalloonsListRows(tied, { key: "change", dir: "desc" }).map((r) => r.ticker)).toEqual([
        "ZETA",
        "ALPHA",
        "MID",
        "MISS1",
        "MISS2",
      ]);
      expect(sortBalloonsListRows(tied, { key: "change", dir: "asc" }).map((r) => r.ticker)).toEqual([
        "ZETA",
        "ALPHA",
        "MID",
        "MISS1",
        "MISS2",
      ]);
      const sameVol: BalloonsListRow[] = [
        row("B2", 10, 500_000),
        row("A1", 90, 500_000),
        row("C3", 40, 500_000),
      ];
      expect(sortBalloonsListRows(sameVol, { key: "volume", dir: "desc" }).map((r) => r.ticker)).toEqual([
        "B2",
        "A1",
        "C3",
      ]);
      expect(sortBalloonsListRows(sameVol, { key: "volume", dir: "asc" }).map((r) => r.ticker)).toEqual([
        "B2",
        "A1",
        "C3",
      ]);
    });
  });

  describe("sort cycle and storage parsing (reusing Gainers Table rules)", () => {
    it("cycles Ticker asc -> desc -> default, and numbers desc -> asc -> default", () => {
      expect(firstListSortDir("symbol")).toBe("asc");
      expect(firstListSortDir("change")).toBe("desc");
      expect(firstListSortDir("volume")).toBe("desc");

      expect(nextListSort(null, "symbol")).toEqual({ key: "symbol", dir: "asc" });
      expect(nextListSort({ key: "symbol", dir: "asc" }, "symbol")).toEqual({ key: "symbol", dir: "desc" });
      expect(nextListSort({ key: "symbol", dir: "desc" }, "symbol")).toBeNull();

      expect(nextListSort(null, "change")).toEqual({ key: "change", dir: "desc" });
      expect(nextListSort({ key: "change", dir: "desc" }, "change")).toEqual({ key: "change", dir: "asc" });
      expect(nextListSort({ key: "change", dir: "asc" }, "change")).toBeNull();

      expect(nextListSort({ key: "change", dir: "desc" }, "volume")).toEqual({ key: "volume", dir: "desc" });
    });

    it("parses only valid fallback-table sort choices from storage", () => {
      expect(parseListSort(JSON.stringify({ key: "change", dir: "desc" }))).toEqual({ key: "change", dir: "desc" });
      expect(parseListSort(JSON.stringify({ key: "symbol", dir: "asc" }))).toEqual({ key: "symbol", dir: "asc" });
      expect(parseListSort(JSON.stringify({ key: "volume", dir: "asc" }))).toEqual({ key: "volume", dir: "asc" });
      for (const bad of [
        null,
        undefined,
        "",
        "{",
        JSON.stringify({ key: "price", dir: "desc" }),
        JSON.stringify({ key: "borrow", dir: "asc" }),
        JSON.stringify({ key: "change", dir: "up" }),
      ]) {
        expect(parseListSort(bad)).toBeNull();
      }
    });

    it("detects when row snapshots are unchanged", () => {
      const a = [row("CHNA", 12.5, 4_000_000), row("DOWN", null, null)];
      const b = [row("CHNA", 12.5, 4_000_000), row("DOWN", null, null)];
      const c = [row("CHNA", 15.0, 4_000_000), row("DOWN", null, null)];
      expect(sameListRows(a, b)).toBe(true);
      expect(sameListRows(a, c)).toBe(false);
      expect(sameListRows(a, a.slice(0, 1))).toBe(false);
    });
  });
});
