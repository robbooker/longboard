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
//  5. The admin preview renders a follow-up for a made-up person, with the unsubscribe line.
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
// its own two days later. Test-mode, refunded and before-the-premiere purchases stay out.
const purchase = async (email, productKey, at, extra = {}) => {
  const person = (await sql(`insert into member_people (email) values ($1) on conflict (email) do update set email = excluded.email returning id`, [email]))[0].id;
  return (await sql(
    `insert into member_purchases (person_id, product_key, kind, status, livemode, refunded, amount, currency, parent_purchase_id, created_at)
     values ($1,$2,$3,$4,$5,$6,$7,'usd',$8,$9) returning id`,
    [person, productKey, productKey === 'booker-stock-club' ? 'subscription' : 'one_time', productKey === 'booker-stock-club' ? 'active' : 'paid',
      extra.livemode ?? true, extra.refunded ?? false, extra.amount ?? (productKey === 'booker-stock-club' ? 100 : 9900), extra.parent ?? null, at],
  ))[0].id;
};
const devClub = (await sql(`update member_purchases set amount = 100 where product_key = 'booker-stock-club' and created_at = '2026-12-18T18:30:00Z' returning id`))[0].id;
await purchase('dev@example.test', 'bsc-inner-circle', '2026-12-18T18:30:00Z', { parent: devClub });
await purchase('ivy@example.test', 'booker-stock-club', '2026-12-18T19:00:00Z');
await purchase('ivy@example.test', 'bsc-inner-circle', '2026-12-20T15:00:00Z');
const testClub = await purchase('jo@example.test', 'booker-stock-club', '2026-12-18T19:10:00Z', { livemode: false });
await purchase('jo@example.test', 'bsc-inner-circle', '2026-12-18T19:10:00Z', { livemode: false, parent: testClub });
await purchase('kai@example.test', 'bsc-inner-circle', '2026-12-18T19:20:00Z', { refunded: true });
await purchase('lou@example.test', 'bsc-inner-circle', '2026-12-17T12:00:00Z');
await sql(`insert into webinar_reminder_sends (registration_id, reminder, status) values ($1,'day_before','sent'),($2,'day_before','sent'),($3,'day_before','failed'),($1,'morning_of','sent')`, [ada, cleo, ben]);
await sql(`insert into webinar_followup_sends (registration_id, email_key, status) values ($1,'clicked_offer_1','sent')`, [cleo]);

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
  await waitFor(async () => (await stats(ada)).page_open_count === 1, 'the page opening is recorded');
  assert.deepEqual(await stats(ada), { page_open_count: 1, visit_count: 1, opened: true });
  assert.deepEqual(await clicks(ada), ['no_show_1'], 'one click on no_show_1');
  await link.reload({ waitUntil: 'networkidle2' });
  await waitFor(async () => (await stats(ada)).page_open_count === 2, 'the reload is another opening');
  assert.deepEqual(await stats(ada), { page_open_count: 2, visit_count: 1, opened: true }, 'same visit');
  assert.deepEqual(await clicks(ada), ['no_show_1'], 'a reload is not another click');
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
  await admin.goto(`${base}/admin/webinar-registrations`, { waitUntil: 'networkidle2' });
  await admin.waitForSelector('[data-testid="webinar-emails"]');
  // Sales box: 2 club ($2), 2 Inner Circle ($198: one at checkout, one later), $200 in all.
  const salesBox = await admin.$('[data-testid="webinar-sales"]');
  const sales = await salesBox.evaluate((el) => ({
    text: el.innerText,
    tiles: [...el.querySelectorAll('[data-testid^="sales-"]')].map((t) => [...t.children].map((c) => c.innerText.trim())),
  }));
  assert.deepEqual(sales.tiles, [
    ['$1 Booker Stock Club', '2', '$2'],
    ['$99 Inner Circle', '2', '$198', '1 with the club at checkout, 1 on their own later'],
    ['Total', '$200', '4 purchases'],
  ], 'sales since the premiere, without test-mode, refunded or earlier purchases');
  const rateLines = (id) => salesBox.$eval(`[data-testid="${id}"]`, (el) => [...el.querySelectorAll('dl > div')].map((r) => [...r.children].map((c) => c.innerText.trim())));
  // 7 registered, 2 watched (Ben, Cleo), 1 reached and clicked (Cleo), 1 registrant bought (Dev); $200 in all, 4 emails sent.
  assert.deepEqual(await rateLines('rates-conversion'), [
    ['Registered to watched', '28.6%'],
    ['Watched to reached the offer', '50.0%'],
    ['Reached the offer to clicked', '100.0%'],
    ['Clicked to bought', '100.0%'],
    ['Bought, of everyone registered', '14.3%'],
    ['Bought, of everyone who watched', '50.0%'],
    ['Added the $99 Inner Circle, of club buyers', '100.0%'],
  ], 'conversion percentages, to one decimal');
  assert.deepEqual(await rateLines('rates-revenue'), [
    ['Per registrant', '$29'],
    ['Per viewer', '$100'],
    ['Per person who reached the offer', '$200'],
    ['Per buyer (average order)', '$100'],
    ['Per email sent', '$50'],
  ], 'revenue per registrant, viewer, offer viewer, buyer and email');
  assert.match(await salesBox.$eval('[data-testid="buyers-note"]', (el) => el.innerText), /^1 of the 2 club buyers registered for the briefing\. Total sales and the revenue figures also include buyers who did not register/, 'Ivy bought without registering: the note says so');
  assert.ok(!/\blive\b/i.test(sales.text) && !sales.text.includes('\u2014'), 'sales box: never the word live, no long dashes');
  if (shots) {
    await admin.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await salesBox.screenshot({ path: join(shots, 'admin-sales-box.png') });
    await admin.screenshot({ path: join(shots, 'admin-sales-page-top.png') });
  }
  const section = await admin.$eval('[data-testid="webinar-emails"]', (el) => ({
    text: el.innerText,
    rows: [...el.querySelectorAll('table tbody tr')].map((tr) => [...tr.children].map((c) => c.innerText.trim())),
    segments: Object.fromEntries([...el.querySelectorAll('ul[aria-label="People by what they did"] li')].map((li) => [li.children[0].innerText.trim(), Number(li.children[1].innerText)])),
  }));
  const row = (label) => section.rows.find((r) => r[0] === label);
  assert.deepEqual(row('Reminder: morning of').slice(4, 6), ['1', '0']);
  const followups = [
    ['No-show 01: Friday evening', 'Did not watch', 'Dec 18, 2026, 6:00 PM ET'],
    ['Left early 03: first (Friday evening, or 1 hour after they stop)', 'Left early', 'Dec 18, 2026, 6:00 PM ET'],
    ['Reached offer 05: first (Friday evening, or 1 hour after they stop)', 'Reached the offer', 'Dec 18, 2026, 6:00 PM ET'],
    ['Clicked offer 08: first (Friday evening, or 1 hour after they stop)', 'Clicked the offer', 'Dec 18, 2026, 6:00 PM ET'],
    ['No-show 02: Saturday morning', 'Did not watch', 'Dec 19, 2026, 10:00 AM ET'],
    ['Clicked offer 09: Saturday', 'Clicked the offer', 'Dec 19, 2026, 10:00 AM ET'],
    ['Left early 04: Sunday', 'Left early', 'Dec 20, 2026, 10:00 AM ET'],
    ['Reached offer 06: Sunday', 'Reached the offer', 'Dec 20, 2026, 10:00 AM ET'],
    ['No-show 10: Tuesday Dec 22', 'Did not watch', 'Dec 22, 2026, 10:00 AM ET'],
    ['Left early 12: Tuesday Dec 22', 'Left early', 'Dec 22, 2026, 10:00 AM ET'],
    ['Reached offer 14: Tuesday Dec 22', 'Reached the offer', 'Dec 22, 2026, 10:00 AM ET'],
    ['Clicked offer 16: Tuesday Dec 22', 'Clicked the offer', 'Dec 22, 2026, 10:00 AM ET'],
    ['No-show 11: Monday Dec 28', 'Did not watch', 'Dec 28, 2026, 10:00 AM ET'],
    ['Left early 13: Monday Dec 28', 'Left early', 'Dec 28, 2026, 10:00 AM ET'],
    ['Reached offer 15: Monday Dec 28', 'Reached the offer', 'Dec 28, 2026, 10:00 AM ET'],
    ['Clicked offer 17: Monday Dec 28', 'Clicked the offer', 'Dec 28, 2026, 10:00 AM ET'],
    ['Deadline 07: Jan 1 (everyone who did not buy)', 'Did not watch, Left early, Reached the offer, Clicked the offer', 'Jan 1, 2027, 10:00 AM ET'],
  ];
  const firstLine = (cell) => cell.split('\n')[0];
  assert.deepEqual(section.rows.slice(4).map((r) => [r[0], r[1], firstLine(r[2])]), followups, 'the seventeen follow-ups, in send order, with group and Eastern time');
  for (const [label] of followups) {
    assert.doesNotMatch(row(label)[3], /Draft/, `${label} is Liz's final copy`);
  }
  for (const label of followups.slice(1, 4).map((f) => f[0])) {
    assert.match(row(label)[3], /Triggered/, `${label} is triggered`);
    assert.match(row(label)[2], /or about 60 min after someone moves up into this group and stops watching/);
  }
  assert.match(row('Deadline 07: Jan 1 (everyone who did not buy)')[3], /Deadline/);
  assert.deepEqual(row('Clicked offer 08: first (Friday evening, or 1 hour after they stop)').slice(4, 6), ['1', '0'], 'clicked offer first: 1 sent');
  assert.match(row('Clicked offer 08: first (Friday evening, or 1 hour after they stop)')[3], /Upcoming/);
  assert.equal(row('No-show 01: Friday evening')[6], '1', 'one person (Ada) would get the first no-show email');
  assert.deepEqual(row('No-show 01: Friday evening').slice(7), ['1', '0'], 'Ada clicked its link, has not watched since');
  assert.deepEqual(row('Reminder: day before').slice(4), ['2', '1', '-', '0', '0'], 'day-before reminder: 2 sent, 1 failed, no clicks yet (reminder clicks are tracked)');
  assert.doesNotMatch(row('Left early 03: first (Friday evening, or 1 hour after they stop)')[3], /Skipped/, 'Ben is not skipped: the first email waits for him');
  assert.equal(row('Left early 03: first (Friday evening, or 1 hour after they stop)')[6], '1', 'Ben gets it about an hour after he stops');
  assert.match(row('Clicked offer 09: Saturday')[3], /Skipped: watching 1/, 'Cleo was watching within the hour before 10 AM Saturday');
  assert.equal(row('Left early 04: Sunday')[6], '1', 'Ben would get Sunday\'s');
  const limit = await admin.$eval('[data-testid="followup-limit"]', (el) => el.innerText);
  assert.match(limit, /at most 5 follow-ups per person \(plus the deadline email; the clicked-offer first email may go 1 over, once\)/);
  assert.match(limit, /at most one per day \(Eastern\); none from 9 PM to 8 AM Eastern\./);
  assert.match(limit, /about 60 minutes after someone moves up into it and stops watching/);
  assert.match(limit, /only the deadline email left\): 0(?: · |$)/, 'at-limit count (a quiet-hours note may follow after 9 PM Eastern)');
  const pageStats = await admin.$eval('[data-testid="watch-stats"]', (el) =>
    Object.fromEntries([...el.querySelectorAll('li')].map((li) => [li.children[0].innerText.trim(), li.children[1].innerText.trim()])));
  assert.deepEqual(pageStats, {
    'Opened the page': '2', 'Opened, never played': '1', 'Page opens': '5', 'Came back': '1', 'Return visits': '1',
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
  assert.deepEqual(personVisits.Ada, ['2 opens, 1 visit', '-'], 'Ada: opened twice, never played');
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
  await adminCtx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-webinar-followups: unsubscribe page (valid, repeat, tampered, phone), one-click POST, email link click + page opens, admin Emails numbers (v2) and preview');
} finally {
  await browser.close();
}
