// Browser test for the Trading Desk Locates panel (fixture: none).
// Bundles the real TradingDesk + LocatesPanel + CSS module inside <React.StrictMode> and mocks
// all /api/chat/trading-desk and /api/trading-desk/tradezero/** calls via Puppeteer request
// interception (zero real network calls, zero fixed sleeps).
//
// Usage: node scripts/tests/chat-trading-desk-locates-browser.mjs
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';

const root = new URL('../../', import.meta.url).pathname;
const dir = join(root, 'node_modules', '.cache', `trading-desk-locates-test-${process.pid}`);
await mkdir(dir, { recursive: true });

await build({
  stdin: {
    contents: `
      import React from 'react';
      import { createRoot } from 'react-dom/client';
      import TradingDesk from './components/chat/tradingDesk/TradingDesk';
      createRoot(document.getElementById('root')).render(
        <React.StrictMode>
          <div data-theme="dark" style={{ minHeight: '100vh', background: '#0e1116', color: '#e6edf3' }}>
            <TradingDesk />
          </div>
        </React.StrictMode>
      );
    `,
    resolveDir: root,
    loader: 'tsx',
  },
  bundle: true,
  platform: 'browser',
  format: 'esm',
  target: 'es2022',
  jsx: 'automatic',
  outdir: dir,
  entryNames: 'bundle',
  alias: { '@': root },
  loader: { '.module.css': 'local-css' },
  define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
});

const THEME_CSS = `
  *{box-sizing:border-box}
  body{margin:0;background:#0e1116;color:#e6edf3;font-family:system-ui,sans-serif}
  [data-theme="dark"]{
    --chat-bg:#0e1116;
    --chat-panel:#161b22;
    --chat-panel-raised:#1c2128;
    --chat-line:#30363d;
    --chat-text:#e6edf3;
    --chat-muted:#8b949e;
    --chat-dim:#6e7681;
    --chat-palm:#2ea043;
    --chat-palm-soft:rgba(46,160,67,0.08);
    --chat-success:#3fb950;
    --chat-error:#f85149;
    --chat-draft:#f0b45a;
    --chat-font-ui:system-ui,sans-serif;
  }
`;

const server = createServer(async (req, res) => {
  const url = new URL(req.url, 'http://x');
  if (url.pathname === '/') {
    res.writeHead(200, { 'Content-Type': 'text/html' });
    return res.end(
      `<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>${THEME_CSS}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>`,
    );
  }
  if (url.pathname === '/bundle.js' || url.pathname === '/bundle.css') {
    res.writeHead(200, { 'Content-Type': url.pathname.endsWith('css') ? 'text/css' : 'text/javascript' });
    return res.end(await readFile(join(dir, url.pathname.slice(1))));
  }
  res.writeHead(404);
  res.end();
});

await new Promise((r) => server.listen(0, '127.0.0.1', r));
const base = `http://127.0.0.1:${server.address().port}`;

function deferred() {
  let resolve;
  let reject;
  const promise = new Promise((res, rej) => {
    resolve = res;
    reject = rej;
  });
  return { promise, resolve, reject };
}

function makeDeskPayload({
  accountType = 'Live',
  canLocate = true,
  accountId = 'TZ-LIVE-1',
  generation = 'gen-live-1',
} = {}) {
  const nowIso = new Date().toISOString();
  return {
    desk: {
      sample: false,
      accountType,
      updatedAt: nowIso,
      source: 'TradeZero',
      automation: 'off',
      staleAfterMs: 30000,
      feedErrors: [],
      account: {
        equity: 50000,
        buyingPower: 200000,
        dayPnl: 120,
        dayRealized: 120,
        dayUnrealized: 0,
        openPnl: 0,
        exposure: { gross: 0, long: 0, short: 0 },
      },
      positions: [],
      totals: { count: 0, openPnl: 0, openPnlPct: 0, dayPnl: 0, exposure: 0 },
      orders: [],
      doneOrders: [],
      activity: [],
    },
    serverNow: nowIso,
    tradezero: {
      configured: true,
      connected: true,
      status: 'connected',
      env: accountType === 'Paper' ? 'paper' : 'live',
      accountId,
      generation,
      accounts: [{ accountId, accountType, accountStatus: 'Active' }],
      source: 'tradezero',
      canLocate,
    },
    unconfirmedOrder: null,
  };
}

