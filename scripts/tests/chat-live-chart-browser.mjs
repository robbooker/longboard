// Live Chart browser test against the synthetic fixture on this test's own ports
// (localhost:3963, database 127.0.0.1:55163). Made-up prices only: chat-live-chart-preload.mjs
// stands in for the market data provider inside the Next server.
//
// Alice is an admin here.
// The clock is 10:30 AM in New York. Checks:
//  1. the Apps row opens the chart in the chat, with its price, VWAP, 200 SMA and monthly pivot;
//  2. a price moves the last candle within a second or so, a finished minute corrects it;
//  3. no prices for a while says so with the last one's time (a halt), then goes back to Live;
//  4. a lost stream says Reconnecting and comes back by itself; a failed first load is retried;
//  5. a Dual pane, a light and a dark look and a phone (no sideways scrolling) draw it;
//  6. another symbol is typed in, one that does not exist says so, and each pane keeps its own;
//  7. the arrows, a swipe and the list change the time frame, which is kept; the camera saves and
//     copies a picture, and its link opens the same stock and time frame;
//  8. a line, a box and a price level are drawn, moved, deleted and undone, and are there again
//     after a reload, on their own stock only; a text note fits its words and moves with the candles;
//  9. an Inner Circle member has the row and live prices; a club-only member has no row, no page
//     from its link, and 404 from both routes.
// CHAT_SHOT_DIR=<dir> also saves pictures there.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { appendFileSync, writeFileSync } from 'node:fs';
import { mkdir } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3963';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:55163';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });
const script = join(tmpdir(), `chat-live-chart-${new URL(base).port}.jsonl`);
writeFileSync(script, '');
const say = (event) => appendFileSync(script, `${JSON.stringify(event)}\n`);
const MINUTE = 60_000;
const price = (fmv, t = Date.now(), sym = 'DFLI') => say({ ev: 'FMV', sym, fmv, t: t * 1e6 });

const sql = async (text, args = []) => {
  const r = await fetch(fixture + '/test/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  assert.equal(r.status, 200, await r.text());
};
await sql("update profiles set role='admin' where email='alice@example.test'");

const PATHS = ['/api/chat/live-chart/alerts', '/api/chat/live-chart', '/api/chat/live-chart?part=today', '/api/chat/live-chart/stream'];
for (const path of PATHS) assert.equal((await fetch(base + path)).status, 404, `signed out: ${path}`);

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox', '--disable-audio-output'] }); // A computer with no speakers still runs the alert's sound.
const errors = [];
// A step that waits in vain says what went wrong on the page.
process.on('uncaughtExceptionMonitor', () => { if (errors.length) console.log(errors.join('\n')); });
const watch = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(`${who} console: ${m.text()}`); });
  page.setDefaultTimeout(60000);
};
const shot = async (page, name) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const CHART = '[data-live-chart]';
const shown = (page, text) => page.waitForFunction((s, t) => document.querySelector(`${s} [data-live-price]`)?.textContent === t, {}, CHART, text);
const state = (page, name) => page.waitForFunction((s, n) => document.querySelector(s)?.dataset.state === n, {}, CHART, name);
const values = (page) => page.$$eval(`${CHART} [data-line]`, (rows) => Object.fromEntries(rows.map((row) => [row.dataset.line, Number(row.querySelector('b')?.textContent)])));
/** How many pixels of the drawn chart are close to a color the chart uses. */
const painted = (page, name) => page.evaluate((s, n) => {
  const box = document.querySelector(s), want = getComputedStyle(box.querySelector(`[data-color="${n}"]`)).color;
  const canvas = document.createElement('canvas'), ctx = canvas.getContext('2d');
  ctx.fillStyle = want; ctx.fillRect(0, 0, 1, 1);
  const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
  let found = 0;
  for (const c of box.querySelectorAll('canvas')) {
    if (!c.width || !c.height) continue;
    const d = c.getContext('2d').getImageData(0, 0, c.width, c.height).data;
    for (let i = 0; i < d.length; i += 4) if (d[i + 3] > 200 && Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 12) found++;
  }
  return found;
}, CHART, name);
/** The chart of this candle length is asked for, drawn and in its place. */
const frame = (page, minutes) => page.waitForFunction((s, m) => document.querySelector(`${s} [data-frame]`)?.dataset.frame === m && !document.querySelector(`${s} [data-waiting]`) && !document.querySelector(`${s} [data-part="over"]`).parentElement.getAnimations().length, {}, CHART, minutes);
const allDrawn = async (page, where) => { for (const name of ['up', 'down', 'sma', 'vwap']) {
  // Counted again until it is there: a new look colors the chart a moment after the page says so.
  const until = Date.now() + 15_000 * Number(process.env.CHAT_TIMING_SCALE || 1);
  while ((await painted(page, name)) <= 20) {
    assert(Date.now() < until, `${where}: nothing drawn in the ${name} color`);
    await new Promise((r) => setTimeout(r, 100));
  }
} };

