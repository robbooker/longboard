// Superstar Shorts pop-up alert (toast) browser test against the shared synthetic fixture
// (localhost:3614, database 127.0.0.1:54814). Synthetic data only.
//
// Checks:
// - Admin sees no toast on initial load even when a 200%+ alert is already present.
// - A new 200%+ alert produces one toast with "Superstar Short: <TICKER>" and "Up <PCT>% at the alert";
//   clicking it opens the Superstar Shorts page in-app, and reloading the same day does not repeat it.
// - A 150% watch-tier alert produces no toast.
// - Turning off the "Superstar Shorts (a stock alert at 200% or more)" checkbox suppresses toasts
//   and pauses superstar requests, and persists across reload.
// - A non-admin member sees no checkbox, no toast, and makes zero /api/chat/superstar requests.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3614';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const SCALE = Number(process.env.CHAT_TIMING_SCALE) || 1;
const CHECKBOX_LABEL = 'Superstar Shorts (a stock alert at 200% or more)';

function makeCard({ id, ticker, name, upAtAlertPct, tier, alertAt }) {
  return {
    id,
    ticker,
    name,
    alertAt,
    alertPrice: 5.0,
    upAtAlertPct,
    tier,
    priceNow: 5.4,
    priceAt: '2026-12-15T14:29:30.000Z',
    changeFromAlertPct: 8.0,
    highOfDay: 6.0,
    lowOfDay: 4.8,
    stopPrice: 10.0,
    firstMissedPivotAbove: null,
    borrow: { etb: true, status: 'etb' },
    country: 'US',
  };
}

function makeFeed(cards) {
  return {
    ok: true,
    day: '2026-12-15',
    isToday: true,
    asOf: '2026-12-15T14:30:00.000Z',
    cards,
  };
}

const BASE_ALERT = makeCard({
  id: 'pick-base-1',
  ticker: 'BASE',
  name: 'Baseline Superstar Corp',
  upAtAlertPct: 245,
  tier: 'superstar',
  alertAt: '2026-12-15T14:00:00.000Z',
});

const NEW_SUPERSTAR = makeCard({
  id: 'pick-mega-2',
  ticker: 'MEGA',
  name: 'Mega Runner Inc',
  upAtAlertPct: 212.4,
  tier: 'superstar',
  alertAt: '2026-12-15T14:20:00.000Z',
});

const WATCH_ALERT = makeCard({
  id: 'pick-watc-3',
  ticker: 'WATC',
  name: 'Watch Tier Corp',
  upAtAlertPct: 150,
  tier: 'watch',
  alertAt: '2026-12-15T14:22:00.000Z',
});

const OFF_ALERT = makeCard({
  id: 'pick-offa-4',
  ticker: 'OFFA',
  name: 'Muted Runner Corp',
  upAtAlertPct: 310,
  tier: 'superstar',
  alertAt: '2026-12-15T14:25:00.000Z',
});

