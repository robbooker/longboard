// Synthetic members. The manifest supplies a launch day only to this local dev server.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3896';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:55096';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const pause = ms => new Promise(resolve => setTimeout(resolve, ms));
async function sql(sql, args = []) {
  const response = await fetch(fixture + '/test/sql', {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql, args }),
  });
  assert.equal(response.status, 200);
  const data = await response.json();
  return data.rows ?? data;
}
const [fresh, old] = await sql("select id,email from profiles where email in ('bob@example.test','alice@example.test') order by email desc");
await sql("update chat_accounts set created_at=case when id=$1 then now() else '2020-01-01' end where id in ($1,$2)", [fresh.id, old.id]);
await sql('update chat_activity_preferences set tour_seen_at=null,tour_result=null where account_id in ($1,$2)', [fresh.id, old.id]);

const errors = [];
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", headless: true, args: ['--no-sandbox'] });
const desktop = { width: 1440, height: 900 };
const field = '[data-tour="find"]';
const settings = '[data-tour="settings"]';
const panel = 'dialog[open] [data-tour-step]';
const login = async person => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(60000);
  await page.setViewport(desktop);
  await signIn(page, base, person.email, { next: '/chat?room=main', composer: 'textarea[aria-label="Message LB"]' });
  return page;
};
async function verify(page, id, name) {
  await page.waitForSelector(panel + '[data-tour-step="' + id + '"]', { visible: true });
  await pause(400);
  const issue = await page.evaluate(id => {
    const card = document.querySelector('[data-tour-step]');
    if (card?.dataset.tourStep !== id || !card.contains(document.activeElement)) return 'step or focus';
    const c = card.getBoundingClientRect();
    if (c.left < 0 || c.top < 0 || c.right > innerWidth || c.bottom > innerHeight || c.height < 44) return 'outside window';
    if (id === 'welcome' || id === 'done') return null;
    const target = [...document.querySelectorAll('[data-tour="' + id + '"]')].find(e => e.checkVisibility() && !e.closest('[inert]'));
    if (!target) return 'no visible target';
    const r = target.getBoundingClientRect();
    const ring = document.querySelector('[data-tour-ring="' + id + '"]').getBoundingClientRect();
    if (['top','left','width','height'].some(k => Math.abs(r[k] - ring[k]) > 2)) return 'misplaced ring';
    if (r.top < -1 || r.bottom > innerHeight + 1 || r.right <= 0 || r.left >= innerWidth) return 'target outside window';
    return c.left < r.right && c.right > r.left && c.top < r.bottom && c.bottom > r.top ? 'overlap' : null;
  }, id);
  assert.equal(issue, null, id + ': ' + issue);
  if (shots && name) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, name + '-' + id + '.png') });
  }
}
async function button(page, text) {
  const handle = await page.evaluateHandle((selector, text) =>
    [...document.querySelectorAll(selector + ' button')].find(b => b.textContent.trim() === text), panel, text);
  await handle.asElement().click();
  await handle.dispose();
}
async function finish(page, action, result, trigger) {
  const saved = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat/tour' && r.request().method() === 'POST');
  await action();
  // The save is sent with keepalive, and the browser never reports that body as loaded: check what was sent and how it was answered.
  const response = await saved;
  assert.equal(response.status(), 200);
  assert.equal(JSON.parse(response.request().postData()).result, result);
  await page.waitForSelector(panel, { hidden: true });
  if (trigger) await page.waitForFunction(sel => document.activeElement === document.querySelector(sel), {}, trigger);
}
// The server already draws the page as ready: a click or a key before React takes over is lost.
const alive = (page, selector, prop) => page.waitForFunction((selector, prop) => {
  const node = [...document.querySelectorAll(selector)].find(e => e.checkVisibility());
  return !!node && Object.keys(node).some(k => k.startsWith('__reactProps$') && typeof node[k]?.[prop] === 'function');
}, {}, selector, prop);
async function menu(page) {
  // Juniper moves the header's buttons into its top bar a moment after the page is drawn. A menu opened before the move closes.
  if (await page.$('main[data-theme="juniper"]')) await page.waitForSelector('[data-juniper-bar] ' + settings, { visible: true });
  await alive(page, settings, 'onClick');
  await page.click(settings);
  await page.waitForSelector('[data-start-tour]', { visible: true });
  await page.click('[data-start-tour]');
}
async function find(page) {
  await alive(page, field, 'onChange');
  await page.type(field, 'tour');
  await page.waitForFunction(() => {
    const row = document.querySelector('[aria-label="Find results"] [role="option"]');
    return row?.textContent.trim() === 'Take the tour' && row.getAttribute('aria-selected') === 'true';
  });
  await page.keyboard.press('Enter');
}
async function run(page, phone) {
  const order = phone
    ? ['welcome','find','rooms','more','bell','settings','conversation','writing','bot','done']
    : ['welcome','find','rooms','conversation','writing','bell','live','bot','settings','more','done'];
  for (const [index, id] of order.entries()) {
    await verify(page, id, phone ? 'phone' : 'desktop');
    assert((await page.$eval(panel, el => el.innerText)).includes((index + 1) + ' of ' + order.length));
    if (id === 'done') await finish(page, () => button(page, 'Done'), 'done', field);
    else await button(page, index ? 'Next' : 'Start the tour');
  }
}
try {
  const page = await login(fresh);
  await verify(page, 'welcome');
  await page.keyboard.press('Enter');
  await verify(page, 'find');
  await page.keyboard.press('ArrowRight');
  await verify(page, 'rooms');
  await button(page, 'Back');
  await verify(page, 'find');
  await finish(page, () => button(page, 'Skip tour'), 'skipped');
  const [row] = await sql('select tour_seen_at,tour_result from chat_activity_preferences where account_id=$1', [fresh.id]);
  assert(row.tour_seen_at && row.tour_result === 'skipped');
  await page.evaluate(id => localStorage.removeItem('chat-tour:' + id), fresh.id);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main[data-tour-ready]');
  await pause(5500);
  assert.equal(await page.$(panel), null);
  await find(page);
  await run(page, false);

  const existing = await login(old);
  await pause(5500);
  assert.equal(await existing.$(panel), null);
  await menu(existing);
  await verify(existing, 'welcome');
  await finish(existing, () => existing.keyboard.press('Escape'), 'skipped', settings);
  await find(existing);
  await verify(existing, 'welcome');
  await finish(existing, () => button(existing, 'Not now'), 'skipped', field);
  await existing.browserContext().close();
  await page.bringToFront();

  if (shots) for (const theme of ['light','dark','terminal','paper-terminal','paper-mono','clean','blade-runner','juniper','linden']) {
    await sql('update chat_activity_preferences set theme=$2,palette=null where account_id=$1', [fresh.id, theme]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main[data-tour-ready][data-theme="' + theme + '"]');
    await menu(page);
    await verify(page, 'welcome');
    await button(page, 'Start the tour');
    await verify(page, 'find', theme);
    await button(page, 'Next');
    await verify(page, 'rooms', theme);
    await finish(page, () => page.keyboard.press('Escape'), 'skipped', settings);
  }
  // A phone, in a tab of its own: a tab that turns from a computer into a phone keeps the computer's history.
  const phone = await page.browserContext().newPage();
  phone.on('pageerror', error => errors.push(error.message));
  phone.setDefaultTimeout(60000);
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.goto(base + '/chat?room=main', { waitUntil: 'domcontentloaded' });
  await phone.waitForSelector('main[data-tour-ready] [data-phone="true"]');
  // A phone that opens a room's own link starts in the conversation; its Back button shows the list.
  const back = 'button[aria-label="Back to all chats"]';
  await alive(phone, back, 'onClick');
  await phone.click(back);
  await phone.waitForFunction(sel => document.querySelector(sel)?.checkVisibility() && !document.querySelector(sel).closest('[inert]'), {}, field);
  await find(phone);
  await run(phone, true);
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
