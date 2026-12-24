// Tasks browser test against the synthetic fixture on this test's own ports
// (localhost:3645, database 127.0.0.1:54845). Synthetic accounts and tasks only.
//
// Tasks is the owner's task site (https://do.robbooker.com, lib/chatApps.ts `site`). The site is
// never reached from here: every request to it is answered by a stand-in page.
//
// Alice is the chat's owner here (CHAT_OWNER_ACCOUNT_ID, the deskStripOwner preset) and an admin.
// Checks, on a computer (1280x800): Tasks is in her Apps list as a link that opens the site in a
// new tab (clicking it leaves the chat where it was); /chat?page=tasks shows the site in a frame
// (address, title, lazy, no referrer, sandbox); a Six card offers Tasks and shows the same frame,
// filling the card (picture: CHAT_SHOT_DIR/tasks-card.png); on a phone (390x844) the frame fits.
// Bob, an ordinary member: no Tasks row, no Tasks page from its link, no Tasks choice on a Six
// card, no frame anywhere, and 404 from the list route and every write of the list the chat can
// draw itself (kept in the code, unused); his try changes nothing. Signed out: 404.
// The assistant's routes answer 404 here (no CHAT_TASKS_AGENT_TOKEN is set).
//
// The list the chat draws itself (components/chat/tasks/TasksApp.tsx) is on no page any more, so
// the steps that used it in a browser (add, finish, edit, Escape, move, drag, delete and undo,
// carry forward, weeks, reload, compact card, phone tap sizes) are gone from this file. Its routes
// and database are still covered by lib/__tests__/chatTasksRoutes.test.ts and
// scripts/tests/chat-tasks-database.mjs.
//
// CHAT_SHOT_DIR=<dir> also saves pictures there.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3645';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54845';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const sql = async (text, args = []) => {
  const r = await fetch(fixture + '/test/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, body);
  return body ? JSON.parse(body) : null;
};

const ALICE = '00000000-0000-4000-8000-000000000001';
// This week's Monday in US Central time, as the app works it out.
const central = Object.fromEntries(new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit', weekday: 'short' }).formatToParts(new Date()).map((p) => [p.type, p.value]));
const day = (iso, add) => { const d = new Date(`${iso}T00:00:00Z`); d.setUTCDate(d.getUTCDate() + add); return d.toISOString().slice(0, 10); };
const WEEK = day(`${central.year}-${central.month}-${central.day}`, -{ Mon: 0, Tue: 1, Wed: 2, Thu: 3, Fri: 4, Sat: 5, Sun: 6 }[central.weekday]);
const LAST = day(WEEK, -7);
const NEXT = day(WEEK, 7);

await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");

assert.equal((await fetch(`${base}/api/chat/tasks`)).status, 404, 'signed out: the list answers 404');
assert.equal((await fetch(`${base}/api/chat/tasks/agent/items`, { headers: { authorization: `Bearer ${'k'.repeat(40)}` } })).status, 404, "the assistant's routes are off without their key");

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const watch = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  page.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource|favicon/.test(m.text())) errors.push(`${who} console: ${m.text()}`); });
  page.setDefaultTimeout(60000);
};
const shot = async (page, name, selector) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
  const target = selector ? await page.$(selector) : page;
  await target.screenshot({ path: `${shots}/${name}.png` });
};
const hydrated = (page, selector) => page.waitForFunction((s) => [...document.querySelectorAll(s)].some((el) => Object.keys(el).some((k) => k.startsWith('__reactProps$'))), {}, selector);
const api = (page, path, init) => page.evaluate(async (p, i) => { const r = await fetch(p, i); return { status: r.status, body: await r.json().catch(() => null) }; }, path, init);

