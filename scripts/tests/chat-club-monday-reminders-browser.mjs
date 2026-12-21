// Monday session reminders admin page end-to-end browser test (ports 3631 / 54831). Synthetic data
// only; no email is sent (the sender's rules are covered by lib/__tests__/clubMondayReminders.test.ts,
// and the server has no mail key, so "Send a test to me" answers that it could not be sent).
// The clock is pinned to a weekday at 3 PM Eastern (never a Monday morning mid-session).
// Verifies:
//  1. A non-admin is sent away from /admin/club-monday-reminders and refused by its API.
//  2. Admin Alice sees the next session (Monday 8 AM Eastern, Booker Stock Club room), "Waiting
//     for approval", the switch-off note, the audience count (active club and Inner Circle members,
//     without a refunded, test-mode or opted-out one), and both email previews with Liz's revised
//     subjects and send times.
//  3. Approve: "Approved", approved by her. Change the time to 9:00: both send times move (Sunday
//     6 PM stays, Monday 8:45 AM), the copy says 9 AM, and it is waiting for approval again with the
//     "changed since it was approved" line. Approve again. Skip (confirm): "Skipped", Approve off.
//  4. A stale page (someone changed it meanwhile) is refused and refreshed.
//  5. The email button's click link records the first click and opens the club room's sign-in.
//  6. The page fits a 390px phone with no sideways scroll.
//  When CHAT_SHOT_DIR is set: screenshots of the page (desktop and phone).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3631';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54831';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

await sql(`update profiles set role = 'admin' where email = 'alice@example.test'`);
await sql(`update profiles set role = 'user' where email = 'bob@example.test'`);
// This week's seeded row (the migration's) is replaced by the page's own default week.
await sql(`delete from club_monday_sessions`);
const member = async (email, extra = {}) => {
  const person = (await sql(`insert into member_people (email, promo_opted_out_at) values ($1, $2) returning id`, [email, extra.optedOut ? new Date().toISOString() : null]))[0].id;
  const product = extra.innerCircleOnly ? 'bsc-inner-circle' : 'booker-stock-club';
  const purchase = (await sql(`insert into member_purchases (person_id, product_key, kind, status, livemode, refunded) values ($1, $2, 'one_time', $3, $4, $5) returning id`, [person, product, extra.refunded ? 'refunded' : 'paid', !extra.testMode, extra.refunded ?? false]))[0].id;
  await sql(`insert into member_entitlements (person_id, entitlement_key, product_key, purchase_id, granted_by) values ($1, $2, $3, $4, 'stripe')`, [person, extra.innerCircleOnly ? 'bsc-inner-circle' : 'club-room', product, purchase]);
  return person;
};
const ann = await member('ann.member@example.test');
await member('cal.member@example.test');
await member('refunded.member@example.test', { refunded: true });
await member('optout.member@example.test', { optedOut: true });
await member('ic.member@example.test', { innerCircleOnly: true });
await member('testmode.member@example.test', { testMode: true });

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const text = (page, sel) => page.$eval(sel, (el) => el.innerText.trim());
const statusOf = (page) => page.$eval('[data-testid="monday-session"] [data-testid="monday-status"]', (el) => el.innerText.trim());
const waitStatus = (page, want) =>
  page.waitForFunction((w) => document.querySelector('[data-testid="monday-session"] [data-testid="monday-status"]')?.textContent?.trim() === w, { timeout: 30000 }, want);
const hydrated = (page, sel) =>
  page.waitForFunction((s) => {
    const el = document.querySelector(s);
    return !!el && Object.keys(el).some((k) => k.startsWith('__reactProps$') && typeof el[k]?.onClick === 'function');
  }, { timeout: 90000 }, sel);
