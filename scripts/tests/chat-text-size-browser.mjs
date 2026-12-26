// The chat's "Text size" setting, on the shared fixture (http://localhost:3766, its database on
// 127.0.0.1:54966) with Booker Bot switched on and the stand-in model (chat-helper-preload.mjs;
// nothing leaves this machine). Synthetic members and messages only.
//  - Default is the size the chat has always had: with nothing chosen, every measured size is the
//    same as with the setting taken away altogether, and nothing is saved anywhere.
//  - Profile settings has a "Text size" row of five named buttons (aria-pressed) and a sample line.
//    Largest, picked from the keyboard, makes names, times, messages, the room list and the message
//    box 1.4 times as big at once, with no reload; it is kept on the device (storage and cookie) and
//    saved to the member's account.
//  - A reload keeps it: the server draws Largest in the page it sends, and the size never shows as
//    anything else while the page loads.
//  - Booker Bot changes it: "smaller" steps down one size and says where the setting lives, a named
//    size sets it, and "bigger" at Largest answers that the text is already at the largest size.
//  - Six view at 1440 wide and the Gainers Table at Largest: no sideways scroll, every message box
//    inside its card.
//  - A phone (390 wide) signing in as the same member gets Largest from the account: no sideways
//    scroll, the message box and Send on screen and usable, the Text size row inside its dialog.
//    At Small the message box stays at 16px, so an iPhone does not zoom the page when it is tapped.
// CHAT_SHOT_DIR=<folder> saves desktop-default.png, desktop-largest.png, picker-largest.png,
// six-default.png, six-largest.png, gainers-largest.png, phone-default.png, phone-largest.png and
// phone-picker-largest.png.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = 'http://localhost:3766', rest = 'http://127.0.0.1:54966/rest/v1';
const SCALE = Number(process.env.CHAT_TIMING_SCALE) || 1;
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const shot = (page, name) => (shots ? page.screenshot({ path: join(shots, name) }) : null);
const step = name => console.log(`STEP ${name}`);
const sleep = ms => new Promise(r => setTimeout(r, ms));
const KEY = 'longboard-chat-text-size-v1', COOKIE = 'longboard-chat-text-size';
const WHERE = 'You can change it any time in Profile settings.';

const service = { 'content-type': 'application/json', authorization: 'Bearer test-service-role', apikey: 'test-service-role' };
const db = async (path, init = {}) => { const r = await fetch(`${rest}/${path}`, { ...init, headers: { ...service, ...init.headers } }); const text = await r.text(); assert.ok(r.ok, `${path}: ${r.status} ${text}`); return text ? JSON.parse(text) : null; };
const [{ id: bobId }] = await db('profiles?email=eq.bob@example.test&select=id');
const account = async () => (await db(`chat_activity_preferences?account_id=eq.${bobId}&select=text_size`))[0]?.text_size ?? null;
// Nothing chosen yet, also when this runs twice against one fixture.
await db(`chat_activity_preferences?account_id=eq.${bobId}`, { method: 'PATCH', body: JSON.stringify({ text_size: null }) });
// Three gainers alerts from the last few minutes, so the Gainers Table has rows to draw.
let source = Date.now() % 1e9;
for (const [symbol, secondsAgo] of [['AEHL', 600], ['NEWT', 300], ['FRSH', 120]])
  await db('rpc/ingest_chat_gainers_alert', { method: 'POST', body: JSON.stringify({ p_channel: '-100', p_source_id: source++, p_posted_at: new Date(Date.now() - secondsAgo * 1000).toISOString(), p_body: `🚨 ${symbol} (+44.0%)\nPrice: $2.50\nVolume: 450,000\nMarket Cap: 12.5M` }) });

