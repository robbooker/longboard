// Stock Club Alerts admin page (/admin/stock-club-alerts) browser test (ports 3763 / 54963). Synthetic data only.
// Verifies:
//  1. A non-admin is sent away from the page.
//  2. Admin Alice sees every alert grouped by day, newest day first, each day's alerts in the order
//     they were posted, with the Eastern posting time and "by hand" on the one an admin posted; a day
//     from last year carries its year. The Admin page links to it.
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

// Days from November 9 of this New York year: always after the clock change, so 12:45 UTC is 7:45 AM Eastern.
const year = Number(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric' }).format(new Date()));
const label = (day) => new Intl.DateTimeFormat('en-US', { timeZone: 'UTC', weekday: 'short', month: 'short', day: 'numeric' }).format(new Date(`${day}T12:00:00Z`)).replace(',', '');
const pick = (day, ticker, time, source = 'auto') =>
  sql(`insert into chat_club_picks (message_id, day, ticker, source, data, created_at) values ($1, $2, $3, $4, '{}'::jsonb, $5)`, [randomUUID(), day, ticker, source, `${day}T${time}:00Z`]);
const TICKERS = ['ABCD', 'EFGH', 'IJK', 'LMNO', 'PQ', 'RSTU', 'VWX', 'YZAB', 'CDE', 'FGHI', 'JKLM', 'NOP'];
const weekdays = [];
for (let d = 9; weekdays.length < 12; d++) {
  const day = `${year}-11-${String(d).padStart(2, '0')}`;
  if (![0, 6].includes(new Date(`${day}T12:00:00Z`).getUTCDay())) weekdays.push(day);
}
for (const [i, day] of weekdays.slice(0, 10).entries()) {
  await pick(day, TICKERS[i], '12:45');
  if (i % 3 === 1) await pick(day, `${TICKERS[i]}X`, '13:15');
}
const [older, newest] = weekdays.slice(10);
// Inserted out of order: the page shows them in posting order.
await pick(older, 'LATE', '15:40', 'admin');
await pick(older, 'EARLY', '12:45');
await pick(newest, 'THIRD', '18:05');
await pick(newest, 'FIRST', '11:45');
await pick(newest, 'SECOND', '13:00');
const lastYear = `${year - 1}-12-31`;
await pick(lastYear, 'OLD', '14:30');

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const read = (page) =>
  page.$$eval('[data-testid="club-alerts-day"]', (days) =>
    days.map((d) => ({ day: d.dataset.day, label: d.querySelector('h2').innerText.trim(), alerts: [...d.querySelectorAll('[data-testid="club-alert"]')].map((a) => a.innerText.trim().replace(/\s+/g, ' ')) })),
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
  assert.equal(days.length, 13);
  assert.deepEqual(days.map((d) => d.day), [...weekdays].reverse().concat(lastYear), 'newest day first');
  assert.deepEqual(days[0], { day: newest, label: label(newest), alerts: ['FIRST 6:45 AM ET', 'SECOND 8:00 AM ET', 'THIRD 1:05 PM ET'] });
  assert.deepEqual(days[1], { day: older, label: label(older), alerts: ['EARLY 7:45 AM ET', 'LATE 10:40 AM ET by hand'] });
  assert.deepEqual(days[12], { day: lastYear, label: `${label(lastYear)}, ${year - 1}`, alerts: ['OLD 9:30 AM ET'] });
  assert.equal(days.flatMap((d) => d.alerts).filter((a) => a.endsWith('by hand')).length, 1, 'only the admin post is marked');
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
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'stock-club-alerts-390.png'), fullPage: true });
  }
  await ctx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-stock-club-alerts: non-admin sent away, days newest first, posting order, Eastern times, by hand, last year, phone');
} finally {
  await browser.close();
}
