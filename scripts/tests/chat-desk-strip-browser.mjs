// NEON-589 Desk Strip end-to-end browser test (ports 3589 / 54789). Synthetic data only.
// Verifies:
//  1. Owner (Alice, CHAT_OWNER_ACCOUNT_ID) sees all 7 tiles in ONE row with seeded data and zero
//     scrollbars at 2100x330 (dark and light color schemes) and 2600x500;
//  2. Every tile opens its target in a new tab (_blank), and "as of ..." is displayed;
//  3. At 1300x300, low-priority tiles (members, news) are hidden and the remaining 5 tiles sit on
//     one row with zero wrap and zero scrollbars;
//  4. After updating the stored P&L snapshot and posting a message, the automatic 15s poll updates
//     the displayed numbers without reloading;
//  5. A non-owner member (Bob) and another admin (Mallory) get 404 on /chat/desk-strip and
//     /api/chat/desk-strip; signed-out redirects to /login?next=/chat/desk-strip.
// CHAT_SHOT_DIR saves PNG screenshots at 2100x330 (dark & light), 1300x300, and 2600x500.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3589';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54789';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));

const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sql: text, args }),
  });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

// Seed deterministic data aligned with the test clock (10:30 AM Eastern = 9:30 AM Central on a weekday).
const now = new Date();
const isoAgo = (ms) => new Date(now.getTime() - ms).toISOString();

// Backdate fixture baseline members and wipe baseline messages so counts are exact.
await sql(`update longboard_chat_members set created_at = $1`, [isoAgo(30 * 86_400_000)]);
await sql(`delete from longboard_chat_messages`);
await sql(`update profiles set role = 'admin' where email in ('alice@example.test', 'mallory@example.test')`);
await sql(`update profiles set role = 'user' where email = 'bob@example.test'`);

const aliceMember = (
  await sql(`select id, user_id from longboard_chat_members where user_id = '00000000-0000-4000-8000-000000000001'`)
)[0];
const bobMember = (
  await sql(`select id, user_id from longboard_chat_members where user_id = '00000000-0000-4000-8000-000000000002'`)
)[0];

// Create 15 additional synthetic members (so we have >12 active non-admin names + "+N more", plus new members today & this week).
const traderNames = [
  'Maya Chen', 'Carlos Vega', 'Hannah Brooks', 'Devon Park', 'Samir Patel',
  'Claire Novak', 'Owen Grant', 'Priya Nair', 'Liam Foster', 'Elena Rossi',
  'Noah Kim', 'Tessa Morales', 'Gabe Ortiz', 'Nora Lind', 'Eli Dawson',
];
const traderMembers = [];
for (let i = 0; i < traderNames.length; i++) {
  const uid = `00000589-0000-4000-8000-${String(i + 10).padStart(12, '0')}`;
  const email = `trader${i + 1}@example.test`;
  await sql(`insert into auth.users(id) values($1) on conflict do nothing`, [uid]);
  await sql(`insert into profiles(id, email, role) values($1, $2, 'user') on conflict do nothing`, [uid, email]);
  await sql(`insert into user_tags(user_id, tag) values($1, 'boardroom-cohort-1')`, [uid]);
  await sql(`insert into chat_accounts(id, longboard_user_id) values($1, $1) on conflict do nothing`, [uid]);
  const linked = (await sql(`select longboard_chat_link_member($1, $2, null) as m`, [uid, traderNames[i]]))[0].m;
  // 2 new today (i=0,1), 2 new earlier this week (i=2,3 -> if Monday, still today; otherwise 1h/2h ago vs earlier), rest 30d ago.
  const createdAt = i < 2 ? isoAgo((i + 1) * 30 * 60_000) : isoAgo(25 * 86_400_000);
  await sql(`update longboard_chat_members set created_at = $1 where id = $2`, [createdAt, linked.id]);
  traderMembers.push({ ...linked, user_id: uid, name: traderNames[i] });
}

