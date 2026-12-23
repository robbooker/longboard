// Superstar Shorts pop-up alert (toast) browser test against its own synthetic fixture
// (localhost:3614, database 127.0.0.1:54814). Synthetic data only.
//
// Checks:
// - Admin sees no toast on initial load even when a 200%+ alert is already present.
// - A new 200%+ alert produces one toast with "Superstar Short: <TICKER>" and "Up <PCT>% at the alert";
//   clicking it opens the Superstar Shorts page in-app, and reloading the same day does not repeat it.
// - A 150% watch-tier alert produces no toast.
// - Turning off the "Superstar Shorts (a stock alert at 200% or more)" checkbox suppresses toasts
//   and pauses superstar requests, and persists across reload.
// - An ordinary member (Bob) has the same: the app in the list, the checkbox on by default, the feed
//   open to them, a quiet baseline, and one toast for a new 200%+ alert. Bob can open the Stock Club
//   room, so his pop-up does not poll: a new message in that room makes the app look by itself.
// - Booker Stock Club alerts (#665), for Bob, who can open the Stock Club room: the checkbox is there and
//   off by default; "Show me an example" shows one sample pop-up, sends nothing, and can be clicked
//   again; an alert that arrives while the checkbox is off stays quiet; with it on, a new alert of any
//   size shows one pop-up with the ticker, price and percent today, and clicking it opens that alert in
//   the Stock Club room; a 200%+ alert shows the Superstar pop-up alone. A guest has no such checkbox.
// - A public-webinar-only guest has no app entry, no checkbox, no toast, 403 from the feed and from
//   saving the choice, and the app makes zero /api/chat/superstar requests.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3614';
assert(['localhost', '127.0.0.1'].includes(new URL(base).hostname));
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54814';
assert(['localhost', '127.0.0.1'].includes(new URL(fixture).hostname));
const SCALE = Number(process.env.CHAT_TIMING_SCALE) || 1;
const sql = async (text, args = []) => {
  const r = await fetch(`${fixture}/test/sql`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ sql: text, args }),
  });
  const body = await r.text();
  assert.equal(r.status, 200, body);
  const j = JSON.parse(body);
  return j.rows ?? j;
};
const sha256 = (v) => createHash('sha256').update(v).digest('hex');
const CHECKBOX_LABEL = 'Superstar Shorts (a stock alert at 200% or more)';
const CLUB_CHECKBOX_LABEL = 'Booker Stock Club alerts';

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

const MEMBER_ALERT = makeCard({
  id: 'pick-memb-5',
  ticker: 'MEMB',
  name: 'Member Runner Corp',
  upAtAlertPct: 268.7,
  tier: 'superstar',
  alertAt: '2026-12-15T14:27:00.000Z',
});

const CLUB_ALERT = makeCard({
  id: 'pick-club-6',
  ticker: 'CLUB',
  name: 'Club Message Corp',
  upAtAlertPct: 301,
  tier: 'superstar',
  alertAt: '2026-12-15T14:28:00.000Z',
});

const QUIET_PICK = {
  ...makeCard({
    id: 'pick-quie-7',
    ticker: 'QUIE',
    name: 'Quiet Pick Corp',
    upAtAlertPct: 64,
    tier: 'other',
    alertAt: '2026-12-15T14:27:30.000Z',
  }),
  messageId: randomUUID(),
};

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

const waitForSeen = (page, id, ms = 30000) =>
  page.waitForFunction(
    (want) => {
      for (let i = 0; i < localStorage.length; i += 1) {
        const key = localStorage.key(i);
        if (key && key.startsWith('longboard-superstar-toast-seen-v1') && (localStorage.getItem(key) || '').includes(`"${want}"`)) return true;
      }
      return false;
    },
    { timeout: ms * SCALE },
    id,
  );

// The app's own bell read has landed (so the pop-up alert choices are the saved ones).
const waitForBellLoaded = (page) =>
  page.waitForFunction(() => !!document.querySelector('button[aria-label^="Chat notifications,"]'), {
    timeout: 30000 * SCALE,
  });

