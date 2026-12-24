// #662 Trade from a Booker Stock Club alert, on a computer and a phone, against the fixture on this
// test's own ports (localhost:3662, database 127.0.0.1:54862) and a FAKE TradeZero order server that
// this test runs itself (127.0.0.1:54866, the address in the tradeZeroFake preset). The app's real
// routes, real order log and real rules run; only TradeZero is made up. Nothing here reaches
// TradeZero, the real order server or any real account, and every person and number is synthetic.
// Polygon is the fake in chat-club-trade-preload.mjs.
//
//  1. Bob (a Longboard member with a connected paper account): the alert card has a Trade button and
//     no ticket until it is pressed. The ticket shows the account type TradeZero reports, the price at
//     the alert and the price now, and shares blank. Tapping a price fills the limit box. No side is
//     picked in advance. Review shows the desk's own sentence; nothing is sent before Place order.
//     Place order, double-clicked, sends ONE order: "Accepted by TradeZero. Working, not filled yet."
//     and, once the fake TradeZero fills it, "Filled at $2.50". The Open Trading Desk link is there.
//  2. A Short that TradeZero rejects shows TradeZero's own reason.
//  3. The same on a 390px phone: the button and the ticket fit, nothing scrolls sideways.
//  4. An unknown result (the order server fails and TradeZero does not know the order): "We could not
//     confirm this order. Check the Trading Desk before trying again.", exactly ONE order was sent, no
//     Place or Review button is left, and waiting sends nothing more. After a reload it still says so,
//     and the order route refuses a new order.
//  5. Mallory (a Longboard member with no connection) sees "Connect TradeZero to trade from alerts"
//     (the desk's own sign-in address) and no button; with a connection that needs renewing, Reconnect.
//  6. A $1 Booker Stock Club member sees "Upgrade to trade this directly from the alert." linked to
//     the upgrade page, no button, and the order route refuses them (404) with nothing sent.
// CHAT_SHOT_DIR saves t662-*.png.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { createServer } from 'node:http';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3662', fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54862';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

// --- The fake TradeZero, as the app's order server would relay it. It keeps the orders it was sent,
// answers the account reads, and records every request so the test can count the orders sent.
const ACCOUNT = 'TZP-662';
const tz = { mode: 'accept', requests: [], orders: new Map() };
const placed = () => tz.requests.filter((r) => r.action === 'place');
const fake = createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const send = (body, status = 200) => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(body)); };
    let body = {};
    try { body = JSON.parse(Buffer.concat(chunks).toString() || '{}'); } catch { return send({ error: 'bad_json' }, 400); }
    const path = new URL(req.url, 'http://x').pathname;
    tz.requests.push({ path, action: body.action ?? null, read: body.path ?? null, order: body.order ?? null });
    if (path === '/read') {
      if (body.path === '/v1/api/accounts') return send({ status: 200, data: [{ account: ACCOUNT, accountType: 'Paper', accountStatus: 'Active' }] });
      if (body.path === `/v1/api/account/${ACCOUNT}`) return send({ status: 200, data: { account: ACCOUNT, accountType: 'Paper', accountStatus: 'Active' } });
      if (body.path?.endsWith('/positions')) return send({ status: 200, data: [] });
      if (body.path?.endsWith('/pnl')) return send({ status: 200, data: { pnl: [] } });
      if (body.path?.endsWith('/orders')) return send({ status: 200, data: [...tz.orders.values()] });
      return send({ status: 404, data: null });
    }
    if (path !== '/trade') return send({ error: 'not_found' }, 404);
    if (body.action === 'routes') return send({ status: 200, data: [{ routeName: 'PAPER', orderTypes: ['Market', 'Limit'], securityTypes: ['Stock'], timesInForce: ['Day', 'Day_Plus', 'GoodTillCancel'] }] });
    if (body.action === 'getOrder') {
      const order = tz.orders.get(body.clientOrderId);
      return order ? send({ status: 200, data: order }) : send({ status: 404, found: false });
    }
    if (body.action === 'place') {
      // "unknown": the order server fails without saying whether TradeZero took the order (it did not).
      if (tz.mode === 'unknown') return send({ error: 'upstream_failed' }, 500);
      const o = body.order;
      const order = { clientOrderId: o.clientOrderId, symbol: o.symbol, side: o.side, openClose: o.openClose, orderType: o.orderType, orderQuantity: o.orderQuantity, limitPrice: o.limitPrice, timeInForce: o.timeInForce, route: o.route,
        ...(tz.mode === 'reject' ? { orderStatus: 'Rejected', text: 'No shares available to short. A locate is required.', executed: 0, leavesQuantity: 0 } : { orderStatus: 'New', executed: 0, leavesQuantity: o.orderQuantity }) };
      tz.orders.set(order.clientOrderId, order);
      return send({ status: 200, data: order });
    }
    return send({ status: 400, text: 'unexpected action' });
  });
});
await new Promise((resolve, reject) => { fake.once('error', reject); fake.listen(54866, '127.0.0.1', resolve); });

