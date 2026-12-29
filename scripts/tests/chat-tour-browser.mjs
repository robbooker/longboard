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

await sql("delete from chat_feature_usage_daily where account_id=$1 and feature='tour-started'", [fresh.id]);
const starts = async () => (await sql(
  "select coalesce(sum(opens),0)::int as n from chat_feature_usage_daily where account_id=$1 and feature='tour-started'", [fresh.id],
))[0].n;
const errors = [];
const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || "/usr/bin/chromium", headless: true, args: ['--no-sandbox'] });
const desktop = { width: 1440, height: 900 };
const field = '[data-tour="find"]';
const settings = '[data-tour="settings"]';
const panel = 'dialog[open] [data-tour-step]';
const phoneSize = { width: 390, height: 844, isMobile: true, hasTouch: true };
const themeAnswer = page => page.waitForResponse(r =>
  new URL(r.url()).pathname === '/api/chat/theme' && r.request().method() === 'GET' &&
  r.request().headers()['x-chat-tour'] === '1', { timeout: 90000 }).then(r => r.json());
async function absent(page, answer, result) {
  assert.deepEqual((await answer).tour, { auto: false, result });
  await pause(350);
  assert.equal(await page.$(panel), null);
}
const login = async (person, auto, result = null, setup) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  page.setDefaultTimeout(60000);
  await page.setViewport(desktop);
  if (setup) await setup(page);
  const answer = themeAnswer(page);
  await signIn(page, base, person.email, { next: '/chat?room=main', composer: 'textarea[aria-label="Message LB"]' });
  if (auto) assert.deepEqual((await answer).tour, { auto: true, result: null });
  else await absent(page, answer, result);
  return page;
};
async function verify(page, id, name, settle = 400) {
  await page.waitForSelector(panel + '[data-tour-step="' + id + '"]', { visible: true });
  if (settle) await pause(settle);
  const issue = await page.evaluate(id => {
    const card = document.querySelector('[data-tour-step]');
    if (card?.dataset.tourStep !== id || !card.contains(document.activeElement)) return 'step or focus';
    const dialog = card.closest('dialog');
    const announcements = dialog.querySelectorAll('[aria-live="polite"]');
    const expected = 'Step ' + card.querySelector('h2').previousElementSibling.textContent +
      '. ' + card.querySelector('h2').textContent + '. ' + card.querySelector('p').textContent;
    if (announcements.length !== 1 || announcements[0].textContent.trim() !== expected) return 'announcement';
    const c = card.getBoundingClientRect();
    if (c.left < 0 || c.top < 0 || c.right > innerWidth || c.bottom > innerHeight || c.height < 44) return 'outside window';
    if (id === 'live' && !card.querySelector('p').textContent.startsWith('Open Chat + Webinars in this group.')) return 'wrong webinar room';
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
    ? ['welcome','find','rooms','live','more','bell','settings','conversation','writing','bot','done']
    : ['welcome','find','rooms','conversation','writing','bell','live','bot','settings','more','done'];
  for (const [index, id] of order.entries()) {
    await verify(page, id, phone ? 'phone' : 'desktop');
    assert((await page.$eval(panel, el => el.innerText)).includes((index + 1) + ' of ' + order.length));
    if (id === 'done') await finish(page, () => button(page, 'Done'), 'done', field);
    else await button(page, index ? 'Next' : 'Start the tour');
  }
}
// The aborted import has its own tab so the intentionally failed module is never reused.
async function brokenDownload(context) {
  const tab = await context.newPage();
  tab.setDefaultTimeout(60000);
  await tab.setViewport(desktop);
  await tab.setCacheEnabled(false);
  await tab.setRequestInterception(true);
  let aborted = false, caught = false;
  tab.on('console', message => {
    if (message.text().includes('[chat-panel-error] Tour')) caught = true;
  });
  tab.on('pageerror', error => {
    // React development builds may surface the injected loading error as well as reporting it to the boundary.
    if (!aborted || !/ChatTour/i.test(error.message) || !/chunk|import/i.test(error.message)) errors.push(error.message);
  });
  tab.on('request', request => {
    const path = new URL(request.url()).pathname;
    if (path.startsWith('/_next/') && /ChatTour.*\.js$/i.test(path)) {
      aborted = true;
      return request.abort('failed');
    }
    return request.continue();
  });
  await tab.goto(base + '/chat?room=main', { waitUntil: 'domcontentloaded' });
  const composer = '[data-tour="writing"]';
  await alive(tab, composer, 'onChange');
  await tab.type(composer, 'draft stays here');
  await menu(tab);
  for (let i = 0; i < 100 && !caught; i++) await pause(100);
  assert(aborted && caught, 'the Tour boundary caught the aborted JavaScript download');
  assert.equal(await tab.$(panel), null);
  assert.equal(await tab.$eval(composer, el => el.value), 'draft stays here');
  assert(!await tab.evaluate(() => document.body.innerText.includes('The chat had a problem')));
  // Keep the development error overlay from intercepting the click.
  await tab.evaluate(() => document.querySelectorAll('nextjs-portal').forEach(e => e.remove()));
  await alive(tab, settings, 'onClick');
  await tab.click(settings);
  await tab.waitForSelector('[data-start-tour]', { visible: true });
  await tab.close();
}

async function noDialog(page, ms) {
  const opened = await page.waitForSelector(panel, { visible: true, timeout: ms }).catch(error => {
    if (error.name !== 'TimeoutError') throw error;
    return null;
  });
  assert.equal(opened, null, 'tour opened too early');
}

try {
  let deny = true, held, claims = 0;
  const page = await login(fresh, true, null, async tab => {
    await tab.setRequestInterception(true);
    tab.on('request', request => {
      if (new URL(request.url()).pathname === '/api/chat/tour' && request.method() === 'POST' &&
          JSON.parse(request.postData()).result === 'shown') {
        claims++;
        if (deny) return request.respond({ status: 200, contentType: 'application/json', body: '{"first":false}' });
        held = request;
        return;
      }
      return request.continue();
    });
  });
  const rejected = page.waitForResponse(r => new URL(r.url()).pathname === '/api/chat/tour');
  await noDialog(page, 5600);
  assert.equal((await rejected).status(), 200);
  await noDialog(page, 650);
  assert.equal(claims, 1);
  deny = false;
  const eligible = themeAnswer(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  assert.equal((await eligible).tour.auto, true);
  const composer = '[data-tour="writing"]';
  await alive(page, composer, 'onChange');
  await page.focus(composer);
  // Cross the four-second start timer while the member is writing.
  await pause(4650);
  assert(await page.$eval(composer, el => el === document.activeElement));
  assert.equal(await page.$(panel), null);
  assert.equal(claims, 1, 'no claim while typing');
  await page.$eval(composer, el => el.blur());
  for (let i = 0; i < 150 && !held; i++) await pause(100);
  assert(held, 'claim after typing stopped');
  await page.focus(composer);
  const accepted = page.waitForResponse(r => r.request() === held);
  await held.continue();
  assert.equal((await accepted).status(), 200);
  await noDialog(page, 900);
  assert(await page.$eval(composer, el => el === document.activeElement));
  await page.$eval(composer, el => el.blur());
  await verify(page, 'welcome');
  assert.equal(claims, 2, 'the successful claim was reused once free');
  // Let the normal five-second usage batch land before checking Welcome.
  await pause(5300);
  assert.equal(await starts(), 0);
  assert.match(await page.$eval('#tour-copy', e => e.textContent), /Want a one-minute tour/);
  const [claimed] = await sql('select tour_seen_at,tour_result from chat_activity_preferences where account_id=$1', [fresh.id]);
  assert(claimed.tour_seen_at && claimed.tour_result === null);
  const unanswered = themeAnswer(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await absent(page, unanswered, null);
  const second = await login(fresh, false);
  await second.browserContext().close();
  await page.bringToFront();

  await menu(page);
  await page.waitForSelector(panel + '[data-tour-step="welcome"]', { visible: true });
  await page.keyboard.press('Enter');
  assert.equal(await page.$eval(panel, el => el.dataset.tourStep), 'welcome');
  assert.equal(await page.$eval('#tour-copy', e => e.textContent), 'A one-minute tour of the Booker App.');
  await pause(450);
  await verify(page, 'welcome', undefined, 0);
  await page.keyboard.press('Enter');
  await verify(page, 'find');
  for (let i = 0; i < 60 && !await starts(); i++) await pause(250);
  assert.equal(await starts(), 1, 'Start the tour counted once');
  assert.equal(claims, 2, 'manual replay did not claim');
  await page.keyboard.press('ArrowRight');
  await verify(page, 'rooms');
  await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'ArrowRight', repeat: true, bubbles: true, cancelable: true })));
  await verify(page, 'rooms');
  assert(await page.evaluate(() => document.activeElement.dispatchEvent(new KeyboardEvent('keydown',
    { key: 'ArrowLeft', altKey: true, bubbles: true, cancelable: true }))), 'Alt+Left is left to the browser');
  await verify(page, 'rooms');
  await page.keyboard.down('Tab');
  const firstFocus = await page.evaluate(() => document.activeElement.textContent);
  await page.keyboard.down('Tab');
  await page.keyboard.up('Tab');
  assert.notEqual(await page.evaluate(() => document.activeElement.textContent), firstFocus, 'held Tab moved focus');
  await verify(page, 'rooms');
  await page.keyboard.press('ArrowLeft');
  await verify(page, 'find');
  await page.keyboard.press('ArrowRight');
  await verify(page, 'rooms');
  await button(page, 'Back');
  await verify(page, 'find');
  await finish(page, () => button(page, 'Skip tour'), 'skipped');
  const [row] = await sql('select tour_seen_at,tour_result from chat_activity_preferences where account_id=$1', [fresh.id]);
  assert(row.tour_seen_at && row.tour_result === 'skipped');
  assert.equal(row.tour_seen_at, claimed.tour_seen_at);
  await page.evaluate(id => localStorage.removeItem('chat-tour:' + id), fresh.id);
  const skipped = themeAnswer(page);
  await page.reload({ waitUntil: 'domcontentloaded' });
  await page.waitForSelector('main[data-tour-ready]');
  await absent(page, skipped, 'skipped');
  await find(page);
  await run(page, false);

  const finished = await login(fresh, false, 'done');
  await brokenDownload(finished.browserContext());
  await finished.browserContext().close();
  const existing = await login(old, false);
  await menu(existing);
  await verify(existing, 'welcome');
  await finish(existing, () => existing.keyboard.press('Escape'), 'skipped', settings);
  await find(existing);
  await verify(existing, 'welcome');
  await finish(existing, () => button(existing, 'Not now'), 'skipped', field);
  // Reuse the old fixture identity as an unseen phone member after its existing-member checks.
  await sql('update chat_accounts set created_at=now() where id=$1', [old.id]);
  await sql('update chat_activity_preferences set tour_seen_at=null,tour_result=null where account_id=$1', [old.id]);
  await existing.evaluate(id => localStorage.removeItem('chat-tour:' + id), old.id);
  const newPhone = await existing.browserContext().newPage();
  newPhone.on('pageerror', error => errors.push(error.message));
  newPhone.setDefaultTimeout(60000);
  await newPhone.setViewport(phoneSize);
  const invitation = themeAnswer(newPhone);
  await newPhone.goto(base + '/chat?room=main', { waitUntil: 'domcontentloaded' });
  assert.equal((await invitation).tour.auto, true);
  await verify(newPhone, 'welcome');
  assert.match(await newPhone.$eval('#tour-copy', e => e.textContent), /Want a one-minute tour/);
  await newPhone.keyboard.press('Enter');
  await verify(newPhone, 'find');
  await finish(newPhone, () => button(newPhone, 'Skip tour'), 'skipped');
  // Start again from an unseen fixture on the phone list. Keep the menu open across the first check.
  await sql('update chat_activity_preferences set tour_seen_at=null,tour_result=null where account_id=$1', [old.id]);
  await newPhone.evaluate(id => localStorage.removeItem('chat-tour:' + id), old.id);
  const listPhone = await existing.browserContext().newPage();
  listPhone.on('pageerror', error => errors.push(error.message));
  listPhone.setDefaultTimeout(60000);
  await listPhone.setViewport(phoneSize);
  const listInvitation = themeAnswer(listPhone);
  await listPhone.goto(base + '/chat', { waitUntil: 'domcontentloaded' });
  assert.equal((await listInvitation).tour.auto, true);
  await alive(listPhone, 'nav ' + settings, 'onClick');
  await listPhone.click('nav ' + settings);
  await listPhone.waitForSelector('[data-start-tour]', { visible: true });
  await noDialog(listPhone, 4600);
  await listPhone.keyboard.press('Escape');
  await listPhone.waitForSelector('[data-start-tour]', { hidden: true });
  await noDialog(listPhone, 2000);
  await listPhone.waitForSelector(panel, { visible: true, timeout: 3000 });
  await verify(listPhone, 'welcome');
  assert.match(await listPhone.$eval('#tour-copy', e => e.textContent), /Want a one-minute tour/);
  assert(await listPhone.$eval(field, el => el.checkVisibility() && !el.closest('[inert]')));
  await finish(listPhone, () => button(listPhone, 'Not now'), 'skipped');
  await existing.browserContext().close();
  await page.bringToFront();

  const looks = shots ? ['light','dark','terminal','paper-terminal','paper-mono','clean','blade-runner','juniper','linden', 'rowan', 'alder'] : ['juniper','terminal'];
  for (const theme of looks) {
    await sql('update chat_activity_preferences set theme=$2,palette=null where account_id=$1', [fresh.id, theme]);
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('main[data-tour-ready][data-theme="' + theme + '"]');
    await menu(page);
    await verify(page, 'welcome');
    const original = await page.$(panel);
    const start = await page.$(panel + ' button:last-child');
    await button(page, 'Start the tour');
    await verify(page, 'find', theme);
    assert(await original.evaluate(el => el.isConnected && el.dataset.tourStep === 'find'));
    assert(await start.evaluate(el => el === document.activeElement && el.textContent === 'Next'));
    await original.dispose();
    await start.dispose();
    await button(page, 'Next');
    await verify(page, 'rooms', theme);
    if (theme === 'terminal') {
      // Remove only the markers. A reload or a separate tab restores the original controls.
      await page.$eval(field, el => el.removeAttribute('data-tour'));
      await button(page, 'Back');
      await verify(page, 'welcome');
      assert.match(await page.$eval(panel, el => el.innerText), /1 of 10/);
      await button(page, 'Start the tour');
      await verify(page, 'rooms');
      await page.$$eval('[data-tour="rooms"]', nodes => nodes.forEach(el => el.removeAttribute('data-tour')));
      await verify(page, 'conversation');
      assert.match(await page.$eval(panel, el => el.innerText), /2 of 9/);
    }
    await finish(page, () => page.keyboard.press('Escape'), 'skipped', settings);
    const [retake] = await sql('select tour_seen_at,tour_result from chat_activity_preferences where account_id=$1', [fresh.id]);
    assert.equal(retake.tour_result, 'done');
    assert.equal(retake.tour_seen_at, claimed.tour_seen_at);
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