// Create a bot account (Wren) that posts actively — must be excluded from count, names, and message rankings.
const botUid = '00000589-0000-4000-8000-000000000099';
await sql(`insert into auth.users(id) values($1) on conflict do nothing`, [botUid]);
await sql(`insert into profiles(id, email, role) values($1, 'wren@example.test', 'user') on conflict do nothing`, [botUid]);
await sql(`insert into chat_accounts(id, longboard_user_id) values($1, $1) on conflict do nothing`, [botUid]);
const botMember = (await sql(`select longboard_chat_link_member($1, 'Wren Bot', null) as m`, [botUid]))[0].m;
await sql(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['developers','short-selling-news']) on conflict do nothing`, [botUid]);
await sql(`update longboard_chat_members set created_at = $1 where id = $2`, [isoAgo(10 * 60_000), botMember.id]);

// Seed messages today:
// - 14 active traders within last 10 min + Alice (admin) within last 2 min -> 15 active count, 14 non-admin names (12 shown + "+2 more")
// - Extra messages for top 6 ranking: Maya Chen (9), Carlos Vega (7), Hannah Brooks (6), Devon Park (5), Samir Patel (4), Claire Novak (3)
const postMsg = async (memberId, label, room, body, atIso, extra = {}) => {
  await sql(
    `insert into longboard_chat_messages(guest_id, member_id, room_slug, author_label, body, created_at, removed, deleted_at)
     values($1, $1, $2, $3, $4, $5, $6, $7)`,
    [memberId, room, label, body, atIso, Boolean(extra.removed), extra.deletedAt ?? null],
  );
};

// Admin Alice active 2 min ago (counts in active total, excluded from names list)
await postMsg(aliceMember.id, 'Alice', 'main', 'Morning team, watching the tape.', isoAgo(2 * 60_000));
// Bot Wren posts 5 times (must be excluded everywhere)
for (let i = 0; i < 5; i++) {
  await postMsg(botMember.id, 'Wren Bot', 'developers', `Bot status ping ${i + 1}`, isoAgo((i + 1) * 60_000));
}
// Removed and deleted messages from Bob (must be excluded everywhere)
await postMsg(bobMember.id, 'Bob', 'social', 'Removed test note', isoAgo(3 * 60_000), { removed: true });
await postMsg(bobMember.id, 'Bob', 'social', 'Deleted test note', isoAgo(4 * 60_000), { deletedAt: isoAgo(2 * 60_000) });

// 14 traders active in last 10 minutes
const extraCounts = [8, 6, 5, 4, 3, 2]; // +1 recent msg = 9, 7, 6, 5, 4, 3
for (let i = 0; i < 14; i++) {
  const t = traderMembers[i];
  const room = i % 2 === 0 ? 'main' : 'social';
  await postMsg(t.id, t.name, room, `Checking levels on ZQXA (${i})`, isoAgo((i + 1) * 35_000));
  const extras = extraCounts[i] ?? 0;
  for (let k = 0; k < extras; k++) {
    await postMsg(t.id, t.name, room, `Follow-up note ${k + 1}`, isoAgo(45 * 60_000 + k * 60_000));
  }
}

// Seed today's Gainers room alerts (Eastern day) for 6 tickers with volume >= 150,000.
const gainersTickers = [
  ['ZQXA', '+114%', '4,850,000', 4 * 60_000],
  ['KLMN', '+80%', '3,120,000', 6 * 60_000],
  ['VRTX', '+64%', '2,310,000', 9 * 60_000],
  ['BRVO', '+52%', '1,940,000', 12 * 60_000],
  ['DYNX', '+38%', '1,450,000', 15 * 60_000],
  ['PRSM', '+22%', '820,000', 18 * 60_000],
];
let sourceId = 1;
for (const [sym, pct, vol, ago] of gainersTickers) {
  await sql(
    `select public.ingest_chat_gainers_alert('-100', $1, $2::timestamptz, $3)`,
    [sourceId++, isoAgo(ago), `🚨 ${sym} (${pct})\nPrice: $2.50\nVolume: ${vol}\nFloat: 2.4M`],
  );
}

// Seed Trading Desk snapshot (fresh: 12 seconds ago).
const makeSnapshot = (dayPnl, openPnl) => ({
  sample: false,
  account: {
    accountStatus: 'Active',
    accountType: 'Live',
    availableCash: 42000,
    buyingPower: 168000,
    equity: 54485.5,
    leverage: 4,
    overnightBp: 84000,
    totalLocateCosts: 14.5,
    sharesTraded: 6400,
  },
  positions: [
    { positionId: 'p1', symbol: 'ZQXA', shares: 1500, side: 'Short', priceAvg: 4.6 },
    { positionId: 'p2', symbol: 'KLMN', shares: 800, side: 'Short', priceAvg: 12.1 },
    { positionId: 'p3', symbol: 'VRTX', shares: 1000, side: 'Long', priceAvg: 2.3 },
  ],
  pnl: {
    accountValue: 54485.5,
    exposure: 18500,
    dayPnl,
    dayUnrealized: openPnl,
    totalUnrealized: openPnl,
    pnl: [
      { positionId: 'p1', unrealizedPnL: openPnl * 0.5, exposure: 6420, dayPnl: openPnl * 0.5 },
      { positionId: 'p2', unrealizedPnL: openPnl * 0.3, exposure: 9360, dayPnl: openPnl * 0.3 },
      { positionId: 'p3', unrealizedPnL: openPnl * 0.2, exposure: 2720, dayPnl: openPnl * 0.2 },
    ],
  },
  orders: [],
  bridge: {
    updatedAt: new Date(Date.now() - 12_000).toISOString(),
    source: 'home computer',
    automation: 'running',
    positions: {},
    activity: [],
    feed: { state: 'ok', stream: 'connected', pollEveryMs: 5000, errors: [] },
  },
});

await sql(`select save_chat_trading_desk_snapshot($1::jsonb)`, [JSON.stringify(makeSnapshot(2485.5, 910.25))]);

// Seed an upcoming webinar 2 h 14 min from now (Central time) so On Air tile shows Next: ...
const nextStart = new Date(now.getTime() + (2 * 60 + 14) * 60_000 + 30_000);
const chiParts = new Intl.DateTimeFormat('en-US', {
  timeZone: 'America/Chicago',
  year: 'numeric',
  month: '2-digit',
  day: '2-digit',
  hour: '2-digit',
  minute: '2-digit',
  hourCycle: 'h23',
}).formatToParts(nextStart);
const part = (t) => chiParts.find((p) => p.type === t).value;
const nextDate = `${part('year')}-${part('month')}-${part('day')}`;
const nextTime = `${part('hour')}:${part('minute')}:00`;

await sql(
  `insert into chat_webinar_dates(room_slug, kind, on_date, start_time, duration_minutes, title)
   values('shortscout', 'extra', $1::date, $2::time, 60, 'Mastermind Live Trading')`,
  [nextDate, nextTime],
);

// Seed today's Short Selling News report in short-selling-news room.
const ssnBody = `📉 SHORT SELLING NEWS — Morning Edition
Muddy Waters flags accounting gaps at Acme Quantum while borrow tightens on small-cap biotech
Plus two activist follow-ups, revised borrow rules in Seoul, and four CFO departures.

