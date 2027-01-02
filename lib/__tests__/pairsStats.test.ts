import { expect, it } from "vitest";
import { analyze, change, history, result } from "../pairs/stats";
const bars = Array.from({ length: 650 }, (_, i) => ({
  date: new Date(Date.UTC(2022, 0, i + 1)).toISOString().slice(0, 10),
  close: 100 + i / 10 + Math.sin(i),
}));
const other = bars.map((p, i) => ({ ...p, close: 5000 / p.close + Math.cos(i / 6) }));
it("matches identical series and waits for all prior observations", () => {
  const s = analyze(bars, bars)!;
  expect(s.correlation).toBeCloseTo(1);
  expect(s.days.slice(0, 310).every((d) => d.stretch === null)).toBe(true);
  expect(s.days[310].stretch).toBe(0);
  expect(s.stretch).toBe(0);
  expect(s.halfLife).toBeNull();
});
it("fits an inverse relationship on shared dates", () => {
  const s = analyze(bars, other.slice(2))!;
  expect(s.days).toHaveLength(648);
  expect(s.slope).toBeLessThan(0);
  expect(s.correlation).toBeLessThan(0);
});
it("future changes cannot affect earlier stretches", () => {
  const changed = other.map((p, i) => (i > 400 ? { ...p, close: p.close * 3 } : p));
  const before = analyze(bars, other)!;
  expect(analyze(bars, changed)!.days[400].stretch).toEqual(before.days[400].stretch);
  expect(analyze(bars, changed)!.days[401].stretch).not.toEqual(before.days[401].stretch);
});
const day = { a: 100, b: 50, slope: 1, stretch: 3, date: "start", rolling: null };
it("counts crossings on either side, skipping the next 20 days including day 20", () => {
  const h = history(
    Array.from({ length: 50 }, (_, i) => ({
      ...day,
      date: String(i),
      stretch: [1, 2, 21].includes(i) ? 3 : [22, 23, 24].includes(i) ? -3 : 0,
    })),
  );
  expect(h.cases.map((c) => c.date)).toEqual(["1", "22"]);
  expect(h.back).toBe(2);
  expect(h.median).toBe(2.5);
  expect(h.longest).toBe(3);
});
it("uses simple returns and equal amounts with the original slope sign", () => {
  const end = { ...day, a: 90, b: 60 };
  expect(change(100, 90)).toBeCloseTo(-0.1);
  expect(result(day, end)).toBeCloseTo(0.15);
  expect(result({ ...day, slope: -1 }, end)).toBeCloseTo(-0.05);
  expect(result({ ...day, stretch: -3 }, end)).toBeCloseTo(-0.15);
});
it("keeps unfinished cases out of unavailable outcomes", () => {
  const h = history([{ ...day, stretch: 0 }, day]);
  expect(h.completed).toBe(0);
  expect(h.summary).toEqual([null, null, null]);
});
it("isolates a failed ticker", () => {
  expect(analyze(undefined, bars)).toBeNull();
  expect(analyze(bars, other)).not.toBeNull();
});