try {
  const context = await browser.createBrowserContext();
  await context.overridePermissions(base, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const page = await context.newPage();
  watch(page, 'owner');
  await page.setViewport({ width: 1280, height: 800 });
  await signIn(page, base, 'alice@example.test', { next: '/chat' });

  // 1. The row, and the first load failing once.
  say({ fail: true });
  const ROW = '#chat-room-navigation a[data-chat-app="live-chart"]';
  await page.waitForSelector(ROW, { visible: true });
  await page.waitForFunction((s) => Object.keys(document.querySelector(s)).some((k) => k.startsWith('__reactProps$')), {}, ROW);
  await page.click(ROW);
  await page.waitForFunction((s) => /could not load/.test(document.querySelector(s)?.textContent ?? ''), {}, CHART);
  assert.equal(new URL(page.url()).searchParams.get('page'), 'live-chart', 'it opens inside the chat');
  say({ fail: false });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  assert.equal(await page.$eval(`${CHART} h2`, (e) => e.textContent), 'DFLI');
  const first = await values(page);
  assert.equal(first.pivot, 3, 'last month: (3.4 + 2.6 + 3) / 3');
  assert(first.sma > 2.7 && first.sma < 3.6, `200 SMA ${first.sma}`);
  assert(first.vwap > 2.8 && first.vwap < 3.6, `VWAP ${first.vwap}`);
  await allDrawn(page, 'computer');

  // 2. Prices, then the finished minute.
  price(3.456);
  await shown(page, '3.456');
  await state(page, 'live');
  price(3.61);
  await shown(page, '3.610');
  const minute = Math.floor(Date.now() / MINUTE) * MINUTE;
  say({ ev: 'AM', sym: 'DFLI', s: minute, o: 3.4, h: 3.7, l: 3.3, c: 3.5, v: 5_000_000 });
  await shown(page, '3.500');
  const after = await values(page);
  assert.notEqual(after.vwap, first.vwap, "the minute's volume moves the VWAP");
  price(3.9, minute + 30_000); // a late price for a finished minute
  price(4.25, minute + MINUTE + 1_000);
  await shown(page, '4.250');
  await shot(page, 'live-chart-computer');

  // 3. A halt: the page's clock runs on with no price.
  await page.evaluate(() => { const real = performance.now.bind(performance); window.__late = 90_000; performance.now = () => real() + window.__late; });
  await state(page, 'quiet');
  assert.match(await page.$eval(`${CHART} [data-live-state]`, (e) => e.textContent), /^No new price since 10:\d\d AM ET$/);
  await shot(page, 'live-chart-halt');
  await page.evaluate(() => { window.__late = 0; });
  price(4.3, minute + MINUTE + 5_000);
  await shown(page, '4.300');
  await state(page, 'live');

  // 4. The provider stops answering and comes back.
  say({ down: true });
  await state(page, 'reconnecting');
  say({ down: false });
  // Prices go on in the market meanwhile; the first one heard again makes it Live.
  let later = 6_000;
  const market = setInterval(() => price(4.31, minute + MINUTE + (later += 200)), 200);
  await state(page, 'live').finally(() => clearInterval(market));
  await shown(page, '4.310');

  // 5. A Dual pane, a dark and a light look, and a phone.
  await page.goto(`${base}/chat?page=live-chart`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await shot(page, 'live-chart-light');
  for (const [theme, dark] of [['dark', true], ['juniper', false]]) {
    await page.evaluate(async (t) => {
      localStorage.setItem('longboard-public-chat-theme-v1', t);
      await fetch('/api/chat/theme', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ theme: t, palette: null }) });
    }, theme);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector(`main[data-theme="${theme}"] ${CHART} [data-live-price]`);
    await page.waitForFunction((s, d) => document.querySelector(s).hasAttribute('data-dark') === d, {}, CHART, dark);
    await allDrawn(page, theme);
    await shot(page, `live-chart-${theme}`);
  }
  const phone = await context.newPage();
  watch(phone, 'phone');
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.goto(`${base}/chat?page=live-chart`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector(`${CHART} [data-live-price]`, { visible: true });
  await allDrawn(phone, 'phone');
  assert.deepEqual(await phone.evaluate((s) => { const r = document.querySelector(s).getBoundingClientRect(); return [document.documentElement.scrollWidth <= 390, r.left >= 0, r.right <= 390, r.bottom <= innerHeight + 1, document.querySelector(`${s} canvas`).getBoundingClientRect().height > 200]; }, CHART), [true, true, true, true, true], 'it fits the phone');
  await shot(phone, 'live-chart-phone');
  // A thumb on the arrows brings the other chart.
  const arrows = await phone.$eval(`${CHART} [data-frame]`, (e) => { const r = e.getBoundingClientRect(); return { x: r.x + r.width / 2, y: r.y + r.height / 2 }; });
  const thumb = await phone.createCDPSession();
  const touch = (type, x) => thumb.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y: arrows.y }] });
  await touch('touchStart', arrows.x);
  for (let x = arrows.x - 10; x > arrows.x - 90; x -= 10) await touch('touchMove', x);
  await touch('touchEnd');
  await frame(phone, '240');
  await shot(phone, 'live-chart-phone-4-hour');
  await phone.evaluate(() => localStorage.removeItem('liveChart.frames'));
  await phone.setViewport({ width: 360, height: 844, isMobile: true, hasTouch: true });
  await phone.tap(CHART + ' [aria-label="Drawing tools"]');
  await phone.waitForSelector(CHART + ' [aria-label="Alert"]');
  const target = await phone.$eval(CHART, (chart) => {
    const r = chart.getBoundingClientRect(), tools = [...chart.querySelectorAll('[aria-label="Drawing"] button')];
    return { x: r.left + r.width * 0.62, y: r.top + r.height * 0.47,
      fit: tools.length === 9 && tools.every((b) => b.getBoundingClientRect().right <= r.right && b.offsetTop === tools[0].offsetTop) };
  });
  assert(target.fit, 'all nine buttons fit');
  await phone.tap(CHART + ' [aria-label="Alert"]');
  for (const [type, dy] of [['touchStart', 0], ['touchMove', 24], ['touchEnd', 24]]) {
    await thumb.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x: target.x, y: target.y + dy }] });
  }
  const line = '[data-alert-line]:not([data-alert-line="preview"])';
  await phone.waitForSelector(`${line}:not([data-saving])`); // it can be taken once the account has it
  const remove = phone.waitForResponse((r) => r.url().includes('/live-chart/alerts?') && r.request().method() === 'DELETE' && r.ok());
  const touchLine = await phone.$eval(line, (e) => e.getBoundingClientRect().top);
  await phone.touchscreen.tap(Math.round(target.x), Math.round(touchLine));
  await phone.waitForSelector(CHART + ' [aria-label="Remove alert"]');
  await phone.tap(CHART + ' [aria-label="Remove alert"]');
  await remove;
  await phone.close();

  await page.goto(`${base}/chat/dual`, { waitUntil: 'domcontentloaded' });
  const PICK = 'select:has(option[value="app:live-chart"])';
  await page.waitForFunction((s) => { const el = document.querySelector(s); return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps$')); }, {}, PICK);
  await page.select(PICK, 'app:live-chart');
  await page.waitForSelector(`[data-card-live-chart] ${CHART} [data-live-price]`, { visible: true });
  await allDrawn(page, 'a Dual pane');
  assert.equal(await page.$eval(CHART, (e) => { const card = e.closest('[data-card-live-chart]'); return e.getBoundingClientRect().height > card.getBoundingClientRect().height - 4 && card.scrollHeight <= card.clientHeight + 1; }), true, 'it fills the pane');
  price(4.4, Date.now() + MINUTE);
  await shown(page, '4.400');
  await shot(page, 'live-chart-dual');
  // From a card, and from the page further on, the chart covers the whole window and goes back to where it was.
  const wholeWindow = async (where) => {
    const size = () => page.$eval(CHART, (e) => { const r = e.closest('[data-live-chart]').getBoundingClientRect(); return [r.x, r.y, r.width, r.height].map(Math.round); });
    const was = await size();
    await page.click(`${CHART} [aria-label="Full page"]`);
    await page.waitForSelector('[data-full]');
    assert.deepEqual(await page.$eval('[data-full]', (e) => { const r = e.getBoundingClientRect(); return [r.x, r.y, r.width - innerWidth, r.height - innerHeight].map(Math.round); }), [0, 0, 0, 0], `${where}: it covers the window`);
    assert.equal(await page.evaluate(() => [[8, 8], [innerWidth - 8, 8], [8, innerHeight - 8], [innerWidth - 8, innerHeight - 8], [innerWidth / 2, innerHeight / 2]].every(([x, y]) => document.elementFromPoint(x, y)?.closest('[data-full]'))), true, `${where}: nothing lies over it`);
    await page.click(`${CHART} [aria-label="Drawing tools"]`);
    await page.click(`${CHART} [aria-label="Box"]`);
    await page.keyboard.press('Escape');
    assert(await page.$('[data-full]'), `${where}: Escape puts the tool down first`);
    await page.click(`${CHART} [aria-label="Drawing tools"]`);
    await shot(page, `live-chart-full-${where}`);
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('[data-full]'));
    assert.deepEqual(await size(), was, `${where}: back in its place`);
  };
  await wholeWindow('card');

  // 6. The pane changes to another stock; the page keeps its own.
  const change = async (to) => {
    await page.click(`${CHART} h2 button`);
    await page.waitForSelector(`${CHART} input[aria-label="Symbol"]`);
    await page.keyboard.type(to);
    await page.keyboard.press('Enter');
  };
  const title = (text) => page.waitForFunction((s, t) => document.querySelector(`${s} h2`)?.textContent === t, {}, CHART, text);
  await change('12');
  assert.equal(await page.$eval(`${CHART} input`, (e) => e.getAttribute('aria-invalid')), 'true', 'not a symbol');
  await page.keyboard.press('Escape');
  await title('DFLI');
  await change('zzzz');
  await page.waitForFunction((s) => /No prices for ZZZZ/.test(document.querySelector(s).textContent), {}, CHART);
  assert.equal(await page.$eval(`${CHART} [data-part="price"]`, (e) => e.checkVisibility()), false, 'no price mark left from the stock before');
  await page.setRequestInterception(true);
  const chartFacts = (request) => {
    const url = new URL(request.url());
    if (url.pathname !== '/api/chat/gainers/facts/one') return request.continue();
    const facts = url.searchParams.get('symbol') === 'ABCD'
      ? { country: 'Canada', cash: '$8M · 7 mo', marketCap: '$120M', instOwn: '4%', float: '8M', asOf: null,
          dilution: { asOf: '2026-12-01', flags: [{ key: 'shelf', label: 'More shares registered', filed: '2026-12-01', url: 'https://www.sec.gov/Archives/example.htm' }], warrants: [], deals: [] } }
      : null;
    return request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(facts) });
  };
  page.on('request', chartFacts);
  const FACTS = `${CHART} [data-chart-facts]`;
  await change('abcd');
  await title('ABCD');
  await page.waitForFunction((s) => Number(document.querySelector(`${s} [data-live-price]`)?.textContent) > 200, {}, CHART);
  // Both stocks go on trading. The first ABCD price heard once its stream is open is the one shown.
  let on = MINUTE;
  const both = setInterval(() => { price(5, Date.now() + (on += 200)); price(312.5, Date.now() + on, 'ABCD'); }, 200);
  await shown(page, '312.50').finally(() => clearInterval(both));
  await page.waitForSelector(`${FACTS} dl`);
  assert.match(await page.$eval(FACTS, (e) => e.textContent), /Canada/);
  const chip = `${CHART} [data-study="dilution"]`;
  assert.match(await page.$eval(FACTS, e => e.textContent), /Dilution/);
  await page.waitForSelector(chip);
  await page.click(`${FACTS} [aria-label="Hide facts"]`);
  await page.waitForSelector(`${FACTS} [aria-expanded="false"]`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await title('ABCD');
  await page.waitForSelector(`${FACTS} [aria-expanded="false"]`);
  assert.equal(await page.$(`${FACTS} dl`), null, 'facts stay collapsed after reload');
  await page.click(`${FACTS} button`);
  await page.waitForSelector(`${FACTS} dl`);
  await change('dfli');
  await title('DFLI');
  await page.waitForSelector(FACTS, { hidden: true });
  assert.equal(await page.$(FACTS), null, 'no card or chip without stored facts');
  assert.equal(await page.$(chip), null, 'no dilution chip without a view');
  page.off('request', chartFacts);
  await page.setRequestInterception(false);
  await page.goto(`${base}/chat?page=live-chart`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await title('DFLI');

  // Today's gainers under the symbol box: narrowed by what is typed, chosen with a click or the keys.
  await page.setRequestInterception(true);
  const gainers = (request) => (new URL(request.url()).pathname === '/api/chat/gainers/symbols'
    ? request.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ symbols: ['ABCD', 'ABXY', 'MNOP'], latest: 'MNOP' }) })
    : request.continue());
  page.on('request', gainers);
  const LIST = `${CHART} [aria-label="Today's gainers"]`;
  const listed = () => page.$$eval(`${LIST} button`, (all) => all.map((one) => one.textContent));
  await page.click(`${CHART} h2 button`);
  await page.waitForSelector(LIST);
  assert.deepEqual(await listed(), ['MNOP', 'ABCD', 'ABXY', 'MNOP'], 'the newest one, then all of them, A to Z');
  await shot(page, 'live-chart-gainers');
  await page.keyboard.type('ab');
  assert.deepEqual(await listed(), ['ABCD', 'ABXY'], 'what is typed narrows the list');
  await page.click(`${LIST} button`);
  await title('ABCD');
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await page.click(`${CHART} h2 button`);
  await page.waitForSelector(LIST);
  await page.keyboard.press('ArrowDown');
  assert.equal(await page.evaluate(() => document.activeElement.textContent), 'MNOP', 'Down goes to the newest one');
  await page.keyboard.press('Escape');
  await page.waitForFunction((s) => !document.querySelector(s), {}, LIST);
  await title('ABCD');
  // With no box open, a letter starts a symbol, even the one on show again. A digit does nothing.
  await page.evaluate(() => document.activeElement.blur());
  await page.keyboard.type('7');
  assert.equal(await page.$(`${CHART} input[aria-label="Symbol"]`), null, 'a digit opens nothing');
  await page.keyboard.type('abx');
  assert.equal(await page.$eval(`${CHART} input[aria-label="Symbol"]`, (e) => e.value), 'ABX', 'every letter is in the box');
  assert.deepEqual(await listed(), ['ABXY'], 'and narrows the list');
  await page.keyboard.press('Escape');
  await title('ABCD');
  page.off('request', gainers);
  await page.setRequestInterception(false);
  await change('dfli');
  await title('DFLI');
  await page.waitForSelector(`${CHART} [data-live-price]`);

  // 7. Time frames, the picture and the link.
  const press = (name) => page.click(`${CHART} [aria-label="${name}"]`);
  const choose = (group, name) => page.evaluate((s, g, n) => [...document.querySelectorAll(`${s} [aria-label="${g}"] button`)].find((b) => b.textContent === n).click(), CHART, group, name);
  const camera = () => page.click(`${CHART} button[aria-label="Picture or link"]`);
  /** Saves a picture: its name, its shape, how many colors it has, and how much of it is in the color of the drawings. */
  const picture = async () => {
    await page.evaluate(() => {
      window.__saved = null;
      HTMLAnchorElement.prototype.click = async function () { const name = this.download; window.__saved = { name, picture: await (await fetch(this.href)).blob() }; };
    });
    await camera();
    await choose('Picture or link', 'Save picture');
    await page.waitForFunction(() => window.__saved);
    const found = await page.evaluate(async (s) => {
      const image = await createImageBitmap(window.__saved.picture), canvas = document.createElement('canvas'), ctx = canvas.getContext('2d', { willReadFrequently: true });
      ctx.fillStyle = getComputedStyle(document.querySelector(`${s} [data-color="draw"]`)).color;
      ctx.fillRect(0, 0, 1, 1);
      const [r, g, b] = ctx.getImageData(0, 0, 1, 1).data;
      [canvas.width, canvas.height] = [image.width, image.height];
      ctx.drawImage(image, 0, 0);
      const colors = new Set(), d = ctx.getImageData(0, 0, image.width, image.height).data;
      let drawings = 0;
      for (let i = 0; i < d.length; i += 4) {
        colors.add((d[i] << 16) | (d[i + 1] << 8) | d[i + 2]);
        if (Math.abs(d[i] - r) + Math.abs(d[i + 1] - g) + Math.abs(d[i + 2] - b) < 12) drawings++;
      }
      const { width, height } = document.querySelector(s).getBoundingClientRect();
      return { name: window.__saved.name, whole: Math.abs(image.width / width - image.height / height) < 0.02, colors: colors.size, drawings, data: canvas.toDataURL().split(',')[1] };
    }, CHART);
    await page.waitForFunction((s) => !document.querySelector(`${s} button[aria-label="Picture or link"][aria-expanded="true"]`), {}, CHART);
    return found;
  };
  await frame(page, '2');
  await press('Next chart: 4 hour');
  await frame(page, '240');
  assert.equal(await page.$(`${CHART} [data-line="vwap"]`), null, 'no VWAP on 4-hour candles');
  const { daily } = await values(page);
  assert(Math.abs(daily - 2.8) < 0.1, `the daily 200 SMA is there instead: ${daily}`);
  assert(await painted(page, 'up') > 20, 'the 4-hour candles are drawn');
  await shot(page, 'live-chart-4-hour');
  await press('4 hour candles, change the time frame');
  await choose('Time frame', '15 min');
  await frame(page, '15');
  await press('Chart before: 2 min');
  await frame(page, '2');
  assert.equal(await page.$(`${CHART} [data-line="daily"]`), null, 'only on 4-hour candles');
  // The watermark: fainter or darker, down to none, and remembered.
  const marked = () => page.evaluate((s) => {
    const c = [...document.querySelectorAll(`${s} [data-part="over"]`)][0].parentElement.querySelector('canvas');
    return [...document.querySelectorAll(`${s} canvas`)].reduce((sum, one) => (one.width > c.width / 2 ? sum + one.toDataURL().length : sum), 0);
  }, CHART);
  const shade = async (key) => {
    await press('Watermark shade');
    await page.focus(`${CHART} input[type="range"]`);
    await page.keyboard.press(key);
    await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
    const at = await page.$eval(`${CHART} input[type="range"]`, (e) => e.value);
    if (key === 'End') await shot(page, 'live-chart-watermark');
    await press('Watermark shade');
    return at;
  };
  assert.equal(await shade('Home'), '0');
  const bare = await marked();
  // The parts of the day have their own shades until they are switched off.
  // The marks are only as good as the live prices: it says so while they are shown.
  const hint = () => page.evaluate((s) => /Live marks can shift by the next day/.test(document.querySelector(s).textContent), CHART);
  assert(await hint(), 'the note about the marks');
  await page.click(`${CHART} [data-study="willy"]`);
  await page.waitForFunction((s) => !/Live marks can shift/.test(document.querySelector(s).textContent), {}, CHART);
  await page.click(`${CHART} [data-study="willy"]`);
  await page.waitForFunction((s) => /Live marks can shift/.test(document.querySelector(s).textContent), {}, CHART);
  const flip = () => page.$eval(`${CHART} [data-study="session"]`, (b) => { b.click(); return new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(() => requestAnimationFrame(() => r(b.getAttribute('aria-pressed')))))); });
  const shaded = await marked();
  assert.equal(await flip(), 'false');
  assert.notEqual(await marked(), shaded, 'the parts of the day are switched off');
  assert.equal(await flip(), 'true');
  // Volume and Free Willy have their own numbers at the right, and a part that is off has none.
  const numbers = () => page.evaluate(async (s) => {
    const own = CanvasRenderingContext2D.prototype.fillText, axis = document.querySelector(`${s} td:last-child canvas`).width, said = new Set();
    const wait = () => new Promise((r) => { let n = 6; const next = () => (n-- ? requestAnimationFrame(next) : r()); next(); });
    // The axis is drawn ahead of the chart, so the frame after a change still has the old numbers.
    await wait();
    CanvasRenderingContext2D.prototype.fillText = function (text, ...rest) { if (this.canvas.width === axis) said.add(text); return own.call(this, text, ...rest); };
    const press = () => document.querySelector(`${s} [data-study="session"]`).click();
    press(); await wait(); press(); await wait();
    CanvasRenderingContext2D.prototype.fillText = own;
    return { volume: [...said].filter((one) => /^[\d.]+[KMB]?$/.test(one) && !/\.\d\d/.test(one)), depth: [...said].filter((one) => one.startsWith('−')) };
  }, CHART);
  const shownThere = await numbers();
  assert(shownThere.volume.length >= 1, `volume has its numbers: ${JSON.stringify(shownThere)}`);
  assert.deepEqual(shownThere.depth.sort(), ['−20', '−50', '−80']);
  await page.click(`${CHART} [data-study="volume"]`);
  assert.deepEqual((await numbers()).volume, [], 'none without volume');
  await page.click(`${CHART} [data-study="volume"]`);
  assert.equal(await shade('End'), '100');
  assert.notEqual(await marked(), bare, 'the watermark is drawn');
  assert.equal(await shade('ArrowLeft'), '99');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await press('Watermark shade');
  assert.equal(await page.$eval(`${CHART} input[type="range"]`, (e) => e.value), '99', 'the shade was kept');
  await press('Watermark shade');
  await press('Next chart: 15 min'); // the second chart was kept
  await frame(page, '15');
  await camera();
  await shot(page, 'live-chart-camera');
  await camera();
  const saved = await picture();
  if (shots) writeFileSync(`${shots}/live-chart-picture.png`, Buffer.from(saved.data, 'base64'));
  assert.match(saved.name, /^DFLI 15 min \w{3} \d+, \d{4}\.png$/);
  assert(saved.whole && saved.colors > 50, `a picture of the whole chart: ${saved.colors} colors`);
  assert.equal(saved.drawings, 0, 'nothing is drawn yet');
  await page.bringToFront();
  await camera();
  await choose('Picture or link', 'Copy picture');
  await page.waitForFunction((s) => /Copied/.test(document.querySelector(`${s} [role="group"][aria-label="Picture or link"]`).textContent), {}, CHART);
  assert.deepEqual(await page.evaluate(async () => (await navigator.clipboard.read())[0].types), ['image/png']);
  await page.waitForFunction((s) => !document.querySelector(`${s} button[aria-label="Picture or link"][aria-expanded="true"]`), {}, CHART);
  await camera();
  await choose('Picture or link', 'Copy link');
  await page.waitForFunction((s) => /Copied/.test(document.querySelector(`${s} [role="group"][aria-label="Picture or link"]`).textContent), {}, CHART);
  const link = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(link, `${base}/chat?page=live-chart:DFLI:15`);
  await page.goto(link.replace('DFLI:15', 'ABCD:240'), { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await title('ABCD');
  await frame(page, '240');
  assert.equal(new URL(page.url()).searchParams.get('page'), 'live-chart', "from here on it is the page's own address");
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await title('ABCD');
  await frame(page, '240'); // the linked stock and time frame are remembered
  // A short window: the list of time frames scrolls inside the chart instead of running out of it.
  const size = page.viewport();
  await page.setViewport({ ...size, height: 420 });
  await press('4 hour candles, change the time frame');
  const menu = await page.$eval(`${CHART} [aria-label="Time frame"] > div`, (e) => ({ bottom: e.getBoundingClientRect().bottom, chart: e.closest('[data-live-chart]').getBoundingClientRect().bottom, last: e.lastElementChild.textContent, scrolls: e.scrollHeight > e.clientHeight }));
  assert(menu.bottom <= menu.chart && menu.last === "4 hour", JSON.stringify(menu));
  await page.keyboard.press('Escape');
  await page.setViewport(size);
  // The watchlist, and two stocks side by side. A stock on the list opens in the chart used last.
  const push = (label, by = 'aria-label') => page.evaluate((l, attr) => [...document.querySelectorAll('button')].find((b) => (attr === 'text' ? b.textContent.startsWith(l) : b.getAttribute(attr) === l)).click(), label, by);
  const stocks = (want) => page.waitForFunction((s, w) => [...document.querySelectorAll(s)].map((c) => (c.querySelector('[data-live-price]') ? c.querySelector('h2')?.textContent : '')).join() === w, {}, CHART, want);
  const watched = () => page.$$eval('[aria-label="Watchlist"] li b', (all) => all.map((b) => b.textContent).join());
  await push('Watchlist', 'text');
  await page.waitForSelector('[aria-label="Add a symbol"]');
  for (const symbol of ['dfli', 'abcd', 'dfli']) {
    await page.click('[aria-label="Add a symbol"]', { clickCount: 3 });
    await page.keyboard.type(symbol);
    await page.keyboard.press('Enter');
  }
  assert.equal(await watched(), 'DFLI,ABCD', 'in the order they were added, each once');
  await page.waitForFunction(() => /\d/.test(document.querySelector('[data-watch="DFLI"] span')?.textContent ?? ''));
  await push('Two stocks side by side');
  await stocks('ABCD,DFLI');
  await shot(page, 'live-chart-two');
  await push('ABCD', 'data-watch');
  await stocks('ABCD,ABCD');
  await page.mouse.click(300, 420);
  await push('DFLI', 'data-watch');
  await stocks('DFLI,ABCD');
  await push('Remove DFLI');
  await push('Minimize the watchlist');
  // It is on the account: a device that has no copy gets it from there.
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('liveChart.watchlist')).changes.length === 0);
  await page.evaluate(() => localStorage.removeItem('liveChart.watchlist'));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await stocks('DFLI,ABCD');
  // The line between them moves: more room for one, never too little for the other, and it is kept.
  const middle = '[aria-label="Room for each chart"]';
  const widths = () => page.$$eval(CHART, (all) => all.map((e) => Math.round(e.getBoundingClientRect().width)));
  const pull = async (by) => {
    const [x, y] = await page.$eval(middle, (e) => { const r = e.getBoundingClientRect(); return [r.x + r.width / 2, r.y + r.height / 2]; });
    await page.mouse.move(x, y);
    await page.mouse.down();
    await page.mouse.move(x + by, y, { steps: 6 });
    await page.mouse.up();
  };
  const even = await widths();
  assert(Math.abs(even[0] - even[1]) <= 1, `two of the same width at first: ${even}`);
  await pull(-60);
  const uneven = await widths();
  assert(Math.abs(even[0] - uneven[0] - 60) <= 2 && Math.abs(uneven[1] - even[1] - 60) <= 2, `one gave the other its room: ${even} to ${uneven}`);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await stocks('DFLI,ABCD');
  assert.deepEqual(await widths(), uneven, 'the widths were kept');
  await pull(-2000);
  assert.equal((await widths())[0], 300, 'never too small to read');
  await page.focus(middle);
  await page.keyboard.press('ArrowRight');
  assert((await widths())[0] > 300, 'the arrow keys move it too');
  await page.click(middle, { count: 2 });
  assert.deepEqual(await widths(), even, 'a double click makes them even again');
  await push('Close this chart');
  await stocks('DFLI');
  await push('Watchlist', 'text');
  await page.waitForSelector('[data-watch="ABCD"]');
  assert.equal(await watched(), 'ABCD', 'the list came from the account');
  await push('ABCD', 'data-watch');
  await stocks('ABCD');
  await push('Remove ABCD');
  await push('Minimize the watchlist');
  await page.evaluate(() => localStorage.removeItem('liveChart.frames'));
  await change('dfli');
  await title('DFLI');
  await page.waitForFunction((s) => Number(document.querySelector(`${s} [data-live-price]`)?.textContent) < 200, {}, CHART);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await frame(page, '2');

  // 8. Drawings.
  const drawn = () => page.evaluate(() => Object.values(JSON.parse(localStorage.getItem('liveChart.drawings') ?? '{}').accounts ?? {})[0]?.lists ?? {});
  const savedDrawings = () => page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('liveChart.drawings') ?? '{}').accounts ?? {})[0]?.changes.length === 0);
  await savedDrawings();
  const place = await page.$eval(`${CHART} canvas`, (e) => { const r = e.closest('[data-live-chart]').getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
  const spot = (x, y) => [place.x + x * place.w, place.y + y * place.h];
  const drag = async (from, to) => {
    await page.mouse.move(...spot(...from));
    await page.mouse.down();
    await page.mouse.move(...spot(...to), { steps: 6 });
    await page.mouse.up();
  };
  await press('Drawing tools');
  await press('Trend line');
  await drag([0.4, 0.3], [0.6, 0.42]);
  await savedDrawings();
  await press('Box'); // two clicks
  await page.mouse.click(...spot(0.65, 0.35));
  await page.mouse.move(...spot(0.7, 0.4), { steps: 3 });
  await page.mouse.click(...spot(0.75, 0.45));
  await savedDrawings();
  await press('Price level');
  await page.mouse.click(...spot(0.3, 0.5));
  let { DFLI: list } = await drawn();
  assert.deepEqual(list.map(({ kind }) => kind), ['line', 'box', 'level']);
  assert(list[0].b.t > list[0].a.t && list[0].b.price < list[0].a.price, 'a line down to the right');
  const [, , level] = list;
  await drag([0.2, 0.5], [0.2, 0.44]);
  assert((await drawn()).DFLI[2].a.price > level.a.price, 'the level moved up');
  await page.mouse.click(place.x + 200, place.y - 12); // the page's title
  await page.keyboard.press('Delete');
  assert.equal((await drawn()).DFLI.length, 3, 'a press elsewhere lets go of it');
  await page.mouse.click(...spot(0.2, 0.44));
  await page.keyboard.press('Delete');
  assert.equal((await drawn()).DFLI.length, 2, 'the picked one is deleted');
  await press('Undo');
  assert.equal((await drawn()).DFLI.length, 3);
  // An arrow, from its tail to its tip; then the tip alone is dragged.
  await press('Arrow');
  await drag([0.45, 0.62], [0.55, 0.52]);
  const arrow = (await drawn()).DFLI[3];
  assert.equal(arrow.kind, 'arrow');
  assert(arrow.b.t > arrow.a.t && arrow.b.price > arrow.a.price, 'it points up to the right');
  await shot(page, 'live-chart-drawings');
  await drag([0.55, 0.52], [0.55, 0.58]);
  const turned = (await drawn()).DFLI[3];
  assert.deepEqual(turned.a, arrow.a, 'the tail stays');
  assert(turned.b.price < arrow.b.price, 'the tip moved');
  await press('Delete this drawing');
  assert.equal((await drawn()).DFLI.length, 3);
  assert((await picture()).drawings > 1000, 'the drawings are in the picture');
  await change('abcd');
  await page.waitForFunction((s) => Number(document.querySelector(`${s} [data-live-price]`)?.textContent) > 200, {}, CHART);
  await page.waitForFunction((s) => document.querySelector(`${s} [aria-label="Delete all drawings"]`)?.disabled, {}, CHART);
  await change('dfli');
  await page.waitForFunction((s) => document.querySelector(`${s} [aria-label="Delete all drawings"]`)?.disabled === false, {}, CHART);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await savedDrawings();
  assert.equal((await drawn()).DFLI.length, 3, 'kept on this device');

  // A note: written, left alone by a chart that moves, dragged, edited and kept.
  const note = () => page.$eval(`${CHART} [data-note]`, (e) => { const r = e.getBoundingClientRect(); return { x: Math.round(r.x), y: Math.round(r.y), w: Math.round(r.width), h: Math.round(r.height) }; });
  const newest = () => page.$eval(`${CHART} [data-part="over"]`, (e) => e.style.getPropertyValue('--last-x'));
  await press('Drawing tools');
  await press('Text');
  await page.mouse.click(...spot(0.35, 0.55));
  await page.waitForSelector(`${CHART} textarea`);
  await page.keyboard.type('Failed twice');
  await page.keyboard.press('Enter');
  await page.waitForSelector(`${CHART} [data-note]`);
  const placed = await note();
  assert(placed.w < 150 && placed.h < 40, `its box fits its words: ${placed.w} x ${placed.h}`);
  const from = await newest();
  await drag([0.6, 0.6], [0.5, 0.6]);
  // As far as the newest candle went, however far the chart lets itself be moved.
  await page.waitForFunction((s, was, x) => {
    const moved = parseFloat(document.querySelector(`${s} [data-part="over"]`).style.getPropertyValue('--last-x')) - was;
    return Math.abs(moved) > 20 && Math.abs(document.querySelector(`${s} [data-note]`).getBoundingClientRect().x - x - moved) < 3;
  }, {}, CHART, parseFloat(from), placed.x);
  const left = await note();
  await page.mouse.move(left.x + 15, left.y + 12);
  await page.mouse.down();
  await page.mouse.move(left.x + 75, left.y + 52, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction((s, x) => Math.abs(document.querySelector(`${s} [data-note]`).getBoundingClientRect().x - x) < 3, {}, CHART, left.x + 60);
  await page.mouse.click(left.x + 75, left.y + 52); // it is picked already, so this opens it
  await page.waitForSelector(`${CHART} textarea`);
  await page.keyboard.type(', now under VWAP');
  await shot(page, 'live-chart-note');
  await page.mouse.click(...spot(0.7, 0.6)); // leaving it keeps it
  await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('liveChart.drawings')).accounts)[0].lists.DFLI[3]?.text === 'Failed twice, now under VWAP');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction((s) => document.querySelector(`${s} [data-note]`)?.textContent === 'Failed twice, now under VWAP', {}, CHART);
  const held = await note(), noted = async () => Object.values(await page.evaluate(() => JSON.parse(localStorage.getItem('liveChart.drawings')).accounts))[0].lists.DFLI[3].at;
  const spotted = await noted();
  assert(spotted.t > 0 && spotted.price > 0, 'it is kept by time and price');
  // An older note, held by its place in the window, gets the time and price of where it stands.
  await page.evaluate(() => {
    const all = JSON.parse(localStorage.getItem('liveChart.drawings')), own = Object.values(all.accounts)[0], one = own.lists.DFLI[3];
    const c = document.querySelector('[data-live-chart] [data-note]'), r = c.getBoundingClientRect(), o = c.parentElement.getBoundingClientRect();
    const old = { ...one, x: r.x - o.x, y: r.y - o.y, of: { w: o.width, h: o.height } };
    delete old.at;
    own.lists.DFLI[3] = old;
    own.changes = [{ symbol: 'DFLI', id: old.id, drawing: old, revision: crypto.randomUUID() }];
    localStorage.setItem('liveChart.drawings', JSON.stringify(all));
  });
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-note][data-t]`);
  const stood = await note();
  assert(Math.abs(stood.x - held.x) < 12 && Math.abs(stood.y - held.y) < 12, `an older note stays where it was: ${JSON.stringify([held, stood])}`);
  await page.waitForFunction(() => Object.values(JSON.parse(localStorage.getItem('liveChart.drawings')).accounts)[0].changes.length === 0);
  // The bin, while a note is being written, throws away that note and nothing else.
  const drawn4 = await drawn();
  await press('Drawing tools');
  await press('Text');
  await page.mouse.click(...spot(0.6, 0.6));
  await page.waitForSelector(`${CHART} textarea`);
  await page.keyboard.type('Never mind');
  await press('Delete this drawing');
  await page.waitForFunction((s) => !document.querySelector(`${s} textarea`), {}, CHART);
  assert.deepEqual(await drawn(), drawn4, 'the others are all still there');

  // A fresh device sees the level, and later sees that it was deleted.
  const freshDevice = async () => {
    await savedDrawings();
    await page.evaluate(() => localStorage.clear());
    const loaded = page.waitForResponse((r) => r.url().includes('/live-chart/drawings?symbols=DFLI') && r.ok());
    await page.reload({ waitUntil: 'domcontentloaded' });
    const { drawings } = await (await loaded).json();
    await page.waitForSelector(`${CHART} [data-live-price]`);
    return drawings.DFLI;
  };
  assert((await freshDevice()).some(({ id }) => id === level.id));
  await page.waitForSelector(`${CHART} [data-note]`);
  assert((await drawn()).DFLI.some(({ id }) => id === level.id));
  await press('Drawing tools');
  await press('Delete all drawings');
  assert.deepEqual((await drawn()).DFLI, []);
  assert.deepEqual(await freshDevice(), []);
  assert.deepEqual((await drawn()).DFLI ?? [], []);
  // A reload restores the server's line. Only an actual sound start counts.
  say({ crossing: 4.12 });
  await shown(page, '4.120');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  await page.mouse.click(...spot(0.55, 0.38), { button: 'right' });
  await page.waitForSelector(CHART + ' [role="menuitem"]');
  assert.equal(await page.$eval(CHART + ' [role="menuitem"]', (e) => e.textContent), 'Alert');
  await page.click(CHART + ' [role="menuitem"]');
  await page.mouse.move(...spot(0.55, 0.49));
  await page.waitForSelector('[data-alert-line="preview"]');
  await page.mouse.click(...spot(0.55, 0.49));
  await page.waitForSelector(`${line}:not([data-saving])`);
  const armed = await page.$eval(line, (e) => ({ id: e.dataset.alertLine, price: Number(e.textContent) }));
  assert.notEqual(armed.price, 4.12);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-alert-line="' + armed.id + '"]');
  await page.evaluate(() => {
    window.rings = 0;
    const pitch = new WeakMap();
    const set = AudioParam.prototype.setValueAtTime;
    AudioParam.prototype.setValueAtTime = function (value, time) {
      pitch.set(this, value);
      return set.call(this, value, time);
    };
    const start = OscillatorNode.prototype.start;
    OscillatorNode.prototype.start = function (...args) {
      // The price alert alone has this note, once in each of its two rounds.
      if (pitch.get(this.frequency) === 831) window.rings += 0.5;
      return start.apply(this, args);
    };
  });
  await wholeWindow('page');
  await page.click(`${CHART} [aria-label="Full page"]`);
  await page.keyboard.press('Shift');
  say({ crossing: armed.price > 4.12 ? armed.price + 0.1 : armed.price - 0.1 });
  // The fixture has no live channel. Coming back asks the signed-in route.
  await page.waitForFunction(() => {
    if (document.querySelector('[data-price-alert]')) return true;
    window.dispatchEvent(new Event('focus'));
    return false;
  }, { polling: 1500 });
  assert.match(await page.$eval('[data-price-alert]', (e) => e.textContent), /DFLI reached .*Now .* ET/);
  assert(await page.$('[data-full] [data-chart-alerts] [data-price-alert]'), 'the pop-up is on the full page');
  await page.waitForFunction(() => window.rings === 1);
  await page.evaluate(() => window.dispatchEvent(new Event('chart-alert')));
  await page.waitForSelector(line, { hidden: true });
  const closed = page.waitForResponse((r) => r.url().endsWith('/live-chart/alerts') && r.request().method() === 'PATCH' && r.ok());
  await page.click('[aria-label="Close price alert"]');
  await closed;
  assert.equal(await page.evaluate(() => window.rings), 1);
  await page.reload({ waitUntil: 'domcontentloaded' });
  const { me, fired } = await page.evaluate(async () => (await fetch('/api/chat/live-chart/alerts')).json());
  assert.deepEqual(fired, []);
  await page.waitForSelector(CHART + ' [data-live-price]');
  assert.equal(await page.$('[data-price-alert]'), null);
  // Beside several cards an alert is heard and shown too, and leads to its chart.
  say({ crossing: 4.12 });
  await shown(page, '4.120');
  await new Promise((resolve) => setTimeout(resolve, 2100));
  assert.equal(await page.evaluate(async (body) => (await fetch('/api/chat/live-chart/alerts', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })).status, { me, id: crypto.randomUUID(), symbol: 'DFLI', price: 4.3 }), 200);
  await page.goto(`${base}/chat/dual`, { waitUntil: 'domcontentloaded' });
  say({ crossing: 4.5 });
  await page.waitForFunction(() => {
    if (document.querySelector('[data-price-alert]')) return true;
    window.dispatchEvent(new Event('focus'));
    return false;
  }, { polling: 1500 });
  assert.equal(await page.$eval('[data-price-alert]', (e) => { const r = e.getBoundingClientRect(); return r.width > 200 && r.right <= innerWidth && r.top >= 0 && e.contains(document.elementFromPoint(r.x + 30, r.y + r.height / 2)); }), true, 'the pop-up is on top');
  await shot(page, 'live-chart-alert-dual');
  await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('[data-price-alert] button')]);
  assert.match(page.url(), /\/chat\?page=live-chart/);
  await page.waitForSelector(`${CHART} [data-live-price]`);
  say({ crossing: null });
  await context.close();

  // 9. Members: with the Inner Circle, and with the club alone.
  const signedIn = async (n, name, keys) => {
    const account = `00000000-0000-4000-8000-00000009700${n}`, token = randomBytes(32).toString('base64url');
    await sql('insert into chat_accounts(id) values($1)', [account]);
    await sql('insert into member_people(email, name, chat_account_id) values($1, $2, $3)', [`live-chart-${n}@example.test`, name, account]);
    for (const key of keys) await sql("insert into member_entitlements(person_id, entitlement_key, granted_by) select id, $2, 'admin' from member_people where chat_account_id = $1", [account, key]);
    await sql('select longboard_chat_link_member($1, $2, null)', [account, name]);
    await sql("insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')", [createHash('sha256').update(token).digest('hex'), account]);
    const member = await (await browser.createBrowserContext()).newPage();
    watch(member, name);
    await member.setViewport({ width: 1280, height: 800 });
    await member.setCookie({ name: 'lb-chat-session', value: token, url: base, httpOnly: true });
    return member;
  };
  const CLUB = ['club-room', 'gainers', 'reader'];
  const opens = async () => {
    const ivy = await signedIn(1, 'Ivy Inner', [...CLUB, 'bsc-inner-circle']);
    // Nobody is watching by now: she starts from these, not from the later times used above.
    say({ ev: 'AM', sym: 'DFLI', s: (Math.floor(Date.now() / MINUTE) - 1) * MINUTE, o: 3.41, h: 3.44, l: 3.4, c: 3.43, v: 60_000 });
    price(3.44);
    await ivy.goto(`${base}/chat?page=live-chart`, { waitUntil: 'domcontentloaded' });
    await ivy.waitForSelector(`${CHART} [data-live-price]`);
    assert(await ivy.$(ROW), 'an Inner Circle member has the row');
    price(3.446);
    await shown(ivy, '3.446');
    if (!shots) return;
    // The pictures for What's New: a member's own chart, drawn on.
    const click = (label) => ivy.click(`${CHART} [aria-label="${label}"]`);
    const area = await ivy.$eval(CHART, (e) => { const r = e.getBoundingClientRect(); return { x: r.left, y: r.top, w: r.width, h: r.height }; });
    const at = (x, y) => [area.x + x * area.w, area.y + y * area.h];
    await click('Drawing tools');
    await click('Arrow');
    await ivy.mouse.click(...at(0.58, 0.58));
    await ivy.mouse.click(...at(0.8, 0.4));
    await click('Text');
    await ivy.mouse.click(...at(0.52, 0.6));
    await ivy.waitForSelector(`${CHART} textarea`);
    await ivy.keyboard.type('Watch for a hold above VWAP');
    await ivy.keyboard.press('Enter');
    await ivy.mouse.move(...at(0.4, 0.02));
    price(3.452);
    await shown(ivy, '3.452');
    await shot(ivy, 'whats-new-computer');
    await click('Drawing tools');
    await ivy.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.textContent.startsWith('Watchlist')).click());
    for (const symbol of ['DFLI', 'ABCD']) {
      await ivy.click('[aria-label="Add a symbol"]');
      await ivy.keyboard.type(symbol);
      await ivy.keyboard.press('Enter');
      await ivy.waitForSelector(`[data-watch="${symbol}"]`);
    }
    await click('Two stocks side by side');
    await ivy.waitForFunction((s) => document.querySelectorAll(`${s} [data-live-price]`).length === 2, {}, CHART);
    await ivy.waitForFunction(() => /\d/.test(document.querySelector('[data-watch="ABCD"] span')?.textContent ?? ''));
    await shot(ivy, 'whats-new-two');
    await ivy.evaluate(() => localStorage.removeItem('liveChart.split'));
    await ivy.evaluate(() => [...document.querySelectorAll('button')].find((b) => b.getAttribute('aria-label') === 'Minimize the watchlist').click());
    await ivy.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
    await ivy.goto(`${base}/chat?page=live-chart`, { waitUntil: 'domcontentloaded' });
    await ivy.waitForSelector(`${CHART} [data-live-price]`, { visible: true });
    price(3.455);
    await shown(ivy, '3.455');
    await shot(ivy, 'whats-new-phone');
  };
  const staysShut = async () => {
    const cleo = await signedIn(2, 'Cleo Club', CLUB);
    await cleo.goto(`${base}/chat?room=club&page=live-chart`, { waitUntil: 'domcontentloaded' });
    await cleo.waitForSelector('#chat-room-navigation a[data-chat-app]', { visible: true });
    await cleo.waitForSelector('[data-club-journal-link="header"]', { visible: true }); // the club's room, up and running
    assert.equal(await cleo.$(ROW), null, 'a club-only member has no Live Chart row');
    assert.equal(await cleo.$(CHART), null, 'its link opens nothing for them');
    for (const path of PATHS) assert.equal(await cleo.evaluate(async (p) => (await fetch(p)).status, path), 404, `a club-only member: ${path}`);
  };
  await Promise.all([opens(), staysShut()]);
  assert.deepEqual(errors, []);
  console.log('chat-live-chart-browser: ok');
} finally {
  await browser.close();
}
