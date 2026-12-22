// Crash containment (components/chat/PanelErrorBoundary.tsx): one broken panel shows a small
// fallback in its own place and everything around it stays up. Runs on the shared chat fixture.
//
// A panel is made to throw with the test-only switch: window.dispatchEvent(new CustomEvent(
// 'chat-panel-fault', { detail: '<panel name>' })). The switch exists only in a development build
// running on the harness's synthetic Supabase key (see the boundary and its unit test).
//
// Checks: (a) the DM inbox throws: its fallback shows where the DM list was, the room and its
// composer still work, and Try again brings the list back; (b) with the Trading Desk open and an
// order typed into the ticket, the DM inbox throws: the very same ticket fields are still there
// with their values and nothing was sent to the order endpoint; then the desk itself throws: the
// rest of the chat stays, the fallback sends nothing by itself, and Try again opens an empty
// ticket (nothing is sent again). The desk throws right after an order was submitted (still on its
// way): its fallback says the order may have gone through, and "Reopen the desk" sends no order; (c) one Quad pane throws: the other panes still work; (d) one
// message's card throws: that message keeps its text and the rest of the room is there; (e) a
// panel whose code cannot be downloaded offers Reload; (f) Booker Bot throws on the Quad view:
// every pane stays up, it is reported once, and it opens again after Close.
//
// Usage: node scripts/tests/chat-crash-guards-browser.mjs [--shots <dir>]
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3639';
const args = process.argv.slice(2), shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
if (shots) await mkdir(shots, { recursive: true });
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const WAIT = 30000 * scale;
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const step = (name) => console.log(`STEP ${name}`);
const NAV = 'nav[aria-label="Chat rooms"]';
const COMPOSER = 'textarea[aria-label="Message LB"]';
const fallback = (name) => `[data-panel-error="${name}"]`;

// What the page asked the Trading Desk's TradeZero routes to do. The desk is answered here: a
// connected account with an order ticket, and nothing that could place an order.
const deskRequests = [];
const orderRequests = () => deskRequests.filter((r) => /\/tradezero\/orders?(\/|$)/.test(r.path));
// Everything the page asked TradeZero to DO (the routes list and Your locates are reads, as in chat-trading-desk).
const deskActions = () => deskRequests.filter((r) => r.method !== 'GET' && !/\/locates\/(inventory|offers)$/.test(r.path));
const connectedDesk = () => {
  const now = new Date().toISOString();
  return {
    desk: { sample: false, accountType: 'Live', updatedAt: now, source: 'TradeZero', automation: 'off', staleAfterMs: 30000, feedErrors: [],
      account: { equity: 50000, buyingPower: 200000, dayPnl: 120, dayRealized: 120, dayUnrealized: 0, openPnl: 0, exposure: { gross: 0, long: 0, short: 0 } },
      positions: [], totals: { count: 0, openPnl: 0, openPnlPct: 0, dayPnl: 0, exposure: 0 }, orders: [], doneOrders: [], activity: [] },
    serverNow: now, owner: false, canReadGainers: false,
    tradezero: { configured: true, connected: true, status: 'connected', env: 'live', accountId: 'TZ-LIVE-9', generation: 'gen-live-9',
      accounts: [{ accountId: 'TZ-LIVE-9', accountType: 'Live', accountStatus: 'Active' }], source: 'tradezero', canLocate: true },
    unconfirmedOrder: null,
  };
};
let blockChunk = null;
const json = (data, status = 200) => ({ status, contentType: 'application/json', body: JSON.stringify(data) });
async function answer(request) {
  const url = new URL(request.url());
  if (blockChunk && url.pathname.startsWith('/_next/') && blockChunk.test(url.pathname)) return request.abort('failed');
  if (url.pathname === '/api/chat/trading-desk') return request.respond(json(connectedDesk()));
  if (url.pathname.startsWith('/api/trading-desk/tradezero/')) {
    deskRequests.push({ path: url.pathname, method: request.method() });
    // A placed order is left unanswered: on its way, outcome unknown, the case the desk's fallback is worded for.
    if (url.pathname === '/api/trading-desk/tradezero/order' && request.method() === 'POST') return;
    if (url.pathname.endsWith('/routes')) return request.respond(json({ ok: true, routes: [{ routeName: 'SMART', orderTypes: ['Market', 'Limit'], securityTypes: ['Stock'], timesInForce: ['Day', 'Day_Plus'] }] }));
    if (url.pathname.endsWith('/locates/inventory')) return request.respond(json({ ok: true, inventory: [], totalLocateCosts: null }));
    return request.respond(json({ ok: false, error: 'unexpected_trade_request' }, 500));
  }
  return request.continue();
}

const browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
try {
  const page = await (await browser.createBrowserContext()).newPage();
  await page.setViewport({ width: 1440, height: 900 });
  const reports = [];
  page.on('console', (m) => { if (m.type() === 'error' && m.text().includes('[chat-panel-error]')) reports.push(m.text()); });
  await page.setRequestInterception(true);
  page.on('request', (request) => void answer(request).catch(() => {}));
  const fault = (target) => page.evaluate((t) => void window.dispatchEvent(new CustomEvent('chat-panel-fault', { detail: t })), target);
  // Pictures only: bring the fallback into view, let the page settle, and leave out the dev server's own badge.
  const shot = async (name, show) => {
    if (!shots) return;
    await page.evaluate((s) => { document.querySelector('nextjs-portal')?.remove();
      // Scroll only the list the fallback sits in (scrollIntoView would also shift the page itself).
      const el = s ? document.querySelector(s) : null;
      if (el && innerWidth < 700) return el.scrollIntoView({ block: 'center' });
      for (let box = el?.parentElement; box; box = box.parentElement) {
        if (box.scrollHeight > box.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(box).overflowY)) { box.scrollTop += el.getBoundingClientRect().bottom - box.getBoundingClientRect().bottom + 16; return; }
      }
    }, show ?? null);
    await pause(1200);
    await page.screenshot({ path: `${shots}/${name}.png` });
  };
  const visible = (selector) => page.evaluate((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), selector);
  const send = async (composer, text) => {
    const box = await page.waitForSelector(composer, { visible: true, timeout: WAIT });
    await box.click(); await box.type(text); await page.keyboard.press('Enter');
    // Listed under a lasting id: the server took it (a message waiting to send has a temporary one).
    await page.waitForFunction((t) => [...document.querySelectorAll('article[id^="chat-message-"]')].some((a) => a.checkVisibility() && !a.id.startsWith('chat-message-pending-') && a.textContent.includes(t)), { timeout: WAIT }, text);
  };

  step('sign in');
  await signIn(page, base, 'alice@example.test', { composer: COMPOSER });
  await page.waitForSelector(`${NAV} button[data-active]`, { visible: true, timeout: WAIT });
  assert.equal(await page.$('[data-panel-error]'), null, 'no fallback anywhere while nothing has thrown');

  step('(a) the DM inbox throws: the room and its composer still work');
  await page.type(COMPOSER, 'Draft that must survive');
  const composerNode = await page.$(COMPOSER);
  await fault('DM inbox');
  await page.waitForSelector(`${NAV} ${fallback('DM inbox')}`, { visible: true, timeout: WAIT });
  assert.equal(await page.$eval(`${fallback('DM inbox')} p`, (e) => e.textContent), 'Direct messages had a problem.');
  assert.equal(await page.$(`${NAV} button[data-active]`), null, 'the DM list is gone; its fallback stands in for it');
  assert.equal(await page.evaluate((node, s) => node.isConnected && node === [...document.querySelectorAll(s)].find((e) => e.checkVisibility()), composerNode, COMPOSER), true, 'the room composer is the very same element (the room was not mounted again)');
  assert.equal(await page.$eval(COMPOSER, (e) => e.value), 'Draft that must survive', 'the room draft is untouched');
  await page.click(COMPOSER, { clickCount: 3 }); await page.keyboard.press('Backspace');
  await send(COMPOSER, 'Sent while the DM inbox was down');
  assert.equal(reports.filter((r) => r.includes('DM inbox')).length, 1, `the DM inbox failure is reported once: ${JSON.stringify(reports)}`);
  await shot('dm-inbox-crashed-1440', fallback('DM inbox'));
  await page.click(`${fallback('DM inbox')} [data-panel-error-retry]`);
  await page.waitForSelector(`${NAV} button[data-active]`, { visible: true, timeout: WAIT });
  assert.equal(await page.$(fallback('DM inbox')), null, 'Try again brings the DM list back');
  assert.equal(reports.filter((r) => r.includes('DM inbox')).length, 1, 'no second report after a good retry');

  step('(d) one message card throws: the rest of the room is there');
  await send(COMPOSER, 'A second message beside it');
  // A message has a temporary id until the server answers; wait for the lasting ones.
  await page.waitForFunction(() => !document.querySelector('article[id^="chat-message-pending-"]'), { timeout: WAIT });
  const ids = await page.$$eval('article[id^="chat-message-"]', (rows) => rows.filter((a) => a.checkVisibility()).map((a) => a.id.replace('chat-message-', '')));
  const bad = await page.evaluate(() => [...document.querySelectorAll('article[id^="chat-message-"]')].find((a) => a.checkVisibility() && a.textContent.includes('Sent while the DM inbox was down')).id.replace('chat-message-', ''));
  assert.ok(ids.length >= 2 && ids.includes(bad));
  await fault(`Message attachments@${bad}`);
  await page.waitForSelector(`#chat-message-${bad} ${fallback('Message attachments')}`, { visible: true, timeout: WAIT });
  assert.equal(await page.$$eval(fallback('Message attachments'), (e) => e.length), 1, 'only that one message shows a fallback');
  assert.match(await page.$eval(`#chat-message-${bad}`, (e) => e.textContent), /Sent while the DM inbox was down.*This attachment had a problem\./s, 'the message keeps its text');
  assert.deepEqual(await page.$$eval('article[id^="chat-message-"]', (rows) => rows.filter((a) => a.checkVisibility()).map((a) => a.id.replace('chat-message-', ''))), ids, 'every other message is still listed');
  await send(COMPOSER, 'The room still takes messages');
  await shot('message-card-crashed-1440');
  await page.click(`#chat-message-${bad} [data-panel-error-retry]`);
  await page.waitForFunction((s) => !document.querySelector(s), { timeout: WAIT }, fallback('Message attachments'));

  step('(b) Trading Desk open with a typed order: the DM inbox throws');
  await page.goto(`${base}/chat?page=trading-desk`);
  await page.waitForSelector('[data-ticket-symbol]', { visible: true, timeout: 90000 * scale });
  await page.waitForSelector(`${NAV} button[data-active]`, { visible: true, timeout: WAIT });
  await page.type('[data-ticket-symbol]', 'AEHL');
  await page.click('[data-ticket-shares]', { clickCount: 3 }); await page.type('[data-ticket-shares]', '250');
  await page.type('[data-ticket-limit]', '2.50');
  const ticket = () => page.evaluate(() => ({ symbol: document.querySelector('[data-ticket-symbol]')?.value, shares: document.querySelector('[data-ticket-shares]')?.value, limit: document.querySelector('[data-ticket-limit]')?.value }));
  const typed = { symbol: 'AEHL', shares: '250', limit: '2.50' };
  assert.deepEqual(await ticket(), typed);
  const fields = await Promise.all(['[data-ticket-symbol]', '[data-ticket-shares]', '[data-ticket-limit]'].map((s) => page.$(s)));
  await fault('DM inbox');
  await page.waitForSelector(`${NAV} ${fallback('DM inbox')}`, { visible: true, timeout: WAIT });
  await pause(500);
  assert.deepEqual(await ticket(), typed, 'the ticket keeps what was typed');
  assert.equal(await page.evaluate((a, b, c) => [a, b, c].every((n, i) => n.isConnected && n === document.querySelector(['[data-ticket-symbol]', '[data-ticket-shares]', '[data-ticket-limit]'][i])), ...fields), true, 'the ticket fields are the very same elements (the desk was not mounted again)');
  assert.equal(await page.$(fallback('Trading Desk')), null, 'the desk shows no fallback');
  assert.deepEqual(orderRequests(), [], 'nothing was sent to the order endpoint');
  assert.deepEqual(deskActions(), [], 'the desk asked TradeZero to do nothing');
  // The ticket still works: more typing lands in it.
  await page.type('[data-ticket-shares]', '0');
  assert.equal((await ticket()).shares, '2500');
  await shot('desk-ticket-kept-dm-inbox-crashed-1440', fallback('DM inbox'));

  step('(b) the Trading Desk throws right after an order is submitted: its own wording, and nothing is sent again');
  await page.click('[data-ticket-review-btn]');
  await page.waitForSelector('[data-ticket-place]:not([disabled])', { visible: true, timeout: WAIT });
  await page.click('[data-ticket-place]');
  // The order is on its way and has not been answered (the test never answers it).
  { const end = Date.now() + WAIT; while (!orderRequests().length) { if (Date.now() > end) throw new Error('the order request was never sent'); await pause(25); } }
  assert.deepEqual(orderRequests(), [{ path: '/api/trading-desk/tradezero/order', method: 'POST' }], 'one order request, in flight');
  const before = deskRequests.length;
  await fault('Trading Desk');
  await page.waitForSelector(fallback('Trading Desk'), { visible: true, timeout: WAIT });
  assert.equal(await page.$('[data-ticket-symbol]'), null);
  assert.deepEqual(await page.$$eval(`${fallback('Trading Desk')} p`, (ps) => ps.map((p) => p.textContent)), [
    'The Trading Desk had a problem.',
    'If you just placed an order or accepted a locate, it may have gone through. Check your open orders before placing it again.',
  ], 'the desk says an order may have gone through');
  assert.deepEqual(await page.$$eval(`${fallback('Trading Desk')} button`, (bs) => bs.map((b) => b.textContent.trim())), ['Reopen the desk'], 'no "Try again" on the desk');
  assert.equal(await visible(`${NAV} a[href*="room="]`), true, 'the room list is still there');
  assert.ok(await page.$(`${NAV} ${fallback('DM inbox')}`), "the DM inbox's own fallback is untouched");
  await pause(1500);
  assert.equal(deskRequests.length, before, 'the fallback starts no request by itself');
  await shot('desk-crashed-1440');
  await page.click(`${fallback('Trading Desk')} [data-panel-error-retry]`);
  await page.waitForSelector('[data-ticket-symbol]', { visible: true, timeout: WAIT });
  assert.equal((await ticket()).symbol, '', 'Reopen the desk opens an empty ticket');
  assert.equal(await page.$('[data-ticket-review]'), null, 'and no order confirmation');
  await pause(1000);
  assert.equal(orderRequests().length, 1, 'Reopen the desk sends no order request (the one in flight is the only one ever sent)');
  assert.deepEqual(deskActions().map((r) => r.path.split('/').pop()), ['order'], 'Reopen the desk only reads');

  step('(e) a panel whose code cannot be downloaded offers Reload');
  blockChunk = /ChatFaqPage/;
  await page.goto(`${base}/chat?page=faq`);
  await page.waitForSelector(`${fallback('FAQ page')}[data-panel-error-kind="load"]`, { visible: true, timeout: 90000 * scale });
  assert.equal(await page.$eval(`${fallback('FAQ page')} p`, (e) => e.textContent), 'This panel could not load.');
  assert.equal(await page.$eval(`${fallback('FAQ page')} [data-panel-error-reload]`, (e) => e.textContent.trim()), 'Reload the page');
  assert.ok(await page.$(`${fallback('FAQ page')} [data-panel-error-reload]`));
  assert.equal(await page.$(`${fallback('FAQ page')} [data-panel-error-retry]`), null);
  assert.equal(await visible(`${NAV} a[href*="room="]`), true, 'the room list is still there');
  blockChunk = null;
  await Promise.all([page.waitForNavigation({ timeout: WAIT }), page.click(`${fallback('FAQ page')} [data-panel-error-reload]`)]);
  await page.waitForFunction((s) => !document.querySelector(s) && !!document.querySelector('nav[aria-label="Chat rooms"]'), { timeout: 90000 * scale }, '[data-panel-error]');

  step('(c) one Quad pane throws: the other panes still work');
  await page.goto(`${base}/chat/quad`);
  const PANE = (n) => `section[aria-label^="Pane ${n}:"]`;
  await page.waitForSelector(`${PANE(1)} textarea[aria-label^="Message "]`, { visible: true, timeout: 90000 * scale });
  await page.waitForSelector(`${PANE(2)} textarea[aria-label^="Message "]`, { visible: true, timeout: WAIT });
  await fault('Quad pane 2');
  await page.waitForSelector(`${PANE(2)} ${fallback('Quad pane 2')}`, { visible: true, timeout: WAIT });
  assert.equal(await page.$$eval('[data-panel-error]', (e) => e.length), 1, 'only pane 2 shows a fallback');
  assert.equal(await page.$(`${PANE(2)} textarea`), null);
  const label = await page.$eval(`${PANE(1)} textarea[aria-label^="Message "]`, (e) => e.getAttribute('aria-label'));
  await send(`${PANE(1)} textarea[aria-label="${label}"]`, 'Pane one still works');
  await shot('quad-pane-crashed-1440');
  await page.click(`${PANE(2)} [data-panel-error-retry]`);
  await page.waitForSelector(`${PANE(2)} textarea[aria-label^="Message "]`, { visible: true, timeout: WAIT });
  assert.equal(await page.$('[data-panel-error]'), null);

  step('(f) Booker Bot throws on the Quad view: every pane stays up');
  const HELP = 'header button[aria-label="Ask Booker Bot"]';
  const botOpen = () => page.evaluate(() => [...document.querySelectorAll('section[role="dialog"]')].some((d) => d.checkVisibility() && d.querySelector('h2')?.textContent.trim() === 'Booker Bot'));
  // The "?" can be on screen before React has wired its click: press it until the panel is there.
  const openBot = async () => { for (const end = Date.now() + 90000 * scale; !(await botOpen());) { if (Date.now() > end) throw new Error('Booker Bot did not open'); await page.click(HELP); await pause(700); } };
  const composers = () => page.$$eval('section[aria-label^="Pane "] textarea[aria-label^="Message "]', (t) => t.filter((e) => e.checkVisibility()).length);
  const panesBefore = await composers();
  assert.ok(panesBefore >= 2, `several panes have a composer: ${panesBefore}`);
  await openBot();
  const botReports = () => reports.filter((r) => r.includes('Booker Bot')).length;
  const botBefore = botReports();
  await fault('Booker Bot');
  await page.waitForSelector(fallback('Booker Bot'), { visible: true, timeout: WAIT });
  assert.equal(await page.$eval(`${fallback('Booker Bot')} p`, (e) => e.textContent), 'Booker Bot had a problem.');
  assert.equal(await botOpen(), false, 'the panel is gone');
  assert.equal(await page.$$eval('[data-panel-error]', (e) => e.length), 1, 'no pane shows a fallback');
  assert.equal(await composers(), panesBefore, 'every pane still has its composer');
  await send(`${PANE(1)} textarea[aria-label="${label}"]`, 'Panes work while Booker Bot is down');
  await pause(800);
  assert.equal(botReports() - botBefore, 1, 'the Booker Bot failure is reported once, and it is not retried by itself');
  assert.ok(await page.$(fallback('Booker Bot')), 'the notice stays until the member acts');
  await shot('quad-booker-bot-crashed-1440');
  await page.click(`${fallback('Booker Bot')} [data-panel-error-close]`);
  await page.waitForFunction((s) => !document.querySelector(s), { timeout: WAIT }, '[data-panel-error]');
  assert.equal(await composers(), panesBefore);
  await openBot();
  assert.equal(await page.$('[data-panel-error]'), null, 'Booker Bot opens again after Close');
  assert.equal(botReports() - botBefore, 1);

  if (shots) {
    step('pictures at 390');
    await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await page.goto(`${base}/chat/quad`);
    await page.waitForSelector('section[aria-label^="Pane "] textarea[aria-label^="Message "]', { visible: true, timeout: 90000 * scale });
    await fault('Quad pane 1');
    await page.waitForSelector(fallback('Quad pane 1'), { visible: true, timeout: WAIT });
    await shot('quad-pane-crashed-390');
    await page.goto(`${base}/chat?page=trading-desk`);
    await page.waitForSelector('[data-ticket-symbol]', { visible: true, timeout: 90000 * scale });
    await fault('Trading Desk');
    await page.waitForSelector(fallback('Trading Desk'), { visible: true, timeout: WAIT });
    await shot('desk-crashed-390');
  }
  console.log('chat-crash-guards: all checks passed');
} finally {
  await browser.close();
}
