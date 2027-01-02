// #546 Chat sidebar grouped by product (rounds 1–3, including addendum folding `webinars` into
// `club` as "Alerts + Webinars" and round 3 showing unowned sold products locked and linking to
// /chat/access?product=<fold>), on this test's own ports (localhost:3546, database 127.0.0.1:54746).
// Synthetic users only.
//
// Checks:
//  1. Admin (desktop 1440x1200 + phone 390x844): exact 10 product headings and rows in exact
//     order (none locked), Short Selling News once (under SS Mastermind, not IC Short Sellers),
//     Features under Community, Gainers Table & News Feed under Gainers, no webinars
//     row, Go live list has 5 rows (ic-webinar + main, no public-webinar/ic-chat/webinars), quick switcher (Ctrl+K) uses
//     product order + product hints and omits ic-webinar and webinars.
//  2. LB Boardroom member (desktop 1440x1200): SS Mastermind in More, IC Webinar open; LB, Club, Rockwell, Options,
//     Gainers, Community, Free Area open; no Admin.
//  3. Club-only buyer (desktop 1440x1200): LB Boardroom, SS Mastermind, IC Short Sellers, Rockwell
//     Team, and The Options Guy each show as locked products (1 locked main row each -> /chat/access)
//     in product order; Booker Stock Club (Alerts + Webinars, Recordings, Research), Gainers, Free Area open;
//     folding More memberships works; clicking a locked row opens /chat/access?product=ss with
//     "Get access to SS Mastermind" and support@robbooker.com; Back to chat returns to /chat;
//     /chat/access?product=club (owned) redirects to /chat?room=club; /chat/access?product=unknown
//     shows the general access page.
//  4. IC-list only member: IC Short Sellers (with Short Selling News once), Gainers (#597), and
//     Free Area open; the other 5 sold products show as locked products; Community, Admin hidden.
//  5. Lapsed / annual-tier ShortScout sign-in: keeps Round-2 exception (SS Mastermind locked with
//     shortscout linking to /api/chat/login/start?room=...); LB Boardroom partly owned
//     (main locked -> /chat/access?product=lb); IC, Rockwell, Options locked -> /chat/access.
//  6. Public-webinar guest (desktop 1440x1200): all 6 sold products show as locked products
//     (1 locked main row each -> /chat/access?product=...) + Free Area (Public Webinar open);
//     Gainers, Community, Admin hidden.
//  7. Signed-out visitor hitting /chat/access?product=ss redirects to /chat/login?room=shortscout.
//
// With CHAT_SHOT_DIR set, saves into that folder:
//  - sidebar-admin-desktop.png (1440x1200)
//  - sidebar-lb-member-desktop.png (1440x1200)
//  - sidebar-club-buyer-desktop.png (1440x1200)
//  - sidebar-guest-desktop.png (1440x1200)
//  - sidebar-admin-phone.png (390x844)
//  - access-page-desktop.png (1440x900)
//  - access-page-phone.png (390x844)
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3546';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54746';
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

const PRODUCT_FOLDS = new Set(['lb', 'ss', 'ic', 'club', 'rockwell', 'options', 'gainers', 'community', 'free', 'admin', 'more']);

