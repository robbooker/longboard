import { describe, expect, it } from "vitest";
import type { GainersTableRow } from "@/lib/chatGainersFacts";
import {
  STUDIO_GAINERS_HIGHLIGHT_MS,
  STUDIO_GAINERS_MISSING,
  STUDIO_GAINERS_POLL_MS,
  advanceGainersSeen,
  mergeFreshHighlights,
  miniAlertTimeLabel,
  miniChangeLabel,
  miniPriceLabel,
  nextHighlightExpiryMs,
  orderMiniGainersRows,
  parseCollapsedPreference,
  pruneFreshHighlights,
  resolveInitialCollapsed,
  type GainersSeen,
  type StudioGainersAlertRow,
} from "@/lib/studioGainersMini";

const alertRow = (sym: string, lastAlertAt: string): StudioGainersAlertRow => ({ sym, lastAlertAt });

const fullRow = (sym: string, lastAlertAt: string): GainersTableRow => ({
  sym,
  lastAlertAt,
  alerts: 1,
  country: null,
  countryChecked: true,
  cashUsd: null,
  cashMonthsLeft: null,
  cashFlowPositive: false,
  cashChecked: true,
  instOwnPct: null,
  instOwnChecked: true,
  notFound: false,
  quote: null,
});

const DAY = "2026-12-15";

/** Feed reads in order; returns the highlighted tickers of each read. */
function reads(...polls: [string, StudioGainersAlertRow[]][]): string[][] {
  let seen: GainersSeen | null = null;
  return polls.map(([day, rows]) => {
    const result = advanceGainersSeen(seen, day, rows);
    seen = result.seen;
    return result.fresh;
  });
}

describe("advanceGainersSeen", () => {
  it("highlights nothing on the first load", () => {
    expect(reads([DAY, [alertRow("AEHL", "2026-12-15T14:30:00.000Z"), alertRow("NEWT", "2026-12-15T14:25:00.000Z")]])).toEqual([[]]);
  });

  it("highlights a new ticker after the first load (including from an empty list)", () => {
    const aehl = alertRow("AEHL", "2026-12-15T14:30:00.000Z");
    expect(reads([DAY, []], [DAY, [aehl]], [DAY, [alertRow("FRSH", "2026-12-15T14:32:00.000Z"), aehl]])).toEqual([[], ["AEHL"], ["FRSH"]]);
  });

  it("highlights an existing ticker whose latest-alert time moves forward, once", () => {
    const aehl = alertRow("AEHL", "2026-12-15T14:30:00.000Z");
    const first = [aehl, alertRow("NEWT", "2026-12-15T14:25:00.000Z")];
    const second = [alertRow("NEWT", "2026-12-15T14:35:00.000Z"), aehl];
    expect(reads([DAY, first], [DAY, second], [DAY, second])).toEqual([[], ["NEWT"], []]);
  });

  it("highlights nothing on a re-read of the same data or equivalent timestamps", () => {
    expect(
      reads(
        [DAY, [alertRow("AEHL", "2026-12-15T14:30:00Z")]],
        [DAY, [alertRow("AEHL", "2026-12-15T14:30:00.000Z")]],
      ),
    ).toEqual([[], []]);
  });

  it("does not highlight when an alert timestamp moves backward or is unparseable", () => {
    expect(
      reads(
        [DAY, [alertRow("AEHL", "2026-12-15T14:30:00.000Z")]],
        [DAY, [alertRow("AEHL", "2026-12-15T14:20:00.000Z")]],
        [DAY, [alertRow("AEHL", "not-a-date")]],
        [DAY, [alertRow("AEHL", "2026-12-15T14:30:00.000Z")]],
      ),
    ).toEqual([[], [], [], []]);
  });

  it("a ticker that leaves and comes back with the same alert stays quiet; with a newer alert it highlights", () => {
    const aehl = alertRow("AEHL", "2026-12-15T14:30:00.000Z");
    const newt = alertRow("NEWT", "2026-12-15T14:25:00.000Z");
    expect(
      reads(
        [DAY, [aehl, newt]],
        [DAY, [aehl]],
        [DAY, [aehl, newt]],
        [DAY, [aehl]],
        [DAY, [alertRow("NEWT", "2026-12-15T14:40:00.000Z"), aehl]],
      ),
    ).toEqual([[], [], [], [], ["NEWT"]]);
  });

  it("a new Eastern day is a fresh baseline: nothing lights up and yesterday's set is dropped", () => {
    const yesterday = [alertRow("AEHL", "2026-12-15T14:30:00.000Z"), alertRow("NEWT", "2026-12-15T14:25:00.000Z")];
    const today = [alertRow("AEHL", "2026-12-16T09:05:00.000Z"), alertRow("FRSH", "2026-12-16T09:01:00.000Z")];
    let seen: GainersSeen | null = advanceGainersSeen(null, DAY, yesterday).seen;
    const rolled = advanceGainersSeen(seen, "2026-12-16", today);
    expect(rolled.fresh).toEqual([]);
    expect([...rolled.seen.latest.keys()].sort()).toEqual(["AEHL", "FRSH"]);
    seen = rolled.seen;
    // Midnight with the tab open: the list empties, then the new day's first alerts each highlight.
    expect(reads([DAY, yesterday], ["2026-12-16", []], ["2026-12-16", [alertRow("NEWT", "2026-12-16T05:00:00.000Z")]])).toEqual([[], [], ["NEWT"]]);
    expect(advanceGainersSeen(seen, "2026-12-16", [...today, alertRow("NEWT", "2026-12-16T09:10:00.000Z")]).fresh).toEqual(["NEWT"]);
  });

  it("handles several new or updated tickers at once, each listed once, and odd ticker names", () => {
    expect(
      reads(
        [DAY, [alertRow("AEHL", "2026-12-15T14:30:00.000Z")]],
        [
          DAY,
          [
            alertRow("FRSH", "2026-12-15T14:33:00.000Z"),
            alertRow("AEHL", "2026-12-15T14:32:00.000Z"),
            alertRow("FRSH", "2026-12-15T14:33:00.000Z"),
            alertRow("constructor", "2026-12-15T14:31:00.000Z"),
          ],
        ],
      ),
    ).toEqual([[], ["FRSH", "AEHL", "constructor"]]);
  });
});

