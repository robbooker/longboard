/** A number beside one of the parts under the candles: how far down the chart it stands, in CSS pixels, and what it says. */
export type AxisLevel = { y: number; text: string };

const compact = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const short = (n: number) => compact.format(n);

/** 1, 2, 5, 10, 20, 25, 50, 100 and so on: 2.5 only where it is a whole number. */
const ROUND = Array.from({ length: 13 }, (_, i) => 10 ** i).flatMap((ten) => (ten === 1 ? [1, 2, 5] : [ten, 2 * ten, 2.5 * ten, 5 * ten]));

/**
 * Round numbers up to `most`, evenly apart, as many as fit when each needs `apart` of the `room`; always one
 * when `most` is 1 or more. For any part that starts at 0, such as volume.
 */
export function roundLevels(most: number, room: number, apart: number): number[] {
  if (!(most >= 1) || !(room > 0)) return [];
  const step = ROUND.find((n) => n <= most && (n / most) * room >= apart) ?? ROUND.filter((n) => n <= most).pop()!;
  return Array.from({ length: Math.floor(most / step) }, (_, i) => step * (i + 1)).filter((_, i, all) => (step / most) * room >= apart || i === all.length - 1);
}