// Read the visible product groups (headings + rows in exact DOM order) plus non-room sections.
// #663: this test runs with the real start, where groups are folded until opened. Reading the list notes
// which headings were folded (startFolded), opens them, then reads every row as before.
const readSidebar = async (page) => {
  const foldedNow = () =>
    page.evaluate(() => {
      const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
      return [...(nav?.querySelectorAll('[data-sidebar-fold][aria-expanded="false"]') ?? [])].filter((e) => e.checkVisibility()).map((e) => e.getAttribute('data-sidebar-fold'));
    });
  const startFolded = await foldedNow();
  // One heading at a time, as a person would; a click made before the page has finished starting up is repeated.
  for (let tries = 0, left = startFolded; left.length; left = await foldedNow()) {
    assert(tries++ < 80, `headings still folded: ${left}`);
    await page.evaluate((fold) => {
      const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
      nav?.querySelector(`[data-sidebar-fold="${fold}"][aria-expanded="false"]`)?.click();
    }, left[0]);
    await sleep(150);
  }
  const data = await readSidebarRows(page);
  return data && { ...data, startFolded };
};
const readSidebarRows = (page) =>
  page.evaluate(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) return null;
    const items = [...nav.querySelectorAll('[data-sidebar-fold], a[href]')]
      .filter((e) => e.checkVisibility() && !e.closest('section[aria-label="Pinned conversations"]'))
      .map((e) => {
        if (e.matches('[data-sidebar-fold]')) {
          return {
            kind: 'heading',
            fold: e.getAttribute('data-sidebar-fold'),
            label: (e.querySelector('[class*="name"]')?.textContent ?? '').trim(),
            accessibleText: (e.textContent ?? '').replace(/\s+/g, ' ').trim(),
            locked: e.getAttribute('data-locked') === 'true',
          };
        }
        const href = e.getAttribute('href') ?? '';
        const room = href.startsWith('/chat?room=') ? new URL(e.href).searchParams.get('room') : null;
        const pageKey = href.startsWith('/chat?page=') ? new URL(e.href).searchParams.get('page') : null;
        const textNode = e.querySelector('[data-initials]')?.nextElementSibling?.firstChild;
        const text = (textNode?.textContent ?? e.querySelector('[class*="roomRowText"]')?.textContent ?? e.textContent ?? '')
          .replace(/\s+/g, ' ')
          .trim();
        return {
          kind: 'link',
          accessibleText: e.getAttribute('aria-label'),
          initials: e.querySelector('[data-initials]')?.dataset.initials,
          color: e.querySelector('[data-initials]')?.style.background,
          href,
          room,
          pageKey,
          goLive: e.getAttribute('data-golive-row'),
          features: href.includes('company.robbooker.com/dev'),
          text,
          locked: e.dataset.locked === 'true',
        };
      });
    const zones = [...nav.querySelectorAll(':scope > [data-zone-start]')].map(line => {
      const next = line.nextElementSibling;
      const section = next?.querySelector(':scope > button[aria-haspopup="dialog"]')?.textContent.includes('Start New DM')
        ? 'dms' : next?.getAttribute('data-sidebar-group');
      return [line.dataset.zoneStart, section, line.getAttribute('aria-hidden'), line.tabIndex, getComputedStyle(line).borderTopWidth];
    });
    return { items, zones, overflow: document.documentElement.scrollWidth > window.innerWidth };
  });

const expectedZones = (...ids) => ids.map(id => [id, id, 'true', -1, '1px']);

const readChatUsageLinks = (page) =>
  page.evaluate(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) return [];
    return [...nav.querySelectorAll('[data-sidebar-chat-usage]')]
      .filter((e) => e.checkVisibility())
      .map((e) => {
        let prev = e.previousElementSibling;
        while (prev && !prev.matches('[data-sidebar-group]')) prev = prev.previousElementSibling;
        return {
          group: prev?.getAttribute('data-sidebar-group') ?? null,
          href: e.getAttribute('href') ?? '',
          target: e.getAttribute('target') ?? '',
        };
      });
  });

const extractProductGroups = (items) => {
  const groups = [];
  let current = null;
  for (const item of items) {
    if (item.kind === 'heading') {
      if (PRODUCT_FOLDS.has(item.fold)) {
        current = { fold: item.fold, label: item.label, lockedProduct: item.locked, rows: [] };
        groups.push(current);
      } else {
        current = null;
      }
    } else if (current) {
      const id = item.room ?? (item.pageKey ? `page:${item.pageKey}` : item.features ? 'features' : item.href);
      current.rows.push([id, item.text, item.locked]);
    }
  }
  return groups;
};

// Seed clean display names and synthetic club-only, IC-only, lapsed ShortScout, and public-guest accounts.
await sql(`update profiles set role='admin' where email='alice@example.test'`);
await sql(`update profiles set role='user' where email in ('bob@example.test','mallory@example.test')`);
await sql(`update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Admin Host'),('bob@example.test','Sample Member'),('mallory@example.test','Second Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`);

const seedMemberSession = async (acctId, email, name, entitlements) => {
  await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [acctId]);
  const [{ id: personId }] = await sql(
    `insert into member_people(email, name, chat_account_id) values($1, $2, $3) returning id`,
    [email, name, acctId],
  );
  for (const key of entitlements) {
    await sql(
      `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`,
      [personId, key],
    );
  }
  await sql(`select longboard_chat_link_member($1, $2, null)`, [acctId, name]);
  const token = randomBytes(32).toString('base64url');
  await sql(
    `insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`,
    [sha256(token), acctId],
  );
  return token;
};

