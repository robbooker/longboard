// Pin apps to the sidebar: browser test against the synthetic fixture on this test's own ports
// (localhost:3646, database 127.0.0.1:54846). Synthetic accounts only. The task site
// (https://do.robbooker.com) is never reached: a stand-in page answers every request to it.
//
// Alice is the chat's owner here (CHAT_OWNER_ACCOUNT_ID, the deskStripOwner preset) and an admin.
//  1. The Tasks row leaves the chat (a new tab), so she puts Tasks on a Six card from the card
//     picker and pins it from the card's own bar ("Pin Tasks", then "Unpin Tasks"): it shows in
//     Pinned with its name, as the same new-tab link as its Apps row; a reload keeps it
//     (pictures: CHAT_SHOT_DIR/pinned-tasks.png, tasks-card-bar.png). No address is typed for it.
//  2. She opens the Reader from its Apps row and pins it the same way; from a room, the pinned
//     Reader opens the Reader, exactly as its Apps row does. The Gainers Table pin still works.
//  3. She unpins Tasks from Pinned; a reload shows it gone, the Reader still pinned.
// Bob, an ordinary member:
//  4. Pinning Tasks through the API is refused exactly as a page that does not exist is, and saves
//     nothing. With a Tasks row put straight into the database he still gets no pin, from the API
//     or in his sidebar (the row is kept, only hidden), and he can pin the Reader, which he may open.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3646';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54846';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const sql = async (text, args = []) => {
  const r = await fetch(fixture + '/test/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, body);
  return body ? JSON.parse(body) : null;
};
await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");
const [{ id: BOB }] = await sql("select id from profiles where email='bob@example.test'");
await sql('delete from chat_conversation_pins');