let browser;
try {
  browser = await puppeteer.launch({
    executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
    args: ['--no-sandbox'],
  });
  const p = await browser.newPage();
  const pageErrors = [];
  p.on('pageerror', (e) => {
    pageErrors.push(e.message);
    console.error('pageerror:', e.message);
  });
  await p.setViewport({ width: 1440, height: 1000 });
  await p.setRequestInterception(true);

  const state = {
    desk: makeDeskPayload(),
    routes: [{ routeName: 'SMART', orderTypes: ['Market', 'Limit'], securityTypes: ['Stock'], timesInForce: ['Day', 'Day_Plus'] }],
    inventory: [],
    totalLocateCosts: null,
    quoteHandler: async () => ({ status: 200, body: { ok: true, kind: 'etb', symbol: 'AAPL' } }),
    offersHandler: async () => ({
      status: 200,
      body: {
        ok: true,
        quoteReqId: 'rbl-0',
        symbol: 'SYM',
        quantity: 100,
        state: 'pending',
        keepPolling: false,
        hasPendingSibling: false,
        offers: [],
      },
    }),
    acceptHandler: async () => ({ status: 200, body: { ok: true, status: 'accepted' } }),
    cancelHandler: async () => ({ status: 200, body: { ok: true, status: 'canceled', quoteReqId: 'rbl-0', offers: [] } }),
    allRequests: [],
    pageRequests: [],
  };

  p.on('request', async (req) => {
    const url = new URL(req.url());
    if (url.origin !== base) {
      return req.abort();
    }
    if (!url.pathname.startsWith('/api/')) {
      return req.continue();
    }

    const method = req.method();
    const rawBody = req.postData();
    const parsedBody = rawBody ? JSON.parse(rawBody) : null;
    const entry = { path: url.pathname, method, body: parsedBody, at: Date.now() };
    state.allRequests.push(entry);
    state.pageRequests.push(entry);

    const replyJson = (status, body) =>
      req.respond({
        status,
        contentType: 'application/json',
        body: JSON.stringify(body),
      });

    if (url.pathname === '/api/chat/trading-desk') {
      return replyJson(200, state.desk);
    }
    if (url.pathname === '/api/trading-desk/tradezero/routes') {
      return replyJson(200, { ok: true, routes: state.routes });
    }
    if (url.pathname === '/api/trading-desk/tradezero/locates/inventory') {
      return replyJson(200, { ok: true, inventory: state.inventory, totalLocateCosts: state.totalLocateCosts });
    }
    if (url.pathname === '/api/trading-desk/tradezero/locates/quote') {
      const out = await state.quoteHandler(parsedBody);
      return replyJson(out.status ?? 200, out.body);
    }
    if (url.pathname === '/api/trading-desk/tradezero/locates/offers') {
      const out = await state.offersHandler(parsedBody);
      return replyJson(out.status ?? 200, out.body);
    }
    if (url.pathname === '/api/trading-desk/tradezero/locates/accept') {
      const out = await state.acceptHandler(parsedBody);
      return replyJson(out.status ?? 200, out.body);
    }
    if (url.pathname === '/api/trading-desk/tradezero/locates/cancel') {
      const out = await state.cancelHandler(parsedBody);
      return replyJson(out.status ?? 200, out.body);
    }
    return replyJson(404, { error: 'unmocked_route' });
  });

  const openFresh = async () => {
    state.pageRequests.length = 0;
    await p.goto(base + '/', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-trading-desk][data-desk-state="ready"]', { timeout: 15000 });
  };

  const triggerDeskRefresh = async () => {
    const beforeCount = state.allRequests.filter((r) => r.path === '/api/chat/trading-desk').length;
    await p.evaluate(() => {
      document.dispatchEvent(new Event('visibilitychange'));
    });
    const deadline = Date.now() + 5000;
    while (state.allRequests.filter((r) => r.path === '/api/chat/trading-desk').length === beforeCount) {
      if (Date.now() > deadline) throw new Error('Timed out waiting for desk refresh request');
      await new Promise((r) => setImmediate(r));
    }
  };

  const setInput = async (selector, value) => {
    await p.click(selector, { clickCount: 3 });
    await p.keyboard.press('Backspace');
    await p.type(selector, value);
  };

  const getBox = (selector) =>
    p.$eval(selector, (el) => {
      const r = el.getBoundingClientRect();
      return { x: r.x, y: r.y, width: r.width, height: r.height };
    });

  const assertBoxUnchanged = (before, after, label) => {
    assert.ok(Math.abs(after.x - before.x) <= 0.5, `${label} x shifted: ${before.x} -> ${after.x}`);
    assert.ok(Math.abs(after.y - before.y) <= 0.5, `${label} y shifted: ${before.y} -> ${after.y}`);
    assert.ok(Math.abs(after.width - before.width) <= 0.5, `${label} width shifted: ${before.width} -> ${after.width}`);
    assert.ok(Math.abs(after.height - before.height) <= 0.5, `${label} height shifted: ${before.height} -> ${after.height}`);
  };

  // 1. Paper account -> live-only line, no form, no inventory call, no ticket locate link.
  state.desk = makeDeskPayload({ accountType: 'Paper', canLocate: true, accountId: 'TZ-PAPER-1', generation: 'gen-paper-1' });
  await openFresh();
  await p.waitForSelector('[data-desk-locates]');
  assert.equal(
    await p.$eval('[data-locates-live-only]', (el) => el.textContent.trim()),
    'Locates work only on a live TradeZero account.',
  );
  assert.equal(await p.$('[data-locates-symbol]'), null, 'Paper account shows no symbol input');
  assert.equal(await p.$('[data-locates-quote]'), null, 'Paper account shows no Get quote button');
  await p.click('[data-action="short"]');
  assert.equal(await p.$('[data-ticket-locate-link]'), null, 'Paper account shows no Need a locate link');
  assert.equal(
    state.pageRequests.filter((r) => r.path.includes('/locates/inventory')).length,
    0,
    'Paper account does not fetch locate inventory',
  );

  // 2. canLocate false -> no Locates panel at all and no ticket locate link.
  state.desk = makeDeskPayload({ accountType: 'Live', canLocate: false, accountId: 'TZ-LIVE-1', generation: 'gen-live-1' });
  await openFresh();
  assert.equal(await p.$('[data-desk-locates]'), null, 'canLocate false hides the Locates panel');
  await p.click('[data-action="short"]');
  assert.equal(await p.$('[data-ticket-locate-link]'), null, 'canLocate false hides Need a locate link');

  // 3. Easy-to-borrow reply (+ Need a locate? prefill from OrderTicket).
  state.desk = makeDeskPayload({ accountType: 'Live', canLocate: true, accountId: 'TZ-LIVE-1', generation: 'gen-live-1' });
  state.inventory = [];
  state.totalLocateCosts = null;
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'etb', symbol: body.symbol },
  });
  await openFresh();
  await p.waitForSelector('[data-locates-quote]');
  await p.click('[data-action="short"]');
  await setInput('[data-ticket-symbol]', 'aapl');
  await setInput('[data-ticket-shares]', '150');
  await p.waitForSelector('[data-ticket-locate-link]');
  await p.click('[data-ticket-locate-link]');
  await p.waitForFunction(() => document.querySelector('[data-locates-symbol]')?.value === 'AAPL', { timeout: 5000 });
  assert.equal(await p.$eval('[data-locates-symbol]', (el) => el.value), 'AAPL', 'Need a locate prefills symbol');
  assert.equal(await p.$eval('[data-locates-shares]', (el) => el.value), '200', 'Need a locate rounds shares up to next 100');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-etb]');
  assert.equal(
    await p.$eval('[data-locates-etb]', (el) => el.textContent.trim()),
    'AAPL is easy to borrow. No locate needed.',
  );

  // 4. Quote -> pending -> one Offered row -> Accept -> Confirm -> accepted; inventory shows row.
  let poll4Count = 0;
  state.inventory = [];
  state.totalLocateCosts = null;
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q4', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => {
    poll4Count += 1;
    if (poll4Count === 1) {
      return {
        status: 200,
        body: {
          ok: true,
          quoteReqId: 'rbl-q4',
          symbol: 'SYM',
          quantity: 300,
          state: 'pending',
          keepPolling: true,
          hasPendingSibling: false,
          offers: [],
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        quoteReqId: 'rbl-q4',
        symbol: 'SYM',
        quantity: 300,
        state: 'offered',
        keepPolling: true,
        hasPendingSibling: false,
        offers: [
          {
            id: 'rbl-q4',
            kind: 'Locate',
            rawLocateType: 2,
            status: 'offered',
            rawStatus: 65,
            pricePerShare: 0.04,
            totalCost: 12,
            quantity: 300,
            text: null,
          },
        ],
      },
    };
  };
  state.acceptHandler = async () => {
    state.inventory = [
      {
        symbol: 'SYM',
        available: 300,
        sold: 0,
        toBeSold: 0,
        unavailable: 0,
        locateType: 'Locate',
        rawLocateType: 2,
      },
    ];
    state.totalLocateCosts = 12;
    return {
      status: 200,
      body: {
        ok: true,
        status: 'accepted',
        quoteReqId: 'rbl-q4',
        acceptId: 'rbl-q4',
        offer: {
          id: 'rbl-q4',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'filled',
          rawStatus: 50,
          pricePerShare: 0.04,
          totalCost: 12,
          quantity: 300,
          text: null,
        },
      },
    };
  };
  await setInput('[data-locates-symbol]', 'SYM');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q4"]', { timeout: 6000 });
  assert.ok(poll4Count >= 2, 'polled through pending to offered');
  await p.click('[data-locates-accept="rbl-q4"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q4"]');
  assert.match(
    await p.$eval('[data-locates-offer="rbl-q4"]', (el) => el.textContent),
    /Accept 300 SYM for \$12\.00\?/,
  );
  await p.click('[data-locates-accept-confirm="rbl-q4"]');
  await p.waitForSelector('[data-locates-accepted]');
  assert.equal(
    await p.$eval('[data-locates-accepted]', (el) => el.textContent.trim()),
    'Locate accepted: 300 SYM.',
  );
  await p.waitForSelector('[data-locates-inventory-row="SYM"]');
  assert.match(await p.$eval('[data-locates-inventory-row="SYM"]', (el) => el.textContent), /SYM.*300/);
  assert.match(await p.$eval('[data-locates-total-costs]', (el) => el.textContent), /Locate costs today:\s*\$12\.00/);
  // Confirmed locate pre-fills the order ticket (symbol, 100 shares, Short active, replacement notice) without placing an order.
  await p.waitForFunction(() => document.querySelector('[data-ticket-symbol]')?.value === 'SYM', { timeout: 5000 });
  assert.equal(await p.$eval('[data-ticket-shares]', (el) => el.value), '100', 'confirmed locate sets ticket shares to 100');
  assert.equal(
    await p.$eval('[data-action="short"]', (el) => el.getAttribute('data-active')),
    'true',
    'confirmed locate activates Short',
  );
  await p.waitForSelector('[data-ticket-locate-notice]');
  assert.equal(
    await p.$eval('[data-ticket-locate-notice]', (el) => el.textContent.trim()),
    'Filled in from your SYM locate.',
  );
  assert.equal(
    state.allRequests.filter((r) => r.path.startsWith('/api/trading-desk/tradezero/order')).length,
    0,
    'confirmed locate never sends an order request',
  );

  // 5. Two-offer case:
  //    (a) hold second offers reply behind a deferred promise released ONLY after measuring row 1's box.
  //    (b) verify row 1's Accept button does not move when row 2 arrives.
  //    (c) verify row 2's Accept button does not move when row 1's inline confirmation opens.
  let poll5Count = 0;
  const secondPollGate = deferred();
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q5', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => {
    poll5Count += 1;
    const baseRow = {
      id: 'rbl-q5',
      kind: 'Locate',
      rawLocateType: 2,
      status: 'offered',
      rawStatus: 65,
      pricePerShare: 0.04,
      totalCost: 12,
      quantity: 300,
      text: null,
    };
    const suRow = {
      id: 'rbl-q5.SU',
      kind: 'SingleUse',
      rawLocateType: 4,
      status: 'offered',
      rawStatus: 65,
      pricePerShare: 0.025,
      totalCost: 7.5,
      quantity: 300,
      text: null,
    };
    if (poll5Count === 1) {
      return {
        status: 200,
        body: {
          ok: true,
          quoteReqId: 'rbl-q5',
          symbol: 'DUAL',
          quantity: 300,
          state: 'offered',
          keepPolling: true,
          hasPendingSibling: true,
          offers: [baseRow],
        },
      };
    }
    await secondPollGate.promise;
    return {
      status: 200,
      body: {
        ok: true,
        quoteReqId: 'rbl-q5',
        symbol: 'DUAL',
        quantity: 300,
        state: 'offered',
        keepPolling: false,
        hasPendingSibling: false,
        offers: [suRow, baseRow],
      },
    };
  };
  await setInput('[data-locates-symbol]', 'DUAL');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q5"]', { timeout: 6000 });
  await p.waitForSelector('[data-locates-pending-sibling]');
  const row1BoxBefore = await getBox('[data-locates-accept="rbl-q5"]');
  secondPollGate.resolve();
  await p.waitForSelector('[data-locates-offer="rbl-q5.SU"]', { timeout: 6000 });
  const row1BoxAfter = await getBox('[data-locates-accept="rbl-q5"]');
  assertBoxUnchanged(row1BoxBefore, row1BoxAfter, 'Row 1 Accept button (on row 2 arrival)');

  const row2BoxBeforeConfirm = await getBox('[data-locates-accept="rbl-q5.SU"]');
  await p.click('[data-locates-accept="rbl-q5"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q5"]');
  const row2BoxAfterConfirm = await getBox('[data-locates-accept="rbl-q5.SU"]');
  assertBoxUnchanged(row2BoxBeforeConfirm, row2BoxAfterConfirm, 'Row 2 Accept button (on row 1 confirm open)');
  // Escape closes confirmation when not in flight.
  await p.keyboard.press('Escape');
  await p.waitForFunction(() => document.querySelector('[data-locates-accept-confirm="rbl-q5"]') === null);

  // 6. TradeZero refusal: verbatim message + <b>x</b> as literal text, AND offer row text with <b>x</b> as literal text.
  state.quoteHandler = async () => ({
    status: 400,
    body: {
      ok: false,
      outcome: 'rejected',
      error: 'tradezero_rejected',
      message: 'TradeZero refused: <b>x</b> unavailable',
    },
  });
  await setInput('[data-locates-symbol]', 'NOPE');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-error][data-locates-outcome="rejected"]');
  assert.equal(
    await p.$eval('[data-locates-error]', (el) => el.textContent.trim()),
    'TradeZero refused: <b>x</b> unavailable',
  );
  assert.equal(await p.$('[data-locates-error] b'), null, '<b>x</b> in error must not be parsed as HTML');

  // Offer row `text` containing <b>x</b> renders literally under the row.
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q6r', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q6r',
      symbol: 'REJR',
      quantity: 200,
      state: 'rejected',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q6r',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'rejected',
          rawStatus: 56,
          pricePerShare: null,
          totalCost: null,
          quantity: 200,
          text: 'Desk says <b>x</b> restricted',
        },
      ],
    },
  });
  await setInput('[data-locates-symbol]', 'REJR');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-reason]');
  assert.equal(
    await p.$eval('[data-locates-reason]', (el) => el.textContent.trim()),
    'Desk says <b>x</b> restricted',
  );
  assert.equal(await p.$('[data-locates-reason] b'), null, '<b>x</b> in offer text must not be parsed as HTML');

  // 7. Double click on Confirm sends one request + Escape is ignored while accept is in flight.
  const accept7Arrived = deferred();
  const accept7Gate = deferred();
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q7', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q7',
      symbol: 'DBL',
      quantity: 300,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q7',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.05,
          totalCost: 15,
          quantity: 300,
          text: null,
        },
      ],
    },
  });
  state.acceptHandler = async () => {
    accept7Arrived.resolve();
    await accept7Gate.promise;
    return {
      status: 200,
      body: {
        ok: true,
        status: 'accepted',
        quoteReqId: 'rbl-q7',
        acceptId: 'rbl-q7',
        offer: {
          id: 'rbl-q7',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'filled',
          rawStatus: 50,
          pricePerShare: 0.05,
          totalCost: 15,
          quantity: 300,
          text: null,
        },
      },
    };
  };
  await setInput('[data-locates-symbol]', 'DBL');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q7"]');
  await p.click('[data-locates-accept="rbl-q7"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q7"]');
  await p.evaluate(() => {
    const btn = document.querySelector('[data-locates-accept-confirm="rbl-q7"]');
    btn.click();
    btn.click();
  });
  await accept7Arrived.promise;
  // Escape while accept is in flight must be ignored (confirm UI remains mounted & disabled).
  await p.keyboard.press('Escape');
  assert.ok(await p.$('[data-locates-accept-confirm="rbl-q7"]'), 'Escape ignored while accept is in flight');
  accept7Gate.resolve();
  await p.waitForSelector('[data-locates-accepted]');

  // 8. Price changed reply updates the row, shows server message, removes Accept from ALL rows of
  //    that quote (including .SU sibling), and never sends a second accept request.
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q8', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q8',
      symbol: 'PRC',
      quantity: 300,
      state: 'offered',
      keepPolling: true,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q8',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.04,
          totalCost: 12,
          quantity: 300,
          text: null,
        },
        {
          id: 'rbl-q8.SU',
          kind: 'SingleUse',
          rawLocateType: 4,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.03,
          totalCost: 9,
          quantity: 300,
          text: null,
        },
      ],
    },
  });
  state.acceptHandler = async () => ({
    status: 409,
    body: {
      ok: false,
      outcome: 'not_sent',
      error: 'price_changed',
      priceChanged: true,
      pricePerShare: 0.06,
      message: 'Offer price changed since you reviewed it. Request a new quote.',
    },
  });
  await setInput('[data-locates-symbol]', 'PRC');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q8"]');
  await p.waitForSelector('[data-locates-accept="rbl-q8.SU"]');
  await p.click('[data-locates-accept="rbl-q8"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q8"]');
  await p.click('[data-locates-accept-confirm="rbl-q8"]');
  await p.waitForSelector('[data-locates-error]');
  assert.equal(
    await p.$eval('[data-locates-error]', (el) => el.textContent.trim()),
    'Offer price changed since you reviewed it. Request a new quote.',
  );
  assert.equal(await p.$('[data-locates-accept-confirm]'), null, 'confirmation closed on priceChanged');
  assert.equal(await p.$('[data-locates-accept="rbl-q8"]'), null, 'Accept removed on base row after priceChanged');
  assert.equal(await p.$('[data-locates-accept="rbl-q8.SU"]'), null, 'Accept removed on .SU sibling after priceChanged');
  assert.notEqual(await p.$eval('[data-ticket-symbol]', (el) => el.value), 'PRC', 'an accept that failed fills nothing into the order ticket');
  const updatedRowText = await p.$eval('[data-locates-offer="rbl-q8"]', (el) => el.textContent);
  assert.match(updatedRowText, /\$0\.06/, 'row displays updated per-share price');
  assert.match(updatedRowText, /\$18\.00/, 'row displays updated total cost');

  // 9. 429 backoff: first offers poll gets 429, waits ~3 s, continues and receives Offered row.
  const poll9Times = [];
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q9', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => {
    poll9Times.push(Date.now());
    if (poll9Times.length === 1) {
      return { status: 429, body: { ok: false, rateLimited: true, message: 'Slow down' } };
    }
    return {
      status: 200,
      body: {
        ok: true,
        quoteReqId: 'rbl-q9',
        symbol: 'RLM',
        quantity: 300,
        state: 'offered',
        keepPolling: false,
        hasPendingSibling: false,
        offers: [
          {
            id: 'rbl-q9',
            kind: 'Locate',
            rawLocateType: 2,
            status: 'offered',
            rawStatus: 65,
            pricePerShare: 0.04,
            totalCost: 12,
            quantity: 300,
            text: null,
          },
        ],
      },
    };
  };
  await setInput('[data-locates-symbol]', 'RLM');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q9"]', { timeout: 8000 });
  assert.equal(poll9Times.length, 2, 'polled once on 429 then succeeded on second poll');
  assert.ok(
    poll9Times[1] - poll9Times[0] >= 2500,
    `429 backoff should wait ~3 s (observed ${poll9Times[1] - poll9Times[0]} ms)`,
  );

  // 10. Lifted warning survives a desk refresh that turns canLocate false mid-accept (accept never aborted).
  const accept10Arrived = deferred();
  const accept10Gate = deferred();
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q10', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q10',
      symbol: 'UNC',
      quantity: 300,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q10',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.04,
          totalCost: 12,
          quantity: 300,
          text: null,
        },
      ],
    },
  });
  state.acceptHandler = async () => {
    accept10Arrived.resolve();
    await accept10Gate.promise;
    return {
      status: 401,
      body: {
        ok: false,
        outcome: 'not_confirmed',
        error: 'reconnect_required',
        reconnect: true,
        message: 'We could not confirm this locate. Check your TradeZero account before you quote again.',
      },
    };
  };
  await setInput('[data-locates-symbol]', 'UNC');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q10"]');
  await p.click('[data-locates-accept="rbl-q10"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q10"]');
  await p.click('[data-locates-accept-confirm="rbl-q10"]');
  await accept10Arrived.promise;

  // Turn canLocate false mid-accept so LocatesPanel unmounts before accept resolves.
  state.desk = makeDeskPayload({ accountType: 'Live', canLocate: false, accountId: 'TZ-LIVE-1', generation: 'gen-live-1' });
  await triggerDeskRefresh();
  await p.waitForFunction(() => document.querySelector('[data-desk-locates]') === null, { timeout: 5000 });

  accept10Gate.resolve();
  await p.waitForSelector('[data-locates-not-confirmed]', { timeout: 5000 });
  const warnText = await p.$eval('[data-locates-not-confirmed]', (el) => el.textContent);
  assert.match(warnText, /We could not confirm this locate\./);
  assert.match(warnText, /Reconnect TradeZero above\./);
  assert.notEqual(await p.$eval('[data-ticket-symbol]', (el) => el.value), 'UNC', 'an accept that could not be confirmed fills nothing into the order ticket');

  // Another desk refresh + remounting LocatesPanel does NOT clear the lifted warning.
  state.desk = makeDeskPayload({ accountType: 'Live', canLocate: true, accountId: 'TZ-LIVE-1', generation: 'gen-live-2' });
  await triggerDeskRefresh();
  await p.waitForSelector('[data-desk-locates]', { timeout: 5000 });
  assert.ok(await p.$('[data-locates-not-confirmed]'), 'lifted warning survives generation change & remount');
  // Prefill from scenario 3 was cleared when consumed -> remount starts with empty symbol.
  assert.equal(await p.$eval('[data-locates-symbol]', (el) => el.value), '', 'cleared ticket prefill is not re-applied on remount');
  await p.click('[data-locates-not-confirmed-dismiss]');
  await p.waitForFunction(() => document.querySelector('[data-locates-not-confirmed]') === null);

  // 11. Accept resolving as accepted AFTER the panel unmounted delivers to lifted notice area.
  const accept11Arrived = deferred();
  const accept11Gate = deferred();
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q11', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q11',
      symbol: 'UNM',
      quantity: 300,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q11',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.04,
          totalCost: 12,
          quantity: 300,
          text: null,
        },
      ],
    },
  });
  state.acceptHandler = async () => {
    accept11Arrived.resolve();
    await accept11Gate.promise;
    return {
      status: 200,
      body: {
        ok: true,
        status: 'accepted',
        quoteReqId: 'rbl-q11',
        acceptId: 'rbl-q11',
        offer: {
          id: 'rbl-q11',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'filled',
          rawStatus: 50,
          pricePerShare: 0.04,
          totalCost: 12,
          quantity: 300,
          text: null,
        },
      },
    };
  };
  await setInput('[data-locates-symbol]', 'UNM');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q11"]');
  await p.click('[data-locates-accept="rbl-q11"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q11"]');
  await p.click('[data-locates-accept-confirm="rbl-q11"]');
  await accept11Arrived.promise;

  state.desk = makeDeskPayload({ accountType: 'Live', canLocate: false, accountId: 'TZ-LIVE-1', generation: 'gen-live-2' });
  await triggerDeskRefresh();
  await p.waitForFunction(() => document.querySelector('[data-desk-locates]') === null, { timeout: 5000 });

  accept11Gate.resolve();
  await p.waitForSelector('[data-locates-accepted]', { timeout: 5000 });
  assert.match(await p.$eval('[data-locates-accepted]', (el) => el.textContent), /Locate accepted: 300 UNM\./);
  await p.click('[data-locates-accepted-dismiss]');
  await p.waitForFunction(() => document.querySelector('[data-locates-accepted]') === null);

  // Remount LocatesPanel for Decline scenarios 11b-11e.
  state.desk = makeDeskPayload({ accountType: 'Live', canLocate: true, accountId: 'TZ-LIVE-1', generation: 'gen-live-2' });
  await triggerDeskRefresh();
  await p.waitForSelector('[data-desk-locates]', { timeout: 5000 });

  // A small stand-in for TradeZero behind the mocked routes for the Decline scenarios: it records
  // every cancel and accept that the (mocked) server would pass on, and remembers which quotes were
  // declined so a later Accept is answered the way the real server answers it (409 already_declined,
  // never passed on). The real server + relay + database version of this proof is in
  // lib/__tests__/tradeZeroLocateDeclineStack.test.ts.
  const fakeTz = { cancels: [], accepts: [], declined: new Set() };
  const offerRow = (id, status, rawStatus, extra = {}) => ({
    id,
    kind: 'Locate',
    rawLocateType: 2,
    status,
    rawStatus,
    pricePerShare: 0.04,
    totalCost: 8,
    quantity: 200,
    text: null,
    ...extra,
  });
  const liveOffers = (quoteReqId, symbol, offers) => async () => ({
    status: 200,
    body: { ok: true, quoteReqId, symbol, quantity: 200, state: 'offered', keepPolling: false, hasPendingSibling: false, offers },
  });
  const quoted = (quoteReqId) => async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId, symbol: body.symbol, quantity: body.quantity },
  });
  const pageText = () => p.$eval('[data-desk-locates]', (el) => el.textContent);
  // Optional pictures for review (LOCATES_SHOTS_DIR=...): the Locates panel in the chat's own dark
  // and light colours (values from components/chat/PublicChat.module.css). Off in normal runs.
  const SHOT_PALETTES = {
    dark: '--chat-bg:#07110d;--chat-panel:#0d1914;--chat-panel-raised:#13231b;--chat-line:#284236;--chat-text:#edf5f0;--chat-muted:#8ba297;--chat-dim:#587066;--chat-palm:#65d68a;--chat-palm-soft:rgba(101,214,138,0.12);--chat-success:#38dfaf;--chat-error:#ff6a5e;',
    light: '--chat-bg:#f2f7f3;--chat-panel:#ffffff;--chat-panel-raised:#edf4ef;--chat-line:#cfded4;--chat-text:#13231b;--chat-muted:#55695e;--chat-dim:#a0b1a7;--chat-palm:#1d7142;--chat-palm-soft:rgba(45,151,84,0.13);--chat-success:#087d68;--chat-error:#c73f35;',
  };
  const shots = async (name) => {
    if (!process.env.LOCATES_SHOTS_DIR) return;
    const scroll = await p.evaluate(() => ({ x: window.scrollX, y: window.scrollY }));
    await p.evaluate(() => document.activeElement?.blur());
    for (const [theme, vars] of Object.entries(SHOT_PALETTES)) {
      const tag = await p.addStyleTag({
        content: `[data-theme="dark"]{${vars}background:var(--chat-bg) !important;color:var(--chat-text) !important}body{background:var(--chat-bg)}`,
      });
      await (await p.$('[data-desk-locates]')).screenshot({ path: join(process.env.LOCATES_SHOTS_DIR, `${name}-${theme}.png`) });
      await tag.evaluate((node) => node.remove());
    }
    await p.evaluate(({ x, y }) => window.scrollTo(x, y), scroll);
  };

  // 11b. Decline on a live Reg SHO pair: single Decline button, double click sends one request,
  //      in-flight disables both buttons and shows "Declining...", canceled history shows
  //      "Declined. Nothing was charged." and allows requesting a new quote.
  const cancel11bArrived = deferred();
  const cancel11bGate = deferred();
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q11b', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q11b',
      symbol: 'DCL',
      quantity: 300,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q11b',
          kind: 'PreBorrow',
          rawLocateType: 3,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.05,
          totalCost: 15,
          quantity: 300,
          text: null,
        },
        {
          id: 'rbl-q11b.SU',
          kind: 'SingleUse',
          rawLocateType: 4,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.03,
          totalCost: 9,
          quantity: 300,
          text: null,
        },
      ],
    },
  });
  state.cancelHandler = async (body) => {
    fakeTz.cancels.push(body.quoteReqId);
    cancel11bArrived.resolve();
    await cancel11bGate.promise;
    return {
      status: 200,
      body: {
        ok: true,
        status: 'canceled',
        quoteReqId: 'rbl-q11b',
        offers: [
          {
            id: 'rbl-q11b',
            kind: 'PreBorrow',
            rawLocateType: 3,
            status: 'canceled',
            rawStatus: 52,
            pricePerShare: 0.05,
            totalCost: 15,
            quantity: 300,
            text: 'Quote canceled.',
          },
          {
            id: 'rbl-q11b.SU',
            kind: 'SingleUse',
            rawLocateType: 4,
            status: 'canceled',
            rawStatus: 52,
            pricePerShare: 0.03,
            totalCost: 9,
            quantity: 300,
            text: 'Quote canceled.',
          },
        ],
      },
    };
  };
  await setInput('[data-locates-symbol]', 'DCL');
  await setInput('[data-locates-shares]', '300');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-decline="rbl-q11b"]');
  assert.equal((await p.$$('[data-locates-decline]')).length, 1, 'Reg SHO pair renders one Decline button');
  assert.equal((await p.$$('[data-locates-accept]')).length, 2, 'Reg SHO pair keeps one Accept per row');
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11b"]', (el) => el.textContent.trim()),
    'Decline',
  );
  // Same size as Accept, and reachable by keyboard right after it.
  const accept11bBox = await getBox('[data-locates-accept="rbl-q11b"]');
  const decline11bBox = await getBox('[data-locates-decline="rbl-q11b"]');
  assert.ok(Math.abs(accept11bBox.height - decline11bBox.height) <= 0.5, 'Decline is as tall as Accept');
  assert.ok(decline11bBox.x >= accept11bBox.x + accept11bBox.width, 'Decline sits to the right of Accept');
  await p.focus('[data-locates-accept="rbl-q11b"]');
  await p.keyboard.press('Tab');
  assert.equal(
    await p.evaluate(() => document.activeElement?.getAttribute('data-locates-decline')),
    'rbl-q11b',
    'Tab from Accept lands on Decline',
  );
  await shots('desktop-offer-pair');
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11b"]', (el) => el.getAttribute('aria-label')),
    'Decline this locate offer for DCL',
  );
  await p.evaluate(() => {
    const btn = document.querySelector('[data-locates-decline="rbl-q11b"]');
    btn.click();
    btn.click();
  });
  await cancel11bArrived.promise;
  await p.waitForSelector('[data-locates-declining="rbl-q11b"]');
  assert.equal(
    await p.$eval('[data-locates-declining="rbl-q11b"]', (el) => el.textContent.trim()),
    'Declining...',
  );
  assert.equal(
    await p.$eval('[data-locates-accept="rbl-q11b"]', (el) => el.disabled),
    true,
    'Accept button disabled while declining',
  );
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11b"]', (el) => el.disabled),
    true,
    'Decline button disabled while declining',
  );
  await shots('desktop-declining');
  cancel11bGate.resolve();
  await p.waitForSelector('[data-locates-declined="rbl-q11b"]');
  await shots('desktop-declined');
  assert.match(
    await p.$eval('[data-locates-offer="rbl-q11b"]', (el) => el.textContent),
    /Declined\. Nothing was charged\./,
  );
  assert.equal((await p.$$('[data-locates-declined]')).length, 2, 'both rows of the pair read as declined');
  assert.equal(await p.$('[data-locates-error]'), null, 'no error banner after a clean decline');
  assert.equal(await p.$('[data-locates-accepted]'), null, 'a decline never shows the accepted notice');
  assert.doesNotMatch(await pageText(), /locateCancelSent/, 'the raw acknowledgement is never shown');
  assert.equal(await p.$('[data-locates-decline]'), null, 'Decline button removed after canceled');
  assert.equal(await p.$('[data-locates-accept]'), null, 'Accept buttons removed after canceled');
  assert.equal(
    await p.$eval('[data-locates-quote]', (el) => el.disabled),
    false,
    'Member can request a new quote after declining',
  );

  // 11c. Decline after expiry -> existing expired wording (no declined text, no error banner).
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q11c', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q11c',
      symbol: 'EXP',
      quantity: 200,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q11c',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.04,
          totalCost: 8,
          quantity: 200,
          text: null,
        },
      ],
    },
  });
  state.cancelHandler = async (body) => {
    fakeTz.cancels.push(body.quoteReqId);
    return cancel11cReply;
  };
  const cancel11cReply = ({
    status: 200,
    body: {
      ok: true,
      status: 'expired',
      quoteReqId: 'rbl-q11c',
      offers: [
        {
          id: 'rbl-q11c',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'expired',
          rawStatus: 67,
          pricePerShare: 0.04,
          totalCost: 8,
          quantity: 200,
          text: null,
        },
      ],
    },
  });
  await setInput('[data-locates-symbol]', 'EXP');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-decline="rbl-q11c"]');
  // Keyboard: focus Decline and press Enter (one request, no confirmation step).
  await p.focus('[data-locates-decline="rbl-q11c"]');
  await p.keyboard.press('Enter');
  await p.waitForSelector('[data-locates-offer="rbl-q11c"] [data-locate-status="expired"]');
  assert.equal(
    await p.$eval('[data-locates-offer="rbl-q11c"] [data-locate-status="expired"]', (el) => el.textContent.trim()),
    'Expired',
  );
  assert.equal(await p.$('[data-locates-declined="rbl-q11c"]'), null);
  assert.equal(await p.$('[data-locates-error]'), null);
  assert.doesNotMatch(await pageText(), /Nothing was charged/, 'an expired offer is not called declined');
  assert.equal(await p.$('[data-locates-accept]'), null, 'no Accept on an expired offer');
  assert.equal(await p.$('[data-locates-decline]'), null, 'no Decline on an expired offer');
  assert.equal(fakeTz.cancels.filter((id) => id === 'rbl-q11c').length, 1, 'keyboard Enter sent one cancel');

  // 11d. TradeZero definitely refused the decline (4xx): the server released the decision slot and
  //      says Accept can still be sent, so both buttons come back with the "you can still accept" line.
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q11d', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q11d',
      symbol: 'FAIL',
      quantity: 200,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q11d',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.04,
          totalCost: 8,
          quantity: 200,
          text: null,
        },
      ],
    },
  });
  let cancel11dFails = true;
  state.cancelHandler = async (body) => {
    fakeTz.cancels.push(body.quoteReqId);
    if (cancel11dFails) {
      return {
        status: 400,
        body: {
          ok: false,
          outcome: 'rejected',
          error: 'bad_request',
          canAccept: true,
          message: 'Could not decline. You can still accept, or the offer expires by itself in 30 seconds.',
        },
      };
    }
    return {
      status: 200,
      body: {
        ok: true,
        status: 'canceled',
        quoteReqId: 'rbl-q11d',
        offers: [offerRow('rbl-q11d', 'canceled', 52, { text: 'Quote canceled.' })],
      },
    };
  };
  await setInput('[data-locates-symbol]', 'FAIL');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-decline="rbl-q11d"]');
  await p.click('[data-locates-decline="rbl-q11d"]');
  await p.waitForSelector('[data-locates-error]');
  assert.equal(
    await p.$eval('[data-locates-error]', (el) => el.textContent.trim()),
    'Could not decline. You can still accept, or the offer expires by itself in 30 seconds.',
  );
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11d"]', (el) => el.textContent.trim()),
    'Decline',
    'Decline keeps its plain label after a definite refusal',
  );
  await shots('desktop-decline-refused');
  assert.equal(
    await p.$eval('[data-locates-accept="rbl-q11d"]', (el) => el.disabled),
    false,
    'Accept button comes back enabled after cancel failure while offer is live',
  );
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11d"]', (el) => el.disabled),
    false,
    'Decline button comes back enabled after cancel failure while offer is live',
  );
  assert.equal(await p.$('[data-locates-declining]'), null, '"Declining..." is gone after the failure');
  assert.doesNotMatch(await pageText(), /Nothing was charged/, 'a failed decline is not called declined');
  // Declining again is allowed (no limit): the second try goes through and the failure line clears.
  cancel11dFails = false;
  await p.click('[data-locates-decline="rbl-q11d"]');
  await p.waitForSelector('[data-locates-declined="rbl-q11d"]');
  assert.equal(
    await p.$eval('[data-locates-declined="rbl-q11d"]', (el) => el.textContent.trim()),
    'Declined. Nothing was charged.',
  );
  assert.equal(await p.$('[data-locates-error]'), null, 'failure line cleared once the decline went through');
  assert.equal(fakeTz.cancels.filter((id) => id === 'rbl-q11d').length, 2, 'one cancel per Decline press');

  // 11e. Decline when TradeZero history reports Filled (accepted elsewhere a moment before): plain
  //      "already accepted" line, NEVER "Nothing was charged", even though the other half of the
  //      pair shows Canceled. Buttons gone, Your locates re-read.
  state.quoteHandler = quoted('rbl-q11e');
  state.offersHandler = liveOffers('rbl-q11e', 'FIL', [
    offerRow('rbl-q11e', 'offered', 65, { kind: 'PreBorrow', rawLocateType: 3 }),
    offerRow('rbl-q11e.SU', 'offered', 65, { kind: 'SingleUse', rawLocateType: 4, pricePerShare: 0.03, totalCost: 6 }),
  ]);
  state.cancelHandler = async (body) => {
    fakeTz.cancels.push(body.quoteReqId);
    return {
      status: 409,
      body: {
        ok: false,
        outcome: 'already_accepted',
        error: 'already_accepted',
        offerStatus: 'filled',
        message: 'This locate was already accepted. Declining did not undo it.',
        offers: [
          offerRow('rbl-q11e', 'filled', 50, { kind: 'PreBorrow', rawLocateType: 3 }),
          offerRow('rbl-q11e.SU', 'canceled', 52, { kind: 'SingleUse', rawLocateType: 4, text: 'Quote canceled.' }),
        ],
      },
    };
  };
  await setInput('[data-locates-symbol]', 'FIL');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-decline="rbl-q11e"]');
  const inventoryReadsBefore11e = state.allRequests.filter((r) => r.path.includes('/locates/inventory')).length;
  await p.click('[data-locates-decline="rbl-q11e"]');
  await p.waitForSelector('[data-locates-error][data-locates-outcome="already_accepted"]');
  assert.equal(
    await p.$eval('[data-locates-error]', (el) => el.textContent.trim()),
    'This locate was already accepted. Declining did not undo it.',
  );
  await p.waitForSelector('[data-locates-offer="rbl-q11e"] [data-locate-status="filled"]');
  await shots('desktop-already-accepted');
  assert.equal(await p.$('[data-locates-declined]'), null, 'no declined note on any row of a Filled quote');
  assert.doesNotMatch(await pageText(), /Nothing was charged/, '"Nothing was charged" never appears for a Filled locate');
  assert.equal(await p.$('[data-locates-accept]'), null, 'no Accept after the locate is Filled');
  assert.equal(await p.$('[data-locates-decline]'), null, 'no Decline after the locate is Filled');
  {
    const deadline = Date.now() + 5000;
    while (state.allRequests.filter((r) => r.path.includes('/locates/inventory')).length === inventoryReadsBefore11e) {
      if (Date.now() > deadline) throw new Error('Your locates was not re-read after an already-accepted decline');
      await new Promise((r) => setImmediate(r));
    }
  }

  // 11f. Accept after Decline. The decline was sent but TradeZero had not confirmed it in time. The
  //      server would refuse an Accept now (409 already_declined), so Accept is NOT offered again:
  //      only "Decline again" with the "could not confirm" line. Nothing reaches TradeZero as an accept.
  state.quoteHandler = quoted('rbl-q11f');
  state.offersHandler = liveOffers('rbl-q11f', 'AAD', [
    offerRow('rbl-q11f', 'offered', 65, { kind: 'PreBorrow', rawLocateType: 3 }),
    offerRow('rbl-q11f.SU', 'offered', 65, { kind: 'SingleUse', rawLocateType: 4, pricePerShare: 0.03, totalCost: 6 }),
  ]);
  let cancel11fConfirms = false;
  state.cancelHandler = async (body) => {
    fakeTz.cancels.push(body.quoteReqId);
    fakeTz.declined.add(body.quoteReqId);
    if (cancel11fConfirms) {
      return {
        status: 200,
        body: {
          ok: true,
          status: 'canceled',
          quoteReqId: 'rbl-q11f',
          offers: [
            offerRow('rbl-q11f', 'canceled', 52, { kind: 'PreBorrow', rawLocateType: 3, text: 'Quote canceled.' }),
            offerRow('rbl-q11f.SU', 'canceled', 52, { kind: 'SingleUse', rawLocateType: 4, text: 'Quote canceled.' }),
          ],
        },
      };
    }
    return {
      status: 504,
      body: {
        ok: false,
        outcome: 'not_confirmed',
        error: 'not_confirmed',
        canAccept: false,
        message: 'Could not confirm the decline. The offer expires by itself in 30 seconds.',
      },
    };
  };
  state.acceptHandler = async (body) => {
    // What the real server answers once a decline row holds the quote: refused, never passed on.
    if (fakeTz.declined.has(body.quoteReqId)) {
      return {
        status: 409,
        body: {
          ok: false,
          outcome: 'not_sent',
          error: 'already_declined',
          message: 'You declined this offer, so it was not accepted. Request a new quote if you still want it.',
        },
      };
    }
    fakeTz.accepts.push(body.quoteReqId);
    return { status: 200, body: { ok: true, status: 'accepted' } };
  };
  await setInput('[data-locates-symbol]', 'AAD');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-decline="rbl-q11f"]');
  await p.click('[data-locates-decline="rbl-q11f"]');
  await p.waitForSelector('[data-locates-error][data-locates-outcome="not_confirmed"]');
  assert.equal(
    await p.$eval('[data-locates-error]', (el) => el.textContent.trim()),
    'Could not confirm the decline. The offer expires by itself in 30 seconds.',
  );
  await p.waitForFunction(() => document.querySelector('[data-locates-decline="rbl-q11f"]')?.disabled === false);
  assert.equal(await p.$('[data-locates-accept]'), null, 'Accept is not offered on any row after an unconfirmed decline');
  assert.notEqual(await p.$eval('[data-ticket-symbol]', (el) => el.value), 'AAD', 'a declined offer fills nothing into the order ticket');
  assert.equal(await p.$('[data-locates-accept-confirm]'), null);
  assert.equal((await p.$$('[data-locates-decline]')).length, 1, 'one Decline again button for the pair');
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11f"]', (el) => el.textContent.trim()),
    'Decline again',
  );
  assert.equal(
    await p.$eval('[data-locates-decline="rbl-q11f"]', (el) => el.getAttribute('aria-label')),
    'Decline this locate offer for AAD',
  );
  await p.waitForSelector('[data-locates-offer="rbl-q11f.SU"] [data-locate-status="offered"]');
  await shots('desktop-decline-unconfirmed');
  // The offer is still polled as live; Accept must stay hidden across re-renders.
  await new Promise((r) => setTimeout(r, 300));
  assert.equal(await p.$('[data-locates-accept]'), null, 'Accept stays hidden while the offer is still live');
  assert.equal(fakeTz.accepts.length, 0, 'no accept reached the stand-in TradeZero after the decline');
  // Decline again goes out and this time is confirmed.
  cancel11fConfirms = true;
  await p.click('[data-locates-decline="rbl-q11f"]');
  await p.waitForSelector('[data-locates-declined="rbl-q11f"]');
  assert.equal(await p.$('[data-locates-error]'), null);
  assert.equal(fakeTz.cancels.filter((id) => id === 'rbl-q11f').length, 2);
  assert.equal(fakeTz.accepts.length, 0, 'Accept after Decline never reached the stand-in TradeZero');

  // 11g. The decline never left our server (for example the relay could not be reached): slot released
  //      as not_sent, the plain wording, both buttons back. A new quote also brings Accept back after
  //      11f (the "no Accept" state belongs to that one quote only).
  state.quoteHandler = quoted('rbl-q11g');
  state.offersHandler = liveOffers('rbl-q11g', 'NSN', [offerRow('rbl-q11g', 'offered', 65)]);
  state.cancelHandler = async (body) => {
    fakeTz.cancels.push(body.quoteReqId);
    return {
      status: 503,
      body: {
        ok: false,
        outcome: 'not_sent',
        error: 'relay_unreachable',
        canAccept: true,
        message: 'Could not decline. The offer expires by itself in 30 seconds.',
      },
    };
  };
  await setInput('[data-locates-symbol]', 'NSN');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-decline="rbl-q11g"]');
  assert.ok(await p.$('[data-locates-accept="rbl-q11g"]'), 'a new quote offers Accept again');
  await p.click('[data-locates-decline="rbl-q11g"]');
  await p.waitForSelector('[data-locates-error][data-locates-outcome="not_sent"]');
  assert.equal(
    await p.$eval('[data-locates-error]', (el) => el.textContent.trim()),
    'Could not decline. The offer expires by itself in 30 seconds.',
  );
  await p.waitForFunction(() => document.querySelector('[data-locates-accept="rbl-q11g"]')?.disabled === false);
  assert.equal(await p.$eval('[data-locates-decline="rbl-q11g"]', (el) => el.disabled), false);
  assert.equal(await p.$eval('[data-locates-decline="rbl-q11g"]', (el) => el.textContent.trim()), 'Decline');

  // Final assertion over ALL recorded desktop requests across scenarios 1-11g.
  const allCancels = state.allRequests.filter((r) => r.path === '/api/trading-desk/tradezero/locates/cancel');
  assert.equal(
    allCancels.filter((r) => r.body?.quoteReqId === 'rbl-q11b').length,
    1,
    'scenario 11b (double click Decline) sent exactly one cancel request',
  );
  assert.equal(fakeTz.cancels.filter((id) => id === 'rbl-q11b').length, 1, 'double click reached the stand-in TradeZero once');
  assert.equal(allCancels.length, 8, 'total cancel requests across scenarios 11b-11g');
  assert.deepEqual(
    allCancels.map((r) => Object.keys(r.body).sort().join(',')),
    Array(8).fill('accountId,generation,quoteReqId'),
    'the browser sends only accountId, generation and quoteReqId when declining',
  );
  const allAccepts = state.allRequests.filter((r) => r.path === '/api/trading-desk/tradezero/locates/accept');
  const acceptsFor = (qId) => allAccepts.filter((r) => r.body?.quoteReqId === qId);
  assert.equal(acceptsFor('rbl-q4').length, 1, 'scenario 4 sent exactly one accept request');
  assert.equal(acceptsFor('rbl-q7').length, 1, 'scenario 7 (double click) sent exactly one accept request');
  assert.equal(acceptsFor('rbl-q8').length, 1, 'scenario 8 (price changed) sent exactly one accept request');
  assert.equal(acceptsFor('rbl-q10').length, 1, 'scenario 10 (unmount not_confirmed) sent exactly one accept request');
  assert.equal(acceptsFor('rbl-q11').length, 1, 'scenario 11 (unmount accepted) sent exactly one accept request');
  assert.equal(acceptsFor('rbl-q11f').length, 0, 'scenario 11f: no accept request at all after the unconfirmed decline');
  assert.equal(allAccepts.length, 5, 'total accept requests across all scenarios');
  const desktopAcceptBody = acceptsFor('rbl-q4')[0].body;

  // 12. Phone & narrow-pane layout + accidental-tap safety pass at 390x844, 320x640, and 600x844:
  //     no element inside [data-desk-locates] extends past the viewport right edge, no horizontal
  //     page scroll, Accept button >= 44px tall, Confirm sits >= 12px clear of Accept's old rect
  //     (second clicks at Accept's old centre and bottom edge send NO accept request), confirm
  //     buttons comfortable & separated, reason row and inventory readable, and Accept -> Confirm
  //     sends one request with the desktop body.
  const assertNoLocatesOverflow = async (vp, stageLabel) => {
    const check = await p.evaluate((vw) => {
      const se = document.scrollingElement;
      const root = document.querySelector('[data-desk-locates]');
      const offenders = [];
      if (root) {
        for (const el of root.querySelectorAll('*')) {
          const r = el.getBoundingClientRect();
          if (r.width === 0 && r.height === 0) continue;
          if (r.right > vw + 0.5 || r.left < -0.5) {
            offenders.push({
              tag: el.tagName,
              cls: String(el.className || ''),
              left: Math.round(r.left * 10) / 10,
              right: Math.round(r.right * 10) / 10,
              width: Math.round(r.width * 10) / 10,
            });
          }
        }
      }
      return {
        scrollWidth: se.scrollWidth,
        clientWidth: se.clientWidth,
        hasRoot: Boolean(root),
        offenders,
      };
    }, vp.width);
    assert.ok(check.hasRoot, `${vp.width}x${vp.height} ${stageLabel}: [data-desk-locates] mounted`);
    assert.ok(
      check.scrollWidth <= check.clientWidth + 1,
      `${vp.width}x${vp.height} ${stageLabel}: horizontal page scroll (${check.scrollWidth} > ${check.clientWidth} + 1)`,
    );
    assert.deepEqual(
      check.offenders,
      [],
      `${vp.width}x${vp.height} ${stageLabel}: elements inside [data-desk-locates] extended past viewport`,
    );
  };

  const assertRectFits = (rect, vw, label) => {
    assert.ok(rect.width > 0 && rect.height > 0, `${label} must be visible (${rect.width}x${rect.height})`);
    assert.ok(rect.left >= -0.5, `${label} left (${rect.left}) must be >= 0`);
    assert.ok(rect.right <= vw + 0.5, `${label} right (${rect.right}) must fit within ${vw}px`);
  };

  const getRect = (selector) =>
    p.$eval(selector, (el) => {
      const r = el.getBoundingClientRect();
      return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
    });

  const phoneViewports = [
    { width: 390, height: 844 },
    { width: 320, height: 640 },
    { width: 600, height: 844 },
  ];
  const measuredTapSafety = [];

  for (const vp of phoneViewports) {
    await p.setViewport(vp);
    state.desk = makeDeskPayload({
      accountType: 'Live',
      canLocate: true,
      accountId: 'TZ-LIVE-1',
      generation: 'gen-live-1',
    });
    state.inventory = [
      {
        symbol: 'HOLD',
        available: 200,
        sold: 0,
        toBeSold: 0,
        unavailable: 0,
        locateType: 'Locate',
        rawLocateType: 2,
      },
    ];
    state.totalLocateCosts = 8;
    state.quoteHandler = async (body) => ({
      status: 200,
      body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q4', symbol: body.symbol, quantity: body.quantity },
    });
    state.offersHandler = async () => ({
      status: 200,
      body: {
        ok: true,
        quoteReqId: 'rbl-q4',
        symbol: 'SYM',
        quantity: 300,
        state: 'offered',
        keepPolling: false,
        hasPendingSibling: false,
        offers: [
          {
            id: 'rbl-q4',
            kind: 'Locate',
            rawLocateType: 2,
            status: 'offered',
            rawStatus: 65,
            pricePerShare: 0.04,
            totalCost: 12,
            quantity: 300,
            text: null,
          },
          {
            id: 'rbl-q4.SU',
            kind: 'SingleUse',
            rawLocateType: 4,
            status: 'rejected',
            rawStatus: 56,
            pricePerShare: null,
            totalCost: null,
            quantity: 300,
            text: 'Single-use locate unavailable for SYM right now.',
          },
        ],
      },
    });
    state.acceptHandler = async () => {
      state.inventory = [
        {
          symbol: 'SYM',
          available: 300,
          sold: 0,
          toBeSold: 0,
          unavailable: 0,
          locateType: 'Locate',
          rawLocateType: 2,
        },
      ];
      state.totalLocateCosts = 12;
      return {
        status: 200,
        body: {
          ok: true,
          status: 'accepted',
          quoteReqId: 'rbl-q4',
          acceptId: 'rbl-q4',
          offer: {
            id: 'rbl-q4',
            kind: 'Locate',
            rawLocateType: 2,
            status: 'filled',
            rawStatus: 50,
            pricePerShare: 0.04,
            totalCost: 12,
            quantity: 300,
            text: null,
          },
        },
      };
    };

    await openFresh();
    await p.waitForSelector('[data-locates-inventory-row="HOLD"]');

    // Check ticket's "Need a locate?" link row fits on phone/narrow widths too.
    await p.click('[data-action="short"]');
    await p.waitForSelector('[data-ticket-locate-link]');
    assertRectFits(await getRect('[data-ticket-locate-link]'), vp.width, `${vp.width} ticket locate link`);

    // Quote and verify offered row + rejected reason row + inventory + form controls.
    await setInput('[data-locates-symbol]', 'SYM');
    await setInput('[data-locates-shares]', '300');
    await p.click('[data-locates-quote]');
    await p.waitForSelector('[data-locates-accept="rbl-q4"]');
    await p.waitForSelector('[data-locates-reason]');

    await assertNoLocatesOverflow(vp, 'offer view');
    assertRectFits(await getRect('[data-locates-symbol]'), vp.width, `${vp.width} symbol input`);
    assertRectFits(await getRect('[data-locates-shares]'), vp.width, `${vp.width} shares input`);
    assertRectFits(await getRect('[data-locates-quote]'), vp.width, `${vp.width} Get quote button`);
    assertRectFits(await getRect('[data-locates-reason]'), vp.width, `${vp.width} reason row`);
    assertRectFits(await getRect('[data-locates-inventory-refresh]'), vp.width, `${vp.width} Refresh button`);

    if (vp.width <= 480) {
      // Prevent iOS Safari input auto-zoom on phone width.
      const inputFontSizes = await p.evaluate(() => [
        parseFloat(getComputedStyle(document.querySelector('[data-locates-symbol]')).fontSize),
        parseFloat(getComputedStyle(document.querySelector('[data-locates-shares]')).fontSize),
      ]);
      assert.ok(inputFontSizes[0] >= 16, `${vp.width} symbol input font-size >= 16px (got ${inputFontSizes[0]})`);
      assert.ok(inputFontSizes[1] >= 16, `${vp.width} shares input font-size >= 16px (got ${inputFontSizes[1]})`);
    }

    const offerCells = await p.$$eval('[data-locates-offer] td', (cells) =>
      cells.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height, text: el.textContent.trim() };
      }),
    );
    assert.ok(offerCells.length >= 12, `${vp.width} expected all offer cells to be rendered`);
    for (const [idx, cell] of offerCells.entries()) {
      assertRectFits(cell, vp.width, `${vp.width} offer cell #${idx} (${cell.text})`);
    }

    const inventoryCells = await p.$$eval('[data-locates-inventory-row] th, [data-locates-inventory-row] td', (cells) =>
      cells.map((el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, width: r.width, height: r.height, text: el.textContent.trim() };
      }),
    );
    assert.ok(inventoryCells.length === 6, `${vp.width} expected 6 inventory cells`);
    for (const [idx, cell] of inventoryCells.entries()) {
      assertRectFits(cell, vp.width, `${vp.width} inventory cell #${idx} (${cell.text})`);
    }

    if (vp.width === 390) await shots('phone-390-offer');

    // Scroll Accept cleanly into view so Accept and Confirm rects share an identical viewport origin.
    await p.$eval('[data-locates-accept="rbl-q4"]', (el) => {
      el.scrollIntoView({ block: 'center', behavior: 'instant' });
    });
    const acceptRect = await getRect('[data-locates-accept="rbl-q4"]');
    assertRectFits(acceptRect, vp.width, `${vp.width} Accept button`);
    assert.ok(acceptRect.height >= 44, `${vp.width} Accept button height must be >= 44px (got ${acceptRect.height})`);

    // Decline sits beside Accept on phone and narrow panes: same height, inside the viewport,
    // clearly separated, one per quote.
    assert.equal((await p.$$('[data-locates-decline]')).length, 1, `${vp.width} one Decline button`);
    const declineRect = await getRect('[data-locates-decline="rbl-q4"]');
    assertRectFits(declineRect, vp.width, `${vp.width} Decline button`);
    assert.ok(declineRect.height >= 44, `${vp.width} Decline button height must be >= 44px (got ${declineRect.height})`);
    assert.ok(Math.abs(declineRect.height - acceptRect.height) <= 0.5, `${vp.width} Decline is as tall as Accept`);
    assert.ok(Math.abs(declineRect.top - acceptRect.top) <= 0.5, `${vp.width} Decline is on the same line as Accept`);
    assert.ok(
      declineRect.left - acceptRect.right >= 8,
      `${vp.width} Accept and Decline must be clearly separated (gap=${declineRect.left - acceptRect.right})`,
    );

    // Open second confirmation step by clicking Accept's exact centre (no scroll shift).
    const acceptCenterX = acceptRect.left + acceptRect.width / 2;
    const acceptCenterY = acceptRect.top + acceptRect.height / 2;
    const acceptBottomY = acceptRect.bottom - 1;
    await p.mouse.click(acceptCenterX, acceptCenterY);
    await p.waitForSelector('[data-locates-accept-confirm="rbl-q4"]');
    await p.waitForSelector('[data-locates-accept-back="rbl-q4"]');
    await assertNoLocatesOverflow(vp, 'confirm open');

    const confirmRect = await getRect('[data-locates-accept-confirm="rbl-q4"]');
    const backRect = await getRect('[data-locates-accept-back="rbl-q4"]');
    assertRectFits(confirmRect, vp.width, `${vp.width} Confirm button`);
    assertRectFits(backRect, vp.width, `${vp.width} Back button`);
    assert.ok(confirmRect.height >= 44, `${vp.width} Confirm button height >= 44px (got ${confirmRect.height})`);
    assert.ok(backRect.height >= 44, `${vp.width} Back button height >= 44px (got ${backRect.height})`);
    const verticalGap = Math.max(backRect.top - confirmRect.bottom, confirmRect.top - backRect.bottom);
    const horizontalGap = Math.max(backRect.left - confirmRect.right, confirmRect.left - backRect.right);
    assert.ok(
      Math.max(verticalGap, horizontalGap) >= 8,
      `${vp.width} Confirm and Back must be clearly separated (vGap=${verticalGap}, hGap=${horizontalGap})`,
    );

    // Accidental-tap safety: a tap aimed at where Decline was must never land on Confirm.
    const confirmIntersectsOldDecline = !(
      confirmRect.right <= declineRect.left ||
      confirmRect.left >= declineRect.right ||
      confirmRect.bottom <= declineRect.top ||
      confirmRect.top >= declineRect.bottom
    );
    assert.equal(
      confirmIntersectsOldDecline,
      false,
      `${vp.width} Confirm must not sit where Decline was (confirm=${JSON.stringify(confirmRect)}, decline=${JSON.stringify(declineRect)})`,
    );

    // Accidental-tap safety: Confirm must not intersect Accept's old rect with a 12px margin.
    const margin = 12;
    const confirmIntersectsOldAccept = !(
      confirmRect.right <= acceptRect.left - margin ||
      confirmRect.left >= acceptRect.right + margin ||
      confirmRect.bottom <= acceptRect.top - margin ||
      confirmRect.top >= acceptRect.bottom + margin
    );
    assert.equal(
      confirmIntersectsOldAccept,
      false,
      `${vp.width} Confirm (${confirmRect.top.toFixed(1)}-${confirmRect.bottom.toFixed(1)}) must stay >= ${margin}px clear of Accept (${acceptRect.top.toFixed(1)}-${acceptRect.bottom.toFixed(1)})`,
    );
    measuredTapSafety.push({
      vp: `${vp.width}x${vp.height}`,
      accept: `${acceptRect.top.toFixed(1)}-${acceptRect.bottom.toFixed(1)}`,
      back: `${backRect.top.toFixed(1)}-${backRect.bottom.toFixed(1)}`,
      confirm: `${confirmRect.top.toFixed(1)}-${confirmRect.bottom.toFixed(1)}`,
      clearancePx: Number((confirmRect.top - acceptRect.bottom).toFixed(1)),
    });

    // Second click at Accept's old centre must send NO accept request.
    await p.mouse.click(acceptCenterX, acceptCenterY);
    assert.equal(
      state.pageRequests.filter((r) => r.path === '/api/trading-desk/tradezero/locates/accept').length,
      0,
      `${vp.width} second click at Accept's old centre must send no accept request`,
    );
    // If centre click hit Back and closed confirm, reopen confirm before testing bottom edge.
    if ((await p.$('[data-locates-accept-confirm="rbl-q4"]')) === null) {
      await p.mouse.click(acceptCenterX, acceptCenterY);
      await p.waitForSelector('[data-locates-accept-confirm="rbl-q4"]');
    }

    // Second click at Accept's old bottom edge must send NO accept request.
    await p.mouse.click(acceptCenterX, acceptBottomY);
    assert.equal(
      state.pageRequests.filter((r) => r.path === '/api/trading-desk/tradezero/locates/accept').length,
      0,
      `${vp.width} second click at Accept's old bottom edge must send no accept request`,
    );
    // If bottom-edge click hit Back (expected on 1-col phone), reopen confirm before real Confirm click.
    if ((await p.$('[data-locates-accept-confirm="rbl-q4"]')) === null) {
      await p.mouse.click(acceptCenterX, acceptCenterY);
      await p.waitForSelector('[data-locates-accept-confirm="rbl-q4"]');
    }

    // Confirm accept and verify exactly one accept request with identical body to desktop.
    await p.click('[data-locates-accept-confirm="rbl-q4"]');
    await p.waitForSelector('[data-locates-accepted]');
    await p.waitForSelector('[data-locates-inventory-row="SYM"]');
    await assertNoLocatesOverflow(vp, 'post-accept');

    const phoneAccepts = state.pageRequests.filter((r) => r.path === '/api/trading-desk/tradezero/locates/accept');
    assert.equal(phoneAccepts.length, 1, `${vp.width} phone pass sent exactly one accept request`);
    assert.deepEqual(phoneAccepts[0].body, desktopAcceptBody, `${vp.width} phone accept body matches desktop`);
  }

  // 12b. Offer rows at pane and desktop widths, and in a narrow Locates column on a wide desk (the
  //      layout follows the offers frame's own width: a table when the frame is 760px or wider, cards
  //      below that). In every case: no sideways scroll in the offers frame; the cost and
  //      Accept/Decline come before the countdown, shares and type, in DOM and on screen; the
  //      countdown is a short "NNs" with the full wording for screen readers and no live
  //      announcement; opening the confirmation puts Confirm clear of both Accept's and Decline's old
  //      spots and still fits, also while it reads "Accepting…". No accept is sent here (Back closes
  //      the confirmation).
  const offerLayoutCases = [
    { name: 'pane-760', vp: { width: 760, height: 900 }, mode: 'cards' },
    { name: 'pane-1024', vp: { width: 1024, height: 900 }, mode: 'table' },
    { name: 'desk-1440', vp: { width: 1440, height: 1000 }, mode: 'table' },
    // A wide desk whose Locates column is narrow (beside Gainers and the activity column): the
    // narrowest table, and a frame just too narrow for it.
    { name: 'narrow-table-1440', vp: { width: 1440, height: 1000 }, panelWidth: 794, mode: 'table' },
    { name: 'narrow-cards-1440', vp: { width: 1440, height: 1000 }, panelWidth: 700, mode: 'cards' },
  ];
  const rectsClear = (a, b, margin) =>
    a.right <= b.left - margin || a.left >= b.right + margin || a.bottom <= b.top - margin || a.top >= b.bottom + margin;
  for (const lc of offerLayoutCases) {
    const { vp } = lc;
    await p.setViewport(vp);
    state.desk = makeDeskPayload({ accountType: 'Live', canLocate: true, accountId: 'TZ-LIVE-1', generation: 'gen-live-1' });
    state.inventory = [];
    state.totalLocateCosts = 0;
    state.quoteHandler = async (body) => ({
      status: 200,
      body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q12', symbol: body.symbol, quantity: body.quantity },
    });
    state.offersHandler = async () => ({
      status: 200,
      body: {
        ok: true,
        quoteReqId: 'rbl-q12',
        symbol: 'WIDE',
        quantity: 100000,
        state: 'offered',
        keepPolling: false,
        hasPendingSibling: false,
        offers: [
          // Large figures, so the confirmation prompt is long ("Accept 100,000 WIDE for $1,250.00?").
          { id: 'rbl-q12', kind: 'PreBorrow', rawLocateType: 3, status: 'offered', rawStatus: 65, pricePerShare: 0.0125, totalCost: 1250, quantity: 100000, text: null },
          { id: 'rbl-q12.SU', kind: 'SingleUse', rawLocateType: 4, status: 'offered', rawStatus: 65, pricePerShare: 0.0105, totalCost: 1050, quantity: 100000, text: null },
        ],
      },
    });
    state.acceptHandler = async () => ({ status: 500, body: { ok: false, error: 'step 12b must not send an accept' } });

    await openFresh();
    if (lc.panelWidth) {
      await p.addStyleTag({ content: `[data-desk-locates]{width:${lc.panelWidth}px !important;max-width:${lc.panelWidth}px !important}` });
    }
    await setInput('[data-locates-symbol]', 'WIDE');
    await setInput('[data-locates-shares]', '100000');
    await p.click('[data-locates-quote]');
    await p.waitForSelector('[data-locates-accept="rbl-q12"]');
    await p.waitForSelector('[data-locates-accept="rbl-q12.SU"]');
    await p.waitForSelector('[data-locates-countdown="rbl-q12"]');
    await shots(`${lc.name}-offer`);

    const layout = await p.evaluate(() => {
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      const table = document.querySelector('[data-locates-offer="rbl-q12"]').closest('table');
      const frame = table.parentElement;
      const rows = [...table.querySelectorAll('tr[data-locates-offer]')].map((tr) => {
        const cells = [...tr.children];
        const labels = cells.map((td) => td.getAttribute('data-label') || (td.querySelector('[data-locates-accept], [data-locates-decline]') ? 'Action' : ''));
        const accept = tr.querySelector('[data-locates-accept]');
        const decline = tr.querySelector('[data-locates-decline]');
        const countdown = tr.querySelector('[data-locates-countdown]');
        return {
          id: tr.getAttribute('data-locates-offer'),
          labels,
          accept: accept && box(accept),
          decline: decline && box(decline),
          total: box(cells[labels.indexOf('Total cost')]),
          type: box(cells[labels.indexOf('Type')]),
          countdown: countdown && box(countdown),
          countdownText: countdown?.textContent.trim() ?? null,
          countdownLabel: countdown?.getAttribute('aria-label') ?? null,
          countdownLive: countdown ? Boolean(countdown.closest('[aria-live]')) : null,
        };
      });
      return {
        tableMode: getComputedStyle(table.querySelector('thead')).display !== 'none',
        headers: [...table.querySelectorAll('thead th')].map((th) => th.textContent.trim()),
        frame: { ...box(frame), scrollWidth: frame.scrollWidth, clientWidth: frame.clientWidth },
        rows,
      };
    });
    const tag = `${lc.name} (${lc.mode}, frame ${layout.frame.clientWidth}px)`;
    assert.equal(layout.tableMode, lc.mode === 'table', `${tag}: offers show as ${lc.mode}`);
    assert.deepEqual(layout.headers, ['Total cost', 'Price per share', 'Action', 'Status', 'Shares', 'Type'], `${tag}: column order`);
    assert.ok(
      layout.frame.scrollWidth <= layout.frame.clientWidth + 1,
      `${tag}: offers frame scrolls sideways (${layout.frame.scrollWidth} > ${layout.frame.clientWidth} + 1)`,
    );
    assert.equal(layout.rows.length, 2, `${tag}: two offer rows`);
    for (const row of layout.rows) {
      const rowTag = `${tag} ${row.id}`;
      const actionIdx = row.labels.indexOf('Action');
      assert.ok(row.labels.indexOf('Total cost') < actionIdx, `${rowTag}: cost before Accept in DOM (${row.labels})`);
      assert.ok(actionIdx < row.labels.indexOf('Status'), `${rowTag}: Accept before countdown in DOM (${row.labels})`);
      assert.ok(actionIdx < row.labels.indexOf('Type'), `${rowTag}: Accept/Decline before Type in DOM (${row.labels})`);
      assert.ok(row.accept, `${rowTag}: Accept shown`);
      const lastButton = row.decline ?? row.accept;
      if (lc.mode === 'table') {
        assert.ok(row.total.right <= row.accept.left + 0.5, `${rowTag}: cost sits left of Accept`);
        assert.ok(lastButton.right <= row.type.left + 0.5, `${rowTag}: Accept/Decline sit left of Type`);
        assert.ok(lastButton.right <= row.countdown.left + 0.5, `${rowTag}: Accept/Decline sit left of the countdown`);
      } else {
        assert.ok(row.total.bottom <= row.accept.top + 0.5, `${rowTag}: cost sits above Accept`);
        assert.ok(lastButton.bottom <= row.type.top + 0.5, `${rowTag}: Accept/Decline sit above Type`);
      }
      assert.ok(lastButton.right <= layout.frame.right - 1 + 0.5, `${rowTag}: Accept/Decline inside the frame without scrolling`);
      assert.ok(row.accept.left >= layout.frame.left, `${rowTag}: Accept inside the frame`);
      assert.match(row.countdownText, /^\d{1,2}s$/, `${rowTag}: countdown is short ("${row.countdownText}")`);
      assert.match(row.countdownLabel, /^Offer expires in \d{1,2} seconds?$/, `${rowTag}: countdown label for screen readers`);
      assert.equal(row.countdownLive, false, `${rowTag}: countdown is not announced on every tick`);
    }
    assert.ok(layout.rows[0].decline, `${tag}: one Decline on the first row`);

    // Open the confirmation on row 1: Confirm stays clear of Accept's and Decline's old spots, and
    // everything still fits, also once Confirm reads "Accepting…".
    const acceptBefore = layout.rows[0].accept;
    const declineBefore = layout.rows[0].decline;
    await p.click('[data-locates-accept="rbl-q12"]');
    await p.waitForSelector('[data-locates-accept-confirm="rbl-q12"]');
    await shots(`${lc.name}-confirm`);
    const measureConfirm = () =>
      p.$eval('[data-locates-offer="rbl-q12"]', (tr) => {
        const box = (el) => {
          const r = el.getBoundingClientRect();
          return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
        };
        const frame = tr.closest('table').parentElement;
        const countdown = tr.querySelector('[data-locates-countdown]');
        return {
          frame: { ...box(frame), scrollWidth: frame.scrollWidth, clientWidth: frame.clientWidth },
          confirm: box(tr.querySelector('[data-locates-accept-confirm]')),
          back: box(tr.querySelector('[data-locates-accept-back]')),
          actionCell: box(tr.querySelector('[data-locates-accept-confirm]').closest('td')),
          countdown: countdown && box(countdown),
        };
      });
    const checkConfirm = (m, label) => {
      assert.ok(
        rectsClear(m.confirm, acceptBefore, 12),
        `${tag} ${label}: Confirm ${JSON.stringify(m.confirm)} must sit >= 12px clear of Accept's old spot ${JSON.stringify(acceptBefore)}`,
      );
      assert.ok(
        rectsClear(m.confirm, declineBefore, 8),
        `${tag} ${label}: Confirm ${JSON.stringify(m.confirm)} must not overlap Decline's old spot ${JSON.stringify(declineBefore)}`,
      );
      assert.ok(m.frame.scrollWidth <= m.frame.clientWidth + 1, `${tag} ${label}: no sideways scroll with the confirmation open`);
      for (const [name, rect] of [['Confirm', m.confirm], ['Back', m.back]]) {
        assert.ok(rect.left >= m.actionCell.left - 0.5 && rect.right <= m.actionCell.right + 0.5, `${tag} ${label}: ${name} stays inside its cell`);
        assert.ok(rect.right <= m.frame.right, `${tag} ${label}: ${name} fits inside the frame`);
        if (lc.mode === 'table' && m.countdown) {
          assert.ok(rect.right <= m.countdown.left + 0.5, `${tag} ${label}: ${name} does not run into the countdown`);
        }
      }
    };
    checkConfirm(await measureConfirm(), 'confirm open');
    // Confirm reads "Accepting…" while the accept is in flight: swap the label in place to measure it.
    await p.$eval('[data-locates-accept-confirm="rbl-q12"]', (btn) => {
      btn.dataset.label = btn.textContent;
      btn.textContent = 'Accepting…';
    });
    checkConfirm(await measureConfirm(), 'while accepting');
    await p.$eval('[data-locates-accept-confirm="rbl-q12"]', (btn) => {
      btn.textContent = btn.dataset.label;
      delete btn.dataset.label;
    });
    await p.click('[data-locates-accept-back="rbl-q12"]');
    await p.waitForFunction(() => document.querySelector('[data-locates-accept-confirm="rbl-q12"]') === null);
    await assertNoLocatesOverflow(vp, `${lc.name} offer view`);
  }
  assert.equal(
    state.allRequests.filter((r) => r.path === '/api/trading-desk/tradezero/locates/accept' && r.body?.quoteReqId === 'rbl-q12').length,
    0,
    'step 12b sent no accept request',
  );

  // 13. Touch-emulated pass (hasTouch: true, isMobile: true -> @media (pointer: coarse) 16px inputs)
  //     at 390x844 (phone) and 820x1180 (tablet): verify order ticket inputs/selects, route select,
  //     TradeZero account picker (.tzSelect), and Review button fit without clipping or page scroll.
  state.routes = [
    {
      routeName: 'SMART',
      orderTypes: ['Market', 'Limit', 'Stop', 'StopLimit'],
      securityTypes: ['Stock'],
      timesInForce: ['Day', 'Day_Plus'],
    },
    {
      routeName: 'NASDAQ_ARCA',
      orderTypes: ['Market', 'Limit', 'Stop', 'StopLimit'],
      securityTypes: ['Stock'],
      timesInForce: ['Day'],
    },
  ];
  for (const vp of [
    { width: 390, height: 844, hasTouch: true, isMobile: true },
    { width: 820, height: 1180, hasTouch: true, isMobile: true },
  ]) {
    await p.setViewport(vp);
    const deskPayload = makeDeskPayload({
      accountType: 'Live',
      canLocate: true,
      accountId: 'TZ-LIVE-123456',
      generation: 'gen-live-touch',
    });
    deskPayload.tradezero.accounts = [
      { accountId: 'TZ-LIVE-123456', accountType: 'Live', accountStatus: 'Active' },
      { accountId: 'TZ-PAPER-987654', accountType: 'Paper', accountStatus: 'Active' },
    ];
    state.desk = deskPayload;
    await openFresh();
    await p.waitForSelector('[data-desk-tz-account-picker]');
    await p.waitForSelector('[data-ticket-symbol]');
    await p.waitForSelector('[data-ticket-route]');
    // Select Stop limit so both Stop price and Limit price inputs render together.
    await p.evaluate(() => {
      const btn = [...document.querySelectorAll('[aria-label="Order type"] button')].find(
        (b) => b.textContent.toLowerCase().includes('stop') && b.textContent.toLowerCase().includes('limit'),
      );
      btn?.click();
    });
    await p.waitForSelector('[data-ticket-stop]');
    await p.waitForSelector('[data-ticket-limit]');

    const touchCheck = await p.evaluate((vw) => {
      const se = document.scrollingElement;
      const coarse = window.matchMedia('(pointer: coarse)').matches;
      const fieldSelectors = [
        '[data-desk-tz-account-picker]',
        '[data-ticket-symbol]',
        '[data-ticket-shares]',
        '[data-ticket-route]',
        '[data-ticket-stop]',
        '[data-ticket-limit]',
        '[data-locates-symbol]',
        '[data-locates-shares]',
      ];
      const fields = fieldSelectors.map((sel) => {
        const el = document.querySelector(sel);
        const r = el.getBoundingClientRect();
        const wrap = el.parentElement;
        const wr = wrap.getBoundingClientRect();
        return {
          sel,
          fontSize: parseFloat(getComputedStyle(el).fontSize),
          left: r.left,
          right: r.right,
          width: r.width,
          height: r.height,
          wrapLeft: wr.left,
          wrapRight: wr.right,
          wrapScrollWidth: wrap.scrollWidth,
          wrapClientWidth: wrap.clientWidth,
        };
      });
      const reviewEl = document.querySelector('[data-ticket-review-btn]');
      const rr = reviewEl.getBoundingClientRect();
      return {
        vw,
        coarse,
        scrollWidth: se.scrollWidth,
        clientWidth: se.clientWidth,
        fields,
        review: { left: rr.left, right: rr.right, width: rr.width, height: rr.height },
      };
    }, vp.width);

    assert.equal(touchCheck.coarse, true, `${vp.width}x${vp.height} touch emulation matches (pointer: coarse)`);
    assert.ok(
      touchCheck.scrollWidth <= touchCheck.clientWidth + 1,
      `${vp.width}x${vp.height} touch: no sideways page scroll (${touchCheck.scrollWidth} <= ${touchCheck.clientWidth} + 1)`,
    );
    for (const f of touchCheck.fields) {
      assert.ok(f.fontSize >= 16, `${vp.width}x${vp.height} touch ${f.sel} font-size >= 16px (got ${f.fontSize})`);
      assert.ok(f.width > 0 && f.height > 0, `${vp.width}x${vp.height} touch ${f.sel} visible`);
      assert.ok(
        f.left >= f.wrapLeft - 1 && f.right <= f.wrapRight + 1,
        `${vp.width}x${vp.height} touch ${f.sel} fits inside wrapper`,
      );
      assert.ok(
        f.right <= vp.width + 0.5 && f.wrapRight <= vp.width + 0.5,
        `${vp.width}x${vp.height} touch ${f.sel} fits inside viewport (${f.right} <= ${vp.width})`,
      );
      assert.ok(
        f.wrapScrollWidth <= f.wrapClientWidth + 1,
        `${vp.width}x${vp.height} touch ${f.sel} wrapper not clipped (${f.wrapScrollWidth} <= ${f.wrapClientWidth} + 1)`,
      );
    }
    assertRectFits(touchCheck.review, vp.width, `${vp.width}x${vp.height} touch Review button`);
  }

  // 14. Confirmed locate pre-fill end-to-end:
  //     (a) Accepting a .SU locate fills real symbol (no .SU), 100 shares, Short active, clears stale price,
  //         shows replacement notice, does not move focus to ticket submit/short, and sends NO order request.
  //     (b) Reloading the page (with the locate in inventory) does NOT fill the ticket again.
  //     (c) While an order Review confirmation is open, accepting a locate does NOT overwrite the ticket.
  await p.setViewport({ width: 1440, height: 1000, hasTouch: false, isMobile: false });
  state.desk = makeDeskPayload({
    accountType: 'Live',
    canLocate: true,
    accountId: 'TZ-LIVE-14',
    generation: 'gen-live-14',
  });
  state.inventory = [];
  state.totalLocateCosts = null;
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q14', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q14',
      symbol: 'DUAL',
      quantity: 400,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q14.SU',
          kind: 'SingleUse',
          rawLocateType: 4,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.03,
          totalCost: 12,
          quantity: 400,
          text: null,
        },
      ],
    },
  });
  state.acceptHandler = async () => {
    state.inventory = [
      {
        symbol: 'DUAL',
        available: 400,
        sold: 0,
        toBeSold: 0,
        unavailable: 0,
        locateType: 'SingleUse',
        rawLocateType: 4,
      },
    ];
    state.totalLocateCosts = 12;
    return {
      status: 200,
      body: {
        ok: true,
        status: 'accepted',
        quoteReqId: 'rbl-q14',
        acceptId: 'rbl-q14.SU',
        offer: {
          id: 'rbl-q14.SU',
          kind: 'SingleUse',
          rawLocateType: 4,
          status: 'filled',
          rawStatus: 50,
          pricePerShare: 0.03,
          totalCost: 12,
          quantity: 400,
          text: null,
        },
      },
    };
  };
  await openFresh();
  await p.waitForSelector('[data-ticket-symbol]');
  await p.waitForSelector('[data-locates-symbol]');
  // Put a different symbol, shares, and limit price into the ticket before borrowing.
  await p.click('[data-action="buy"]');
  await setInput('[data-ticket-symbol]', 'AAPL');
  await setInput('[data-ticket-shares]', '250');
  await setInput('[data-ticket-limit]', '185.00');
  await setInput('[data-locates-symbol]', 'DUAL');
  await setInput('[data-locates-shares]', '400');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q14.SU"]');
  await p.click('[data-locates-accept="rbl-q14.SU"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q14.SU"]');
  await p.click('[data-locates-accept-confirm="rbl-q14.SU"]');
  await p.waitForSelector('[data-locates-accepted]');
  await p.waitForFunction(() => document.querySelector('[data-ticket-symbol]')?.value === 'DUAL', { timeout: 5000 });
  assert.equal(await p.$eval('[data-ticket-symbol]', (el) => el.value), 'DUAL', 'fills real stock symbol without .SU');
  assert.equal(await p.$eval('[data-ticket-shares]', (el) => el.value), '100', 'always fills 100 shares even on 400-share locate');
  assert.equal(await p.$eval('[data-action="short"]', (el) => el.getAttribute('data-active')), 'true', 'Short is active');
  assert.equal(await p.$eval('[data-ticket-limit]', (el) => el.value), '', 'leaves price blank as fresh default');
  await p.waitForSelector('[data-ticket-locate-notice]');
  assert.equal(
    await p.$eval('[data-ticket-locate-notice]', (el) => el.textContent.trim()),
    'Filled in from your DUAL locate.',
  );
  const activeTagAfterFill = await p.evaluate(() => ({
    isReview: document.activeElement?.hasAttribute('data-ticket-review-btn') ?? false,
    isShort: document.activeElement?.getAttribute('data-action') === 'short',
  }));
  assert.deepEqual(activeTagAfterFill, { isReview: false, isShort: false }, 'must not move keyboard focus to ticket buttons');
  assert.equal(
    state.allRequests.filter((r) => r.path.startsWith('/api/trading-desk/tradezero/order')).length,
    0,
    'no order request was made after locate accept',
  );
  // A key still going down when the fill lands starts nothing: focus is outside the ticket.
  assert.equal(await p.evaluate(() => Boolean(document.activeElement?.closest('[data-desk-section="ticket"]'))), false, 'focus is not in the ticket after the fill');
  await p.keyboard.press('Enter');
  await p.keyboard.press('Space');
  await new Promise((r) => setTimeout(r, 250));
  assert.equal(await p.$('[data-ticket-review]'), null, 'Enter or Space after the fill opens no order confirmation');
  assert.equal(state.allRequests.filter((r) => r.path.endsWith('/locates/accept') && r.body?.quoteReqId === 'rbl-q14').length, 1, 'and sends no second accept');

  // Reload: wait for desk + locate inventory to finish loading, then assert ticket is NOT filled again.
  await p.reload({ waitUntil: 'domcontentloaded' });
  await p.waitForSelector('[data-trading-desk][data-desk-state="ready"]', { timeout: 15000 });
  await p.waitForSelector('[data-locates-inventory-row="DUAL"]', { timeout: 5000 });
  await p.waitForSelector('[data-ticket-symbol]', { timeout: 5000 });
  assert.equal(await p.$eval('[data-ticket-symbol]', (el) => el.value), '', 'reload does not pre-fill symbol again');
  assert.equal(await p.$eval('[data-action="buy"]', (el) => el.getAttribute('data-active')), 'true', 'reload keeps default Buy side');
  assert.equal(await p.$eval('[data-action="short"]', (el) => el.getAttribute('data-active')), null, 'reload does not activate Short');
  assert.equal(await p.$('[data-ticket-locate-notice]'), null, 'reload shows no locate fill notice');

  // Open an order Review confirmation, then confirm a locate -> ticket confirmation stays intact.
  await setInput('[data-ticket-symbol]', 'MSFT');
  await setInput('[data-ticket-shares]', '200');
  await setInput('[data-ticket-limit]', '410.00');
  await p.click('[data-ticket-review-btn]');
  await p.waitForSelector('[data-ticket-review]');
  state.quoteHandler = async (body) => ({
    status: 200,
    body: { ok: true, kind: 'quoted', quoteReqId: 'rbl-q14b', symbol: body.symbol, quantity: body.quantity },
  });
  state.offersHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      quoteReqId: 'rbl-q14b',
      symbol: 'BUSY',
      quantity: 200,
      state: 'offered',
      keepPolling: false,
      hasPendingSibling: false,
      offers: [
        {
          id: 'rbl-q14b',
          kind: 'Locate',
          rawLocateType: 2,
          status: 'offered',
          rawStatus: 65,
          pricePerShare: 0.04,
          totalCost: 8,
          quantity: 200,
          text: null,
        },
      ],
    },
  });
  state.acceptHandler = async () => ({
    status: 200,
    body: {
      ok: true,
      status: 'accepted',
      quoteReqId: 'rbl-q14b',
      acceptId: 'rbl-q14b',
      offer: {
        id: 'rbl-q14b',
        kind: 'Locate',
        rawLocateType: 2,
        status: 'filled',
        rawStatus: 50,
        pricePerShare: 0.04,
        totalCost: 8,
        quantity: 200,
        text: null,
      },
    },
  });
  await setInput('[data-locates-symbol]', 'BUSY');
  await setInput('[data-locates-shares]', '200');
  await p.click('[data-locates-quote]');
  await p.waitForSelector('[data-locates-accept="rbl-q14b"]');
  await p.click('[data-locates-accept="rbl-q14b"]');
  await p.waitForSelector('[data-locates-accept-confirm="rbl-q14b"]');
  await p.click('[data-locates-accept-confirm="rbl-q14b"]');
  await p.waitForSelector('[data-locates-accepted]');
  assert.ok(await p.$('[data-ticket-review]'), 'open order confirmation is not closed by locate accept');
  assert.match(
    await p.$eval('[data-ticket-review-sentence]', (el) => el.textContent),
    /Buy 200 MSFT/,
    'open order confirmation keeps original order intact',
  );
  // The fill that was skipped is gone for good: Back shows the member's own ticket, and stays so.
  await p.click('[data-ticket-back]');
  await p.waitForSelector('[data-ticket-symbol]');
  await new Promise((r) => setTimeout(r, 400));
  assert.deepEqual(
    await p.evaluate(() => ({ symbol: document.querySelector('[data-ticket-symbol]').value, shares: document.querySelector('[data-ticket-shares]').value, limit: document.querySelector('[data-ticket-limit]').value, short: document.querySelector('[data-action="short"]').getAttribute('data-active') })),
    { symbol: 'MSFT', shares: '200', limit: '410.00', short: null },
    'a locate accepted during a confirmation never fills the ticket later',
  );
  assert.equal(await p.$('[data-ticket-locate-notice]'), null);
  assert.equal(
    state.allRequests.filter((r) => r.path.startsWith('/api/trading-desk/tradezero/order')).length,
    0,
    'still zero order requests across entire run',
  );

  // Final total accept count across the entire run (5 desktop + 3 phone/narrow + 2 scenario 14 = 10) to catch any late duplicate.
  const totalAcceptsAfterAll = state.allRequests.filter(
    (r) => r.path === '/api/trading-desk/tradezero/locates/accept',
  );
  assert.equal(
    totalAcceptsAfterAll.length,
    5 + phoneViewports.length + 2,
    `total accept requests across whole run must equal ${5 + phoneViewports.length + 2}`,
  );

  assert.deepEqual(pageErrors, []);
  console.log('Measured tap-safety rects:', JSON.stringify(measuredTapSafety));
  console.log(
    'Trading Desk Locates browser checks passed (11 desktop + 5 offer-layout widths + 3 phone/narrow + 2 touch viewports under StrictMode).',
  );
} catch (err) {
  console.error(err);
  process.exitCode = 1;
} finally {
  server.closeAllConnections();
  await browser?.close();
  await new Promise((r) => server.close(r));
  await rm(dir, { recursive: true, force: true });
}
