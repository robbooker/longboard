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
  alerts?: Alert[];
  // A room on a fixed rotation, independent of individual alerts.
  firstAt?: number;
  sent: Sent[];
  kinds: readonly Candidate<K>[];
  skipped?: Pick<Sent, "kind" | "ticker">[];
};

export function nextPostcard<K extends string>({
  now,
  marketDay,
  close,
  alerts = [],
  firstAt,
  sent,
  kinds,
  skipped = [],
}: Schedule<K>) {
  const newest = [...alerts].sort((a, b) => b.at - a.at);
  const rotating = firstAt !== undefined;
  if (!marketDay || (rotating ? now < firstAt : !newest.length)) return null;
  const last = rotating ? -Infinity : newest[0].at;
  const after = now >= close;
  const gapSeconds = !rotating && (after || now - last < 30 * 60000) ? 300 : 1800;
  // Leave a full gap before the closing card, even on a shortened day.
  if (rotating && !after && close + 300000 - now < gapSeconds * 1000) return null;
  if (after && now < close + 300000) return null;
  if (now - Math.max(last, ...sent.map((c) => c.at)) < gapSeconds * 1000) return null;
  const previous = rotating ? [...sent].sort((a, b) => b.at - a.at)[0] : undefined;
  const start = previous ? kinds.findIndex((k) => k.kind === previous.kind) + 1 : 0;
  const ordered = start ? [...kinds.slice(start), ...kinds.slice(0, start)] : kinds;
  for (const { kind, perStock, repeat, afterClose } of ordered) {
    if (Boolean(afterClose) !== after) continue;
    for (const ticker of perStock ? new Set(newest.map((a) => a.ticker)) : [null]) {
      if (skipped.some((c) => c.kind === kind && c.ticker === ticker)) continue;
      // A comparison card is sent again once a newer alert has joined the list; a closing card never is.
      const done = (c: Sent) =>
        c.kind === kind &&
        c.ticker === ticker &&
        (perStock || afterClose || (c.at > last && ((!rotating && !repeat) || now - c.at < 7200000)));
      if (!sent.some(done)) return { kind, ticker, gapSeconds };
    }
  }
  return null;
}