const browser = await puppeteer.launch({
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

async function openBell(page) {
  await page.waitForFunction(
    () => {
      if (document.querySelector('section[aria-label="Chat notifications"]')) return true;
      const b = document.querySelector('button[aria-label^="Chat notifications,"]');
      if (
        b &&
        b.getAttribute('aria-expanded') !== 'true' &&
        Object.keys(b).some((k) => k.startsWith('__reactProps$'))
      ) {
        b.click();
      }
      return false;
    },
    { polling: 300, timeout: 20000 * SCALE },
  );
}

async function findCheckboxState(page, labelText) {
  return page.evaluate((text) => {
    const panel = document.querySelector('section[aria-label="Chat notifications"]');
    const label = Array.from(panel?.querySelectorAll('label') || []).find((el) =>
      el.textContent?.includes(text),
    );
    const input = label?.querySelector('input[type="checkbox"]');
    return input ? { checked: input.checked, disabled: input.disabled } : null;
  }, labelText);
}

async function toggleCheckbox(page, labelText, expected) {
  await Promise.all([
    page.waitForResponse(
      (res) => res.url().endsWith('/api/chat/activity') && res.request().method() === 'POST',
    ),
    page.evaluate((text) => {
      const panel = document.querySelector('section[aria-label="Chat notifications"]');
      const label = Array.from(panel?.querySelectorAll('label') || []).find((el) =>
        el.textContent?.includes(text),
      );
      const input = label?.querySelector('input[type="checkbox"]');
      if (!input) throw new Error(`Missing checkbox: ${text}`);
      input.click();
    }, labelText),
  ]);
  await page.waitForFunction(
    (text, want) => {
      const panel = document.querySelector('section[aria-label="Chat notifications"]');
      const label = Array.from(panel?.querySelectorAll('label') || []).find((el) =>
        el.textContent?.includes(text),
      );
      const input = label?.querySelector('input[type="checkbox"]');
      return !!input && !input.disabled && input.checked === want;
    },
    { timeout: 20000 * SCALE },
    labelText,
    expected,
  );
}

async function readActivity(page) {
  return page.evaluate(async () => (await fetch('/api/chat/activity?why=test')).json());
}

const toastCount = (page) =>
  page.evaluate(() => document.querySelectorAll('[data-chat-toast]').length);

const isSuperstarFeed = (res) => new URL(res.url()).pathname === '/api/chat/superstar';

// Ask the app for the feed now and wait until the page has taken the answer in: the response has
// arrived and the page has had two frames to work through it. A slow machine only makes this
// longer, never wrong, so "no toast" checks after it are about a feed the app has really read.
async function refreshFeed(page, label) {
  const answered = page.waitForResponse(isSuperstarFeed, { timeout: 30000 * SCALE }).catch(() => {
    throw new Error(`Timed out waiting for ${label}`);
  });
  await page.evaluate(() => window.dispatchEvent(new Event('chat-superstar-refresh')));
  await answered;
  await settle(page);
}

const settle = (page) =>
  page.evaluate(
    () => new Promise((done) => requestAnimationFrame(() => requestAnimationFrame(() => setTimeout(done, 100)))),
  );

// The ids the app remembers as already seen today (kept in the browser, per account).
const seenIds = (page) =>
  page.evaluate(() => {
    const out = [];
    for (let i = 0; i < localStorage.length; i += 1) {
      const key = localStorage.key(i);
      if (!key || !key.startsWith('longboard-superstar-toast-seen-v1')) continue;
      try {
        out.push(...(JSON.parse(localStorage.getItem(key) || '{}').seenIds || []));
      } catch {}
    }
    return out;
  });

const waitForSeen = (page, id) =>
  page.waitForFunction(
    (want) => {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && key.startsWith('longboard-superstar-toast-seen-v1') && (localStorage.getItem(key) || '').includes(`"${want}"`)) return true;
      }
      return false;
    },
    { timeout: 30000 * SCALE },
    id,
  );

// The app's own bell read has landed (so the pop-up alert choices are the saved ones).
const waitForBellLoaded = (page) =>
  page.waitForFunction(() => !!document.querySelector('button[aria-label^="Chat notifications,"]'), {
    timeout: 30000 * SCALE,
  });

