// Your Bot page (/chat/your-bot) and Profile settings row browser test against the shared fixture
// (localhost:3767, database 127.0.0.1:54967). Synthetic accounts only.
//
// Modes:
// - --mode=on  (with BRING_AI_AUDIENCE=members): Profile settings row opens /chat/your-bot,
//   connect flow with a faked /api/ai/settings answer (1 -> 2a -> 2b -> 2c -> 7), Copy button,
//   rapid room switches + failure rollback, Pause / Resume, adminPaused, Disconnect confirmation
//   (Escape returns focus, Disconnect returns to 1), and 403 ineligible state (8).
// - --mode=off (BRING_AI_AUDIENCE unset): /chat/your-bot is 404 not found, and Profile settings
//   has no Your Bot row.
//
// CHAT_SHOT_DIR=<dir> in --mode=on also saves real screenshots into <dir>/.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'on';
const base = process.env.CHAT_TEST_URL || 'http://localhost:3767';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54967';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });

const aliceEmail = 'alice@example.test';
const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const desktop = { width: 1280, height: 800, isMobile: false, hasTouch: false };
const phone = { width: 390, height: 844, isMobile: true, hasTouch: true };
const narrow = { width: 360, height: 844, isMobile: true, hasTouch: true };

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const errors = [];

const openPage = async (viewport = phone) => {
  const ctx = await browser.createBrowserContext();
  const p = await ctx.newPage();
  p.setDefaultTimeout(60000);
  p.on('pageerror', (e) => errors.push(e.message));
  await p.setViewport(viewport);
  return p;
};

const clickButton = (p, text) =>
  p.evaluate((t) => {
    const b = [...document.querySelectorAll('button')].find((el) => el.textContent.trim() === t && !el.disabled && el.checkVisibility());
    if (!b) throw new Error('Button not found: ' + t);
    b.click();
  }, text);

const waitScreen = (p, name) =>
  p.waitForFunction((n) => document.querySelector('[data-your-ai-screen]')?.getAttribute('data-your-ai-screen') === n, {}, name);

