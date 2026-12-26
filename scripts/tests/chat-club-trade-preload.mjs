// #662 Trade from a Booker Stock Club alert browser test: a fake Polygon inside the Next server, for
// the ticket's "Price now". One synthetic stock (CNAA: last trade 2.61, bid 2.60, ask 2.63, read a
// second ago). No real Polygon address is reached: anything not answered here is refused.
// TradeZero is not here: the test itself runs the fake TradeZero order server (see the browser test).
const real = globalThis.fetch;
const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
globalThis.fetch = async (url, init) => {
  const address = String(url?.url ?? url);
  if (!address.startsWith('https://api.polygon.io/')) return real(url, init);
  const parsed = new URL(address);
  if (parsed.pathname === '/v2/snapshot/locale/us/markets/stocks/tickers' && parsed.searchParams.get('tickers') === 'CNAA') {
    const at = (Date.now() - 1000) * 1e6; // nanoseconds, as Polygon sends them
    return json({ status: 'OK', count: 1, tickers: [{ ticker: 'CNAA', lastTrade: { p: 2.61, t: at }, lastQuote: { P: 2.63, p: 2.6, t: at }, day: { c: 2.61, v: 900_000 }, prevDay: { c: 1.6 }, min: { c: 2.61, av: 900_000, v: 1000 } }] });
  }
  return json({ status: 'NOT_STUBBED' }, 404);
};