try {
  // 1. Not an admin.
  const bobCtx = await browser.createBrowserContext();
  const bob = await bobCtx.newPage();
  bob.setDefaultTimeout(90000);
  await signIn(bob, base, 'bob@example.test');
  await bob.goto(`${base}/admin/club-monday-reminders`, { waitUntil: 'networkidle2' });
  assert.equal(new URL(bob.url()).pathname, '/', 'a non-admin is sent away');
  const refused = await bob.evaluate(async () => (await fetch('/api/admin/club-monday-reminders', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ action: 'test' }) })).status);
  assert.equal(refused, 403, 'a non-admin cannot use the API');
  await bobCtx.close();

  // 2. Admin Alice.
  const ctx = await browser.createBrowserContext();
  const page = await ctx.newPage();
  page.setDefaultTimeout(90000);
  page.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  await page.setViewport({ width: 1280, height: 1000 });
  await signIn(page, base, 'alice@example.test');
  await page.goto(`${base}/admin/club-monday-reminders`, { waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid="monday-session"]');
  await hydrated(page, '[data-testid="monday-approve"]');
  const label = await text(page, '[data-testid="monday-session-label"]');
  assert.match(label, /^Monday, [A-Z][a-z]+ \d{1,2} at 8 AM Eastern$/, label);
  assert.equal(await statusOf(page), 'Waiting for approval');
  assert.match(await text(page, '[data-testid="monday-session"]'), /Booker Stock Club room/);
  assert.match(await text(page, '[data-testid="monday-switch-off"]'), /Sending is switched off/);
  assert.match(await text(page, 'header'), /\(3 today\)/, 'audience: the two club members and the Inner Circle member');
  assert.equal(await text(page, '[data-testid="monday-preview-subject-day_before"]'), 'Before the opening bell tomorrow.');
  assert.equal(await text(page, '[data-testid="monday-preview-subject-morning_of"]'), 'I\u2019ll be live in 15 minutes!');
  assert.match(await text(page, '[data-testid="monday-email-day_before"]'), /Sunday, [A-Z][a-z]+ \d{1,2}, 6 PM Eastern/);
  assert.match(await text(page, '[data-testid="monday-email-morning_of"]'), /Monday, [A-Z][a-z]+ \d{1,2}, 7:45 AM Eastern/);
  const frameHtml = await page.$eval('[data-testid="monday-email-day_before"] iframe', (f) => f.getAttribute('srcdoc'));
  assert.match(frameHtml, /I&rsquo;ll be live in the Booker Stock Club room tomorrow at 8 AM Eastern\./);
  assert.match(frameHtml, /Open the Booker Stock Club &rarr;[\s\S]*See you in the morning![\s\S]*I love the heck out of you,<br><br>Rob/);
  assert.match(frameHtml, />Booker Stock Club<\/p>/);
  if (shots) await page.screenshot({ path: join(shots, 'monday-reminders-waiting-1280.png'), fullPage: true });

  // 3. Approve, change, approve again, skip.
  await page.click('[data-testid="monday-approve"]');
  await waitStatus(page, 'Approved');
  assert.match(await text(page, '[data-testid="monday-session"]'), /Approved by alice@example\.test/);
  await page.click('[data-testid="monday-change"]');
  await page.waitForSelector('[data-testid="monday-form"]');
  await page.$eval('[data-testid="monday-time"]', (el) => {
    const set = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    set.call(el, '09:00');
    el.dispatchEvent(new Event('input', { bubbles: true }));
  });
  assert.match(await text(page, '[data-testid="monday-send-morningOf"]'), /^8:45 AM, 15 minutes before the session$/, 'Reminder 02 follows the new time');
  await page.click('[data-testid="monday-save"]');
  await waitStatus(page, 'Waiting for approval');
  assert.match(await text(page, '[data-testid="monday-session-label"]'), /at 9 AM Eastern$/);
  assert.match(await text(page, '[data-testid="monday-session"]'), /Changed since it was approved: please approve again/);
  assert.match(await text(page, '[data-testid="monday-email-morning_of"]'), /Monday, [A-Z][a-z]+ \d{1,2}, 8:45 AM Eastern/);
  assert.match(await text(page, '[data-testid="monday-email-day_before"]'), /Sunday, [A-Z][a-z]+ \d{1,2}, 6 PM Eastern/);
  assert.match(await page.$eval('[data-testid="monday-email-day_before"] iframe', (f) => f.getAttribute('srcdoc')), /room tomorrow at 9 AM Eastern\./);
  assert.match(await page.$eval('[data-testid="monday-email-morning_of"] iframe', (f) => f.getAttribute('srcdoc')), /room at 9 AM Eastern\./);
  assert.equal(await page.$('[data-testid="monday-warnings"]'), null, 'no copy warning at 9 AM (before the open)');
  if (shots) await page.screenshot({ path: join(shots, 'monday-reminders-changed-1280.png'), fullPage: true });
  await page.click('[data-testid="monday-approve"]');
  await waitStatus(page, 'Approved');
  const row = (await sql(`select status, version, approved_version, session_time, morning_of_at from club_monday_sessions`))[0];
  assert.equal(row.status, 'approved');
  assert.equal(row.version, 2);
  assert.equal(row.approved_version, 2);
  assert.equal(row.session_time, '09:00');

  // 4. A stale page: someone else changes it; this page's approve is refused and refreshed.
  await sql(`update club_monday_sessions set version = version + 1, status = 'waiting', approved_version = null`);
  page.once('dialog', (d) => d.accept());
  await page.click('[data-testid="monday-skip"]');
  await page.waitForFunction(() => /changed this session a moment ago/.test(document.querySelector('[data-testid="monday-notice"]')?.textContent ?? ''), { timeout: 30000 });
  assert.equal(await statusOf(page), 'Waiting for approval');
  page.once('dialog', (d) => d.accept());
  await page.click('[data-testid="monday-skip"]');
  await waitStatus(page, 'Skipped');
  assert.equal(await page.$eval('[data-testid="monday-approve"]', (b) => b.disabled), true, 'a skipped week cannot be approved as is');
  assert.equal((await sql(`select status from club_monday_sessions`))[0].status, 'skipped');

  // Send a test to me: no mail key here, so it says it could not be sent (and records nothing).
  await page.click('[data-testid="monday-test"]');
  await page.waitForFunction(() => /could not be sent|Test sent/.test(document.querySelector('[data-testid="monday-notice"]')?.textContent ?? ''), { timeout: 30000 });
  assert.equal((await sql(`select count(*)::int as n from club_monday_reminder_sends`))[0].n, 0);

  // 5. The email button's click link.
  const session = (await sql(`select id from club_monday_sessions`))[0].id;
  const clickId = (await sql(`insert into club_monday_reminder_sends (session_id, email_key, person_id, status) values ($1, 'day_before', $2, 'sent') returning click_id`, [session, ann]))[0].click_id;
  const res = await fetch(`${base}/api/club/monday-reminders/click?c=${clickId}`, { redirect: 'manual' });
  assert.equal(res.status, 302);
  assert.match(res.headers.get('location') ?? '', /\/login\?next=%2Fchat%3Froom%3Dclub$/);
  const first = (await sql(`select clicked_at from club_monday_reminder_sends where click_id = $1`, [clickId]))[0].clicked_at;
  assert(first, 'the click is recorded');
  const token = 'A'.repeat(43);
  const res2 = await fetch(`${base}/api/club/monday-reminders/click?c=${clickId}&t=${token}`, { redirect: 'manual' });
  assert.match(res2.headers.get('location') ?? '', new RegExp(`/join/club/welcome\\?t=${token}$`));
  assert.equal(String((await sql(`select clicked_at from club_monday_reminder_sends where click_id = $1`, [clickId]))[0].clicked_at), String(first), 'only the first click time is kept');

  // 6. Phone.
  await page.setViewport({ width: 390, height: 844, isMobile: true });
  await page.reload({ waitUntil: 'networkidle2' });
  await page.waitForSelector('[data-testid="monday-session"]');
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);
  assert(overflow <= 1, `no sideways scroll at 390px (overflow ${overflow}px)`);
  if (shots) {
    await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await page.screenshot({ path: join(shots, 'monday-reminders-390.png'), fullPage: true });
  }
  await ctx.close();

  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-club-monday-reminders: non-admin refused, next session + previews + audience, approve / change (times follow) / re-approve / stale / skip, test send, click link, phone');
} finally {
  await browser.close();
}
