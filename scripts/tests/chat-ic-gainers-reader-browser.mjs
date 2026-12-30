// #597 IC Short Sellers get Gainers (room, Table, Balloons) and Reader — browser test
// (ports localhost:3597 / fixture 127.0.0.1:54797). Synthetic accounts, alerts, and books only.
//
// Checks:
//  1. IC-only account (only active 'ic' entitlement) visiting /chat lands on /chat?room=ic-chat.
//  2. Desktop sidebar shows IC Short Sellers open, Gainers open (Alerts, Gainers Table, News Feed),
//     Apps showing Reader and Gainer Balloons, and Booker Stock Club / LB / SS / Rockwell / Options locked.
//  3. Opens the Gainers room (read-only: alerts visible, no composer, POST returns 403).
//  4. Opens the Gainers Table (/chat?page=gainers-table) and renders seeded stocks & facts.
//  5. Opens Gainer Balloons (/chat?page=balloons) and loads /api/chat/balloons cleanly.
//  6. Opens the Reader (/chat?page=reader) and renders the seeded book shelf (not blocked).
//  7. Cannot open Booker Stock Club (club, club-recordings), LB (main), or SS (shortscout) via URL or API (403);
//     quad-options includes gainers, gainersTable: true, apps: ['reader', 'balloons'] and excludes club/LB/SS.
//  8. 390px phone viewport shows Gainers + Apps in sidebar and opens Gainers, Table, Balloons, Reader without overflow.
//  9. Revoking 'ic' immediately closes all four on the next request.
//
// CHAT_SHOT_DIR writes PNGs: ic-sidebar-gainers-desktop.png, ic-gainers-table-desktop.png,
// ic-gainer-balloons-desktop.png, ic-reader-desktop.png, ic-sidebar-gainers-phone.png.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3597';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54797';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sha256 = (v) => createHash('sha256').update(v).digest('hex');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sql = async (query, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sql: query, args }),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const parsed = JSON.parse(text);
  return parsed.rows ?? parsed;
};

const shot = async (page, name) => {
  if (!shots) return;
  await sleep(400);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

// Seed IC-only member ("Iris Inner") with ONLY the 'ic' entitlement.
const IC_ACCT = '00000000-0000-4000-8000-000000059710';
await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [IC_ACCT]);
const [{ id: icPersonId }] = await sql(
  `insert into member_people(email, name, chat_account_id) values('iris-597@example.test', 'Iris Inner', $1) returning id`,
  [IC_ACCT],
);
const [{ id: icGrantId }] = await sql(
  `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, 'ic', 'admin') returning id`,
  [icPersonId],
);
await sql(`select longboard_chat_link_member($1, 'Iris Inner', null)`, [IC_ACCT]);
const icToken = randomBytes(32).toString('base64url');
await sql(
  `insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`,
  [sha256(icToken), IC_ACCT],
);

// Seed Gainers alerts & company facts for tickers stubbed by chat-gainer-balloons-preload.mjs.
const nowMs = Date.now();
const alerts = [
  [59701, nowMs - 25 * 60_000, '🚨 CHNA (+148.2%)\nPrice: $2.48\nVolume: 3,800,000\nMarket Cap: 24.8M'],
  [59702, nowMs - 18 * 60_000, '🚨 HKGO (+62.5%)\nPrice: $1.46\nVolume: 2,100,000\nMarket Cap: 5.8M'],
  [59703, nowMs - 11 * 60_000, '🚨 ISRL (+95.0%)\nPrice: $2.15\nVolume: 4,900,000\nMarket Cap: 32.0M'],
  [59704, nowMs - 5 * 60_000, '🚨 USAA (+24.8%)\nPrice: $4.99\nVolume: 1,100,000\nMarket Cap: 1.2B'],
];
for (const [msgId, ts, body] of alerts) {
  await sql(
    `select public.ingest_chat_gainers_alert('-1001234567597', $1, $2::timestamptz, $3)`,
    [msgId, new Date(ts).toISOString(), body],
  );
}
await sql(`select public.save_chat_gainers_facts('CHNA', 'China', 12000000, 9.5, false, 4.2, false)`);
await sql(`select public.save_chat_gainers_float('CHNA', 600000)`);
await sql(`select public.save_chat_gainers_facts('HKGO', 'Hong Kong', 8500000, 6.2, false, 7.8, false)`);
await sql(`select public.save_chat_gainers_float('HKGO', 2000000)`);
await sql(`select public.save_chat_gainers_facts('ISRL', 'Israel', 28000000, 14.0, false, 18.5, false)`);
await sql(`select public.save_chat_gainers_facts('USAA', 'US', 95000000, 24.0, true, 52.1, false)`);
await sql(`select public.save_chat_gainers_float('USAA', 18000000)`);

