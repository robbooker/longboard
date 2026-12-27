// Private chat with Your AI (/chat/your-ai/chat) and wake-up setup browser test against the shared fixture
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
    let nextDeliveryOverride = null;
    let nextList403 = null;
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
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify({ delivery: 'accepted' }) });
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
          const slice = chatMessages.filter((m) => m.seq > after);
          const payload = {
            messages: slice,
            unread: settingsState.unread,
            wake: settingsState.wake,
            open: chatOpen,
            waiting: chatWaiting,
            timedOut: chatTimedOut,
            ...(nextKnockIn !== undefined ? { knockIn: nextKnockIn } : {}),
          };
          nextKnockIn = undefined;
          req.respond({ status: 200, contentType: 'application/json', body: JSON.stringify(payload) });
          return;
        }
        if (body.send) {
          sentClientIds.push(body.send.clientId);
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
    await p.goto(base + '/chat/your-ai', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-your-ai-unread]');
    assert.equal(await p.$eval('[data-your-ai-unread]', (el) => el.textContent.trim()), '2');

    // Open wake-up form, save address & key, verify key is password + cleared + never in storage
    await clickButton(p, 'Set up wake-up');
    await p.waitForSelector('[data-your-ai-wake]');
    assert.equal(await p.$eval('input[name="wake-key"]', (el) => el.type), 'password');
    assert.equal(await p.$eval('input[name="wake-key"]', (el) => el.autocomplete), 'new-password');
    await p.type('input[name="wake-address"]', 'https://grokbot.example/wake/91c4');
    await p.type('input[name="wake-key"]', 'super-secret-key-48f9');
    if (shots) await p.screenshot({ path: `${shots}/4a-wake-phone.png` });
    await clickButton(p, 'Save');
    await p.waitForFunction(() => document.body.innerText.includes('Saved. Send a test'));
    assert.equal(await p.$eval('input[name="wake-key"]', (el) => el.value), '', 'key cleared after save');
    const storageDump = await p.evaluate(() => JSON.stringify({ l: { ...localStorage }, s: { ...sessionStorage } }));
    assert.ok(!storageDump.includes('super-secret-key-48f9'), 'key never stored in browser storage');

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

    // 2. First visit on /chat/your-ai/chat (5a)
    settingsState = { ...settingsState, wake: null };
    await p.goto(base + '/chat/your-ai/chat', { waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-suggestions]');
    const sugText = await p.$eval('[data-chat-suggestions]', (el) => el.innerText);
    assert.ok(sugText.includes('Catch me up'));
    assert.ok(sugText.includes('What did the rooms say about ...'));
    assert.ok(sugText.includes('Which stocks made the Gainers list today'));
    if (shots) await p.screenshot({ path: `${shots}/5a-first-visit-phone.png` });

    if (shots) {
      await setTheme(p, 'dark');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-suggestions]');
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.getAttribute('data-theme') === 'dark');
      await pause(100);
      await p.screenshot({ path: `${shots}/5a-first-visit-dark-phone.png` });
      await setTheme(p, 'light');
      await p.reload({ waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-chat-suggestions]');
    }

    // 3. Review D Point 2: failed suggestion puts text into composer and different suggestion gets new clientId
    failNextSend = true;
    await clickButton(p, 'Catch me up');
    await p.waitForFunction(() => document.querySelector('textarea')?.value === 'Catch me up');
    const failedSuggestionCid = sentClientIds.at(-1);

    // 3b. No wake-up address: sending shows calm polling note + quiet link, and header says "Private to you" (Point 4)
    await clickButton(p, 'Which stocks made the Gainers list today');
    await p.waitForSelector('[data-chat-waiting]');
    assert.notEqual(sentClientIds.at(-1), failedSuggestionCid, 'different suggestion gets a new clientId');
    assert.equal(await p.$eval('[data-chat-sub]', (el) => el.innerText.trim()), 'Private to you', 'header says Private to you without wake');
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
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.getAttribute('data-theme') === 'dark');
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
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.getAttribute('data-theme') === 'dark');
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
    await p.type('textarea', 'Check SMCI notes');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.body.innerText.includes('Please try again in a moment.'));
    assert.equal(await p.$eval('textarea', (el) => el.value), 'Check SMCI notes', 'draft kept after failed send');
    const firstCid = sentClientIds.at(-1);
    nextDeliveryOverride = 'failed';
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('textarea')?.value === '');
    assert.equal(sentClientIds.at(-1), firstCid, 'same clientId reused on retry');
    await p.waitForSelector('[data-wake-failed]');
    const wakeFailedText = await p.$eval('[data-wake-failed]', (el) => el.innerText);
    assert.ok(wakeFailedText.includes('Could not wake Robin. It will see this the next time it checks the Booker App.'), 'Point 4 wake failed copy');
    assert.equal(await p.$eval('[data-chat-sub]', (el) => el.innerText.trim()), 'Private to you', 'Point 4 header says Private to you on failed wake');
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
    nextList403 = 'Your AI is paused. Resume it first.';
    await p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
    await p.waitForSelector('[data-chat-closed]');
    assert.ok((await p.$eval('[data-chat-closed]', (el) => el.innerText)).includes('Your AI is paused. Resume it first.'), 'Point 3: 403 sentence shown in closed bar');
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
      await p.waitForFunction(() => document.querySelector('[data-your-ai-chat]')?.getAttribute('data-theme') === 'dark');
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

    // 8. Paused / closed state: history readable, composer replaced by one sentence
    chatOpen = false;
    chatWaiting = false;
    chatTimedOut = false;
    settingsState = { ...settingsState, paused: true };
    await p.reload({ waitUntil: 'domcontentloaded' });
    await p.waitForSelector('[data-chat-closed]');
    assert.equal(await p.$('textarea'), null, 'no composer when closed');
    assert.ok((await p.$$('[data-chat-msg]')).length >= 2, 'history still readable when paused');
    if (shots) {
      await p.screenshot({ path: `${shots}/5f-closed-phone.png` });
      await p.setViewport(desktop);
      await pause(100);
      await p.screenshot({ path: `${shots}/5f-closed-desktop.png` });
      await p.setViewport(phone);
    }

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
    await p.type('textarea', 'And AMD');
    await clickButton(p, 'Send');
    await p.waitForFunction(() => document.querySelector('textarea')?.value === '');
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
    await p.click('button[aria-label="Chat menu"]');
    await clickButton(p, 'Clear conversation');
    await p.waitForSelector('[data-clear-confirm]');
    await pause(150);
    const question = await p.$eval('[data-clear-confirm]', (el) => {
      const card = el.getBoundingClientRect();
      const footer = document.querySelector('form')?.getBoundingClientRect();
      return { top: card.top, bottom: card.bottom, end: footer ? footer.top : window.innerHeight };
    });
    assert.ok(question.top >= 0 && question.bottom <= question.end + 1, `the question is in view in a long chat: ${JSON.stringify(question)}`);
    if (shots) await p.screenshot({ path: `${shots}/5g-clear-long-phone.png` });
    await p.keyboard.press('Escape');
    await p.waitForFunction(() => !document.querySelector('[data-clear-confirm]'));
    await p.click('button[aria-label="Chat menu"]');
    await clickButton(p, 'Clear conversation');
    await p.waitForSelector('[data-clear-confirm]');
    await clickButton(p, 'Clear');
    await p.waitForSelector('[data-chat-suggestions]');

    console.log('PASS chat-your-ai-talk:on');
  }

  assert.deepEqual(errors, [], 'no uncaught page errors');
} finally {
  await browser.close();
}
