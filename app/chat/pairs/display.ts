import type { favorites } from "@/lib/pairs/favorites";
import type { Stats } from "@/lib/pairs/stats";
export type Pair = Omit<(typeof favorites)[number], "invertB"> & { stats: Stats | null };
export const num = (v: number | null, d = 2) => (v === null ? "—" : v.toFixed(d));
export function side(p: Pair, t: Stats) {
  if (t.slope < 0)
    return (
      "Normally opposite. Both are " +
      (Math.abs(t.stretch) < 0.005
        ? "near their usual levels"
        : (t.stretch > 0 ? "high" : "low") + " compared with their usual relationship.")
    );
  return Math.abs(t.stretch) < 0.005 ? "In line" : (t.stretch > 0 ? p.first : p.second) + " is high";
}
