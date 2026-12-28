// #580 Connect ShortScout discoverability browser test on own ports (localhost:3580, fixture 127.0.0.1:54780).
// Synthetic users only.
//
// Checks:
//  1. Rob Booker account with no ShortScout connection (bob@example.test):
//     - Locked SS Mastermind row in sidebar shows primary "Connect ShortScout" button + explanatory line
//       pointing at /api/chat/login/start?link=1&room=shortscout (desktop & phone 390px, >=44px tall, no overflow);
//     - /chat/access?product=ss shows primary "Connect ShortScout" button + explanatory line pointing at
//       /api/chat/login/start?link=1&room=shortscout, plus existing contact block untouched (desktop & phone 390px);
//     - /chat/access?product=ss&popout=1 keeps &popout=1 on the connect link;
//     - /chat/access?product=ic does NOT show Connect ShortScout.
//  2. Account that cannot connect (club-only buyer with lb-chat-session cookie):
//     - Sidebar locked SS Mastermind row does NOT show Connect ShortScout;
//     - /chat/access?product=ss does NOT show Connect ShortScout.
//  3. Hand-given SS Mastermind member (Rob Booker account mallory@example.test with active ss-mastermind
//     entitlement and no real ShortScout link):
//     - Opens /chat?room=shortscout directly;
//     - Still sees "Connect ShortScout →" in the ••• Chat settings menu (and keeps popout=1 in popout mode).
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3580';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54780';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const j = JSON.parse(text);
  return j.rows ?? j;
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const EXPECTED_COPY =
  'Already a ShortScout Mastermind member? Connect your ShortScout account and these rooms open.';
const EXPECTED_HREF = '/api/chat/login/start?link=1&room=shortscout';

// Clean display names & roles for synthetic test users.
await sql(`update profiles set role='user' where email in ('bob@example.test','mallory@example.test')`);
await sql(`update longboard_chat_members m set display_name=n.name from (values('bob@example.test','Sample Member'),('mallory@example.test','Second Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`);

// Seed a club-only account (cannot connect ShortScout: serverSession=true, longboard=false).
const CLUB_ID = '00000000-0000-4000-8000-000000058011';
await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [CLUB_ID]);
const [{ id: clubPersonId }] = await sql(
  `insert into member_people(email, name, chat_account_id) values('club-connect@example.test', 'Club Member', $1) returning id`,
  [CLUB_ID],
);
for (const key of ['gainers', 'club-room']) {
  await sql(
    `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`,
    [clubPersonId, key],
  );
}
await sql(`select longboard_chat_link_member($1, 'Club Member', null)`, [CLUB_ID]);
const clubToken = randomBytes(32).toString('base64url');
await sql(
  `insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`,
  [sha256(clubToken), CLUB_ID],
);

// Grant Mallory (Rob Booker account, no ShortScout link) a hand-given ss-mastermind entitlement.
const [{ id: malloryPersonId }] = await sql(
  `insert into member_people(email, name) values('mallory@example.test', 'Second Member') returning id`,
);
await sql(
  `insert into member_entitlements(person_id, entitlement_key, granted_by, ends_at) values($1, 'ss-mastermind', 'admin', now() + interval '30 days')`,
  [malloryPersonId],
);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const DESKTOP = { width: 1440, height: 960 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

const newPage = async (viewport = DESKTOP) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
};

