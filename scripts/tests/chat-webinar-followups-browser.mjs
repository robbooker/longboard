// Webinar follow-ups end-to-end browser test (ports 3621 / 54821). Synthetic data only; no email
// is sent (the follow-up sender is not run here; its rules are covered by
// lib/__tests__/webinarFollowups.test.ts).
// Verifies:
//  1. Opening /webinar/unsubscribe with a valid link writes nothing (link checkers may run
//     scripts); tapping Unsubscribe records it and says, in plain words, "You won't get any more
//     emails about this briefing."; doing it again keeps the first time; the row is kept; with
//     script off the button still works (form post and redirect back).
//  2. A tampered link says it isn't valid and changes nothing; GET /api/webinar/unsubscribe only
//     redirects to the page; the mail apps' one-click POST works.
//  3. The page fits a 390px phone with no sideways scroll.
//  4. Admin Alice sees the Emails section on /admin/webinar-registrations: reminders and the
//     seventeen v2 follow-ups (label, Eastern send time, group, Triggered / Deadline / Draft) with
//     sent and failed counts, the limits line (5 per person plus the deadline email, the
//     clicked-offer extra, one per day, quiet hours, the one-hour trigger), "Skipped: watching"
//     for someone active within the hour before a calendar email, segment counts, unsubscribes,
//     the briefing-page numbers (opens, visits, watch time), Clicked and Watched after click per
//     follow-up, and each person's visits, watch time and emails; a non-admin is sent away.
//  4b. Opening a follow-up's personal link (/webinar/w/<token>?e=no_show_1) loads the briefing
//     page, which records the page opening and one click on that email; a reload is another
//     opening but not another click or visit.
//  4c. The charts above the tables: headline tiles, the funnel (bars with count and share of the
//     step before), sales since the premiere, audience retention with the offer mark at 6:36,
//     sign-ups by day and by source, and email bars; hover boxes with exact values; with reduced
//     motion the 3D funnel is not loaded and the bars stay. Then, with a few hundred made-up
//     sign-ups and purchases, the page still fits 390px and full-page pictures are taken.
//  5. The admin preview renders a follow-up for a made-up person, with the unsubscribe line.
//  The follow-up send times and the close (Jan 3, 2027) are real dates in the app, and the server
//  reads the real clock, so this page moves on as the days pass: each email goes from Upcoming to
//  Sending now to Closed, and after the close the personal link shows "This briefing has ended" and
//  records nothing. The checks hold whenever the test runs: what is true for good is checked as it
//  is, and what depends on the date is worked out from the clock (see "On the date" below). The
//  rules themselves are tested at fixed times in lib/__tests__/webinarFollowups.test.ts.
//  When CHAT_SHOT_DIR is set: screenshots of the Emails section, one follow-up email and the
//  unsubscribe page (desktop and phone).
import assert from 'node:assert/strict';
import { createHmac } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3621';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54821';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

// The runner gives the Next server this synthetic service-role key; unsubscribe links are signed
// with a key derived from it (lib/webinar/unsubscribe.ts).
const SERVICE_KEY = 'test-service-role';
const unsubscribeToken = (id) => {
  const key = createHmac('sha256', SERVICE_KEY).update('longboard-webinar-unsubscribe-v1').digest();
  return `${id}.${createHmac('sha256', key).update(`webinar-unsubscribe:${id}`).digest('base64url')}`;
};

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

await sql(`update profiles set role = 'admin' where email = 'alice@example.test'`);
await sql(`update profiles set role = 'user' where email = 'bob@example.test'`);

// On the date. An email is open from its send time for 12 hours (FOLLOWUP_SEND_WINDOW_HOURS); the
// briefing closes at SECOND_PAYCHECK_WEBINAR.closesAtIso.
const SEND_WINDOW_MS = 12 * 3600e3;
const briefingClosed = Date.now() >= Date.parse('2027-01-03T05:00:00Z');

