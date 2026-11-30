// #546 Chat sidebar grouped by product (including addendum folding `webinars` into `club` as
// "Alerts + Webinars"), on this test's own ports (localhost:3546, database 127.0.0.1:54746).
// Synthetic users only.
//
// Checks:
//  1. Admin (desktop 1440x1200 + phone 390x844): exact 10 product headings and rows in exact
//     order, Short Selling News once (under SS Mastermind, not IC Short Sellers), Features under
//     Community, Gainers Table & News Feed under Gainers, no ic-webinar or webinars rows, Go live
//     list has 5 rows (ic-chat, no ic-webinar/webinars), quick switcher (Ctrl+K) uses product
//     order + product hints and omits ic-webinar and webinars.
//  2. LB Boardroom member (desktop 1440x1200): exact 7 product headings (no SS Mastermind, no IC
//     Short Sellers, no Admin, no empty headings).
//  3. Club-only buyer (desktop 1440x1200): ONLY Booker Stock Club (Alerts + Webinars, Recordings),
//     Gainers (Alerts, Gainers Table, News Feed), and Free Area (Public Webinar), plus unchanged
//     non-room items (FAQ, Apps, Pages, Direct messages); no empty headings, no other products.
//  4. IC-list only member: ONLY IC Short Sellers (Chat + Webinars, Announcements, Short Selling
//     News) and Free Area (Public Webinar); Short Selling News appears once.
//
// With CHAT_SHOT_DIR set, saves into that folder:
//  - sidebar-admin-desktop.png (1440x1200)
//  - sidebar-lb-member-desktop.png (1440x1200)
//  - sidebar-club-buyer-desktop.png (1440x1200)
//  - sidebar-admin-phone.png (390x844)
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

const PRODUCT_FOLDS = new Set(['lb', 'ss', 'ic', 'club', 'rockwell', 'options', 'gainers', 'community', 'free', 'admin']);

// Read the visible product groups (headings + rows in exact DOM order) plus non-room sections.
const readSidebar = (page) =>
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
          href,
          room,
          pageKey,
          goLive: e.getAttribute('data-golive-row'),
          features: href.includes('company.robbooker.com/dev'),
          text,
          locked: e.dataset.locked === 'true',
        };
      });
    return { items, overflow: document.documentElement.scrollWidth > window.innerWidth };
  });

