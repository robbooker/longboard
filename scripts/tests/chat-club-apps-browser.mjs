// Booker Stock Club apps browser test against the shared synthetic fixture (localhost:3622).
// Bob is a Longboard member, so he has all three club apps (Free Willy is for club buyers, Longboard, Mastermind and admins).
//
// Checks, on a computer (1280x800) and a phone (390x844, touch):
// - The Apps section lists Free Willy Indicator, The $5,000 Project and Big Trades Newsletter, in that
//   order, after the other apps; each row opens its page and puts ?page=<id> in the address.
// - Free Willy: the title, the six TradingView steps, the code (Pine Script v6, from the members-only
//   API) in a code block that scrolls inside itself, and Copy code puts exactly that code on the
//   clipboard and says so.
// - The $5,000 Project says "Starts January 10"; Big Trades says "Coming in January".
// - Each page opens by its address too, and on a Quad pane.
// - The code's API answers 401 to someone signed out.
// - No em dashes on the pages, no console errors, and nothing scrolls sideways at 390 wide.
//
// CLUB_APPS_SHOTS=<dir> also saves a picture of each page on the computer and the phone.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3622';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));

const shotDir = process.env.CLUB_APPS_SHOTS || null;
if (shotDir) mkdirSync(shotDir, { recursive: true });

const computer = { width: 1280, height: 800 };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const CLUB_APPS = ['free-willy', 'project-5k', 'big-trades'];
const TITLES = { 'free-willy': 'Free Willy Indicator', 'project-5k': 'The $5,000 Project', 'big-trades': 'Big Trades Newsletter' };
const KICKERS = { 'free-willy': 'For TradingView', 'project-5k': 'Starts January 10', 'big-trades': 'Coming in January' };

const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

async function open(viewport, email) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|favicon|realtime\/v1\/websocket/.test(m.text())) errors.push(`console: ${m.text()}`);
  });
  // The clipboard: a stand-in that keeps what was copied (headless Chromium has no real one).
  await page.evaluateOnNewDocument(() => {
    window.__copied = null;
    Object.defineProperty(navigator, 'clipboard', { configurable: true, value: { writeText: async (text) => { window.__copied = text; } } });
  });
  page.setDefaultTimeout(60000);
  await page.setViewport(viewport);
  if (email) await signIn(page, base, email);
  return { context, page, errors };
}

async function shot(page, name) {
  if (!shotDir) return;
  await new Promise((r) => setTimeout(r, 300));
  await page.screenshot({ path: join(shotDir, `${name}.png`) });
}

async function readPage(page, app) {
  await page.waitForSelector(`[data-club-app="${app}"] h1`, { visible: true });
  // Big Trades knows what to say once its list of issues has arrived.
  if (app === 'big-trades') await page.waitForSelector('[data-big-trades="ready"]');
  return page.$eval(`[data-club-app="${app}"]`, (el) => ({
    title: el.querySelector('h1')?.textContent?.trim(),
    kicker: el.querySelector('[data-club-app-kicker]')?.textContent?.trim(),
    when: el.querySelector('[data-club-app-when]')?.textContent?.trim() ?? null,
    text: el.innerText,
  }));
}

async function noSideways(page, label) {
  const widths = await page.evaluate(() => ({ doc: document.scrollingElement.scrollWidth, view: window.innerWidth }));
  assert(widths.doc <= widths.view + 1, `${label}: nothing scrolls sideways (${widths.doc} > ${widths.view})`);
}

