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
      ['/api/admin/members/paying', 'GET', undefined],
      ['/api/admin/members/products', 'POST', { email: 'buyer@example.test', product: 'ss-mastermind', action: 'add' }],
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
  await managerCtx.overridePermissions(base, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);
  const page = await managerCtx.newPage();
  await page.bringToFront();
  watchErrors(page);
  await page.setViewport(desktop);
  await signIn(page, base, 'alice@example.test');
  await page.goto(`${base}/admin/members`, { waitUntil: 'networkidle0' });
  await page.waitForSelector('input[aria-label="Search by name or email"]', { timeout: 60000 });

  // Empty search shows nobody + hint, never puts query in URL.
  assert.equal(await page.$$eval('[data-member-result]', (els) => els.length), 0, 'empty search shows zero rows');
  const initialText = await page.evaluate(() => document.body.innerText);
  assert.match(initialText, /Type a member.s name, email, chat name, or ShortScout user ID/);

  // Search matching multiple accounts (Longboard + buyer without chat profile) -> capture search-results.png.
  await page.type('input[aria-label="Search by name or email"]', 'example.test');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length >= 4, { timeout: 20000 });
  assert(!page.url().includes('?'), 'search query never appears in URL');
  if (shots) {
    await sleep(250);
    await page.screenshot({ path: `${shots}/search-results.png` });
  }

  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.select('#member-product', 'ss-mastermind');
  await page.waitForFunction(() => document.querySelector('[data-member-result]')?.innerText.includes('Nora Moss'));
  assert.equal((await page.$$('[data-member-result]')).length, 1);
  await page.click('[data-member-result]');
  await page.waitForSelector('section[aria-label="Products"]');
  const products = await page.$eval('section[aria-label="Products"]', el => el.innerText);
  assert.match(products, /Remove SS Mastermind tag/);
  assert.match(products, /IC Short Sellers/);
  assert.match(products, /do not open rooms/);
  await page.select('#member-product', '');
  await page.waitForFunction(() => !document.querySelector('[data-member-result]'));

  // Search by name for buyer without a chat profile ("Claire") -> open card -> verify no-chat-profile & closed Purchases.
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'Claire');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  await page.click('[data-member-result]');
  await page.waitForFunction(() => document.querySelector('[data-member-card]')?.innerText.includes('Claire Buyer'), { timeout: 20000 });
  await page.waitForSelector('[data-no-chat-profile="true"]', { timeout: 20000 });
  const purchasesOpenDefault = await page.$eval('[data-member-card] details', (el) => el.open);
  assert.equal(purchasesOpenDefault, false, 'Purchases disclosure is closed by default');
  const bulkOpenDefault = await page.$eval('[data-bulk-tag-disclosure]', (el) => el.open);
  assert.equal(bulkOpenDefault, false, 'Bulk tag disclosure is closed by default');

  // A member who signs in through ShortScout (no Rob Booker account): the card shows their chat name,
  // "Signs in with ShortScout", ShortScout user ID with Copy, real level, first signed in (US Central),
  // plain-words no-email note, rooms it opens, and omits actions requiring an email / Rob Booker account.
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
  assert.match(scoutCard, /Signs in with ShortScout/, 'ShortScout sign-in badge shown');
  assert.match(scoutCard, /Mastermind\s+Managed on the ShortScout site\./, 'a ShortScout sign-in shows Mastermind');
  assert.match(scoutCard, /The chat has no email for this member\. Look up this ID in ShortScout to see who it is\./);
  assert.equal(await page.$('select[aria-label="Choose access to give"]'), null, 'no access to give without an email');
  assert.equal(await page.$('[data-member-card] button[aria-label^="Remove tag"]'), null, 'no tags to change on a ShortScout sign-in');

  // #583: Search by chat name for River Pine (distinct subject != account_id; River Bot excluded),
  // verify ShortScout user ID, Copy button, US Central first signed in time, plain-words note, unavailable
  // actions hidden, and 390px phone viewport layout + 44px Copy button height.
  const riverSubject = '55555555-5555-4555-8555-555555555598';
  const evanSubject = '55555555-5555-4555-8555-555555555505';
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', 'River');
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  const riverResultsText = await page.$eval('section[aria-label="Search results"]', (el) => el.innerText);
  assert(riverResultsText.includes('River Pine'), 'finds ShortScout sign-in member by chat name');
  assert(!riverResultsText.includes('River Bot'), 'bot accounts are never returned in search');
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card="ca:00000000-0000-4000-8000-000000000098"]', { timeout: 20000 });
  await page.waitForSelector('[data-shortscout-user-id]', { timeout: 10000 });

  const riverCard = await page.$eval('[data-member-card]', (el) => el.innerText);
  assert(riverCard.includes('River Pine'), 'card shows chat name');
  assert(riverCard.includes('Signs in with ShortScout'), 'card shows Signs in with ShortScout');
  assert(riverCard.includes('ShortScout user ID'), 'card shows ShortScout user ID label');
  assert.equal(
    await page.$eval('[data-shortscout-user-id]', (el) => el.textContent?.trim()),
    riverSubject,
    'card shows the ShortScout subject UUID (not the chat account ID)',
  );
  assert(riverCard.includes('Mastermind'), 'card shows ShortScout level');
  assert.match(
    await page.$eval('[data-first-signed-in]', (el) => el.innerText),
    /First signed in:\s+Oct 15, 2026,\s+2:30 PM\s+CDT/,
    'card shows first signed in in US Central date and time',
  );
  assert.equal(
    await page.$eval('[data-shortscout-no-email-note]', (el) => el.textContent?.trim()),
    'The chat has no email for this member. Look up this ID in ShortScout to see who it is.',
    'card shows the exact plain-words no-email note',
  );
  assert.equal(await page.$('[data-member-card] select[aria-label="Choose a tag to add"]'), null, 'no tag picker on ShortScout-only card');
  assert.equal(await page.$('[data-member-card] select[aria-label="Choose access to give"]'), null, 'no give-access picker on ShortScout-only card');
  assert.equal(await page.$('[data-member-card] details'), null, 'no Purchases disclosure on ShortScout-only card');
  assert(!riverCard.includes('Resend welcome'), 'no Resend welcome action on ShortScout-only card');
  assert(!/\bentitlement\b/i.test(riverCard), 'no developer jargon on ShortScout-only card');
  assert(!/\brevoke[sd]?\b/i.test(riverCard), 'no revoke jargon on ShortScout-only card');
  assert(!/\bstripe\b/i.test(riverCard), 'no Stripe jargon on ShortScout-only card');

  // Verify Copy works on desktop.
  await page.bringToFront();
  await page.click('[data-copy-shortscout-id]');
  await page.waitForFunction(
    () => document.querySelector('[data-copy-shortscout-id]')?.textContent?.trim() === 'Copied',
    { timeout: 10000 },
  );
  const copiedRiver = await page.evaluate(() => navigator.clipboard.readText());
  assert.equal(copiedRiver, riverSubject, 'Copy button copies the ShortScout user ID to the clipboard');

  if (shots) {
    await page.evaluate(() => document.querySelector('[data-member-card]')?.scrollIntoView({ block: 'start' }));
    await sleep(250);
    await page.screenshot({ path: `${shots}/shortscout-signin-card-desktop.png`, fullPage: true });
  }

  // Phone viewport (390px) for ShortScout sign-in card: no sideways scroll & Copy button >= 44px tall.
  await page.setViewport({ width: 390, height: 844 });
  await sleep(250);
  const ssPhoneMetrics = await page.evaluate(() => {
    const overflow = document.documentElement.scrollWidth - window.innerWidth;
    const copyBtn = document.querySelector('[data-copy-shortscout-id]');
    const copyHeight = copyBtn ? Math.round(copyBtn.getBoundingClientRect().height) : 0;
    const card = document.querySelector('[data-member-card]');
    const interactive = [...(card?.querySelectorAll('button, input, select, summary') ?? [])].filter((el) => {
      const r = el.getBoundingClientRect();
      return r.width > 0 && r.height > 0;
    });
    const tooSmall = interactive
      .map((el) => ({ tag: el.tagName, text: (el.textContent || '').trim().slice(0, 24), h: Math.round(el.getBoundingClientRect().height) }))
      .filter((m) => m.h < 40);
    return { overflow, copyHeight, tooSmall };
  });
  assert(ssPhoneMetrics.overflow <= 0, `ShortScout card on 390px phone must not scroll sideways (overflow=${ssPhoneMetrics.overflow})`);
  assert(ssPhoneMetrics.copyHeight >= 44, `Copy button must be at least 44px tall on phone (got ${ssPhoneMetrics.copyHeight})`);
  assert.deepEqual(ssPhoneMetrics.tooSmall, [], 'all phone tap targets on ShortScout card must be >= 40px');
  if (shots) {
    await page.screenshot({ path: `${shots}/shortscout-signin-card-phone.png`, fullPage: true });
  }
  await page.setViewport(desktop);

  // Searching by full ShortScout user ID finds River Pine; partial ID under 8 chars does not.
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', '5555555');
  await sleep(500);
  assert.equal(await page.$$eval('[data-member-result]', (els) => els.length), 0, 'partial ID under 8 chars returns no results');

  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', riverSubject);
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  assert.equal(
    await page.$eval('[data-member-result]', (el) => el.getAttribute('data-member-result')),
    'ca:00000000-0000-4000-8000-000000000098',
    'full ShortScout user ID search finds River Pine',
  );
  assert(!page.url().includes('?'), 'ShortScout ID search never puts ID in URL');

  // Connected Rob Booker account (Evan Linked, bridged link) shows ShortScout user ID + Copy in ShortScout section.
  await page.click('input[aria-label="Search by name or email"]', { clickCount: 3 });
  await page.keyboard.press('Backspace');
  await page.type('input[aria-label="Search by name or email"]', evanSubject);
  await page.waitForFunction(() => document.querySelectorAll('[data-member-result]').length === 1, { timeout: 20000 });
  assert.equal(
    await page.$eval('[data-member-result]', (el) => el.getAttribute('data-member-result')),
    'lb:00000000-0000-4000-8000-000000000005',
    'full ShortScout user ID search finds bridged Rob Booker account once without duplicate',
  );
  await page.click('[data-member-result]');
  await page.waitForSelector('[data-member-card="lb:00000000-0000-4000-8000-000000000005"]', { timeout: 20000 });
  const evanSsSection = await page.$eval('section[aria-label="ShortScout"]', (el) => el.innerText);
  assert(evanSsSection.includes('Mastermind, connected'), 'connected Rob Booker account shows Mastermind, connected');
  assert(evanSsSection.includes('ShortScout user ID'), 'connected Rob Booker account shows ShortScout user ID label');
  assert.equal(
    await page.$eval('section[aria-label="ShortScout"] [data-shortscout-user-id]', (el) => el.textContent?.trim()),
    evanSubject,
    'connected Rob Booker account shows its linked ShortScout user ID',
  );
  await page.click('section[aria-label="ShortScout"] [data-copy-shortscout-id]');
  await page.waitForFunction(
    () => document.querySelector('section[aria-label="ShortScout"] [data-copy-shortscout-id]')?.textContent?.trim() === 'Copied',
    { timeout: 10000 },
  );
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    evanSubject,
    'Copy button on connected Rob Booker account copies the ShortScout user ID',
  );
  if (shots) {
    await page.evaluate(() => document.querySelector('section[aria-label="ShortScout"]')?.scrollIntoView({ block: 'center' }));
    await sleep(250);
    await page.screenshot({ path: `${shots}/connected-lb-shortscout-section.png` });
  }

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

  // 5b. #580: Give "SS Mastermind rooms" by hand on Mallory's card:
  //     date pre-filled +30 days, explanatory note shown, cannot submit empty,
  //     Mallory's own chat tab gains SS rooms without signing out, and removing it closes them.
  const ssCardBefore = await page.$eval('section[aria-label="ShortScout"]', (el) => el.innerText);
  assert.match(
    ssCardBefore,
    /Not connected\. The member can connect it from the chat menu, or you can give SS Mastermind rooms by hand above\./,
    'ShortScout section explains connect option and hand-given option',
  );
  assert.equal(await page.$('[data-room-slug="shortscout"]'), null, 'SS Mastermind room not open before grant');
  const mallorySsBefore = await apiCall(malloryPage, '/api/chat/opening?room=shortscout');
  assert.equal(mallorySsBefore.status, 403, 'member chat tab cannot open shortscout before hand-given grant');

  const expected30Days = new Date(Date.now() + 30 * 86_400_000).toISOString().slice(0, 10);
  await page.select('select[aria-label="Choose access to give"]', 'ss-mastermind');
  await page.waitForSelector('[data-ss-mastermind-note="true"]', { visible: true, timeout: 10000 });
  const ssPickerState = await page.evaluate(() => {
    const form = document.querySelector('section[aria-label="Access granted"] form');
    const dateInput = form?.querySelector('input[type="date"]');
    const dateLabel = dateInput?.closest('label')?.querySelector('span')?.textContent?.trim();
    const noteText = form?.querySelector('[data-ss-mastermind-note]')?.textContent?.trim();
    const submitBtn = form?.querySelector('button[type="submit"]');
    return {
      dateValue: dateInput?.value ?? '',
      dateRequired: Boolean(dateInput?.required),
      dateLabel,
      noteText,
      submitDisabled: Boolean(submitBtn?.disabled),
    };
  });
  assert.equal(ssPickerState.dateValue, expected30Days, 'SS Mastermind end date pre-fills with today + 30 days');
  assert.equal(ssPickerState.dateRequired, true, 'SS Mastermind end date is required');
  assert.equal(ssPickerState.dateLabel, 'Ends (required)', 'date label says Ends (required)');
  assert.equal(
    ssPickerState.noteText,
    'Given by hand, so it does not follow their ShortScout membership. It ends on the date you pick.',
    'explanatory note shown under picker',
  );
  assert.equal(ssPickerState.submitDisabled, false, 'submit enabled when pre-filled date is present');

  if (shots) {
    await page.evaluate(() => document.querySelector('section[aria-label="Access granted"] form')?.scrollIntoView({ block: 'center' }));
    await sleep(250);
    await page.screenshot({ path: `${shots}/member-management-give-ss-picker.png` });
  }

  // Clearing the date disables submit (cannot submit empty).
  await page.evaluate(() => {
    const input = document.querySelector('section[aria-label="Access granted"] form input[type="date"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, '');
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await page.waitForFunction(
    () => Boolean(document.querySelector('section[aria-label="Access granted"] form button[type="submit"]')?.disabled),
    { timeout: 10000 },
  );

  // Restore +30 days date, add note, submit, and confirm.
  await page.evaluate((val) => {
    const input = document.querySelector('section[aria-label="Access granted"] form input[type="date"]');
    const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value').set;
    setter.call(input, val);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  }, expected30Days);
  await page.waitForFunction(
    () => !document.querySelector('section[aria-label="Access granted"] form button[type="submit"]')?.disabled,
    { timeout: 10000 },
  );
  await page.type('input[aria-label="Access note (optional)"]', 'Live webinar access');
  await page.click('section[aria-label="Access granted"] form button[type="submit"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  assert.match(await page.$eval('[role="dialog"]', (el) => el.innerText), /Give SS Mastermind rooms access to/);
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find((b) => b.textContent.trim() === 'Give access')?.click();
  });

  // Card refreshes with SS Mastermind rooms, ShortScout still "Not connected...", History row logged.
  await page.waitForSelector('[data-room-slug="shortscout"]', { timeout: 20000 });
  await page.waitForSelector('[data-room-slug="ai-insights"]', { timeout: 20000 });
  await page.waitForSelector('[data-access-key="ss-mastermind"]', { timeout: 20000 });
  const ssCardAfter = await page.$eval('[data-member-card]', (el) => el.innerText);
  assert.match(ssCardAfter, /SS Mastermind rooms/);
  assert.match(ssCardAfter, /Gave SS Mastermind rooms access/);
  assert.match(
    ssCardAfter,
    /Not connected\. The member can connect it from the chat menu, or you can give SS Mastermind rooms by hand above\./,
    'ShortScout section stays Not connected after hand-given grant',
  );
  if (shots) {
    await page.evaluate(() => document.querySelector('section[aria-label="ShortScout"]')?.scrollIntoView({ block: 'center' }));
    await sleep(250);
    await page.screenshot({ path: `${shots}/member-management-ss-card-after.png` });
  }

  // Mallory's ALREADY-SIGNED-IN chat tab gained SS rooms WITHOUT signing out!
  const mallorySsAfter = await apiCall(malloryPage, '/api/chat/opening?room=shortscout');
  assert.equal(mallorySsAfter.status, 200, 'member chat tab gained shortscout without signing out');
  const malloryAiAfter = await apiCall(malloryPage, '/api/chat/opening?room=ai-insights');
  assert.equal(malloryAiAfter.status, 200, 'member chat tab gained ai-insights without signing out');

  // Remove SS Mastermind rooms -> SS rooms vanish on card AND in Mallory's already-signed-in tab!
  await page.click('button[aria-label="Remove SS Mastermind rooms access"]');
  await page.waitForSelector('[role="dialog"]', { timeout: 10000 });
  assert.match(await page.$eval('[role="dialog"]', (el) => el.innerText), /Remove SS Mastermind rooms access from/);
  await page.evaluate(() => {
    const btns = [...document.querySelectorAll('[role="dialog"] button')];
    btns.find((b) => b.textContent.trim() === 'Remove access')?.click();
  });
  await page.waitForFunction(
    () =>
      !document.querySelector('[data-room-slug="shortscout"]') &&
      Boolean(document.querySelector('[data-history-list]')?.innerText.includes('Removed SS Mastermind rooms access')),
    { timeout: 20000 },
  );
  const mallorySsRemoved = await apiCall(malloryPage, '/api/chat/opening?room=shortscout');
  assert.equal(mallorySsRemoved.status, 403, 'member chat tab lost shortscout immediately after removal');
  assert.equal(mallorySsRemoved.body?.error, 'room_forbidden');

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

  // The list filters locally and hands only a member key to the existing card.
  const addresses = [];
  const recordAddress = request => addresses.push(decodeURIComponent(request.url()));
  page.on('request', recordAddress);
  await page.setViewport({ width: 390, height: 844 });
  await page.click('a[href="/admin/members/paying"]');
  const peopleLink = 'a[href^="/admin/members?memberKey="]';
  await page.waitForSelector('[data-count="yearly"]', { timeout: 60000 });
  assert.equal(await page.$$eval(peopleLink, els => els.length), 2);
  assert(await page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth));
  if (shots) {
    await page.screenshot({ path: `${shots}/paying-phone.png`, fullPage: true });
    await page.setViewport(desktop);
    await page.screenshot({ path: `${shots}/paying-desktop.png`, fullPage: true });
    await page.setViewport({ width: 390, height: 844 });
  }
  await page.click('[data-count="yearly"]');
  await page.waitForFunction(sel => document.querySelectorAll(sel).length === 1, {}, peopleLink);
  assert.match(await page.$eval(peopleLink, el => el.innerText), /Claire Buyer/);
  await page.click('[data-count="club"]');
  await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, {}, peopleLink);
  // Nora is on the team's Mastermind list and has IC Short Sellers: a tag for each beside the name, and a filter for each side.
  const buttonNamed = (name) => page.evaluateHandle((n) => [...document.querySelectorAll('button')].find((b) => b.textContent.trim() === n), name);
  const shown = () => page.$$eval(peopleLink, els => els.map(el => [el.querySelector('strong').textContent, ...[...el.querySelectorAll('[data-other-product]')].map(t => t.textContent)]));
  await (await buttonNamed('Has other products')).click();
  await page.waitForFunction(sel => document.querySelectorAll(sel).length === 1, {}, peopleLink);
  assert.deepEqual(await shown(), [['Nora Moss', 'Mastermind', 'IC Short Sellers']]);
  for (const [name, count] of [['Has Longboard', 0], ['Has Mastermind', 1], ['Has Mastermind and Longboard', 0]]) {
    await (await buttonNamed(name)).click();
    await page.waitForFunction((sel, n) => document.querySelectorAll(sel).length === n, {}, peopleLink, count);
  }
  await (await buttonNamed('Only Booker Stock Club')).click();
  await page.waitForFunction(sel => document.querySelector(sel)?.innerText.includes('Claire Buyer'), {}, peopleLink);
  assert.deepEqual(await shown(), [['Claire Buyer']]);
  await (await buttonNamed('All')).click();
  await page.waitForFunction(sel => document.querySelectorAll(sel).length === 2, {}, peopleLink);
  await page.type('input[type="search"]', 'nora@example.test');
  await page.waitForFunction(sel => document.querySelectorAll(sel).length === 1, {}, peopleLink);
  assert.match(await page.$eval(peopleLink, el => el.innerText), /Nora Moss/);
  addresses.push(page.url());
  await page.click(peopleLink);
  await page.waitForSelector('[data-member-card^="mp:"]', { timeout: 30000 });
  assert.match(await page.$eval('[data-member-card]', el => el.innerText), /nora@example.test/);
  addresses.push(page.url());
  page.off('request', recordAddress);
  assert(!addresses.some(url => /nora|claire|example\.test|%40|@/i.test(url)), 'no buyer names or emails in addresses');
  await page.setViewport(desktop);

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