try {
  // 1. Admin (Alice): baseline silent, 200%+ toast + click navigation, reload no-repeat, 150% silent, checkbox off silent.
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    await page.setViewport({ width: 1440, height: 900 });

    let feed = makeFeed([BASE_ALERT]);
    let superstarRequests = 0;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/superstar') {
        superstarRequests += 1;
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify(feed),
        });
      } else {
        req.continue();
      }
    });

    // Optional: SUPERSTAR_TOAST_SHOT=<file.png> saves a picture of the toast in the dark theme (not used on CI).
    if (process.env.SUPERSTAR_TOAST_SHOT) {
      await context.setCookie({ name: 'longboard-chat-theme', value: 'dark', domain: 'localhost', path: '/' });
      await page.evaluateOnNewDocument(() => localStorage.setItem('longboard-public-chat-theme-v1', 'dark'));
    }
    await signIn(page, base, 'alice@example.test', { composer: 'textarea[aria-label="Message LB"]' });
    await page.waitForSelector('[role="status"][data-chat-toasts]');
    // The first read of the feed is the baseline: wait until the app has remembered the alert that
    // was already there, then check it stayed quiet.
    await waitForSeen(page, BASE_ALERT.id);
    await settle(page);

    assert.equal((await readActivity(page)).toastPreferences?.superstar, true, 'Default superstar toast preference is ON');
    assert.equal(await toastCount(page), 0, 'Admin sees no toast on initial load');

    // Insert a new 200%+ superstar alert -> exactly one toast with ticker and whole-number percent.
    feed = makeFeed([NEW_SUPERSTAR, BASE_ALERT]);
    await refreshFeed(page, 'superstar poll after 200%+ alert');
    await page.waitForSelector('[data-chat-toast="superstar"]', { timeout: 30000 * SCALE });

    const toastText = await page.$eval('[data-chat-toast="superstar"]', (el) => el.textContent || '');
    assert.ok(toastText.includes('Superstar Short: MEGA'), `Unexpected toast title: ${toastText}`);
    assert.ok(toastText.includes('Up 212% at the alert'), `Unexpected toast line: ${toastText}`);
    assert.equal(await toastCount(page), 1, 'Expected exactly one superstar toast');
    // A second read of the same feed must not add a second toast for the same alert.
    await refreshFeed(page, 'second superstar poll with the same alert');
    assert.equal(await toastCount(page), 1, 'The same alert must not toast twice');
    if (process.env.SUPERSTAR_TOAST_SHOT) await page.screenshot({ path: process.env.SUPERSTAR_TOAST_SHOT });

    // Clicking the toast opens the Superstar Shorts page in-app and dismisses the toast.
    await page.click('[data-chat-toast="superstar"] button:not([aria-label="Dismiss notification"])');
    await page.waitForFunction(
      () => location.search.includes('page=superstar') && !!document.querySelector('[data-superstar-shorts]'),
      { timeout: 20000 * SCALE },
    );
    assert.equal(await toastCount(page), 0, 'Clicking the toast dismisses it');

    // Reloading on the same day never repeats the already-seen alert.
    await page.goto(`${base}/chat`);
    await page.waitForSelector('textarea[aria-label="Message LB"]');
    await page.waitForSelector('[role="status"][data-chat-toasts]');
    await waitForBellLoaded(page);
    assert.ok((await seenIds(page)).includes(NEW_SUPERSTAR.id), 'The toasted alert is remembered across the reload');
    // Two reads after the reload (the baseline, then one more): neither may bring it back.
    await refreshFeed(page, 'superstar poll after reload');
    await refreshFeed(page, 'second superstar poll after reload');
    assert.equal(await toastCount(page), 0, 'Seen superstar alert must not repeat after reload on the same day');

    // A 150% watch-tier alert produces no toast.
    feed = makeFeed([WATCH_ALERT, NEW_SUPERSTAR, BASE_ALERT]);
    await refreshFeed(page, 'superstar poll after 150% alert');
    assert.equal(await toastCount(page), 0, '150% watch-tier alert must not trigger a toast');
    assert.ok(!(await seenIds(page)).includes(WATCH_ALERT.id), 'A watch-tier alert is never counted as a Superstar Short');

    // Turn the Superstar Shorts checkbox OFF -> no toast and no polling, persists across reload.
    await openBell(page);
    assert.equal((await findCheckboxState(page, CHECKBOX_LABEL))?.checked, true);
    await toggleCheckbox(page, CHECKBOX_LABEL, false);
    assert.equal((await readActivity(page)).toastPreferences?.superstar, false);
    await page.click('button[aria-label="Close chat notifications"]');
    await page.waitForFunction(() => !document.querySelector('section[aria-label="Chat notifications"]'));

    feed = makeFeed([OFF_ALERT, WATCH_ALERT, NEW_SUPERSTAR, BASE_ALERT]);
    const countWhileOff = superstarRequests;
    await page.evaluate(() => window.dispatchEvent(new Event('chat-superstar-refresh')));
    await settle(page);
    await new Promise((r) => setTimeout(r, 600 * SCALE));
    assert.equal(superstarRequests, countWhileOff, 'Superstar poll stops while checkbox is off');
    assert.equal(await toastCount(page), 0, 'No toast when superstar checkbox is off');

    // Checkbox state persists across reload and does not poll while off.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.waitForSelector('textarea[aria-label="Message LB"]');
    await openBell(page);
    await page.waitForFunction(
      (label) => {
        const panel = document.querySelector('section[aria-label="Chat notifications"]');
        const row = Array.from(panel?.querySelectorAll('label') || []).find((el) =>
          el.textContent?.includes(label),
        );
        return row?.querySelector('input[type="checkbox"]')?.checked === false;
      },
      { timeout: 20000 * SCALE },
      CHECKBOX_LABEL,
    );
    assert.equal(superstarRequests, countWhileOff, 'Reloading with checkbox off makes no superstar requests');

    assert.deepEqual(errors, [], 'Admin flow had page errors');
    await context.close();
  }

  // 2. Non-admin (Bob): no checkbox, no toast, and zero requests to /api/chat/superstar.
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    await page.setViewport({ width: 1440, height: 900 });

    let bobSuperstarRequests = 0;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/superstar') {
        bobSuperstarRequests += 1;
      }
      req.continue();
    });

    await signIn(page, base, 'bob@example.test', { composer: 'textarea[aria-label="Message LB"]' });
    await page.waitForSelector('[role="status"][data-chat-toasts]');
    await openBell(page);
    // The other pop-up alert boxes are there (the panel has drawn), the Superstar one is not.
    await page.waitForFunction(
      () => !!document.querySelector('section[aria-label="Chat notifications"]')?.textContent?.includes('A webinar going live'),
      { timeout: 20000 * SCALE },
    );
    assert.equal(
      await findCheckboxState(page, CHECKBOX_LABEL),
      null,
      'Non-admin must not see the Superstar Shorts pop-up alert checkbox',
    );
    // The shared bell read tells a member nothing about Superstar Shorts, and saving is refused.
    const bobActivity = await readActivity(page);
    assert.deepEqual(bobActivity.toastPreferences, { mentions: false, webinar: true });
    assert.ok(!JSON.stringify(bobActivity).toLowerCase().includes('superstar'), 'No superstar word in a member bell read');
    const refused = await page.evaluate(async () => {
      const res = await fetch('/api/chat/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'toastPreferences', superstar: true }),
      });
      return res.status;
    });
    assert.equal(refused, 403, 'A member cannot save the Superstar Shorts pop-up alert choice');
    assert.equal(bobSuperstarRequests, 0, 'Non-admin app made a /api/chat/superstar request while loading');
    const feedStatus = await page.evaluate(async () => (await fetch('/api/chat/superstar')).status);
    assert.equal(feedStatus, 403, 'A member cannot read the Superstar Shorts feed');
    bobSuperstarRequests = 0; // the line above was this test's own request, not the app's
    await page.evaluate(() => window.dispatchEvent(new Event('chat-superstar-refresh')));
    await settle(page);
    await new Promise((r) => setTimeout(r, 600 * SCALE));
    assert.equal(bobSuperstarRequests, 0, 'Non-admin must make zero /api/chat/superstar requests');
    assert.equal(await toastCount(page), 0, 'Non-admin must see zero superstar toasts');

    assert.deepEqual(errors, [], 'Non-admin flow had page errors');
    await context.close();
  }

  console.log(
    'PASS Superstar Shorts toasts: baseline silent; 200%+ alert shows one toast and click opens page; reload does not repeat; 150% alert silent; checkbox off silent and persists; non-admin sees no checkbox, no toast, and makes no superstar requests.',
  );
} finally {
  await browser.close();
}
