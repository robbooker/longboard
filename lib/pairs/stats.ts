export type Price = { date: string; close: number };
type Day = {
  date: string;
  a: number;
  b: number;
  rolling: number | null;
  stretch: number | null;
  slope?: number | null;
};
const mean = (x: number[]) => x.reduce((s, n) => s + n, 0) / x.length;
const sd = (x: number[]) => {
  const m = mean(x);
  return Math.sqrt(mean(x.map((v) => (v - m) ** 2)));
};
export const change = (start: number, end: number) => end / start - 1;
const returns = (x: number[]) => x.slice(1).map((v, i) => change(x[i], v));

function fit(x: number[], y: number[]) {
  const mx = mean(x),
    my = mean(y);
  let xx = 0,
    yy = 0,
    xy = 0;
  for (let i = 0; i < x.length; i++) {
    const dx = x[i] - mx,
      dy = y[i] - my;
    xx += dx * dx;
    yy += dy * dy;
    xy += dx * dy;
  }
  const slope = xx ? xy / xx : 0;
  return {
    slope,
    intercept: my - slope * mx,
    correlation: xx && yy ? Math.max(-1, Math.min(1, xy / Math.sqrt(xx * yy))) : null,
  };
}

// A case keeps the direction at entry and allocates half of gross exposure to each leg.
export function result(start: Day, end: Day) {
  return (
    (Math.sign(start.stretch!) *
      ((start.slope! < 0 ? -1 : 1) * change(start.b, end.b) - change(start.a, end.a))) /
    2
  );
}
export const horizons = [5, 10, 20];
export function history(days: Day[]) {
  const cases: {
    date: string;
    stretch: number;
    back: number | null;
    pending: boolean;
    results: (number | null)[];
  }[] = [];
  for (let i = 1; i < days.length; i++) {
    const d = days[i],
      prev = days[i - 1].stretch;
    if (d.stretch === null || prev === null || Math.abs(d.stretch) <= 2 || prev * Math.sign(d.stretch) > 2)
      continue;
    const after = days.slice(i + 1, i + 21);
    const back = after.findIndex((p) => p.stretch !== null && Math.abs(p.stretch) < 0.5);
    cases.push({
      date: d.date,
      stretch: d.stretch,
      back: back < 0 ? null : back + 1,
      pending: back < 0 && after.length < 20,
      results: horizons.map((h) => (after[h - 1] ? result(d, after[h - 1]) : null)),
    });
    i += 20;
  }
  const times = cases.flatMap((c) => (c.back === null ? [] : [c.back])).sort((a, b) => a - b);
  const n = times.length;
  return {
    cases,
    back: n,
    completed: cases.filter((c) => !c.pending).length,
    median: n ? (times[Math.floor(n / 2)] + times[Math.floor((n - 1) / 2)]) / 2 : null,
    longest: times.at(-1) ?? null,
    summary: horizons.map((_, i) => {
      const values = cases.map((c) => c.results[i]).filter((v): v is number => v !== null);
      return values.length
        ? { average: mean(values), best: Math.max(...values), worst: Math.min(...values) }
        : null;
    }),
  };
}

function monthsBefore(date: string, months: number) {
  const d = new Date(date),
    day = d.getUTCDate();
  d.setUTCMonth(d.getUTCMonth() - months, 1);
  const last = new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + 1, 0));
  d.setUTCDate(Math.min(day, last.getUTCDate()));
  return d.toISOString().slice(0, 10);
}
export function analyze(
  left?: Price[],
  right?: Price[],
  options: { invertB?: boolean; group?: string } = {},
) {
  if (!left || !right) return null;
  const lookup = new Map(right.map((p) => [p.date, options.invertB ? 1 / p.close : p.close]));
  const points = left
    .flatMap(({ date, close: a }) => {
      const b = lookup.get(date);
      return b ? [{ date, a, b }] : [];
    })
    .sort((x, y) => x.date.localeCompare(y.date));
  if (points.length <= 310) return null;
  const a = points.map((p) => p.a),
    b = points.map((p) => p.b);
  const ra = returns(a),
    rb = returns(b),
    la = a.map(Math.log),
    lb = b.map(Math.log);
  let last: number[] = [];
  let distance = 0;
  const days: Day[] = points.map((p, i) => {
    const rolling = i < 60 ? null : fit(ra.slice(i - 60, i), rb.slice(i - 60, i)).correlation;
    if (i < 310) return { ...p, rolling, stretch: null, slope: null };
    // Compare every observation in the window under a single, prior-only fit.
    const { slope, intercept } = fit(lb.slice(i - 250, i), la.slice(i - 250, i));
    const leftover = (j: number) => la[j] - (intercept + slope * lb[j]);
    const past = Array.from({ length: 60 }, (_, k) => leftover(i - 60 + k));
    const scale = sd(past);
    distance = leftover(i) - mean(past);
    const stretch = scale > 1e-12 ? distance / scale : 0;
    if (i === points.length - 1) last = Array.from({ length: 250 }, (_, k) => leftover(i - 249 + k));
    return { ...p, rolling, slope, stretch };
  });
  const today = days.at(-1)!,
    stretch = today.stretch!,
    slope = today.slope!;
  let streak = 0;
  for (let i = days.length - 1; i >= 0 && (days[i].stretch ?? 0) * Math.sign(stretch) > 1.5; i--) streak++;
  const rolling = days.flatMap((d) => (d.rolling === null ? [] : [d.rolling]));
  const phi = sd(last) > 1e-12 ? fit(last.slice(0, -1), last.slice(1)).slope : 0;
  const yearStart = monthsBefore(today.date, 12);
  const year = days.findIndex((d) => d.date >= yearStart);
  const ratios = days.slice(year).map((d) => d.a / d.b);
  const ratio = today.a / today.b,
    low = Math.min(...ratios),
    high = Math.max(...ratios);
  let gap = { date: days[year].date, size: 0 };
  for (let i = Math.max(year, 1); i < days.length; i++) {
    const size = Math.abs(ra[i - 1] - rb[i - 1]);
    if (size > gap.size) gap = { size, date: days[i].date };
  }
  const indices = [
    days.length - 2,
    days.length - 6,
    ...[1, 3, 12].map((m) => {
      const cutoff = monthsBefore(today.date, m);
      return days.findLastIndex((d) => d.date <= cutoff);
    }),
  ];
  const directions = ra.slice(-250).flatMap((v, i) => {
    const w = rb[rb.length - 250 + i];
    return v && w ? [Number(v * w > 0)] : [];
  });
  function leg(values: number[], r: number[]) {
    return {
      changes: indices.map((i) => (i < 0 ? null : change(values[i], values.at(-1)!))),
      volatility: sd(r) * Math.sqrt(options.group === "Crypto" ? 365 : 252),
    };
  }
  return {
    days,
    year,
    stretch,
    slope,
    streak,
    reset: Math.expm1(-distance),
    correlation: fit(ra, rb).correlation,
    recent: today.rolling,
    annual: fit(ra.slice(-250), rb.slice(-250)).correlation,
    min: rolling.length ? Math.min(...rolling) : null,
    max: rolling.length ? Math.max(...rolling) : null,
    agreement: directions.length ? mean(directions) : null,
    halfLife: phi > 0 && phi < 1 ? -Math.LN2 / Math.log(phi) : null,
    ratio,
    low,
    high,
    position: high === low ? null : (ratio - low) / (high - low),
    gap,
    legs: [leg(a, ra), leg(b, rb)],
    ...history(days),
  };
}
export type Stats = NonNullable<ReturnType<typeof analyze>>;
