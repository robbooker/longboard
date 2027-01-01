// Times are epoch milliseconds. Each room supplies its calendar and ordered menu.
export type Alert = { ticker: string; at: number };
export type Sent = { kind: string; ticker: string | null; at: number; roster?: string[] };
export type Candidate<K extends string> = {
  kind: K;
  perStock?: boolean;
  repeat?: boolean;
  slow?: boolean;
  afterClose?: boolean;
};
export type Schedule<K extends string> = {
  now: number;
  marketDay: boolean;
  close: number;
  alerts?: Alert[];
  firstAt?: number;
  sent: Sent[];
  kinds: readonly Candidate<K>[];
  skipped?: Pick<Sent, "kind" | "ticker">[];
};

const slack = 30;
export function postcardWindow({
  now,
  marketDay,
  close,
  alerts = [],
  firstAt,
  sent,
}: Omit<Schedule<string>, "kinds">) {
  const rotating = firstAt !== undefined;
  const last = rotating ? -Infinity : Math.max(...alerts.map((a) => a.at));
  if (!marketDay || (rotating ? now < firstAt : !alerts.length)) return null;
  const after = now >= close;
  const gapSeconds = rotating ? 420 : after || now - last < 1800000 ? 300 : 1800;
  const gap = (gapSeconds - slack) * 1000;
  if (rotating && (sent.some((c) => c.kind === "close") || (!after && close + 300000 - now < gap)))
    return null;
  if (after && now < close + 300000) return null;
  const latest = Math.max(last, ...sent.map((c) => c.at));
  // A club pick resets the clock, so the club also keeps a minimum real gap.
  if (!rotating && now - latest < gap) return null;
  // Count from the start of the last card's minute, so a slow run never pushes the day back.
  if (now < Math.floor(latest / 60000) * 60000 + gapSeconds * 1000) return null;
  return { last, after, gapSeconds };
}

export function nextPostcard<K extends string>(schedule: Schedule<K>) {
  const window = postcardWindow(schedule);
  if (!window) return null;
  const { last, after, gapSeconds } = window;
  const { now, alerts = [], firstAt, sent, kinds, skipped = [] } = schedule;
  const newest = [...new Set([...alerts].sort((a, b) => b.at - a.at).map((a) => a.ticker))];
  if (firstAt !== undefined && !after) {
    const rejected = new Set(skipped.map((c) => c.kind + ":" + c.ticker));
    const history = [...sent].sort((a, b) => b.at - a.at);
    const roster = [...newest].sort();
    const stockFirst = history[0]?.ticker === null;
    for (const stock of [stockFirst, !stockFirst]) {
      const pool = kinds.filter((k) => !k.afterClose && !!k.perStock === stock);
      const previous = history.find((c) => !!c.ticker === stock);
      const start = pool.findIndex((k) => k.kind === previous?.kind) + 1;
      const order = [...pool.slice(start), ...pool.slice(0, start)];
      for (const { kind, slow } of order) {
        const past = history.filter((c) => c.kind === kind);
        if (
          !stock &&
          past.length &&
          (now - past[0].at < 5400000 ||
            (slow && (past.length >= 2 || JSON.stringify(past[0].roster) === JSON.stringify(roster))))
        )
          continue;
        for (const ticker of stock ? newest : [null]) {
          if (stock && past.some((c) => c.ticker === ticker)) continue;
          if (!rejected.has(kind + ":" + ticker)) return { kind, ticker, gapSeconds };
        }
      }
    }
    return null;
  }
  for (const { kind, perStock, repeat, afterClose } of kinds) {
    if (Boolean(afterClose) !== after) continue;
    for (const ticker of perStock ? newest : [null]) {
      if (skipped.some((c) => c.kind === kind && c.ticker === ticker)) continue;
      const done = (c: Sent) =>
        c.kind === kind &&
        c.ticker === ticker &&
        (perStock || afterClose || (c.at > last && (!repeat || now - c.at < 7200000)));
      if (!sent.some(done)) return { kind, ticker, gapSeconds };
    }
  }
  return null;
}
