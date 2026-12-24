import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { resetPivotHistoryLookups, type FormerTickerLookup } from "@/lib/pivotHistoryServer";
import { getCachedMonthlyPivotEnrichment } from "@/lib/scanners/monthlyPivotCache";
import { FakeDb } from "./helpers/fakeSupabase";
import { nyClockToUtcMs } from "@/lib/polygon/client";
import type { Bar } from "@/lib/polygon/types";
import {
  findAllMissedMonthlyPivotsFromDailyBars,
  loadMonthlyPivotDailyBars,
  scanAllMissedMonthlyPivots,
  type DailyBarsFetcher,
} from "../monthlyPivots";

const fakes = vi.hoisted(() => ({ db: null as unknown as FakeDb }));
vi.mock("@supabase/supabase-js", () => ({ createClient: () => fakes.db.client() }));

// A daily bar as Polygon stamps it: midnight New York time.
const bar = (y: number, m: number, d: number, high: number, low: number, close: number): Bar => ({
  time: nyClockToUtcMs(y, m, d, 0, 0) / 1000,
  open: close,
  high,
  low,
  close,
  volume: 100_000,
});

// The shape of AXNX on 2026-12-24 (the same case as lib/__tests__/pivotHistory.test.ts, in daily
// bars): another company's bars until Nov 2024, nothing for two years, then the new company from
// Oct 13 2026, with a 5-for-2 reverse split on Oct 22. The company traded as MIMI before.
const DAY = "2026-12-24";
const FROM_MS = nyClockToUtcMs(2023, 12, 1, 0, 0);
const TO_MS = nyClockToUtcMs(2026, 12, 24, 23, 59);
const oldCompany = [bar(2024, 9, 10, 180, 170, 175), bar(2024, 10, 10, 178, 172, 176), bar(2024, 11, 14, 177, 175, 176)];
const current = [bar(2026, 10, 13, 2.6, 2.2, 2.4), bar(2026, 10, 23, 2.5, 2.0, 2.2), bar(2026, 11, 10, 2.4, 1.9, 2.1), bar(2026, 12, 10, 2.3, 1.8, 2.0)];
// The former symbol's own bars, not adjusted for the later split.
const former = [bar(2026, 7, 10, 1.4, 1.2, 1.3), bar(2026, 8, 10, 3.29, 0.811, 0.8277), bar(2026, 9, 10, 0.9, 0.7, 0.8), bar(2026, 10, 12, 0.9, 0.8, 0.85)];
const splits = [{ executionDate: "2026-10-22", from: 5, to: 2 }];

const fetcher = (byTicker: Record<string, Bar[]>) =>
  vi.fn<DailyBarsFetcher>(async (ticker) => {
    const bars = byTicker[ticker];
    if (!bars) throw new Error(`no bars for ${ticker}`);
    return bars;
  });
const noFormer: FormerTickerLookup = async () => null;
const mimi: FormerTickerLookup = async () => ({ ticker: "MIMI", splits });

beforeEach(() => {
  vi.spyOn(console, "warn").mockImplementation(() => undefined);
});

afterEach(() => {
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  resetPivotHistoryLookups();
});

