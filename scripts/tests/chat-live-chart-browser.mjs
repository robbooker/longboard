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
//  7. a line, a box and a price level are drawn, moved, deleted and undone, and are there again
//     after a reload, on their own stock only; a text note fits its words and stays where it was
//     left while the chart moves;
//  8. an Inner Circle member has the row and live prices; a club-only member has no row, no page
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

const PATHS = ['/api/chat/live-chart', '/api/chat/live-chart?part=today', '/api/chat/live-chart/stream'];
for (const path of PATHS) assert.equal((await fetch(base + path)).status, 404, `signed out: ${path}`);

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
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
const allDrawn = async (page, where) => { for (const name of ['up', 'down', 'sma', 'vwap']) await page.waitForFunction((n) => n > 20, {}, await painted(page, name)).catch(() => { throw Error(`${where}: nothing drawn in the ${name} color`); }); };

try {
  const context = await browser.createBrowserContext();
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
  await change('abcd');
  await title('ABCD');
  await page.waitForFunction((s) => Number(document.querySelector(`${s} [data-live-price]`)?.textContent) > 200, {}, CHART);
  // Both stocks go on trading. The first ABCD price heard once its stream is open is the one shown.
  let on = MINUTE;
  const both = setInterval(() => { price(5, Date.now() + (on += 200)); price(312.5, Date.now() + on, 'ABCD'); }, 200);
  await shown(page, '312.50').finally(() => clearInterval(both));
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await title('ABCD');
  await page.goto(`${base}/chat?page=live-chart`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
  await title('DFLI');

  // 7. Drawings.
  const drawn = () => page.evaluate(() => JSON.parse(localStorage.getItem('liveChart.drawings') ?? '{}'));
  const press = (name) => page.click(`${CHART} [aria-label="${name}"]`);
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
  await press('Box'); // two clicks
  await page.mouse.click(...spot(0.65, 0.35));
  await page.mouse.move(...spot(0.7, 0.4), { steps: 3 });
  await page.mouse.click(...spot(0.75, 0.45));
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
  await shot(page, 'live-chart-drawings');
  await change('abcd');
  await page.waitForFunction((s) => Number(document.querySelector(`${s} [data-live-price]`)?.textContent) > 200, {}, CHART);
  await page.waitForFunction((s) => document.querySelector(`${s} [aria-label="Delete all drawings"]`)?.disabled, {}, CHART);
  await change('dfli');
  await page.waitForFunction((s) => document.querySelector(`${s} [aria-label="Delete all drawings"]`)?.disabled === false, {}, CHART);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${CHART} [data-live-price]`);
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
  const left = await note();
  assert(left.w < 150 && left.h < 40, `its box fits its words: ${left.w} x ${left.h}`);
  const from = await newest();
  await drag([0.6, 0.6], [0.5, 0.6]);
  await page.waitForFunction((s, x) => document.querySelector(`${s} [data-part="over"]`).style.getPropertyValue('--last-x') !== x, {}, CHART, from);
  assert.deepEqual(await note(), left, 'the chart moved and the note did not');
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
  await page.waitForFunction(() => JSON.parse(localStorage.getItem('liveChart.drawings')).DFLI[3]?.text === 'Failed twice, now under VWAP');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForFunction((s) => document.querySelector(`${s} [data-note]`)?.textContent === 'Failed twice, now under VWAP', {}, CHART);
  // Another size of window does not move it within the chart either.
  const within = () => page.$eval(`${CHART} [data-note]`, (e, s) => { const r = e.getBoundingClientRect(), c = document.querySelector(s).getBoundingClientRect(); return [r.x - c.x, r.y - c.y, r.width, r.height].map(Math.round); }, CHART);
  const held = await within(), { width, height } = page.viewport();
  await page.setViewport({ width: width + 140, height: height + 90 });
  await page.waitForFunction((s, w) => document.querySelector(s).getBoundingClientRect().width > w + 40, {}, CHART, place.w);
  assert.deepEqual(await within(), held, 'only a hand moves a note');
  await page.setViewport({ width, height });
  await page.waitForFunction((s, w) => Math.abs(document.querySelector(s).getBoundingClientRect().width - w) < 2, {}, CHART, place.w);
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
  await context.close();

  // 8. Members: with the Inner Circle, and with the club alone.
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
    await click('Trend line');
    await ivy.mouse.click(...at(0.24, 0.52));
    await ivy.mouse.click(...at(0.86, 0.3));
    await click('Text');
    await ivy.mouse.click(...at(0.52, 0.6));
    await ivy.waitForSelector(`${CHART} textarea`);
    await ivy.keyboard.type('Watch for a hold above VWAP');
    await ivy.keyboard.press('Enter');
    await ivy.mouse.move(...at(0.4, 0.02));
    price(3.452);
    await shown(ivy, '3.452');
    await shot(ivy, 'whats-new-computer');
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