const shot = async (page, name) => {
  if (!shots) return;
  await sleep(400);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

try {
  // 1. Rob Booker account with NO ShortScout connection (bob@example.test).
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'bob@example.test', {
      next: '/chat?room=main',
      composer: 'textarea[aria-label="Message LB"]',
    });
    await page.waitForSelector('[data-sidebar-connect-shortscout="true"]', { visible: true, timeout: 60000 * scale });
    // #663: this test runs with the real start. More memberships is folded,
    // and the Connect box still shows under the folded heading: it is how a member fixes a ShortScout link.
    assert.equal(await page.$eval('[data-sidebar-fold="more"]', (el) => el.getAttribute('aria-expanded')), 'false', 'More memberships starts folded');
    assert.equal(await page.$('#chat-room-navigation a[href="/chat/access?product=ss"][data-locked="true"]'), null, 'no locked SS row while folded');

    const sidebarState = await page.evaluate(() => {
      const box = document.querySelector('[data-sidebar-connect-shortscout="true"]');
      const link = box?.querySelector('a[data-connect-shortscout-link="true"]');
      const copy = box?.querySelector('p')?.textContent?.trim() ?? '';
      return {
        copy,
        text: link?.textContent?.trim() ?? '',
        href: link?.getAttribute('href') ?? '',
        height: link ? Math.round(link.getBoundingClientRect().height) : 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert.equal(sidebarState.copy, '', 'folded repair row has no explanatory line');
    assert.equal(sidebarState.text, 'Connect ShortScout', 'sidebar button says Connect ShortScout');
    assert.equal(sidebarState.href, EXPECTED_HREF, 'sidebar button points to connect link');
    assert(sidebarState.height >= 44, `sidebar button height >= 44px (got ${sidebarState.height})`);
    assert.equal(sidebarState.overflow, false, 'desktop sidebar has no horizontal overflow');

    await shot(page, 'sidebar-locked-ss-row');

    // Phone width on sidebar room list.
    const phoneSidebar = await context.newPage();
    await phoneSidebar.setViewport(PHONE);
    phoneSidebar.on('pageerror', (e) => errors.push(e.message));
    await phoneSidebar.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
    await phoneSidebar.waitForSelector('[data-sidebar-connect-shortscout="true"]', { visible: true, timeout: 60000 * scale });
    assert.equal(await phoneSidebar.$eval('[data-sidebar-fold="more"]', (el) => el.getAttribute('aria-expanded')), 'false', 'phone: More memberships starts folded, the Connect box shows anyway');
    const phoneSidebarMetrics = await phoneSidebar.evaluate(() => {
      const link = document.querySelector('[data-sidebar-connect-shortscout="true"] a[data-connect-shortscout-link="true"]');
      const r = link?.getBoundingClientRect();
      return {
        href: link?.getAttribute('href') ?? '',
        height: r ? Math.round(r.height) : 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert.equal(phoneSidebarMetrics.href, EXPECTED_HREF, 'phone sidebar button points to connect link');
    assert(phoneSidebarMetrics.height >= 44, `phone sidebar button >= 44px (got ${phoneSidebarMetrics.height})`);
    assert.equal(phoneSidebarMetrics.overflow, false, 'phone sidebar has no sideways scroll at 390px');
    await phoneSidebar.close();
    await page.click('[data-sidebar-fold="more"]');
    await page.waitForSelector('[data-sidebar-connect-shortscout] p', { visible: true });
    assert.equal(await page.$eval('[data-sidebar-connect-shortscout] p', (el) => el.textContent.trim()), EXPECTED_COPY);
    await page.waitForSelector('a[href="/chat/access?product=ss"][data-locked="true"]', { visible: true });

    // /chat/access?product=ss on desktop.
    await page.goto(`${base}/chat/access?product=ss`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-connect-shortscout="true"]', { visible: true, timeout: 60000 * scale });
    const accessDesktop = await page.evaluate(() => {
      const box = document.querySelector('[data-connect-shortscout="true"]');
      const link = box?.querySelector('a[data-connect-shortscout-link="true"]');
      return {
        heading: document.querySelector('h1')?.textContent?.trim() ?? '',
        copy: box?.querySelector('p')?.textContent?.trim() ?? '',
        btnText: link?.textContent?.trim() ?? '',
        href: link?.getAttribute('href') ?? '',
        height: link ? Math.round(link.getBoundingClientRect().height) : 0,
        hasContact: Boolean(document.querySelector('[data-access-contact]')),
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert.equal(accessDesktop.heading, 'Get access to SS Mastermind');
    assert.equal(accessDesktop.copy, EXPECTED_COPY, 'access page shows explanatory line');
    assert.equal(accessDesktop.btnText, 'Connect ShortScout', 'access page button says Connect ShortScout');
    assert.equal(accessDesktop.href, EXPECTED_HREF, 'access page button points to connect link');
    assert(accessDesktop.height >= 44, `access page button >= 44px (got ${accessDesktop.height})`);
    assert.equal(accessDesktop.hasContact, true, 'access page keeps existing contact block');
    assert.equal(accessDesktop.overflow, false, 'access page desktop has no overflow');
    await shot(page, 'access-page-connect-desktop');

    // /chat/access?product=ss on phone (390px).
    await page.setViewport(PHONE);
    await sleep(250);
    const accessPhone = await page.evaluate(() => {
      const link = document.querySelector('[data-connect-shortscout="true"] a[data-connect-shortscout-link="true"]');
      const r = link?.getBoundingClientRect();
      return {
        height: r ? Math.round(r.height) : 0,
        overflow: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert(accessPhone.height >= 44, `phone access page button >= 44px (got ${accessPhone.height})`);
    assert.equal(accessPhone.overflow, false, 'phone access page has no sideways scroll at 390px');
    await shot(page, 'access-page-connect-phone');
    await page.setViewport(DESKTOP);

    // /chat/access?product=ss&popout=1 keeps popout=1.
    await page.goto(`${base}/chat/access?product=ss&popout=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-connect-shortscout-link="true"]', { visible: true, timeout: 60000 * scale });
    const popoutHref = await page.$eval('[data-connect-shortscout-link="true"]', (el) => el.getAttribute('href'));
    assert.equal(popoutHref, `${EXPECTED_HREF}&popout=1`, 'popout access page carries popout=1');

    // /chat/access?product=ic does NOT show Connect ShortScout.
    await page.goto(`${base}/chat/access?product=ic`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-product-access-card]', { visible: true, timeout: 60000 * scale });
    assert.equal(await page.$('[data-connect-shortscout="true"]'), null, 'IC access page does not show Connect ShortScout');

    assert.deepEqual(errors, [], `LB viewer page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 2. Account that CANNOT connect (club-only session): sees NEITHER sidebar button NOR access-page button.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: clubToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="more"]', { visible: true, timeout: 60000 * scale });
    await sleep(300);
    assert.equal(
      await page.$('[data-sidebar-connect-shortscout="true"]'),
      null,
      'club-only viewer does not see sidebar Connect ShortScout button',
    );

    await page.goto(`${base}/chat/access?product=ss`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-product-access-card]', { visible: true, timeout: 60000 * scale });
    assert.equal(
      await page.$('[data-connect-shortscout="true"]'),
      null,
      'club-only viewer does not see Connect ShortScout button on /chat/access?product=ss',
    );
    assert.deepEqual(errors, [], `club viewer page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 3. Hand-given SS Mastermind member (mallory@example.test): opens SS rooms AND still sees "Connect ShortScout" in chat menu.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'mallory@example.test', {
      next: '/chat?room=shortscout',
      composer: 'textarea[aria-label="Message SS"]',
    });
    assert.equal(
      await page.$('[data-sidebar-connect-shortscout="true"]'),
      null,
      'unlocked SS Mastermind group does not show locked Connect ShortScout box',
    );
    await page.waitForFunction(
      () => [...document.querySelectorAll('button[aria-label="Chat settings"]')].some((b) => b.checkVisibility()),
      { timeout: 30000 * scale },
    );
    await page.evaluate(() =>
      [...document.querySelectorAll('button[aria-label="Chat settings"]')].find((b) => b.checkVisibility())?.click(),
    );
    await page.waitForSelector('a[href="/api/chat/login/start?link=1&room=shortscout"]', {
      visible: true,
      timeout: 15000 * scale,
    });
    const menuText = await page.$eval(
      'a[href="/api/chat/login/start?link=1&room=shortscout"]',
      (el) => el.textContent?.trim() ?? '',
    );
    assert.match(menuText, /Connect ShortScout/, 'hand-given member still sees Connect ShortScout in chat menu');

    // Also verify popout preserves &popout=1 in the menu item.
    await page.goto(`${base}/chat?room=shortscout&popout=1`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('textarea[aria-label="Message SS"]', { visible: true, timeout: 60000 * scale });
    await page.waitForFunction(
      () =>
        [...document.querySelectorAll('button[aria-label="Chat settings"]')].some(
          (b) => b.checkVisibility() && Object.keys(b).some((k) => k.startsWith('__reactProps$')),
        ),
      { timeout: 30000 * scale },
    );
    await page.evaluate(() =>
      [...document.querySelectorAll('button[aria-label="Chat settings"]')].find((b) => b.checkVisibility())?.click(),
    );
    await page.waitForSelector('a[href="/api/chat/login/start?link=1&room=shortscout&popout=1"]', {
      visible: true,
      timeout: 15000 * scale,
    });

    assert.deepEqual(errors, [], `hand-given member page errors: ${errors.join('; ')}`);
    await context.close();
  }

  console.log('PASS chat-connect-shortscout: sidebar, access page, non-connectable viewer, hand-given menu, popout & phone.');
} finally {
  await browser.close();
}
