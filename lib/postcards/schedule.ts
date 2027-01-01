// Times are epoch milliseconds. Each room supplies its calendar and ordered menu.
export type Alert = { ticker: string; at: number };
export type Sent = { kind: string; ticker: string | null; at: number };
export type Candidate<K extends string> = {
  kind: K;
  perStock?: boolean;
  repeat?: boolean;
  afterClose?: boolean;
};
export type Schedule<K extends string> = {
  now: number;
  marketDay: boolean;
  close: number;
  alerts: Alert[];
  sent: Sent[];
  kinds: readonly Candidate<K>[];
  skipped?: Pick<Sent, "kind" | "ticker">[];
};

export function nextPostcard<K extends string>({
  now,
  marketDay,
  close,
  alerts,
  sent,
  kinds,
  skipped = [],
}: Schedule<K>) {
  const newest = [...alerts].sort((a, b) => b.at - a.at);
  if (!marketDay || !newest.length) return null;
  const last = newest[0].at;
  const after = now >= close;
  const gapSeconds = after || now - last < 30 * 60000 ? 300 : 1800;
  if (after && now < close + 300000) return null;
  if (now - Math.max(last, ...sent.map((c) => c.at)) < gapSeconds * 1000) return null;
  for (const { kind, perStock, repeat, afterClose } of kinds) {
    if (Boolean(afterClose) !== after) continue;
    for (const ticker of perStock ? new Set(newest.map((a) => a.ticker)) : [null]) {
      if (skipped.some((c) => c.kind === kind && c.ticker === ticker)) continue;
      // A comparison card is sent again once a newer alert has joined the list; a closing card never is.
      const done = (c: Sent) =>
        c.kind === kind &&
        c.ticker === ticker &&
        (perStock || afterClose || (c.at > last && (!repeat || now - c.at < 7200000)));
      if (!sent.some(done))
        return { kind, ticker, gapSeconds };
    }
  }
  return null;
}
