import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';
import { entries, released } from '../../content/securityChecks.ts';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3598';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54798';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const path = '/chat?page=security-checks';
const link = `a[href="${path}"]`;
const panel = '[data-security-checks]';
const timeout = 60000 * Number(process.env.CHAT_TIMING_SCALE || 1);
const seed = await fetch(fixture + '/test/sql', {
  method: 'POST',
  headers: { 'content-type': 'application/json' },
  body: JSON.stringify({
    sql: "update profiles set role = case when email = $1 then 'admin' else 'user' end where email in ($1,$2)",
    args: ['alice@example.test', 'bob@example.test'],
  }),
});
assert.equal(seed.status, 200, await seed.text());

const browser = await puppeteer.launch({
  headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'],
});
const errors = [];
async function login(email) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', error => errors.push(error.message));
  await page.setViewport({ width: 1440, height: 900 });
  await signIn(page, base, email);
  return page;
}
try {
  const admin = await login('alice@example.test');
  await admin.waitForFunction(selector => {
    const row = document.querySelector(selector);
    return row?.checkVisibility() && Object.keys(row).some(key =>
      key.startsWith('__reactProps$') && typeof row[key]?.onClick === 'function');
  }, { timeout }, link);
  assert.equal(await admin.$eval(link, row => row.innerText.trim()), 'Security checks');
  await admin.click(link);
  const week = `${panel} section[id="${entries[0].date}"]`;
  await admin.waitForSelector(week, { visible: true, timeout });
  assert.equal(await admin.$eval(panel + ' h1', el => el.textContent), 'Security checks');
  assert.equal(await admin.$eval(link, row => row.checkVisibility() && row.getAttribute('aria-current')), 'page');
  assert.deepEqual(await admin.$$eval(week + ' dd', nodes => nodes.map(n => Number(n.textContent))),
    [entries[0].looked.length, entries[0].found, entries[0].fixed.length]);
  await admin.setViewport({ width: 375, height: 812, isMobile: true });
  // Opening the page's own address on a phone shows it (the app drops a #part of the address, so a week is not linked to directly).
  const direct = base + path;
  await admin.goto(direct, { waitUntil: 'domcontentloaded' });
  await admin.waitForSelector(panel + ' h1', { visible: true, timeout });
  assert(await admin.$eval(panel, el => el.scrollWidth <= el.clientWidth));
  const member = await login('bob@example.test');
  if (!released) {
    assert.equal(await member.$(link), null);
    await member.goto(direct, { waitUntil: 'domcontentloaded' });
    await member.waitForFunction(() => [...document.querySelectorAll('textarea[aria-label^="Message "]')].some(el =>
      el.checkVisibility() && Object.keys(el).some(key => key.startsWith('__reactProps$'))), { timeout });
    assert.equal(await member.$(link + ', ' + panel), null);
    assert.equal(await member.evaluate(async () => (await fetch('/api/chat/security-checks')).status), 404);
  } else {
    await member.waitForSelector(link, { visible: true, timeout });
    await member.goto(direct, { waitUntil: 'domcontentloaded' });
    await member.waitForSelector(panel + ' h2', { visible: true, timeout });
    assert.deepEqual(await member.$$eval(panel + ' time', nodes => nodes.map(n => n.dateTime)),
      entries.filter(entry => entry.released).map(entry => entry.date));
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