describe("loadMonthlyPivotDailyBars", () => {
  it("shows the bug it fixes: the raw bars give the other company's pivots", () => {
    const raw = findAllMissedMonthlyPivotsFromDailyBars([...oldCompany, ...current], DAY);
    expect(raw.some((pivot) => pivot.price > 100)).toBe(true);
  });

  it("drops the bars of the company that had the symbol before", async () => {
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AXNX", FROM_MS, TO_MS, DAY, fetcher({ AXNX: [...oldCompany, ...current] }), noFormer);
    expect(lookupFailed).toBe(false);
    expect(bars).toEqual(current);
    expect(findAllMissedMonthlyPivotsFromDailyBars(bars, DAY)).toEqual([]);
  });

  it("puts the former symbol's history in front, scaled by the later split", async () => {
    const fetchDaily = fetcher({ AXNX: [...oldCompany, ...current], MIMI: former });
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AXNX", FROM_MS, TO_MS, DAY, fetchDaily, mimi);
    expect(lookupFailed).toBe(false);
    expect(bars).toHaveLength(former.length + current.length);
    expect(bars.slice(former.length)).toEqual(current);
    expect(bars[1].time).toBe(former[1].time);
    expect(bars[1].high).toBeCloseTo(3.29 * 2.5, 10);
    expect(bars[1].open).toBeCloseTo(0.8277 * 2.5, 10);
    expect(bars[1].volume).toBe(100_000);

    // Aug 2026 under the former symbol: (3.29 + 0.811 + 0.8277) / 3 = 1.643, times 2.5 = 4.107.
    const missed = findAllMissedMonthlyPivotsFromDailyBars(bars, DAY);
    expect(missed).toHaveLength(1);
    expect(missed[0]).toMatchObject({ sourceMonth: "2026-08", activeMonth: "2026-09", activeFromDate: "2026-09-01" });
    expect(missed[0].price).toBeCloseTo(4.107, 3);
  });

  it("returns the stitched bars even when their count and first day match the raw bars", async () => {
    // The former symbol's history starts the same day as the earlier company's and has as many
    // bars, so the raw and the stitched lists have the same length and the same first day.
    const longFormer = [bar(2024, 9, 10, 1.4, 1.2, 1.3), bar(2025, 1, 10, 1.4, 1.2, 1.3), bar(2025, 5, 9, 1.4, 1.2, 1.3), bar(2025, 9, 10, 1.4, 1.2, 1.3), bar(2026, 1, 9, 1.4, 1.2, 1.3), bar(2026, 5, 8, 1.4, 1.2, 1.3), bar(2026, 9, 10, 0.9, 0.7, 0.8), bar(2026, 10, 12, 0.9, 0.8, 0.85)];
    const longOld = [bar(2024, 9, 10, 180, 170, 175), bar(2024, 9, 11, 180, 170, 175), bar(2024, 9, 12, 180, 170, 175), bar(2024, 9, 13, 180, 170, 175), bar(2024, 10, 10, 178, 172, 176), bar(2024, 10, 11, 178, 172, 176), bar(2024, 11, 13, 177, 175, 176), bar(2024, 11, 14, 177, 175, 176)];
    const raw = [...longOld, ...current];
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AXNX", FROM_MS, TO_MS, DAY, fetcher({ AXNX: raw, MIMI: longFormer }), mimi);
    expect(lookupFailed).toBe(false);
    expect(bars).toHaveLength(raw.length);
    expect(bars[0].time).toBe(raw[0].time);
    expect(bars[0].high).toBeCloseTo(1.4 * 2.5, 10);
    expect(bars.every((row) => row.high < 10)).toBe(true);
  });

  it("returns a full, unbroken history as it is, with no extra lookup", async () => {
    const full = [bar(2023, 12, 4, 5, 4, 4.5), bar(2024, 4, 10, 5, 4, 4.5), bar(2024, 8, 20, 6, 5, 5.5), bar(2025, 1, 10, 6, 5, 5.5), bar(2025, 5, 20, 7, 6, 6.5), bar(2025, 10, 1, 7, 6, 6.5), bar(2026, 2, 10, 8, 7, 7.5), bar(2026, 6, 20, 8, 7, 7.5), bar(2026, 11, 2, 9, 8, 8.5)];
    const fetchDaily = fetcher({ AAPL: full });
    const findFormer = vi.fn<FormerTickerLookup>(async () => null);
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AAPL", FROM_MS, TO_MS, DAY, fetchDaily, findFormer);
    expect(lookupFailed).toBe(false);
    expect(bars).toBe(full);
    expect(fetchDaily).toHaveBeenCalledTimes(1);
    expect(findFormer).not.toHaveBeenCalled();
  });

  it("keeps a recent listing's own bars when there is no former symbol", async () => {
    const fetchDaily = fetcher({ NEWCO: current });
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("NEWCO", FROM_MS, TO_MS, DAY, fetchDaily, noFormer);
    expect(lookupFailed).toBe(false);
    expect(bars).toBe(current);
    expect(fetchDaily).toHaveBeenCalledTimes(1);
  });

  it("falls back to the hole cut when the former-symbol lookup fails", async () => {
    const failing: FormerTickerLookup = async () => {
      throw new Error("Polygon returned 500");
    };
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AXNX", FROM_MS, TO_MS, DAY, fetcher({ AXNX: [...oldCompany, ...current] }), failing);
    expect(lookupFailed).toBe(true);
    expect(bars).toEqual(current);
    expect(console.warn).toHaveBeenCalled();
  });

  it("falls back to the hole cut when the former symbol's bars can't be read", async () => {
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AXNX", FROM_MS, TO_MS, DAY, fetcher({ AXNX: [...oldCompany, ...current] }), mimi);
    expect(lookupFailed).toBe(true);
    expect(bars).toEqual(current);
  });

  it("leaves out a former symbol whose scaled price doesn't join up (wrong symbol or scale)", async () => {
    const farOff = former.map((row) => ({ ...row, high: row.high * 40, low: row.low * 40, close: row.close * 40 }));
    const { bars, lookupFailed } = await loadMonthlyPivotDailyBars("AXNX", FROM_MS, TO_MS, DAY, fetcher({ AXNX: [...oldCompany, ...current], MIMI: farOff }), mimi);
    expect(lookupFailed).toBe(false);
    expect(bars).toEqual(current);
  });

  it("returns no bars for a ticker with none", async () => {
    expect(await loadMonthlyPivotDailyBars("NONE", FROM_MS, TO_MS, DAY, fetcher({ NONE: [] }), noFormer)).toEqual({ bars: [], lookupFailed: false });
  });
});