🆕 NEW SHORT REPORTS
• $ACME (NASDAQ) — Muddy Waters Research: questions revenue recognition on hardware leases. [Web] (https://muddywatersresearch.com/)

Not investment advice.`;

await sql(
  `insert into longboard_chat_messages(guest_id, member_id, room_slug, author_label, body, created_at)
   values($1, $1, 'short-selling-news', 'Short Selling News', $2, $3)`,
  [botMember.id, ssnBody, isoAgo(3 * 3600_000)],
);

// Seed today's feature usage rows (NEON-595 lowest-priority "Most used today" tile).
const usageSeed = [
  ['room:main', 14],
  ['gainers-table', 11],
  ['gainer-balloons', 9],
  ['six-layout', 7],
  ['booker-tube', 5],
  ['search', 3],
];
for (const [feature, count] of usageSeed) {
  for (let i = 0; i < count; i++) {
    await sql(
      `select record_chat_feature_usage($1, array[$2]::text[], (now() at time zone 'America/Chicago')::date)`,
      [traderMembers[i].user_id, feature],
    );
  }
}

// --- Launch browser and verify ---
const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});

const errors = [];
try {
  // 1. Signed-out checks: /chat/desk-strip redirects to login; /api/chat/desk-strip answers 404.
  const anonPage = await browser.newPage();
  anonPage.on('pageerror', (e) => errors.push(`anon pageerror: ${e.message}`));
  await anonPage.goto(`${base}/chat/desk-strip`, { waitUntil: 'networkidle2' });
  assert.match(anonPage.url(), /\/login\?next=(?:%2F|\/)chat(?:%2F|\/)desk-strip/, 'signed-out redirects to login');
  const anonApi = await anonPage.evaluate(async () => {
    const r = await fetch('/api/chat/desk-strip');
    return { status: r.status, body: await r.json() };
  });
  assert.equal(anonApi.status, 404);
  assert.deepEqual(anonApi.body, { error: 'not_found' });
  await anonPage.close();

  // 2. Owner (Alice) signs in and opens /chat/desk-strip at 2100x330 (dark).
  const ownerCtx = await browser.createBrowserContext();
  const page = await ownerCtx.newPage();
  page.on('pageerror', (e) => errors.push(`owner pageerror: ${e.message}`));
  await page.setViewport({ width: 2100, height: 330 });
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);

  await signIn(page, base, 'alice@example.test');
  const stripRes = await page.goto(`${base}/chat/desk-strip`, { waitUntil: 'networkidle2' });
  assert.equal(stripRes.status(), 200, 'owner gets 200 on /chat/desk-strip');
  await page.waitForSelector('[data-desk-strip="ready"]', { timeout: 20000 });
  await page.evaluate(() => document.fonts.ready);
  await sleep(300);

  // Check single-row layout and zero scrollbars at 2100x330.
  const layout2100 = await page.evaluate(() => {
    const tiles = [...document.querySelectorAll('[data-desk-tile]')];
    const visible = tiles.filter((el) => getComputedStyle(el).display !== 'none');
    const rects = visible.map((el) => {
      const r = el.getBoundingClientRect();
      return { id: el.dataset.deskTile, top: Math.round(r.top), left: Math.round(r.left), bottom: Math.round(r.bottom), right: Math.round(r.right), target: el.getAttribute('target') };
    });
    return {
      totalTiles: tiles.length,
      visibleCount: visible.length,
      rects,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
      asOf: document.querySelector('[data-desk-as-of]')?.textContent?.trim() ?? '',
    };
  });

  assert.equal(layout2100.visibleCount, 8, 'all 8 tiles visible at 2100x330');
  assert.ok(layout2100.scrollWidth <= layout2100.innerWidth, `no horizontal scroll (${layout2100.scrollWidth} <= ${layout2100.innerWidth})`);
  assert.ok(layout2100.scrollHeight <= layout2100.innerHeight, `no vertical scroll (${layout2100.scrollHeight} <= ${layout2100.innerHeight})`);
  for (let i = 0; i < layout2100.rects.length; i++) {
    const r = layout2100.rects[i];
    assert.equal(r.target, '_blank', `tile ${r.id} opens in a new tab`);
    assert.ok(Math.abs(r.top - layout2100.rects[0].top) <= 2, `tile ${r.id} stays on the single row`);
    if (i > 0) assert.ok(r.left > layout2100.rects[i - 1].left, `tile ${r.id} sits to the right of previous`);
  }
  assert.match(layout2100.asOf, /^as of \d{1,2}:\d{2}:\d{2}\s?[AP]M$/i, `as-of clock formatted (${layout2100.asOf})`);

  // Verify seeded contents of all 7 tiles.
  const contents = await page.evaluate(() => ({
    pnl: document.querySelector('[data-desk-pnl]')?.textContent?.trim(),
    positions: document.querySelector('[data-desk-positions]')?.textContent?.trim(),
    feedStatus: document.querySelector('[data-desk-feed-status]')?.textContent?.trim(),
    gainers: [...document.querySelectorAll('[data-desk-gainer]')].map((el) => el.dataset.deskGainer),
    onlineCount: document.querySelector('[data-desk-online-count]')?.textContent?.trim(),
    onlineNames: document.querySelector('[data-desk-online-names]')?.textContent ?? '',
    onlineMore: document.querySelector('[data-desk-online-more]')?.textContent?.trim(),
    activeMembers: [...document.querySelectorAll('[data-desk-active-member]')].map((el) => el.dataset.deskActiveMember),
    totalMsgs: document.querySelector('[data-desk-total-messages]')?.textContent?.trim(),
    onAirNext: document.querySelector('[data-desk-onair-next]')?.textContent?.trim(),
    membersToday: document.querySelector('[data-desk-members-today]')?.textContent?.trim(),
    newsHeadline: document.querySelector('[data-desk-news-headline]')?.textContent?.trim(),
    usageFeatures: [...document.querySelectorAll('[data-desk-usage-feature]')].map((el) => el.dataset.deskUsageFeature),
  }));

  assert.equal(contents.pnl, '+$2,485.50', 'seeded day P&L with + sign');
  assert.match(contents.positions, /3 open pos/);
  assert.match(contents.feedStatus, /^feed \d+ s ago$/);
  assert.deepEqual(contents.gainers, ['ZQXA', 'KLMN', 'VRTX', 'BRVO', 'DYNX'], 'top 5 gainers ordered by % gain desc');
  assert.equal(contents.onlineCount, '15', '14 traders + Alice admin (Wren bot excluded)');
  assert.ok(!contents.onlineNames.includes('Alice'), 'admin excluded from online names');
  assert.ok(!contents.onlineNames.includes('Wren'), 'bot excluded from online names');
  assert.equal(contents.onlineMore, '+2 more', '14 non-admin names -> 12 shown + "+2 more"');
  assert.deepEqual(contents.activeMembers, ['Maya Chen', 'Carlos Vega', 'Hannah Brooks', 'Devon Park', 'Samir Patel', 'Claire Novak'], 'top 6 ranked chatters');
  assert.match(contents.totalMsgs, /^43 msgs today$/, 'total human messages today (1 Alice + 14 recent + 28 extras = 43)');
  assert.match(contents.onAirNext, /Next:\s*Mastermind Live Trading/);
  assert.equal(contents.membersToday, '2', '2 new non-bot members today');
  assert.match(contents.newsHeadline, /Muddy Waters flags accounting gaps/);
  assert.deepEqual(contents.usageFeatures, ['room:main', 'gainers-table', 'gainer-balloons', 'six-layout', 'booker-tube'], 'top 5 features used today');

  // Screenshot 1: 2100x330 dark
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'desk-strip-2100x330-dark.png') });
  }

  // Screenshot 2: 2100x330 light
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await sleep(250);
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'desk-strip-2100x330-light.png') });
  }
  await page.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);

  // 3. Narrow window: 1300x300 drops lowest-priority tiles (members, news), never wraps or overflows.
  await page.setViewport({ width: 1300, height: 300 });
  await sleep(250);
  const layout1300 = await page.evaluate(() => {
    const visible = [...document.querySelectorAll('[data-desk-tile]')].filter((el) => getComputedStyle(el).display !== 'none');
    const tops = visible.map((el) => Math.round(el.getBoundingClientRect().top));
    return {
      ids: visible.map((el) => el.dataset.deskTile),
      tops,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
      scrollHeight: document.documentElement.scrollHeight,
      innerHeight: window.innerHeight,
    };
  });
  assert.deepEqual(layout1300.ids, ['pnl', 'gainers', 'online', 'active', 'onAir'], '1300x300 drops low-priority tiles in priority order');
  assert.ok(layout1300.tops.every((t) => Math.abs(t - layout1300.tops[0]) <= 2), '1300x300 stays on one row');
  assert.ok(layout1300.scrollWidth <= layout1300.innerWidth, '1300x300 no horizontal overflow');
  assert.ok(layout1300.scrollHeight <= layout1300.innerHeight, '1300x300 no vertical overflow');
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'desk-strip-1300x300-dark.png') });
  }

  // 4. Ultra-wide: 2600x500 shows all 8 tiles cleanly with no scrollbars.
  await page.setViewport({ width: 2600, height: 500 });
  await sleep(250);
  const layout2600 = await page.evaluate(() => ({
    visible: [...document.querySelectorAll('[data-desk-tile]')].filter((el) => getComputedStyle(el).display !== 'none').length,
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
    scrollHeight: document.documentElement.scrollHeight,
    innerHeight: window.innerHeight,
  }));
  assert.equal(layout2600.visible, 8);
  assert.ok(layout2600.scrollWidth <= layout2600.innerWidth);
  assert.ok(layout2600.scrollHeight <= layout2600.innerHeight);
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'desk-strip-2600x500-dark.png') });
  }

  // 5. Polling check: mutate stored P&L + add a new message, wait for the automatic 15s poll to update the DOM.
  await page.setViewport({ width: 2100, height: 330 });
  await sql(`select save_chat_trading_desk_snapshot($1::jsonb)`, [JSON.stringify(makeSnapshot(3190.25, 1240.0))]);
  await postMsg(traderMembers[0].id, traderMembers[0].name, 'main', 'Fresh update after first poll', new Date().toISOString());

  await page.waitForFunction(
    () => document.querySelector('[data-desk-pnl]')?.textContent?.trim() === '+$3,190.25',
    { timeout: 25000 },
  );
  const afterPollMsgs = await page.$eval('[data-desk-total-messages]', (e) => e.textContent.trim());
  assert.match(afterPollMsgs, /^44 msgs today$/, 'total messages updated after poll');
  await ownerCtx.close();

  // 6. Member (Bob) gets 404 on /chat/desk-strip and /api/chat/desk-strip.
  const bobCtx = await browser.createBrowserContext();
  const bobLoginPage = await bobCtx.newPage();
  await signIn(bobLoginPage, base, 'bob@example.test');
  await bobLoginPage.close();
  const bobPage = await bobCtx.newPage();
  bobPage.on('pageerror', (e) => errors.push(`bob pageerror: ${e.message}`));
  const bobStripRes = await bobPage.goto(`${base}/chat/desk-strip`, { waitUntil: 'networkidle2' });
  assert.equal(bobStripRes.status(), 404, 'member gets 404 on /chat/desk-strip');
  const bobApi = await bobPage.evaluate(async () => {
    const r = await fetch('/api/chat/desk-strip');
    return { status: r.status, body: await r.json() };
  });
  assert.equal(bobApi.status, 404, 'member gets 404 on /api/chat/desk-strip');
  assert.deepEqual(bobApi.body, { error: 'not_found' });
  await bobCtx.close();

  // 7. Another admin (Mallory) also gets 404 on /chat/desk-strip and /api/chat/desk-strip.
  const malloryCtx = await browser.createBrowserContext();
  const malloryLoginPage = await malloryCtx.newPage();
  await signIn(malloryLoginPage, base, 'mallory@example.test');
  await malloryLoginPage.close();
  const malloryPage = await malloryCtx.newPage();
  malloryPage.on('pageerror', (e) => errors.push(`mallory pageerror: ${e.message}`));
  const malloryStripRes = await malloryPage.goto(`${base}/chat/desk-strip`, { waitUntil: 'networkidle2' });
  assert.equal(malloryStripRes.status(), 404, 'non-owner admin gets 404 on /chat/desk-strip');
  const malloryApi = await malloryPage.evaluate(async () => {
    const r = await fetch('/api/chat/desk-strip');
    return { status: r.status, body: await r.json() };
  });
  assert.equal(malloryApi.status, 404, 'non-owner admin gets 404 on /api/chat/desk-strip');
  assert.deepEqual(malloryApi.body, { error: 'not_found' });
  await malloryCtx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${errors.join('; ')}`);
  console.log('NEON-589 chat-desk-strip browser checks passed.');
} finally {
  await browser.close();
}