try {
  console.log('Browser', await browser.version(), 'mode=' + mode);

  // Signed out check: when off, /chat/your-bot is 404; when on, it redirects to /chat/login.
  {
    const r = await fetch(base + '/chat/your-bot', { redirect: 'manual' });
    if (mode === 'off') {
      assert.equal(r.status, 404, 'signed out when off is 404');
    } else {
      assert.equal(r.status, 307, 'signed out redirected');
      assert.equal(new URL(r.headers.get('location'), base).pathname, '/chat/login');
    }
  }

  const p = await openPage(desktop);
  await signIn(p, base, aliceEmail, { next: '/chat?room=social', composer: 'textarea[aria-label="Message Social"]' });

const openProfile = (p) =>
  p.waitForFunction(
    () => {
      if (document.querySelector('dialog[open]')) return true;
      window.dispatchEvent(new CustomEvent('chat-open-profile-settings'));
      return false;
    },
    { timeout: 30000, polling: 500 },
  );

  if (mode === 'off') {
    // Profile settings has NO Your Bot row when feature is off.
    await openProfile(p);
    const hasRow = await p.$('[data-profile-your-ai]');
    assert.equal(hasRow, null, 'no Profile settings row when BRING_AI_AUDIENCE is off');

    // /chat/your-bot returns 404 when feature is off.
    const res = await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    assert.equal(res.status(), 404, '/chat/your-bot is 404 when off');
    console.log('PASS chat-your-ai:off');
  } else {
    // 1. Profile settings shows "Your Bot" row and opens /chat/your-bot.
    await openProfile(p);
    await p.waitForSelector('[data-profile-your-ai]', { visible: true });
    const rowHref = await p.$eval('[data-profile-your-ai]', (el) => el.getAttribute('href'));
    assert.equal(rowHref, '/chat/your-bot');
    if (shots) {
      await pause(150);
      await p.screenshot({ path: `${shots}/11-profile-settings-row.png` });
    }

    // 2. Intercept /api/ai/settings with a controlled fake state to test all transitions reliably.
    let state = {
      name: null,
      owner: 'Dana',
      rooms: ['social', 'main', 'shortscout', 'gainers', 'club'],
      disabledRooms: ['shortscout'],
      paused: false,
      adminPaused: false,
      connected: false,
      connectedApp: 'Grok Bot',
      lapsed: false,
      lastSeen: new Date(Date.now() - 4 * 60 * 1000).toISOString(),
    };
    let pair = null;
    const conversations = [];
    let statusPolls = 0;
    let holdWaiting = false;
    let failNextRoomSave = false;
    let failNextWakeRemove = false;
    let return403 = null;
    let return401 = false;
    let failLoad = false;
    const roomRequests = [];

    await p.setRequestInterception(true);
    const onRequest = (req) => {
      const url = new URL(req.url());
      if (pair && ['/api/ai/settings', '/api/ai/chat'].includes(url.pathname) && req.method() === 'POST') {
        const body = JSON.parse(req.postData());
        const bot = pair.find(b => b.botId === body.botId) ?? pair[0];
        if (url.pathname === '/api/ai/chat') {
          conversations.push(body.botId);
          const messages = body.list && !body.list.after ? [{
            id: bot.botId, author: 'owner', seq: 1, text: 'Only for ' + bot.name, createdAt: new Date().toISOString(),
          }] : [];
          return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({
            messages, open: true, waiting: true, timedOut: false, unread: 0, wake: null,
          }) });
        }
        return req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ ...bot, bots: pair }) });
      }
      if (url.pathname === '/api/ai/settings' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (return401) {
          req.respond({
            status: 401,
            contentType: 'application/json',
            body: JSON.stringify({ error: 'You are signed out. Sign in to chat again, then come back here.' }),
          });
          return;
        }
        if (return403) {
          req.respond({ status: 403, contentType: 'application/json', body: JSON.stringify(return403) });
          return;
        }
        if (failLoad) {
          req.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Please try again in a moment.' }) });
          return;
        }
        if (body.status) {
          statusPolls += 1;
          if (state.name && !state.connected && !holdWaiting && statusPolls >= 2) {
            state = { ...state, connected: true };
          }
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
        if (typeof body.name === 'string') {
          state = { ...state, name: body.name };
          statusPolls = 0;
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
        if (body.wakeRemove) {
          if (failNextWakeRemove) {
            failNextWakeRemove = false;
            req.respond({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'Could not remove wake-up address.' }),
            });
            return;
          }
          state = { ...state, wake: null };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
        if (body.rooms && typeof body.rooms === 'object') {
          roomRequests.push({ ...body.rooms });
          if (failNextRoomSave) {
            failNextRoomSave = false;
            req.respond({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'Could not save room setting.' }),
            });
            return;
          }
          const next = new Set(state.disabledRooms);
          for (const [slug, on] of Object.entries(body.rooms)) {
            if (on) next.delete(slug);
            else next.add(slug);
          }
          state = { ...state, disabledRooms: [...next] };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
        if (Array.isArray(body.disabledRooms)) {
          roomRequests.push([...body.disabledRooms]);
          if (failNextRoomSave) {
            failNextRoomSave = false;
            req.respond({
              status: 500,
              contentType: 'application/json',
              body: JSON.stringify({ error: 'Could not save room setting.' }),
            });
            return;
          }
          state = { ...state, disabledRooms: [...body.disabledRooms] };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
        if (typeof body.paused === 'boolean') {
          state = { ...state, paused: body.paused };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
        if (body.disconnect === true) {
          // Like the server: the name, the pause and the last visit stay.
          state = { ...state, connected: false, connectedApp: null };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(state) });
          return;
        }
      }
      req.continue();
    };
    p.on('request', onRequest);

    await p.setViewport(phone);
    // Force light theme for phone shots.
    await p.evaluate(async () => {
      localStorage.setItem('longboard-public-chat-theme-v1', 'light');
      await fetch('/api/chat/theme', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ theme: 'light', palette: null }),
      });
    });

    await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'intro');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on 1');
    if (shots) await p.screenshot({ path: `${shots}/1-intro-phone.png` });

    // 1 -> 2a
    await clickButton(p, 'Connect your bot');
    await waitScreen(p, 'name');
    const addr = await p.$eval('[data-your-ai-address]', (el) => el.textContent.trim());
    assert.equal(addr, 'https://chat.robbooker.com/api/ai/mcp');
    await p.type('input[type="text"]', 'Robin');
    if (shots) await p.screenshot({ path: `${shots}/2a-name-phone.png` });

    // Copy button works (clipboard or fallback selection)
    await clickButton(p, 'Copy');
    await pause(150);

    await p.browserContext().overridePermissions(base, ['clipboard-read', 'clipboard-write', 'clipboard-sanitized-write']);

    const setTheme = async (theme) => {
      await p.evaluate(async (t) => {
        localStorage.setItem('longboard-public-chat-theme-v1', t);
        await fetch('/api/chat/theme', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: t, palette: null }),
        });
      }, theme);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForFunction((t) => document.querySelector('[data-your-ai-screen]')?.getAttribute('data-theme') === t, {}, theme);
      await pause(120);
    };

    // 2a -> 2b
    holdWaiting = true;
    await clickButton(p, 'Continue');
    await waitScreen(p, 'waiting');
    const switchState = () =>
      p.$$eval('[data-bot-app-switch] button', (els) =>
        els.map((el) => ({ label: el.textContent.trim(), pressed: el.getAttribute('aria-pressed') })),
      );
    assert.deepEqual(
      await switchState(),
      [
        { label: 'Grok Bot', pressed: 'true' },
        { label: 'Muse', pressed: 'false' },
      ],
      'setup switch puts Grok Bot first and chosen at start',
    );
    assert.match(
      await p.$eval('[data-grok-bot-connect]', (el) => el.innerText),
      /Connect apps[\s\S]*Add a custom connector[\s\S]*Remote HTTPS[\s\S]*Add plugin[\s\S]*Allow/,
      'the clicks in Grok Bot, in order',
    );
    assert.equal(await p.$('[data-muse-connect]'), null, 'Muse steps hidden while Grok Bot is chosen');
    if (shots) await p.screenshot({ path: `${shots}/2b-waiting-phone.png` });

    // Switch to Muse on setup page and test both copy boxes
    await clickButton(p, 'Muse');
    await p.waitForSelector('[data-muse-connect]');
    assert.deepEqual(await switchState(), [
      { label: 'Grok Bot', pressed: 'false' },
      { label: 'Muse', pressed: 'true' },
    ]);
    assert.equal(await p.$('[data-grok-bot-connect]'), null, 'Grok Bot steps hidden while Muse is chosen');
    const expectedMuseConnect =
      'Add a custom connector called Booker App. It is a remote MCP server at https://chat.robbooker.com/api/ai/mcp. It uses OAuth sign-in.';
    const expectedMuseSchedule =
      'Every 15 minutes, use the Booker App connector and read my_messages. If there is nothing new, do nothing and do not tell me. If there is a message, do what I asked there, then answer me once with send_to_owner.';
    const museCardText = await p.$eval('[data-muse-connect]', (el) => el.innerText);
    assert.ok(museCardText.includes(expectedMuseConnect), 'Muse step 1 message shown with page address');
    assert.ok(museCardText.includes('Muse opens the Booker App sign-in. Sign in and choose Allow.'), 'Muse step 2 shown');
    assert.ok(museCardText.includes(expectedMuseSchedule), 'Muse step 3 schedule message shown');
    assert.ok(
      museCardText.includes('Muse checks on its own schedule, so an answer can take up to 15 minutes. Each check uses your own Muse plan.'),
      'Muse muted schedule note shown',
    );
    await p.click('[data-copy-message="muse-connect"] button');
    await p.waitForFunction(() =>
      document.querySelector('[data-copy-message="muse-connect"]')?.nextElementSibling?.textContent?.includes('Copied.'),
    );
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), expectedMuseConnect, 'first Muse copy box copies exact message');
    await p.click('[data-copy-message="muse-schedule"] button');
    await p.waitForFunction(() =>
      document.querySelector('[data-copy-message="muse-schedule"]')?.nextElementSibling?.textContent?.includes('Copied.'),
    );
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), expectedMuseSchedule, 'second Muse copy box copies exact message');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse setup at 390px');
    if (shots) await p.screenshot({ path: `${shots}/muse-setup-light-390.png`, fullPage: true });

    await p.setViewport(desktop);
    await waitScreen(p, 'waiting');
    await clickButton(p, 'Muse');
    await p.waitForSelector('[data-muse-connect]');
    await pause(120);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse setup at 1280px');
    if (shots) await p.screenshot({ path: `${shots}/muse-setup-light-1280.png`, fullPage: true });

    await setTheme('dark');
    await waitScreen(p, 'waiting');
    await clickButton(p, 'Muse');
    await p.waitForSelector('[data-muse-connect]');
    if (shots) await p.screenshot({ path: `${shots}/muse-setup-dark-1280.png`, fullPage: true });

    await p.setViewport(phone);
    await waitScreen(p, 'waiting');
    await clickButton(p, 'Muse');
    await p.waitForSelector('[data-muse-connect]');
    await pause(120);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse setup dark 390px');
    if (shots) await p.screenshot({ path: `${shots}/muse-setup-dark-390.png`, fullPage: true });

    // Switch back to Grok Bot works too
    await clickButton(p, 'Grok Bot');
    await p.waitForSelector('[data-grok-bot-connect]');
    assert.equal(await p.$('[data-muse-connect]'), null);

    // Restore light theme before continuing to connected screen
    await setTheme('light');
    await waitScreen(p, 'waiting');
    // A Muse that signed in: the setup steps are gone, so its last one is on the Connected screen
    state = { ...state, connectedApp: 'Muse (agent.meta.ai)' };
    holdWaiting = false;

    // 2b polls every 4s and advances to 2c automatically when connected turns true
    await waitScreen(p, 'connected');
    const museConnected = await p.$eval('[data-muse-wake]', (el) => el.innerText);
    assert.ok(museConnected.includes('One more step') && museConnected.includes(expectedMuseSchedule), 'Muse: the schedule message is on the Connected screen');
    await p.click('[data-muse-wake] [data-copy-message="muse-schedule"] button');
    await p.waitForFunction(() => document.querySelector('[data-muse-wake] [data-copy-message="muse-schedule"]')?.nextElementSibling?.textContent?.includes('Copied.'));
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), expectedMuseSchedule);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse connected at 390px');
    if (shots) await p.screenshot({ path: `${shots}/2c-muse-connected-phone.png`, fullPage: true });

    // The same for Grok Bot: no Muse step
    state = { ...state, connected: false, connectedApp: 'Grok Bot' };
    await p.evaluate((key) => sessionStorage.setItem(key, String(Date.now())), 'your-ai-waiting');
    statusPolls = 0;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'connected');
    assert.equal(await p.$('[data-muse-wake]'), null, 'Grok Bot: no Muse step on the Connected screen');

    // Signed in while the page was away (phones reload it): still the Connected screen, once. A link to the
    // wake-up steps opens those instead.
    await p.evaluate((key) => sessionStorage.setItem(key, String(Date.now())), 'your-ai-waiting');
    await p.goto(base + '/chat/your-bot?wake=1', { waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    await p.waitForSelector('[data-your-ai-wake]');
    await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    await p.evaluate((key) => sessionStorage.setItem(key, String(Date.now())), 'your-ai-waiting');
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'connected');
    if (shots) await p.screenshot({ path: `${shots}/2c-connected-phone.png` });

    // 2c -> 7
    await clickButton(p, 'Done');
    await waitScreen(p, 'settings');
    assert.ok((await p.evaluate(() => document.body.innerText)).includes('Booker Stock Club'), 'real room name shown');
    if (shots) await p.screenshot({ path: `${shots}/7-settings-phone.png` });

    // Wake-up section: Grok Bot gets Grok Bot steps and wake-up fields, NOT Muse section
    await clickButton(p, 'Set up wake-up');
    await p.waitForSelector('[data-your-ai-wake]');
    assert.ok(await p.$('[data-grok-bot-wake]'), 'Grok Bot wake steps shown for Grok Bot');
    assert.ok(await p.$('input[name="wake-address"]'), 'wake-up address field shown for Grok Bot');
    assert.ok(await p.$('input[name="wake-key"]'), 'wake-up key field shown for Grok Bot');
    assert.equal(await p.$('[data-muse-wake]'), null, 'Muse wake section not shown for Grok Bot');
    await clickButton(p, 'Back to Your Bot');
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-wake]'));

    // Wake-up section for a Muse connection: shows step 3 schedule message instead of wake-up fields
    state = { ...state, connectedApp: 'Muse (agent.meta.ai)' };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    const museSettingsText = await p.evaluate(() => document.body.innerText);
    assert.ok(museSettingsText.includes('Connected with Muse'), 'Muse name formatted cleanly');
    assert.ok(!museSettingsText.includes('agent.meta.ai'), 'Muse own host hidden from connectedApp label');
    assert.doesNotMatch(await p.evaluate(() => document.body.innerText), /wake-up address/i);
    await clickButton(p, 'How Muse checks in');
    await p.waitForSelector('[data-muse-wake]');
    assert.equal(await p.$eval('h1', el => el.textContent), 'How Muse checks in');
    assert.equal(await p.$('[data-grok-bot-wake]'), null, 'Grok Bot wake steps hidden for Muse');
    assert.equal(await p.$('input[name="wake-address"]'), null, 'wake-up address field hidden for Muse');
    assert.equal(await p.$('input[name="wake-key"]'), null, 'wake-up key field hidden for Muse');
    await p.click('[data-muse-wake] [data-copy-message="muse-schedule"] button');
    await p.waitForFunction(() =>
      document.querySelector('[data-muse-wake] [data-copy-message="muse-schedule"]')?.nextElementSibling?.textContent?.includes('Copied.'),
    );
    assert.equal(await p.evaluate(() => navigator.clipboard.readText()), expectedMuseSchedule, 'Muse wake copy box copies schedule message');
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse wake at 390px');
    if (shots) await p.screenshot({ path: `${shots}/muse-wake-light-390.png`, fullPage: true });

    await p.setViewport(desktop);
    await waitScreen(p, 'settings');
    assert.doesNotMatch(await p.evaluate(() => document.body.innerText), /wake-up address/i);
    await clickButton(p, 'How Muse checks in');
    await p.waitForSelector('[data-muse-wake]');
    assert.equal(await p.$eval('h1', el => el.textContent), 'How Muse checks in');
    await pause(120);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse wake at 1280px');
    if (shots) await p.screenshot({ path: `${shots}/muse-wake-light-1280.png`, fullPage: true });

    await setTheme('dark');
    await waitScreen(p, 'settings');
    assert.doesNotMatch(await p.evaluate(() => document.body.innerText), /wake-up address/i);
    await clickButton(p, 'How Muse checks in');
    await p.waitForSelector('[data-muse-wake]');
    assert.equal(await p.$eval('h1', el => el.textContent), 'How Muse checks in');
    if (shots) await p.screenshot({ path: `${shots}/muse-wake-dark-1280.png`, fullPage: true });

    await p.setViewport(phone);
    await waitScreen(p, 'settings');
    assert.doesNotMatch(await p.evaluate(() => document.body.innerText), /wake-up address/i);
    await clickButton(p, 'How Muse checks in');
    await p.waitForSelector('[data-muse-wake]');
    assert.equal(await p.$eval('h1', el => el.textContent), 'How Muse checks in');
    await pause(120);
    assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on Muse wake dark 390px');
    if (shots) await p.screenshot({ path: `${shots}/muse-wake-dark-390.png`, fullPage: true });

    await clickButton(p, 'Back to Your Bot');
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-wake]'));
    state = { ...state, connectedApp: 'Grok Bot' };
    await setTheme('light');
    await waitScreen(p, 'settings');

    // Room switch: toggle Social off, then verify rollback on error
    const socialCheckedBefore = await p.$eval('[data-room-switch="social"]', (el) => el.getAttribute('aria-checked'));
    assert.equal(socialCheckedBefore, 'true');
    await p.click('[data-room-switch="social"]');
    await p.waitForFunction(() => document.querySelector('[data-room-switch="social"]')?.getAttribute('aria-checked') === 'false');
    await pause(200);
    assert.deepEqual(roomRequests.at(-1), { social: false }, 'rooms patch saved social: false');

    // Failure reverts switch with error message
    failNextRoomSave = true;
    await p.click('[data-room-switch="main"]');
    await p.waitForFunction(() => document.body.innerText.includes('Could not save room setting.'));
    const mainReverted = await p.$eval('[data-room-switch="main"]', (el) => el.getAttribute('aria-checked'));
    assert.equal(mainReverted, 'true', 'failed switch reverted');

    // Reset social back on for clean shots
    await p.click('[data-room-switch="social"]');
    await pause(200);

    // Desktop 1280 x 800 shot of 7
    if (shots) {
      await p.setViewport(desktop);
      await pause(150);
      await p.screenshot({ path: `${shots}/7-settings-desktop.png` });

      // Dark theme shot of 7 on phone
      await p.setViewport(phone);
      await p.evaluate(async () => {
        localStorage.setItem('longboard-public-chat-theme-v1', 'dark');
        await fetch('/api/chat/theme', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: 'dark', palette: null }),
        });
      });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitScreen(p, 'settings');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-screen]')?.getAttribute('data-theme') === 'dark');
      await pause(150);
      await p.screenshot({ path: `${shots}/7-settings-dark-phone.png` });

      // Largest text size (1.4x) on 360px phone
      await p.setViewport(narrow);
      await p.evaluate(async () => {
        localStorage.setItem('longboard-public-chat-theme-v1', 'light');
        await fetch('/api/chat/theme', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ theme: 'light', palette: null }),
        });
      });
      await p.reload({ waitUntil: 'domcontentloaded' });
      await waitScreen(p, 'settings');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-screen]')?.getAttribute('data-theme') === 'light');
      await p.evaluate(() => document.documentElement.style.setProperty('--chat-text-scale', '1.4'));
      await pause(150);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll at 1.4x on 360px');
      await p.screenshot({ path: `${shots}/7-settings-largest-360.png` });
      await p.evaluate(() => document.documentElement.style.removeProperty('--chat-text-scale'));
      await p.setViewport(phone);
    }

    // 7 -> 7b (Pause -> Resume)
    await clickButton(p, 'Pause');
    await p.waitForFunction(() => document.body.innerText.includes('Paused') && document.body.innerText.includes('Resume'));
    if (shots) await p.screenshot({ path: `${shots}/7b-paused-phone.png` });
    await clickButton(p, 'Resume');
    await p.waitForFunction(() => document.body.innerText.includes('Active') && document.body.innerText.includes('Pause'));

    // 7 -> 7c (Disconnect confirmation + Escape returns focus)
    await clickButton(p, 'Disconnect');
    await p.waitForSelector('[data-your-ai-confirm]');
    if (shots) await p.screenshot({ path: `${shots}/7c-confirm-phone.png` });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-confirm]'));
    const focusedText = await p.evaluate(() => document.activeElement?.textContent?.trim());
    assert.equal(focusedText, 'Disconnect', 'Escape returns focus to Disconnect button');

    // Confirm disconnect while paused -> back to 1, and connecting anew ends the pause
    await clickButton(p, 'Pause');
    await p.waitForFunction(() => document.body.innerText.includes('Resume'));
    await clickButton(p, 'Disconnect');
    await p.waitForSelector('[data-your-ai-confirm]');
    await p.evaluate(() => {
      const btn = [...document.querySelectorAll('[data-your-ai-confirm] button')].find((b) => b.textContent.trim() === 'Disconnect');
      btn.click();
    });
    await waitScreen(p, 'intro');
    await clickButton(p, 'Connect your bot');
    await waitScreen(p, 'name');
    assert.equal(await p.$eval('input[type="text"]', (el) => el.value), 'Robin', 'the earlier name is filled in');
    assert.equal(state.paused, true, 'still paused after the disconnect');
    await clickButton(p, 'Continue');
    await waitScreen(p, 'waiting');
    assert.equal(state.paused, false, 'connecting anew ends the pause');

    // Paused with nothing connected: Resume is there, and leads back to 1
    state = { ...state, connected: false, connectedApp: null, paused: true };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    await clickButton(p, 'Resume');
    await waitScreen(p, 'intro');

    // A failed first load says so and tries again; it never shows 1 to someone who is connected. This member was
    // waiting to connect, so they see that it worked (2c), and the settings from then on.
    state = { ...state, connected: true, connectedApp: 'Grok Bot' };
    failLoad = true;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.body.innerText.includes('Please try again in a moment.'));
    assert.equal(await p.$eval('[data-your-ai-screen]', (el) => el.dataset.yourAiScreen), 'loading');
    if (shots) await p.screenshot({ path: `${shots}/6-unavailable-phone.png` });
    failLoad = false;
    await clickButton(p, 'Try again');
    await waitScreen(p, 'connected');

    // Review C point 4 & Review E point 8: limited sign-in (connected, not lapsed, empty rooms) + always offers wake-up removal
    const savedRooms = state.rooms;
    state = { ...state, rooms: [], connected: true, paused: false, adminPaused: false, lapsed: false, wake: null };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    const limitedText = await p.evaluate(() => document.body.innerText);
    assert.ok(limitedText.includes('To see and change the rooms, sign in with your Rob Booker email and password.'), 'limited sign-in note shown');
    assert.ok(limitedText.includes('Remove the saved wake-up address, if there is one.'), 'Review E Point 8: limited sign-in offers wake-up removal');
    assert.ok(!limitedText.includes('Rooms Robin may read'), 'no empty room card on limited sign-in');
    assert.ok(limitedText.includes('Pause') && limitedText.includes('Disconnect'), 'Pause and Disconnect stay on limited sign-in');
    failNextWakeRemove = true;
    await clickButton(p, 'Remove wake-up address');
    await p.waitForFunction(() => document.body.innerText.includes('Could not remove wake-up address.'));
    await clickButton(p, 'Remove wake-up address');
    await p.waitForFunction(() => document.body.innerText.includes('Wake-up address removed.'));
    if (shots) await p.screenshot({ path: `${shots}/4-limited-signin-phone.png` });
    state = { ...state, rooms: savedRooms };

    // Review C point 7: 401 during waiting shows signed-out message with sign-in link
    state = { ...state, connected: false, connectedApp: null, paused: false, adminPaused: false, lapsed: false };
    return401 = true;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'signed_out');
    const signedOutText = await p.evaluate(() => document.body.innerText);
    assert.ok(signedOutText.includes('You are signed out. Sign in to chat again, then come back here.'), '401 signed-out message shown');
    const loginHref = await p.$eval('a[href="/chat/login"]', (el) => el.getAttribute('href'));
    assert.equal(loginHref, '/chat/login');
    if (shots) await p.screenshot({ path: `${shots}/7-signed-out-phone.png` });
    return401 = false;

    // adminPaused state: shows "An admin paused your bot." and no Resume button
    state = { ...state, name: 'Robin', connected: true, paused: false, adminPaused: true, lapsed: false };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    const adminText = await p.evaluate(() => document.body.innerText);
    assert.ok(adminText.includes('An admin paused your bot.'), 'adminPaused message shown');
    const hasResume = await p.evaluate(() => [...document.querySelectorAll('button')].some((b) => b.textContent.trim() === 'Resume'));
    assert.equal(hasResume, false, 'no Resume button when adminPaused');

    // lapsed state: shows connectedApp, lapsed message, Remove wake-up address (Review E Point 8), and Disconnect button
    state = { ...state, name: 'Robin', connected: true, paused: false, adminPaused: false, lapsed: true, connectedApp: 'Grok Bot', wake: null };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'settings');
    const lapsedText = await p.evaluate(() => document.body.innerText);
    assert.ok(lapsedText.includes('Grok Bot'), 'lapsed shows connectedApp');
    assert.ok(lapsedText.includes("Your access is not active right now, so your bot can't read anything."), 'lapsed message shown');
    assert.ok(lapsedText.includes('Remove the saved wake-up address, if there is one.'), 'Review E Point 8: lapsed offers wake-up removal');
    const lapsedButtons = await p.evaluate(() => [...document.querySelectorAll('button')].filter((b) => b.checkVisibility()).map((b) => b.textContent.trim()));
    assert.deepEqual(lapsedButtons, ['Remove wake-up address', 'Disconnect'], 'lapsed shows Remove wake-up address and Disconnect');
    failNextWakeRemove = true;
    await clickButton(p, 'Remove wake-up address');
    await p.waitForFunction(() => document.body.innerText.includes('Could not remove wake-up address.'));
    await clickButton(p, 'Remove wake-up address');
    await p.waitForFunction(() => document.body.innerText.includes('Wake-up address removed.'));
    state = { ...state, lapsed: false };

    // Screen 8: 403 ineligible sentence shown verbatim
    return403 = { error: 'Open the chat once first, then connect your bot.', reason: 'open_chat' };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'ineligible');
    const stepText = await p.evaluate(() => document.body.innerText);
    assert.ok(stepText.includes('One more step') && stepText.includes(return403.error), 'a missing step is not called a missing membership');
    assert.ok(!stepText.includes('part of Inner Circle'));
    return403 = { error: 'Your current membership does not include this feature. You can still use your usual chat rooms.' };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await waitScreen(p, 'ineligible');
    const outText = await p.evaluate(() => document.body.innerText);
    assert.ok(outText.includes('part of Inner Circle') && outText.includes(return403.error), '403 sentence shown verbatim');
    if (shots) await p.screenshot({ path: `${shots}/8-ineligible-phone.png` });

    const sam = { ...state, botId: '00000000-0000-4000-8000-000000000011', name: 'Sam', connected: true,
      paused: false, adminPaused: false, lapsed: false, rooms: ['social'], connectedApp: 'Grok Bot', unread: 2 };
    const luna = { ...sam, botId: '00000000-0000-4000-8000-000000000012', name: 'Luna', picture: '🌙',
      connectedApp: 'Muse (agent.meta.ai)', unread: 5 };
    return403 = null;
    // The development badge sits over the menu button on a phone; it is not part of the app.
    const openMenu = async () => {
      await p.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
      await p.click('[data-your-ai-chat] button[aria-label="Chat menu"]');
    };
    for (const viewport of [{ ...desktop, width: 1440 }, phone]) {
      await p.setViewport(viewport);
      pair = [sam, luna];
      await p.goto(base + '/chat?room=social', { waitUntil: 'domcontentloaded' });
      if (viewport.isMobile) {
        await p.waitForSelector('button[aria-label="Back to all chats"]', { visible: true });
        await p.click('button[aria-label="Back to all chats"]');
      }
      const heading = '#chat-room-navigation [data-sidebar-fold="dms"]';
      await p.waitForSelector(heading);
      if (await p.$eval(heading, el => el.getAttribute("aria-expanded") === "false")) await p.click(heading);
      const rows = '#chat-room-navigation [data-your-ai-dm]';
      await p.waitForSelector(rows, { visible: true });
      const visibleBots = await p.$$eval(rows, els => els.map(el => [el.textContent, el.getAttribute('href')]));
      assert.equal(visibleBots.length, 2);
      assert.match(visibleBots[0][0], /Sam.*2/);
      assert.match(visibleBots[1][0], /🌙.*Luna.*5/);
      assert.equal(visibleBots[1][1], '/chat?page=your-bot-' + luna.botId);
      await p.$eval(rows, el => el.scrollIntoView({ block: 'nearest' }));
      await pause(350);
      if (shots) await p.screenshot({ path: `${shots}/two-rows-${viewport.width}.png` });
      await p.click(rows + '[href$="' + luna.botId + '"]');
      await p.waitForSelector('[data-your-ai-chat="ready"] textarea[aria-label="Message Luna"]', { visible: true });
      assert.equal(conversations.at(-1), luna.botId);
      assert.match(await p.$eval('[data-your-ai-chat]', el => el.innerText), /Only for Luna/);
      assert.equal(await p.$eval('[data-chat-waiting] a', el => el.innerText), 'How Muse checks in');
      await openMenu();
      const menu = '[data-your-ai-chat] [role="menu"]';
      await p.waitForSelector(menu);
      assert.ok((await p.$eval(menu, el => el.textContent)).includes('You have two bots. Disconnect one to add another.'));
      assert.equal(await p.$(menu + ' a[href*="add="]'), null);
      assert.equal(await p.$eval(menu + ' a', el => el.getAttribute('href')), '/chat/your-bot?bot=' + luna.botId);
      await pause(350);
      if (shots) await p.screenshot({ path: `${shots}/two-menu-${viewport.width}.png` });
      await p.goto(base + '/chat?page=your-ai', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-your-ai-chat="ready"] textarea[aria-label="Message Sam"]', { visible: true });
      assert.equal(conversations.at(-1), sam.botId);
      assert.doesNotMatch(await p.$eval('[data-your-ai-chat]', el => el.innerText), /Only for Luna/);
      await openProfile(p);
      await p.waitForSelector('[data-profile-your-ai]', { visible: true });
      assert.deepEqual(await p.$$eval('[data-profile-your-ai]', links => links.map(a => a.getAttribute('href'))),
        pair.map(bot => '/chat/your-bot?bot=' + bot.botId));
      if (shots) await p.screenshot({ path: `${shots}/two-profile-${viewport.width}.png` });
      pair = [sam];
      await p.goto(base + visibleBots[0][1], { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-your-ai-chat="ready"] button[aria-label="Chat menu"]', { visible: true });
      await openMenu();
      await p.waitForSelector(menu + ' a[href*="add="]');
      await p.click(menu + ' a[href*="add="]');
      await waitScreen(p, 'waiting');
      await p.waitForSelector('[data-bot-app-switch]');
      if (shots) await p.screenshot({ path: `${shots}/two-setup-${viewport.width}.png` });
      // The settings page offers it too, where a member with one bot looks first; with two it is gone.
      const add = '[data-your-ai-screen="settings"] a[href="/chat/your-bot?add=' + sam.botId + '"]';
      await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector(add, { visible: true });
      if (shots) await p.screenshot({ path: `${shots}/settings-add-${viewport.width}.png` });
      await p.click(add);
      await waitScreen(p, 'waiting');
      await p.waitForSelector('[data-bot-app-switch]');
      pair = [sam, luna];
      await p.goto(base + '/chat/your-bot?bot=' + sam.botId, { waitUntil: 'domcontentloaded' });
      await waitScreen(p, 'settings');
      assert.equal(await p.$('a[href*="add="]'), null);
    }
    pair = null;

    // Ordinary members get the same choice of bot app, Grok Bot first.
    const ordinary = await openPage(phone);
    await signIn(ordinary, base, 'bob@example.test', { next: '/chat?room=social', composer: 'textarea[aria-label="Message Social"]' });
    await ordinary.setRequestInterception(true);
    pair = [sam];
    ordinary.on('request', onRequest);
    await ordinary.goto(base + '/chat/your-bot?add=' + sam.botId, { waitUntil: 'domcontentloaded' });
    await waitScreen(ordinary, 'waiting');
    assert.ok(await ordinary.$('[data-grok-bot-connect]'));
    assert.ok(await ordinary.$('[data-bot-app-switch]'));
    await clickButton(ordinary, 'Muse');
    await ordinary.waitForSelector('[data-muse-connect]');
    ordinary.off('request', onRequest);
    await ordinary.setRequestInterception(false);
    pair = null;

    // Real consent form and fixture database. Submit locally with redirects disabled
    // so the synthetic callback hosts never receive a request.
    const cookie = (await ordinary.cookies(base)).map(c => c.name + '=' + c.value).join('; ');
    const localPost = (path, body) => fetch(base + '/api/ai/' + path, {
      method: 'POST', redirect: 'manual', body,
      headers: { origin: base, cookie, ...(typeof body === 'string' && { 'content-type': 'application/json' }) },
    });
    const settings = async (patch) => {
      const response = await localPost('settings', JSON.stringify(patch));
      assert.equal(response.status, 200);
      return response.json();
    };
    const uris = ['sam', 'luna', 'different'].map(host => 'https://' + host + '.example.test/callback');
    const { client_id } = await (await localPost('register', JSON.stringify({
      client_name: 'Local Test', redirect_uris: uris,
    }))).json();
    assert.ok(client_id);
    const resource = 'https://chat.robbooker.com/api/ai/mcp';
    const consent = async (redirect_uri) => {
      const code_verifier = randomBytes(32).toString('base64url');
      const params = new URLSearchParams({
        client_id, redirect_uri, resource, response_type: 'code', code_challenge_method: 'S256',
        code_challenge: createHash('sha256').update(code_verifier).digest('base64url'),
      });
      const response = await ordinary.goto(base + '/api/ai/authorize?' + params, { waitUntil: 'domcontentloaded' });
      assert.equal(response.status(), 200);
      return async (bot) => {
        if (bot) await ordinary.click('input[type=radio][name=bot][value="' + bot + '"]');
        const fields = await ordinary.evaluate(() => {
          const button = document.querySelector('button[value=allow]');
          return [...new FormData(button.form, button)];
        });
        const approved = await localPost('authorize', new URLSearchParams(fields));
        assert.equal(approved.status, 303);
        const code = new URL(approved.headers.get('location')).searchParams.get('code');
        assert.ok(code);
        const grant = await localPost('token', new URLSearchParams({
          grant_type: 'authorization_code', client_id, resource, redirect_uri, code, code_verifier,
        }));
        assert.equal(grant.status, 200);
      };
    };
    const selectedBot = () => ordinary.$eval('input[name=bot]:checked', el => el.value);
    const start = await settings({ status: true });
    const existing = [...start.bots, ...start.disconnected];
    await (await consent(uris[0]))(existing.length ? existing[0].botId : undefined);
    const samId = (await settings({ status: true })).botId;
    await settings({ botId: samId, name: 'Sam' });
    await (await consent(uris[1]))(existing.find(bot => bot.botId !== samId)?.botId ?? 'new');
    const lunaId = (await settings({ status: true })).bots.find(bot => bot.botId !== samId).botId;
    await settings({ botId: lunaId, name: 'Luna' });
    await settings({ botId: lunaId, disconnect: true });
    // Sam is connected from this address: renewing him would cut that app off, so he is offered, not picked.
    await consent(uris[0]);
    assert.equal(await selectedBot(), lunaId);
    assert.ok(await ordinary.$('input[name=bot][value="' + samId + '"]'));
    const widths = [{ ...desktop, width: 1440 }, phone];
    for (const viewport of widths) {
      await ordinary.setViewport(viewport);
      await consent(uris[1]);
      assert.equal(await selectedBot(), lunaId);
      const labels = await ordinary.$$eval('fieldset label strong', elements => elements.map(el => el.textContent));
      assert.deepEqual(labels, ['Luna, reconnect', 'Sam again', 'A new bot. It replaces Luna and its chat.']);
      if (shots) await ordinary.screenshot({ path: `${shots}/reconnect-${viewport.width}.png`, fullPage: true });
    }
    // A setup page waits for Luna while the member chooses to replace her: it carries on with the new bot.
    const waiter = await ordinary.browserContext().newPage();
    await waiter.setViewport(phone);
    await waiter.goto(base + '/chat/your-bot?bot=' + lunaId, { waitUntil: 'domcontentloaded' });
    await waitScreen(waiter, 'intro');
    await clickButton(waiter, 'Connect your bot');
    await waitScreen(waiter, 'name');
    await clickButton(waiter, 'Continue');
    await waitScreen(waiter, 'waiting');
    assert.match(await waiter.evaluate(() => document.body.innerText), /Choose Luna, reconnect and tap Allow\./);
    await ordinary.bringToFront();
    const replace = await consent(uris[2]);
    assert.equal(await selectedBot(), lunaId);
    await replace('new');
    await waiter.bringToFront();
    await waitScreen(waiter, 'connected');
    const newId = (await settings({ status: true })).bots.find(bot => bot.botId !== samId).botId;
    assert.equal(new URL(waiter.url()).searchParams.get('bot'), newId);
    await waiter.close();
    await ordinary.bringToFront();
    for (const viewport of widths) {
      await ordinary.setViewport(viewport);
      for (const [screen, path] of [['settings', '/chat/your-bot?bot='], ['dm', '/chat?page=your-bot-']]) {
        await ordinary.goto(base + path + lunaId, { waitUntil: 'domcontentloaded' });
        await ordinary.waitForFunction(() => document.body.innerText.includes('This bot is no longer connected.'));
        assert.ok(await ordinary.$('[data-your-ai-screen=replaced] a[href="/chat/your-bot"], [data-your-ai-chat=replaced] a[href="/chat/your-bot"]'));
        if (shots) await ordinary.screenshot({ path: `${shots}/replaced-${screen}-${viewport.width}.png` });
      }
    }
    for (const { botId } of (await settings({ status: true })).bots) await settings({ botId, disconnect: true });
    await ordinary.close();

    // Also capture real approval page 3 (light & dark) and 3b when CHAT_SHOT_DIR is set
    if (shots) {
      p.off('request', onRequest);
      await p.setRequestInterception(false);
      // Register a synthetic DCR client and visit /api/ai/authorize
      const regRes = await fetch(base + '/api/ai/register', {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ client_name: 'Sample AI', redirect_uris: ['https://example.test/callback'] }),
      });
      if (regRes.status === 201 || regRes.status === 200) {
        const { client_id } = await regRes.json();
        // Set name Robin via real settings API first so the approval page shows Robin
        await p.evaluate(async () => {
          await fetch('/api/ai/settings', {
            method: 'POST',
            headers: { 'content-type': 'application/json' },
            body: JSON.stringify({ name: 'Robin' }),
          });
        });
        const q = new URLSearchParams({
          client_id,
          redirect_uri: 'https://example.test/callback',
          resource: 'https://chat.robbooker.com/api/ai/mcp',
          response_type: 'code',
          code_challenge_method: 'S256',
          code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
        });
        await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
        await p.goto(base + '/api/ai/authorize?' + q.toString(), { waitUntil: 'domcontentloaded' });
        await p.screenshot({ path: `${shots}/3-allow-phone.png`, fullPage: true });

        await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
        await pause(100);
        await p.screenshot({ path: `${shots}/3-allow-dark-phone.png`, fullPage: true });

        // Also capture real Muse Allow page (light & dark)
        const museRegRes = await fetch(base + '/api/ai/register', {
          method: 'POST',
          headers: { 'content-type': 'application/json' },
          body: JSON.stringify({
            client_name: 'Muse',
            redirect_uris: ['https://agent.meta.ai/api/hatch/oauth/callback'],
          }),
        });
        if (museRegRes.status === 201 || museRegRes.status === 200) {
          const { client_id: museClientId } = await museRegRes.json();
          const mq = new URLSearchParams({
            client_id: museClientId,
            redirect_uri: 'https://agent.meta.ai/api/hatch/oauth/callback',
            resource: 'https://chat.robbooker.com/api/ai/mcp',
            response_type: 'code',
            code_challenge_method: 'S256',
            code_challenge: 'E9Melhoa2OwvFrEMTJguCHaoeK1t8URWbuGJSstw-cM',
          });
          await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
          await p.goto(base + '/api/ai/authorize?' + mq.toString(), { waitUntil: 'domcontentloaded' });
          const allowHtml = await p.evaluate(() => document.body.innerText);
          assert.ok(allowHtml.includes('This is the address Muse uses.'), 'Muse allow page note shown');
          assert.ok(
            allowHtml.includes('Choose Allow only if you just started this in your own Muse.'),
            'Muse allow page warning shown',
          );
          assert.ok(!allowHtml.includes('This app registered itself.'), 'Muse allow page replaces generic caution');
          await p.screenshot({ path: `${shots}/muse-allow-light-390.png`, fullPage: true });

          await p.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'dark' }]);
          await pause(100);
          await p.screenshot({ path: `${shots}/muse-allow-dark-390.png`, fullPage: true });
        }

        // Capture 3b (no Inner Circle / refused 403 page) from the real /api/ai/authorize route
        const ctx3b = await browser.createBrowserContext();
        const p3b = await ctx3b.newPage();
        await p3b.setViewport(phone);
        await p3b.emulateMediaFeatures([{ name: 'prefers-color-scheme', value: 'light' }]);
        await p3b.setExtraHTTPHeaders({ authorization: 'Bearer trigger-refused' });
        const res3b = await p3b.goto(base + '/api/ai/authorize?' + q.toString(), { waitUntil: 'domcontentloaded' });
        assert.equal(res3b.status(), 403, '3b refused status is 403');
        await p3b.screenshot({ path: `${shots}/3b-allow-no-ic-phone.png` });
        await ctx3b.close();
      }
    }

    console.log('PASS chat-your-ai:on');
  }

  assert.deepEqual(errors, [], 'no uncaught page errors');
} finally {
  await browser.close();
}
