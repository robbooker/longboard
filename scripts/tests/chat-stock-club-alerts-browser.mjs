// Stock Club journal admin page (/admin/stock-club-alerts) browser test (ports 3763 / 54963). Synthetic alerts;
// the charts are the journal's own (content/club-journal), so the alerts sit on the journal's days.
// Verifies:
//  1. A non-admin is sent away from the page and gets nothing from the chart route.
//  2. Admin Alice sees every alert grouped by day, newest day first, each day's alerts in the order
//     they were posted, with the Central and Eastern posting time and "by hand" on the one an admin
//     posted; an alert with a chart shows it (a link that opens the full picture in a new tab), the
//     halted one shows its note and no chart, an older alert shows neither. The chart route sends
//     the picture privately and nothing for a chart the journal does not list. The Admin page links here.
//  3. The page fits a 390px phone with no sideways scroll.
//  When CHAT_SHOT_DIR is set: screenshots of the page at 1440 and 390 wide.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3763';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54963';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

await sql(`update profiles set role = 'admin' where email = 'alice@example.test'`);
await sql(`update profiles set role = 'user' where email = 'bob@example.test'`);
await sql(`delete from chat_club_picks`);

// December and early November after the clock change: 12:45 UTC is 6:45 AM Central, 7:45 AM Eastern.
const year = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric' }).format(new Date());
const label = (day) => {
  const text = new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`)).replace(',', '');
  return day.startsWith(year) ? text : `${text}, ${day.slice(0, 4)}`;
};
const pick = (day, ticker, time, source = 'auto') =>
  sql(`insert into chat_club_picks (message_id, day, ticker, source, data, created_at) values ($1, $2, $3, $4, '{}'::jsonb, $5)`, [randomUUID(), day, ticker, source, `${day}T${time}:00Z`]);
await pick('2026-12-21', 'CSBR', '12:45');
// Inserted out of order: the page shows them in posting order.
await pick('2026-12-18', 'CNEY', '15:40', 'admin');
await pick('2026-12-18', 'JUNS', '12:45');
await pick('2026-12-17', 'WIMI', '12:45');
await pick('2026-12-16', 'LIDR', '12:45');
await pick('2026-12-15', 'AUUD', '12:45');
await pick('2026-12-14', 'MSAI', '18:05');
await pick('2026-12-14', 'SPRC', '11:45');
await pick('2026-12-14', 'GNLN', '13:00');
await pick('2026-12-11', 'GNLN', '12:45');
await pick('2026-12-10', 'ABCD', '12:45');
await pick('2026-11-09', 'EFGH', '14:30');
const DAYS = ['2026-12-21', '2026-12-18', '2026-12-17', '2026-12-16', '2026-12-15', '2026-12-14', '2026-12-11', '2026-12-10', '2026-11-09'];
const chartSrc = (day, ticker) => `/api/admin/stock-club-alerts/chart/${day}/${ticker}`;
const fetchChart = (page, src) =>
  page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), bytes: (await r.arrayBuffer()).byteLength };
  }, src);
// Lazy pictures load as they come into view; for a full-page picture, load them all first.
const loadCharts = async (page) => {
  await page.$$eval('[data-testid="club-alert-chart"] img', (imgs) => imgs.forEach((img) => (img.loading = 'eager')));
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="club-alert-chart"] img')].every((img) => img.complete && img.naturalWidth > 0), { timeout: 60000 });
  await page.$$eval('[data-testid="club-alert-chart"] img', (imgs) => Promise.all(imgs.map((img) => img.decode())));
};

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const read = (page) =>
  page.$$eval('[data-testid="club-alerts-day"]', (days) =>
    days.map((d) => ({
      day: d.dataset.day,
      label: d.querySelector('h2').innerText.trim(),
      alerts: [...d.querySelectorAll('[data-testid="club-alert"]')].map((a) => ({
        line: a.querySelector('p').innerText.trim().replace(/\s+/g, ' '),
        note: a.querySelector('[data-testid="club-alert-note"]')?.innerText.trim() ?? null,
        chart: a.querySelector('[data-testid="club-alert-chart"]')?.getAttribute('href') ?? null,
      })),
    })),
  );
try {
  // 1. Not an admin.
  const bobCtx = await browser.createBrowserContext();
  const bob = await bobCtx.newPage();
  bob.setDefaultTimeout(90000);
  await signIn(bob, base, 'bob@example.test');
  await bob.goto(`${base}/admin/stock-club-alerts`, { waitUntil: 'networkidle2' });
  assert.equal(new URL(bob.url()).pathname, '/', 'a non-admin is sent away');
  assert.equal(await bob.$('[data-testid="club-alerts-days"]'), null, 'a non-admin sees no alerts');
  const refused = await fetchChart(bob, chartSrc('2026-12-21', 'CSBR'));
  assert.deepEqual([refused.status, refused.bytes], [404, 0], 'a non-admin gets nothing from the chart route');
  await bobCtx.close();

  // 2. Admin Alice.
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  page.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  await page.setViewport({ width: 1440, height: 1000 });
  await signIn(page, base, 'alice@example.test');
  await page.goto(`${base}/admin`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('a[href="/admin/stock-club-alerts"]');
  await page.goto(`${base}/admin/stock-club-alerts`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid="club-alerts-days"]');
  const days = await read(page);
  const T = '6:45 AM CT (7:45 AM ET)';
  assert.deepEqual(days.map((d) => d.day), DAYS, 'newest day first');
  assert.deepEqual(days.map((d) => d.label), DAYS.map(label));
  assert.deepEqual(days[0].alerts, [{ line: `CSBR ${T}`, note: null, chart: chartSrc('2026-12-21', 'CSBR') }]);
  assert.deepEqual(days[1].alerts, [
    { line: `JUNS ${T}`, note: null, chart: chartSrc('2026-12-18', 'JUNS') },
    { line: 'CNEY 9:40 AM CT (10:40 AM ET) by hand', note: 'Halted, not reopened. No chart.', chart: null },
  ]);
  assert.deepEqual(days[5].alerts, [
    { line: 'SPRC 5:45 AM CT (6:45 AM ET)', note: null, chart: chartSrc('2026-12-14', 'SPRC') },
    { line: 'GNLN 7:00 AM CT (8:00 AM ET)', note: null, chart: chartSrc('2026-12-14', 'GNLN') },
    { line: 'MSAI 12:05 PM CT (1:05 PM ET)', note: null, chart: chartSrc('2026-12-14', 'MSAI') },
  ]);
  assert.deepEqual(days[6].alerts, [{ line: `GNLN ${T}`, note: null, chart: chartSrc('2026-12-11', 'GNLN') }]);
  assert.deepEqual(days[7].alerts, [{ line: `ABCD ${T}`, note: null, chart: null }], 'an alert without a chart shows only its symbol and time');
  assert.deepEqual(days[8].alerts, [{ line: 'EFGH 8:30 AM CT (9:30 AM ET)', note: null, chart: null }]);
  const charts = await page.$$eval('[data-testid="club-alert-chart"]', (links) => links.map((a) => ({ target: a.target, lazy: a.querySelector('img').loading, same: a.querySelector('img').getAttribute('src') === a.getAttribute('href') })));
  assert.equal(charts.length, 9);
  assert(charts.every((c) => c.target === '_blank' && c.lazy === 'lazy' && c.same), 'each chart is lazy and opens full size in a new tab');
  const sent = await fetchChart(page, chartSrc('2026-12-21', 'CSBR'));
  assert.deepEqual([sent.status, sent.type, sent.cache], [200, 'image/webp', 'private, max-age=3600']);
  assert(sent.bytes > 20000, 'the picture is sent');
  for (const src of [chartSrc('2026-12-21', 'ZZZZ'), chartSrc('2026-12-18', 'CNEY'), chartSrc('2026-12-10', 'CSBR')]) {
    const none = await fetchChart(page, src);
    assert.deepEqual([none.status, none.bytes], [404, 0], `nothing for ${src}`);
  }
  await loadCharts(page);
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'stock-club-alerts-1440.png'), fullPage: true });
  }

  // 3. Phone.
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid="club-alerts-days"]');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(overflow <= 1, `no sideways scroll at 390px (overflow ${overflow}px)`);
  assert.deepEqual(await read(page), days, 'the phone shows the same list');
  await loadCharts(page);
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'stock-club-alerts-390.png'), fullPage: true });
  }
  await ctx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-stock-club-alerts: non-admin sent away and refused the charts, days newest first, posting order, Central and Eastern times, by hand, charts, halt note, phone');
} finally {
  await browser.close();
}