try {
  // 1. Admin (Alice, tested as before): baseline silent, 200%+ toast + click navigation, reload no-repeat, 150% silent, checkbox off silent.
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

  // 2. Ordinary member (Bob): the app, the checkbox (on), the feed, a quiet baseline, a toast.
  {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    await page.setViewport({ width: 1440, height: 900 });

    let feed = makeFeed([BASE_ALERT]);
    let passThrough = false;
    let bobSuperstarRequests = 0;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (!passThrough && new URL(req.url()).pathname === '/api/chat/superstar') {
        bobSuperstarRequests += 1;
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(feed) });
      } else {
        req.continue();
      }
    });

    await signIn(page, base, 'bob@example.test', { composer: 'textarea[aria-label="Message LB"]' });
    await page.waitForSelector('[role="status"][data-chat-toasts]');
    // The app is in a member's Apps list.
    await page.waitForSelector('a[data-chat-app="superstar"]', { visible: true, timeout: 30000 * SCALE });
    assert.equal(await page.$eval('a[data-chat-app="superstar"]', (a) => a.textContent.trim()), 'Superstar Shorts');
    // Baseline: the alert already there is remembered and stays quiet.
    await waitForSeen(page, BASE_ALERT.id);
    await settle(page);
    assert.equal(await toastCount(page), 0, 'A member sees no toast on initial load');

    const bobActivity = await readActivity(page);
    assert.equal(bobActivity.toastPreferences?.superstar, true, 'The pop-up is on by default for a member');
    assert.ok((bobActivity.roomMessageThrough ?? {}).club !== undefined, 'Bob can open the Stock Club room');

    // The real feed lets a member in. (The shared fixture has no alerts table, so the answer past
    // the door is "unavailable", never "not allowed".)
    passThrough = true;
    const feedStatus = await page.evaluate(async () => (await fetch('/api/chat/superstar')).status);
    passThrough = false;
    assert.ok(![401, 403].includes(feedStatus), `A member is let in to the feed (got ${feedStatus})`);

    // The checkbox is there and ticked.
    await openBell(page);
    await page.waitForFunction(
      (label) => {
        const panel = document.querySelector('section[aria-label="Chat notifications"]');
        const row = Array.from(panel?.querySelectorAll('label') || []).find((el) => el.textContent?.includes(label));
        return row?.querySelector('input[type="checkbox"]')?.checked === true;
      },
      { timeout: 20000 * SCALE },
      CHECKBOX_LABEL,
    );
    await page.click('button[aria-label="Close chat notifications"]');
    await page.waitForFunction(() => !document.querySelector('section[aria-label="Chat notifications"]'));

    // A new 200%+ alert: one toast.
    feed = makeFeed([MEMBER_ALERT, BASE_ALERT]);
    await refreshFeed(page, 'member superstar read after 200%+ alert');
    await page.waitForSelector('[data-chat-toast="superstar"]', { timeout: 30000 * SCALE });
    const toastText = await page.$eval('[data-chat-toast="superstar"]', (el) => el.textContent || '');
    assert.ok(toastText.includes('Superstar Short: MEMB'), `Unexpected member toast title: ${toastText}`);
    assert.ok(toastText.includes('Up 269% at the alert'), `Unexpected member toast line: ${toastText}`);
    assert.equal(await toastCount(page), 1, 'Expected exactly one member toast');

    // A 150% watch-tier alert: none.
    feed = makeFeed([WATCH_ALERT, MEMBER_ALERT, BASE_ALERT]);
    await refreshFeed(page, 'member superstar read after 150% alert');
    assert.equal(await toastCount(page), 1, 'A watch-tier alert adds no toast for a member');
    assert.ok(!(await seenIds(page)).includes(WATCH_ALERT.id));

    // --- Booker Stock Club alerts (#665). Bob can open the Stock Club room, so he has the checkbox, off by default.
    assert.equal(bobActivity.toastPreferences?.club, false, 'Booker Stock Club alerts start off');
    await openBell(page);
    await page.waitForFunction(
      (label) => {
        const panel = document.querySelector('section[aria-label="Chat notifications"]');
        const row = Array.from(panel?.querySelectorAll('label') || []).find((el) => el.textContent?.includes(label));
        return row?.querySelector('input[type="checkbox"]')?.checked === false;
      },
      { timeout: 20000 * SCALE },
      CLUB_CHECKBOX_LABEL,
    );

    // "Show me an example": one sample pop-up on this device, nothing sent, and it can be clicked again.
    const sent = [];
    // Anything that would save or announce the example: a change to the pop-up choices, or any
    // request at all that carries the example's words. (The app's routine background requests, such
    // as read marks and usage counts, are not the example's.)
    const noteSent = (req) => {
      const path = new URL(req.url()).pathname;
      const words = `${req.url()} ${req.postData() || ''}`.toLowerCase();
      if (words.includes('toastpreferences') || words.includes('example') || words.includes('pop-up')) {
        sent.push(`${req.method()} ${path}`);
      }
    };
    page.on('request', noteSent);
    const clickExample = () =>
      page.evaluate(() => {
        const button = document.querySelector('section[aria-label="Chat notifications"] button[data-toast-example]');
        if (!button) throw new Error('Missing the example button');
        if (button.textContent.trim() !== 'Show me an example') throw new Error(`Unexpected label: ${button.textContent}`);
        button.click();
      });
    const before = await toastCount(page);
    await clickExample();
    await page.waitForSelector('[data-chat-toast="example"]', { timeout: 20000 * SCALE });
    const exampleText = await page.$eval('[data-chat-toast="example"]', (el) => el.textContent || '');
    assert.ok(exampleText.includes('Example: this is what a pop-up looks like'), `Unexpected example: ${exampleText}`);
    assert.equal(await toastCount(page), before + 1, 'One example pop-up');
    if (process.env.EXAMPLE_TOAST_SHOT) await page.screenshot({ path: process.env.EXAMPLE_TOAST_SHOT });
    await clickExample();
    await settle(page);
    assert.equal(await page.$$eval('[data-chat-toast="example"]', (els) => els.length), 1, 'A second click shows one example, not two');
    assert.equal(await toastCount(page), before + 1, 'The example takes the place of the earlier one');
    // Clicking the example only closes it; it goes nowhere.
    const hrefBefore = page.url();
    await page.click('[data-chat-toast="example"] button:not([aria-label="Dismiss notification"])');
    await page.waitForFunction(() => !document.querySelector('[data-chat-toast="example"]'), { timeout: 5000 * SCALE });
    assert.equal(page.url(), hrefBefore, 'The example opens nothing');
    // The click on the pop-up was a click outside the bell, which closes its panel: open it again.
    await openBell(page);
    await clickExample();
    await page.waitForSelector('[data-chat-toast="example"]', { timeout: 20000 * SCALE });
    await page.click('[data-chat-toast="example"] button[aria-label="Dismiss notification"]');
    await page.waitForFunction(() => !document.querySelector('[data-chat-toast="example"]'), { timeout: 5000 * SCALE });
    page.off('request', noteSent);
    assert.deepEqual(sent, [], 'The example sends nothing to the server');
    await page.evaluate(() => document.querySelector('button[aria-label="Close chat notifications"]')?.click());
    await page.waitForFunction(() => !document.querySelector('section[aria-label="Chat notifications"]'));

    // An alert that arrives while the checkbox is off: no pop-up, and none later for it either.
    feed = makeFeed([QUIET_PICK, WATCH_ALERT, MEMBER_ALERT, BASE_ALERT]);
    await refreshFeed(page, 'member read of an alert while Stock Club alerts are off');
    assert.equal(await page.$('[data-chat-toast="club"]'), null, 'No Stock Club pop-up while the checkbox is off');

    // Tick it: saved, and nothing that was already there pops up.
    await openBell(page);
    await toggleCheckbox(page, CLUB_CHECKBOX_LABEL, true);
    assert.equal((await readActivity(page)).toastPreferences?.club, true);
    // (A pop-up still on screen can sit over the panel's close button, so press the button itself.)
    await page.evaluate(() => document.querySelector('button[aria-label="Close chat notifications"]')?.click());
    await page.waitForFunction(() => !document.querySelector('section[aria-label="Chat notifications"]'));
    await refreshFeed(page, 'member read right after turning Stock Club alerts on');
    assert.equal(await page.$('[data-chat-toast="club"]'), null, 'Turning the checkbox on must not pop up earlier alerts');

    // A new alert, posted the way the app posts one (the message and its pick in one step): one pop-up
    // with the ticker and the card's headline facts.
    const [{ r: pickPosted }] = await sql(
      `select public.post_chat_club_pick('2026-12-15','PICK','auto','#1 stock of the day: PICK (Everyday Pick Corp)',$1::jsonb) r`,
      [JSON.stringify({ ticker: 'PICK', name: 'Everyday Pick Corp', price: 3.2, changePct: 85.24 })],
    );
    assert.equal(pickPosted.posted, true, `The everyday Stock Club alert was posted: ${JSON.stringify(pickPosted)}`);
    const EVERYDAY_PICK = {
      ...makeCard({ id: 'pick-pick-8', ticker: 'PICK', name: 'Everyday Pick Corp', upAtAlertPct: 85.24, tier: 'other', alertAt: '2026-12-15T14:27:45.000Z' }),
      alertPrice: 3.2,
      messageId: pickPosted.messageId,
    };
    feed = makeFeed([EVERYDAY_PICK, QUIET_PICK, WATCH_ALERT, MEMBER_ALERT, BASE_ALERT]);
    await refreshFeed(page, 'member read of a new Stock Club alert');
    await page.waitForSelector('[data-chat-toast="club"]', { timeout: 30000 * SCALE });
    const clubToastText = await page.$eval('[data-chat-toast="club"]', (el) => el.textContent || '');
    assert.ok(clubToastText.includes('Booker Stock Club: PICK'), `Unexpected Stock Club pop-up title: ${clubToastText}`);
    assert.ok(clubToastText.includes('$3.20 · +85.2% today'), `Unexpected Stock Club pop-up line: ${clubToastText}`);
    await refreshFeed(page, 'second member read of the same Stock Club alert');
    assert.equal(await page.$$eval('[data-chat-toast="club"]', (els) => els.length), 1, 'One Stock Club pop-up for one alert');
    assert.ok(
      !(await page.$$eval('[data-chat-toast]', (els) => els.map((el) => el.textContent || '').join('|'))).includes('QUIE'),
      'The alert from while the checkbox was off never pops up',
    );
    if (process.env.CLUB_TOAST_SHOT) await page.screenshot({ path: process.env.CLUB_TOAST_SHOT });

    // Clicking it opens that alert in the Stock Club room.
    await page.click('[data-chat-toast="club"] button:not([aria-label="Dismiss notification"])');
    await page.waitForFunction(
      (id) => location.search.includes('room=club') && location.hash === `#chat-message-${id}`,
      { timeout: 20000 * SCALE },
      pickPosted.messageId,
    );
    await page.waitForSelector(`#chat-message-${pickPosted.messageId}`, { timeout: 30000 * SCALE });

    // Back in LB: the reload remembers the alert, so it does not pop up again.
    await page.goto(`${base}/chat`);
    await page.waitForSelector('textarea[aria-label="Message LB"]');
    await page.waitForSelector('[role="status"][data-chat-toasts]');
    await waitForBellLoaded(page);
    await refreshFeed(page, 'member read after coming back from the Stock Club room');
    await refreshFeed(page, 'second member read after coming back');
    assert.equal(await toastCount(page), 0, 'Nothing seen before pops up again after a reload');

    // No poll of its own: a new message in the Stock Club room is what makes the app look. Nothing
    // here asks the app to refresh; the alert must arrive through the room's message count.
    feed = makeFeed([CLUB_ALERT, WATCH_ALERT, MEMBER_ALERT, BASE_ALERT]);
    // The alert is posted the way the app posts one: the message and its pick in one step.
    const [{ r: posted }] = await sql(
      `select public.post_chat_club_pick('2026-12-15','CLUB','auto','#1 stock of the day: CLUB (Club Message Corp)',$1::jsonb) r`,
      [JSON.stringify({ ticker: 'CLUB', name: 'Club Message Corp', price: 5, changePct: 301 })],
    );
    assert.equal(posted.posted, true, `The Stock Club alert was posted: ${JSON.stringify(posted)}`);
    // The app hears of the message on the bell's next routine re-check. With a live connection that
    // comes once every 30 s, at a moment that differs per window (a random share of the cycle, so
    // windows do not all ask at once), and a re-check within 10 s of the bell's last read gets the
    // server's recent answer from before the message, so the news comes one cycle later. The wait
    // covers that worst case: a full cycle, the 10 s answer, and room to spare.
    await waitForSeen(page, CLUB_ALERT.id, 50000);
    await page.waitForFunction(
      () => [...document.querySelectorAll('[data-chat-toast="superstar"]')].some((el) => (el.textContent || '').includes('Superstar Short: CLUB')),
      { timeout: 30000 * SCALE },
    );

    // Both checkboxes are on for Bob now, and this alert is 200% or more: the Superstar pop-up alone.
    await settle(page);
    assert.equal(await page.$('[data-chat-toast="club"]'), null, 'A 200%+ alert shows one pop-up, the Superstar one');
    assert.equal(await toastCount(page), 1, 'Exactly one pop-up for the 200%+ alert');

    // Clicking a toast opens the page for a member too.
    await page.evaluate(() => {
      const toast = [...document.querySelectorAll('[data-chat-toast="superstar"]')].find((el) => (el.textContent || '').includes('CLUB'));
      toast.querySelector('button:not([aria-label="Dismiss notification"])').click();
    });
    await page.waitForFunction(
      () => location.search.includes('page=superstar') && !!document.querySelector('[data-superstar-shorts]'),
      { timeout: 20000 * SCALE },
    );
    await page.waitForSelector('[data-superstar-card="CLUB"]', { visible: true, timeout: 30000 * SCALE });

    assert.deepEqual(errors, [], 'Member flow had page errors');
    await context.close();
  }

  // 3. Public-webinar-only guest: no app, no checkbox, no feed, no requests.
  {
    // A chat session secret is 43 characters: 7 here and the 36 of a UUID.
    const guestToken = `pub770-${randomUUID()}`;
    const [{ r: guestSession }] = await sql(
      `select public.member_open_public_door_session($1, $2, 'public-webinar', 'Public webinar sign-up', $3, now() + interval '1 day') r`,
      ['casey-superstar@example.test', 'Casey Guest', sha256(guestToken)],
    );
    assert.equal(guestSession.status, 'ok');
    const [{ id: guestMemberId }] = await sql(
      `insert into longboard_chat_guests(display_name, token_hash) values('Casey Guest', $1) returning id`,
      [sha256(`guest-${guestSession.account}`)],
    );
    await sql(`insert into longboard_chat_members(id, user_id, display_name) values($1, $2, 'Casey Guest')`, [
      guestMemberId,
      guestSession.account,
    ]);

    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    const errors = [];
    page.on('pageerror', (err) => errors.push(`pageerror: ${err.message}`));
    await page.setViewport({ width: 1440, height: 900 });

    let guestSuperstarRequests = 0;
    await page.setRequestInterception(true);
    page.on('request', (req) => {
      if (new URL(req.url()).pathname === '/api/chat/superstar') guestSuperstarRequests += 1;
      req.continue();
    });

    await context.setCookie({ name: 'lb-chat-session', value: guestToken, url: base, httpOnly: true });
    await page.goto(`${base}/chat?room=public-webinar`, { waitUntil: 'domcontentloaded' });
    // The chat has drawn and is live (its settings button answers clicks), and the bell has loaded.
    await page.waitForFunction(
      () => {
        const b = [...document.querySelectorAll('button[aria-label="Chat settings"]')].find((e) => e.checkVisibility());
        return b && Object.keys(b).some((k) => k.startsWith('__reactProps$'));
      },
      { timeout: 60000 * SCALE },
    );
    await page.waitForSelector('#chat-room-navigation', { timeout: 30000 * SCALE });
    await waitForBellLoaded(page);
    assert.equal(await page.$('a[data-chat-app="superstar"]'), null, 'A guest has no Superstar Shorts in the list');

    await openBell(page);
    await page.waitForFunction(
      () => !!document.querySelector('section[aria-label="Chat notifications"]')?.textContent?.includes('A webinar going live'),
      { timeout: 20000 * SCALE },
    );
    assert.equal(await findCheckboxState(page, CHECKBOX_LABEL), null, 'A guest must not see the Superstar Shorts pop-up alert checkbox');
    assert.equal(await findCheckboxState(page, CLUB_CHECKBOX_LABEL), null, 'A guest must not see the Booker Stock Club alerts checkbox');
    const clubRefused = await page.evaluate(async () => {
      const res = await fetch('/api/chat/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'toastPreferences', club: true }),
      });
      return res.status;
    });
    assert.equal(clubRefused, 403, 'A guest cannot save the Booker Stock Club alerts choice');
    // The shared bell read tells a guest nothing about Superstar Shorts, and saving is refused.
    const guestActivity = await readActivity(page);
    assert.deepEqual(guestActivity.toastPreferences, { mentions: false, webinar: true });
    assert.ok(!JSON.stringify(guestActivity).toLowerCase().includes('superstar'), 'No superstar word in a guest bell read');
    const refused = await page.evaluate(async () => {
      const res = await fetch('/api/chat/activity', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ kind: 'toastPreferences', superstar: true }),
      });
      return res.status;
    });
    assert.equal(refused, 403, 'A guest cannot save the Superstar Shorts pop-up alert choice');
    assert.equal(guestSuperstarRequests, 0, 'The app made a /api/chat/superstar request for a guest while loading');
    const guestFeed = await page.evaluate(async () => {
      const res = await fetch('/api/chat/superstar');
      return { status: res.status, body: await res.json().catch(() => null) };
    });
    assert.equal(guestFeed.status, 403, 'A guest cannot read the Superstar Shorts feed');
    assert.deepEqual(guestFeed.body, { ok: false, error: 'members_only' });
    const apps = await page.evaluate(async () => (await (await fetch('/api/chat/quad-options')).json()).apps);
    assert.ok(Array.isArray(apps) && !apps.includes('superstar'), `A guest's apps leave Superstar Shorts out: ${JSON.stringify(apps)}`);
    guestSuperstarRequests = 0; // the feed read above was this test's own request, not the app's
    await page.evaluate(() => window.dispatchEvent(new Event('chat-superstar-refresh')));
    await settle(page);
    await new Promise((r) => setTimeout(r, 600 * SCALE));
    assert.equal(guestSuperstarRequests, 0, 'A guest app must make zero /api/chat/superstar requests');
    assert.equal(await toastCount(page), 0, 'A guest must see zero superstar toasts');
    // The page itself is not there for a guest.
    const pageStatus = await page.evaluate(async () => (await fetch('/chat/superstar')).status);
    assert.equal(pageStatus, 404, 'A guest cannot open the Superstar Shorts page');

    assert.deepEqual(errors, [], 'Guest flow had page errors');
    await context.close();
  }

  console.log(
    'PASS Superstar Shorts toasts: baseline silent; 200%+ alert shows one toast and click opens page; reload does not repeat; 150% alert silent; checkbox off silent and persists; an ordinary member has the app, the checkbox on, the feed and the toast, and a new Stock Club message makes the app look without a poll; Booker Stock Club alerts are off by default, the example pop-up shows and sends nothing, an everyday alert shows one pop-up that opens the alert in the Stock Club room, and a 200%+ alert shows the Superstar pop-up alone; a public-only guest has no app, no checkbox, no toast, 403 from the feed and makes no superstar requests.',
  );
} finally {
  await browser.close();
}
