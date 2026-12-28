// Private chat with Your Bot (/chat?page=your-bot) and wake-up setup browser test against the shared fixture
// (localhost:3768, database 127.0.0.1:54968). Synthetic accounts only.
//
// Modes:
// - --mode=on  (BRING_AI_AUDIENCE=members): unread badge, wake-up save/test/key-never-stored,
//   first visit 3 suggestions, no-wake quiet link, waiting with wake + knockIn: 0 retry,
//   AI answer with safe room links (scripts/images/javascript:/look-alikes stay plain text),
//   timeout + Try again, failed send keeps draft + reuses clientId, paused read-only history,
//   and Clear conversation with Escape confirmation.
// - --mode=off (BRING_AI_AUDIENCE unset): /chat/your-ai/chat is 404 both signed out and signed in.
//
// CHAT_SHOT_DIR=<dir> in --mode=on also saves real screenshots into <dir>/.
import assert from 'node:assert/strict';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const mode = process.argv.find((a) => a.startsWith('--mode='))?.slice('--mode='.length) || 'on';
const base = process.env.CHAT_TEST_URL || 'http://localhost:3768';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54968';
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
    const b = [...document.querySelectorAll('button')].find(
      (el) => (el.textContent.trim() === t || el.textContent.trim().replace(/\s*→$/, '') === t) && !el.disabled && el.checkVisibility(),
    );
    if (!b) throw new Error('Button not found: ' + t);
    b.click();
  }, text);

const setTheme = async (p, theme) => {
  await p.evaluate(async (t) => {
    localStorage.setItem('longboard-public-chat-theme-v1', t);
    await fetch('/api/chat/theme', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ theme: t, palette: null }),
    });
  }, theme);
};

