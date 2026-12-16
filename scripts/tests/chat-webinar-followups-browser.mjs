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
//  4. Admin Alice sees the Emails section on /admin/webinar-registrations: reminders and the nine
//     follow-ups (label, Eastern send time, group, Draft status) with sent and failed counts, the
//     limits line (3 per person plus the deadline email, one per day), "Skipped: watching" for
//     someone active within the hour before a send, segment counts, unsubscribes, and the emails each person got; a
//     non-admin is sent away.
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
const ben = await reg('Ben', 'ben@example.test', { watchedAt: '2026-12-18T17:02:00Z', position: 600 });
// Ben was watching at 5:30 PM ET Friday, within the hour before the 6 PM left-early email: skipped for it.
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
await buyer('dev@example.test', '2026-12-18T18:30:00Z');
await buyer('gus@example.test', '2025-03-01T12:00:00Z');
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
  const section = await admin.$eval('[data-testid="webinar-emails"]', (el) => ({
    text: el.innerText,
    rows: [...el.querySelectorAll('table tbody tr')].map((tr) => [...tr.children].map((c) => c.innerText.trim())),
    segments: Object.fromEntries([...el.querySelectorAll('li')].map((li) => [li.children[0].innerText.trim(), Number(li.children[1].innerText)])),
  }));
  const row = (label) => section.rows.find((r) => r[0] === label);
  assert.deepEqual(row('Reminder: day before').slice(4), ['2', '1', '-'], 'day-before reminder: 2 sent, 1 failed');
  assert.deepEqual(row('Reminder: morning of').slice(4, 6), ['1', '0']);
  const followups = [
    ['No-show: Friday afternoon', 'Did not watch', 'Dec 18, 2026, 4:00 PM ET'],
    ['Left early: Friday evening', 'Left early', 'Dec 18, 2026, 6:00 PM ET'],
    ['Reached offer: Friday evening', 'Reached the offer', 'Dec 18, 2026, 6:00 PM ET'],
    ['Clicked offer: Friday evening', 'Clicked the offer', 'Dec 18, 2026, 6:00 PM ET'],
    ['No-show: Saturday morning', 'Did not watch', 'Dec 19, 2026, 10:00 AM ET'],
    ['Clicked offer: Saturday', 'Clicked the offer', 'Dec 19, 2026, 10:00 AM ET'],
    ['Left early: Sunday', 'Left early', 'Dec 20, 2026, 10:00 AM ET'],
    ['Reached offer: Sunday', 'Reached the offer', 'Dec 20, 2026, 10:00 AM ET'],
    ['Last chance (deadline)', 'Reached the offer, Clicked the offer', 'Jan 1, 2027, 10:00 AM ET'],
  ];
  assert.deepEqual(section.rows.slice(4).map((r) => [r[0], r[1], r[2]]), followups, 'the nine follow-ups, in send order, with group and Eastern time');
  for (const [label] of followups) assert.match(row(label)[3], /Draft, held/, `${label} shows Draft`);
  assert.deepEqual(row('Clicked offer: Friday evening').slice(4, 6), ['1', '0'], 'clicked offer Friday: 1 sent');
  assert.match(row('Clicked offer: Friday evening')[3], /Upcoming/);
  assert.equal(row('No-show: Friday afternoon')[6], '1', 'one person (Ada) would get the first no-show email now');
  assert.match(row('Left early: Friday evening')[3], /Skipped: watching 1/, 'Ben was watching within the hour before 6 PM');
  assert.equal(row('Left early: Friday evening')[6], '0', 'so nobody would get the Friday left-early email');
  assert.doesNotMatch(row('Left early: Sunday')[3], /Skipped/);
  assert.equal(row('Left early: Sunday')[6], '1', 'Ben still gets Sunday\'s');
  const limit = await admin.$eval('[data-testid="followup-limit"]', (el) => el.innerText);
  assert.match(limit, /at most 3 follow-ups per person \(plus the deadline email\)/);
  assert.match(limit, /at most one per day \(Eastern\)/);
  assert.match(limit, /only the deadline email left\): 0$/);
  assert.deepEqual(section.segments, {
    Bought: 1, 'Clicked the offer': 1, 'Reached the offer': 0, 'Left early': 1, 'Did not watch': 3,
    Unsubscribed: 3, 'Members before the start (skipped)': 1,
  });
  assert.match(section.text, /offer time is not set/);
  assert.ok(!/\blive\b/i.test(section.text), 'never the word live');
  // Per person: Ben has one failed reminder, Ada two sent.
  const personEmails = await admin.$$eval('table[aria-label="Registrants"] tbody tr', (trs) =>
    Object.fromEntries(trs.map((tr) => [tr.children[0].innerText.trim(), tr.lastElementChild.innerText.trim()])));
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
  const previewRes = await admin.goto(`${base}/api/admin/webinar/followups/preview?email=reached_offer_1`, { waitUntil: 'networkidle2' });
  assert.equal(previewRes.status(), 200);
  const preview = await admin.evaluate(() => document.body.innerText);
  assert.match(preview, /Hi Alex,/);
  assert.match(preview, /\[DRAFT\]/);
  assert.match(preview, /Unsubscribe/);
  assert.match(preview, /Watch the briefing/);
  if (shots) await admin.screenshot({ path: join(shots, 'followup-email-reached-offer-1.png'), fullPage: true });
  await adminCtx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-webinar-followups: unsubscribe page (valid, repeat, tampered, phone), one-click POST, admin Emails numbers and preview');
} finally {
  await browser.close();
}
