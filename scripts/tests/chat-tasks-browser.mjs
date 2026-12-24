// Tasks browser test against the synthetic fixture on this test's own ports
// (localhost:3645, database 127.0.0.1:54845). Synthetic accounts and tasks only.
//
// Alice is the chat's owner here (CHAT_OWNER_ACCOUNT_ID, the deskStripOwner preset) and an admin.
// Checks, on a computer (1280x800): Tasks is in her Apps list and opens this week; she adds a small
// thing and a project (Enter adds; the kind switch picks the group); new tasks land on top; a
// finished task is struck through at the bottom of its group and counted; clicking a title edits
// it; Move down and a drag both reorder; Delete can be undone; an unfinished task from an earlier
// week is offered and carried in; next week and back; a task added for next week shows under
// "Next week"; a reload shows it all saved, and the rows in the database are hers. The same list
// then shows on a Six card (picture: CHAT_SHOT_DIR/tasks-card.png) and fits a phone (390x844).
// Bob, an ordinary member: no Tasks row, no Tasks page from its link, no Tasks choice on a Six
// card, and 404 from the list route and every write; his try changes nothing. Signed out: 404.
// The assistant's routes answer 404 here (no CHAT_TASKS_AGENT_TOKEN is set).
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

const APP = '[data-tasks-app]';
// A group's rows from the top down; a finished one is marked with a star.
const rows = (page, group, scope = '') => page.$$eval(`${scope} ${APP} [data-tasks-group="${group}"] li[data-task]`, (els) => els.map((e) => e.dataset.task + (e.dataset.done === 'true' ? '*' : '')));
const waitRows = (page, group, want, scope = '') =>
  page.waitForFunction((sel, w) => JSON.stringify([...document.querySelectorAll(sel)].map((e) => e.dataset.task + (e.dataset.done === 'true' ? '*' : ''))) === w, {}, `${scope} ${APP} [data-tasks-group="${group}"] li[data-task]`, JSON.stringify(want))
    .catch(async () => assert.deepEqual(await rows(page, group, scope), want, `rows of ${group}`));
const row = (title, group = 'small') => `${APP} [data-tasks-group="${group}"] li[data-task="${title}"]`;
// One save reaching the server and coming back fine.
const saved = (page, method, tail) => page.waitForResponse((r) => r.request().method() === method && new URL(r.url()).pathname.replace('/api/chat/tasks', '').match(tail) && r.status() === 200);
const addTask = async (page, title, { kind, group = 'small' } = {}) => {
  const form = group === 'next' ? `${APP} [data-tasks-group="next"] [data-tasks-add]` : `${APP} > div > [data-tasks-add]`;
  if (kind) await page.click(`${form} [data-tasks-kind="${kind}"]`);
  const done = saved(page, 'POST', /^$/);
  await page.type(`${form} input`, title);
  await page.keyboard.press('Enter');
  await done;
};
const heading = (page) => page.$eval(`${APP} h2`, (el) => el.textContent.trim());