const clubToken = await seedMemberSession(
  '00000000-0000-4000-8000-000000054601',
  'club-buyer@example.test',
  'Club Buyer',
  ['gainers', 'club-room', 'reader'],
);
const icToken = await seedMemberSession(
  '00000000-0000-4000-8000-000000054602',
  'ic-only@example.test',
  'IC Member',
  ['ic'],
);
const guestToken = await seedMemberSession(
  '00000000-0000-4000-8000-000000054604',
  'webinar-guest@example.test',
  'Webinar Guest',
  ['public-webinar'],
);

// Seed a lapsed/other-tier ShortScout sign-in (annual tier: shortscoutMember=true, shortscout=false).
const SS_LAPSED_ID = '00000000-0000-4000-8000-000000054603';
await sql(`insert into chat_accounts(id) values($1) on conflict (id) do nothing`, [SS_LAPSED_ID]);
await sql(
  `insert into chat_provider_identities(provider, subject, account_id, membership_level) values('shortscout', $1, $1, 'annual')`,
  [SS_LAPSED_ID],
);
await sql(`select longboard_chat_link_member($1, 'Annual ShortScout', null)`, [SS_LAPSED_ID]);
const ssLapsedToken = randomBytes(32).toString('base64url');
await sql(
  `insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`,
  [sha256(ssLapsedToken), SS_LAPSED_ID],
);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const DESKTOP = { width: 1440, height: 1200 };
const ACCESS_DESKTOP = { width: 1440, height: 900 };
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
  await sleep(450);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

const moreGroup = (...rows) => ({ fold: 'more', label: 'More memberships', lockedProduct: false, rows });
const lockedRow = (fold, label) => ['/chat/access?product=' + fold, label, true];

const EXPECTED_ADMIN_GROUPS = [
  {
    fold: 'lb',
    label: 'LB Boardroom',
    lockedProduct: false,
    rows: [
      ['main', 'Chat + Webinars', false],
      ['lb-announcements', 'Announcements', false],
      ['lb-recordings', 'Recordings', false],
      ['lb-review', 'LB Review', false],
      ['runner-watch', 'Runner Watch', false],
    ],
  },
  {
    fold: 'ss',
    label: 'SS Mastermind',
    lockedProduct: false,
    rows: [
      ['shortscout', 'Chat + Webinars', false],
      ['ai-insights', 'AI Insights', false],
      ['short-selling-news', 'Short Selling News', false],
      ['ss-announcements', 'Announcements', false],
      ['ss-recordings', 'Recordings', false],
    ],
  },
  {
    fold: 'ic',
    label: 'IC Short Sellers',
    lockedProduct: false,
    rows: [
      ['ic-chat', 'Chat', false],
      ['ic-webinar', 'Webinar', false],
      ['ic-announcements', 'Announcements', false],
    ],
  },
  {
    fold: 'club',
    label: 'Booker Stock Club',
    lockedProduct: false,
    rows: [
      ['club', 'Alerts + Webinars', false],
      ['bsc-inner-circle', 'BSC Inner Circle', false],
      ['club-recordings', 'Recordings', false],
      ['page:research', 'Research', false],
    ],
  },
  {
    fold: 'rockwell',
    label: 'Rockwell Team',
    lockedProduct: false,
    rows: [
      ['rockwell', 'Chat + Webinars', false],
      ['rockwell-announcements', 'Announcements', false],
      ['page:rockwell-journal', 'Journal', false],
    ],
  },
  {
    fold: 'options',
    label: 'The Options Guy',
    lockedProduct: false,
    rows: [['options-alerts', 'Alerts', false]],
  },
  {
    fold: 'gainers',
    label: 'Gainers',
    lockedProduct: false,
    rows: [
      ['gainers', 'Alerts', false],
      ['page:gainers-table', 'Gainers Table', false],
      ['page:news-feed', 'News Feed', false],
      ['sol-alerts', 'SOL Alerts', false],
    ],
  },
  {
    fold: 'community',
    label: 'Community',
    lockedProduct: false,
    rows: [
      ['social', 'Social (LB + SS)', false],
      ['developers', 'Developers', false],
      ['features', 'Features', true],
    ],
  },
  {
    fold: 'free',
    label: 'Free Area',
    lockedProduct: false,
    rows: [['public-webinar', 'Public Webinar', false]],
  },
  {
    fold: 'admin',
    label: 'Admin',
    lockedProduct: false,
    rows: [
      ['admins', 'Admins', false],
      ['/admin/usage', 'Chat usage', true],
      ['/chat/pairs', 'Pairs', true],
    ],
  },
];

