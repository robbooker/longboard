// Studio host mini Gainers table browser check (localhost:3603, database 127.0.0.1:54803).
// Synthetic accounts, alerts, and fake Polygon snapshots (chat-gainers-table-preload.mjs) only.
// Verifies:
//  1. Desktop host page (/chat/studio?room=main) shows today's gainers newest-first in the right
//     side column above room chat, with ticker, % today, price, and local alert time (dashes when
//     quote is missing, no em dashes, no data-source notes/links);
//  2. First load has no highlight (no data-fresh="true" on rows or header);
//  3. Clicking a ticker does nothing (no on-screen API call);
//  4. A new ticker alert in the fixture makes that row and the header carry data-fresh="true",
//     and it clears automatically after ~8 seconds;
//  5. A newer alert for an existing ticker moves it to the top with data-fresh="true" and clears;
//  6. Minimize toggles aria-expanded, keeps count visible, is remembered across reload, and still
//     highlights the header when a new alert arrives while minimized;
//  7. A 403 from /api/chat/gainers/table hides the panel completely while the rest of the host page
//     works normally;
//  8. Narrow screen (390x844) places the panel below host controls, collapsed by default, with zero
//     sideways scroll both collapsed and expanded;
//  9. The table is read once per 15 seconds (never twice in a row, also under React strict mode), not
//     at all while the tab is hidden, and at once when it shows again;
// 10. The picture and the host controls sit in exactly the same place with the panel open, minimised
//     and left out; the toggle works from the keyboard;
// 11. In Dark, Light, Terminal and Paper Terminal the row text stays readable (4.5:1) on the
//     highlight's strongest tint; with reduced motion the highlight is a steady tint, no animation.
// CHAT_SHOT_DIR=<folder> also saves pictures of each state there.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3603';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54803';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));

const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR;
const shot = async (page, name) => {
  if (shots) await page.screenshot({ path: `${shots}/${name}.png` });
};
const TABLE = '/api/chat/gainers/table';
/** Where the picture and the host controls sit: must not move when the panel opens, minimises or leaves. */
const stageRects = (page) =>
  page.evaluate(() =>
    ['[data-studio-host] > section', 'section[aria-label="Host controls"]', '[data-studio-host] > header'].map((sel) => {
      const r = document.querySelector(sel).getBoundingClientRect();
      return [r.left, r.top, r.width, r.height].map((n) => Math.round(n * 10) / 10);
    }),
  );
/** Contrast of each cell's text in a row against the panel colour under the highlight's strongest tint. */
const freshContrast = (page, sym) =>
  page.evaluate((sym) => {
    const canvas = document.createElement('canvas');
    canvas.width = canvas.height = 1;
    const ctx = canvas.getContext('2d', { willReadFrequently: true });
    const over = (...colours) => {
      ctx.clearRect(0, 0, 1, 1);
      for (const c of colours) {
        ctx.fillStyle = c;
        ctx.fillRect(0, 0, 1, 1);
      }
      return [...ctx.getImageData(0, 0, 1, 1).data].slice(0, 3);
    };
    const lum = (rgb) => {
      const [r, g, b] = rgb.map((v) => {
        const x = v / 255;
        return x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4;
      });
      return 0.2126 * r + 0.7152 * g + 0.0722 * b;
    };
    const ratio = (a, b) => {
      const [hi, lo] = [lum(a), lum(b)].sort((x, y) => y - x);
      return (hi + 0.05) / (lo + 0.05);
    };
    const panel = document.querySelector('[data-studio-gainers-mini]');
    const row = document.querySelector(`[data-studio-gainers-row="${sym}"]`);
    const probe = document.createElement('i');
    probe.style.cssText = 'background: color-mix(in srgb, var(--studio-accent) 20%, transparent)';
    panel.append(probe);
    const tint = getComputedStyle(probe).backgroundColor;
    probe.remove();
    const plain = over(getComputedStyle(panel).backgroundColor);
    const tinted = over(getComputedStyle(panel).backgroundColor, tint);
    const cells = [...row.children].map((cell) => {
      const text = over(getComputedStyle(panel).backgroundColor, getComputedStyle(cell).color);
      return Math.min(ratio(text, plain), ratio(text, tinted));
    });
    const title = panel.querySelector('h2');
    const head = over(getComputedStyle(panel.querySelector('[data-studio-gainers-header]')).backgroundColor);
    const headTinted = over(getComputedStyle(panel.querySelector('[data-studio-gainers-header]')).backgroundColor, tint);
    const titleText = over(getComputedStyle(title).color);
    return { cells, title: Math.min(ratio(titleText, head), ratio(titleText, headTinted)), theme: document.querySelector('[data-studio-host]').dataset.theme };
  }, sym);