try {
  // 1. The owner, on a computer.
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  watch(page, 'owner');
  await page.setViewport({ width: 1280, height: 800 });
  await signIn(page, base, 'alice@example.test', { next: '/chat' });
  // Something she did not finish last week, and something finished days ago that has left the list.
  await sql("insert into chat_tasks(account_id,title,kind,week,position) values($1,'Leftover from last week','small',$2,5)", [ALICE, LAST]);
  await sql("insert into chat_tasks(account_id,title,kind,week,position,done,done_at) values($1,'Finished long ago','small',$2,6,true,now()-interval '3 days')", [ALICE, WEEK]);
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });

  const ROW = '#chat-room-navigation a[data-chat-app="tasks"]';
  await page.waitForSelector(ROW, { visible: true });
  await hydrated(page, ROW);
  assert.equal(await page.$eval(ROW, (a) => a.textContent.trim()), 'Tasks', 'listed in the Apps section');
  assert.equal(await page.$eval(ROW, (a) => a.getAttribute('href')), '/chat?page=tasks', 'a stable address');
  await page.click(ROW);
  await page.waitForSelector(`${APP} [data-tasks-add] input`, { visible: true });
  assert.equal(await heading(page), 'This week', 'opens on this week');
  assert.equal(await page.$eval(`${APP} h2`, (el) => el.dataset.tasksWeek), WEEK, 'the Monday of this week, US Central');
  assert.deepEqual(await rows(page, 'small'), [], 'nothing yet (a task finished days ago is not listed)');
  assert.equal(await page.$eval(`${APP} [data-tasks-today]`, (b) => b.disabled), true, '"This week" has nowhere to go');

  // Add a small thing and a project; the newest is on top.
  await addTask(page, 'Pay the invoice');
  await waitRows(page, 'small', ['Pay the invoice']);
  await addTask(page, 'Launch the webinar', { kind: 'project' });
  await waitRows(page, 'project', ['Launch the webinar']);
  await addTask(page, 'Call the bank', { kind: 'small' });
  await addTask(page, 'Email Liz');
  await waitRows(page, 'small', ['Email Liz', 'Call the bank', 'Pay the invoice']);
  assert.equal(await page.$eval(`${APP} > div > [data-tasks-add] input`, (i) => i.value), '', 'the box is empty again');

  // Finish one: struck through, at the bottom, counted.
  let done = saved(page, 'PATCH', /^\/[0-9a-f-]+$/);
  await page.click(`${row('Call the bank')} [data-task-check]`);
  await done;
  await waitRows(page, 'small', ['Email Liz', 'Pay the invoice', 'Call the bank*']);
  assert.match(await page.$eval(`${row('Call the bank')} [data-task-title]`, (el) => getComputedStyle(el).textDecorationLine), /line-through/, 'a finished task is struck through');
  assert.equal(await page.$eval(`${row('Call the bank')} [data-task-check]`, (el) => el.getAttribute('aria-checked')), 'true');
  assert.equal(await page.$eval(`${APP} [data-tasks-group="small"] [data-tasks-count]`, (el) => el.textContent.trim()), '1 of 3 done');

  // Click a title to edit it.
  await page.click(`${row('Pay the invoice')} [data-task-title]`);
  await page.waitForSelector(`${APP} [data-task-edit]`);
  await page.click(`${APP} [data-task-edit]`, { clickCount: 3 });
  done = saved(page, 'PATCH', /^\/[0-9a-f-]+$/);
  await page.keyboard.type('Pay the big invoice');
  await page.keyboard.press('Enter');
  await done;
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Call the bank*']);
  // Escape leaves it as it was.
  await page.click(`${row('Email Liz')} [data-task-title]`);
  await page.waitForSelector(`${APP} [data-task-edit]`);
  await page.keyboard.type(' and more');
  await page.keyboard.press('Escape');
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Call the bank*']);

  // Reorder with the Move down button (works from the keyboard), then back by dragging.
  assert.equal(await page.$eval(`${row('Email Liz')} [data-task-up]`, (b) => b.disabled), true, 'the top task cannot move up');
  assert.equal(await page.$(`${row('Call the bank')} [data-task-up]`), null, 'a finished task has no move buttons');
  done = saved(page, 'POST', /^\/reorder$/);
  await page.focus(`${row('Email Liz')} [data-task-down]`);
  await page.keyboard.press('Enter');
  await done;
  await waitRows(page, 'small', ['Pay the big invoice', 'Email Liz', 'Call the bank*']);
  done = saved(page, 'POST', /^\/reorder$/);
  await page.evaluate(async (from, to) => {
    const frame = () => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
    const data = new DataTransfer();
    const fire = (el, type) => el.dispatchEvent(new DragEvent(type, { bubbles: true, cancelable: true, dataTransfer: data }));
    fire(document.querySelector(from), 'dragstart');
    await frame();
    fire(document.querySelector(to), 'dragover');
    await frame();
    fire(document.querySelector(to), 'drop');
    fire(document.querySelector(from), 'dragend');
  }, row('Email Liz'), row('Pay the big invoice'));
  await done;
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Call the bank*']);

  // Delete, and take it back.
  done = saved(page, 'DELETE', /^\/[0-9a-f-]+$/);
  await page.hover(row('Pay the big invoice'));
  await page.click(`${row('Pay the big invoice')} [data-task-delete]`);
  await done;
  await waitRows(page, 'small', ['Email Liz', 'Call the bank*']);
  assert.equal(await page.$eval(`${APP} [data-tasks-toast] span`, (el) => el.textContent.trim()), 'Task removed.');
  done = saved(page, 'POST', /^$/);
  await page.click(`${APP} [data-tasks-undo]`);
  await done;
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Call the bank*']);

  // The unfinished task from last week is offered, and carried in.
  assert.match(await page.$eval(`${APP} [data-tasks-carry]`, (el) => el.textContent), /1 unfinished task from earlier weeks\./);
  done = saved(page, 'POST', /^\/carry$/);
  await page.click(`${APP} [data-tasks-carry] button`);
  await done;
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Leftover from last week', 'Call the bank*']);
  assert.equal(await page.$(`${APP} [data-tasks-carry]`), null, 'nothing left to carry');

  // Next week, and back.
  await page.click(`${APP} [data-tasks-next]`);
  await page.waitForFunction((s) => document.querySelector(s)?.textContent.trim() === 'Next week', {}, `${APP} h2`);
  assert.equal(await page.$eval(`${APP} h2`, (el) => el.dataset.tasksWeek), NEXT);
  assert.deepEqual([await rows(page, 'small'), await rows(page, 'project')], [[], []], 'next week is empty');
  await addTask(page, 'Plan January', { kind: 'project' });
  await waitRows(page, 'project', ['Plan January']);
  await page.click(`${APP} [data-tasks-today]`);
  await page.waitForFunction((s) => document.querySelector(s)?.textContent.trim() === 'This week', {}, `${APP} h2`);
  await waitRows(page, 'next', ['Plan January']);
  await addTask(page, 'Book the flight', { group: 'next' });
  await waitRows(page, 'next', ['Book the flight', 'Plan January']);
  await page.click(`${APP} [data-tasks-prev]`);
  await page.waitForFunction((s) => document.querySelector(s)?.textContent.trim() === 'Last week', {}, `${APP} h2`);
  assert.equal(await page.$eval(`${APP} h2`, (el) => el.dataset.tasksWeek), LAST);
  assert.deepEqual(await rows(page, 'small'), [], 'last week has nothing left in it');
  await page.click(`${APP} [data-tasks-today]`);
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Leftover from last week', 'Call the bank*']);
  await shot(page, 'tasks-page');

  // A reload: everything was saved.
  await page.goto(`${base}/chat?page=tasks`, { waitUntil: 'domcontentloaded' });
  await page.waitForSelector(`${APP} [data-tasks-add] input`, { visible: true });
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Leftover from last week', 'Call the bank*']);
  await waitRows(page, 'project', ['Launch the webinar']);
  await waitRows(page, 'next', ['Book the flight', 'Plan January']);
  const stored = await sql('select title,kind,done,week::text as week,account_id from chat_tasks order by title');
  assert.deepEqual(
    stored.map((r) => `${r.title}|${r.kind}|${r.done}|${r.week}`),
    [`Book the flight|small|false|${NEXT}`, `Call the bank|small|true|${WEEK}`, `Email Liz|small|false|${WEEK}`, `Finished long ago|small|true|${WEEK}`, `Launch the webinar|project|false|${WEEK}`, `Leftover from last week|small|false|${WEEK}`, `Pay the big invoice|small|false|${WEEK}`, `Plan January|project|false|${NEXT}`],
    'the database holds exactly what she did',
  );
  assert(stored.every((r) => r.account_id === ALICE), 'every row is hers');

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
  await page.waitForSelector(`${card} [data-card-tasks] ${APP} [data-tasks-add] input`, { visible: true });
  await waitRows(page, 'small', ['Email Liz', 'Pay the big invoice', 'Leftover from last week', 'Call the bank*'], card);
  assert.equal(await page.$eval(`${card} ${APP}`, (el) => el.dataset.compact), 'true', 'the card uses the compact layout');
  const fits = await page.$eval(`${card} ${APP}`, (el) => { const box = el.getBoundingClientRect(), outer = el.closest('section[data-card]').getBoundingClientRect(); return box.width > 200 && box.left >= outer.left - 1 && box.right <= outer.right + 1 && el.scrollWidth <= el.clientWidth + 1; });
  assert(fits, 'the list fits inside its card');
  await shot(page, 'tasks-card', card);

  // 3. On a phone.
  const phone = await context.newPage();
  watch(phone, 'phone');
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.goto(`${base}/chat?page=tasks`, { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector(`${APP} [data-tasks-add] input`, { visible: true });
  await waitRows(phone, 'small', ['Email Liz', 'Pay the big invoice', 'Leftover from last week', 'Call the bank*']);
  const small = await phone.evaluate((sel) => {
    const app = document.querySelector(sel);
    const input = app.querySelector('[data-tasks-add] input');
    const del = app.querySelector('[data-task-delete]');
    return { sideways: document.documentElement.scrollWidth > innerWidth + 1 || app.scrollWidth > app.clientWidth + 1, font: parseFloat(getComputedStyle(input).fontSize), delShown: getComputedStyle(del.parentElement).opacity === '1', delSize: del.getBoundingClientRect().width };
  }, APP);
  assert.equal(small.sideways, false, 'nothing scrolls sideways on a phone');
  assert(small.font >= 16, 'the add box does not make a phone zoom in');
  assert(small.delShown && small.delSize >= 32, 'the row buttons show without a hover and are big enough to tap');
  await shot(phone, 'tasks-phone');
  await phone.close();
  await context.close();

  // 4. An ordinary member: no trace of it.
  const other = await browser.createBrowserContext();
  const bob = await other.newPage();
  watch(bob, 'member');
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
  assert.equal(await bob.$(APP), null, 'the Tasks link shows him the room, not the list');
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
  await other.close();

  assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`);
  console.log('PASS chat-tasks: Apps row, add a small thing and a project, newest on top, finish, edit, Escape, move down, drag, delete and undo, carry forward, next week and back, next-week list, reload keeps it, rows are the owner\'s, Six card, phone; a member has no row, no page, no card and 404 from every route; signed out 404; assistant routes off without a key.');
} finally {
  await browser.close();
}
