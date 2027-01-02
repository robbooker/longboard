import { expect, it } from "vitest";
import { dealLabel, dealPositions, flagLabels, visibleStrikes, warrantLabel } from "../chatGainersDilution";

const warrant = { strike: 2.1, shares: 4200000, expires: null, filed: "2026-12-03", url: "" };
const deal = { date: warrant.filed, kind: "Offering", price: 1.5, shares: null, url: "" };

it("keeps the nearest four within the price pane, including its edges", () => {
  const all = [9, 1, 8, 7, 2, 6, 4].map(strike => ({ ...warrant, strike }));
  const visible = visibleStrikes(all, 8.9, p => 100 - p * 10, 20, 80);
  expect(visible.map(v => v.warrant.strike)).toEqual([8, 7, 6, 4]);
  expect(visibleStrikes(all, 2, p => p, 2, 2)).toHaveLength(1);
  expect(visibleStrikes(all, 2, () => null, 0, 10)).toEqual([]);
});

it("uses short labels and leaves out missing amounts", () => {
  expect(flagLabels.atm).toBe("Share issuance program filed");
  expect(warrantLabel(warrant)).toBe("Warrants 2.10 · 4.2M");
  expect(warrantLabel({ ...warrant, shares: null })).toBe("Warrants 2.10");
  expect(dealLabel(deal)).toBe("Offering · Dec 3 · $1.50");
  expect(dealLabel({ ...deal, price: null })).toBe("Offering · Dec 3");
});

it("requires a visible candle on the deal day, even between visible dates", () => {
  const day = Date.UTC(2026, 11, 3) / 86400000;
  const days = new Map([[day - 1, 10], [day + 1, 30]]);
  expect(dealPositions([deal], days)).toEqual([undefined]);
  expect(dealPositions([deal], days.set(day, 0))).toEqual([0]);
});

it("keeps unchecked terms on the card without placing a deal marker", () => {
  const unchecked = { ...deal, unadjusted: true };
  const days = new Map([[Date.parse(deal.date) / 86400000, 5]]);
  expect(dealPositions([unchecked, deal], days)).toEqual([undefined, 5]);
  expect(dealLabel(unchecked)).toContain("split history not checked");
  expect(warrantLabel({ ...warrant, unadjusted: true })).toContain("split history not checked");
});
