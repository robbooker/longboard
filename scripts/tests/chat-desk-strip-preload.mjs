// NEON-589 Desk Strip synthetic Polygon snapshot responder (zero network calls leave this machine).
// Returns deterministic prices and % gains for 6 synthetic tickers; bumps ZQXA on subsequent reads
// so poll-over-poll up/down markers can also be exercised.
let snapshotReadCount = 0;

const BASE_SNAPSHOTS = {
  ZQXA: { prevDay: { c: 2.0 }, lastTrade: { p: 4.28 }, min: { c: 4.28, av: 4_850_000, v: 42_000 }, day: { c: 4.28, v: 4_850_000 } }, // +114.0%
  KLMN: { prevDay: { c: 6.5 }, lastTrade: { p: 11.7 }, min: { c: 11.7, av: 3_120_000, v: 21_000 }, day: { c: 11.7, v: 3_120_000 } }, // +80.0%
  VRTX: { prevDay: { c: 1.5 }, lastTrade: { p: 2.46 }, min: { c: 2.46, av: 2_310_000, v: 18_000 }, day: { c: 2.46, v: 2_310_000 } }, // +64.0%
  BRVO: { prevDay: { c: 0.6 }, lastTrade: { p: 0.912 }, min: { c: 0.912, av: 1_940_000, v: 9_000 }, day: { c: 0.912, v: 1_940_000 } }, // +52.0%
  DYNX: { prevDay: { c: 8.0 }, lastTrade: { p: 11.04 }, min: { c: 11.04, av: 1_450_000, v: 6_000 }, day: { c: 11.04, v: 1_450_000 } }, // +38.0%
  PRSM: { prevDay: { c: 5.0 }, lastTrade: { p: 6.1 }, min: { c: 6.1, av: 820_000, v: 4_000 }, day: { c: 6.1, v: 820_000 } }, // +22.0% (6th, outside top 5)
};

const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const address = String(url?.url ?? url);
  if (!address.startsWith('https://api.polygon.io/')) return real(url, init);
  const parsed = new URL(address);
  if (parsed.pathname !== '/v2/snapshot/locale/us/markets/stocks/tickers') {
    return new Response('{"status":"NOT_STUBBED"}', { status: 404 });
  }
  snapshotReadCount += 1;
  const tickers = (parsed.searchParams.get('tickers') ?? '')
    .split(',')
    .filter((t) => BASE_SNAPSHOTS[t])
    .map((ticker) => {
      const base = BASE_SNAPSHOTS[ticker];
      if (ticker === 'ZQXA' && snapshotReadCount > 1) {
        return {
          ticker,
          ...base,
          lastTrade: { p: 4.44 },
          min: { ...base.min, c: 4.44 },
          day: { ...base.day, c: 4.44 },
        };
      }
      if (ticker === 'KLMN' && snapshotReadCount > 1) {
        return {
          ticker,
          ...base,
          lastTrade: { p: 11.31 },
          min: { ...base.min, c: 11.31 },
          day: { ...base.day, c: 11.31 },
        };
      }
      return { ticker, ...base };
    });
  return new Response(JSON.stringify({ status: 'OK', count: tickers.length, tickers }), {
    status: 200,
    headers: { 'content-type': 'application/json' },
  });
};
