// Live Chart browser test: a stand-in for the market data provider, loaded into the Next server.
// No request leaves this machine. Bars are made up here; the newest price and finished minute of each
// stock are the last the test wrote into a file, one JSON event a line ({"down":true|false} makes the
// price requests fail or work again, {"fail":true|false} the bar requests).
import { existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
const port = new URL(process.env.NEXT_PUBLIC_SITE_URL || 'http://localhost:3963').port;
const script = join(tmpdir(), `chat-live-chart-${port}.jsonl`);
const lines = () => (existsSync(script) ? readFileSync(script, 'utf8').split('\n').filter(Boolean).map((line) => JSON.parse(line)) : []);

const MINUTE = 60_000;
const etDay = (ms) => new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York' }).format(new Date(ms));
const etMinute = (ms) => { const [h, m] = new Intl.DateTimeFormat('en-GB', { timeZone: 'America/New_York', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' }).format(new Date(ms)).split(':'); return h * 60 + +m; };
const wave = (i) => Math.sin(i / 9) * 0.06 + Math.sin(i / 2.3) * 0.02;
/** A bar at `t` around `middle`, repeatable. */
const bar = (t, middle) => { const i = t / MINUTE, o = middle + wave(i - 1), c = middle + wave(i); return { t, o, h: Math.max(o, c) + 0.015, l: Math.min(o, c) - 0.015, c, v: 20_000 + 15_000 * Math.abs(wave(i * 3)) * 10 }; };

function bars(count, span, from, to) {
  const now = Date.now(), out = [];
  if (span === 'hour') {
    // Last month: high 3.4, low 2.6, last 3 → a monthly pivot of 3.000. Half a year before, 3.600, never touched since.
    const t = Date.parse(`${etDay(now).slice(0, 7)}-01T15:00:00Z`) - 10 * 24 * 60 * MINUTE;
    // This month's hours are what the hour and 4-hour charts are made of.
    const month = [];
    for (let at = t + 10 * 24 * 60 * MINUTE; at < now - 60 * MINUTE; at += 60 * MINUTE) month.push(bar(at, 2.9));
    return [{ t: t - 180 * 24 * 60 * MINUTE, o: 3.6, h: 3.7, l: 3.5, c: 3.6, v: 1 }, { t, o: 3, h: 3.4, l: 2.6, c: 3, v: 1 }, ...month, { t: now - 60 * MINUTE, o: 9, h: 9, l: 9, c: 9, v: 1 }];
  }
  if (span === 'day') {
    // Every day the same close, so the daily 200 SMA is easy to tell.
    const out = [];
    for (let t = Date.parse(`${from}T05:00:00Z`); etDay(t) <= to; t += 24 * 60 * MINUTE) out.push({ t, o: 2.8, h: 2.9, l: 2.7, c: 2.8, v: 1 });
    return out;
  }
  const step = count * MINUTE;
  const start = Math.max(Date.parse(`${from}T00:00:00Z`), now - 6 * 24 * 60 * MINUTE);
  for (let t = Math.floor(start / step) * step; t < now; t += step) {
    const day = etDay(t), minute = etMinute(t);
    if (day < from || day > to || minute < 240 || minute >= 1200) continue;
    if (from === to && t + MINUTE > now) continue; // only finished minutes of today
    out.push(bar(t, 2.9 + (from === to ? (minute - 240) / 800 : 0)));
  }
  return out;
}

/** The stocks there are, each a multiple of the same prices. Any other symbol has no bars. */
const STOCKS = { DFLI: 1, ABCD: 100 };
const real = globalThis.fetch;
globalThis.fetch = async (url, init) => {
  const address = new URL(String(url?.url ?? url));
  if (address.hostname !== 'api.polygon.io') return real(url, init);
  const all = lines(), last = (key) => all.filter((line) => key in line).at(-1)?.[key];
  if (address.pathname === '/v3/snapshot') {
    if (last('down') || init?.headers?.Authorization !== `Bearer ${process.env.POLYGON_API_KEY}`) return new Response('{}', { status: 500 });
    const newest = (ev, ticker) => all.filter((line) => line.ev === ev && line.sym === ticker).at(-1);
    const results = address.searchParams.get('ticker.any_of').split(',').map((ticker) => {
      if (!(ticker in STOCKS)) return { ticker, error: 'NOT_FOUND' };
      // A fresh price on each look, including the first one after the alert was saved.
      const crossing = ticker === 'DFLI' && last('crossing');
      if (crossing) return { ticker, fmv: crossing, fmv_last_updated: Date.now() * 1e6 };
      const p = newest('FMV', ticker), m = newest('AM', ticker);
      return { ticker, ...(p && { fmv: p.fmv, fmv_last_updated: p.t }), ...(m && { last_minute: { open: m.o, high: m.h, low: m.l, close: m.c, volume: m.v, last_updated: (m.s + 61_000) * 1e6 } }) };
    });
    return new Response(JSON.stringify({ status: 'OK', results }), { headers: { 'content-type': 'application/json' } });
  }
  const [, , , , symbol, , count, span, from, to] = address.pathname.split('/');
  if (last('fail')) return new Response('{}', { status: 500 });
  return new Response(JSON.stringify({ status: 'OK', results: symbol in STOCKS ? bars(Number(count), span, from, to).map((b) => ({ ...b, o: b.o * STOCKS[symbol], h: b.h * STOCKS[symbol], l: b.l * STOCKS[symbol], c: b.c * STOCKS[symbol] })) : [] }), { headers: { 'content-type': 'application/json' } });
};