const LB = 'textarea[aria-label="Message LB"]';

const control = async (path, body = {}) => {
  const r = await fetch(`${fixture}/test/${path}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  return JSON.parse(text);
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const ago = (seconds) => new Date(Date.now() - seconds * 1000).toISOString();

const clock = (iso, timeZone) =>
  new Intl.DateTimeFormat('en-US', { hour: 'numeric', minute: '2-digit', timeZone })
    .formatToParts(new Date(iso))
    .filter((p) => p.type !== 'dayPeriod')
    .map((p) => p.value)
    .join('')
    .trim();

const etMinutes = (() => {
  const parts = Object.fromEntries(
    new Intl.DateTimeFormat('en-US', {
      timeZone: 'America/New_York',
      hour: 'numeric',
      minute: 'numeric',
      hourCycle: 'h23',
    })
      .formatToParts(new Date())
      .map((x) => [x.type, x.value]),
  );
  return Number(parts.hour) * 60 + Number(parts.minute);
})();
assert(
  etMinutes >= 15,
  'run by hand without run-browser-tests.mjs and its 9:00 AM New York clock: at least 15 minutes after midnight in New York',
);

let sourceId = 1;
const alertAt = {};
const seedAlert = (sym, secondsAgo, vol) => {
  const at = ago(secondsAgo);
  alertAt[sym] = at;
  return sql(`select public.ingest_chat_gainers_alert('-100', $1, $2::timestamptz, $3)`, [
    sourceId++,
    at,
    `🚨 ${sym} (+${(40 + sourceId).toFixed(1)}%)\nPrice: $2.50\nVolume: ${vol.toLocaleString('en-US')}\nMarket Cap: 12.5M`,
  ]);
};

// Ensure Alice is an admin (and configured owner via deskStripOwner env preset).
await sql(`update profiles set role = 'admin' where email = 'alice@example.test'`);

// Initial alerts: AEHL (newest, has quote), NEWT (has quote), GONE (no quote -> dashes).
await seedAlert('AEHL', 120, 300_000);
await seedAlert('NEWT', 300, 450_000);
await seedAlert('GONE', 720, 200_000);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});

const readRows = (page) =>
  page.$$eval('[data-studio-gainers-row]', (trs) =>
    trs.map((tr) => ({
      sym: tr.dataset.studioGainersRow,
      fresh: tr.dataset.fresh === 'true',
      cells: [...tr.children].map((cell) => cell.textContent.trim()),
    })),
  );

try {
  // --- 1-6. Desktop host view ---
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    const onScreenPosts = [];
    page.on('pageerror', (e) => errors.push(e.message));
    let tableReads = [];
    page.on('request', (req) => {
      const path = new URL(req.url()).pathname;
      if (path === '/api/chat/stage/on-screen') onScreenPosts.push(req.method());
      if (path === TABLE) tableReads.push(Date.now());
    });
    const consoleErrors = [];
    page.on('console', (m) => {
      // The fixture's own noise (sign-in 401, missing pictures) aside: nothing from this panel or its read.
      if (m.type() === 'error' && /gainers/i.test(`${m.text()} ${m.location()?.url ?? ''}`)) consoleErrors.push(m.text());
    });

    await page.setViewport({ width: 1280, height: 860, isMobile: false, hasTouch: false });
    await page.emulateTimezone('America/Chicago');
    await context.setCookie({ name: 'longboard-chat-theme', value: 'dark', domain: 'localhost', path: '/' });
    await page.evaluateOnNewDocument(() => {
      try {
        if (!localStorage.getItem('longboard-public-chat-theme-v1')) localStorage.setItem('longboard-public-chat-theme-v1', 'dark');
      } catch {}
    });
    await signIn(page, base, 'alice@example.test', { composer: LB, next: '/chat/studio?room=main' });
    await page.waitForSelector('[data-studio-host="main"]', { visible: true, timeout: 60_000 * scale });
    await page.waitForSelector('[data-studio-gainers-row="AEHL"]', { visible: true, timeout: 30_000 * scale });

    // Layout: right side column, above room chat, chat still on screen, zero sideways scroll.
    const layout = await page.evaluate(() => {
      const box = (sel) => {
        const el = document.querySelector(sel);
        if (!el) return null;
        const r = el.getBoundingClientRect();
        return { left: r.left, right: r.right, top: r.top, bottom: r.bottom, width: r.width, height: r.height };
      };
      return {
        stage: box('[data-studio-host="main"] > section'),
        mini: box('[data-studio-gainers-mini]'),
        chat: box('[data-studio-chat="main"]'),
        sideways: document.documentElement.scrollWidth > window.innerWidth,
        innerHeight: window.innerHeight,
      };
    });
    assert(layout.stage && layout.mini && layout.chat, `desktop sections present: ${JSON.stringify(layout)}`);
    assert(layout.mini.left >= layout.stage.right - 2, 'mini panel sits to the right of the stage column');
    assert(layout.mini.bottom <= layout.chat.top + 2, 'mini panel sits above room chat in the side column');
    assert(layout.chat.height >= 250 && layout.chat.bottom <= layout.innerHeight + 2, 'chat stays visible on screen');
    assert(!layout.sideways, 'no sideways scroll on desktop');
    const rectsOpen = await stageRects(page);
    await shot(page, 'desktop-dark-first-load');

    // Initial rows, newest first, dashes for missing quote, no em dashes, no source links.
    const initial = await readRows(page);
    assert.deepEqual(
      initial.map((r) => r.sym),
      ['AEHL', 'NEWT', 'GONE'],
      'initial rows ordered newest alert first',
    );
    assert.deepEqual(initial[0].cells, ['AEHL', '+52.3%', '$2.50', clock(alertAt.AEHL, 'America/Chicago')]);
    assert.deepEqual(initial[1].cells, ['NEWT', '-12.3%', '$0.4512', clock(alertAt.NEWT, 'America/Chicago')]);
    assert.deepEqual(initial[2].cells, ['GONE', '-', '-', clock(alertAt.GONE, 'America/Chicago')]);
    assert.equal(await page.$eval('[data-studio-gainers-count]', (el) => el.textContent.trim()), '3');

    const panelMeta = await page.$eval('[data-studio-gainers-mini]', (el) => ({
      text: el.textContent || '',
      links: el.querySelectorAll('a').length,
      headerFresh: el.querySelector('[data-studio-gainers-header]')?.getAttribute('data-fresh') ?? null,
    }));
    assert(!panelMeta.text.includes('\u2014'), 'no em dashes in user-facing text');
    assert(!/gainers room|polygon|dilutiontracker/i.test(panelMeta.text), 'no data-source labels');
    assert.equal(panelMeta.links, 0, 'no source links in mini panel');

    // First load has no highlight on any row or on the header.
    assert.deepEqual(
      initial.filter((r) => r.fresh),
      [],
      'first load must not highlight any row',
    );
    assert.equal(panelMeta.headerFresh, null, 'first load must not highlight the header');

    // Clicking a ticker does nothing (no on-screen API call).
    await page.click('[data-studio-gainers-row="AEHL"]');
    await sleep(300);
    assert.deepEqual(onScreenPosts, [], 'clicking a mini gainer row must not set on-screen stock');

    // New alert in fixture -> FRSH appears at top with data-fresh="true", header pulses, then clears after ~8s.
    await seedAlert('FRSH', 5, 400_000);
    await page.waitForSelector('[data-studio-gainers-row="FRSH"][data-fresh="true"]', {
      visible: true,
      timeout: 25_000 * scale,
    });
    await sleep(700);
    await shot(page, 'desktop-dark-fresh');
    const afterNew = await readRows(page);
    // The glow is an animation here (motion allowed), on the row's cells.
    assert.notEqual(
      await page.$eval('[data-studio-gainers-row="FRSH"] td', (td) => getComputedStyle(td).animationName),
      'none',
      'fresh row glows with an animation when motion is allowed',
    );
    {
      const contrast = await freshContrast(page, 'FRSH');
      assert.equal(contrast.theme, 'dark');
      assert(Math.min(...contrast.cells) >= 4.5 && contrast.title >= 3, `dark: fresh row and title contrast ${JSON.stringify(contrast)}`);
    }
    assert.deepEqual(
      afterNew.map((r) => r.sym),
      ['FRSH', 'AEHL', 'NEWT', 'GONE'],
      'new alert appears at top',
    );
    assert.deepEqual(
      afterNew.filter((r) => r.fresh).map((r) => r.sym),
      ['FRSH'],
      'only the new ticker is highlighted',
    );
    assert.equal(
      await page.$eval('[data-studio-gainers-header]', (el) => el.getAttribute('data-fresh')),
      'true',
      'header highlights on new alert',
    );
    assert.equal(await page.$eval('[data-studio-gainers-count]', (el) => el.textContent.trim()), '4');

    // Highlight clears automatically after ~8 seconds.
    await page.waitForFunction(
      () =>
        !document.querySelector('[data-studio-gainers-row="FRSH"][data-fresh="true"]') &&
        !document.querySelector('[data-studio-gainers-header][data-fresh="true"]'),
      { timeout: 15_000 * scale },
    );

    // The next read of the same data lights nothing up again.
    {
      const before = tableReads.length;
      for (let waited = 0; tableReads.length === before && waited < 20_000 * scale; waited += 100) await sleep(100);
      assert(tableReads.length > before, 'the table is read again on its interval');
      await sleep(1500);
      assert.equal(await page.$('[data-studio-gainers-mini] [data-fresh="true"]'), null, 're-read of the same data highlights nothing');
    }
    // One read per 15 seconds by this panel, never two in a row (React strict mode's double mount
    // included). The host page's stock panel reads the same table on the same interval, so there are
    // two reads per round and never a third within 10 seconds.
    const gaps = tableReads.slice(1).map((at, i) => at - tableReads[i]);
    assert(
      tableReads.length >= 4 && tableReads.every((at, i) => i < 2 || at - tableReads[i - 2] >= 10_000),
      `two table reads per 15s round, no more: gaps ${gaps.join(', ')}`,
    );

    // Hidden tab: no reads at all; visible again: one read at once.
    {
      const setVisibility = (state) =>
        page.evaluate((state) => {
          Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => state });
          Object.defineProperty(document, 'hidden', { configurable: true, get: () => state === 'hidden' });
          document.dispatchEvent(new Event('visibilitychange'));
        }, state);
      await setVisibility('hidden');
      await sleep(1000); // a read already on its way finishes
      const before = tableReads.length;
      await sleep(17_000);
      assert.equal(tableReads.length, before, 'no table reads while the tab is hidden');
      await setVisibility('visible');
      for (let waited = 0; tableReads.length === before && waited < 3000; waited += 50) await sleep(50);
      await sleep(1500);
      assert.equal(tableReads.length, before + 2, 'this panel and the stock panel each read once when the tab shows again');
      assert.equal(await page.$('[data-studio-gainers-mini] [data-fresh="true"]'), null, 'coming back to the tab highlights nothing by itself');
    }

    // Existing ticker gets a NEW alert -> GONE moves to top and carries data-fresh="true", then clears.
    await seedAlert('GONE', 2, 250_000);
    await page.waitForSelector('[data-studio-gainers-row="GONE"][data-fresh="true"]', {
      visible: true,
      timeout: 25_000 * scale,
    });
    const afterUpdate = await readRows(page);
    assert.equal(afterUpdate[0].sym, 'GONE', 're-alerted ticker moves to top');
    assert.deepEqual(
      afterUpdate.filter((r) => r.fresh).map((r) => r.sym),
      ['GONE'],
      'only the re-alerted ticker highlights',
    );
    await page.waitForFunction(
      () => !document.querySelector('[data-studio-gainers-row="GONE"][data-fresh="true"]'),
      { timeout: 15_000 * scale },
    );

    // Minimize -> body hides, count stays visible, remembered after reload, header still highlights on new alert.
    const chatOpen = await page.$eval('[data-studio-chat="main"]', (el) => el.getBoundingClientRect().height);
    await page.focus('[data-studio-gainers-toggle]');
    await page.keyboard.press('Enter');
    assert.equal(
      await page.$eval('[data-studio-gainers-toggle]', (b) => b.getAttribute('aria-expanded')),
      'false',
      'toggle reports aria-expanded="false" when minimized (Enter key)',
    );
    await page.keyboard.press('Space');
    assert.equal(await page.$eval('[data-studio-gainers-toggle]', (b) => b.getAttribute('aria-expanded')), 'true', 'Space expands again');
    assert.equal(
      await page.$eval('[data-studio-gainers-toggle]', (b) => document.getElementById(b.getAttribute('aria-controls'))?.hasAttribute('data-studio-gainers-body')),
      true,
      'aria-controls names the rows when open',
    );
    await page.click('[data-studio-gainers-toggle]');
    assert.equal(await page.$eval('[data-studio-gainers-toggle]', (b) => b.getAttribute('aria-expanded')), 'false');
    assert.deepEqual(await stageRects(page), rectsOpen, 'minimising moves neither the picture nor the host controls');
    const chatMin = await page.$eval('[data-studio-chat="main"]', (el) => el.getBoundingClientRect().toJSON());
    assert(chatMin.height > chatOpen && chatMin.bottom <= 862, 'the chat takes the freed room and stays on screen');
    assert.equal(await page.$('[data-studio-gainers-body]'), null, 'body hidden when minimized');
    assert.equal(await page.$eval('[data-studio-gainers-count]', (el) => el.textContent.trim()), '4');

    tableReads = [];
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('[data-studio-gainers-mini]', { visible: true, timeout: 60_000 * scale });
    assert.equal(
      await page.$eval('[data-studio-gainers-toggle]', (b) => b.getAttribute('aria-expanded')),
      'false',
      'minimized state is remembered after reload',
    );
    assert.equal(await page.$('[data-studio-gainers-body]'), null, 'body stays hidden after reload');
    assert.equal(
      await page.$eval('[data-studio-gainers-header]', (el) => el.getAttribute('data-fresh')),
      null,
      'reload does not trigger fresh highlight',
    );

    // New alert while minimized updates count and highlights header.
    await seedAlert('AHUP', 2, 500_000);
    await page.waitForFunction(
      () =>
        document.querySelector('[data-studio-gainers-count]')?.textContent?.trim() === '5' &&
        document.querySelector('[data-studio-gainers-header]')?.getAttribute('data-fresh') === 'true',
      { timeout: 25_000 * scale },
    );
    await sleep(700);
    await shot(page, 'desktop-dark-minimised-fresh');
    assert.equal(await page.$('[data-studio-gainers-body]'), null, 'stays minimised when a new alert arrives');
    await page.waitForFunction(() => !document.querySelector('[data-studio-gainers-header][data-fresh="true"]'), { timeout: 15_000 * scale });
    await shot(page, 'desktop-dark-minimised');
    assert.deepEqual(consoleErrors, [], `console errors from the panel: ${consoleErrors.join('; ')}`);

    // --- 7. 403 from /api/chat/gainers/table hides the panel and rest of host page works ---
    const page403 = await context.newPage();
    page403.on('pageerror', (e) => errors.push(`403 page: ${e.message}`));
    await page403.setViewport({ width: 1280, height: 860, isMobile: false, hasTouch: false });
    await page403.setRequestInterception(true);
    let saw403 = false;
    page403.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/gainers/table') {
        saw403 = true;
        void req.respond({
          status: 403,
          contentType: 'application/json',
          body: JSON.stringify({ error: 'room_access_required' }),
        });
        return;
      }
      void req.continue();
    });

    await page403.goto(`${base}/chat/studio?room=main`, { waitUntil: 'domcontentloaded' });
    await page403.waitForSelector('[data-studio-host="main"]', { visible: true, timeout: 60_000 * scale });
    await page403.waitForSelector(LB, { visible: true, timeout: 60_000 * scale });
    await page403.waitForFunction(() => true);
    for (let waited = 0; !saw403 && waited < 10_000 * scale; waited += 100) await sleep(100);
    assert(saw403, 'host page attempted to read /api/chat/gainers/table');
    await sleep(500);
    assert.equal(await page403.$('[data-studio-gainers-mini]'), null, '403 hides the mini gainers panel');
    assert.deepEqual(await stageRects(page403), rectsOpen, 'the picture and host controls sit where they do with the panel');
    const chat403 = await page403.$eval('[data-studio-chat="main"]', (el) => el.getBoundingClientRect().toJSON());
    assert(chat403.top < 80 && chat403.bottom <= 862, 'without the panel the chat fills the side column');
    // Going-live controls still answer: Start device check asks the server for the host's studio
    // pass (this fixture has no video server, so the page says so instead of opening the camera).
    const tokenAsked = page403.waitForResponse((r) => new URL(r.url()).pathname === '/api/chat/studio/token', { timeout: 30_000 * scale });
    await page403.evaluate(() => [...document.querySelectorAll('section[aria-label="Host controls"] button')].find((b) => b.textContent.trim() === 'Start device check').click());
    await tokenAsked;
    await page403.waitForFunction(() => /not configured|Could not connect/.test(document.querySelector('[data-studio-host] [role="alert"]')?.textContent ?? ''), { timeout: 30_000 * scale });
    assert.equal(await page403.$('[data-studio-gainers-mini]'), null, 'still no panel');
    assert(
      await page403.evaluate(() => {
        const hostText = document.querySelector('[data-studio-host="main"]')?.textContent || '';
        return hostText.includes('Only you see this') && hostText.includes('Start device check');
      }),
      'rest of the host page remains usable after 403',
    );

    assert.deepEqual(errors, [], `desktop/403 pageerrors: ${errors.join('; ')}`);
    await context.close();
  }

  // --- 11. Light, Terminal and Paper Terminal: readable on the highlight; reduced motion is a steady tint ---
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 1280, height: 860, isMobile: false, hasTouch: false });
    await signIn(page, base, 'alice@example.test', { composer: LB, next: '/chat/studio?room=main' });
    const looks = [
      ['light', 'AEHL', false],
      ['terminal', 'NEWT', false],
      ['paper-terminal', 'FRSH', true],
    ];
    for (const [theme, sym, reduced] of looks) {
      await context.setCookie({ name: 'longboard-chat-theme', value: theme, domain: 'localhost', path: '/' });
      await page.evaluate((theme) => localStorage.setItem('longboard-public-chat-theme-v1', theme), theme);
      await page.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: reduced ? 'reduce' : 'no-preference' }]);
      await page.goto(`${base}/chat/studio?room=main`, { waitUntil: 'domcontentloaded' });
      await page.waitForSelector(`[data-studio-host="main"][data-theme="${theme}"]`, { visible: true, timeout: 60_000 * scale });
      await page.waitForSelector(`[data-studio-gainers-row="${sym}"]`, { visible: true, timeout: 30_000 * scale });
      assert.equal(await page.$('[data-studio-gainers-mini] [data-fresh="true"]'), null, `${theme}: no highlight on load`);
      await seedAlert(sym, 1, 600_000);
      await page.waitForSelector(`[data-studio-gainers-row="${sym}"][data-fresh="true"]`, { visible: true, timeout: 25_000 * scale });
      await sleep(700);
      await shot(page, `desktop-${theme}-fresh`);
      const contrast = await freshContrast(page, sym);
      assert.equal(contrast.theme, theme);
      assert(Math.min(...contrast.cells) >= 4.5 && contrast.title >= 3, `${theme}: fresh row and title contrast ${JSON.stringify(contrast)}`);
      if (reduced) {
        const still = await page.evaluate((sym) => {
          const alpha = (c) => {
            const canvas = document.createElement('canvas');
            canvas.width = canvas.height = 1;
            const ctx = canvas.getContext('2d');
            ctx.fillStyle = c;
            ctx.fillRect(0, 0, 1, 1);
            return ctx.getImageData(0, 0, 1, 1).data[3];
          };
          const cells = [...document.querySelectorAll(`[data-studio-gainers-row="${sym}"] > *`)].map((c) => getComputedStyle(c));
          const header = document.querySelector('[data-studio-gainers-header]');
          return {
            animations: [...cells.map((c) => c.animationName), ...[...header.querySelectorAll('*')].map((e) => getComputedStyle(e).animationName)],
            running: document.querySelector('[data-studio-gainers-mini]').getAnimations({ subtree: true }).length,
            tinted: cells.every((c) => alpha(c.backgroundColor) > 0),
          };
        }, sym);
        assert(still.animations.every((name) => name === 'none') && still.running === 0, `reduced motion: no animation (${JSON.stringify(still)})`);
        assert(still.tinted, 'reduced motion: the fresh row holds a steady tint');
        await page.waitForFunction((sym) => !document.querySelector(`[data-studio-gainers-row="${sym}"][data-fresh="true"]`), { timeout: 15_000 * scale }, sym);
      }
    }
    assert.deepEqual(errors, [], `theme pageerrors: ${errors.join('; ')}`);
    await context.close();
  }

  // --- 8. Narrow screen layout (fresh localStorage -> collapsed by default, no sideways scroll) ---
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (e) => errors.push(e.message));
    await page.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
    await signIn(page, base, 'alice@example.test', { composer: LB, next: '/chat/studio?room=main' });
    await page.waitForSelector('[data-studio-gainers-mini]', { visible: true, timeout: 60_000 * scale });

    assert.equal(
      await page.$eval('[data-studio-gainers-toggle]', (b) => b.getAttribute('aria-expanded')),
      'false',
      'narrow screen starts collapsed by default',
    );
    assert.equal(await page.$('[data-studio-gainers-body]'), null, 'narrow screen body is collapsed by default');

    const narrowCollapsed = await page.evaluate(() => {
      const controls = document.querySelector('section[aria-label="Host controls"]')?.getBoundingClientRect();
      const mini = document.querySelector('[data-studio-gainers-mini]')?.getBoundingClientRect();
      return {
        belowControls: Boolean(controls && mini && mini.top >= controls.bottom - 2),
        sideways: document.documentElement.scrollWidth > window.innerWidth,
      };
    });
    assert(narrowCollapsed.belowControls, 'narrow screen places mini gainers below host controls');
    assert(!narrowCollapsed.sideways, 'no sideways scroll on narrow screen while collapsed');
    await page.$eval('[data-studio-gainers-mini]', (el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, 'narrow-collapsed');

    // Expand on narrow screen -> rows show and still zero sideways scroll.
    await page.click('[data-studio-gainers-toggle]');
    await page.waitForSelector('[data-studio-gainers-row]', { visible: true, timeout: 10_000 * scale });
    assert.equal(
      await page.$eval('[data-studio-gainers-toggle]', (b) => b.getAttribute('aria-expanded')),
      'true',
    );
    const narrowExpandedSideways = await page.evaluate(
      () => document.documentElement.scrollWidth > window.innerWidth,
    );
    assert(!narrowExpandedSideways, 'no sideways scroll on narrow screen while expanded');
    const narrowFit = await page.evaluate(() => {
      const panel = document.querySelector('[data-studio-gainers-mini]');
      const chat = document.querySelector('[data-studio-chat="main"]').getBoundingClientRect();
      const inside = [...panel.querySelectorAll('th, td, button, h2')].every((el) => {
        const r = el.getBoundingClientRect();
        return r.left >= -0.5 && r.right <= window.innerWidth + 0.5;
      });
      const toggle = panel.querySelector('[data-studio-gainers-toggle]').getBoundingClientRect();
      return { inside, tap: toggle.height, chatBelow: chat.top >= panel.getBoundingClientRect().bottom - 1, chatHeight: chat.height };
    });
    assert(narrowFit.inside, 'every cell and the toggle fit inside the narrow screen');
    assert(narrowFit.tap >= 36, `toggle is a comfortable tap target (${narrowFit.tap}px)`);
    assert(narrowFit.chatBelow && narrowFit.chatHeight >= 420, 'room chat keeps its height below the panel');
    await page.$eval('[data-studio-gainers-mini]', (el) => el.scrollIntoView({ block: 'start' }));
    await shot(page, 'narrow-expanded');
    assert.deepEqual(errors, [], `narrow pageerrors: ${errors.join('; ')}`);
    await context.close();
  }

  console.log('PASS chat-studio-gainers-mini');
} finally {
  await browser.close();
}
