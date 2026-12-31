import { expect, it } from "vitest";
import { roundLevels, short } from "@/components/chat/liveChart/levels";

it.each([
  [82_400, 80, 18, [20_000, 40_000, 60_000, 80_000]],
  [82_400, 40, 18, [50_000]],
  [1_300_000, 60, 18, [500_000, 1_000_000]],
  [9, 90, 18, [2, 4, 6, 8]],
  [1, 40, 18, [1]],
  [90, 20, 18, [50]],
  [0, 40, 18, []],
  [100, 0, 18, []],
])("round numbers for %d in %d pixels", (most, room, apart, want) => {
  expect(roundLevels(most, room, apart)).toEqual(want);
});

it("numbers never touch, and there is always one", () => {
  for (const room of [32, 47, 60, 96])
    for (let most = 1; most < 5e9; most = Math.ceil(most * 1.37)) {
      const all = roundLevels(most, room, 18);
      expect(all.length).toBeGreaterThan(0);
      expect(all[all.length - 1]).toBeLessThanOrEqual(most);
      if (all.length > 1) expect(((all[1] - all[0]) / most) * room).toBeGreaterThanOrEqual(18);
    }
});

it("is written short", () => {
  expect([250, 2_500, 20_000, 1_500_000, 2e9].map(short)).toEqual(["250", "2.5K", "20K", "1.5M", "2B"]);
});