const SITE = 'https://do.robbooker.com';
const FRAME = 'iframe[data-app-site="tasks"]';
const siteRequests = [];
// The site itself is never reached: a stand-in page answers every request to it.
const standIn = async (page) => {
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.url().startsWith(SITE)) { siteRequests.push(request.url()); void request.respond({ status: 200, contentType: 'text/html', body: '<!doctype html><title>stand-in</title><p>stand-in</p>' }); }
    else void request.continue();
  });
};
const frame = (page, scope = '') => page.$eval(`${scope} ${FRAME}`, (el) => ({ src: el.getAttribute('src'), title: el.title, loading: el.getAttribute('loading'), referrer: el.getAttribute('referrerpolicy'), sandbox: el.getAttribute('sandbox') }));
// The frame, the row and the pin point at the chat's own address for the app, which sends the owner on to the site.
const LINK = '/api/chat/app-site/tasks';
const WANT = { src: LINK, title: "Rob's Week", loading: 'lazy', referrer: 'no-referrer', sandbox: 'allow-scripts allow-same-origin allow-forms allow-popups' };

try {
  // 1. The owner, on a computer.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page, 'owner');
  await standIn(page);
  await page.setViewport({ width: 1280, height: 800 });
  await signIn(page, base, 'alice@example.test', { next: '/chat' });
  // Rows of the list the chat can draw itself: the member below must not be able to touch them.
  await sql("insert into chat_tasks(account_id,title,kind,week,position) values($1,'Leftover from last week','small',$2,5)", [ALICE, LAST]);
  await sql("insert into chat_tasks(account_id,title,kind,week,position) values($1,'Email Liz','small',$2,6)", [ALICE, WEEK]);
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });

  const ROW = '#chat-room-navigation a[data-chat-app="tasks"]';
  await page.waitForSelector(ROW, { visible: true });
  await hydrated(page, ROW);
  assert.equal(await page.$eval(ROW, (a) => a.textContent.trim()), 'Tasks', 'listed in the Apps section');
  assert.deepEqual(await page.$eval(ROW, (a) => [a.getAttribute('href'), a.target, a.rel]), [LINK, '_blank', 'noopener'], 'the row is a link that opens the site in a new tab');
  // A click is left to the browser (the chat does not take it over), so it opens the site in its
  // own tab. The click is stopped here once the chat has had its turn: the site is never reached.
  const taken = await page.$eval(ROW, (a) => new Promise((resolve) => {
    window.addEventListener('click', (event) => { resolve(event.defaultPrevented); event.preventDefault(); }, { once: true });
    a.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true }));
  }));
  assert.equal(taken, false, 'the chat leaves the click to the browser');
  assert.equal(new URL(page.url()).searchParams.get('page'), null, 'the chat did not open a Tasks page');
  assert.equal(await page.$(FRAME), null, 'and shows no frame');
  await page.waitForSelector('textarea[aria-label^="Message "]', { visible: true });

  // That address sends her on to the site, and the page she downloaded never held the site's address.
  const sent = await page.evaluate(async (link) => { const r = await fetch(link, { redirect: 'manual' }); return r.type; }, LINK);
  assert.equal(sent, 'opaqueredirect', 'the owner is sent on');
  assert.equal(await page.evaluate((host) => document.documentElement.outerHTML.includes(host), new URL(SITE).host), false, "the site's address is not in her page");

  // Its own address in the chat shows the site in a frame.
  await page.goto(`${base}/chat?page=tasks`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(FRAME, { visible: true });
  assert.deepEqual(await frame(page), WANT, 'the page is the site in a frame');
  const filled = await page.$eval(FRAME, (el) => { const box = el.getBoundingClientRect(); return box.width > 600 && box.height > 400; });
  assert(filled, 'the frame fills the page');
  const BAR_OPEN = 'a[data-app-site-open="tasks"]';
  assert.deepEqual(await page.$eval(BAR_OPEN, (a) => [a.textContent.trim(), a.getAttribute('href'), a.target, a.rel]), ['Open in new tab ↗', LINK, '_blank', 'noopener'], 'its bar opens the site in a new tab');
  await page.waitForFunction(() => document.querySelector('[data-app-site-view="tasks"] [data-chat-pins="option"] button')?.textContent.trim() === 'Pin Tasks');
  await shot(page, 'tasks-page');

  // 2. On a Six card.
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
  assert((await page.$$eval(`${card} [data-card-picker] select option`, (o) => o.map((e) => e.value))).includes('tasks'), 'Tasks is a card she can choose');
  await page.select(`${card} [data-card-picker] select`, 'tasks');
  await page.click(`${card} [data-card-picker] button[type=submit]`);
  await page.waitForSelector(`${card} [data-card-tasks] ${FRAME}`, { visible: true });
  assert.deepEqual(await frame(page, card), WANT, 'the card is the site in a frame');
  assert.deepEqual(await page.$eval(`${card} ${BAR_OPEN}`, (a) => [a.getAttribute('href'), a.target]), [LINK, '_blank'], 'the card has the same bar');
  await page.waitForFunction((c) => document.querySelector(`${c} [data-app-site-view="tasks"] [data-chat-pins="option"] button`)?.textContent.trim() === 'Pin Tasks', {}, card);
  const fits = await page.$eval(`${card} ${FRAME}`, (el) => { const box = el.getBoundingClientRect(), outer = el.closest('section[data-card]').getBoundingClientRect(); return box.width > 200 && box.height > 150 && box.left >= outer.left - 1 && box.right <= outer.right + 1 && box.bottom <= outer.bottom + 1 && box.width >= outer.width - 4 && box.top >= el.closest('[data-app-site-view]').querySelector('div').getBoundingClientRect().bottom - 1; });
  assert(fits, 'the frame fills its card and stays inside it');
  await shot(page, 'tasks-card', card);

  // 3. On a phone.
  const phone = await context.newPage();
  watch(phone, 'phone');
  await standIn(phone);
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.goto(`${base}/chat?page=tasks`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector(FRAME, { visible: true });
  assert.deepEqual(await frame(phone), WANT);
  const small = await phone.$eval(FRAME, (el) => ({ sideways: document.documentElement.scrollWidth > innerWidth + 1, width: el.getBoundingClientRect().width, height: el.getBoundingClientRect().height }));
  assert.equal(small.sideways, false, 'nothing scrolls sideways on a phone');
  assert(small.width >= 380 && small.height > 400, 'the frame fills the phone');
  await shot(phone, 'tasks-phone');
  await phone.close();
  await context.close();
  assert(siteRequests.length > 0 && siteRequests.every((url) => new URL(url).origin === SITE), 'the frames asked for the site, and a stand-in answered');

  // 4. An ordinary member: no trace of it.
  const other = await browser.createBrowserContext();
  const bob = await other.newPage();
  watch(bob, 'member');
  await standIn(bob);
  await bob.setViewport({ width: 1280, height: 800 });
  await signIn(bob, base, 'bob@example.test', { next: '/chat' });
  await bob.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await bob.waitForSelector('#chat-room-navigation a[data-chat-app]', { visible: true });
  assert.equal(await bob.$('#chat-room-navigation a[data-chat-app="tasks"]'), null, 'a member has no Tasks row');
  assert.equal(await bob.evaluate(() => /\bTasks\b/.test(document.querySelector('#chat-room-navigation').textContent)), false, 'the word is nowhere in his sidebar');
  const before = JSON.stringify(await sql('select id,title,done,week::text as week,position,account_id from chat_tasks order by id'));
  const anId = JSON.parse(before)[0].id;
  assert.deepEqual(await api(bob, '/api/chat/tasks'), { status: 404, body: { error: 'not_found' } }, 'the list route answers 404 for a member');
  const json = (method, body) => ({ method, headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  for (const [path, init] of [
    ['/api/chat/tasks', json('POST', { title: 'Sneak one in' })],
    [`/api/chat/tasks/${anId}`, json('PATCH', { title: 'Changed', done: true })],
    [`/api/chat/tasks/${anId}`, { method: 'DELETE' }],
    ['/api/chat/tasks/reorder', json('POST', { week: WEEK, kind: 'small', ids: [anId] })],
    ['/api/chat/tasks/carry', json('POST', { week: NEXT })],
    ['/api/chat/tasks/clear-done', json('POST', { week: WEEK })],
    ['/api/chat/tasks/agent/items', {}],
    ['/api/chat/tasks/agent/add', json('POST', { items: [{ title: 'Sneak' }] })],
    ['/api/chat/tasks/agent/finish', json('POST', { items: [{ title: 'Email Liz' }] })],
  ]) assert.equal((await api(bob, path, init)).status, 404, `${init.method ?? 'GET'} ${path} answers 404 for a member`);
  assert.equal(JSON.stringify(await sql('select id,title,done,week::text as week,position,account_id from chat_tasks order by id')), before, 'and nothing changed');
  // Its link opens nothing for him.
  await bob.goto(`${base}/chat?page=tasks`, { waitUntil: 'domcontentloaded' });
  await bob.waitForSelector('textarea[aria-label^="Message "]', { visible: true });
  assert.equal(await bob.$(FRAME), null, 'the Tasks link shows him the room, not the site');
  // Nor does Back/Forward: an entry with ?page=tasks that his browser was made to hold opens nothing.
  await bob.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await bob.waitForSelector('textarea[aria-label^="Message "]', { visible: true });
  await hydrated(bob, 'textarea[aria-label^="Message "]');
  for (const name of ['tasks', 'trading-desk']) {
    await bob.evaluate((n) => new Promise((resolve) => {
      window.history.pushState(window.history.state, '', `/chat?page=${n}`);
      window.history.pushState(window.history.state, '', '/chat');
      window.addEventListener('popstate', () => setTimeout(resolve, 600), { once: true });
      window.history.back();
    }), name);
    assert.equal(new URL(bob.url()).searchParams.get('page'), name, 'his history is on the page entry');
    assert.equal(await bob.$(FRAME), null, `Back to ?page=${name} mounts no frame`);
    assert.equal(await bob.$('[data-app-site-view]'), null);
    assert.equal(await bob.$('#chat-room-navigation [aria-current="page"][data-chat-app]'), null, 'no app is open');
    assert(await bob.$eval('textarea[aria-label^="Message "]', (el) => el.checkVisibility()), `Back to ?page=${name} leaves him in the room`);
  }
  assert.deepEqual(await api(bob, LINK, { redirect: 'manual' }), { status: 404, body: { error: 'not_found' } }, "the chat's address for the site tells him nothing");
  // Nor is it a card he can choose.
  await bob.goto(`${base}/chat/six`, { waitUntil: 'domcontentloaded' });
  await bob.waitForSelector('section[data-card="1"] button[aria-label="Remove card 1"]');
  await hydrated(bob, 'section[data-card="1"] button[aria-label="Remove card 1"]');
  await bob.click('section[data-card="1"] button[aria-label="Remove card 1"]');
  await bob.waitForSelector('section[data-card="1"] button[aria-label="Choose card 1"]');
  await bob.click('section[data-card="1"] button[aria-label="Choose card 1"]');
  await bob.waitForSelector('section[data-card="1"] [data-card-picker]');
  await bob.click('section[data-card="1"] [data-card-picker] input[value="app"]');
  const choices = await bob.$$eval('section[data-card="1"] [data-card-picker] select option', (o) => o.map((e) => e.value));
  assert(choices.length > 0 && !choices.includes('tasks'), `Tasks is not a card a member can choose (${choices.join(', ')})`);
  const asked = siteRequests.length;
  await new Promise((r) => setTimeout(r, 500));
  assert.equal(siteRequests.length, asked, 'his browser never asks for the site');
  await other.close();

  assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  console.log('PASS chat-tasks: the Apps row is a new-tab link to the task site, /chat?page=tasks and a Six card show the site in a frame (stand-in page), phone; a member has no row, no page, no card, no frame and 404 from every route; signed out 404; assistant routes off without a key.');
} finally {
  await browser.close();
}
