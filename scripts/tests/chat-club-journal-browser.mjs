// The members' Stock Club journal (/chat/club-journal) browser test (ports 3764 / 54964). Synthetic
// people and alerts; the charts are the journal's own (content/club-journal), so the alerts sit on
// the journal's days.
// Verifies:
//  1. A club member (a Booker Stock Club buyer, no other membership) sees the Journal link at the top
//     of the Booker Stock Club room, and it opens the journal: days newest first, each day's alerts in
//     posting order with the Central and Eastern time, the chart (sent privately by the members'
//     route), the halt note; no "by hand" and no admin address anywhere. The admin page and the admin
//     chart route stay closed to them.
//  2. The same on a 390px phone: the link sits in a bar under the room's header, the page fits.
//  3. A signed-in member without the club (IC Short Sellers only) has no Journal link, is sent from
//     the page to the "get access" page with no journal in what they were sent, and gets an empty 404
//     from the chart route.
//  4. A signed-out visitor is sent to the sign-in and gets an empty 404 from the chart route.
//  When CHAT_SHOT_DIR is set: journal-desktop.png, journal-phone.png, and the top of the room with the
//  link (journal-link-desktop.png, journal-link-phone.png).
import assert from 'node:assert/strict';
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3764';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54964';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const sha256 = (value) => createHash('sha256').update(value).digest('hex');

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

// A chat sign-in for a made-up person whose only access is the entitlements listed.
const seedMemberSession = async (acctId, email, name, entitlements) => {
  await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [acctId]);
  const [{ id: personId }] = await sql(`insert into member_people(email, name, chat_account_id) values($1, $2, $3) returning id`, [email, name, acctId]);
  for (const key of entitlements) await sql(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [personId, key]);
  await sql(`select longboard_chat_link_member($1, $2, null)`, [acctId, name]);
  const token = randomBytes(32).toString('base64url');
  await sql(`insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`, [sha256(token), acctId]);
  return token;
};
const clubToken = await seedMemberSession('00000000-0000-4000-8000-000000076401', 'club-buyer@example.test', 'Club Buyer', ['gainers', 'club-room', 'reader']);
const icToken = await seedMemberSession('00000000-0000-4000-8000-000000076402', 'ic-only@example.test', 'IC Member', ['ic']);

await sql(`delete from chat_club_picks`);
const pick = (day, ticker, time, source = 'auto') =>
  sql(`insert into chat_club_picks (message_id, day, ticker, source, data, created_at) values ($1, $2, $3, $4, '{}'::jsonb, $5)`, [randomUUID(), day, ticker, source, `${day}T${time}:00Z`]);
// 12:45 UTC in December is 6:45 AM Central, 7:45 AM Eastern. Inserted out of order.
await pick('2026-12-18', 'CNEY', '15:40', 'admin');
await pick('2026-12-21', 'CSBR', '12:45');
await pick('2026-12-18', 'JUNS', '12:45');
await pick('2026-12-17', 'WIMI', '12:45', 'admin');
await pick('2026-12-10', 'ABCD', '12:45');
const DAYS = ['2026-12-21', '2026-12-18', '2026-12-17', '2026-12-10'];
const TICKERS = ['CSBR', 'JUNS', 'CNEY', 'WIMI', 'ABCD'];
const T = '6:45 AM CT (7:45 AM ET)';
const chartSrc = (day, ticker) => `/api/chat/club/journal/chart/${day}/${ticker}`;
const adminChartSrc = (day, ticker) => `/api/admin/stock-club-alerts/chart/${day}/${ticker}`;
const EXPECTED = [
  { day: '2026-12-21', alerts: [{ line: `CSBR ${T}`, note: null, chart: chartSrc('2026-12-21', 'CSBR') }] },
  { day: '2026-12-18', alerts: [{ line: `JUNS ${T}`, note: null, chart: chartSrc('2026-12-18', 'JUNS') }, { line: 'CNEY 9:40 AM CT (10:40 AM ET)', note: 'Halted, not reopened. No chart.', chart: null }] },
  { day: '2026-12-17', alerts: [{ line: `WIMI ${T}`, note: null, chart: chartSrc('2026-12-17', 'WIMI') }] },
  { day: '2026-12-10', alerts: [{ line: `ABCD ${T}`, note: null, chart: null }] },
];

const fetchChart = (page, src) =>
  page.evaluate(async (u) => {
    const r = await fetch(u);
    return { status: r.status, type: r.headers.get('content-type'), cache: r.headers.get('cache-control'), bytes: (await r.arrayBuffer()).byteLength };
  }, src);
const read = (page) =>
  page.$$eval('[data-testid="club-alerts-day"]', (days) =>
    days.map((d) => ({
      day: d.dataset.day,
      alerts: [...d.querySelectorAll('[data-testid="club-alert"]')].map((a) => ({
        line: a.querySelector('p').innerText.trim().replace(/\s+/g, ' '),
        note: a.querySelector('[data-testid="club-alert-note"]')?.innerText.trim() ?? null,
        chart: a.querySelector('[data-testid="club-alert-chart"]')?.getAttribute('href') ?? null,
      })),
    })),
  );