const SITE = 'https://do.robbooker.com';
const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const watch = async (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(`${who} console: ${m.text()}`); });
  page.setDefaultTimeout(60000);
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.url().startsWith(SITE)) void request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stand-in</title><p>stand-in</p>' });
    else void request.continue();
  });
};
const hydrated = (page, selector) => page.waitForFunction((s) => [...document.querySelectorAll(s)].some((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$'))), {}, selector);
const api = (page, body) => page.evaluate(async (b) => { const r = await fetch('/api/chat/pins', b ? { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) } : { cache: 'no-store' }); return { status: r.status, body: await r.json().catch(() => null) }; }, body);
const saved = () => sql('select account_id,page_slug from chat_conversation_pins where page_slug is not null order by id');
const PINNED = '[data-chat-pins="sidebar"]';
const OPTION = '[data-chat-pins="option"] button';
const openMenu = async (page) => {
  if (!(await page.$('#chat-settings-panel'))) await page.click('button[aria-label="Chat settings"]');
  await page.waitForSelector(`${OPTION}:not([disabled])`);
};
const optionText = (page) => page.$eval(OPTION, (el) => el.textContent.trim());
const closeMenu = async (page) => {
  await page.focus('button[aria-label="Chat settings"]');
  await page.keyboard.press('Escape');
  if (await page.$('#chat-settings-panel')) await page.click('button[aria-label="Chat settings"]');
  await page.waitForSelector('#chat-settings-panel', { hidden: true });
};

try {
  // 1. The owner pins Tasks from its header menu.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await watch(page, 'owner');
  await page.setViewport({ width: 1280, height: 800 });
  await signIn(page, base, 'alice@example.test', { next: '/chat' });
  const [{ id: ALICE }] = await sql("select id from profiles where email='alice@example.test'");
  // The Tasks row leaves the chat, so she puts Tasks on a card and pins it from the card's own bar.
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector('#chat-room-navigation a[data-chat-app="tasks"]', { visible: true });
  assert.equal(await page.$(`${PINNED} [aria-label="Open pinned Tasks"]`), null, 'nothing pinned yet');
  await page.setViewport({ width: 1600, height: 1000 });
  await page.goto(`${base}/chat/six`, { waitUntil: 'domcontentloaded' });
  const card = 'section[data-card="1"]';
  await page.waitForSelector(`${card} button[aria-label="Remove card 1"]`);
  await hydrated(page, `${card} button[aria-label="Remove card 1"]`);
  await page.click(`${card} button[aria-label="Remove card 1"]`);
  await page.waitForSelector(`${card} button[aria-label="Choose card 1"]`);
  await page.click(`${card} button[aria-label="Choose card 1"]`);
  await page.waitForSelector(`${card} [data-card-picker]`);
  await page.click(`${card} [data-card-picker] input[value="app"]`);
  await page.select(`${card} [data-card-picker] select`, 'tasks');
  await page.click(`${card} [data-card-picker] button[type=submit]`);
  await page.waitForSelector(`${card} iframe[data-app-site="tasks"]`, { visible: true });
  const BAR_PIN = `${card} [data-app-site-view="tasks"] [data-chat-pins="option"] button`;
  await page.waitForSelector(`${BAR_PIN}:not([disabled])`);
  assert.equal(await page.$eval(BAR_PIN, (el) => el.textContent.trim()), 'Pin Tasks', "the card's bar offers the pin");
  await page.click(BAR_PIN);
  await page.waitForFunction((s) => document.querySelector(s)?.textContent.trim() === 'Unpin Tasks', {}, BAR_PIN);
  assert.equal(await page.$eval(BAR_PIN, (el) => el.getAttribute('aria-pressed')), 'true');
  if (shots) await (await page.$(card)).screenshot({ path: `${shots}/tasks-card-bar.png` });
  await page.setViewport({ width: 1280, height: 800 });
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  const TASKS_PIN = `${PINNED} a[aria-label="Open pinned Tasks"]`;
  await page.waitForSelector(TASKS_PIN, { visible: true });
  assert.equal(await page.$eval(TASKS_PIN, (a) => a.textContent.trim()), 'Tasks', 'it is in Pinned with its name');
  const rowLink = await page.$eval('#chat-room-navigation a[data-chat-app="tasks"]', (a) => [a.getAttribute('href'), a.target, a.rel]);
  assert.deepEqual(rowLink, ['/api/chat/app-site/tasks', '_blank', 'noopener']);
  assert.deepEqual(await page.$eval(TASKS_PIN, (a) => [a.getAttribute('href'), a.target, a.rel]), rowLink, 'the pin opens exactly what the Apps row opens');
  assert.deepEqual((await api(page)).body.pins, [{ kind: 'page', page: 'tasks', label: 'Tasks' }]);
  assert.equal(await page.evaluate((host) => document.documentElement.outerHTML.includes(host), new URL(SITE).host), false, "the site's address is not in her page");
  assert.deepEqual(await saved(), [{ account_id: ALICE, page_slug: 'tasks' }], 'saved for her');

  // A reload keeps it.
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(TASKS_PIN, { visible: true });
  if (shots) {
    await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
    await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
    await page.screenshot({ path: `${shots}/pinned-tasks.png` });
  }

  // 2. An app the chat draws itself: the Reader, pinned the same way, opens from Pinned.
  const READER_ROW = '#chat-room-navigation a[data-chat-app="reader"]';
  await page.waitForSelector(READER_ROW, { visible: true });
  await hydrated(page, READER_ROW);
  await page.click(READER_ROW);
  await page.waitForFunction((s) => document.querySelector(s)?.getAttribute('aria-current') === 'page', {}, READER_ROW);
  await openMenu(page);
  assert.equal(await optionText(page), 'Pin Reader');
  await page.click(OPTION);
  const READER_PIN = `${PINNED} button[aria-label="Open pinned Reader"]`;
  await page.waitForSelector(READER_PIN, { visible: true });
  await closeMenu(page);
  assert.deepEqual((await api(page)).body.pins.map((p) => p.page), ['tasks', 'reader'], 'in the order they were pinned');
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(READER_PIN, { visible: true });
  await hydrated(page, READER_PIN);
  assert.equal(new URL(page.url()).searchParams.get('page'), null, 'in a room');
  await page.click(READER_PIN);
  await page.waitForFunction((s) => document.querySelector(s)?.getAttribute('aria-current') === 'page', {}, READER_ROW);
  await page.waitForFunction(() => new URL(location.href).searchParams.get('page') === 'reader');
  // The Gainers Table pin is as it was.
  const gainers = await api(page, { action: 'pin', target: { kind: 'page', page: 'gainers-table' } });
  assert.equal(gainers.status, 200);
  assert.deepEqual(gainers.body.pins.map((p) => p.label), ['Tasks', 'Reader', 'Gainers Table']);
  assert.equal((await api(page, { action: 'unpin', target: { kind: 'page', page: 'gainers-table' } })).status, 200);

  // 3. Unpin Tasks from Pinned.
  await page.evaluate(() => window.dispatchEvent(new Event('chat-pins-changed')));
  await page.waitForSelector(`${PINNED} [aria-label="Unpin Tasks"]:not([disabled])`);
  await page.click(`${PINNED} [aria-label="Unpin Tasks"]`);
  await page.waitForSelector(TASKS_PIN, { hidden: true });
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(READER_PIN, { visible: true });
  assert.equal(await page.$(TASKS_PIN), null, 'still gone after a reload');
  assert.deepEqual(await saved(), [{ account_id: ALICE, page_slug: 'reader' }]);
  await context.close();

  // 4. An ordinary member.
  const other = await browser.createBrowserContext();
  const bob = await other.newPage();
  await watch(bob, 'member');
  await bob.setViewport({ width: 1280, height: 800 });
  await signIn(bob, base, 'bob@example.test', { next: '/chat' });
  const refused = await api(bob, { action: 'pin', target: { kind: 'page', page: 'tasks' } });
  const unknown = await api(bob, { action: 'pin', target: { kind: 'page', page: 'no-such-app' } });
  assert.deepEqual(refused, { status: 400, body: { error: 'invalid_pin' } }, 'a member cannot pin Tasks');
  assert.deepEqual(unknown, refused, 'and is told exactly what a page that does not exist gets');
  assert.deepEqual((await saved()).filter((r) => r.account_id === BOB), [], 'nothing was saved');
  // Even with a row in the database, the pin is not his to see.
  await sql("insert into chat_conversation_pins(account_id,page_slug) values($1,'tasks')", [BOB]);
  assert.deepEqual(await api(bob), { status: 200, body: { pins: [] } }, 'a saved row shows him nothing');
  const reader = await api(bob, { action: 'pin', target: { kind: 'page', page: 'reader' } });
  assert.deepEqual([reader.status, reader.body.pins], [200, [{ kind: 'page', page: 'reader', label: 'Reader' }]], 'he pins the Reader, which he may open; Tasks stays hidden');
  await bob.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await bob.waitForSelector(`${PINNED} button[aria-label="Open pinned Reader"]`, { visible: true });
  assert.equal(await bob.$(`${PINNED} [aria-label="Open pinned Tasks"]`), null, 'no Tasks pin in his sidebar');
  assert.equal(await bob.evaluate(() => /\bTasks\b/.test(document.querySelector('#chat-room-navigation').textContent)), false, 'the word is nowhere in his sidebar');
  assert.deepEqual((await saved()).filter((r) => r.account_id === BOB).map((r) => r.page_slug), ['tasks', 'reader'], 'the row is kept, only hidden');
  await other.close();

  assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  console.log('PASS chat-pin-apps: the owner puts Tasks on a card and pins it from the card bar (a new-tab link in Pinned, as its Apps row), reload keeps it, the Reader pins and opens from Pinned, Gainers Table pin unchanged, unpin and reload; a member cannot pin Tasks through the API, a saved row shows him nothing, and he can pin the Reader.');
} finally {
  await browser.close();
}
