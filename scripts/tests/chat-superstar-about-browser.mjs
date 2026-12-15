// Superstar Shorts "What is a Superstar Short?" card and "How the groups tested" tables browser test
// against the shared synthetic fixture (localhost:3603, database 127.0.0.1:54803).
//
// Checks, on a computer (1280x800) and a phone (390x844, touch):
// - The About card starts open on first visit, shows its exact 4 lines, collapses on click/tap,
//   and remembers its collapsed/open choice across a reload (localStorage).
// - The "How the groups tested" section renders below the alert area with both tables and the
//   "Good to know" list, both when there are no alerts today and when alert cards are shown
//   (with About above the cards and results below the last card).
// - No sideways page scroll at 390px phone width across themes.
// - An ordinary member (Bob, not an admin) opens the page by its address and from the Apps list and
//   sees the About card, the alert cards and both tables; the feed lets a member in.
import assert from 'node:assert/strict';
import { mkdirSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3603';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));

// Optional: SUPERSTAR_SHOTS=<folder> saves pictures and the page's text there (not used on CI).
const shotDir = process.env.SUPERSTAR_SHOTS || null;
if (shotDir) mkdirSync(shotDir, { recursive: true });
async function shot(page, name, selector) {
  if (!shotDir) return;
  if (selector) await page.$eval(selector, (el) => el.scrollIntoView({ block: 'start' }));
  await new Promise((r) => setTimeout(r, 250));
  await page.screenshot({ path: join(shotDir, `${name}.png`) });
}

const EXPECTED_INTRO =
  'Every Stock Club alert from April 30 to December 11, 2026 (209 alerts), grouped by how far the stock was already up when the alert came. Each test trade: short $10,000, entered 15 minutes after the alert, stop at double the entry price, out at the 4 PM close.';

const computer = { width: 1280, height: 800 };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };

const EXPECTED_ABOUT_LINES = [
  'A Superstar Short is a Booker Stock Club alert on a stock that was already up 200% or more on the day when the alert came.',
  'Stocks up 100% to 200% at the alert are marked Watch.',
  'The stop line on each card is double the alert price.',
  'This page is a watch list. You make the call on every trade.',
];

const EXPECTED_GOOD_TO_KNOW = [
  'These are test results from past alerts, not a promise about future ones, and not advice.',
  'Borrow fees and commissions are not included, and the test assumes every stock could be borrowed.',
  'The 200% group is only 36 trades. A few bad trades would change that row a lot.',
  'A short can jump past its stop on news or a halt, so a real loss can be bigger than the test shows.',
];

const SAMPLE_FEED = {
  ok: true,
  day: '2026-12-15',
  isToday: true,
  asOf: '2026-12-15T14:30:00.000Z',
  cards: [
    {
      ticker: 'SUPA',
      name: 'Superstar Demo Corp',
      alertAt: '2026-12-15T14:15:00.000Z',
      alertPrice: 5.0,
      upAtAlertPct: 245,
      tier: 'superstar',
      priceNow: 5.5,
      priceAt: '2026-12-15T14:29:30.000Z',
      changeFromAlertPct: 10.0,
      highOfDay: 6.2,
      lowOfDay: 4.8,
      stopPrice: 10.0,
      firstMissedPivotAbove: { price: 7.5, label: 'Missed pivot' },
      borrow: { etb: true, status: 'etb' },
      country: 'US',
    },
    {
      ticker: 'WATC',
      name: 'Watch Demo Inc',
      alertAt: '2026-12-15T14:00:00.000Z',
      alertPrice: 3.0,
      upAtAlertPct: 135,
      tier: 'watch',
      priceNow: 2.85,
      priceAt: '2026-12-15T14:29:30.000Z',
      changeFromAlertPct: -5.0,
      highOfDay: 3.4,
      lowOfDay: 2.7,
      stopPrice: 6.0,
      firstMissedPivotAbove: null,
      borrow: { etb: false, status: 'none' },
      country: null,
    },
  ],
};

const EMPTY_FEED = { ok: true, day: SAMPLE_FEED.day, isToday: true, asOf: SAMPLE_FEED.asOf, cards: [] };

const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