// --- People and the alert.
const BOB = '00000000-0000-4000-8000-000000000002', MALLORY = '00000000-0000-4000-8000-000000000003';
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
// A chat sign-in for a made-up person whose only access is the entitlements listed (the $1 club).
const seedMemberSession = async (acctId, email, name, entitlements) => {
  await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [acctId]);
  const [{ id: personId }] = await sql(`insert into member_people(email, name, chat_account_id) values($1, $2, $3) returning id`, [email, name, acctId]);
  for (const key of entitlements) await sql(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [personId, key]);
  await sql(`select longboard_chat_link_member($1, $2, null)`, [acctId, name]);
  const token = randomBytes(32).toString('base64url');
  await sql(`insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`, [sha256(token), acctId]);
  return token;
};
const CLUB = '00000000-0000-4000-8000-000000066201';
const clubToken = await seedMemberSession(CLUB, 'club-buyer@example.test', 'Club Buyer', ['gainers', 'club-room', 'reader']);
const connect = (userId, status = 'connected') =>
  sql(`insert into chat_tradezero_connections(user_id, env, sealed, account_id, status) values($1, 'paper', 'synthetic-sealed-blob-not-a-token', $2, $3)
       on conflict (user_id) do update set status = excluded.status, generation = gen_random_uuid()`, [userId, ACCOUNT, status]);
await connect(BOB);

const nyDay = new Intl.DateTimeFormat('en-CA', { timeZone: 'America/New_York', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date());
const pick = { ticker: 'CNAA', name: 'China Alpha Holdings', day: nyDay, at: new Date(Date.now() - 30 * 60_000).toISOString(), source: 'auto', from: 'report', price: 2.5, changePct: 60, volume: 800_000, marketCap: 20e6, country: 'China', instOwnPct: 12.5, borrow: null, levels: [], chart: null };
const [{ posted }] = await sql(`select post_chat_club_pick($1::date, $2, 'auto', $3, $4::jsonb) as posted`, [nyDay, pick.ticker, '#1 stock of the day: CNAA (China Alpha Holdings)\n$2.50 · +60.0% today · Volume 800K', JSON.stringify(pick)]);
assert.equal(posted.posted, true, `the alert posted: ${JSON.stringify(posted)}`);
const MESSAGE = posted.messageId;

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const desktop = { width: 1280, height: 900, isMobile: false, hasTouch: false }, phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const errors = [];
const open = async (viewport, { email = null, token = null, theme = 'light' } = {}) => {
  const context = await browser.createBrowserContext(), page = await context.newPage();
  page.setDefaultTimeout(60000 * scale);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport(viewport);
  await context.setCookie({ name: 'longboard-chat-theme', value: theme, domain: 'localhost', path: '/' });
  if (token) await context.setCookie({ name: 'lb-chat-session', value: token, url: base, httpOnly: true });
  if (email) await signIn(page, base, email);
  return { context, page };
};
const CARD = '[data-club-card="CNAA"]', BUTTON = `${CARD} [data-alert-trade-button="CNAA"]`, TICKET = `${CARD} [data-alert-ticket="CNAA"]`;
const visible = (page, selector) => page.evaluate((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), selector);
const openRoom = async (page) => {
  await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), { timeout: 90000 * scale }, CARD);
};
// Everything below reads and clicks the one visible card (a hidden kept room does not count).
const inTicket = (page, fn, ...args) => page.evaluate((sel, body, rest) => {
  const el = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility());
  return new Function('el', 'args', `return (${body})(el, ...args)`)(el, rest);
}, TICKET, fn.toString(), args);
const state = (page) => inTicket(page, (el) => el?.dataset.alertTicketState ?? null);
const waitState = (page, wanted, timeout = 30000) => page.waitForFunction((sel, want) => [...document.querySelectorAll(sel)].find((e) => e.checkVisibility())?.dataset.alertTicketState === want, { timeout: timeout * scale }, TICKET, wanted);
const click = (page, selector) => page.evaluate((sel, inner) => { const el = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility()); el.querySelector(inner).click(); }, TICKET, selector);
const text = (page, selector) => inTicket(page, (el, inner) => el.querySelector(inner)?.textContent?.replace(/\s+/g, ' ').trim() ?? null, selector);
const value = (page, selector) => inTicket(page, (el, inner) => el.querySelector(inner)?.value ?? null, selector);
const type = async (page, selector, input) => {
  const handle = await page.evaluateHandle((sel, inner) => [...document.querySelectorAll(sel)].find((e) => e.checkVisibility()).querySelector(inner), TICKET, selector);
  await handle.click({ clickCount: 3 });
  await page.keyboard.press('Backspace');
  await handle.type(input);
};
const openTicket = async (page) => {
  await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), {}, BUTTON);
  await page.evaluate((s) => [...document.querySelectorAll(s)].find((e) => e.checkVisibility()).click(), BUTTON);
  await page.waitForFunction((sel) => { const s = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility())?.dataset.alertTicketState; return !!s && s !== 'loading'; }, {}, TICKET);
};
const shot = async (page, name) => { if (shots) { await sleep(300); await page.screenshot({ path: join(shots, name) }); } };
const noSideScroll = (page) => page.evaluate(() => document.documentElement.scrollWidth <= document.documentElement.clientWidth);

