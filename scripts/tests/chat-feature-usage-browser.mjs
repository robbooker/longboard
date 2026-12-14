// NEON-595 Feature usage end-to-end browser test (ports 3595 / 54795). Synthetic data only.
// Verifies:
//  1. Signed-out visitor trying /admin/usage is redirected to /login.
//  2. Non-admin member (Bob) opens two rooms (LB, Social), a Pages entry (Trader Links), and a
//     layout (Dual layout); Bob is refused /admin/usage (redirected to /).
//  3. Admin (Alice) sees the Usage link on /admin and sees Bob's recorded feature & room counts
//     on /admin/usage, with 7d/30d toggle, footnote, no per-member drill-down, and 0 sideways
//     scroll at 390px.
//  4. Owner (Alice) sees the lowest-priority "Most used today" tile on /chat/desk-strip at
//     2100x330, and sees it drop first when narrowed to 1500x330.
//  5. When CHAT_SHOT_DIR is set, saves screenshots of /admin/usage (desktop & 390px phone) and
//     /chat/desk-strip (2100x330) with rich synthetic data.
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3595';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54795';
for (const u of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(u).hostname));

const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const hydrated = (page, selector, prop = 'onClick', timeout = 90000) =>
  page.waitForFunction(
    (sel, p) => {
      const el = [...document.querySelectorAll(sel)].find((e) => e.checkVisibility() && !e.disabled);
      return Boolean(
        el &&
          Object.keys(el).some(
            (k) => k.startsWith('__reactProps$') && (!p || typeof el[k]?.[p] === 'function'),
          ),
      );
    },
    { timeout },
    selector,
    prop,
  );

const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sql: text, args }),
  });
  const body = await r.text();
  assert.equal(r.status, 200, `SQL failed: ${body}`);
  return JSON.parse(body).rows;
};

// Configure Alice as admin (and owner via preset) and Bob as plain boardroom member.
await sql(`update profiles set role = 'admin' where email = 'alice@example.test'`);
await sql(`update profiles set role = 'user' where email = 'bob@example.test'`);
await sql(
  `insert into user_tags(user_id, tag)
   select id, 'boardroom-cohort-1' from profiles where email = 'bob@example.test'
   on conflict do nothing`,
);
await sql(`delete from chat_feature_usage_daily`);

const bobUser = (await sql(`select id from profiles where email = 'bob@example.test'`))[0];

// Seed one 15-day-old row so switching 7 -> 30 days visibly changes the table.
await sql(
  `select record_chat_feature_usage($1, array['booker-tube']::text[], ((now() at time zone 'America/Chicago')::date - 15))`,
  [bobUser.id],
);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});