async function openSignedIn(viewport, email = 'alice@example.test') {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`));
  page.on('console', (m) => {
    if (m.type() === 'error' && !/Failed to load resource|favicon|realtime\/v1\/websocket/.test(m.text())) {
      errors.push(`console: ${m.text()}`);
    }
  });
  page.setDefaultTimeout(60000);
  await page.setViewport(viewport);
  await signIn(page, base, email);
  return { context, page, errors };
}

async function waitForSuperstar(page) {
  await page.waitForSelector('[data-superstar-shorts] [data-superstar-about-toggle]', { visible: true });
  await page.waitForSelector('[data-superstar-results] [data-superstar-table="groups"]', { visible: true });
  await page.waitForSelector('[data-superstar-results] [data-superstar-table="cumulative"]', { visible: true });
  await page.waitForFunction(() => {
    const btn = document.querySelector('[data-superstar-about-toggle]');
    return !!btn && Object.keys(btn).some((k) => k.startsWith('__reactProps$') && typeof btn[k]?.onClick === 'function');
  });
}

async function readAboutState(page) {
  return page.evaluate(() => {
    const btn = document.querySelector('[data-superstar-about-toggle]');
    const body = document.querySelector('[data-superstar-about-body]');
    const lines = [...body.querySelectorAll('p')].map((p) => p.textContent?.trim() ?? '');
    return {
      title: btn.textContent?.trim() ?? '',
      expanded: btn.getAttribute('aria-expanded'),
      controls: btn.getAttribute('aria-controls') === body.id,
      hidden: body.hidden,
      visible: body.getBoundingClientRect().height > 0 && body.checkVisibility(),
      lines,
    };
  });
}

async function assertResultsSection(page, label) {
  const info = await page.evaluate(() => {
    const section = document.querySelector('[data-superstar-results]');
    const groupsTable = section.querySelector('table[data-superstar-table="groups"]');
    const cumTable = section.querySelector('table[data-superstar-table="cumulative"]');
    const cells = (table) =>
      [...table.querySelectorAll('tbody tr')].map((tr) =>
        [...tr.querySelectorAll('th, td')].map((el) => el.textContent?.trim() ?? ''),
      );
    const notes = [...section.querySelectorAll('[data-superstar-good-to-know] li')].map(
      (li) => li.textContent?.trim() ?? '',
    );
    const heads = (table) => [...table.querySelectorAll('thead th')].map((el) => el.textContent?.trim() ?? '');
    const tierRow = groupsTable.querySelector('tr[data-superstar-tier-row="superstar"] th');
    const plainRow = groupsTable.querySelector('tbody tr:not([data-superstar-tier-row]) th');
    const colour = (el) => getComputedStyle(el).color;
    const amount = (text) => [...section.querySelectorAll('td')].find((td) => td.textContent?.trim() === text);
    return {
      text: section.innerText,
      title: section.querySelector('h2, h3')?.textContent?.trim() ?? '',
      intro: section.querySelector('p')?.textContent?.trim() ?? '',
      subTitles: [...section.querySelectorAll('h3, h4')].map((el) => el.textContent?.trim() ?? '').slice(-2),
      groupsHeads: heads(groupsTable),
      cumHeads: heads(cumTable),
      tierRowBg: getComputedStyle(tierRow).backgroundColor,
      tierRowShadow: getComputedStyle(tierRow).boxShadow,
      plainRowBg: getComputedStyle(plainRow).backgroundColor,
      plusColour: colour(amount('+$2,323')),
      minusColour: colour(amount('-$170')),
      textColour: colour(amount('58')),
      tablesFit: [...section.querySelectorAll('[data-superstar-table-wrap]')].every((w) => w.scrollWidth <= w.clientWidth + 1),
      groupsCaption: groupsTable.querySelector('caption')?.textContent?.trim() ?? '',
      cumCaption: cumTable.querySelector('caption')?.textContent?.trim() ?? '',
      groupsColScopes: groupsTable.querySelectorAll('thead th[scope="col"]').length,
      groupsRowScopes: groupsTable.querySelectorAll('tbody th[scope="row"]').length,
      cumColScopes: cumTable.querySelectorAll('thead th[scope="col"]').length,
      cumRowScopes: cumTable.querySelectorAll('tbody th[scope="row"]').length,
      superstarRowLabel: groupsTable.querySelector('tr[data-superstar-tier-row="superstar"] th')?.textContent?.trim() ?? '',
      groupsRows: cells(groupsTable),
      cumRows: cells(cumTable),
      notes,
    };
  });

  assert.equal(info.title, 'How the groups tested', `${label}: section title`);
  assert.equal(info.intro, EXPECTED_INTRO, `${label}: intro line`);
  assert.deepEqual(info.subTitles, ['Adding the groups up', 'Good to know'], `${label}: sub headings`);
  assert.deepEqual(info.groupsHeads, ['Already up at the alert', 'Trades', 'Average per trade', 'Won'], `${label}: Table 1 columns`);
  assert.deepEqual(info.cumHeads, ['Alerts counted', 'Trades', 'Total', 'Losing trades', 'Stopped out', 'Deepest dip'], `${label}: Table 2 columns`);
  assert.notEqual(info.tierRowBg, info.plainRowBg, `${label}: the 200% row has its own background`);
  assert.match(info.tierRowShadow, /inset/, `${label}: the 200% row has the green edge`);
  assert.notEqual(info.plusColour, info.textColour, `${label}: gains are coloured`);
  assert.notEqual(info.minusColour, info.textColour, `${label}: losses are coloured`);
  assert.notEqual(info.plusColour, info.minusColour, `${label}: gains and losses differ`);
  assert.equal(info.tablesFit, true, `${label}: both tables fit their boxes without sideways scrolling`);
  assert.equal(info.groupsCaption, 'How the groups tested', `${label}: Table 1 caption`);
  assert.equal(info.cumCaption, 'Adding the groups up', `${label}: Table 2 caption`);
  assert.equal(info.groupsColScopes, 4, `${label}: Table 1 col headers`);
  assert.equal(info.groupsRowScopes, 4, `${label}: Table 1 row headers`);
  assert.equal(info.cumColScopes, 6, `${label}: Table 2 col headers`);
  assert.equal(info.cumRowScopes, 6, `${label}: Table 2 row headers`);
  assert.equal(info.superstarRowLabel, '200% or more', `${label}: 200% row accented`);
  assert.deepEqual(
    info.groupsRows,
    [
      ['Under 50%', '58', '-$170', '55%'],
      ['50% to 100%', '54', '+$328', '57%'],
      ['100% to 200%', '61', '+$251', '75%'],
      ['200% or more', '36', '+$2,323', '81%'],
    ],
    `${label}: Table 1 values`,
  );
  assert.deepEqual(
    info.cumRows,
    [
      ['Every alert', '209', '+$106,810', '70', '15', '-$32,687'],
      ['Up 50% or more', '151', '-', '45', '14', '-$23,995'],
      ['Up 100% or more', '97', '+$98,956', '22', '10', '-$20,000'],
      ['Up 150% or more', '67', '-', '17', '7', '-$15,534'],
      ['Up 200% or more', '36', '+$83,633', '7', '1', '-$11,002'],
      ['Up 300% or more', '12', '-', '1', '0', '-$1,457'],
    ],
    `${label}: Table 2 values`,
  );
  assert.deepEqual(info.notes, EXPECTED_GOOD_TO_KNOW, `${label}: Good to know bullets`);
  assert(!info.text.includes('\u2014'), `${label}: no em dashes`);
}

async function assertNoSidewaysScroll(page, label) {
  const dims = await page.evaluate(() => {
    const doc = document.documentElement;
    const root = document.querySelector('[data-superstar-shorts]');
    return {
      docScroll: doc.scrollWidth,
      innerWidth: window.innerWidth,
      rootScroll: root ? root.scrollWidth : 0,
      rootClient: root ? root.clientWidth : 0,
    };
  });
  assert(
    dims.docScroll <= dims.innerWidth,
    `${label}: no page sideways scroll (${dims.docScroll} <= ${dims.innerWidth})`,
  );
  assert(
    dims.rootScroll <= dims.rootClient + 1,
    `${label}: no root sideways scroll (${dims.rootScroll} <= ${dims.rootClient})`,
  );
}

try {
  // 1. Desktop: empty alerts from the shared fixture, About card toggle + reload persistence, and results below.
  {
    const { context, page, errors } = await openSignedIn(computer);
    // The shared fixture has no alerts table, so the feed is answered here: no alerts today first.
    // (feed = null lets the request through to the fixture, which answers "unavailable".)
    let feed = EMPTY_FEED;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (feed && new URL(req.url()).pathname === '/api/chat/superstar') {
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(feed),
        });
      } else {
        req.continue();
      }
    });
    await page.goto(`${base}/chat/superstar`);
    await waitForSuperstar(page);
    await page.waitForFunction(() =>
      (document.querySelector('[data-superstar-shorts]')?.textContent ?? '').includes('No Stock Club alerts yet today.'),
    );
    await shot(page, 'desktop-default-no-alerts');

    const initial = await readAboutState(page);
    assert.equal(initial.title, 'What is a Superstar Short?');
    assert.equal(initial.expanded, 'true', 'About card starts open on first visit');
    assert.equal(initial.controls, true, 'aria-controls points at About body');
    assert.equal(initial.visible, true, 'About body is visible initially');
    assert.deepEqual(initial.lines, EXPECTED_ABOUT_LINES);

    await assertResultsSection(page, 'desktop empty alerts');

    // Collapse and verify persistence after reload.
    await page.click('[data-superstar-about-toggle]');
    await page.waitForFunction(
      () => document.querySelector('[data-superstar-about-toggle]')?.getAttribute('aria-expanded') === 'false',
    );
    const collapsed = await readAboutState(page);
    assert.equal(collapsed.hidden, true);
    assert.equal(collapsed.visible, false);

    // A member who closed the card must never see it open while the page loads: watch every change
    // to the document from its first byte and note any moment the card's text was showing.
    await page.evaluateOnNewDocument(() => {
      window.__aboutShown = 0;
      const look = () => {
        const body = document.querySelector('[data-superstar-about-body]');
        if (body && !body.hidden) window.__aboutShown += 1;
      };
      new MutationObserver(look).observe(document, { childList: true, subtree: true, attributes: true });
      const frame = () => { look(); requestAnimationFrame(frame); };
      requestAnimationFrame(frame);
    });
    await page.reload();
    await waitForSuperstar(page);
    await new Promise((r) => setTimeout(r, 500));
    assert.equal(await page.evaluate(() => window.__aboutShown), 0, 'a closed About card never flashes open on load');
    const afterReloadCollapsed = await readAboutState(page);
    assert.equal(afterReloadCollapsed.expanded, 'false', 'collapsed choice remembered after reload');
    assert.equal(afterReloadCollapsed.visible, false);

    // Re-open and verify persistence after reload.
    await page.click('[data-superstar-about-toggle]');
    await page.waitForFunction(
      () => document.querySelector('[data-superstar-about-toggle]')?.getAttribute('aria-expanded') === 'true',
    );
    await page.reload();
    await waitForSuperstar(page);
    const afterReloadOpen = await readAboutState(page);
    assert.equal(afterReloadOpen.expanded, 'true', 'open choice remembered after reload');
    assert.equal(afterReloadOpen.visible, true);

    // 2. With alert cards present: About above first card, results below last card.
    feed = SAMPLE_FEED;
    await page.goto(`${base}/chat/superstar`);
    await waitForSuperstar(page);
    await page.waitForSelector('[data-superstar-card="SUPA"]', { visible: true });
    await page.waitForSelector('[data-superstar-card="WATC"]', { visible: true });

    const order = await page.evaluate(() => {
      const about = document.querySelector('[data-superstar-about]').getBoundingClientRect();
      const firstCard = document.querySelector('[data-superstar-card="SUPA"]').getBoundingClientRect();
      const lastCard = document.querySelector('[data-superstar-card="WATC"]').getBoundingClientRect();
      const results = document.querySelector('[data-superstar-results]').getBoundingClientRect();
      return {
        aboutBottom: about.bottom,
        firstCardTop: firstCard.top,
        lastCardBottom: lastCard.bottom,
        resultsTop: results.top,
      };
    });
    assert(order.aboutBottom <= order.firstCardTop + 1, 'About card sits above the alert cards');
    assert(order.resultsTop >= order.lastCardBottom - 1, 'Results section sits below the last alert card');
    await assertResultsSection(page, 'desktop with alerts');
    await shot(page, 'desktop-default-with-alerts');

    // 2b. Alerts from an earlier day: the banner, the cards, and both sections still there.
    feed = { ...SAMPLE_FEED, day: '2026-12-14', isToday: false };
    await page.goto(`${base}/chat/superstar`);
    await waitForSuperstar(page);
    await page.waitForSelector('[data-superstar-card="SUPA"]', { visible: true });
    const prior = await page.$eval('[data-superstar-shorts]', (el) => el.innerText);
    assert.match(prior, /No Stock Club alerts yet today\./, 'earlier day: says there are none today');
    assert.match(prior, /Alerts from /, 'earlier day: names the day shown');
    assert.equal((await readAboutState(page)).visible, true, 'earlier day: About card shown');
    await assertResultsSection(page, 'desktop earlier-day alerts');
    await shot(page, 'desktop-default-earlier-day');

    // 2b2. The feed is down: the "could not load" box, with both sections still around it.
    feed = null;
    await page.goto(`${base}/chat/superstar`);
    await waitForSuperstar(page);
    await page.waitForFunction(() =>
      (document.querySelector('[data-superstar-shorts]')?.textContent ?? '').includes('Could not load alerts right now.'),
    );
    assert.equal((await readAboutState(page)).visible, true, 'feed down: About card shown');
    await assertResultsSection(page, 'desktop feed down');

    // 2c. The same page inside the chat (opened from the Apps list): both sections, the saved choice shared.
    feed = SAMPLE_FEED;
    await page.goto(`${base}/chat`);
    await page.waitForSelector('a[data-chat-app="superstar"]', { visible: true });
    await page.click('a[data-chat-app="superstar"]');
    await waitForSuperstar(page);
    await page.waitForSelector('[data-superstar-card="SUPA"]', { visible: true });
    assert.deepEqual((await readAboutState(page)).lines, EXPECTED_ABOUT_LINES, 'in chat: About lines');
    assert.equal((await readAboutState(page)).expanded, 'true', 'in chat: open, as last left');
    await assertResultsSection(page, 'in chat');
    await shot(page, 'desktop-default-in-chat');
    await shot(page, 'desktop-default-in-chat-tables', '[data-superstar-results]');

    assert.deepEqual(errors, [], 'desktop: no page or console errors');
    await context.close();
  }

  // 2c2. An ordinary member (Bob, not an admin): the page by its address and from the Apps list.
  {
    const { context, page, errors } = await openSignedIn(computer, 'bob@example.test');
    // The real feed lets a member in: past the door the shared fixture (no alerts table) answers
    // "unavailable", never "not allowed".
    const real = await page.evaluate(async () => {
      const res = await fetch('/api/chat/superstar');
      return { status: res.status, body: await res.json().catch(() => null) };
    });
    assert.ok(![401, 403].includes(real.status), `member: the feed lets a member in (got ${real.status})`);
    assert.notEqual(real.body?.error, 'members_only', 'member: not refused as a non-member');

    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/superstar') {
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLE_FEED) });
      } else {
        req.continue();
      }
    });
    const direct = await page.goto(`${base}/chat/superstar`);
    assert.equal(direct.status(), 200, 'member: the page opens by its address');
    await waitForSuperstar(page);
    await page.waitForSelector('[data-superstar-card="SUPA"]', { visible: true });
    await page.waitForSelector('[data-superstar-card="WATC"]', { visible: true });
    const memberAbout = await readAboutState(page);
    assert.equal(memberAbout.title, 'What is a Superstar Short?', 'member: About card title');
    assert.equal(memberAbout.visible, true, 'member: About card open on a first visit');
    assert.deepEqual(memberAbout.lines, EXPECTED_ABOUT_LINES, 'member: About lines');
    await assertResultsSection(page, 'member by address');
    const memberText = await page.$eval('[data-superstar-shorts]', (el) => el.innerText);
    assert.ok(!/admin/i.test(memberText), 'member: nothing on the page speaks of admins');
    assert.ok(!memberText.includes('not available for this account'), 'member: no refusal message');

    await page.goto(`${base}/chat`);
    await page.waitForSelector('a[data-chat-app="superstar"]', { visible: true });
    await page.waitForFunction(() => {
      const a = [...document.querySelectorAll('a[data-chat-app="superstar"]')].find((e) => e.checkVisibility());
      return !!a && Object.keys(a).some((k) => k.startsWith('__reactProps$'));
    });
    await page.click('a[data-chat-app="superstar"]');
    await waitForSuperstar(page);
    await page.waitForSelector('[data-superstar-card="SUPA"]', { visible: true });
    assert.deepEqual((await readAboutState(page)).lines, EXPECTED_ABOUT_LINES, 'member in chat: About lines');
    await assertResultsSection(page, 'member in chat');

    assert.deepEqual(errors, [], 'member: no page or console errors');
    await context.close();
  }

  // 2d. Computer, each theme: nothing spills sideways (and pictures, when asked for).
  {
    const { context, page, errors } = await openSignedIn(computer);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/superstar') {
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLE_FEED) });
      } else {
        req.continue();
      }
    });
    for (const theme of ['dark', 'light', 'terminal', 'paper-terminal']) {
      await context.setCookie({ name: 'longboard-chat-theme', value: theme, domain: 'localhost', path: '/' });
      await page.evaluate((v) => localStorage.setItem('longboard-public-chat-theme-v1', v), theme);
      await page.goto(`${base}/chat/superstar`);
      await waitForSuperstar(page);
      await page.waitForSelector('[data-superstar-card="SUPA"]', { visible: true });
      await assertNoSidewaysScroll(page, `computer (${theme})`);
      await assertResultsSection(page, `computer (${theme})`);
      await shot(page, `desktop-${theme}-top`);
      await shot(page, `desktop-${theme}-tables`, '[data-superstar-results]');
      if (shotDir && theme === 'dark') {
        const text = await page.evaluate(() => {
          const rows = (t) => [...t.querySelectorAll('tr')].map((tr) => [...tr.children].map((c) => c.textContent.trim()).join(' | '));
          const r = document.querySelector('[data-superstar-results]');
          return [
            document.querySelector('[data-superstar-about-toggle]').textContent.trim(),
            ...[...document.querySelectorAll('[data-superstar-about-body] p')].map((p) => p.textContent),
            r.querySelector('h2').textContent,
            r.querySelector('p').textContent,
            ...rows(r.querySelector('[data-superstar-table="groups"]')),
            r.querySelectorAll('h3')[0].textContent,
            ...rows(r.querySelector('[data-superstar-table="cumulative"]')),
            r.querySelectorAll('h3')[1].textContent,
            ...[...r.querySelectorAll('li')].map((li) => `- ${li.textContent}`),
          ].join('\n');
        });
        writeFileSync(join(shotDir, 'dom-text.txt'), `${text}\n`);
      }
      await page.$eval('[data-superstar-shorts]', (el) => el.scrollTo(0, 0));
    }
    assert.deepEqual(errors, [], 'computer themes: no page or console errors');
    await context.close();
  }

  // 3. Phone (390px): tap collapse + reload, both tables present, zero sideways scroll across themes.
  {
    const { context, page, errors } = await openSignedIn(phone);
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/superstar') {
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(SAMPLE_FEED) });
      } else {
        req.continue();
      }
    });
    for (const theme of ['dark', 'light', 'terminal', 'paper-terminal']) {
      await context.setCookie({ name: 'longboard-chat-theme', value: theme, domain: 'localhost', path: '/' });
      await page.evaluate((v) => localStorage.setItem('longboard-public-chat-theme-v1', v), theme);
      await page.goto(`${base}/chat/superstar`);
      await waitForSuperstar(page);
      await assertNoSidewaysScroll(page, `phone 390px (${theme})`);
      await assertResultsSection(page, `phone 390px (${theme})`);
      await shot(page, `phone-${theme}-top`);
      await shot(page, `phone-${theme}-tables`, '[data-superstar-results]');
      await shot(page, `phone-${theme}-tables-2`, '[data-superstar-table-wrap="cumulative"]');
      await page.$eval('[data-superstar-shorts]', (el) => el.scrollTo(0, 0));
    }

    await (await page.$('[data-superstar-about-toggle]')).tap();
    await page.waitForFunction(
      () => document.querySelector('[data-superstar-about-toggle]')?.getAttribute('aria-expanded') === 'false',
    );
    await page.reload();
    await waitForSuperstar(page);
    const phoneAfterReload = await readAboutState(page);
    assert.equal(phoneAfterReload.expanded, 'false', 'phone: collapsed choice remembered after reload');
    await assertNoSidewaysScroll(page, 'phone 390px collapsed');

    assert.deepEqual(errors, [], 'phone: no page or console errors');
    await context.close();
  }

  console.log('PASS Superstar Shorts About card and test-results tables verified on desktop and 390px phone, for an admin and for an ordinary member.');
} finally {
  await browser.close();
}