try {
  // 1. Admin on desktop (1440x1200) and phone (390x844).
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'alice@example.test', { next: '/chat?room=main', composer: 'textarea[aria-label="Message LB"]' });
    await page.waitForSelector('[data-sidebar-fold="admin"]', { visible: true, timeout: 60000 * scale });
    await page.waitForSelector('[data-sidebar-fold="golive"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    // #663: every group but the one holding the room on screen (LB) started folded.
    for (const fold of ['ss', 'ic', 'club', 'rockwell', 'options', 'gainers', 'community', 'free', 'admin', 'apps', 'dms'])
      assert(data.startFolded.includes(fold), `admin desktop: ${fold} starts folded (${data.startFolded})`);
    assert(!data.startFolded.includes('lb'), 'admin desktop: LB starts open, it holds the room on screen');
    assert.equal(data.overflow, false, 'admin desktop: no horizontal overflow');
    assert.deepEqual(data.zones, expectedZones('lb', 'gainers', 'dms'), 'admin has no More separator');
    const groups = extractProductGroups(data.items);
    assert.deepEqual(groups, EXPECTED_ADMIN_GROUPS, 'admin desktop: exact 10 product groups & rows in order (none locked)');

    // #602: admin sidebar has exactly one Chat usage link inside the Admin group opening /admin/usage in a new tab.
    const adminUsageLinks = await readChatUsageLinks(page);
    assert.equal(adminUsageLinks.length, 1, 'admin desktop: exactly one [data-sidebar-chat-usage] link');
    assert.equal(adminUsageLinks[0].group, 'admin', 'admin desktop: Chat usage link is inside the Admin group');
    assert.equal(adminUsageLinks[0].href.endsWith('/admin/usage'), true, `admin desktop: href ends with /admin/usage (${adminUsageLinks[0].href})`);
    assert.equal(adminUsageLinks[0].target, '_blank', 'admin desktop: target is _blank');

    // Retired rooms absent; Short Selling News once; Go live has 5 rows (ic-webinar + main, no public-webinar/ic-chat/webinars).
    const roomLinks = data.items.filter((i) => i.kind === 'link' && i.room).map((i) => i.room);
    assert.equal(roomLinks.includes('ic-webinar'), true, 'ic-webinar present in sidebar');
    assert.equal(roomLinks.includes('webinars'), false, 'webinars omitted from sidebar');
    assert.equal(roomLinks.filter((r) => r === 'short-selling-news').length, 1, 'Short Selling News appears exactly once');

    const goLiveSlugs = data.items.filter((i) => i.kind === 'link' && i.goLive).map((i) => i.goLive);
    assert.equal(goLiveSlugs.length, 5, `Go live has 5 rows: ${goLiveSlugs.join(', ')}`);
    assert.equal(goLiveSlugs.includes('ic-webinar'), true, 'Go live includes ic-webinar');
    assert.equal(goLiveSlugs.includes('main'), true, 'Go live includes main');
    assert.equal(goLiveSlugs.includes('public-webinar'), false, 'Go live omits public-webinar');
    assert.equal(goLiveSlugs.includes('ic-chat'), false, 'Go live omits ic-chat');
    assert.equal(goLiveSlugs.includes('webinars'), false, 'Go live omits webinars');

    // Quick switcher (Ctrl+K): product order, product hints, full room names, retired rooms omitted.
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('dialog[aria-label="Jump to a room or conversation"][open] [role="option"]', { timeout: 30000 * scale });
    const switcher = await page.$$eval('dialog[open] [role="option"]', (opts) =>
      opts.map((o) => [
        (o.querySelector('span')?.textContent ?? '').trim(),
        (o.querySelector('small')?.textContent ?? '').trim(),
      ]),
    );
    assert.equal(switcher.some((parts) => parts.includes('IC Short Sellers Webinar')), true, 'quick switcher includes ic-webinar');
    assert.equal(switcher.some((parts) => parts[0] === 'Webinars'), false, 'quick switcher omits webinars');
    assert.deepEqual(switcher[0].slice(0, 2), ["What's New?", 'Updates'], 'quick switcher starts with What\'s New?');
    assert.deepEqual(switcher[1].slice(0, 2), ['LB', 'LB Boardroom'], 'quick switcher lists LB under LB Boardroom');
    assert.equal(
      switcher.some((parts) => parts[0] === 'Short Selling News' && parts[1] === 'SS Mastermind'),
      true,
      'quick switcher hints Short Selling News as SS Mastermind for admin',
    );
    assert.equal(
      switcher.some((parts) => parts[0] === 'Booker Stock Club' && parts[1] === 'Booker Stock Club'),
      true,
      'quick switcher keeps full room name Booker Stock Club',
    );
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));

    await shot(page, 'sidebar-admin-desktop');

    // Admin on phone (390x844): open the room list.
    const phonePage = await context.newPage();
    await phonePage.evaluateOnNewDocument(() => {
      if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
    });
    phonePage.on('pageerror', (e) => errors.push(e.message));
    await phonePage.setViewport(PHONE);
    await phonePage.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
    await phonePage.waitForFunction(
      () => [...document.querySelectorAll('[data-sidebar-fold="admin"]')].some((e) => e.checkVisibility({ visibilityProperty: true })),
      { timeout: 60000 * scale },
    );
    await sleep(400);
    const phoneData = await readSidebar(phonePage);
    assert.equal(phoneData.overflow, false, 'admin phone: no horizontal overflow');
    assert.deepEqual(phoneData.zones, expectedZones('lb', 'gainers', 'dms'), 'same separators on phone');
    assert.deepEqual(extractProductGroups(phoneData.items), EXPECTED_ADMIN_GROUPS, 'admin phone: same 10 product groups & rows');
    const lbRows = phoneData.items.filter((item) => !item.goLive && ['main', 'lb-announcements', 'lb-recordings', 'lb-review', 'runner-watch'].includes(item.room));
    assert.deepEqual(lbRows.map((item) => item.initials), ['CW', 'A', 'R', 'LR', 'RW']);
    assert(lbRows[0].color && lbRows.every((item) => item.color === lbRows[0].color), 'one LB mark color');
    const phoneUsageLinks = await readChatUsageLinks(phonePage);
    assert.equal(phoneUsageLinks.length, 1, 'admin phone: exactly one [data-sidebar-chat-usage] link');
    assert.equal(phoneUsageLinks[0].group, 'admin', 'admin phone: Chat usage link is inside the Admin group');
    assert.equal(phoneUsageLinks[0].href.endsWith('/admin/usage'), true, `admin phone: href ends with /admin/usage (${phoneUsageLinks[0].href})`);
    assert.equal(phoneUsageLinks[0].target, '_blank', 'admin phone: target is _blank');
    await shot(phonePage, 'sidebar-admin-phone');
    await phonePage.close();

    assert.deepEqual(errors, [], `admin page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 2. LB Boardroom member (bob@example.test, desktop 1440x1200).
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'bob@example.test', { next: '/chat?room=main', composer: 'textarea[aria-label="Message LB"]' });
    await page.waitForSelector('[data-sidebar-fold="free"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    assert.equal(data.overflow, false, 'LB member desktop: no horizontal overflow');
    const groups = extractProductGroups(data.items);
    assert.deepEqual(
      groups.map((g) => [g.fold, g.lockedProduct]),
      [
        ['lb', false],
        ['ic', false],
        ['club', false],
        ['rockwell', false],
        ['options', false],
        ['gainers', false],
        ['community', false],
        ['free', false],
        ['more', false],
      ],
      'LB Boardroom member sees SS Mastermind locked, IC Short Sellers open (ic-webinar only), other 7 open, no Admin',
    );
    assert.deepEqual(groups.at(-1), moreGroup(
      ['/api/chat/login/start?link=1&room=shortscout', 'Connect ShortScout', false],
      lockedRow('ss', 'SS Mastermind'),
    ));
    assert.deepEqual(groups.find((g) => g.fold === 'ic'), {
      fold: 'ic',
      label: 'IC Short Sellers',
      lockedProduct: false,
      rows: [['ic-webinar', 'Webinar', false]],
    });
    assert.equal(groups.every((g) => g.rows.length > 0), true, 'no empty heading for LB member');
    assert.equal((await readChatUsageLinks(page)).length, 0, 'ordinary LB member: no [data-sidebar-chat-usage] link in sidebar');
    await shot(page, 'sidebar-lb-member-desktop');

    assert.deepEqual(errors, [], `LB member page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 3. Club-only buyer (desktop 1440x1200): 5 locked sold products + Booker Stock Club, Gainers, Free Area open;
  //    folding More memberships, clicking through to /chat/access, Back to chat, owned redirect, unknown product.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: clubToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="free"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    // Direct messages and Apps are drawn a moment after the rooms (their own reads): wait for both
    // headings before reading the sidebar, or a slow machine reads it without them.
    await page.waitForFunction(
      () => ['apps', 'dms'].every((fold) => document.querySelector(`#chat-room-navigation [data-sidebar-fold="${fold}"], nav [data-sidebar-fold="${fold}"]`)),
      { timeout: 60000 * scale },
    );
    const data = await readSidebar(page);
    assert.equal(data.overflow, false, 'club buyer desktop: no horizontal overflow');
    assert.deepEqual(data.zones, expectedZones('gainers', 'more', 'dms'), 'Club comes first without a line, then three zone changes');
    const groups = extractProductGroups(data.items);
    assert.deepEqual(
      groups,
      [
        {
          fold: 'club',
          label: 'Booker Stock Club',
          lockedProduct: false,
          rows: [
            ['club', 'Alerts + Webinars', false],
            ['club-recordings', 'Recordings', false],
            ['page:research', 'Research', false],
          ],
        },
        {
          fold: 'gainers',
          label: 'Gainers',
          lockedProduct: false,
          rows: [
            ['gainers', 'Alerts', false],
            ['page:gainers-table', 'Gainers Table', false],
            ['page:news-feed', 'News Feed', false],
          ],
        },
        {
          fold: 'free',
          label: 'Free Area',
          lockedProduct: false,
          rows: [['public-webinar', 'Public Webinar', false]],
        },
        moreGroup(
          lockedRow('lb', 'LB Boardroom'),
          lockedRow('ss', 'SS Mastermind'),
          lockedRow('ic', 'IC Short Sellers'),
          lockedRow('rockwell', 'Rockwell Team'),
          lockedRow('options', 'The Options Guy'),
        ),
      ],
      'club-only buyer sees 5 locked sold products in order + Booker Stock Club, Gainers, Free Area open',
    );
    assert(data.startFolded.includes('more'), 'More memberships starts folded');
    const ssRow = data.items.find((i) => i.href === '/chat/access?product=ss');
    assert.equal(ssRow?.accessibleText, 'SS Mastermind, locked', 'locked row exposes accessible name');

    // Unchanged non-room sections still present for club buyer (Apps: Reader + Gainer Balloons, Direct messages).
    const headings = data.items.filter((i) => i.kind === 'heading').map((i) => i.fold);
    for (const nonRoom of ['apps', 'dms']) {
      assert.equal(headings.includes(nonRoom), true, `club buyer keeps non-room heading ${nonRoom}`);
    }
    await shot(page, 'sidebar-club-buyer-desktop');

    // Quick switcher lists ONLY openable rooms (no locked sold products).
    await page.keyboard.down('Control');
    await page.keyboard.press('k');
    await page.keyboard.up('Control');
    await page.waitForSelector('dialog[aria-label="Jump to a room or conversation"][open] [role="option"]', { timeout: 30000 * scale });
    const clubSwitcher = await page.$$eval('dialog[open] [role="option"]', (opts) =>
      opts.map((o) => (o.querySelector('span')?.textContent ?? '').trim()),
    );
    assert.equal(clubSwitcher.includes('SS Mastermind'), false, 'quick switcher omits locked SS Mastermind');
    assert.equal(clubSwitcher.includes('LB'), false, 'quick switcher omits locked LB');
    assert.equal(clubSwitcher.includes('Booker Stock Club'), true, 'quick switcher includes open Booker Stock Club');
    await page.keyboard.press('Escape');
    await page.waitForFunction(() => !document.querySelector('dialog[open]'));

    // Folding More memberships works like any other group.
    await page.click('[data-sidebar-fold="more"]');
    await page.waitForFunction(
      () => document.querySelector('[data-sidebar-fold="more"]')?.getAttribute('aria-expanded') === 'false',
    );
    assert.equal(
      await page.evaluate(() => [...document.querySelectorAll('a[href="/chat/access?product=ss"]')].some((e) => e.checkVisibility())),
      false,
      'folded locked product hides its row',
    );
    await page.click('[data-sidebar-fold="more"]');
    await page.waitForFunction(
      () => document.querySelector('[data-sidebar-fold="more"]')?.getAttribute('aria-expanded') === 'true',
    );

    // Clicking a locked row opens /chat/access?product=ss in the same tab.
    await page.click('#chat-room-navigation a[href="/chat/access?product=ss"]');
    await page.waitForFunction(() => location.pathname === '/chat/access', { timeout: 60000 * scale });
    await page.waitForSelector('[data-product-access-card]', { visible: true, timeout: 60000 * scale });
    const accessUrl = new URL(page.url());
    assert.equal(accessUrl.pathname, '/chat/access');
    assert.equal(accessUrl.searchParams.get('product'), 'ss');
    const accessInfo = await page.evaluate(() => ({
      heading: document.querySelector('h1')?.textContent?.trim() ?? '',
      body: document.body.innerText,
      mailto: document.querySelector('a[href^="mailto:"]')?.getAttribute('href') ?? '',
      backHref: document.querySelector('a[href="/chat"]')?.getAttribute('href') ?? '',
      overflow: document.documentElement.scrollWidth > window.innerWidth,
    }));
    assert.equal(accessInfo.heading, 'Get access to SS Mastermind');
    assert.match(accessInfo.body, /support@robbooker\.com/);
    assert.match(accessInfo.mailto, /^mailto:support@robbooker\.com(\?|$)/);
    assert.equal(accessInfo.backHref, '/chat');
    assert.equal(accessInfo.overflow, false, 'access page desktop: no horizontal overflow');

    await page.setViewport(ACCESS_DESKTOP);
    await shot(page, 'access-page-desktop');
    await page.setViewport(PHONE);
    await sleep(300);
    assert.equal(
      await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth),
      false,
      'access page phone: no horizontal overflow',
    );
    await shot(page, 'access-page-phone');
    await page.setViewport(DESKTOP);

    // Back to chat returns to /chat.
    await page.click('a[href="/chat"]');
    await page.waitForFunction(() => location.pathname === '/chat', { timeout: 60000 * scale });
    assert.equal(new URL(page.url()).pathname, '/chat', 'Back to chat returns to /chat');

    // Visiting /chat/access?product=club (owned) redirects straight to /chat?room=club.
    await page.goto(`${base}/chat/access?product=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => location.pathname === '/chat' && new URL(location.href).searchParams.get('room') === 'club',
      { timeout: 60000 * scale },
    );

    // Unknown product shows the general access page.
    await page.goto(`${base}/chat/access?product=unknown`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-product-access-card]', { visible: true, timeout: 60000 * scale });
    assert.equal(
      await page.$eval('h1', (e) => e.textContent.trim()),
      'Get access to more rooms',
      'unknown product renders general access heading',
    );
    assert.match(
      await page.$eval('a[href^="mailto:"]', (e) => e.getAttribute('href')),
      /^mailto:support@robbooker\.com(\?|$)/,
    );

    assert.deepEqual(errors, [], `club buyer page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 4. IC-list only member: IC Short Sellers (with Short Selling News), Gainers (#597), & Free Area open; other 5 sold products locked.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: icToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="ic"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    const groups = extractProductGroups(data.items);
    assert.deepEqual(
      groups,
      [
        {
          fold: 'ic',
          label: 'IC Short Sellers',
          lockedProduct: false,
          rows: [
            ['ic-chat', 'Chat', false],
            ['ic-webinar', 'Webinar', false],
            ['ic-announcements', 'Announcements', false],
            ['short-selling-news', 'Short Selling News', false],
          ],
        },
        {
          fold: 'gainers',
          label: 'Gainers',
          lockedProduct: false,
          rows: [
            ['gainers', 'Alerts', false],
            ['page:gainers-table', 'Gainers Table', false],
            ['page:news-feed', 'News Feed', false],
            ['sol-alerts', 'SOL Alerts', false],
          ],
        },
        {
          fold: 'free',
          label: 'Free Area',
          lockedProduct: false,
          rows: [['public-webinar', 'Public Webinar', false]],
        },
        moreGroup(
          lockedRow('lb', 'LB Boardroom'),
          lockedRow('ss', 'SS Mastermind'),
          lockedRow('club', 'Booker Stock Club'),
          lockedRow('rockwell', 'Rockwell Team'),
          lockedRow('options', 'The Options Guy'),
        ),
      ],
      'IC-only member sees IC Short Sellers (with Short Selling News once), Gainers (#597), & Free Area open, other 5 sold products locked',
    );

    assert.deepEqual(errors, [], `IC-only page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 5. Lapsed / annual-tier ShortScout sign-in: keeps Round-2 exception for SS Mastermind recovery;
  //    LB Boardroom is partly owned (main locked -> /chat/access?product=lb); IC, Rockwell, Options locked -> /chat/access.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: ssLapsedToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=social`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="more"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    const groups = extractProductGroups(data.items);
    assert.deepEqual(
      groups.find((g) => g.fold === 'lb'),
      {
        fold: 'lb',
        label: 'LB Boardroom',
        lockedProduct: false,
        rows: [
          ['/chat/access?product=lb', 'Chat + Webinars', true],
          ['lb-review', 'LB Review', false],
          ['runner-watch', 'Runner Watch', false],
        ],
      },
      'lapsed ShortScout sign-in sees partly owned LB Boardroom with locked main -> /chat/access?product=lb',
    );
    assert.deepEqual(groups.map((g) => g.fold), ['lb', 'club', 'gainers', 'community', 'free', 'more']);
    assert.deepEqual(groups.at(-1), moreGroup(
      ['/api/chat/login/start?room=shortscout', 'SS Mastermind', true],
      lockedRow('ic', 'IC Short Sellers'),
      lockedRow('rockwell', 'Rockwell Team'),
      lockedRow('options', 'The Options Guy'),
    ), 'one ShortScout recovery link, followed by three access links');
    assert.equal(groups.some((g) => g.fold === 'admin'), false);

    assert.deepEqual(errors, [], `lapsed ShortScout page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 6. Public-webinar guest (desktop 1440x1200): all 6 sold products locked + Free Area open; no Gainers/Community/Admin.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: guestToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=public-webinar`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="free"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    assert.equal(data.overflow, false, 'public guest desktop: no horizontal overflow');
    const groups = extractProductGroups(data.items);
    assert.deepEqual(
      groups,
      [
        {
          fold: 'free',
          label: 'Free Area',
          lockedProduct: false,
          rows: [['public-webinar', 'Public Webinar', false]],
        },
        moreGroup(
          lockedRow('lb', 'LB Boardroom'),
          lockedRow('ss', 'SS Mastermind'),
          lockedRow('ic', 'IC Short Sellers'),
          lockedRow('club', 'Booker Stock Club'),
          lockedRow('rockwell', 'Rockwell Team'),
          lockedRow('options', 'The Options Guy'),
        ),
      ],
      'public-webinar guest sees all 6 sold products locked in order + Free Area open',
    );
    await shot(page, 'sidebar-guest-desktop');

    assert.deepEqual(errors, [], `public guest page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 7. Signed-out visitor hitting /chat/access?product=ss redirects to /chat/login?room=shortscout.
  {
    const { context, page, errors } = await newPage(ACCESS_DESKTOP);
    await page.goto(`${base}/chat/access?product=ss`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(
      () => location.pathname === '/chat/login' && new URL(location.href).searchParams.get('room') === 'shortscout',
      { timeout: 60000 * scale },
    );
    assert.deepEqual(errors, [], `signed-out /chat/access page errors: ${errors.join('; ')}`);
    await context.close();
  }

  console.log('PASS chat-sidebar-products: admin desktop/phone, LB member, club-only buyer (+ /chat/access flow & folding), IC-only member, lapsed ShortScout sign-in, public guest, signed-out /chat/access redirect.');
} finally {
  await browser.close();
}