const errors = [];
try {
  // 1. Signed-out visitor cannot open /admin/usage -> redirected to /login.
  const anonCtx = await browser.createBrowserContext();
  const anonPage = await anonCtx.newPage();
  anonPage.on('pageerror', (e) => errors.push(`anon: ${e.message}`));
  await anonPage.goto(`${base}/admin/usage`, { waitUntil: 'networkidle2' });
  assert.ok(new URL(anonPage.url()).pathname.startsWith('/login'), `signed-out redirected to /login (got ${anonPage.url()})`);
  await anonCtx.close();

  // 2. Member Bob opens two rooms (LB + Social), a Pages entry (Trader Links), and Dual layout.
  const bobCtx = await browser.createBrowserContext();
  const bobPage = await bobCtx.newPage();
  bobPage.setDefaultTimeout(90000);
  bobPage.on('pageerror', (e) => errors.push(`bob: ${e.message}`));
  await bobPage.setViewport({ width: 1440, height: 900 });

  await signIn(bobPage, base, 'bob@example.test');
  await bobPage.goto(`${base}/chat?room=main`, { waitUntil: 'load' });
  await bobPage.waitForSelector('textarea[aria-label="Message LB"]');

  // Switch to Social room
  await hydrated(bobPage, 'a[href*="room=social"]', null);
  await bobPage.click('a[href*="room=social"]');
  await bobPage.waitForSelector('textarea[aria-label="Message Social"]', { visible: true });

  // Open a Pages entry (Trader Links)
  await hydrated(bobPage, 'a[data-chat-page="trader-links"]', 'onClick');
  await bobPage.click('a[data-chat-page="trader-links"]');
  await bobPage.waitForFunction(() => document.body.textContent.includes('Trader Links'), { timeout: 20000 });

  // Flush the 5-second batch via visibilitychange and wait for those opens to land before leaving the page.
  await bobPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });
  for (let i = 0; i < 40; i++) {
    const rows = await sql(
      `select feature from chat_feature_usage_daily where account_id = $1 and day = (now() at time zone 'America/Chicago')::date`,
      [bobUser.id],
    );
    const seen = rows.map((r) => r.feature);
    if (['room:main', 'room:social', 'trader-links'].every((f) => seen.includes(f))) break;
    await sleep(250);
  }

  // Open Dual layout
  await bobPage.goto(`${base}/chat/dual`, { waitUntil: 'load' });
  await bobPage.waitForSelector('h1');
  assert.equal(await bobPage.$eval('h1', (el) => el.textContent?.trim()), 'Dual view');
  await bobPage.evaluate(() => {
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    Object.defineProperty(document, 'hidden', { value: true, configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
  });

  // Wait until Bob's usage rows land in chat_feature_usage_daily.
  const expectedFeatures = ['room:main', 'room:social', 'trader-links', 'dual-layout', 'device:desktop'];
  let recorded = [];
  for (let i = 0; i < 40; i++) {
    const rows = await sql(
      `select feature, opens from chat_feature_usage_daily where account_id = $1 and day = (now() at time zone 'America/Chicago')::date`,
      [bobUser.id],
    );
    recorded = rows.map((r) => r.feature);
    if (expectedFeatures.every((f) => recorded.includes(f))) break;
    await sleep(250);
  }
  for (const f of expectedFeatures) {
    assert.ok(recorded.includes(f), `expected Bob's "${f}" open to be recorded (got ${JSON.stringify(recorded)})`);
  }

  // Non-admin Bob cannot open /admin/usage -> redirected to /.
  await bobPage.goto(`${base}/admin/usage`, { waitUntil: 'networkidle2' });
  assert.equal(new URL(bobPage.url()).pathname, '/', `non-admin redirected to / (got ${bobPage.url()})`);
  await bobCtx.close();

  // 3. Admin Alice checks /admin header link and opens /admin/usage.
  const adminCtx = await browser.createBrowserContext();
  const adminPage = await adminCtx.newPage();
  adminPage.setDefaultTimeout(90000);
  adminPage.on('pageerror', (e) => errors.push(`admin: ${e.message}`));
  await adminPage.setViewport({ width: 1280, height: 900 });

  await signIn(adminPage, base, 'alice@example.test');
  await adminPage.goto(`${base}/admin`, { waitUntil: 'networkidle2' });
  await adminPage.waitForSelector('a[href="/admin/usage"]');

  await adminPage.goto(`${base}/admin/usage`, { waitUntil: 'networkidle2' });
  await adminPage.waitForSelector('[data-usage-admin="ready"]');

  const adminView7 = await adminPage.evaluate(() => {
    const features = [...document.querySelectorAll('[data-usage-feature]')].map((tr) => ({
      key: tr.dataset.usageFeature,
      label: tr.querySelector('td')?.textContent?.trim(),
      members: Number(tr.querySelector('[data-usage-members]')?.textContent?.replace(/,/g, '')),
      opens: Number(tr.querySelector('[data-usage-opens]')?.textContent?.replace(/,/g, '')),
    }));
    const rooms = [...document.querySelectorAll('[data-usage-room]')].map((tr) => ({
      slug: tr.dataset.usageRoom,
      opened: Number(tr.querySelector('[data-room-opened]')?.textContent?.replace(/,/g, '')),
    }));
    return {
      days: document.querySelector('[data-usage-admin]')?.getAttribute('data-usage-days'),
      features,
      rooms,
      footnote: document.querySelector('[data-usage-footnote]')?.textContent?.trim() ?? '',
      usageText: document.querySelector('[data-usage-admin="ready"]')?.textContent ?? '',
    };
  });

  assert.equal(adminView7.days, '7');
  for (const key of ['room:main', 'room:social', 'trader-links', 'dual-layout', 'device:desktop']) {
    const row = adminView7.features.find((f) => f.key === key);
    assert.ok(row && row.members >= 1 && row.opens >= 1, `7d features table includes ${key}: ${JSON.stringify(adminView7.features)}`);
  }
  assert.ok(!adminView7.features.some((f) => f.key === 'booker-tube'), '15-day-old booker-tube excluded from 7d view');
  assert.ok(adminView7.rooms.some((r) => r.slug === 'main' && r.opened >= 1), 'Rooms table shows main opened');
  assert.ok(adminView7.rooms.some((r) => r.slug === 'social' && r.opened >= 1), 'Rooms table shows social opened');
  assert.match(adminView7.footnote, /^Counted since .+ Opens are counted once per member per feature per half hour, and each day starts a fresh count\.$/);
  // Privacy: no per-member drill-down, no emails or names inside /admin/usage
  assert.ok(!adminView7.usageText.includes('bob@example.test'), 'no member email exposed');
  assert.ok(!adminView7.usageText.includes('alice@example.test'), 'no admin email exposed');
  assert.ok(!/\bBob\b/.test(adminView7.usageText), 'no member display name exposed');

  // Toggle to 30 days -> 15-day-old Booker Tube row appears.
  // /admin/usage is SSR-rendered, so wait for React hydration on the button before clicking.
  await hydrated(adminPage, 'button[data-usage-range="30"]', 'onClick');
  await adminPage.click('button[data-usage-range="30"]');
  await adminPage.waitForSelector('[data-usage-days="30"]');
  const has30BookerTube = await adminPage.evaluate(() => !!document.querySelector('[data-usage-feature="booker-tube"]'));
  assert.equal(has30BookerTube, true, '30d toggle reveals 15-day-old Booker Tube usage');

  // 4. Mobile 390px check on /admin/usage: zero sideways scroll.
  await adminPage.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await adminPage.waitForFunction(() => window.innerWidth === 390);
  await adminPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const mobileMetrics = await adminPage.evaluate(() => ({
    scrollWidth: document.documentElement.scrollWidth,
    innerWidth: window.innerWidth,
  }));
  assert.ok(
    mobileMetrics.scrollWidth <= mobileMetrics.innerWidth,
    `390px has no sideways scroll (${mobileMetrics.scrollWidth} <= ${mobileMetrics.innerWidth})`,
  );

  // 5. Desk Strip tile shows for owner at 2100x330 and drops first at 1500x330.
  await adminPage.setViewport({ width: 2100, height: 330 });
  await adminPage.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
  const dsRes = await adminPage.goto(`${base}/chat/desk-strip`, { waitUntil: 'networkidle2' });
  assert.equal(dsRes.status(), 200);
  await adminPage.waitForSelector('[data-desk-strip="ready"]');
  const ds2100 = await adminPage.evaluate(() => {
    const tiles = [...document.querySelectorAll('[data-desk-tile]')];
    const visible = tiles.filter((el) => getComputedStyle(el).display !== 'none');
    const usageTile = document.querySelector('[data-desk-tile="usage"]');
    const items = [...document.querySelectorAll('[data-desk-usage-feature]')].map((el) => el.dataset.deskUsageFeature);
    return {
      visibleIds: visible.map((el) => el.dataset.deskTile),
      usageVisible: !!usageTile && getComputedStyle(usageTile).display !== 'none',
      usageItems: items,
      scrollWidth: document.documentElement.scrollWidth,
      innerWidth: window.innerWidth,
    };
  });
  assert.equal(ds2100.usageVisible, true, 'usage tile visible at 2100x330');
  assert.equal(ds2100.visibleIds[ds2100.visibleIds.length - 1], 'usage', 'usage tile is last (lowest priority)');
  assert.ok(ds2100.usageItems.includes('room:main'), `desk strip usage lists room:main (${JSON.stringify(ds2100.usageItems)})`);
  assert.ok(ds2100.usageItems.includes('trader-links'), `desk strip usage lists trader-links (${JSON.stringify(ds2100.usageItems)})`);
  assert.ok(!ds2100.usageItems.includes('device:desktop'), 'device:desktop excluded from desk strip top 5');
  assert.ok(ds2100.scrollWidth <= ds2100.innerWidth, 'no horizontal scroll at 2100x330');

  // Narrow to 1500x330 -> usage drops FIRST while the other 7 remain!
  await adminPage.setViewport({ width: 1500, height: 330 });
  await adminPage.waitForFunction(() => window.innerWidth === 1500);
  await adminPage.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))));
  const ds1500 = await adminPage.evaluate(() =>
    [...document.querySelectorAll('[data-desk-tile]')]
      .filter((el) => getComputedStyle(el).display !== 'none')
      .map((el) => el.dataset.deskTile),
  );
  assert.deepEqual(ds1500, ['pnl', 'gainers', 'online', 'active', 'onAir', 'members', 'news'], 'usage drops first below 1640px');

  // 6. Optional screenshots with rich made-up data when CHAT_SHOT_DIR is set.
  if (shots) {
    // Seed realistic synthetic data across 18 accounts so screenshots look realistic and thorough.
    const synthIds = Array.from({ length: 18 }, (_, i) => `00000595-0000-4000-8000-${String(i + 1).padStart(12, '0')}`);
    const featuresRich = [
      ['room:main', 18, 5],
      ['room:gainers', 15, 4],
      ['gainers-table', 14, 3],
      ['gainer-balloons', 12, 3],
      ['room:social', 11, 2],
      ['six-layout', 9, 2],
      ['booker-tube', 8, 2],
      ['calendar-of-events', 7, 1],
      ['search', 7, 2],
      ['trader-links', 6, 1],
      ['direct-messages', 6, 3],
      ['reply-panel', 5, 2],
      ['activity-bell', 5, 2],
      ['device:desktop', 13, 2],
      ['device:phone', 5, 2],
    ];
    for (const [feature, members, opensEach] of featuresRich) {
      for (let i = 0; i < members; i++) {
        await sql(
          `insert into chat_feature_usage_daily(day, account_id, feature, opens)
           values ((now() at time zone 'America/Chicago')::date, $1, $2, $3)
           on conflict (day, account_id, feature) do update set opens = excluded.opens`,
          [synthIds[i], feature, opensEach],
        );
      }
    }
    // Seed a completed webinar with non-admin viewers so the Webinars table shows real rows too.
    const noticeId = '99000595-0000-4000-8000-000000000001';
    await sql(
      `insert into chat_stage_broadcasts(notice_id, room_slug, started_at, last_live_at, ended_at)
       values ($1, 'webinars', now() - interval '2 days', now() - interval '2 days' + interval '48 minutes', now() - interval '2 days' + interval '48 minutes')
       on conflict do nothing`,
      [noticeId],
    );
    for (let i = 0; i < 9; i++) {
      await sql(`insert into chat_accounts(id) values($1) on conflict do nothing`, [synthIds[i]]);
      await sql(
        `insert into chat_stage_attendees(notice_id, account_id, display_name, is_admin, first_joined_at, last_seen_at, total_seconds)
         values ($1, $2, $3, false, now() - interval '2 days', now() - interval '2 days' + interval '35 minutes', $4)
         on conflict do nothing`,
        [noticeId, synthIds[i], `Member ${i + 1}`, (22 + i * 3) * 60],
      );
    }

    // Screenshot 1: /admin/usage desktop
    await adminPage.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
    await adminPage.setViewport({ width: 1280, height: 1100 });
    await adminPage.goto(`${base}/admin/usage`, { waitUntil: 'networkidle2' });
    await adminPage.waitForSelector('[data-usage-admin="ready"]');
    await adminPage.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await adminPage.screenshot({ path: join(shots, 'admin-usage-desktop.png'), fullPage: true });

    // Screenshot 2: /admin/usage phone (390px)
    await adminPage.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await sleep(250);
    await adminPage.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await adminPage.screenshot({ path: join(shots, 'admin-usage-phone.png'), fullPage: true });

    // Screenshot 3: /chat/desk-strip at 2100x330 with the new Most used today tile
    await adminPage.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
    await adminPage.setViewport({ width: 2100, height: 330 });
    await adminPage.goto(`${base}/chat/desk-strip`, { waitUntil: 'networkidle2' });
    await adminPage.waitForSelector('[data-desk-strip="ready"]');
    await sleep(300);
    await adminPage.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
    await adminPage.screenshot({ path: join(shots, 'desk-strip-usage-2100x330.png') });
  }

  await adminCtx.close();
  assert.deepEqual(errors, [], `unexpected page errors: ${JSON.stringify(errors)}`);
  console.log('PASS chat-feature-usage: member opens recorded, /admin/usage guard & tables & 390px verified, desk strip Most used today tile verified');
} finally {
  await browser.close();
}