try {
  // 1. Computer: the three rows under Apps, each opening its page.
  const { context, page, errors } = await open(computer, 'bob@example.test');
  const rows = await page.$$eval('#chat-room-navigation a[data-chat-app]', (a) => a.map((e) => [e.dataset.chatApp, e.textContent.trim(), e.getAttribute('href')]));
  assert.deepEqual(rows.slice(-3), CLUB_APPS.map((id) => [id, TITLES[id], `/chat?page=${id}`]), 'Apps: the three club apps, last, in order');

  for (const app of CLUB_APPS) {
    await page.click(`#chat-room-navigation a[data-chat-app="${app}"]`);
    const info = await readPage(page, app);
    assert.equal(info.title, TITLES[app], `${app}: title`);
    assert.equal(info.kicker, KICKERS[app], `${app}: kicker`);
    assert(!info.text.includes('—'), `${app}: no em dashes`);
    assert.equal(new URL(page.url()).searchParams.get('page'), app, `${app}: the address names the page`);
    if (app === 'free-willy') {
      await page.waitForSelector('[data-free-willy-code]', { visible: true });
      const steps = await page.$$eval('[data-free-willy-steps] li', (li) => li.map((e) => e.textContent.trim()));
      assert.equal(steps.length, 6, 'Free Willy: six steps');
      assert.match(steps.join(' '), /Pine Editor.*Add to chart/, 'Free Willy: the TradingView steps');
      const code = await page.$eval('[data-free-willy-code]', (pre) => ({ text: pre.textContent, scrolls: pre.scrollHeight > pre.clientHeight, box: pre.getBoundingClientRect().width, page: pre.closest('[data-club-app]').getBoundingClientRect().width }));
      assert.match(code.text, /^\/\/@version=6\n/, 'Free Willy: the code is Pine Script v6');
      assert.match(code.text, /indicator\("Willy · Rob Booker"/, 'Free Willy: the Willy indicator');
      assert(code.scrolls, 'Free Willy: the long code scrolls inside its box');
      assert(code.box <= code.page, 'Free Willy: the code box fits the page');
      await shot(page, 'free-willy-1280');
      await page.click('[data-free-willy-copy]');
      await page.waitForFunction(() => document.querySelector('[data-free-willy-copy]')?.textContent === 'Copied');
      assert.equal(await page.evaluate(() => window.__copied), code.text, 'Copy code copies exactly the code');
      assert.match(await page.$eval('[data-club-app="free-willy"] [role="status"]', (e) => e.textContent), /on your clipboard/, 'Copy code says so');
    } else {
      assert.match(info.when, app === 'project-5k' ? /January 10, after the holidays/ : /in January\./, `${app}: when it starts`);
      await shot(page, `${app}-1280`);
    }
  }

  // 2. By its address, and on a Quad pane.
  await page.goto(`${base}/chat?page=project-5k`);
  assert.equal((await readPage(page, 'project-5k')).kicker, 'Starts January 10', 'opens by its address');
  const pane = (i) => `section[aria-label^="Pane ${i}:"]`;
  await page.goto(`${base}/chat/quad`);
  await page.waitForSelector(`${pane(2)} select`);
  const choices = await page.$$eval(`${pane(2)} select optgroup[label="Apps"] option`, (o) => o.map((e) => e.value));
  assert.deepEqual(choices.slice(-3), CLUB_APPS.map((id) => `app:${id}`), 'Quad: the club apps are pane choices');
  await page.select(`${pane(2)} select`, 'app:free-willy');
  await page.waitForSelector(`${pane(2)} [data-club-app="free-willy"] [data-free-willy-code]`);
  assert.deepEqual(errors, [], 'no errors on the computer');
  await context.close();

  // 3. Phone: each page by its address, nothing sideways.
  const mobile = await open(phone, 'bob@example.test');
  for (const app of CLUB_APPS) {
    await mobile.page.goto(`${base}/chat?page=${app}`);
    const info = await readPage(mobile.page, app);
    assert.equal(info.title, TITLES[app], `phone ${app}: title`);
    if (app === 'free-willy') await mobile.page.waitForSelector('[data-free-willy-code]', { visible: true });
    await noSideways(mobile.page, `phone ${app}`);
    await shot(mobile.page, `${app}-390`);
  }
  assert.deepEqual(mobile.errors, [], 'no errors on the phone');
  await mobile.context.close();

  // 4. Signed out: the code's API says 401.
  const anon = await open(computer, null);
  await anon.page.goto(`${base}/login`);
  assert.equal(await anon.page.evaluate(async () => (await fetch('/api/chat/free-willy')).status), 401, 'signed out: no code');
  await anon.context.close();

  console.log('Booker Stock Club apps browser checks passed: three Apps rows in order, each page by row, address and Quad pane, the Free Willy steps, code and Copy code, the start dates, 401 signed out, and no sideways scroll at 390.');
} finally {
  await browser.close();
}
