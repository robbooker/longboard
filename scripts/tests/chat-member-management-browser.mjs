// #574 Member Management end-to-end browser test (ports 3574 / 54774). Synthetic users only.
// Verifies:
//  1. Signed-out & non-manager admin (Dana) get 401/403 from every route and are redirected from /admin/members;
//  2. Named manager (Alice) sees empty state on open (no default 50 rows, no query in URL), searches by name,
//     finds Longboard accounts and buyers without a chat profile;
//  3. Giving Rockwell Team access updates the member's rooms list AND Mallory's already-signed-in chat tab
//     gains Rockwell without signing out;
//  4. Removing Bob's boardroom-cohort-2 tag removes LB Boardroom from both the card and Bob's already-signed-in
//     chat tab without signing out, and re-adding restores it;
//  5. Confirmation modal appears before every change; History records each change; Purchases disclosure starts closed;
//  6. Zero developer jargon on the page ("entitlement", "revoke", "Stripe");
//  7. Phone viewport (390 px wide) has zero sideways scrolling and tap targets >= 40 px.
// CHAT_SHOT_DIR writes search-results.png, open-card-light.png, open-card-dark.png, open-card-phone.png,
// confirm-prompt.png, and not-allowed.png.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3574';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54774';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));

const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const desktop = { width: 1280, height: 900 };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});

const errors = [];
const watchErrors = (page) => {
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
};

const apiCall = (page, path, method = 'GET', body) =>
  page.evaluate(
    async ({ path, method, body }) => {
      const res = await fetch(path, {
        method,
        headers: body === undefined ? {} : { 'content-type': 'application/json' },
        body: body === undefined ? undefined : JSON.stringify(body),
      });
      const json = await res.json().catch(() => null);
      return { status: res.status, body: json };
    },
    { path, method, body },
  );