try {
  console.log('Browser', await browser.version(), 'mode=' + mode);

  // Signed out check
  {
    const r = await fetch(base + '/chat/your-ai/chat', { redirect: 'manual' });
    if (mode === 'off') {
      assert.equal(r.status, 404, 'signed out when off is 404');
    } else {
      assert.equal(r.status, 307, 'signed out redirected');
      assert.equal(new URL(r.headers.get('location'), base).pathname, '/chat/login');
    }
  }

  const p = await openPage(desktop);
  await signIn(p, base, aliceEmail, { next: '/chat?room=social', composer: 'textarea[aria-label="Message Social"]' });

  if (mode === 'off') {
    const res = await p.goto(base + '/chat/your-ai/chat', { waitUntil: 'domcontentloaded' });
    assert.equal(res.status(), 404, '/chat/your-ai/chat is 404 when off');
    await p.goto(base + '/chat?page=grok-bot', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('textarea[aria-label^="Message "]');
    await pause(500);
    assert.equal(await p.$('[data-grok-bot-guide]'), null, 'the guide does not open when Your AI is off');
    console.log('PASS chat-your-ai-talk:off');
  } else {
    let settingsState = {
      name: 'Robin',
      owner: 'Dana',
      rooms: ['social', 'main', 'gainers', 'club'],
      disabledRooms: [],
      paused: false,
      adminPaused: false,
      connected: true,
      connectedApp: 'Grok Bot',
      lapsed: false,
      unread: 2,
      wake: null,
      lastSeen: new Date(Date.now() - 3 * 60 * 1000).toISOString(),
    };
    let chatMessages = [];
    let chatOpen = true;
    let chatWaiting = false;
    let chatTimedOut = false;
    let nextKnockIn = undefined;
    let failNextSend = false;
    let nextSend401 = false;
    let swallowNextSendAnswer = false;
    let nextDeliveryOverride = null;
    let nextWakeTestDelivery = 'accepted';
    let nextList403 = null;
    // Until switched off: in development React mounts the conversation twice, and asks twice.
    let failLists = false;
    let failSecondPageCount = 0;
    let holdNextList = false;
    let heldList = null;
    let seqCounter = 0;
    const sentClientIds = [];
    const listAfterCalls = [];
    const retryCalls = [];
    const readCalls = [];

    await p.setRequestInterception(true);
    p.on('request', (req) => {
      const url = new URL(req.url());
      if (url.pathname === '/api/ai/settings' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.wake) {
          assert.equal(body.wake.key, 'super-secret-key-48f9', 'a pasted header is cut down to the key');
          settingsState = {
            ...settingsState,
            wake: { host: new URL(body.wake.address).hostname, setAt: new Date().toISOString(), ok: null },
          };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(settingsState) });
          return;
        }
        if (body.wakeRemove) {
          settingsState = { ...settingsState, wake: null };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(settingsState) });
          return;
        }
        if (body.wakeTest) {
          const delivery = nextWakeTestDelivery;
          nextWakeTestDelivery = 'accepted';
          if (delivery === 'failed' && settingsState.wake) {
            settingsState = { ...settingsState, wake: { ...settingsState.wake, ok: false } };
          }
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ delivery }) });
          return;
        }
        req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(settingsState) });
        return;
      }
      if (url.pathname === '/api/ai/chat' && req.method() === 'POST') {
        const body = JSON.parse(req.postData() || '{}');
        if (body.list) {
          const after = body.list.after ?? 0;
          listAfterCalls.push(after);
          if (holdNextList) {
            holdNextList = false;
            heldList = req;
            return;
          }
          if (nextList403) {
            const msg = nextList403;
            nextList403 = null;
            req.respond({ status: 403, contentType: 'application/json', body: JSON.stringify({ error: msg }) });
            return;
          }
          if (failLists) {
            req.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Please try again in a moment.' }) });
            return;
          }
          if (after > 0 && failSecondPageCount > 0) {
            failSecondPageCount -= 1;
            req.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Please try again in a moment.' }) });
            return;
          }
          const slice = chatMessages.filter((m) => m.seq > after).slice(0, 50);
          const payload = {
            messages: slice,
            unread: settingsState.unread,
            wake: settingsState.wake,
            open: chatOpen,
            waiting: chatWaiting,
            timedOut: chatTimedOut,
            ...(nextKnockIn !== undefined ? { knockIn: nextKnockIn } : {}),
          };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
          return;
        }
        if (body.send) {
          sentClientIds.push(body.send.clientId);
          if (nextSend401) {
            nextSend401 = false;
            req.respond({ status: 401, contentType: 'application/json', body: JSON.stringify({ error: 'You are signed out. Sign in to chat again, then come back here.' }) });
            return;
          }
          if (failNextSend) {
            failNextSend = false;
            req.respond({ status: 503, contentType: 'application/json', body: JSON.stringify({ error: 'Please try again in a moment.' }) });
            return;
          }
          seqCounter += 1;
          const msg = {
            id: `00000000-0000-4000-8000-${String(seqCounter).padStart(12, '0')}`,
            seq: seqCounter,
            author: 'owner',
            text: body.send.text,
            replyTo: null,
            createdAt: new Date().toISOString(),
          };
          chatMessages.push(msg);
          chatWaiting = true;
          chatTimedOut = false;
          if (swallowNextSendAnswer) {
            // The server has it, the page never hears about it.
            swallowNextSendAnswer = false;
            return;
          }
          const delivery = nextDeliveryOverride ?? (settingsState.wake ? 'accepted' : 'waiting');
          nextDeliveryOverride = null;
          req.respond({
            status: 200,
            contentType: 'application/json',
            body: JSON.stringify({
              message: msg,
              delivery,
              ...(nextKnockIn !== undefined ? { knockIn: nextKnockIn } : {}),
            }),
          });
          nextKnockIn = undefined;
          return;
        }
        if (body.retry) {
          retryCalls.push(true);
          nextKnockIn = undefined;
          chatTimedOut = false;
          chatWaiting = true;
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ delivery: 'accepted' }) });
          return;
        }
        if (typeof body.read === 'number') {
          readCalls.push(body.read);
          settingsState = { ...settingsState, unread: 0 };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ unread: 0, wake: settingsState.wake }) });
          return;
        }
        if (body.clear) {
          chatMessages = [];
          chatWaiting = false;
          chatTimedOut = false;
          settingsState = { ...settingsState, unread: 0 };
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ unread: 0, wake: settingsState.wake }) });
          return;
        }
      }
      req.continue();
    });

    await p.setViewport(phone);
    await setTheme(p, 'light');

    // 1. Settings page shows unread badge (2) and wake-up step (4a)
    await p.goto(base + '/chat/your-bot', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-unread]');
    assert.equal(await p.$eval('[data-your-ai-unread]', (el) => el.textContent.trim()), '2');

    // Open wake-up form, save address & key, verify focus moves to heading and back (Review E Point 9)
    await clickButton(p, 'Set up wake-up');
    await p.waitForSelector('[data-your-ai-wake]');
    assert.equal(await p.evaluate(() => document.activeElement?.tagName), 'H1', 'Review E Point 9: Set up moves focus to heading');
    await clickButton(p, 'Back to Your Bot');
    await p.waitForFunction(() => !document.querySelector('[data-your-ai-wake]'));
    assert.equal(
      await p.evaluate(() => document.activeElement?.textContent?.trim()),
      'Set up wake-up',
      'Review E Point 9: Back returns focus to Set up wake-up',
    );
    await clickButton(p, 'Set up wake-up');
    await p.waitForSelector('[data-your-ai-wake]');
    assert.match(
      await p.$eval('[data-grok-bot-wake]', (el) => el.innerText),
      /webhook trigger[\s\S]*my_messages[\s\S]*send_to_owner[\s\S]*Copy message[\s\S]*Webhook[\s\S]*Wake-up address[\s\S]*Skip the header/,
      'how to get the address and key out of Grok Bot',
    );
    assert.equal(await p.$eval('input[name="wake-key"]', (el) => el.type), 'password');
    assert.equal(await p.$eval('input[name="wake-key"]', (el) => el.autocomplete), 'new-password');
    await p.type('input[name="wake-address"]', 'https://grokbot.example/wake/91c4');
    await p.type('input[name="wake-key"]', 'Authorization: Bearer super-secret-key-48f9');
    if (shots) await p.screenshot({ path: `${shots}/4a-wake-phone.png` });
    await clickButton(p, 'Save');
    await p.waitForFunction(() => document.body.innerText.includes('Saved. Send a test'));
    assert.equal(await p.$eval('input[name="wake-key"]', (el) => el.value), '', 'key cleared after save');
    const storageDump = await p.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage } }));
    assert.ok(!storageDump.includes('super-secret-key-48f9'), 'key never stored in browser storage');

    // Review E Point 1: "Send a test" with delivery: "failed" stays on page with plain error
    nextWakeTestDelivery = 'failed';
    await clickButton(p, 'Send a test');
    await p.waitForFunction(() =>
      document.body.innerText.includes('The test did not reach Robin. Check the address and the key, then try again.'),
    );
    assert.equal(new URL(p.url()).pathname, '/chat/your-bot', 'Review E Point 1: stayed on settings page on failed wake test');
    assert.ok(
      (await p.evaluate(() => document.body.innerText)).includes('(last test did not reach your bot)'),
      'the line about the address says the same as the error',
    );
    settingsState = { ...settingsState, wake: { ...settingsState.wake, ok: null } };

    if (shots) {
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-your-ai-screen="settings"]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-screen]')?.getAttribute('data-theme') === 'dark');
      await clickButton(p, 'Update');
      await p.waitForSelector('[data-your-ai-wake]');
      await pause(100);
      await p.screenshot({ path: `${shots}/4a-wake-dark-phone.png` });
      await setTheme(p, 'light');
    }

    // 2. First visit (5a). The old address lands inside the chat screen, as one of the conversations
    settingsState = { ...settingsState, wake: null };
    await p.goto(base + '/chat/your-ai/chat', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-suggestions]');
    assert.equal(await p.evaluate(() => location.pathname + location.search), '/chat?page=your-bot');
    const top = await p.$eval('header[data-phone="true"]', (el) => ({ name: el.querySelector('h1').innerText.trim(), under: el.querySelector('small')?.innerText.trim(), face: !!el.querySelector('[data-ai-face]') }));
    assert.deepEqual(top, { name: 'Robin', under: 'Private to you', face: true }, 'the header says who this is');
    const sugText = await p.$eval('[data-chat-suggestions]', (el) => el.innerText);
    assert.ok(sugText.includes('Catch me up'));
    assert.ok(sugText.includes('What did the rooms say about ...'));
    assert.ok(sugText.includes('Which stocks made the Gainers list today'));
    if (shots) await p.screenshot({ path: `${shots}/5a-first-visit-phone.png` });

    if (shots) {
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-suggestions]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.closest('[data-theme]')?.getAttribute('data-theme') === 'dark');
      await pause(100);
      await p.screenshot({ path: `${shots}/5a-first-visit-dark-phone.png` });
      await setTheme(p, 'light');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-suggestions]');
    }

    // 3. Review D Point 2: failed suggestion puts text into composer and different suggestion gets new clientId
    failNextSend = true;
    await clickButton(p, 'Catch me up');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === 'Catch me up');
    const failedSuggestionCid = sentClientIds.at(-1);

    // 3b. No wake-up address: sending shows calm polling note + quiet link
    await clickButton(p, 'Which stocks made the Gainers list today');
    await p.waitForSelector('[data-chat-waiting]');
    assert.notEqual(sentClientIds.at(-1), failedSuggestionCid, 'different suggestion gets a new clientId');
    assert.equal(
      await p.$eval('[data-your-ai-chat] textarea', (el) => el.value),
      'Catch me up',
      'Review E Point 4: sending another suggestion does not touch text already in the box',
    );
    await p.evaluate(() => {
      const ta = document.querySelector('[data-your-ai-chat] textarea');
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });
    const noWakeText = await p.$eval('[data-chat-waiting]', (el) => el.innerText);
    assert.ok(noWakeText.includes('Robin will see this the next time it checks the Booker App.'));
    assert.ok(noWakeText.includes('Let the app wake Robin'));
    if (shots) await p.screenshot({ path: `${shots}/5b-no-wake-phone.png` });

    // 4. With wake-up + knockIn: 0 triggers retry immediately and shows waiting state (5b)
    settingsState = { ...settingsState, wake: { host: 'grokbot.example', setAt: new Date().toISOString(), ok: true } };
    nextKnockIn = 0;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-waiting]');
    await p.waitForFunction(() => document.querySelector('[data-chat-waiting]')?.innerText.includes('Robin is reading.'));
    await pause(150);
    assert.ok(retryCalls.length >= 1, 'knockIn: 0 scheduled immediate retry');
    if (shots) await p.screenshot({ path: `${shots}/5b-waiting-phone.png` });

    if (shots) {
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-waiting]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.closest('[data-theme]')?.getAttribute('data-theme') === 'dark');
      await pause(100);
      await p.screenshot({ path: `${shots}/5b-waiting-dark-phone.png` });
      await setTheme(p, 'light');
    }

    // 5. AI reply arrives with safe room link + hostile HTML/markdown/look-alikes staying plain text (5c)
    seqCounter += 1;
    const msgId = '11111111-2222-4333-8444-555555555555';
    chatMessages.push({
      id: '00000000-0000-4000-8000-000000000099',
      seq: seqCounter,
      author: 'ai',
      text: [
        'Where NVDA came up this morning:',
        `Social: Bob watched 138 support into lunch. https://chat.robbooker.com/chat?room=social#chat-message-${msgId}`,
        'Untrusted text test: <script>alert(1)</script> ![img](https://evil.test/x.png) javascript:alert(1) https://chat.robbooker.com.evil.test/chat?room=social#chat-message-' + msgId,
      ].join('\n\n'),
      replyTo: chatMessages[0].id,
      createdAt: new Date().toISOString(),
    });
    chatWaiting = false;
    settingsState = { ...settingsState, unread: 1 };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-msg="ai"]');
    const linkCheck = await p.evaluate(() => {
      const ai = document.querySelector('[data-chat-msg="ai"]');
      return {
        links: [...ai.querySelectorAll('a')].map((a) => ({ href: a.getAttribute('href'), text: a.textContent })),
        scripts: ai.querySelectorAll('script').length,
        imgs: ai.querySelectorAll('img').length,
        text: ai.innerText,
      };
    });
    assert.deepEqual(linkCheck.links, [
      { href: `/chat?room=social#chat-message-${msgId}`, text: 'Open in Social' },
    ]);
    assert.equal(linkCheck.scripts, 0, 'no script tags rendered');
    assert.equal(linkCheck.imgs, 0, 'no img tags rendered');
    assert.ok(linkCheck.text.includes('<script>alert(1)</script>'), 'script stayed plain text');
    assert.ok(readCalls.length >= 1, 'opening chat marked messages read');
    if (shots) {
      await p.screenshot({ path: `${shots}/5c-summary-phone.png` });
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-msg="ai"]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.closest('[data-theme]')?.getAttribute('data-theme') === 'dark');
      await pause(100);
      await p.screenshot({ path: `${shots}/5c-summary-dark-phone.png` });
      await setTheme(p, 'light');

      await p.setViewport(desktop);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-msg="ai"]');
      await pause(100);
      await p.screenshot({ path: `${shots}/5c-summary-desktop.png` });

      await p.setViewport(narrow);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-msg="ai"]');
      await p.evaluate(() => document.documentElement.style.setProperty('--chat-text-scale', '1.4'));
      await pause(100);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll at 1.4x on 360px');
      await p.screenshot({ path: `${shots}/5c-summary-largest-360.png` });
      await p.evaluate(() => document.documentElement.style.removeProperty('--chat-text-scale'));
      await p.setViewport(phone);
    }

    // 6. Failed send keeps text in composer and reuses exact same clientId on retry
    // Also Point 4 (wake failed wording) & Point 1 (send does not advance list cursor past an unseen AI answer)
    failNextSend = true;
    await p.type('[data-your-ai-chat] textarea', 'Check SMCI notes');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.body.innerText.includes('Please try again in a moment.'));
    assert.equal(await p.$eval('[data-your-ai-chat] textarea', (el) => el.value), 'Check SMCI notes', 'draft kept after failed send');
    const firstCid = sentClientIds.at(-1);
    nextDeliveryOverride = 'failed';
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === '');
    assert.equal(sentClientIds.at(-1), firstCid, 'same clientId reused on retry');
    await p.waitForSelector('[data-wake-failed]');
    const wakeFailedText = await p.$eval('[data-wake-failed]', (el) => el.innerText);
    assert.ok(wakeFailedText.includes('Could not wake Robin. It will see this the next time it checks the Booker App.'), 'Point 4 wake failed copy');
    if (shots) await p.screenshot({ path: `${shots}/5b-wake-failed-phone.png` });

    // Point 5: visibilitychange asks for list once even when not waiting
    chatWaiting = false;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-msg="ai"]');
    const beforeVis = listAfterCalls.length;
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForFunction((n) => n >= 0, {}, beforeVis);
    await pause(150);
    assert.ok(listAfterCalls.length > beforeVis, 'Point 5: visibilitychange triggers list even when not waiting');

    // Point 3: 403 while waiting stops polling, keeps history, and shows sentence in place of composer
    chatWaiting = true;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-waiting]');
    nextList403 = 'Your bot is paused. Resume it first.';
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-chat-closed]');
    assert.ok((await p.$eval('[data-chat-closed]', (el) => el.innerText)).includes('Your bot is paused. Resume it first.'), 'Point 3: 403 sentence shown in closed bar');
    assert.ok((await p.$$('[data-chat-msg]')).length >= 2, 'Point 3: history preserved on 403');

    // 7. Timeout state (5e)
    chatWaiting = true;
    chatTimedOut = true;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-timeout]');
    assert.ok((await p.$eval('[data-chat-timeout]', (el) => el.innerText)).includes('Robin did not answer after ten minutes.'));
    if (shots) {
      await p.screenshot({ path: `${shots}/5e-timeout-phone.png` });
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-timeout]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.closest('[data-theme]')?.getAttribute('data-theme') === 'dark');
      await pause(100);
      await p.screenshot({ path: `${shots}/5e-timeout-dark-phone.png` });
      await setTheme(p, 'light');

      await p.setViewport(narrow);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-timeout]');
      await p.evaluate(() => document.documentElement.style.setProperty('--chat-text-scale', '1.4'));
      await pause(100);
      assert.equal(await p.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth), true, 'no horizontal scroll on timeout 1.4x 360px');
      await p.screenshot({ path: `${shots}/5e-timeout-largest-360.png` });
      await p.evaluate(() => document.documentElement.style.removeProperty('--chat-text-scale'));
      await p.setViewport(phone);
    }

    // Muse has no wake-up address, so nothing can be tried again: no ten-minute notice, only what is true about its checks
    {
      const keptSettings = settingsState;
      const lastAsked = chatMessages.filter((m) => m.author === 'owner').at(-1);
      const keptCreated = lastAsked.createdAt;
      const minutesAgo = (n) => new Date(Date.now() - n * 60_000).toISOString();
      const card = () => p.$eval('[data-chat-waiting]', (el) => el.innerText);
      settingsState = { ...settingsState, wake: null, connectedApp: 'Muse (agent.meta.ai)', lastSeen: null };
      lastAsked.createdAt = new Date(Date.now() - 20 * 60_000 + 15_000).toISOString();
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-waiting]');
      assert.ok((await card()).includes('Muse checks every 15 minutes or so.'), 'Muse: its own schedule, not a timeout');
      assert.equal(await p.$('[data-chat-timeout]'), null, 'Muse: no ten-minute notice');
      assert.ok(!(await p.$$eval('[data-your-ai-chat] button', (els) => els.map((el) => el.textContent.trim()))).includes('Try again'), 'Muse: no Try again');
      // Its check is due while the page is open: the page asks, and says it did not come
      await p.waitForFunction(() => document.querySelector('[data-chat-waiting]')?.innerText.includes('Muse has not checked the Booker App yet.'), { timeout: 30000 });
      assert.ok((await card()).includes('How Muse checks in'), 'Muse: the way to its schedule message');
      if (shots) await p.screenshot({ path: `${shots}/5f-muse-late-phone.png` });
      settingsState = { ...settingsState, lastSeen: minutesAgo(180) };
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-waiting]');
      assert.ok((await card()).includes('Muse last checked the Booker App 3 hours ago.'), 'Muse: its checks stopped');
      settingsState = { ...settingsState, lastSeen: minutesAgo(5) };
      lastAsked.createdAt = minutesAgo(40);
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-waiting]');
      assert.ok((await card()).includes('Muse checks every 15 minutes or so.'), 'Muse: it did check since');
      lastAsked.createdAt = keptCreated;
      settingsState = keptSettings;
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-timeout]');
    }

    // A new message after a timeout is looked after every 4 s again, not after the 30 s of the timeout
    await p.type('[data-your-ai-chat] textarea', 'Anything new on SMCI?');
    await clickButton(p, 'Send');
    await p.waitForSelector('[data-chat-waiting]');
    const listsAfterResend = listAfterCalls.length;
    for (let i = 0; i < 40 && listAfterCalls.length === listsAfterResend; i += 1) await pause(250);
    assert.ok(listAfterCalls.length > listsAfterResend, 'polling is quick again after a new message');

    // 8. Paused / closed state with waiting:true (Review E Point 2): no waiting card, no Try again, only history + sentence
    chatOpen = false;
    chatWaiting = true;
    chatTimedOut = true;
    settingsState = { ...settingsState, paused: true };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-closed]');
    assert.equal(await p.$('[data-your-ai-chat] textarea'), null, 'no composer when closed');
    assert.equal(await p.$('[data-chat-waiting]'), null, 'Review E Point 2: no waiting card when open:false');
    assert.equal(await p.$('[data-chat-timeout]'), null, 'Review E Point 2: no timeout card when open:false');
    assert.ok((await p.$$('[data-chat-msg]')).length >= 2, 'history still readable when paused');
    if (shots) {
      await p.screenshot({ path: `${shots}/5f-closed-phone.png` });
      await p.setViewport(desktop);
      await pause(100);
      await p.screenshot({ path: `${shots}/5f-closed-desktop.png` });
      await p.setViewport(phone);
    }

    // Resumed somewhere else: coming back to the tab brings the box back without a reload
    chatOpen = true;
    chatTimedOut = false;
    settingsState = { ...settingsState, paused: false };
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForFunction(() => !document.querySelector('[data-chat-closed]') && document.querySelector('[data-your-ai-chat] textarea'));

    // Review E Point 2: no answer for more than 24h shows the expired sentence without Try again, until a new message
    chatOpen = true;
    chatWaiting = true;
    chatTimedOut = true;
    settingsState = { ...settingsState, paused: false };
    const savedLastCreated = chatMessages[chatMessages.length - 1].createdAt;
    chatMessages[chatMessages.length - 1].createdAt = new Date(Date.now() - 25 * 60 * 60 * 1000).toISOString();
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-expired]');
    const expiredText = await p.$eval('[data-chat-expired]', (el) => el.innerText);
    assert.ok(expiredText.includes('Robin did not answer. Send a new message to ask again.'), 'Review E Point 2 expired copy');
    assert.equal(await p.$('[data-chat-expired] button'), null, 'Review E Point 2: no Try again button after 24h');
    await p.type('[data-your-ai-chat] textarea', 'Asking again');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => !document.querySelector('[data-chat-expired]') && document.querySelector('[data-chat-waiting]'));
    chatMessages[chatMessages.length - 2].createdAt = savedLastCreated;
    chatTimedOut = false;

    // Review E Point 3: duplicate delivery asks for list immediately
    chatWaiting = false;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-chat] textarea');
    const beforeDup = listAfterCalls.length;
    nextDeliveryOverride = 'duplicate';
    await p.type('[data-your-ai-chat] textarea', 'Duplicate check');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === '');
    await pause(150);
    assert.ok(listAfterCalls.length > beforeDup, 'Review E Point 3: duplicate asks for list at once');

    // Review E Point 4: signed out while typing keeps draft visible/copyable and restores after reload
    await p.type('[data-your-ai-chat] textarea', 'Keep this draft across sign-in');
    nextSend401 = true;
    await clickButton(p, 'Send');
    await p.waitForSelector('[data-saved-draft]');
    assert.equal(
      await p.$eval('[data-saved-draft]', (el) => el.value),
      'Keep this draft across sign-in',
      'Review E Point 4: unsent draft visible and copyable when signed out',
    );
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-chat] textarea');
    assert.equal(
      await p.$eval('[data-your-ai-chat] textarea', (el) => el.value),
      'Keep this draft across sign-in',
      'Review E Point 4: unsent draft restored after returning',
    );
    await p.evaluate(() => {
      const ta = document.querySelector('[data-your-ai-chat] textarea');
      if (ta) {
        const setter = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set;
        setter.call(ta, '');
        ta.dispatchEvent(new Event('input', { bubbles: true }));
      }
    });

    // Left while sending: the message had arrived, so it does not come back as unsent
    const leaveText = 'Sent just before leaving';
    await p.type('[data-your-ai-chat] textarea', leaveText);
    swallowNextSendAnswer = true;
    await clickButton(p, 'Send');
    for (let i = 0; i < 50 && chatMessages[chatMessages.length - 1].text !== leaveText; i += 1) await pause(20);
    assert.equal(
      await p.evaluate(() => document.activeElement?.tagName),
      'TEXTAREA',
      'the box keeps the focus after a tap on Send',
    );
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForFunction((t) => [...document.querySelectorAll('[data-chat-msg]')].some((el) => el.innerText.includes(t)), {}, leaveText);
    assert.equal(await p.$eval('[data-your-ai-chat] textarea', (el) => el.value), '', 'an arrived message is not unsent text');

    // Left while sending and it had not arrived: the text is back and goes out under the same id
    await p.type('[data-your-ai-chat] textarea', 'Not there yet');
    nextSend401 = true;
    await clickButton(p, 'Send');
    await p.waitForSelector('[data-saved-draft]');
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === 'Not there yet');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === '');
    assert.equal(sentClientIds.at(-1), sentClientIds.at(-2), 'the second try keeps the clientId');

    // Review E Point 5: loading error card has Try again
    failLists = true;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForFunction(() => document.body.innerText.includes('Please try again in a moment.'));
    failLists = false;
    await clickButton(p, 'Try again');
    await p.waitForSelector('[data-chat-msg="ai"]');

    // Review E Point 6: long history second-page failure retries once, shows incomplete notice + Try again
    const backupMsgs = [...chatMessages];
    const backupSeq = seqCounter;
    chatMessages = [];
    for (let i = 1; i <= 55; i += 1) {
      chatMessages.push({
        id: `00000000-0000-4000-8000-${String(1000 + i).padStart(12, '0')}`,
        seq: i,
        author: i % 2 === 1 ? 'owner' : 'ai',
        text: `History line ${i}`,
        replyTo: null,
        createdAt: new Date().toISOString(),
      });
    }
    failSecondPageCount = 2;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-history-incomplete]');
    assert.ok(
      (await p.$eval('[data-history-incomplete]', (el) => el.innerText)).includes('Some newer messages could not be loaded.'),
      'Review E Point 6: incomplete history notice shown',
    );
    await clickButton(p, 'Try again');
    await p.waitForFunction(() => !document.querySelector('[data-history-incomplete]') && document.body.innerText.includes('History line 55'));
    // The line also goes away when an ordinary list brings the rest
    failSecondPageCount = 2;
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-history-incomplete]');
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForFunction(() => !document.querySelector('[data-history-incomplete]') && document.body.innerText.includes('History line 55'));
    chatMessages = backupMsgs;
    seqCounter = backupSeq;

    // A list asked for before the last message went out must not end the waiting for that message
    chatOpen = true;
    chatWaiting = true;
    settingsState = { ...settingsState, paused: false };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-waiting]');
    holdNextList = true;
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    for (let i = 0; i < 50 && !heldList; i += 1) await pause(50);
    assert.ok(heldList, 'a list is on its way');
    await p.type('[data-your-ai-chat] textarea', 'And AMD');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === '');
    const beforeOld = listAfterCalls.length;
    await heldList.respond({
      status: 200,
      contentType: 'application/json',
      body: JSON.stringify({ messages: [], unread: 0, wake: settingsState.wake, open: true, waiting: false, timedOut: false }),
    });
    await pause(300);
    assert.ok(await p.$('[data-chat-waiting]'), 'still waiting for the message just sent');
    for (let i = 0; i < 100 && listAfterCalls.length === beforeOld; i += 1) await pause(100);
    assert.ok(listAfterCalls.length > beforeOld, 'asks again after an outdated list');

    // 9. Clear conversation with confirmation + Escape
    chatWaiting = false;
    for (let i = 0; i < 12; i += 1) {
      seqCounter += 1;
      chatMessages.push({
        id: `00000000-0000-4000-8000-${String(seqCounter).padStart(12, '0')}`,
        seq: seqCounter,
        author: 'owner',
        text: `Older note ${i + 1}`,
        replyTo: null,
        createdAt: new Date().toISOString(),
      });
    }
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('button[aria-label="Chat menu"]');
    await p.$eval('button[aria-label="Chat menu"]', (el) => el.click());
    await clickButton(p, 'Clear conversation');
    await p.waitForSelector('[data-clear-confirm]');
    await pause(150);
    const question = await p.$eval('[data-clear-confirm]', (el) => {
      const card = el.getBoundingClientRect();
      const footer = document.querySelector('[data-your-ai-chat] form')?.getBoundingClientRect();
      return { top: card.top, bottom: card.bottom, end: footer ? footer.top : window.innerHeight };
    });
    assert.ok(question.top >= 0 && question.bottom <= question.end + 1, `the question is in view in a long chat: ${JSON.stringify(question)}`);
    if (shots) await p.screenshot({ path: `${shots}/5g-clear-long-phone.png` });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('[data-clear-confirm]'));
    await p.$eval('button[aria-label="Chat menu"]', (el) => el.click());
    await clickButton(p, 'Clear conversation');
    await p.waitForSelector('[data-clear-confirm]');
    await clickButton(p, 'Clear');
    await p.waitForSelector('[data-chat-suggestions]');

    // Back on a phone's list, an answer that arrives stays unread until the conversation is opened again
    await p.setViewport(phone);
    await p.type('[data-your-ai-chat] textarea', 'Anything on TSLA?');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('[data-your-ai-chat] textarea')?.value === '');
    await p.click('button[aria-label="Back to all chats"]');
    // The list slides over the conversation, which stays underneath: look at what is on top.
    const onTop = (selector) =>
      p.waitForFunction((s) => document.elementFromPoint(window.innerWidth / 2, window.innerHeight / 2)?.closest(s), {}, selector);
    await onTop('#chat-room-navigation');
    seqCounter += 1;
    chatMessages.push({
      id: `00000000-0000-4000-8000-${String(seqCounter).padStart(12, '0')}`,
      seq: seqCounter,
      author: 'ai',
      text: 'TSLA came up twice in Social.',
      replyTo: null,
      createdAt: new Date().toISOString(),
    });
    chatWaiting = false;
    settingsState = { ...settingsState, unread: 1 };
    await pause(6000);
    assert.ok(!readCalls.includes(seqCounter), 'an answer nobody saw is not marked read');
    await p.$eval('[data-your-ai-dm]', (el) => el.click());
    await onTop('[data-your-ai-chat]');
    await p.waitForFunction(() => [...document.querySelectorAll('[data-chat-msg="ai"]')].some((el) => el.textContent.includes('TSLA came up twice')));
    for (let i = 0; i < 50 && !readCalls.includes(seqCounter); i += 1) await pause(100);
    assert.ok(readCalls.includes(seqCounter), 'read once it is on screen');

    // 10. The guide to connecting a Grok Bot is a page of the chat
    const guideFits = () =>
      p.evaluate(() => {
        const page = document.querySelector('[data-grok-bot-guide]');
        return page.scrollWidth <= page.clientWidth && document.documentElement.scrollWidth <= window.innerWidth;
      });
    for (const [name, viewport, theme] of [['desktop', desktop, 'light'], ['phone', phone, 'dark'], ['narrow', narrow, 'light']]) {
      await p.setViewport(viewport);
      await setTheme(p, theme);
      await p.goto(base + '/chat?page=grok-bot', { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-grok-bot-guide] [data-grok-video-spot]');
      await pause(400);
      assert.ok(await guideFits(), `the guide does not scroll sideways: ${name}`);
      await p.waitForFunction(() => document.querySelector('[data-grok-video-spot] video').networkState === 1);
      if (shots) await pause(1000).then(() => p.screenshot({ path: `${shots}/6-guide-${name}.png` }));
      if (name !== 'narrow') {
        await p.$eval('[data-grok-bot-guide]', (page) => {
          page.scrollTop += page.querySelectorAll('li img')[6].getBoundingClientRect().top - 120;
        });
        await p.waitForFunction(() => [...document.querySelectorAll('[data-grok-bot-guide] li img')].slice(6, 8).every((i) => i.complete && i.naturalWidth > 0));
        await pause(200);
        if (shots) await p.screenshot({ path: `${shots}/6-guide-${name}-step.png` });
      }
    }
    // The video: nothing of it is loaded before Play, and its captions come from this site
    const video = await p.$eval('[data-grok-video-spot] video', (v) => ({ preload: v.preload, network: v.networkState, track: v.querySelector('track').src, poster: v.poster }));
    assert.equal(video.preload, 'none');
    assert.notEqual(video.network, 2, 'the video waits for Play');
    for (const [url, type] of [[video.track, /text\/vtt/], [video.poster, /image\/webp/]]) {
      const answer = await p.evaluate((u) => fetch(u).then((r) => ({ status: r.status, type: r.headers.get('content-type') })), url);
      assert.equal(answer.status, 200, url);
      assert.match(answer.type, type);
    }
    await p.setViewport(phone);
    await p.$$eval('[data-grok-bot-guide] li img', (els) => els[7].closest('button').click());
    await p.waitForSelector('[data-grok-bot-guide] dialog[open] img');
    await pause(300);
    assert.ok(await p.$eval('[data-grok-bot-guide] dialog img', (i) => i.getBoundingClientRect().width >= 340), 'a phone picture fills the screen');
    if (shots) await p.screenshot({ path: `${shots}/6-guide-larger-phone.png` });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('[data-grok-bot-guide] dialog[open]'));
    await p.$$eval('[data-grok-bot-guide] li img', (els) => els[6].closest('button').click());
    await p.waitForSelector('[data-grok-bot-guide] dialog[open] img');
    await pause(300);
    const wide = await p.$eval('[data-grok-bot-guide] dialog img', (i) => ({ width: i.getBoundingClientRect().width, left: i.parentElement.scrollLeft, room: i.parentElement.scrollWidth - i.parentElement.clientWidth }));
    assert.ok(wide.width > 900 && wide.room > 500, 'a computer picture is larger than the phone and scrolls sideways');
    assert.ok(Math.abs(wide.left - wide.room / 2) < 3, `it starts at the middle ${JSON.stringify(wide)}`);
    if (shots) await p.screenshot({ path: `${shots}/6-guide-larger-computer-on-phone.png` });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('[data-grok-bot-guide] dialog[open]'));

    console.log('PASS chat-your-ai-talk:on');
  }

  assert.deepEqual(errors, [], 'no uncaught page errors');
} finally {
  await browser.close();
}