describe("highlight expiry state helpers", () => {
  it("merges fresh tickers, increments seq on repeat alerts, and prunes expired entries", () => {
    const t0 = 1_000_000;
    const s1 = mergeFreshHighlights({}, ["AEHL"], t0);
    expect(s1).toEqual({ AEHL: { expiresAt: t0 + STUDIO_GAINERS_HIGHLIGHT_MS, seq: 1 } });
    expect(nextHighlightExpiryMs(s1, t0 + 3000)).toBe(STUDIO_GAINERS_HIGHLIGHT_MS - 3000);

    const s2 = mergeFreshHighlights(s1, ["AEHL", "FRSH"], t0 + 3000);
    expect(s2.AEHL).toEqual({ expiresAt: t0 + 3000 + STUDIO_GAINERS_HIGHLIGHT_MS, seq: 2 });
    expect(s2.FRSH).toEqual({ expiresAt: t0 + 3000 + STUDIO_GAINERS_HIGHLIGHT_MS, seq: 1 });

    // No change when nothing expired yet
    expect(pruneFreshHighlights(s2, t0 + 5000)).toBe(s2);

    // Cleared once expiry passes
    const s3 = pruneFreshHighlights(s2, t0 + 3000 + STUDIO_GAINERS_HIGHLIGHT_MS);
    expect(s3).toEqual({});
    expect(nextHighlightExpiryMs(s3, t0 + 20_000)).toBeNull();
  });
});

describe("mini formatting and preference helpers", () => {
  it("reuses the 15s poll interval and formats values without em dashes", () => {
    expect(STUDIO_GAINERS_POLL_MS).toBe(15_000);
    expect(STUDIO_GAINERS_HIGHLIGHT_MS).toBe(8_000);
    expect(STUDIO_GAINERS_MISSING).toBe("-");

    expect(miniPriceLabel(null)).toBe("-");
    expect(miniPriceLabel({ price: 2.5, changePct: 52.34, volume: 1000 })).toBe("$2.50");
    expect(miniPriceLabel({ price: 0.45123, changePct: -12.34, volume: 1000 })).toBe("$0.4512");

    expect(miniChangeLabel(null)).toBe("-");
    expect(miniChangeLabel({ price: 2.5, changePct: 52.34, volume: 1000 })).toBe("+52.3%");
    expect(miniChangeLabel({ price: 0.45, changePct: -12.34, volume: 1000 })).toBe("-12.3%");

    expect(miniAlertTimeLabel("2026-12-15T14:42:00.000Z", "en-US", "America/Chicago")).toBe("8:42");
    expect(miniAlertTimeLabel("bad-date")).toBe("-");
  });

  it("orders rows newest alert first", () => {
    const ordered = orderMiniGainersRows([
      fullRow("OLD", "2026-12-15T14:10:00.000Z"),
      fullRow("NEW", "2026-12-15T14:40:00.000Z"),
      fullRow("MID", "2026-12-15T14:25:00.000Z"),
    ]);
    expect(ordered.map((r) => r.sym)).toEqual(["NEW", "MID", "OLD"]);
  });

  it("parses and resolves collapsed preference cleanly", () => {
    expect(parseCollapsedPreference("1")).toBe(true);
    expect(parseCollapsedPreference("true")).toBe(true);
    expect(parseCollapsedPreference("0")).toBe(false);
    expect(parseCollapsedPreference("false")).toBe(false);
    expect(parseCollapsedPreference(null)).toBeNull();
    expect(parseCollapsedPreference("garbage")).toBeNull();

    // Unset preference: expanded on desktop, collapsed on narrow screens
    expect(resolveInitialCollapsed(null, false)).toBe(false);
    expect(resolveInitialCollapsed(null, true)).toBe(true);
    // Explicit saved preference always wins
    expect(resolveInitialCollapsed(true, false)).toBe(true);
    expect(resolveInitialCollapsed(false, true)).toBe(false);
  });
});