try {
  // 1. Signed-out: API returns 401 and page redirects to /login.
  assert.equal((await fetch(`${base}/api/admin/members`)).status, 401, 'signed out GET returns 401');
  assert.equal(
    (await fetch(`${base}/api/admin/members`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ query: 'bob' }),
    })).status,
    401,
    'signed out POST search returns 401',
  );

  // 2. Second admin (Dana) who is NOT in chat_member_managers gets 403 on EVERY route and redirects from page.
  {
    const ctx = await browser.createBrowserContext();
    const page = await ctx.newPage();
    watchErrors(page);
    await page.setViewport(desktop);
    await signIn(page, base, 'dana@example.test');

    const bobId = '00000000-0000-4000-8000-000000000002';
    const routes = [
      ['/api/admin/members', 'GET', undefined],
      ['/api/admin/members', 'POST', { query: 'bob' }],
      ['/api/admin/members/detail', 'POST', { memberKey: `lb:${bobId}` }],
      ['/api/admin/members/tags', 'POST', { userId: bobId, tag: 'boardroom-cohort-1' }],
      ['/api/admin/members/tags', 'DELETE', { userId: bobId, tag: 'boardroom-cohort-2' }],
      ['/api/admin/members/bulk-tag', 'POST', { tag: 'boardroom-cohort-1', emails: ['bob@example.test'] }],
      ['/api/admin/members/entitlements', 'POST', { email: 'mallory@example.test', key: 'rockwell' }],
      ['/api/admin/members/entitlements', 'PATCH', { action: 'revoke', id: '00000000-0000-4000-8000-000000000099' }],
      ['/api/admin/members/welcome', 'POST', { person_id: '00000000-0000-4000-8000-000000000099' }],
    ];
    for (const [path, method, body] of routes) {
      const r = await apiCall(page, path, method, body);
      assert.equal(r.status, 403, `non-manager admin refused on ${method} ${path}`);
      assert.equal(r.body?.error, 'member_manager_only', `expected member_manager_only on ${method} ${path}`);
    }

    await page.goto(`${base}/admin/members`, { waitUntil: 'networkidle0' });
    assert(!page.url().includes('/admin/members'), `non-manager admin redirected away from /admin/members`);
    if (shots) {
      await sleep(250);
      await page.screenshot({ path: `${shots}/not-allowed.png` });
    }
    await ctx.close();
  }

  // 3. Open Mallory's chat tab BEFORE any change (she has no boardroom-cohort-1/2 and no rockwell grant yet).
  const malloryCtx = await browser.createBrowserContext();
  const malloryPage = await malloryCtx.newPage();
  watchErrors(malloryPage);
  await malloryPage.setViewport(desktop);
  await signIn(malloryPage, base, 'mallory@example.test');
  await malloryPage.goto(`${base}/chat?room=social`, { waitUntil: 'domcontentloaded' });
  const malloryRockwellBefore = await apiCall(malloryPage, '/api/chat/opening?room=rockwell');
  assert.equal(malloryRockwellBefore.status, 403, 'member cannot open rockwell before grant');
  assert.equal(malloryRockwellBefore.body?.error, 'room_forbidden');

  // 4. Open Bob's chat tab BEFORE tag removal (he starts with boardroom-cohort-2 -> has main).
  const bobCtx = await browser.createBrowserContext();
  const bobPage = await bobCtx.newPage();
  watchErrors(bobPage);
  await bobPage.setViewport(desktop);
  await signIn(bobPage, base, 'bob@example.test');
  await bobPage.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  const bobMainBefore = await apiCall(bobPage, '/api/chat/opening?room=main');
  assert.equal(bobMainBefore.status, 200, 'cohort member starts with LB main room');

  // 5. Manager (Alice) uses /admin/members.
  const managerCtx = await browser.createBrowserContext();
  const page = await managerCtx.newPage();
  watchErrors(page);
  await page.setViewport(desktop);
  await signIn(page, base, 'alice@example.test');
  await page.goto(`${base}/admin/members`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('input[aria-label="Search by name or email"]', { timeout: 60000 });

  // Empty search shows nobody + hint, never puts query in URL.
  assert.equal(await page.$$eval('[data-member-result]', (els) => els.length), 0, 'empty search shows zero rows');
  const initialText = await page.evaluate(() => document.body.innerText);
  assert.match(initialText, /Type a member.s name, email, or chat name/);

  // Search matching multiple accounts (Longboard + buyer without chat profile) -> capture search-results.png.
  await page.type('input[aria-label="Search by name or email"]', 'example.test');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length >= 4, { timeout: 20000 });
  assert(!page.url().includes('?'), 'search query never appears in URL');
  if (shots) {
    await sleep(250);
    await page.screenshot({ path: `${shots}/search-results.png` });
  }

  // Search by name for buyer without a chat profile ("Claire") -> open card -> verify no-chat-profile & closed Purchases.
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'Claire');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card]', { timeout: 20000 });
  await page.waitForSelector('[data-no-chat-profile="true"]', { timeout: 20000 });
  const purchasesOpenDefault = await page.$eval('[data-member-card] details', (el) => el.open);
  assert.equal(purchasesOpenDefault, false, 'Purchases disclosure is closed by default');
  const bulkOpenDefault = await page.$eval('[data-bulk-tag-disclosure]', (el) => el.open);
  assert.equal(bulkOpenDefault, false, 'Bulk tag disclosure is closed by default');

  // A member who signs in through ShortScout (no Rob Booker account): the card shows their real level
  // and the rooms it opens, read-only. (The chat's own reader answers "invalid" for an account nobody
  // is signed in as, which showed here as "None" and no rooms.)
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'S');
  await sleep(600);
  assert.equal(await page.$$eval('[data-member-result]', (els) => els.length), 0, 'one letter shows nobody');
  assert.match(await page.evaluate(() => document.body.innerText), /at least two letters/);
  await page.type('input[aria-label="Search by name or email"]', 'cout Test');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card="ca:00000000-0000-4000-8000-000000000099"]', { timeout: 20000 });
  await page.waitForSelector('[data-room-slug="shortscout"]', { timeout: 20000 });
  const scoutCard = await page.$eval('[data-member-card]', (el) => el.innerText);
  assert.match(scoutCard, /Mastermind\s+Managed on the ShortScout site\./, 'a ShortScout sign-in shows Mastermind');
  assert.equal(await page.$('select[aria-label="Choose access to give"]'), null, 'no access to give without an email');
  assert.equal(await page.$('[data-member-card] button[aria-label^="Remove tag"]'), null, 'no tags to change on a ShortScout sign-in');

  // Search by name for Mallory, open her card, give Rockwell Team access.
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'Mallory');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card="lb:00000000-0000-4000-8000-000000000003"]', { timeout: 20000 });

  // Verify no Rockwell room before grant, and verify plain-words copy (no developer terms).
  assert.equal(await page.$('[data-room-slug="rockwell"]'), null, 'Rockwell not open before grant');
  const cardTextBefore = await page.$eval('[data-member-card]', (el) => el.innerText);
  assert.match(cardTextBefore, /Managed on the ShortScout site\./);
  assert(!/\bentitlement\b/i.test(cardTextBefore), 'no "entitlement" jargon on page');
  assert(!/\brevoke[sd]?\b/i.test(cardTextBefore), 'no "revoke" jargon on page');
  assert(!/\bstripe\b/i.test(cardTextBefore), 'no "Stripe" label on page');

  // Select Rockwell Team, add note, trigger confirm dialog -> capture confirm-prompt.png -> confirm!
  await page.select('select[aria-label="Choose access to give"]', 'rockwell');
  await page.type('input[aria-label="Access note (optional)"]', 'Verified order 104');
  await page.click('section[aria-label="Access granted"] form button[type="submit"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  const dialogText = await page.$eval('[role="dialog"]', (el) => el.innerText);
  assert.match(dialogText, /Give Rockwell Team access to/);
  if (shots) {
    await sleep(200);
    await page.screenshot({ path: `${shots}/confirm-prompt.png` });
  }
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find((b) => b.textContent.trim() === 'Give access')?.click();
  });

  // Card refreshes with Rockwell rooms and History entry!
  await page.waitForSelector('[data-room-slug="rockwell"]', { timeout: 20000 });
  await page.waitForSelector('[data-room-slug="rockwell-announcements"]', { timeout: 20000 });
  const historyText = await page.$eval('[data-history-list]', (el) => el.innerText);
  assert.match(historyText, /Gave Rockwell Team access/);
  assert.match(historyText, /Verified order 104/);

  // Capture open card screenshots: desktop light, desktop dark, phone 390px.
  if (shots) {
    await sleep(250);
    await page.screenshot({ path: `${shots}/open-card-light.png`, fullPage: true });
    await page.click('button[aria-label="Switch color theme"]');
    await sleep(250);
    await page.screenshot({ path: `${shots}/open-card-dark.png`, fullPage: true });
    await page.click('button[aria-label="Switch color theme"]');
    await sleep(200);
  }

  // Phone viewport (390px): resize without flipping isMobile so the open card stays mounted;
  // verify zero sideways scroll & tap targets >= 40px on the FULL open card.
  await page.setViewport({ width: 390, height: 844 });
  await page.waitForSelector('[data-member-card="lb:00000000-0000-4000-8000-000000000003"]', { timeout: 10000 });
  await sleep(250);
  const phoneMetrics = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const root = document.querySelector('[data-member-management-root]');
    const cardPresent = Boolean(root?.querySelector('[data-member-card]'));
    const interactive = [...(root?.querySelectorAll('button, input, select, summary') ?? [])].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const tooSmall = interactive
      .map((el) => ({ tag: el.tagName, text: (el.textContent || '').trim().slice(0, 24), h: Math.round(el.getBoundingClientRect().height) }))
      .filter((m) => m.h < 40);
    return { overflow, cardPresent, tooSmall };
  });
  assert.equal(phoneMetrics.cardPresent, true, 'open member card must remain visible on phone');
  assert(phoneMetrics.overflow <= 0, `phone width must not scroll sideways (overflow=${phoneMetrics.overflow})`);
  assert.deepEqual(phoneMetrics.tooSmall, [], 'all phone tap targets must be at least 40px tall');
  if (shots) {
    await page.screenshot({ path: `${shots}/open-card-phone.png`, fullPage: true });
  }
  await page.setViewport(desktop);

  // Check Mallory's ALREADY-SIGNED-IN chat tab gained Rockwell WITHOUT signing out!
  const malloryRockwellAfter = await apiCall(malloryPage, '/api/chat/opening?room=rockwell');
  assert.equal(malloryRockwellAfter.status, 200, 'member chat tab gained rockwell without signing out');
  const malloryRockwellAnnAfter = await apiCall(malloryPage, '/api/chat/opening?room=rockwell-announcements');
  assert.equal(malloryRockwellAnnAfter.status, 200, 'member chat tab gained rockwell-announcements without signing out');
  await malloryPage.goto(`${base}/chat?room=rockwell`, { waitUntil: 'domcontentloaded' });
  await malloryPage.waitForFunction(() => document.body.innerText.includes('Rockwell Team'), { timeout: 20000 });

  // 6. Search Bob, open his card, remove boardroom-cohort-2 tag -> LB room disappears on card AND in Bob's tab!
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'Bob');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card="lb:00000000-0000-4000-8000-000000000002"]', { timeout: 20000 });
  await page.waitForSelector('[data-room-slug="main"]', { timeout: 20000 });
  await page.waitForSelector('[data-member-tag="boardroom-cohort-2"]', { timeout: 20000 });

  await page.click('button[aria-label="Remove tag boardroom-cohort-2"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  assert.match(await page.$eval('[role="dialog"]', (el) => el.innerText), /Remove the tag boardroom-cohort-2 from/);
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find((b) => b.textContent.trim() === 'Remove tag')?.click();
  });

  await page.waitForFunction(
    () =>
      Boolean(document.querySelector('[data-member-card="lb:00000000-0000-4000-8000-000000000002"]')) &&
      !document.querySelector('[data-member-tag="boardroom-cohort-2"]') &&
      Boolean(document.querySelector('[data-history-list]')?.innerText.includes('Removed tag boardroom-cohort-2')),
    { timeout: 20000 },
  );
  assert.equal(await page.$('[data-room-slug="main"]'), null, 'LB main room removed after removing cohort tag');

  // Verify Bob's ALREADY-SIGNED-IN chat tab lost main without signing out!
  const bobMainAfter = await apiCall(bobPage, '/api/chat/opening?room=main');
  assert.equal(bobMainAfter.status, 403, 'member chat tab lost main immediately after tag removal');
  assert.equal(bobMainAfter.body?.error, 'room_forbidden');

  // 7. #577: Manager opens "Add a tag to many people", adds boardroom-cohort-2 to two made-up people
  //    (bob + mallory) plus one unknown email, sees result words, checks refreshed open card + Mallory's card.
  const bulkStillClosed = await page.$eval('[data-bulk-tag-disclosure]', (el) => el.open);
  assert.equal(bulkStillClosed, false, 'bulk tag disclosure starts closed');
  await page.click('[data-bulk-tag-disclosure] summary');
  await page.waitForSelector('#bulk-tag-select', { visible: true, timeout: 10000 });
  await page.select('#bulk-tag-select', 'boardroom-cohort-2');
  await page.type('#bulk-tag-emails', 'bob@example.test\nmallory@example.test, unknown-person@example.test');
  const bulkCountText = await page.$eval('[data-bulk-email-count]', (el) => el.innerText.trim());
  assert.equal(bulkCountText, '3 emails', 'live email count matches parsed emails');

  if (shots) {
    await sleep(200);
    await page.evaluate(() => document.querySelector('[data-bulk-tag-panel]')?.scrollIntoView({ block: 'start' }));
    await sleep(150);
    await page.screenshot({ path: `${shots}/bulk-panel-desktop.png` });
  }

  await page.click('[data-bulk-tag-panel] button[type="submit"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  const bulkDialogText = await page.$eval('[role="dialog"]', (el) => el.innerText);
  assert.match(bulkDialogText, /Add the tag boardroom-cohort-2 to 3 people\?/);
  if (shots) {
    await sleep(200);
    await page.screenshot({ path: `${shots}/bulk-confirm-prompt.png` });
  }
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find((b) => b.textContent.trim() === 'Add tag')?.click();
  });

  await page.waitForSelector('[data-bulk-tag-result]', { timeout: 20000 });
  const bulkResultText = await page.$eval('[data-bulk-tag-result]', (el) => el.innerText);
  assert.match(bulkResultText, /2 added\. 0 already had it\. 1 not found:/);
  assert.match(bulkResultText, /unknown-person@example\.test/);
  assert(!/skipped \(bot accounts\)/i.test(bulkResultText), 'bot line hidden when 0 bots skipped');

  // Open Bob card refreshed automatically with the new tag and History row!
  await page.waitForFunction(
    () =>
      Boolean(document.querySelector('[data-member-card="lb:00000000-0000-4000-8000-000000000002"] [data-member-tag="boardroom-cohort-2"]')) &&
      Boolean(document.querySelector('[data-history-list]')?.innerText.includes('Added in bulk')),
    { timeout: 20000 },
  );

  if (shots) {
    await sleep(200);
    await page.evaluate(() => document.querySelector('[data-bulk-tag-panel]')?.scrollIntoView({ block: 'start' }));
    await sleep(150);
    await page.screenshot({ path: `${shots}/bulk-result-desktop.png` });
  }

  // Phone viewport check with bulk panel open and result visible: no sideways scroll, tap targets >= 40px.
  await page.setViewport({ width: 390, height: 844 });
  await sleep(250);
  const bulkPhoneMetrics = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const panel = document.querySelector('[data-bulk-tag-panel]');
    const interactive = [...(panel?.querySelectorAll('button, input, select, summary, textarea') ?? [])].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const tooSmall = interactive
      .map((el) => ({ tag: el.tagName, text: (el.textContent || '').trim().slice(0, 24), h: Math.round(el.getBoundingClientRect().height) }))
      .filter((m) => m.h < 40);
    return { overflow, tooSmall, interactiveCount: interactive.length };
  });
  assert(bulkPhoneMetrics.interactiveCount >= 4, 'bulk panel interactive controls visible on phone');
  assert(bulkPhoneMetrics.overflow <= 0, `bulk panel on phone must not scroll sideways (overflow=${bulkPhoneMetrics.overflow})`);
  assert.deepEqual(bulkPhoneMetrics.tooSmall, [], 'all bulk panel phone tap targets must be at least 40px tall');
  if (shots) {
    await page.evaluate(() => document.querySelector('[data-bulk-tag-panel]')?.scrollIntoView({ block: 'start' }));
    await sleep(150);
    await page.screenshot({ path: `${shots}/bulk-panel-phone.png` });
  }
  await page.setViewport(desktop);

  // Open Mallory's card and confirm she gained boardroom-cohort-2 and a bulk History row.
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'Mallory');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card="lb:00000000-0000-4000-8000-000000000003"] [data-member-tag="boardroom-cohort-2"]', { timeout: 20000 });
  const malloryHistory = await page.$eval('[data-history-list]', (el) => el.innerText);
  assert.match(malloryHistory, /Added tag boardroom-cohort-2/);
  assert.match(malloryHistory, /Added in bulk/);

  // 8. #577: Old Users page (/admin) still shows tags read-only and has no TAGS or BULK TAG controls.
  await page.goto(`${base}/admin`, { waitUntil: 'networkidle0' });
  await page.waitForFunction(() => document.body.innerText.includes('alice@example.test'), { timeout: 20000 });
  const adminPageState = await page.evaluate(() => {
    const text = document.body.innerText;
    const buttons = [...document.querySelectorAll('button')].map((b) => b.textContent?.trim() ?? '');
    const memberMgmtLink = document.querySelector('a[href="/admin/members"]');
    return {
      hasBoardroomTag: text.includes('boardroom-cohort-1') && text.includes('boardroom-cohort-2'),
      hasNote: text.includes('Tags are changed in Member Management.'),
      hasLink: Boolean(memberMgmtLink && memberMgmtLink.textContent?.trim() === 'Member Management'),
      hasTagsBtn: buttons.includes('TAGS'),
      hasBulkTagBtn: buttons.includes('BULK TAG'),
    };
  });
  assert.equal(adminPageState.hasBoardroomTag, true, 'old Users page still displays user tags read-only');
  assert.equal(adminPageState.hasNote, true, 'old Users page shows Member Management note');
  assert.equal(adminPageState.hasLink, true, 'old Users page links Member Management to /admin/members');
  assert.equal(adminPageState.hasTagsBtn, false, 'old Users page has no per-row TAGS button');
  assert.equal(adminPageState.hasBulkTagBtn, false, 'old Users page has no BULK TAG button');
  if (shots) {
    await sleep(200);
    await page.screenshot({ path: `${shots}/old-users-readonly-tags.png` });
  }

  assert.deepEqual(errors, [], 'no page errors');
  console.log('chat-member-management: ok');
  await malloryCtx.close();
  await bobCtx.close();
  await managerCtx.close();
} finally {
  await browser.close();
}