const SLUG = 'second-paycheck';
const reg = async (name, email, extra = {}) => (await sql(
  `insert into webinar_registrations (webinar_slug, first_name, email, flagged, created_at, first_watched_at, max_position_seconds, offer_clicked_at)
   values ($1,$2,$3,$4,$5,$6,$7,$8) returning id`,
  [SLUG, name, email, extra.flagged ?? false, extra.createdAt ?? '2026-12-12T15:00:00Z', extra.watchedAt ?? null, extra.position ?? 0, extra.clickedAt ?? null],
))[0].id;
const ada = await reg('Ada', 'ada@example.test');
const ben = await reg('Ben', 'ben@example.test', { watchedAt: '2026-12-18T17:02:00Z', position: 300 });
// Ben was watching at 5:30 PM ET Friday: his left-early first email waits until an hour after he stops (6:30 PM).
const cleo = await reg('Cleo', 'cleo@example.test', { watchedAt: '2026-12-18T17:02:00Z', position: 3200, clickedAt: '2026-12-18T17:55:00Z' });
const dev = await reg('Dev', 'dev@example.test');
await reg('Eve', 'eve@example.test', { flagged: true });
const finn = await reg('Finn', 'finn@example.test');
const gus = await reg('Gus', 'gus@example.test');
const hal = await reg('Hal', 'hal@example.test');
const buyer = async (email, at) => {
  const person = (await sql(`insert into member_people (email) values ($1) returning id`, [email]))[0].id;
  await sql(`insert into member_purchases (person_id, product_key, kind, status, livemode, created_at) values ($1,'booker-stock-club','subscription','active',true,$2)`, [person, at]);
};
await sql(`update webinar_registrations set last_watched_at = '2026-12-18T22:30:00Z' where id = $1`, [ben]);
// Cleo was watching at 9:30 AM ET Saturday, within the hour before the 10 AM clicked-offer email: skipped for it.
await sql(`update webinar_registrations set last_watched_at = '2026-12-19T14:30:00Z' where id = $1`, [cleo]);
// Ben's briefing-page numbers (as the watch page records them).
await sql(`update webinar_registrations set page_opened_at = '2026-12-18T17:00:00Z', page_open_count = 3, visit_count = 2, last_visit_at = '2026-12-18T22:00:00Z', watch_seconds_total = 1500 where id = $1`, [ben]);
await buyer('dev@example.test', '2026-12-18T18:30:00Z');
await buyer('gus@example.test', '2025-03-01T12:00:00Z');
// Sales box: purchases since the premiere (Dec 18, 5 PM UTC). Dev's club purchase is $1 with the
// Inner Circle added at checkout; Ivy (not registered) bought the club, then the Inner Circle on
// its own two days later (from the welcome email P.S.). Test-mode, refunded and before-the-premiere purchases stay out.
const purchase = async (email, productKey, at, extra = {}) => {
  const person = (await sql(`insert into member_people (email) values ($1) on conflict (email) do update set email = excluded.email returning id`, [email]))[0].id;
  return (await sql(
    `insert into member_purchases (person_id, product_key, kind, status, livemode, refunded, amount, currency, parent_purchase_id, created_at, source)
     values ($1,$2,$3,$4,$5,$6,$7,'usd',$8,$9,$10) returning id`,
    [person, productKey, productKey === 'booker-stock-club' ? 'subscription' : 'one_time', productKey === 'booker-stock-club' ? 'active' : 'paid',
      extra.livemode ?? true, extra.refunded ?? false, extra.amount ?? (productKey === 'booker-stock-club' ? 100 : 9900), extra.parent ?? null, at, extra.source ?? null],
  ))[0].id;
};
const devClub = (await sql(`update member_purchases set amount = 100 where product_key = 'booker-stock-club' and created_at = '2026-12-18T18:30:00Z' returning id`))[0].id;
await purchase('dev@example.test', 'bsc-inner-circle', '2026-12-18T18:30:00Z', { parent: devClub });
await purchase('ivy@example.test', 'booker-stock-club', '2026-12-18T19:00:00Z');
await purchase('ivy@example.test', 'bsc-inner-circle', '2026-12-20T15:00:00Z', { source: 'email' });
// Ivy paid the $1 a second time (one buyer, two payments); Mo (not registered) was a member since
// 2025 and paid again at the launch (a buyer, but not a new member).
await purchase('ivy@example.test', 'booker-stock-club', '2026-12-18T19:05:00Z');
await purchase('mo@example.test', 'booker-stock-club', '2025-06-01T12:00:00Z');
await purchase('mo@example.test', 'booker-stock-club', '2026-12-18T19:30:00Z');
const testClub = await purchase('jo@example.test', 'booker-stock-club', '2026-12-18T19:10:00Z', { livemode: false });
await purchase('jo@example.test', 'bsc-inner-circle', '2026-12-18T19:10:00Z', { livemode: false, parent: testClub });
await purchase('kai@example.test', 'bsc-inner-circle', '2026-12-18T19:20:00Z', { refunded: true });
await purchase('lou@example.test', 'bsc-inner-circle', '2026-12-17T12:00:00Z');
await sql(`insert into webinar_reminder_sends (registration_id, reminder, status) values ($1,'day_before','sent'),($2,'day_before','sent'),($3,'day_before','failed'),($1,'morning_of','sent')`, [ada, cleo, ben]);
// Cleo's first clicked-offer email went on Friday evening (a fixed time, not today: one per day).
await sql(`insert into webinar_followup_sends (registration_id, email_key, status, sent_at) values ($1,'clicked_offer_1','sent','2026-12-18T23:05:00Z')`, [cleo]);