const extractProductGroups = (items) => {
  const groups = [];
  let current = null;
  for (const item of items) {
    if (item.kind === 'heading') {
      if (PRODUCT_FOLDS.has(item.fold)) {
        current = { fold: item.fold, label: item.label, rows: [] };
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

// Seed clean display names and synthetic club-only + IC-only accounts.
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

const EXPECTED_ADMIN_GROUPS = [
  {
    fold: 'lb',
    label: 'LB Boardroom',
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
    rows: [
      ['ic-chat', 'Chat + Webinars', false],
      ['ic-announcements', 'Announcements', false],
    ],
  },
  {
    fold: 'club',
    label: 'Booker Stock Club',
    rows: [
      ['club', 'Alerts + Webinars', false],
      ['club-recordings', 'Recordings', false],
    ],
  },
  {
    fold: 'rockwell',
    label: 'Rockwell Team',
    rows: [
      ['rockwell', 'Chat + Webinars', false],
      ['rockwell-announcements', 'Announcements', false],
    ],
  },
  {
    fold: 'options',
    label: 'The Options Guy',
    rows: [['options-alerts', 'Alerts', false]],
  },
  {
    fold: 'gainers',
    label: 'Gainers',
    rows: [
      ['gainers', 'Alerts', false],
      ['page:gainers-table', 'Gainers Table', false],
      ['page:news-feed', 'News Feed', false],
    ],
  },
  {
    fold: 'community',
    label: 'Community',
    rows: [
      ['social', 'Social (LB + SS)', false],
      ['developers', 'Developers', false],
      ['features', 'Features', true],
    ],
  },
  {
    fold: 'free',
    label: 'Free Area',
    rows: [['public-webinar', 'Public Webinar', false]],
  },
  {
    fold: 'admin',
    label: 'Admin',
    rows: [['admins', 'Admins', false]],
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
    assert.equal(data.overflow, false, 'admin desktop: no horizontal overflow');
    const groups = extractProductGroups(data.items);
    assert.deepEqual(groups, EXPECTED_ADMIN_GROUPS, 'admin desktop: exact 10 product groups & rows in order');

    // Retired rooms absent; Short Selling News once; Go live has 5 rows (ic-chat, no ic-webinar or webinars).
    const roomLinks = data.items.filter((i) => i.kind === 'link' && i.room).map((i) => i.room);
    assert.equal(roomLinks.includes('ic-webinar'), false, 'ic-webinar omitted from sidebar');
    assert.equal(roomLinks.includes('webinars'), false, 'webinars omitted from sidebar');
    assert.equal(roomLinks.filter((r) => r === 'short-selling-news').length, 1, 'Short Selling News appears exactly once');

    const goLiveSlugs = data.items.filter((i) => i.kind === 'link' && i.goLive).map((i) => i.goLive);
    assert.equal(goLiveSlugs.length, 5, `Go live has 5 rows: ${goLiveSlugs.join(', ')}`);
    assert.equal(goLiveSlugs.includes('ic-chat'), true, 'Go live includes ic-chat');
    assert.equal(goLiveSlugs.includes('ic-webinar'), false, 'Go live omits ic-webinar');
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
    assert.equal(switcher.some((parts) => parts.includes('IC Short Sellers Webinar')), false, 'quick switcher omits ic-webinar');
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
    assert.deepEqual(extractProductGroups(phoneData.items), EXPECTED_ADMIN_GROUPS, 'admin phone: same 10 product groups & rows');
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
      groups.map((g) => g.fold),
      ['lb', 'club', 'rockwell', 'options', 'gainers', 'community', 'free'],
      'LB Boardroom member sees exact 7 product groups (no SS, IC, or Admin)',
    );
    assert.equal(groups.every((g) => g.rows.length > 0), true, 'no empty heading for LB member');
    await shot(page, 'sidebar-lb-member-desktop');

    assert.deepEqual(errors, [], `LB member page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 3. Club-only buyer (desktop 1440x1200): ONLY Booker Stock Club, Gainers, Free Area (+ non-room items).
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: clubToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=club`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="free"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    assert.equal(data.overflow, false, 'club buyer desktop: no horizontal overflow');
    const groups = extractProductGroups(data.items);
    assert.deepEqual(
      groups,
      [
        {
          fold: 'club',
          label: 'Booker Stock Club',
          rows: [
            ['club', 'Alerts + Webinars', false],
            ['club-recordings', 'Recordings', false],
          ],
        },
        {
          fold: 'gainers',
          label: 'Gainers',
          rows: [
            ['gainers', 'Alerts', false],
            ['page:gainers-table', 'Gainers Table', false],
            ['page:news-feed', 'News Feed', false],
          ],
        },
        {
          fold: 'free',
          label: 'Free Area',
          rows: [['public-webinar', 'Public Webinar', false]],
        },
      ],
      'club-only buyer sees ONLY Booker Stock Club, Gainers, and Free Area',
    );
    // Unchanged non-room sections still present for club buyer (Apps: Reader + Gainer Balloons, Direct messages).
    const headings = data.items.filter((i) => i.kind === 'heading').map((i) => i.fold);
    for (const nonRoom of ['apps', 'dms']) {
      assert.equal(headings.includes(nonRoom), true, `club buyer keeps non-room heading ${nonRoom}`);
    }
    await shot(page, 'sidebar-club-buyer-desktop');

    assert.deepEqual(errors, [], `club buyer page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 4. IC-list only member: ONLY IC Short Sellers (with Short Selling News) and Free Area.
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
          rows: [
            ['ic-chat', 'Chat + Webinars', false],
            ['ic-announcements', 'Announcements', false],
            ['short-selling-news', 'Short Selling News', false],
          ],
        },
        {
          fold: 'free',
          label: 'Free Area',
          rows: [['public-webinar', 'Public Webinar', false]],
        },
      ],
      'IC-only member sees ONLY IC Short Sellers (with Short Selling News once) and Free Area',
    );

    assert.deepEqual(errors, [], `IC-only page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 5. Lapsed / annual-tier ShortScout sign-in: sees SS Mastermind with Chat + Webinars locked (recovery link without link=1)
  // and AI Insights locked; hidden-when-locked SS rows stay hidden.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await context.setCookie({ name: 'lb-chat-session', value: ssLapsedToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=social`, { waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-sidebar-fold="ss"]', { visible: true, timeout: 60000 * scale });
    await sleep(400);

    const data = await readSidebar(page);
    const groups = extractProductGroups(data.items);
    const ssGroup = groups.find((g) => g.fold === 'ss');
    assert.deepEqual(
      ssGroup,
      {
        fold: 'ss',
        label: 'SS Mastermind',
        rows: [
          ['/api/chat/login/start?room=shortscout', 'Chat + Webinars', true],
          ['/api/chat/login/start?room=ai-insights', 'AI Insights', true],
        ],
      },
      'lapsed ShortScout sign-in keeps SS Mastermind with locked Chat + Webinars recovery link (no link=1) and no hidden-when-locked rows',
    );
    assert.equal(groups.some((g) => g.fold === 'ic' || g.fold === 'rockwell' || g.fold === 'options' || g.fold === 'admin'), false);

    assert.deepEqual(errors, [], `lapsed ShortScout page errors: ${errors.join('; ')}`);
    await context.close();
  }

  console.log('PASS chat-sidebar-products: admin desktop/phone, LB member, club-only buyer, IC-only member, lapsed ShortScout sign-in, quick switcher, no empty headings, Short Selling News once.');
} finally {
  await browser.close();
}