describe("scanAllMissedMonthlyPivots with a reused ticker symbol", () => {
  const aggs = (bars: Bar[]) => ({ results: bars.map((row) => ({ t: row.time * 1000, o: row.open, h: row.high, l: row.low, c: row.close, v: row.volume })) });

  function stubPolygon(answers: { reference: boolean; delisted?: boolean }) {
    const paths: string[] = [];
    vi.stubEnv("POLYGON_API_KEY", "test-polygon-key");
    vi.stubGlobal("fetch", async (input: string | URL) => {
      const url = new URL(String(input));
      paths.push(url.pathname);
      const json = (body: unknown) => new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      if (url.pathname.startsWith("/v2/aggs/ticker/AXNX/range/1/day/")) return json(aggs([...oldCompany, ...current]));
      if (url.pathname.startsWith("/v2/aggs/ticker/MIMI/range/1/day/")) return json(aggs(former));
      if (!answers.reference) return new Response("unavailable", { status: 500 });
      if (url.pathname === "/v3/reference/tickers/AXNX") return json({ results: { cik: "0001234567", type: "CS" } });
      if (url.pathname === "/v3/reference/tickers") {
        if (answers.delisted === false) return json({ results: [] });
        return json({ results: [{ ticker: "MIMI", type: "CS", market: "stocks", delisted_utc: "2026-10-13T00:00:00Z" }] });
      }
      if (url.pathname === "/v3/reference/splits") return json({ results: [{ execution_date: "2026-10-22", split_from: 5, split_to: 2 }] });
      return new Response("not found", { status: 404 });
    });
    return paths;
  }

  it("gives the company's own missed pivot, not the earlier company's", async () => {
    const paths = stubPolygon({ reference: true });
    const pivots = await scanAllMissedMonthlyPivots("AXNX", DAY);
    expect(pivots).toHaveLength(1);
    expect(pivots[0].sourceMonth).toBe("2026-08");
    expect(pivots[0].price).toBeCloseTo(4.107, 3);
    expect(paths.filter((path) => path.startsWith("/v3/reference/"))).toHaveLength(3);
  });

  it("gives no pivot from the earlier company when Polygon's reference lookups fail", async () => {
    stubPolygon({ reference: false });
    const pivots = await scanAllMissedMonthlyPivots("AXNX", DAY);
    expect(pivots.every((pivot) => pivot.price < 10)).toBe(true);
    expect(pivots).toEqual([]);
  });

  describe("the day's saved row (rvol_monthly_pivot_cache)", () => {
    const savedRows = () => fakes.db.rows("rvol_monthly_pivot_cache");

    beforeEach(() => {
      fakes.db = new FakeDb();
      vi.stubEnv("NEXT_PUBLIC_SUPABASE_URL", "https://fake.supabase.test");
      vi.stubEnv("SUPABASE_SERVICE_ROLE_KEY", "test-service-role-key");
    });

    it("is not written when the former-symbol lookup failed, so the next request tries again", async () => {
      stubPolygon({ reference: false });
      const first = await getCachedMonthlyPivotEnrichment("AXNX", 2, DAY);
      expect(first).toMatchObject({ monthlyPivotTarget: null, monthlyPivotCount: 0, monthlyPivotError: null });
      expect(savedRows()).toHaveLength(0);

      // Polygon answers again: the former history is found, and now the row is kept.
      stubPolygon({ reference: true });
      const second = await getCachedMonthlyPivotEnrichment("AXNX", 2, DAY);
      expect(second.monthlyPivotTarget?.price).toBeCloseTo(4.107, 3);
      expect(savedRows()).toHaveLength(1);
    });

    it("is written when Polygon says for certain there is no former symbol", async () => {
      const paths = stubPolygon({ reference: true, delisted: false });
      const scan = await getCachedMonthlyPivotEnrichment("AXNX", 2, DAY);
      expect(scan).toMatchObject({ monthlyPivotTarget: null, monthlyPivotCount: 0, monthlyPivotError: null });
      expect(savedRows()).toHaveLength(1);
      expect(savedRows()[0]).toMatchObject({ et_date: DAY, ticker: "AXNX", pivots: [] });

      // The saved row answers the next request: no Polygon call at all.
      const before = paths.length;
      await getCachedMonthlyPivotEnrichment("AXNX", 2, DAY);
      expect(paths).toHaveLength(before);
    });

    it("is written when the former symbol was found", async () => {
      stubPolygon({ reference: true });
      await getCachedMonthlyPivotEnrichment("AXNX", 2, DAY);
      expect(savedRows()).toHaveLength(1);
      expect((savedRows()[0].pivots as { price: number }[])[0].price).toBeCloseTo(4.107, 3);
    });
  });
});