// Seed two ready EPUB books in reader_books (no cover_path so no external storage fetch needed on shelf).
const BOOK_1 = '59700000-0000-4000-8000-000000000001';
const BOOK_2 = '59700000-0000-4000-8000-000000000002';
await sql(
  `insert into reader_books(id, title, author, format, storage_path, cover_path, byte_size, sort, hidden, ready)
   values
     ($1, 'Three Fables of Aesop', 'Aesop', 'epub', 'books/59700000-0000-4000-8000-000000000001.epub', null, 12345, 1, false, true),
     ($2, 'Short Seller Field Notes', 'Sample Author', 'epub', 'books/59700000-0000-4000-8000-000000000002.epub', null, 23456, 2, false, true)`,
  [BOOK_1, BOOK_2],
);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader', '--enable-webgl'],
});
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

const newPage = async (viewport) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    try { localStorage.setItem('longboard-public-chat-theme-v1', 'light'); } catch {}
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  await page.setViewport(viewport);
  await context.setCookie({ name: 'lb-chat-session', value: icToken, url: base, httpOnly: true });
  return { context, page, errors };
};

try {
  // 1. Default landing room on /chat stays ic-chat.
  const { context, page, errors } = await newPage(DESKTOP);
  await page.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () => location.pathname === '/chat' && new URL(location.href).searchParams.get('room') === 'ic-chat',
    { timeout: 60000 * scale },
  );
  await page.waitForSelector('[data-sidebar-fold="gainers"]', { visible: true, timeout: 60000 * scale });
  await sleep(400);

  // 2. Sidebar shows IC, Gainers (Alerts + Gainers Table + News Feed), Apps (Reader + Gainer Balloons),
  //    and locked Club / LB / SS / Rockwell / Options.
  const navInfo = await page.evaluate(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    const foldState = (key) => {
      const el = nav?.querySelector(`[data-sidebar-fold="${key}"]`);
      return el ? { present: true, locked: el.getAttribute('data-locked') === 'true' } : { present: false, locked: false };
    };
    const lockedProduct = (key) => ({
      heading: foldState(key).present,
      locked: nav.querySelectorAll('a[href="/chat/access?product=' + key + '"][data-locked="true"]').length,
    });
    return {
      more: foldState('more'),
      ic: foldState('ic'),
      gainers: foldState('gainers'),
      club: lockedProduct('club'),
      lb: lockedProduct('lb'),
      ss: lockedProduct('ss'),
      rockwell: lockedProduct('rockwell'),
      options: lockedProduct('options'),
      apps: foldState('apps'),
      hasGainersRow: !!nav?.querySelector('a[href="/chat?room=gainers"]:not([data-locked="true"])'),
      hasGainersTableRow: !!nav?.querySelector('[data-chat-gainers-table]'),
      hasReaderApp: !!nav?.querySelector('[data-chat-app="reader"]'),
      hasBalloonsApp: !!nav?.querySelector('[data-chat-app="balloons"]'),
      hasOpenClubRow: !!nav?.querySelector('a[href="/chat?room=club"]'),
      hasOpenMainRow: !!nav?.querySelector('a[href="/chat?room=main"]'),
      hasOpenSsRow: !!nav?.querySelector('a[href="/chat?room=shortscout"]'),
    };
  });
  assert.deepEqual(navInfo.more, { present: true, locked: false });
  assert.deepEqual(navInfo.ic, { present: true, locked: false }, 'IC group open');
  assert.deepEqual(navInfo.gainers, { present: true, locked: false }, 'Gainers group open');
  assert.deepEqual(navInfo.apps, { present: true, locked: false }, 'Apps section open');
  assert.deepEqual(navInfo.club, { heading: false, locked: 1 }, 'Booker Stock Club locked');
  assert.deepEqual(navInfo.lb, { heading: false, locked: 1 }, 'LB Boardroom locked');
  assert.deepEqual(navInfo.ss, { heading: false, locked: 1 }, 'SS Mastermind locked');
  assert.deepEqual(navInfo.rockwell, { heading: false, locked: 1 }, 'Rockwell Team locked');
  assert.deepEqual(navInfo.options, { heading: false, locked: 1 }, 'The Options Guy locked');
  assert.equal(navInfo.hasGainersRow, true, 'open Gainers Alerts row');
  assert.equal(navInfo.hasGainersTableRow, true, 'open Gainers Table row');
  assert.equal(navInfo.hasReaderApp, true, 'Reader app listed under Apps');
  assert.equal(navInfo.hasBalloonsApp, true, 'Gainer Balloons app listed under Apps');
  assert.equal(navInfo.hasOpenClubRow, false, 'no open club room row');
  assert.equal(navInfo.hasOpenMainRow, false, 'no open main room row');
  assert.equal(navInfo.hasOpenSsRow, false, 'no open shortscout room row');

  // 3. Open the Gainers room: alerts visible, strictly read-only.
  await page.click('#chat-room-navigation a[href="/chat?room=gainers"]');
  await page.waitForFunction(
    () => document.body.innerText.includes('CHNA') && document.body.innerText.includes('HKGO'),
    { timeout: 45000 * scale },
  );
  const gainersComposer = await page.evaluate(() =>
    [...document.querySelectorAll('textarea[aria-label^="Message "]')].some((e) => e.checkVisibility({ visibilityProperty: true })),
  );
  assert.equal(gainersComposer, false, 'Gainers room has no message composer (read-only)');
  const gainersPostStatus = await page.evaluate(async () => {
    const r = await fetch('/api/chat', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room: 'gainers', action: 'send', body: 'blocked' }),
    });
    return r.status;
  });
  assert.equal(gainersPostStatus, 403, 'IC-only gets 403 trying to post in gainers');
  await shot(page, 'ic-sidebar-gainers-desktop');

  // 4. Open Gainers Table.
  await page.click('#chat-room-navigation [data-chat-gainers-table]');
  await page.waitForFunction(
    () =>
      new URL(location.href).searchParams.get('page') === 'gainers-table' &&
      document.body.innerText.includes('CHNA') &&
      document.body.innerText.includes('USAA'),
    { timeout: 45000 * scale },
  );
  await shot(page, 'ic-gainers-table-desktop');

  // 5. Open Gainer Balloons (stub weather route locally as balloons tests do).
  await page.setRequestInterception(true);
  page.on('request', (req) => {
    if (req.url().includes('/api/chat/balloons/weather')) {
      return req.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ condition: 'clear', tempC: 18, place: 'New York, NY', local: false }),
      });
    }
    return req.continue();
  });
  await page.click('#chat-room-navigation [data-chat-app="balloons"]');
  await page.waitForSelector('[data-balloons="app"]', { visible: true, timeout: 60000 * scale });
  await page.waitForFunction(
    () => {
      const root = document.querySelector('[data-balloons="app"]');
      if (!root) return false;
      const err = root.querySelector('[data-balloons-error]');
      if (err && err.checkVisibility()) return false;
      return !!root.querySelector('[data-balloons-canvas], [data-balloons-list]');
    },
    { timeout: 60000 * scale },
  );
  const balloonsApi = await page.evaluate(async () => {
    const r = await fetch('/api/chat/balloons');
    return { status: r.status, body: await r.json() };
  });
  assert.equal(balloonsApi.status, 200, 'IC-only gets 200 from /api/chat/balloons');
  assert(balloonsApi.body.stocks?.length >= 3, 'balloons feed includes seeded gainers stocks');
  await sleep(1200);
  await shot(page, 'ic-gainer-balloons-desktop');

  // 6. Open the Reader.
  await page.click('#chat-room-navigation [data-chat-app="reader"]');
  await page.waitForSelector('[data-reader-library]', { visible: true, timeout: 45000 * scale });
  await page.waitForFunction(
    () =>
      document.body.innerText.includes('Three Fables of Aesop') &&
      document.body.innerText.includes('Short Seller Field Notes'),
    { timeout: 45000 * scale },
  );
  assert.equal(await page.$('[data-reader-blocked]'), null, 'Reader is NOT blocked for IC-only');
  const readerApi = await page.evaluate(async () => {
    const r = await fetch('/api/chat/reader/books');
    return { status: r.status, body: await r.json() };
  });
  assert.equal(readerApi.status, 200, 'IC-only gets 200 from /api/chat/reader/books');
  assert.equal(readerApi.body.books.length, 2, 'Reader shelf returns both seeded books');
  await shot(page, 'ic-reader-desktop');

  // 7. Negative checks: cannot open Booker Stock Club, LB, or SS rooms; quad-options matches.
  const apiChecks = await page.evaluate(async () => {
    const out = {};
    for (const room of ['club', 'club-recordings', 'webinars', 'main', 'shortscout', 'rockwell', 'options-alerts', 'social']) {
      out[room] = (await fetch(`/api/chat/history?room=${room}`)).status;
    }
    out.clubPick = (await fetch('/api/chat/club/pick')).status;
    out.gainersTable = (await fetch('/api/chat/gainers/table')).status;
    const qo = await fetch('/api/chat/quad-options');
    out.quadStatus = qo.status;
    out.quad = await qo.json();
    return out;
  });
  for (const forbidden of ['club', 'club-recordings', 'webinars', 'main', 'shortscout', 'rockwell', 'options-alerts', 'social']) {
    assert.equal(apiChecks[forbidden], 403, `IC-only gets 403 on ${forbidden} history`);
  }
  assert.equal(apiChecks.clubPick, 403, 'IC-only gets 403 on /api/chat/club/pick');
  assert.equal(apiChecks.gainersTable, 200, 'IC-only gets 200 on /api/chat/gainers/table');
  assert.equal(apiChecks.quadStatus, 200, 'IC-only gets 200 on /api/chat/quad-options');
  assert.equal(apiChecks.quad.gainersTable, true, 'quad-options enables gainersTable');
  assert.deepEqual(apiChecks.quad.apps, ['reader', 'live-chart', 'balloons', 'superstar', 'crossword'], 'quad-options enables reader, the Live Chart and balloons (and Superstar Shorts and the Crossword, open to every member)');
  assert.equal(apiChecks.quad.rooms.includes('gainers'), true, 'quad-options rooms includes gainers');
  for (const forbidden of ['club', 'club-recordings', 'main', 'shortscout']) {
    assert.equal(apiChecks.quad.rooms.includes(forbidden), false, `quad-options rooms excludes ${forbidden}`);
  }

  // Direct URL navigation to club/main/shortscout redirects away to ic-chat.
  for (const forbidden of ['club', 'main', 'shortscout']) {
    await page.goto(`${base}/chat?room=${forbidden}`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => location.pathname === '/chat' && new URL(location.href).searchParams.get('room') === 'ic-chat',
      { timeout: 45000 * scale },
    );
  }
  assert.deepEqual(errors, [], `desktop errors: ${errors.join('; ')}`);
  await context.close();

  // 8. 390px phone viewport: sidebar list shows Gainers + Gainers Table + Reader + Gainer Balloons; no horizontal overflow.
  {
    const phone = await newPage(PHONE);
    await phone.page.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
    await phone.page.waitForFunction(
      () => [...document.querySelectorAll('button[aria-label="Back to all chats"]')].some((e) => e.checkVisibility({ visibilityProperty: true })),
      { timeout: 60000 * scale },
    );
    await sleep(400);
    const backBtn = await phone.page.evaluateHandle(() =>
      [...document.querySelectorAll('button[aria-label="Back to all chats"]')].find((e) => e.checkVisibility({ visibilityProperty: true })) ?? null,
    );
    assert(backBtn.asElement(), 'phone back-to-all-chats button visible');
    await backBtn.asElement().tap();
    await phone.page.waitForFunction(
      () => [...document.querySelectorAll('[data-sidebar-fold="gainers"]')].some((e) => e.checkVisibility({ visibilityProperty: true })),
      { timeout: 30000 * scale },
    );
    await sleep(400);
    const phoneNav = await phone.page.evaluate(() => {
      const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
      return {
        overflow: document.documentElement.scrollWidth > window.innerWidth,
        gainersOpen: !!nav?.querySelector('a[href="/chat?room=gainers"]:not([data-locked="true"])'),
        gainersTable: !!nav?.querySelector('[data-chat-gainers-table]'),
        reader: !!nav?.querySelector('[data-chat-app="reader"]'),
        balloons: !!nav?.querySelector('[data-chat-app="balloons"]'),
        clubLocked: !!nav?.querySelector('a[href="/chat/access?product=club"][data-locked="true"]'),
      };
    });
    assert.deepEqual(phoneNav, {
      overflow: false,
      gainersOpen: true,
      gainersTable: true,
      reader: true,
      balloons: true,
      clubLocked: true,
    }, '390px phone room list shows Gainers + Table + Reader + Balloons unlocked and Club locked with no overflow');
    await phone.page.evaluate(() => {
      document.querySelector('[data-sidebar-fold="gainers"]')?.scrollIntoView({ block: 'center' });
    });
    await shot(phone.page, 'ic-sidebar-gainers-phone');

    // Open Gainers Table and Reader on 390px phone and verify zero horizontal overflow.
    await phone.page.goto(`${base}/chat?page=gainers-table`, { waitUntil: 'domcontentloaded' });
    await phone.page.waitForFunction(() => document.body.innerText.includes('CHNA'), { timeout: 45000 * scale });
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, '390px Gainers Table has no horizontal overflow');

    await phone.page.goto(`${base}/chat?page=reader`, { waitUntil: 'domcontentloaded' });
    await phone.page.waitForSelector('[data-reader-library]', { visible: true, timeout: 45000 * scale });
    await phone.page.waitForFunction(() => document.body.innerText.includes('Three Fables of Aesop'), { timeout: 45000 * scale });
    assert.equal(await phone.page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth), false, '390px Reader shelf has no horizontal overflow');

    assert.deepEqual(phone.errors, [], `phone errors: ${phone.errors.join('; ')}`);
    await phone.context.close();
  }

  // 9. Revoking 'ic' immediately closes all four on the next request.
  await sql(`update member_entitlements set revoked_at = now(), revoked_by = 'admin' where id = $1`, [icGrantId]);
  const revoked = await newPage(DESKTOP);
  await revoked.page.goto(`${base}/chat/login`, { waitUntil: 'domcontentloaded' });
  const afterRevoke = await revoked.page.evaluate(async () => ({
    gainersHistory: (await fetch('/api/chat/history?room=gainers')).status,
    gainersTable: (await fetch('/api/chat/gainers/table')).status,
    balloons: (await fetch('/api/chat/balloons')).status,
    readerBooks: (await fetch('/api/chat/reader/books')).status,
  }));
  for (const [name, status] of Object.entries(afterRevoke)) {
    assert(status === 401 || status === 403, `after revoking ic, ${name} must be refused (got ${status})`);
  }
  await revoked.context.close();

  console.log('PASS #597 chat-ic-gainers-reader browser test: IC-only sees Gainers/Table/Balloons/Reader on desktop & 390px phone, cannot open Club/LB/SS, and loses all four on revoke.');
} finally {
  await browser.close();
}