try {
  // 1. Bob, connected, on a computer.
  {
    const { context, page } = await open(desktop, { email: 'bob@example.test' });
    await openRoom(page);
    await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), {}, BUTTON);
    assert.equal(await page.evaluate((s) => [...document.querySelectorAll(s)].find((e) => e.checkVisibility()).textContent.trim(), BUTTON), 'Trade CNAA', 'the button says Trade, never Buy');
    assert.equal(await visible(page, TICKET), false, 'no ticket until Trade is pressed');
    assert.equal(tz.requests.length, 0, 'showing the button asks TradeZero nothing');
    await shot(page, 't662-1-button-desktop.png');

    await openTicket(page);
    assert.equal(await state(page), 'form');
    assert.equal(await text(page, '[data-alert-ticket-account-type]'), 'Paper', 'the account type is what TradeZero reports');
    assert.equal(await text(page, '[data-alert-ticket-symbol]'), 'CNAA');
    assert.equal(await inTicket(page, (el) => el.querySelector('input[data-ticket-symbol], [data-alert-ticket-symbol-input]')), null, 'the symbol cannot be changed');
    assert.equal(await value(page, '[data-alert-ticket-shares]'), '', 'shares start blank');
    assert.equal(await inTicket(page, (el) => el.querySelector('[data-alert-ticket-shares]').getAttribute('placeholder')), null, 'no suggested size, not even as a hint');
    assert.equal(await value(page, '[data-alert-ticket-limit]'), '', 'no limit price until the member picks or types one');
    assert.match(await text(page, '[data-alert-ticket-price="alert"]'), /^Price at alert \(.+ ET\)\$2\.50$/, 'the price at the alert, labelled as that');
    await page.waitForFunction((sel) => /\$2\.63$/.test([...document.querySelectorAll(sel)].find((e) => e.checkVisibility())?.querySelector('[data-alert-ticket-price="now"]')?.textContent ?? ''), {}, TICKET);
    assert.equal(await text(page, '[data-alert-ticket-price="now"]'), 'Price now$2.63');
    assert.deepEqual(await inTicket(page, (el) => [...el.querySelectorAll('[data-alert-ticket-side]')].map((b) => [b.textContent, b.getAttribute('aria-pressed')])), [['Buy', 'false'], ['Short', 'false']], 'Buy and Short, neither picked in advance');
    assert.deepEqual(await inTicket(page, (el) => [...el.querySelectorAll('[data-alert-ticket-tif]')].map((b) => [b.textContent, b.disabled, b.getAttribute('aria-pressed')])),
      [['Day', false, 'false'], ['Day+', false, 'true'], ['GTC', false, 'false'], ['GTC+', true, 'false'], ['At the open', true, 'false']], 'the desk\'s time in force choices, Day+ before the open, the ones not on this route switched off');

    // No side: refused. Then Buy, with blank shares: refused by the desk's own rule.
    await click(page, '[data-alert-ticket-review-btn]');
    assert.equal(await text(page, '[data-alert-ticket-error]'), 'Choose Buy or Short.');
    await click(page, '[data-alert-ticket-side="buy"]');
    // Tapping a price fills the limit box.
    await click(page, '[data-alert-ticket-price="now"]');
    assert.equal(await value(page, '[data-alert-ticket-limit]'), '2.63');
    await click(page, '[data-alert-ticket-price="alert"]');
    assert.equal(await value(page, '[data-alert-ticket-limit]'), '2.50');
    assert.equal(await value(page, '[data-alert-ticket-shares]'), '', 'tapping a price never fills in shares');
    await click(page, '[data-alert-ticket-review-btn]');
    assert.equal(await text(page, '[data-alert-ticket-error]'), 'Shares must be a whole number from 1 to 1,000,000.');
    assert.equal(await state(page), 'form');
    await type(page, '[data-alert-ticket-shares]', '100');
    assert.match(await text(page, '[data-alert-ticket-summary]'), /^Limit order, route PAPER\. Order value \$250\.00$/);
    await shot(page, 't662-2-ticket-desktop.png');

    // The price is read when the ticket opens and on Refresh, never on a timer.
    const priceReads = () => tz.requests.length; // (Polygon is inside the Next server; TradeZero is never asked for a price)
    const before = priceReads();
    await sleep(2500);
    assert.equal(priceReads(), before, 'an open ticket left alone asks for nothing');

    await click(page, '[data-alert-ticket-review-btn]');
    await waitState(page, 'review');
    assert.equal(await text(page, '[data-alert-ticket-review-sentence]'), `Buy 100 CNAA at a limit of $2.50, good for the day plus extended hours, route PAPER, paper account ${ACCOUNT}`, 'the desk\'s own review sentence');
    assert.equal(placed().length, 0, 'nothing is sent before Place order');
    await shot(page, 't662-3-review-desktop.png');

    // A double click on Place order sends one order.
    await page.evaluate((sel) => { const b = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility()).querySelector('[data-alert-ticket-place]'); b.click(); b.click(); }, TICKET);
    await waitState(page, 'placed');
    assert.equal(await inTicket(page, (el) => el.querySelector('[data-alert-ticket-status]').dataset.alertTicketStatus), 'accepted');
    assert.equal(await text(page, '[data-alert-ticket-status-headline]'), 'Accepted by TradeZero. Working, not filled yet.', 'accepted is never called filled');
    assert.equal(await text(page, '[data-alert-ticket-tz-status]'), 'TradeZero status: New.');
    assert.equal(placed().length, 1, 'a double click sent exactly one order');
    const sent = placed()[0].order;
    assert.deepEqual([sent.symbol, sent.side, sent.openClose, sent.orderType, sent.orderQuantity, sent.limitPrice, sent.timeInForce, sent.route], ['CNAA', 'Buy', 'Open', 'Limit', 100, 2.5, 'Day_Plus', 'PAPER']);
    assert.equal(await inTicket(page, (el) => el.querySelector('[data-alert-ticket-desk-link]').getAttribute('href')), '/chat?page=trading-desk', 'a link to the Trading Desk');
    await shot(page, 't662-4-accepted-desktop.png');

    // TradeZero fills it: the ticket says so only now.
    Object.assign(tz.orders.get(sent.clientOrderId), { orderStatus: 'Filled', executed: 100, leavesQuantity: 0, priceAvg: 2.5 });
    await page.waitForFunction((sel) => [...document.querySelectorAll(sel)].find((e) => e.checkVisibility())?.querySelector('[data-alert-ticket-status]')?.dataset.alertTicketStatus === 'filled', { timeout: 30000 * scale }, TICKET);
    assert.equal(await text(page, '[data-alert-ticket-status-headline]'), 'Filled at $2.50');
    assert.equal(placed().length, 1, 'following the status sent nothing');
    const log = await sql(`select action, symbol, side, quantity, result_status from chat_tradezero_order_log where user_id = $1 order by id`, [BOB]);
    assert.deepEqual(log.map((r) => [r.action, r.symbol, r.side, Number(r.quantity), r.result_status]), [['place', 'CNAA', 'Buy', 100, 'New']], 'the desk\'s own order log has the one order, with the status TradeZero first answered');
    await shot(page, 't662-5-filled-desktop.png');

    // 2. A Short that TradeZero rejects: its reason, word for word.
    tz.mode = 'reject';
    await click(page, '[data-alert-ticket-new]');
    await waitState(page, 'form');
    assert.equal(await value(page, '[data-alert-ticket-shares]'), '', 'a new order starts with blank shares again');
    await click(page, '[data-alert-ticket-side="short"]');
    assert.equal(await text(page, '[data-alert-ticket-price="now"]'), 'Price now$2.60', 'for a short the price now is the bid side');
    assert.match(await text(page, '[data-alert-ticket-short-note]'), /locates are on the Trading Desk/);
    await type(page, '[data-alert-ticket-shares]', '50');
    await click(page, '[data-alert-ticket-price="now"]');
    await click(page, '[data-alert-ticket-review-btn]');
    await waitState(page, 'review');
    assert.equal(await text(page, '[data-alert-ticket-review-sentence]'), `Short 50 CNAA at a limit of $2.60, good for the day plus extended hours, route PAPER, paper account ${ACCOUNT}`);
    await click(page, '[data-alert-ticket-place]');
    await waitState(page, 'placed');
    assert.equal(await inTicket(page, (el) => el.querySelector('[data-alert-ticket-status]').dataset.alertTicketStatus), 'rejected');
    assert.equal(await text(page, '[data-alert-ticket-status-headline]'), 'Rejected: No shares available to short. A locate is required.', 'TradeZero\'s own reason');
    assert.equal(placed().length, 2);
    assert.deepEqual([placed()[1].order.side, placed()[1].order.openClose], ['Sell', 'Open'], 'a short is sent as the desk sends it');
    await shot(page, 't662-6-rejected-desktop.png');
    await context.close();
  }

  // 3. A phone.
  {
    tz.mode = 'accept';
    const { context, page } = await open(phone, { email: 'bob@example.test', theme: 'dark' });
    await openRoom(page);
    await openTicket(page);
    assert.equal(await state(page), 'form');
    await click(page, '[data-alert-ticket-side="buy"]');
    await click(page, '[data-alert-ticket-price="alert"]');
    await sleep(300);
    const fit = await page.evaluate((sel) => { const el = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility()); const box = el.getBoundingClientRect(); return { left: box.left, right: box.right, inner: el.scrollWidth - el.clientWidth }; }, TICKET);
    assert(await noSideScroll(page), 'no sideways scroll on a phone');
    assert(fit.left >= 0 && fit.right <= phone.width && fit.inner <= 1, `the ticket is inside the screen ${JSON.stringify(fit)}`);
    await page.evaluate((sel) => [...document.querySelectorAll(sel)].find((e) => e.checkVisibility()).scrollIntoView({ block: 'center' }), TICKET);
    await shot(page, 't662-7-ticket-phone.png');
    assert.equal(placed().length, 2, 'looking at the ticket on a phone sent nothing');
    await context.close();
  }

  // 4. An unknown result: the message, one order, and no way to send again.
  {
    tz.mode = 'unknown';
    const { context, page } = await open(desktop, { email: 'bob@example.test' });
    await openRoom(page);
    await openTicket(page);
    await click(page, '[data-alert-ticket-side="buy"]');
    await type(page, '[data-alert-ticket-shares]', '10');
    await click(page, '[data-alert-ticket-price="alert"]');
    await click(page, '[data-alert-ticket-review-btn]');
    await waitState(page, 'review');
    await page.evaluate((sel) => { const b = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility()).querySelector('[data-alert-ticket-place]'); b.click(); b.click(); }, TICKET);
    await waitState(page, 'unconfirmed', 60000);
    assert.match(await text(page, '[data-alert-ticket-unconfirmed]'), /^We could not confirm this order\. Check the Trading Desk before trying again\./);
    assert.equal(placed().length, 3, 'exactly one order was sent for the unknown result');
    assert.equal(await inTicket(page, (el) => !!el.querySelector('[data-alert-ticket-place], [data-alert-ticket-review-btn], [data-alert-ticket-new]')), false, 'no way to send again from the ticket');
    assert.equal(await inTicket(page, (el) => el.querySelector('[data-alert-ticket-desk-link]').getAttribute('href')), '/chat?page=trading-desk');
    await shot(page, 't662-8-unconfirmed-desktop.png');
    await sleep(12000);
    assert.equal(placed().length, 3, 'waiting sends nothing more: no retry');
    // After a reload the server still holds it, and the order route refuses another order.
    await openRoom(page);
    await openTicket(page);
    assert.equal(await state(page), 'unconfirmed', 'still unconfirmed after a reload');
    const again = await page.evaluate(async () => {
      const desk = await (await fetch('/api/chat/trading-desk', { cache: 'no-store' })).json();
      const r = await fetch('/api/trading-desk/tradezero/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId: desk.tradezero.accountId, generation: desk.tradezero.generation, order: { securityType: 'Stock', symbol: 'CNAA', side: 'Buy', openClose: 'Open', orderType: 'Limit', orderQuantity: 10, timeInForce: 'Day', limitPrice: 2.5, route: 'PAPER' } }) });
      return [r.status, (await r.json()).error];
    });
    assert.deepEqual(again, [409, 'unconfirmed_order'], 'the order route refuses a new order while one is unconfirmed');
    assert.equal(placed().length, 3, 'still exactly one order for the unknown result');
    await context.close();
  }

  // 5. Mallory: no connection, then one that needs renewing.
  {
    const { context, page } = await open(desktop, { email: 'mallory@example.test' });
    await openRoom(page);
    const LINK = `${CARD} [data-alert-trade-connect]`;
    await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), {}, LINK);
    const link = () => page.evaluate((s) => { const a = [...document.querySelectorAll(s)].find((e) => e.checkVisibility()); return [a.textContent.trim(), a.getAttribute('href'), a.dataset.alertTradeConnect]; }, LINK);
    assert.deepEqual(await link(), ['Connect TradeZero to trade from alerts', '/api/trading-desk/tradezero/connect?env=paper', 'connect']);
    assert.equal(await visible(page, BUTTON), false, 'no Trade button without a connection');
    assert.equal(await visible(page, `${CARD} [role="alert"]`), false, 'and no error');
    await shot(page, 't662-9-connect-desktop.png');
    await connect(MALLORY, 'reconnect');
    await openRoom(page);
    await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), {}, LINK);
    assert.deepEqual(await link(), ['Reconnect TradeZero to trade from alerts', '/api/trading-desk/tradezero/connect?env=paper', 'reconnect']);
    assert.equal(await visible(page, BUTTON), false);
    await context.close();
  }

  // 6. A $1 club member: the upgrade line, and the order route refuses them.
  {
    const before = tz.requests.length;
    const { context, page } = await open(desktop, { token: clubToken });
    await openRoom(page);
    const LINE = `${CARD} [data-alert-trade-upgrade]`;
    await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility()), {}, LINE);
    assert.equal(await page.evaluate((s) => [...document.querySelectorAll(s)].find((e) => e.checkVisibility()).textContent.trim(), LINE), 'Upgrade to trade this directly from the alert.');
    assert.equal(await page.evaluate((s) => [...document.querySelectorAll(s)].find((e) => e.checkVisibility()).querySelector('a')?.getAttribute('href') ?? null, LINE), '/chat/upgrade', 'linked to the upgrade page');
    assert.equal(await visible(page, BUTTON), false, 'no Trade button for the $1 club');
    assert.equal(await visible(page, `${CARD} [data-alert-trade-connect]`), false, 'and no Connect link');
    await shot(page, 't662-10-upgrade-desktop.png');
    // Even with a stored connection (say, from before a downgrade), the server refuses them.
    await connect(CLUB);
    const tries = await page.evaluate(async (message) => {
      const order = await fetch('/api/trading-desk/tradezero/order', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ accountId: 'TZP-662', generation: '00000000-0000-4000-8000-000000000000', order: { securityType: 'Stock', symbol: 'CNAA', side: 'Buy', openClose: 'Open', orderType: 'Limit', orderQuantity: 1, timeInForce: 'Day', limitPrice: 2.5, route: 'PAPER' } }) });
      const status = await fetch(`/api/trading-desk/tradezero/alert?message=${message}`, { cache: 'no-store' });
      const desk = await fetch('/api/chat/trading-desk', { cache: 'no-store' });
      return { order: order.status, status: await status.json(), desk: desk.status };
    }, MESSAGE);
    assert.deepEqual(tries, { order: 404, status: { state: 'upgrade', upgradeHref: '/chat/upgrade' }, desk: 404 }, 'the order route refuses a $1 club member, and they get no prices');
    assert.equal(tz.requests.length, before, 'nothing reached TradeZero for the $1 club member');
    await context.close();
  }

  assert.equal(placed().length, 3, 'three orders in all: accepted, rejected, unknown');
  assert.deepEqual(errors, [], errors.join('\n'));
  console.log('chat-club-trade browser test passed');
} finally {
  await browser.close();
  fake.close();
}
