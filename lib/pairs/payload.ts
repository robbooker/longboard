import type { favorites } from "./favorites";
import type { Stats } from "./stats";

type Row = Omit<(typeof favorites)[number], "invertB"> & { stats: Stats | null };
export function pack(rows: Row[]) {
  const calendars: string[][] = [];
  const pairs = rows.map(({ id, a, b, first, second, group, stats }) => {
    const pair = { id, a, b, first, second, group };
    if (!stats) return { ...pair, stats: null };
    const { days, ...summary } = stats;
    const dates = days.map((d) => d.date);
    let calendar = calendars.findIndex(
      (c) => c.length === dates.length && c.every((date, i) => date === dates[i]),
    );
    if (calendar < 0) calendar = calendars.push(dates) - 1;
    // Both indicator columns end today. Omit the leading unavailable observations.
    const columns = {
      calendar,
      a: days.map((d) => d.a),
      b: days.map((d) => d.b),
      rolling: days.slice(60).map((d) => d.rolling),
      stretch: days.slice(310).map((d) => d.stretch),
    };
    return { ...pair, stats: { ...summary, days: columns } };
  });
  return JSON.stringify({ calendars, pairs }, (_, v) =>
    typeof v === "number" ? Number(v.toPrecision(5)) : v,
  );
}

type Columns = {
  calendar: number;
  a: number[];
  b: number[];
  rolling: (number | null)[];
  stretch: (number | null)[];
};
type PackedRow = Omit<Row, "stats"> & { stats: (Omit<Stats, "days"> & { days: Columns }) | null };
export function unpack({ calendars, pairs }: { calendars: string[][]; pairs: PackedRow[] }) {
  return pairs.map(({ stats, ...pair }) => {
    if (!stats) return { ...pair, stats: null };
    const { days: c, ...summary } = stats;
    const dates = calendars[c.calendar];
    const days = dates.map((date, i) => ({
      date,
      a: c.a[i],
      b: c.b[i],
      rolling: c.rolling[i + c.rolling.length - dates.length] ?? null,
      stretch: c.stretch[i + c.stretch.length - dates.length] ?? null,
    }));
    return { ...pair, stats: { ...summary, days } };
  });
}