// Lazy pictures load as they come into view: load them all, and make sure each one really drew.
const loadCharts = async (page) => {
  await page.$$eval('[data-testid="club-alert-chart"] img', (imgs) => imgs.forEach((img) => (img.loading = 'eager')));
  await page.waitForFunction(() => [...document.querySelectorAll('[data-testid="club-alert-chart"] img')].every((img) => img.complete && img.naturalWidth > 0), { timeout: 60000 * scale });
  await page.$$eval('[data-testid="club-alert-chart"] img', (imgs) => Promise.all(imgs.map((img) => img.decode())));
};
const visibleLinks = (page) => page.$$eval('[data-club-journal-link]', (links) => links.filter((a) => a.checkVisibility()).map((a) => [a.dataset.clubJournalLink, a.getAttribute('href'), a.innerText.trim()]));
const checkJournal = async (page, who) => {
  await page.waitForSelector('[data-testid="club-alerts-days"]', { timeout: 90000 * scale });
  assert.equal(new URL(page.url()).pathname, '/chat/club-journal');
  assert.deepEqual(await read(page), EXPECTED, `${who}: days newest first, alerts in posting order, times, charts, the halt note`);
  const html = await page.content();
  for (const word of ['by hand', 'byHand', '/api/admin/', '/admin']) assert(!html.includes(word), `${who}: the page never says "${word}"`);
  assert.equal(await page.$eval('h1', (h) => h.innerText.trim()), 'Journal');
  await loadCharts(page);
  assert.equal((await page.$$('[data-testid="club-alert-chart"] img')).length, 3, `${who}: three charts drawn`);
};

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const open = async (viewport, token) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.setDefaultTimeout(90000 * scale);
  page.on('pageerror', (e) => errors.push(e.message));
  await page.setViewport(viewport);
  if (token) await context.setCookie({ name: 'lb-chat-session', value: token, url: base, httpOnly: true });
  return { context, page };
};
try {
  // 1. A club member on a computer.
  {
    const { context, page } = await open({ width: 1440, height: 1000 }, clubToken);
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-club-journal-link="header"]', { visible: true });
    assert.deepEqual(await visibleLinks(page), [['header', '/chat/club-journal', 'Journal']], 'one Journal link, in the room header');
    // Another room has no Journal link.
    await page.goto(`${base}/chat?room=gainers`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('h1', { visible: true });
    await page.waitForFunction(() => /gainers/i.test(document.querySelector('header h1')?.textContent ?? ''));
    assert.deepEqual(await visibleLinks(page), [], 'no Journal link outside the Booker Stock Club room');
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-club-journal-link="header"]', { visible: true });
    if (shots) await page.screenshot({ path: join(shots, 'journal-link-desktop.png'), clip: { x: 0, y: 0, width: 1440, height: 220 } });
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('[data-club-journal-link="header"]')]);
    await checkJournal(page, 'club member');
    const sent = await fetchChart(page, chartSrc('2026-12-21', 'CSBR'));
    assert.deepEqual([sent.status, sent.type, sent.cache], [200, 'image/webp', 'private, max-age=3600'], 'the chart is sent privately');
    assert(sent.bytes > 20000, 'the picture is sent');
    for (const src of [chartSrc('2026-12-21', 'ZZZZ'), chartSrc('2026-12-18', 'CNEY'), chartSrc('2026-12-10', 'CSBR')]) {
      const none = await fetchChart(page, src);
      assert.deepEqual([none.status, none.bytes], [404, 0], `nothing for ${src}`);
    }
    // The admin chart route stays closed to a member (the site's own "unauthorized" answer, no picture).
    const adminChart = await fetchChart(page, adminChartSrc('2026-12-21', 'CSBR'));
    assert(adminChart.status !== 200 && adminChart.type !== 'image/webp' && adminChart.bytes < 200, `no admin chart for a member: ${JSON.stringify(adminChart)}`);
    assert.equal(await page.$eval('a[href="/chat?room=club"]', (a) => a.innerText.trim()), 'Booker Stock Club', 'a way back to the room');
    if (shots) {
      await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
      await page.screenshot({ path: join(shots, 'journal-desktop.png') });
    }
    await page.goto(`${base}/admin/stock-club-alerts`, { waitUntil: 'domcontentloaded' });
    assert.equal(await page.$('[data-testid="club-alerts-days"]'), null, 'the admin page stays closed to a member');
    await context.close();
  }

  // 2. The same member on a phone.
  {
    const { context, page } = await open({ width: 390, height: 844, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }, clubToken);
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-club-journal-link="bar"]', { visible: true });
    assert.deepEqual(await visibleLinks(page), [['bar', '/chat/club-journal', 'Journal']], 'one Journal link, in the bar under the phone header');
    const bar = await page.$eval('[data-club-journal-link="bar"]', (a) => { const r = a.getBoundingClientRect(); return { top: r.top, height: r.height, right: r.right }; });
    assert(bar.top < 200 && bar.height >= 44 && bar.right <= 390, `the link is at the top and easy to tap: ${JSON.stringify(bar)}`);
    assert((await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth)) <= 1, 'the room has no sideways scroll');
    if (shots) await page.screenshot({ path: join(shots, 'journal-link-phone.png'), clip: { x: 0, y: 0, width: 390, height: 220 } });
    await Promise.all([page.waitForNavigation({ waitUntil: 'domcontentloaded' }), page.click('[data-club-journal-link="bar"]')]);
    await checkJournal(page, 'club member on a phone');
    const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
    assert(overflow <= 1, `no sideways scroll at 390px (overflow ${overflow}px)`);
    if (shots) {
      await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
      await page.screenshot({ path: join(shots, 'journal-phone.png') });
    }
    await context.close();
  }

  // 3. Signed in, without the club.
  {
    const { context, page } = await open({ width: 1440, height: 1000 }, icToken);
    await page.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('textarea[aria-label^="Message "]', { visible: true });
    assert.deepEqual(await visibleLinks(page), [], 'no Journal link for a member without the club');
    // Asking for the club room lands them in a room of their own, still with no link.
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('textarea[aria-label^="Message "]', { visible: true });
    assert.notEqual(new URL(page.url()).searchParams.get('room'), 'club');
    assert.equal(await page.$('[data-club-journal-link]'), null, 'no Journal link in what a member without the club is sent');
    // The page: the raw answer the server gives, read here (not in the browser, which hides a
    // redirect's body), before any redirect is followed. It is a redirect and carries no journal.
    const rawPage = async (token) => {
      const r = await fetch(`${base}/chat/club-journal`, { redirect: 'manual', headers: token ? { cookie: `lb-chat-session=${token}` } : {} });
      return { status: r.status, location: r.headers.get('location') ?? '', text: await r.text() };
    };
    // First, the same read as the club member: it does carry the journal, so the check below means something.
    const allowedRaw = await rawPage(clubToken);
    assert.equal(allowedRaw.status, 200);
    for (const ticker of TICKERS) assert(allowedRaw.text.includes(ticker), `a club member's raw page has ${ticker}`);
    for (const [who, token, to] of [['a member without the club', icToken, '/chat/access?product=club'], ['a signed-out visitor', null, '/chat/login?room=club']]) {
      const raw = await rawPage(token);
      assert.equal(raw.status, 307, `${who}: the page answers with a redirect`);
      assert(raw.location.endsWith(to), `${who}: sent to ${to}, got ${raw.location}`);
      for (const word of [...TICKERS, '/api/chat/club/journal/chart', 'CT (', 'Halted']) assert(!raw.text.includes(word), `${who}: the redirect's body carries no "${word}"`);
    }
    await page.goto(`${base}/chat/club-journal`, { waitUntil: 'domcontentloaded' });
    assert.equal(new URL(page.url()).pathname + new URL(page.url()).search, '/chat/access?product=club', 'sent to the get access page');
    assert.equal(await page.$('[data-testid="club-alerts-days"]'), null);
    const html = await page.content();
    for (const ticker of TICKERS) assert(!html.includes(ticker), `no ${ticker} for a member without the club`);
    assert(!html.includes('/api/chat/club/journal/chart'), 'no chart address for a member without the club');
    for (const src of [chartSrc('2026-12-21', 'CSBR'), chartSrc('2026-12-18', 'JUNS')]) {
      const refused = await fetchChart(page, src);
      assert.deepEqual([refused.status, refused.type, refused.cache, refused.bytes], [404, null, 'private, no-store', 0], `a member without the club gets nothing from ${src}`);
    }
    await context.close();
  }

  // 4. Signed out.
  {
    const { context, page } = await open({ width: 1440, height: 1000 }, null);
    await page.goto(`${base}/chat/club-journal`, { waitUntil: 'domcontentloaded' });
    assert.equal(new URL(page.url()).pathname, '/chat/login', 'a signed-out visitor is sent to the sign-in');
    const html = await page.content();
    for (const ticker of TICKERS) assert(!html.includes(ticker), `no ${ticker} for a signed-out visitor`);
    const refused = await fetchChart(page, chartSrc('2026-12-21', 'CSBR'));
    assert.deepEqual([refused.status, refused.type, refused.bytes], [404, null, 0], 'a signed-out visitor gets nothing from the chart route');
    await context.close();
  }

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-club-journal: a club member has the Journal link (computer and phone) and the journal with its charts, with nothing admin-only; a member without the club has no link, no page and no chart; a signed-out visitor is sent to sign in and gets no chart');
} finally {
  await browser.close();
}