// The size on the chat's root, and the type sizes a member reads (the first of each on screen).
const sizeNow = page => page.$eval('div[data-chat-text-size]', e => e.dataset.chatTextSize);
const sizeIs = (page, size, timeout = 30000 * SCALE) => page.waitForFunction(size => document.querySelector('div[data-chat-text-size]')?.dataset.chatTextSize === size && document.body.dataset.chatTextSize === size, { timeout }, size);
const measure = page => page.evaluate(() => {
  const px = selector => { const e = [...document.querySelectorAll(selector)].find(e => e.checkVisibility() && e.getClientRects().length); return e ? parseFloat(getComputedStyle(e).fontSize) : null; };
  return { name: px('main article button[class*="author"]'), time: px('main article time'), message: px('main article [class*="bodyBlock"] span'), room: px('nav a'), box: px('textarea[aria-label^="Message "]'), title: px('main header h1, main header h2') };
});
const grown = (before, after, factor, what) => {
  for (const [part, size] of Object.entries(before)) {
    assert.ok(size > 0, `${what}: ${part} was measured (${size})`);
    assert.ok(Math.abs(after[part] / size - factor) < 0.01, `${what}: ${part} is ${factor} times its Default size (${size}px to ${after[part]}px)`);
  }
};
const noSidewaysScroll = async (page, what) => assert.equal(await page.evaluate(() => document.documentElement.scrollWidth > innerWidth || document.body.scrollWidth > innerWidth), false, `${what}: no sideways scroll`);
const cookie = async page => (await page.browserContext().cookies(`${base}/chat`)).find(c => c.name === COOKIE)?.value ?? null;
const openLook = async page => {
  await page.evaluate(() => window.dispatchEvent(new CustomEvent('chat-open-profile-settings', { detail: 'look' })));
  await page.waitForSelector('dialog[open] [role="group"] button[data-text-size]', { visible: true, timeout: 60000 * SCALE });
  // The picture above arrives on its own and moves the row: wait for it before aiming at a button.
  await page.waitForFunction(() => !/Loading your picture/.test(document.querySelector('dialog[open]').textContent), { timeout: 60000 * SCALE });
};
const pressed = page => page.$$eval('dialog[open] button[data-text-size][aria-pressed="true"]', b => b.map(x => x.dataset.textSize));
const saved = page => page.waitForResponse(r => r.url().endsWith('/api/chat/text-size') && r.request().method() === 'POST', { timeout: 20000 * SCALE });

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
try {
  const errors = [];
  async function open(viewport) {
    const context = await browser.createBrowserContext(), page = await context.newPage();
    page.on('pageerror', e => errors.push(e.message));
    await page.setViewport(viewport);
    // Every size the root shows from the first paint on, so a flash of the wrong size is caught.
    await page.evaluateOnNewDocument(() => { window.__sizes = []; const note = () => { const size = document.querySelector('div[data-chat-text-size]')?.dataset.chatTextSize; if (size && window.__sizes.at(-1) !== size) window.__sizes.push(size); requestAnimationFrame(note); }; note(); });
    await page.evaluateOnNewDocument(() => { try { if (!localStorage.getItem('longboard-public-chat-theme-v1')) localStorage.setItem('longboard-public-chat-theme-v1', 'dark'); } catch {} });
    await signIn(page, base, 'bob@example.test', { next: '/chat?room=main', timeout: 90000 * SCALE });
    return page;
  }
  const six = async page => {
    await page.goto(`${base}/chat/six`, { waitUntil: 'domcontentloaded', timeout: 60000 * SCALE });
    await page.waitForFunction(() => document.querySelectorAll('section[data-card]').length === 6 && [...document.querySelectorAll('section textarea')].some(t => t.getClientRects().length), { timeout: 90000 * SCALE });
  };

  step('a phone and a computer, nothing chosen: Default is the size the chat has always had');
  const phone = await open({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 });
  assert.equal(await sizeNow(phone), 'm');
  await shot(phone, 'phone-default.png');
  const page = await open({ width: 1440, height: 900 });
  await page.waitForSelector('main article time', { visible: true, timeout: 60000 * SCALE });
  assert.equal(await sizeNow(page), 'm');
  const normal = await measure(page);
  // Take the setting away altogether: nothing moves, so Default changes nobody's chat.
  await page.evaluate(() => { window.__root = document.querySelector('div[data-chat-text-size]'); delete window.__root.dataset.chatTextSize; delete document.body.dataset.chatTextSize; });
  assert.deepEqual(await measure(page), normal, 'Default draws exactly the sizes the chat has without the setting');
  await page.evaluate(() => { window.__root.dataset.chatTextSize = 'm'; document.body.dataset.chatTextSize = 'm'; });
  assert.equal(await page.evaluate(k => localStorage.getItem(k), KEY), null, 'nothing is stored until a size is chosen');
  assert.equal(await cookie(page), null, 'and no cookie');
  assert.equal(await account(), null, 'and nothing on the account');
  await shot(page, 'desktop-default.png');
  await six(page);
  await sleep(1500);
  await shot(page, 'six-default.png');
  await page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main article time', { visible: true, timeout: 60000 * SCALE });

  step('Profile settings: the Text size row, and Largest from the keyboard');
  await openLook(page);
  const row = await page.$eval('dialog[open] button[data-text-size]', b => { const group = b.closest('[role="group"]'); return { name: document.getElementById(group.getAttribute('aria-labelledby'))?.textContent.trim(), buttons: [...group.querySelectorAll('button')].map(x => [x.dataset.textSize, x.textContent.trim(), x.getAttribute('aria-pressed')]), inLook: !!group.closest('[data-chat-look]') }; });
  assert.deepEqual(row, { name: 'Text size', buttons: [['s', 'Small', 'false'], ['m', 'Default', 'true'], ['l', 'Large', 'false'], ['xl', 'Larger', 'false'], ['xxl', 'Largest', 'false']], inLook: true });
  const sample = () => page.$eval('dialog[open] [data-text-size-sample]', e => ({ text: e.textContent.trim(), px: parseFloat(getComputedStyle(e).fontSize) }));
  const sampleBefore = await sample();
  assert.match(sampleBefore.text, /^The quick brown fox/);
  // Tab from Default to Largest and press Space: the row works without a mouse, with a visible focus ring.
  await page.focus('dialog[open] button[data-text-size="m"]');
  for (let i = 0; i < 3; i++) await page.keyboard.press('Tab');
  const focused = await page.evaluate(() => ({ size: document.activeElement.dataset.textSize, ring: getComputedStyle(document.activeElement).outlineStyle !== 'none' && parseFloat(getComputedStyle(document.activeElement).outlineWidth) >= 2 }));
  assert.deepEqual(focused, { size: 'xxl', ring: true });
  const [response] = await Promise.all([saved(page), page.keyboard.press('Space')]);
  await sizeIs(page, 'xxl');
  assert.deepEqual(await pressed(page), ['xxl']);
  assert.equal(response.status(), 200);
  assert.deepEqual(JSON.parse(response.request().postData()), { textSize: 'xxl' });
  assert.ok(Math.abs((await sample()).px / sampleBefore.px - 1.4) < 0.01, 'the sample line grew with it');
  assert.equal(await page.evaluate(k => localStorage.getItem(k), KEY), 'xxl');
  assert.equal(await cookie(page), 'xxl');
  assert.equal(await account(), 'xxl', 'saved to the account');
  await shot(page, 'picker-largest.png');
  await page.keyboard.press('Escape');
  await page.waitForFunction(() => !document.querySelector('dialog[open]'));
  grown(normal, await measure(page), 1.4, 'Largest, with no reload');
  await noSidewaysScroll(page, 'Largest at 1440');
  await shot(page, 'desktop-largest.png');

  step('a reload keeps it, and the server draws it on the first paint');
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main article time', { visible: true, timeout: 60000 * SCALE });
  await sizeIs(page, 'xxl');
  assert.deepEqual(await page.evaluate(() => window.__sizes), ['xxl'], 'the page never showed another size while loading');
  assert.match(await page.evaluate(() => fetch(location.href).then(r => r.text())), /<div data-chat-text-size="xxl"/, 'the page the server sends is already Largest');
  grown(normal, await measure(page), 1.4, 'Largest after a reload');

  step('Booker Bot changes it, says where the setting is, and knows the limit');
  const PANEL = 'section[role="dialog"]';
  await page.waitForFunction(sel => {
    if ([...document.querySelectorAll(sel)].some(d => d.querySelector('h2')?.textContent.trim() === 'Booker Bot')) return true;
    const b = [...document.querySelectorAll('button[aria-label="Ask Booker Bot"]')].find(b => b.getClientRects().length);
    if (b && b.getAttribute('aria-expanded') !== 'true' && Object.keys(b).some(k => k.startsWith('__reactProps$'))) b.click();
    return false;
  }, { polling: 300, timeout: 30000 * SCALE }, PANEL);
  await page.waitForSelector(`${PANEL} input[aria-label="Ask Booker Bot"]`, { visible: true });
  assert.match(await page.$eval(PANEL, d => d.innerText), /changing your theme or text size/);
  const said = text => page.waitForFunction((sel, text) => document.querySelector(sel)?.innerText.includes(text), { timeout: 45000 * SCALE }, PANEL, text);
  // The stand-in model proposes the action, as a model would with a tool call; the member agrees.
  async function act(params, label, expected) {
    const asked = await page.$$eval(`${PANEL} button`, bs => bs.filter(b => b.textContent.trim() === 'Yes, do it').length);
    await page.click(`${PANEL} input[aria-label="Ask Booker Bot"]`);
    await page.type(`${PANEL} input[aria-label="Ask Booker Bot"]`, `tool set_text_size ${JSON.stringify(params)}`);
    await page.keyboard.press('Enter');
    await said(label);
    await page.waitForFunction((sel, asked) => { const yes = [...document.querySelectorAll(`${sel} button`)].filter(b => b.textContent.trim() === 'Yes, do it'); if (yes.length <= asked) return false; yes.at(-1).click(); return true; }, { timeout: 45000 * SCALE }, PANEL, asked);
    await said(expected);
  }
  await act({ size: 'smaller' }, 'Make the text smaller', `Done. Your text size is now Larger. ${WHERE}`);
  await sizeIs(page, 'xl');
  grown(normal, await measure(page), 1.25, 'Larger, set by Booker Bot');
  assert.equal(await page.evaluate(k => localStorage.getItem(k), KEY), 'xl');
  assert.equal(await cookie(page), 'xl');
  await act({ size: 'xxl' }, 'Set text size to Largest', `Done. Your text size is now Largest. ${WHERE}`);
  await sizeIs(page, 'xxl');
  await act({ size: 'bigger' }, 'Make the text bigger', `Your text is already at the largest size. ${WHERE}`);
  assert.equal(await sizeNow(page), 'xxl');
  assert.doesNotMatch(await page.$eval(PANEL, d => d.innerText), /\u2014/, 'no em dashes');
  for (let i = 0; i < 40 && await account() !== 'xxl'; i++) await sleep(250);
  assert.equal(await account(), 'xxl', 'what Booker Bot set is on the account too');

  step('Six view at 1440 and the Gainers Table, at Largest');
  await six(page);
  await sizeIs(page, 'xxl');
  await sleep(1500);
  await noSidewaysScroll(page, 'Six view at Largest');
  const cards = await page.$$eval('section[data-card]', cards => cards.map(card => { const c = card.getBoundingClientRect(); const boxes = [...card.querySelectorAll('textarea')].filter(t => t.getClientRects().length).map(t => t.getBoundingClientRect()); return { onScreen: c.left >= 0 && c.right <= innerWidth && c.top >= 0 && c.bottom <= innerHeight, boxesInside: boxes.every(b => b.left >= c.left && b.right <= c.right && b.top >= c.top && b.bottom <= c.bottom && b.height >= 20), boxes: boxes.length }; }));
  assert.equal(cards.length, 6);
  assert.ok(cards.every(card => card.onScreen && card.boxesInside), `every card and its message box is on screen: ${JSON.stringify(cards)}`);
  assert.ok(cards.some(card => card.boxes > 0));
  await shot(page, 'six-largest.png');
  await page.goto(`${base}/chat?page=gainers-table`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('[data-gainers-table]', { visible: true, timeout: 60000 * SCALE });
  await sizeIs(page, 'xxl');
  await sleep(1500);
  await noSidewaysScroll(page, 'the Gainers Table at Largest');
  await shot(page, 'gainers-largest.png');

  step('a phone: Largest follows the account, and everything still fits');
  await phone.reload({ waitUntil: 'domcontentloaded' });
  await sizeIs(phone, 'xxl', 60000 * SCALE);
  await phone.waitForSelector('textarea[aria-label^="Message "]', { visible: true, timeout: 60000 * SCALE });
  assert.equal(await phone.evaluate(k => localStorage.getItem(k), KEY), 'xxl', 'the phone keeps its own copy for the next first paint');
  assert.equal(await cookie(phone), 'xxl');
  await noSidewaysScroll(phone, 'a phone at Largest');
  // Hydrated before typing, so the Send button appears.
  await phone.waitForFunction(() => { const t = [...document.querySelectorAll('textarea[aria-label^="Message "]')].find(t => t.checkVisibility()); return t && Object.keys(t).some(k => k.startsWith('__reactProps$')); }, { timeout: 60000 * SCALE });
  await phone.type('textarea[aria-label^="Message "]', 'Big text, same chat');
  await phone.waitForSelector('button[title="Send"]:not([hidden])', { visible: true, timeout: 20000 * SCALE });
  const fits = await phone.evaluate(() => { const inside = e => { const r = e.getBoundingClientRect(); return r.width > 0 && r.left >= 0 && r.right <= innerWidth && r.top >= 0 && r.bottom <= innerHeight; }; const box = [...document.querySelectorAll('textarea[aria-label^="Message "]')].find(t => t.checkVisibility()), send = document.querySelector('button[title="Send"]:not([hidden])'); const s = send.getBoundingClientRect(); return { box: inside(box), send: inside(send), sendSize: Math.min(s.width, s.height), boxPx: parseFloat(getComputedStyle(box).fontSize), value: box.value, scrolls: box.scrollWidth > box.clientWidth + 1 }; });
  assert.deepEqual({ box: fits.box, send: fits.send, value: fits.value, scrolls: fits.scrolls }, { box: true, send: true, value: 'Big text, same chat', scrolls: false }, JSON.stringify(fits));
  assert.ok(fits.sendSize >= 36, `Send is still its full size (${fits.sendSize}px)`);
  await noSidewaysScroll(phone, 'a phone at Largest, typing');
  await shot(phone, 'phone-largest.png');
  const send = await phone.$('button[title="Send"]:not([hidden])');
  await send.tap();
  await phone.waitForFunction(() => [...document.querySelectorAll('main article')].some(a => a.textContent.includes('Big text, same chat')), { timeout: 30000 * SCALE });

  await openLook(phone);
  const dialog = await phone.$eval('dialog[open]', d => { const box = d.getBoundingClientRect(); const buttons = [...d.querySelectorAll('button[data-text-size]')].map(b => b.getBoundingClientRect()); return { wide: d.scrollWidth > d.clientWidth + 1, inside: buttons.every(b => b.left >= box.left && b.right <= box.right && b.width >= 44 && b.height >= 44), oneRow: new Set(buttons.map(b => Math.round(b.top))).size === 1, whole: [...d.querySelectorAll('button[data-text-size] span')].every(s => s.scrollWidth <= s.clientWidth + 1 && s.getClientRects().length === 1) }; });
  assert.deepEqual(dialog, { wide: false, inside: true, oneRow: true, whole: true }, 'the five buttons fit the phone dialog, each name whole and big enough to tap');
  await phone.$eval('dialog[open] button[data-text-size="xxl"]', b => b.scrollIntoView({ block: 'center' }));
  await shot(phone, 'phone-picker-largest.png');
  // Small on a phone: the message box stays at 16px (smaller, and an iPhone zooms the page on a tap).
  await phone.$eval('dialog[open] button[data-text-size="s"]', b => b.click());
  await sizeIs(phone, 's');
  assert.deepEqual(await pressed(phone), ['s']);
  assert.equal(await phone.evaluate(() => matchMedia('(pointer: coarse)').matches), true);
  assert.equal(await phone.$eval('textarea[aria-label^="Message "]', t => parseFloat(getComputedStyle(t).fontSize)), 16);
  await noSidewaysScroll(phone, 'a phone at Small');

  assert.deepEqual(errors, [], 'no page errors');
  console.log('chat-text-size: ok');
} finally {
  await browser.close();
}