const unsubscribedAt = async (id) => (await sql(`select unsubscribed_at from webinar_registrations where id=$1`, [id]))[0]?.unsubscribed_at ?? null;

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const DONE_TEXT = "You won't get any more emails about this briefing.";
const cardText = (page) => page.$eval('[data-view]', (el) => el.innerText);
try {
  // 1. A valid link.
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  page.on('pageerror', (e) => errors.push(`unsubscribe: ${e.message}`));
  await page.setViewport({ width: 1280, height: 800 });
  const formReady = () => page.waitForFunction(() => {
    const form = document.querySelector('[data-view="ready"] form');
    return !!form && Object.keys(form).some((k) => k.startsWith('__reactProps$') && typeof form[k]?.onSubmit === 'function');
  });
  await page.goto(`${base}/webinar/unsubscribe?t=${encodeURIComponent(unsubscribeToken(finn))}`, { waitUntil: 'networkidle2' });
  await formReady();
  await new Promise((r) => setTimeout(r, 1500));
  assert.equal(await unsubscribedAt(finn), null, 'opening the page writes nothing');
  assert.match(await cardText(page), /Unsubscribe from these emails\?/);
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'unsubscribe-page-before-tap.png') });
  }
  await page.click('[data-view="ready"] button[type="submit"]');
  await page.waitForSelector('[data-view="done"]');
  assert.match(await cardText(page), /You.re unsubscribed/);
  assert.ok((await cardText(page)).includes(DONE_TEXT), 'plain-words confirmation');
  const first = await unsubscribedAt(finn);
  assert.ok(first, 'unsubscribe recorded');
  assert.equal(await page.title(), 'BOOKER · Unsubscribe');
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'unsubscribe-page-desktop.png') });
  }

  await page.goto(`${base}/webinar/unsubscribe?t=${encodeURIComponent(unsubscribeToken(finn))}`, { waitUntil: 'networkidle2' });
  await formReady();
  await page.click('[data-view="ready"] button[type="submit"]');
  await page.waitForSelector('[data-view="done"]');
  assert.equal(String(await unsubscribedAt(finn)), String(first), 'unsubscribing again keeps the first time');
  assert.equal((await sql(`select count(*)::int n from webinar_registrations where id=$1`, [finn]))[0].n, 1, 'the registration is kept');

  // 3. Phone.
  await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await page.reload({ waitUntil: 'networkidle2' });
  await formReady();
  await page.click('[data-view="ready"] button[type="submit"]');
  await page.waitForSelector('[data-view="done"]');
  assert.equal(await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'no sideways scroll at 390px');
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'unsubscribe-page-phone.png') });
  }

  // Script off: the same button posts the form and the server sends the person back here.
  const plain = await ctx.newPage();
  plain.setDefaultTimeout(90000);
  await plain.setJavaScriptEnabled(false);
  await plain.goto(`${base}/webinar/unsubscribe?t=${encodeURIComponent(unsubscribeToken(hal))}`, { waitUntil: 'load' });
  await plain.waitForSelector('[data-view="ready"] button[type="submit"]');
  assert.equal(await unsubscribedAt(hal), null, 'no-script page writes nothing on open');
  await Promise.all([plain.waitForNavigation({ waitUntil: 'load' }), plain.click('[data-view="ready"] button[type="submit"]')]);
  assert.match(plain.url(), /\/webinar\/unsubscribe\?done=1$/);
  assert.ok((await plain.$eval('[data-view]', (el) => el.textContent)).includes(DONE_TEXT));
  assert.ok(await unsubscribedAt(hal), 'no-script tap recorded');
  await plain.close();

  // 2. Tampered link, GET redirect, one-click POST.
  await page.setViewport({ width: 1280, height: 800 });
  const tampered = unsubscribeToken(ada).slice(0, -2) + 'xx';
  await page.goto(`${base}/webinar/unsubscribe?t=${encodeURIComponent(tampered)}`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-view="invalid"]');
  assert.match(await cardText(page), /This link isn.t valid/);
  await page.goto(`${base}/webinar/unsubscribe`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-view="invalid"]');
  assert.equal(await unsubscribedAt(ada), null, 'a tampered link changes nothing');
  const redirect = await fetch(`${base}/api/webinar/unsubscribe?t=${encodeURIComponent(unsubscribeToken(ada))}`, { redirect: 'manual' });
  assert.equal(redirect.status, 303);
  assert.match(redirect.headers.get('location'), /\/webinar\/unsubscribe\?t=/);
  assert.equal(await unsubscribedAt(ada), null, 'GET only redirects');
  const oneClick = await fetch(`${base}/api/webinar/unsubscribe?t=${encodeURIComponent(unsubscribeToken(gus))}`, {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' }, body: 'List-Unsubscribe=One-Click',
  });
  assert.equal(oneClick.status, 200);
  assert.deepEqual(await oneClick.json(), { ok: true });
  assert.ok(await unsubscribedAt(gus), 'one-click POST recorded');
  await ctx.close();

  // 4b. A follow-up's personal link: the page records the opening and a click on that email.
  const adaToken = (await sql(`select watch_token from webinar_registrations where id=$1`, [ada]))[0].watch_token;
  const stats = async (id) => (await sql(`select page_open_count, visit_count, page_opened_at is not null opened from webinar_registrations where id=$1`, [id]))[0];
  const clicks = async (id) => (await sql(`select email_key from webinar_email_clicks where registration_id=$1 order by email_key`, [id])).map((r) => r.email_key);
  const linkCtx = await browser.createBrowserContext();
  const link = await linkCtx.newPage();
  link.setDefaultTimeout(90000);
  link.on('pageerror', (e) => errors.push(`watch: ${e.message}`));
  await link.goto(`${base}/webinar/w/${adaToken}?e=no_show_1`, { waitUntil: 'networkidle2' });
  assert.equal(new URL(link.url()).pathname, '/webinar/watch', 'the link lands on the briefing page');
  assert.ok(!link.url().includes(adaToken) && !link.url().includes('no_show_1'), 'neither the token nor the email key is in the page address');
  const waitFor = async (fn, what) => { for (let i = 0; i < 60; i++) { if (await fn()) return; await new Promise((r) => setTimeout(r, 250)); } assert.fail(what); };
  if (briefingClosed) {
    // After the close the link shows the ended page to everyone and records nothing.
    await link.waitForSelector('[data-testid="webinar-ended"]');
    assert.match(await link.$eval('[data-testid="webinar-ended"]', (el) => el.innerText), /This briefing has ended/);
    await link.reload({ waitUntil: 'networkidle2' });
    await new Promise((r) => setTimeout(r, 1500));
    assert.deepEqual(await stats(ada), { page_open_count: 0, visit_count: 0, opened: false }, 'after the close: no opening recorded');
    assert.deepEqual(await clicks(ada), [], 'after the close: no click recorded');
  } else {
    await waitFor(async () => (await stats(ada)).page_open_count === 1, 'the page opening is recorded');
    assert.deepEqual(await stats(ada), { page_open_count: 1, visit_count: 1, opened: true });
    assert.deepEqual(await clicks(ada), ['no_show_1'], 'one click on no_show_1');
    await link.reload({ waitUntil: 'networkidle2' });
    await waitFor(async () => (await stats(ada)).page_open_count === 2, 'the reload is another opening');
    assert.deepEqual(await stats(ada), { page_open_count: 2, visit_count: 1, opened: true }, 'same visit');
    assert.deepEqual(await clicks(ada), ['no_show_1'], 'a reload is not another click');
  }
  await linkCtx.close();

  // 4. Admin numbers.
  const bobCtx = await browser.createBrowserContext();
  const bobPage = await bobCtx.newPage();
  bobPage.setDefaultTimeout(90000);
  await signIn(bobPage, base, 'bob@example.test');
  await bobPage.goto(`${base}/admin/webinar-registrations`, { waitUntil: 'networkidle2' });
  assert.equal(new URL(bobPage.url()).pathname, '/', 'a non-admin is sent away');
  const bobPreview = await bobPage.goto(`${base}/api/admin/webinar/followups/preview?email=no_show_1`);
  assert.equal(bobPreview.status(), 403, 'a non-admin cannot preview');
  await bobCtx.close();

  const adminCtx = await browser.createBrowserContext();
  const admin = await adminCtx.newPage();
  admin.setDefaultTimeout(90000);
  admin.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  await admin.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  await admin.setViewport({ width: 1280, height: 1000 });
  await signIn(admin, base, 'alice@example.test');
  // The server worked the Emails numbers out at some moment between these two times.
  const loadedAfter = Date.now();
  await admin.goto(`${base}/admin/webinar-registrations`, { waitUntil: 'networkidle2' });
  await admin.waitForSelector('[data-testid="webinar-emails"]');
  const loadedBefore = Date.now();
  assert.equal(await admin.$$eval('[data-testid="briefing-ended-badge"]', (els) => els.length), briefingClosed ? 1 : 0, 'the Ended badge shows from the close on, not before');
  // Sales box: 4 club payments ($4) from 3 people, 2 of them new members; 2 Inner Circle ($198: one at
  // checkout with no source on the row, one from the welcome email); $202 in all.
  const salesBox = await admin.$('[data-testid="webinar-sales"]');
  const sales = await salesBox.evaluate((el) => ({
    text: el.innerText,
    tiles: [...el.querySelectorAll('[data-testid^="sales-"]')].map((t) => [...t.children].map((c) => c.innerText.trim().replace(/\s+/g, ' '))),
  }));
  assert.deepEqual(sales.tiles, [
    ['$1 Booker Stock Club', '4 Total payments 3 Unique buyers 2 New members', '$4 from all payments'],
    ['$99 Inner Circle', '2', '$198', 'With the club at checkout 1 · $99 From the welcome email 1 · $99 From inside the app 0 · $0'],
    ['Total', '$202', '6 purchases'],
  ], 'sales since the premiere, without test-mode, refunded or earlier purchases');
  const clubNumber = (id) => salesBox.$eval(`[data-testid="${id}"]`, (el) => el.firstElementChild.innerText.trim());
  assert.deepEqual([await clubNumber('club-payments'), await clubNumber('club-buyers'), await clubNumber('club-new-members')], ['4', '3', '2'], 'payments, unique buyers and new members are three separate numbers');
  const rateLines = (id) => salesBox.$eval(`[data-testid="${id}"]`, (el) => [...el.querySelectorAll('dl > div')].map((r) => [...r.children].map((c) => c.innerText.trim())));
  // 7 registered, 2 watched (Ben, Cleo), 1 reached and clicked (Cleo), 1 registrant bought (Dev); $202 in all from 3 buyers, 4 emails sent.
  assert.deepEqual(await rateLines('rates-conversion'), [
    ['Registered to watched', '28.6%'],
    ['Watched to reached the offer', '50.0%'],
    ['Reached the offer to clicked', '100.0%'],
    ['Clicked to bought', '100.0%'],
    ['Bought, of everyone registered', '14.3%'],
    ['Bought, of everyone who watched', '50.0%'],
    ['Added the $99 Inner Circle, of unique club buyers', '66.7%'],
  ], 'conversion percentages, to one decimal');
  assert.deepEqual(await rateLines('rates-revenue'), [
    ['Per registrant', '$29'],
    ['Per viewer', '$101'],
    ['Per person who reached the offer', '$202'],
    ['Per unique club buyer', '$67'],
    ['Per email sent', '$51'],
  ], 'revenue per registrant, viewer, offer viewer, buyer and email');
  assert.equal(
    (await salesBox.$eval('[data-testid="buyers-note"]', (el) => el.innerText)).trim().replace(/\s+/g, ' '),
    '4 club payments came from 3 people. 1 was a repeat payment by a person who had already paid. 1 of the 3 buyers was already a club member before the launch, so the launch brought in 2 new members. 2 buyers are not matched to a briefing registration. Sales and revenue include them; the bought percentages count registrants only.',
    'the note: Ivy paid twice, Mo was a member already, and neither registered',
  );
  assert.ok(!/\blive\b/i.test(sales.text) && !sales.text.includes('\u2014'), 'sales box: never the word live, no long dashes');
  if (shots) {
    await admin.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await salesBox.screenshot({ path: join(shots, 'admin-sales-box.png') });
    await admin.screenshot({ path: join(shots, 'admin-sales-page-top.png') });
  }
  // 4c. Charts, with the small data set: 7 registered, 2 watched, 1 reached and clicked, 1 bought, $202.
  const chartText = (id) => admin.$eval(`[data-testid="${id}"]`, (el) => el.innerText);
  const heroTiles = await admin.$$eval('[data-testid="chart-hero"] > div', (els) => els.map((el) => [...el.children].map((c) => c.innerText.trim())));
  assert.deepEqual(heroTiles, [
    ['REGISTRATIONS', '7', '0 confirmed'],
    ['WATCHED', '2', '29% of registered'],
    ['REACHED THE OFFER', '1', '50% of watched'],
    ['BOUGHT', '1', '14% of registered'],
    ['REVENUE', '$202', '$29 per registrant'],
  ], 'headline tiles');
  const funnelRows = await admin.$$eval('[data-testid="chart-funnel"] ol > li', (els) => els.map((el) => [...el.children].map((c) => c.innerText.trim())));
  assert.deepEqual(funnelRows, [
    ['Registered', '7', ''],
    ['Watched', '2', '28.6%'],
    ['Reached the offer', '1', '50.0%'],
    ['Clicked the offer', '1', '100.0%'],
    ['Bought', '1', '100.0%'],
  ], 'funnel: count and share of the step before');
  assert.match(await chartText('chart-funnel'), /1 of 7 registrants bought \(14\.3%\)/);
  assert.match(await chartText('chart-sales-time'), /\$202 from 6 purchases/);
  assert.equal(await admin.$$eval('[data-testid="chart-sales-time"] svg polyline', (els) => els.length), 1, 'revenue line drawn');
  assert.match(await chartText('chart-retention'), /50% of viewers were still watching when the offer appeared/);
  assert.equal((await chartText('retention-offer')).trim(), 'Offer at 6:36: 50%');
  assert.equal((await chartText('retention-end')).trim(), 'End: 50%');
  assert.match(await chartText('chart-by-day'), /The busiest day was Dec 12, with 7/);
  assert.match(await chartText('chart-by-source'), /100% came from \(direct\)/);
  assert.match(await chartText('chart-emails'), briefingClosed ? /4 emails sent, 0 clicks/ : /4 emails sent, 1 click(?!s)/, 'Ada\'s click counts while the briefing is open');
  assert.equal(await admin.$$eval('[data-testid="email-bar-row"]', (els) => els.length), 3, 'one row of bars per email that went out');
  assert.equal(await admin.$$eval('[data-testid="chart-empty"]', (els) => els.length), 0, 'no empty charts with data');
  const allCharts = await admin.$eval('main', (el) => [...el.querySelectorAll('[data-testid^="chart-"]')].map((c) => c.innerText).join('\n'));
  assert.ok(!/\blive\b/i.test(allCharts) && !allCharts.includes('\u2014'), 'charts: never the word live, no long dashes');
  // Hover box with exact values and a crosshair on the retention chart.
  const retentionPlot = await admin.$('[data-testid="chart-retention"] [role="img"]');
  await retentionPlot.scrollIntoView();
  const plotBox = await retentionPlot.boundingBox();
  await admin.mouse.move(plotBox.x + plotBox.width * (150 / 474), plotBox.y + plotBox.height / 2);
  await admin.waitForSelector('[data-testid="retention-readout"]');
  assert.equal((await chartText('retention-readout')).replace(/\s+/g, ' ').trim(), 'At 2:30 Still watching 100% Viewers 2 of 2');
  await admin.mouse.move(2, 2);
  await admin.waitForSelector('[data-testid="retention-readout"]', { hidden: true });
  const section = await admin.$eval('[data-testid="webinar-emails"]', (el) => ({
    text: el.innerText,
    rows: [...el.querySelectorAll('table tbody tr')].map((tr) => [...tr.children].map((c) => c.innerText.trim())),
    segments: Object.fromEntries([...el.querySelectorAll('ul[aria-label="People by what they did"] li')].map((li) => [li.children[0].innerText.trim(), Number(li.children[1].innerText)])),
  }));
  const row = (label) => section.rows.find((r) => r[0] === label);
  assert.deepEqual(row('Reminder: morning of').slice(4, 6), ['1', '0']);
  // Label, group, Eastern send time; then the same send time in UTC and how many people would get
  // it, counted as at its send time, which is what the page shows while it is still upcoming
  // (Ada: no-shows; Ben: left early; Cleo: clicked the offer, skipped on Saturday for watching).
  const followups = [
    ['No-show 01: Friday evening', 'Did not watch', 'Dec 18, 2026, 6:00 PM ET', '2026-12-18T23:00:00Z', 1],
    ['Left early 03: first (Friday evening, or 1 hour after they stop)', 'Left early', 'Dec 18, 2026, 6:00 PM ET', '2026-12-18T23:00:00Z', 1],
    ['Reached offer 05: first (Friday evening, or 1 hour after they stop)', 'Reached the offer', 'Dec 18, 2026, 6:00 PM ET', '2026-12-18T23:00:00Z', 0],
    ['Clicked offer 08: first (Friday evening, or 1 hour after they stop)', 'Clicked the offer', 'Dec 18, 2026, 6:00 PM ET', '2026-12-18T23:00:00Z', 0],
    ['No-show 02: Saturday morning', 'Did not watch', 'Dec 19, 2026, 10:00 AM ET', '2026-12-19T15:00:00Z', 1],
    ['Clicked offer 09: Saturday', 'Clicked the offer', 'Dec 19, 2026, 10:00 AM ET', '2026-12-19T15:00:00Z', 0],
    ['Left early 04: Sunday', 'Left early', 'Dec 20, 2026, 10:00 AM ET', '2026-12-20T15:00:00Z', 1],
    ['Reached offer 06: Sunday', 'Reached the offer', 'Dec 20, 2026, 10:00 AM ET', '2026-12-20T15:00:00Z', 0],
    ['No-show 10: Tuesday Dec 22', 'Did not watch', 'Dec 22, 2026, 10:00 AM ET', '2026-12-22T15:00:00Z', 1],
    ['Left early 12: Tuesday Dec 22', 'Left early', 'Dec 22, 2026, 10:00 AM ET', '2026-12-22T15:00:00Z', 1],
    ['Reached offer 14: Tuesday Dec 22', 'Reached the offer', 'Dec 22, 2026, 10:00 AM ET', '2026-12-22T15:00:00Z', 0],
    ['Clicked offer 16: Tuesday Dec 22', 'Clicked the offer', 'Dec 22, 2026, 10:00 AM ET', '2026-12-22T15:00:00Z', 1],
    ['No-show 11: Monday Dec 28', 'Did not watch', 'Dec 28, 2026, 10:00 AM ET', '2026-12-28T15:00:00Z', 1],
    ['Left early 13: Monday Dec 28', 'Left early', 'Dec 28, 2026, 10:00 AM ET', '2026-12-28T15:00:00Z', 1],
    ['Reached offer 15: Monday Dec 28', 'Reached the offer', 'Dec 28, 2026, 10:00 AM ET', '2026-12-28T15:00:00Z', 0],
    ['Clicked offer 17: Monday Dec 28', 'Clicked the offer', 'Dec 28, 2026, 10:00 AM ET', '2026-12-28T15:00:00Z', 1],
    ['Deadline 07: Dec 31 (everyone who did not buy)', 'Did not watch, Left early, Reached the offer, Clicked the offer', 'Dec 31, 2026, 10:00 AM ET', '2026-12-31T15:00:00Z', 3],
  ];
  const firstLine = (cell) => cell.split('\n')[0];
  assert.deepEqual(section.rows.slice(4).map((r) => [r[0], r[1], firstLine(r[2])]), followups.map((f) => f.slice(0, 3)), 'the seventeen follow-ups, in send order, with group and Eastern time');
  for (const [label] of followups) {
    assert.doesNotMatch(row(label)[3], /Draft/, `${label} is Liz's final copy`);
  }
  for (const label of followups.slice(1, 4).map((f) => f[0])) {
    assert.match(row(label)[3], /Triggered/, `${label} is triggered`);
    assert.match(row(label)[2], /or about 60 min after someone moves up into this group and stops watching/);
  }
  assert.match(row('Deadline 07: Dec 31 (everyone who did not buy)')[3], /Deadline/);
  assert.deepEqual(row('Clicked offer 08: first (Friday evening, or 1 hour after they stop)').slice(4, 6), ['1', '0'], 'clicked offer first: 1 sent');
  // Status and "would get it now", by the clock: Upcoming before the send time (the count as at the
  // send time), Sending now for 12 hours (the count is whoever is due this minute), then Closed with
  // no count. A group's first email stays "Triggered only" with a count until the briefing closes.
  const stateAt = (ms, sendAt, trigger) => (ms < sendAt ? 'Upcoming' : ms < sendAt + SEND_WINDOW_MS ? 'Sending now' : trigger ? 'Triggered only' : 'Closed');
  const firstEmails = followups.slice(1, 4).map((f) => f[0]);
  for (const [label, , , sendAtIso, ifUpcoming] of followups) {
    const cells = row(label);
    const trigger = firstEmails.includes(label);
    assert.equal(/^Triggered$/m.test(cells[3]), trigger, `${label}: only a group's first email is marked Triggered`);
    const states = [...new Set([loadedAfter, loadedBefore].map((ms) => stateAt(ms, Date.parse(sendAtIso), trigger)))];
    const shown = firstLine(cells[3]);
    assert.ok(states.includes(shown), `${label}: status ${JSON.stringify(shown)}, expected ${states.join(' or ')} at ${new Date(loadedBefore).toISOString()}`);
    if (states.length > 1) continue; // the status changed while the page loaded: the count could be either
    if (shown === 'Upcoming') assert.equal(cells[6], String(ifUpcoming), `${label}: people who would get it at its send time`);
    else if (shown === 'Closed' || briefingClosed) assert.equal(cells[6], '-', `${label}: no count once it cannot be sent`);
    else assert.match(cells[6], /^\d+$/, `${label}: a count while it can still be sent`);
  }
  assert.deepEqual(row('No-show 01: Friday evening').slice(7), [briefingClosed ? '0' : '1', '0'], 'Ada clicked its link (while the briefing is open), has not watched since');
  assert.deepEqual(row('Reminder: day before').slice(4), ['2', '1', '-', '0', '0'], 'day-before reminder: 2 sent, 1 failed, no clicks yet (reminder clicks are tracked)');
  assert.doesNotMatch(row('Left early 03: first (Friday evening, or 1 hour after they stop)')[3], /Skipped/, 'Ben is not skipped: the first email waits for him');
  assert.match(row('Clicked offer 09: Saturday')[3], /Skipped: watching 1/, 'Cleo was watching within the hour before 10 AM Saturday: skipped for good');
  for (const [label] of followups) {
    if (label !== 'Clicked offer 09: Saturday') assert.doesNotMatch(row(label)[3], /Skipped/, `${label}: nobody else is skipped for watching`);
  }
  const limit = await admin.$eval('[data-testid="followup-limit"]', (el) => el.innerText);
  assert.match(limit, /at most 5 follow-ups per person \(plus the deadline email; the clicked-offer first email may go 1 over, once\)/);
  assert.match(limit, /at most one per day \(Eastern\); none from 9 PM to 8 AM Eastern\./);
  assert.match(limit, /about 60 minutes after someone moves up into it and stops watching/);
  assert.match(limit, /only the deadline email left\): 0(?: · |$)/, 'at-limit count (a quiet-hours note may follow after 9 PM Eastern)');
  const pageStats = await admin.$eval('[data-testid="watch-stats"]', (el) =>
    Object.fromEntries([...el.querySelectorAll('li')].map((li) => [li.children[0].innerText.trim(), li.children[1].innerText.trim()])));
  // Ben's seeded numbers, plus Ada's two openings from her link in 4b (none after the close).
  assert.deepEqual(pageStats, {
    'Opened the page': briefingClosed ? '1' : '2', 'Opened, never played': briefingClosed ? '0' : '1', 'Page opens': briefingClosed ? '3' : '5', 'Came back': '1', 'Return visits': '1',
    'Watch time, everyone': '25m', 'Average per watcher': '25m',
  });
  assert.deepEqual(section.segments, {
    Bought: 1, 'Clicked the offer': 1, 'Reached the offer': 0, 'Left early': 1, 'Did not watch': 3,
    Unsubscribed: 3, 'Members before the start (skipped)': 1,
  });
  assert.doesNotMatch(section.text, /offer time is not set/, 'the offer minute is set (6:36)');
  assert.ok(!/\blive\b/i.test(section.text), 'never the word live');
  // Per person: Ben has one failed reminder, Ada two sent.
  const personEmails = await admin.$$eval('table[aria-label="Registrants"] tbody tr', (trs) =>
    Object.fromEntries(trs.map((tr) => [tr.children[0].innerText.trim(), tr.lastElementChild.innerText.trim()])));
  const personVisits = await admin.$$eval('table[aria-label="Registrants"] tbody tr', (trs) =>
    Object.fromEntries(trs.map((tr) => [tr.children[0].innerText.trim(), [tr.children[7].innerText.trim(), tr.children[8].innerText.trim()]])));
  assert.deepEqual(personVisits.Ben, ['3 opens, 2 visits', '25m'], 'Ben: page visits and watch time');
  assert.deepEqual(personVisits.Ada, briefingClosed ? ['-', '-'] : ['2 opens, 1 visit', '-'], 'Ada: opened twice, never played (nothing after the close)');
  assert.deepEqual(personVisits.Finn, ['-', '-']);
  assert.equal(personEmails.Ada.split('\n')[0], '2');
  assert.equal(personEmails.Ben.split('\n')[0], '0, 1 failed');
  assert.equal(personEmails.Cleo.split('\n')[0], '2');
  assert.equal(personEmails.Finn, '-');
  await admin.$eval('table[aria-label="Registrants"] tbody tr details summary', (s) => s.click());
  if (shots) {
    await admin.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    const el = await admin.$('[data-testid="webinar-emails"]');
    await el.screenshot({ path: join(shots, 'admin-email-metrics.png') });
    await admin.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await admin.reload({ waitUntil: 'networkidle2' });
    await admin.waitForSelector('[data-testid="webinar-emails"]');
    await admin.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await (await admin.$('[data-testid="webinar-emails"]')).screenshot({ path: join(shots, 'admin-email-metrics-phone.png') });
    await admin.setViewport({ width: 1280, height: 1000 });
  }

  // 5. Preview.
  const noShowPreview = await admin.goto(`${base}/api/admin/webinar/followups/preview?email=no_show_1`, { waitUntil: 'networkidle2' });
  assert.equal(noShowPreview.status(), 200);
  const noShowText = await admin.evaluate(() => document.body.innerText);
  assert.match(noShowText, /I've been asking myself a question lately\./);
  assert.match(noShowText, /Watch the briefing →/);
  assert.match(noShowText, /I love the heck out of you,\nRob/);
  assert.doesNotMatch(noShowText, /Hi Alex|\[DRAFT\]/);
  if (shots) await admin.screenshot({ path: join(shots, 'followup-email-no-show-01.png'), fullPage: true });
  const previewRes = await admin.goto(`${base}/api/admin/webinar/followups/preview?email=reached_offer_1`, { waitUntil: 'networkidle2' });
  assert.equal(previewRes.status(), 200);
  const preview = await admin.evaluate(() => document.body.innerText);
  assert.match(preview, /every Monday morning at 8 Eastern/i);
  assert.doesNotMatch(preview, /Hi Alex|\[DRAFT\]/);
  assert.match(preview, /Unsubscribe/);
  assert.match(preview, /Come spend Monday morning with me/);
  if (shots) await admin.screenshot({ path: join(shots, 'followup-email-reached-offer-1.png'), fullPage: true });
  // 4c, continued: a few hundred made-up sign-ups, viewers, purchases and emails, so the charts have shape.
  await admin.goto(`${base}/admin/webinar-registrations`, { waitUntil: 'networkidle2' });
  let seed = 20261218;
  const rnd = () => { seed = (seed * 1664525 + 1013904223) % 4294967296; return seed / 4294967296; };
  const SOURCES = [['kit', 0.46], ['newsletter', 0.2], ['chat', 0.12], ['youtube', 0.08], [null, 0.06], ['partner', 0.04], ['x', 0.02], ['podcast', 0.02]];
  const pickSource = () => { let u = rnd(); for (const [key, share] of SOURCES) { if ((u -= share) < 0) return key; } return null; };
  const DAY_SHARE = [0.02, 0.03, 0.04, 0.05, 0.05, 0.06, 0.08, 0.07, 0.09, 0.11, 0.13, 0.17, 0.1];
  const pickDay = () => { let u = rnd(); for (let d = 0; d < DAY_SHARE.length; d++) { if ((u -= DAY_SHARE[d]) < 0) return d; } return DAY_SHARE.length - 1; };
  const people = [];
  for (let i = 0; i < 640; i++) {
    const day = pickDay();
    const created = new Date(Date.UTC(2026, 11, 6 + day, 12 + Math.floor(rnd() * (day === 12 ? 4 : 11)), Math.floor(rnd() * 60)));
    const watched = rnd() < 0.64;
    let position = 0;
    if (watched) {
      const u = rnd();
      position = u < 0.34 ? 474 : u < 0.47 ? 396 + Math.floor(rnd() * 70) : u < 0.6 ? Math.floor(rnd() * 45) : 45 + Math.floor(rnd() ** 1.3 * 350);
    }
    const clicked = position >= 396 && rnd() < 0.42;
    const startMin = 0.5 + rnd() ** 2 * 150;
    people.push({
      i, email: `fan${i}@example.test`, created: created.toISOString(), source: pickSource(), position,
      watchedAt: watched ? new Date(Date.UTC(2026, 11, 18, 17, 0) + startMin * 60000).toISOString() : null,
      clickedAt: clicked ? new Date(Date.UTC(2026, 11, 18, 17, 0) + (startMin + 6.8 + rnd() * 3) * 60000).toISOString() : null,
      buys: clicked && rnd() < 0.72, innerCircle: rnd() < 0.3, buyMin: startMin + 8 + rnd() * 6,
    });
  }
  for (let from = 0; from < people.length; from += 160) {
    const batch = people.slice(from, from + 160);
    const args = batch.flatMap((p) => [`Fan${p.i}`, p.email, p.created, p.watchedAt, p.position, p.clickedAt, p.source]);
    await sql(
      `insert into webinar_registrations (webinar_slug, first_name, email, created_at, first_watched_at, max_position_seconds, offer_clicked_at, utm_source, confirmation_sent_at)
       values ${batch.map((_, n) => `('${SLUG}',$${n * 7 + 1},$${n * 7 + 2},$${n * 7 + 3},$${n * 7 + 4},$${n * 7 + 5},$${n * 7 + 6},$${n * 7 + 7},$${n * 7 + 3})`).join(',')}`,
      args,
    );
  }
  const lastSale = Math.max(20, Math.min(170, (Date.now() - Date.UTC(2026, 11, 18, 17, 0)) / 60000 - 2));
  for (const p of people.filter((x) => x.buys)) {
    const at = new Date(Date.UTC(2026, 11, 18, 17, 0) + Math.min(p.buyMin, lastSale) * 60000).toISOString();
    const club = await purchase(p.email, 'booker-stock-club', at);
    if (p.innerCircle) await purchase(p.email, 'bsc-inner-circle', at, { parent: club });
  }
  // Ivy's later Inner Circle purchase moves next to the others so the time axis covers the launch hours.
  await sql(`update member_purchases set created_at = '2026-12-18T19:40:00Z' where created_at = '2026-12-20T15:00:00Z'`);
  await sql(`insert into webinar_reminder_sends (registration_id, reminder, status)
    select r.id, k.key, case when r.email like '%7@example.test' and k.key = 'day_before' then 'failed' else 'sent' end
    from webinar_registrations r cross join (values ('day_before', '2026-12-17T17:00:00Z'), ('morning_of', '2026-12-18T13:00:00Z'), ('hour_before', '2026-12-18T16:00:00Z'), ('at_start', '2026-12-18T17:00:00Z')) as k(key, due)
    where r.email like 'fan%' and r.created_at < k.due::timestamptz`);
  await sql(`insert into webinar_followup_sends (registration_id, email_key, status)
    select id, case when first_watched_at is null then 'no_show_1' when max_position_seconds < 396 then 'left_early_1' when offer_clicked_at is null then 'reached_offer_1' else 'clicked_offer_1' end, 'sent'
    from webinar_registrations where email like 'fan%' and right(split_part(email, '@', 1), 1) in ('1','3','5','8')`);
  await sql(`insert into webinar_email_clicks (registration_id, email_key)
    select s.registration_id, s.reminder from webinar_reminder_sends s join webinar_registrations r on r.id = s.registration_id
    where r.email like 'fan%' and s.status = 'sent' and r.first_watched_at is not null
      and right(split_part(r.email, '@', 1), 1) in (case s.reminder when 'day_before' then '2' when 'morning_of' then '4' when 'hour_before' then '6' else '9' end, case s.reminder when 'at_start' then '0' else 'x' end, case s.reminder when 'at_start' then '5' else 'x' end)`);
  await sql(`insert into webinar_email_clicks (registration_id, email_key)
    select registration_id, email_key from webinar_followup_sends s join webinar_registrations r on r.id = s.registration_id
    where r.email like 'fan%' and right(split_part(r.email, '@', 1), 1) = '3' on conflict do nothing`);

  await admin.reload({ waitUntil: 'networkidle2' });
  await admin.waitForSelector('[data-testid="chart-funnel"]');
  assert.equal((await chartText('hero-registered')).split('\n')[1], '647', '640 more sign-ups');
  assert.equal(await admin.$$eval('[data-testid="chart-empty"]', (els) => els.length), 0);
  assert.equal(await admin.$$eval('[data-testid="chart-by-source"] li', (els) => els.length), 7, 'top six sources and one row for the rest');
  assert.equal(await admin.$$eval('[data-testid="chart-by-source"] li', (els) => els.at(-1).innerText.split('\n')[0]), 'All others');
  // Sales chart: the hover box gives one bucket's exact numbers, with a crosshair.
  const salesPlot = await admin.$('[data-testid="chart-sales-time"] [role="img"]');
  await salesPlot.scrollIntoView();
  const salesPlotBox = await salesPlot.boundingBox();
  await admin.mouse.move(salesPlotBox.x + 3, salesPlotBox.y + salesPlotBox.height / 2);
  await admin.waitForSelector('[data-testid="sales-readout"]');
  assert.match((await chartText('sales-readout')).replace(/\s+/g, ' '), /^\S.* ET \$1 club \d+ \$99 Inner Circle \d+ Sales \$[\d,]+ Total so far \$[\d,]+$/);
  await admin.mouse.move(2, 2);
  // The 3D funnel loads only where WebGL works; either way there is at most one and no page error.
  await new Promise((r) => setTimeout(r, 1500));
  const stages = await admin.$$eval('[data-testid="funnel-3d"]', (els) => els.map((el) => el.querySelectorAll('canvas').length));
  assert.ok(stages.length <= 1 && stages.every((n) => n === 1), `3D funnel: one canvas or none (${JSON.stringify(stages)})`);
  if (shots) {
    await admin.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await admin.screenshot({ path: join(shots, 'webinar-charts-1280.png'), fullPage: true });
  }
  // Reduced motion: the 3D funnel is never loaded and the bars stay.
  await admin.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }, { name: 'prefers-reduced-motion', value: 'reduce' }]);
  await admin.reload({ waitUntil: 'networkidle2' });
  await admin.waitForSelector('[data-testid="funnel-bought"]');
  await new Promise((r) => setTimeout(r, 1000));
  assert.equal(await admin.$$eval('[data-testid="funnel-3d"]', (els) => els.length), 0, 'reduced motion: bars only');
  assert.equal(await admin.$$eval('[data-testid="chart-funnel"] ol > li', (els) => els.length), 5);
  await admin.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
  // Phone: nothing wider than the screen, a tap shows the hover box, and the page still scrolls.
  await admin.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await admin.reload({ waitUntil: 'networkidle2' });
  await admin.waitForSelector('[data-testid="chart-retention"]');
  assert.equal(await admin.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth), 0, 'charts: no sideways scroll at 390px');
  const overflowing = await admin.$$eval('[data-testid^="chart-"]', (els) => els.filter((el) => el.getBoundingClientRect().right > window.innerWidth + 1).map((el) => el.dataset.testid));
  assert.deepEqual(overflowing, [], 'every chart fits the phone');
  if (shots) {
    await admin.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await new Promise((r) => setTimeout(r, 800));
    await admin.screenshot({ path: join(shots, 'webinar-charts-390.png'), fullPage: true });
    await admin.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await admin.setViewport({ width: 1280, height: 1000 });
    await new Promise((r) => setTimeout(r, 800));
    await admin.screenshot({ path: join(shots, 'webinar-charts-1280-dark.png'), fullPage: true });
  }
  await adminCtx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-webinar-followups: unsubscribe page (valid, repeat, tampered, phone), one-click POST, email link click + page opens, admin Emails numbers (v2), charts and preview');
} finally {
  await browser.close();
}
