import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';

const baseUrl = 'http://localhost:3266';
// CI sets CHAT_TIMING_SCALE for its slower runners; every wait budget below follows it.
const SCALE = Number(process.env.CHAT_TIMING_SCALE) || 1;
const browser = await puppeteer.launch({
  executablePath: '/usr/bin/chromium',
  headless: true,
  args: ['--no-sandbox'],
});

try {
  const errors = [];

  async function login(email, width = 1440) {
    const context = await browser.createBrowserContext();
    const page = await context.newPage();
    page.on('pageerror', (err) => errors.push(err.message));
    await page.setViewport({ width, height: 900 });
    await page.goto(`${baseUrl}/login?next=%2Fchat`, {
      waitUntil: 'domcontentloaded',
      timeout: 60000,
    });
    await page.waitForSelector('#li-email');
    await page.reload({ waitUntil: 'networkidle0' });
    await page.type('#li-email', email);
    await page.type('#li-password', 'demo-only');
    await page.click('button[type=submit]');
    await page.waitForSelector('textarea[aria-label="Message LB"]');
    await page.waitForSelector('button[aria-label^="Chat notifications,"]');
    return page;
  }

  // The send limiter allows one message every moment or so; retry instead of sleeping before each post.
  async function post(page, room, body) {
    const end = Date.now() + 15000 * SCALE;
    for (;;) {
      const result = await page.evaluate(
        async ({ room, body }) => {
          const response = await fetch('/api/chat', {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ action: 'send', room, body, clientId: crypto.randomUUID() }),
          });
          return { status: response.status, data: await response.json() };
        },
        { room, body },
      );
      if (result.status === 429 && Date.now() < end) {
        await new Promise((r) => setTimeout(r, 300));
        continue;
      }
      assert.equal(result.status, 200, JSON.stringify(result));
      return result.data.message.id;
    }
  }

  async function readActivity(page) {
    return page.evaluate(async () => (await fetch('/api/chat/activity?why=test')).json());
  }

  // After a room change or reload the bell can be on screen before React has wired its click, so
  // keep clicking (only once it is wired and still closed) until the panel is there.
  async function openBell(page) {
    await page.waitForFunction(
      () => {
        if (document.querySelector('section[aria-label="Chat notifications"]')) return true;
        const b = document.querySelector('button[aria-label^="Chat notifications,"]');
        if (
          b &&
          b.getAttribute('aria-expanded') !== 'true' &&
          Object.keys(b).some((k) => k.startsWith('__reactProps$'))
        )
          b.click();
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

  // Clicks the box and waits for the save, then for the bell's re-read to show the new state
  // (the box is driven by the server's answer, so it flips only once that read lands).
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
      (text, expected) => {
        const panel = document.querySelector('section[aria-label="Chat notifications"]');
        const label = Array.from(panel?.querySelectorAll('label') || []).find((el) =>
          el.textContent?.includes(text),
        );
        const input = label?.querySelector('input[type="checkbox"]');
        return !!input && !input.disabled && input.checked === expected;
      },
      { timeout: 20000 * SCALE },
      labelText,
      expected,
    );
  }

  // The fixture has no live room transport for API posts, so the bell would only catch up on its
  // slow safety-net timer. Nudge the activity read (as chat-notification-list-browser.mjs does)
  // until the condition holds.
  async function waitNudged(page, what, fn, ...args) {
    const end = Date.now() + 20000 * SCALE;
    for (;;) {
      if (await page.evaluate(fn, ...args)) return;
      assert.ok(Date.now() < end, `Timed out waiting for ${what}`);
      await page.evaluate(() => window.dispatchEvent(new Event('chat-activity-refresh')));
      await new Promise((r) => setTimeout(r, 400));
    }
  }
  const bellCount = () =>
    Number(
      document
        .querySelector('button[aria-label^="Chat notifications,"]')
        ?.getAttribute('aria-label')
        ?.match(/(\d+) room alerts/)?.[1] ?? -1,
    );
  const bellHasRow = (text) =>
    [...document.querySelectorAll('section[aria-label="Chat notifications"] article')].some((n) =>
      n.textContent?.includes(text),
    );
  const toastCount = (page) =>
    page.evaluate(() => document.querySelectorAll('[data-chat-toast]').length);

  const alice = await login('alice@example.test', 1440);
  const bob = await login('bob@example.test', 1440);

  // Verify defaults, and wait until Alice's own bell has loaded its first activity (the toast
  // baseline) before anything new arrives.
  const initialActivity = await readActivity(alice);
  assert.deepEqual(initialActivity.toastPreferences, { mentions: false, webinar: true, superstar: true, club: false });
  const initialMentionCount = initialActivity.mentionCount;
  await alice.waitForSelector('[role="status"][data-chat-toasts]');
  await alice.waitForFunction(
    (expected, count) => new Function(`return (${count})()`)() === expected,
    { timeout: 20000 * SCALE },
    initialMentionCount,
    bellCount.toString(),
  );

  // 1. With defaults (mentions off), a mention from Bob in another room (social) shows no toast.
  await post(bob, 'social', '@Alice default off mention');
  await waitNudged(
    alice,
    'the bell to count the default-off mention',
    (expected, count) => new Function(`return (${count})()`)() >= expected,
    initialMentionCount + 1,
    bellCount.toString(),
  );
  // Open the bell and wait for the mention's row: by then the toast code has seen that same list.
  await openBell(alice);
  await waitNudged(alice, 'the default-off mention row', bellHasRow, 'default off mention');
  assert.equal(await toastCount(alice), 0, 'Expected no toast while mentions pop-up alerts are off');

  // 2. Check default states, tick "Mentions and DMs from other rooms", and close the bell.
  assert.equal((await findCheckboxState(alice, 'Mentions and DMs from other rooms'))?.checked, false);
  assert.equal((await findCheckboxState(alice, 'A webinar going live'))?.checked, true);
  await toggleCheckbox(alice, 'Mentions and DMs from other rooms', true);
  assert.equal((await findCheckboxState(alice, 'Mentions and DMs from other rooms'))?.checked, true);
  assert.deepEqual((await readActivity(alice)).toastPreferences, { mentions: true, webinar: true, superstar: true, club: false });
  await alice.click('button[aria-label="Close chat notifications"]');
  await alice.waitForFunction(() => !document.querySelector('section[aria-label="Chat notifications"]'));
  assert.equal(await toastCount(alice), 0, 'Turning the setting on must not toast the earlier mention');

  // 3. A new mention in another room shows a toast with the author and preview; clicking opens that room.
  const toastMessageId = await post(bob, 'social', '@Alice toast preview check');
  await waitNudged(alice, 'the mention toast', () => !!document.querySelector('[data-chat-toast="mentions"]'));
  const toastText = await alice.$eval('[data-chat-toast="mentions"]', (el) => el.textContent || '');
  assert.ok(toastText.includes('Bob in Social'), `Unexpected toast title: ${toastText}`);
  assert.ok(toastText.includes('toast preview check'), `Unexpected toast preview: ${toastText}`);
  assert.equal(await toastCount(alice), 1, 'Expected exactly one toast');
  if (process.env.CHAT_TOAST_SHOT) await alice.screenshot({ path: process.env.CHAT_TOAST_SHOT });

  // Click the toast body (first button, not the dismiss button) and verify it opens Social at that message.
  await alice.click('[data-chat-toast="mentions"] button:not([aria-label="Dismiss notification"])');
  await alice.waitForFunction(
    (id) => location.search.includes('room=social') && location.hash === `#chat-message-${id}`,
    { timeout: 20000 * SCALE },
    toastMessageId,
  );
  await alice.waitForSelector('textarea[aria-label="Message Social"]');
  await alice.waitForSelector('[role="status"][data-chat-toasts]');
  assert.equal(await toastCount(alice), 0, 'The clicked toast goes away');

  // 4. Prove toasts are live on this page state, then verify a same-room mention shows none.
  const socialBaseline = (await readActivity(alice)).mentionCount;
  await alice.waitForFunction(
    (expected, count) => new Function(`return (${count})()`)() === expected,
    { timeout: 20000 * SCALE },
    socialBaseline,
    bellCount.toString(),
  );
  await post(bob, 'main', '@Alice confirm toasts live');
  await waitNudged(
    alice,
    'the other-room proof toast',
    () => !!document.querySelector('[data-chat-toast="mentions"]'),
  );
  const proofText = await alice.$eval('[data-chat-toast="mentions"]', (el) => el.textContent || '');
  assert.ok(proofText.includes('Bob in LB'), `Unexpected proof toast title: ${proofText}`);
  assert.ok(proofText.includes('confirm toasts live'), `Unexpected proof toast preview: ${proofText}`);
  await alice.click('[data-chat-toast="mentions"] button[aria-label="Dismiss notification"]');
  await alice.waitForFunction(() => document.querySelectorAll('[data-chat-toast]').length === 0, {
    timeout: 5000 * SCALE,
  });

  await post(bob, 'social', '@Alice same room quiet');
  await openBell(alice);
  await waitNudged(alice, 'the same-room mention row', bellHasRow, 'same room quiet');
  assert.equal(await toastCount(alice), 0, 'Expected no toast for a mention in the currently open room');

  // 5. Checkbox state survives a reload.
  await alice.reload({ waitUntil: 'domcontentloaded' });
  await openBell(alice);
  // The boxes show the defaults until the reloaded page's first activity read lands, so wait for
  // the saved state rather than reading the box the moment the panel opens.
  assert.deepEqual((await readActivity(alice)).toastPreferences, { mentions: true, webinar: true, superstar: true, club: false });
  await alice.waitForFunction(
    (text) => {
      const panel = document.querySelector('section[aria-label="Chat notifications"]');
      const label = Array.from(panel?.querySelectorAll('label') || []).find((el) =>
        el.textContent?.includes(text),
      );
      return label?.querySelector('input[type="checkbox"]')?.checked === true;
    },
    { timeout: 20000 * SCALE },
    'Mentions and DMs from other rooms',
  );
  assert.equal((await findCheckboxState(alice, 'A webinar going live'))?.checked, true);

  // 6. On a phone (390x844, touch) the pop-up is really on screen, not only in the page: the phone's
  // list and conversation are layers of their own, and the pop-up used to be drawn behind both.
  // Alice's computer page is closed first, so that it cannot read the mentions below before the phone sees them.
  await alice.close();
  const phoneContext = await browser.createBrowserContext();
  const phone = await phoneContext.newPage();
  phone.on('pageerror', (err) => errors.push(err.message));
  await phone.setViewport({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await phone.goto(`${baseUrl}/login?next=%2Fchat`, { waitUntil: 'domcontentloaded', timeout: 60000 });
  await phone.waitForSelector('#li-email');
  await phone.reload({ waitUntil: 'networkidle0' });
  await phone.type('#li-email', 'alice@example.test');
  await phone.type('#li-password', 'demo-only');
  await phone.click('button[type=submit]');
  // A phone opens on the list of rooms.
  await phone.waitForSelector('[data-phone="true"][data-nav-open="true"]', { timeout: 60000 * SCALE });
  await phone.waitForSelector('[role="status"][data-chat-toasts]');
  const phoneBaseline = (await readActivity(phone)).mentionCount;
  await phone.waitForFunction(
    (expected, count) => new Function(`return (${count})()`)() === expected,
    { timeout: 20000 * SCALE },
    phoneBaseline,
    bellCount.toString(),
  );

  // Where the pop-up is, what is drawn on top at its centre, and the sizes a finger needs.
  const phoneToast = (page, composerLabel) =>
    page.evaluate((composerLabel) => {
      const toast = document.querySelector('[data-chat-toast]');
      const box = (el) => {
        const r = el.getBoundingClientRect();
        return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height };
      };
      const onScreen = (el) => {
        const r = el.getBoundingClientRect();
        return r.width > 0 && getComputedStyle(el).visibility === 'visible' && r.right > 0 && r.left < innerWidth;
      };
      const rect = box(toast);
      const top = document.elementFromPoint(rect.left + rect.width / 2, rect.top + rect.height / 2);
      // The top bar's buttons (the list's bell and menu; a room's back arrow, DMs and info): the ones
      // on screen that start in the first 60px. The pop-up must start under the lowest of them.
      const barButtons = [...document.querySelectorAll('button, a')]
        .filter((el) => !toast.contains(el) && onScreen(el) && el.getBoundingClientRect().top < 60 && el.getBoundingClientRect().bottom > 0)
        .filter((el) => { const r = el.getBoundingClientRect(); const at = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return !!at && (el.contains(at) || at.contains(el)); });
      const barBottom = barButtons.length ? Math.max(...barButtons.map((el) => el.getBoundingClientRect().bottom)) : null;
      const composer = composerLabel ? document.querySelector(`textarea[aria-label="${composerLabel}"]`) : null;
      return {
        rect,
        viewport: innerWidth,
        onTop: !!top && toast.contains(top),
        covering: top && !toast.contains(top) ? `${top.tagName.toLowerCase()}.${String(top.className).slice(0, 60)}` : null,
        body: box(toast.querySelector('button:not([aria-label="Dismiss notification"]), a')),
        close: box(toast.querySelector('button[aria-label="Dismiss notification"]')),
        barBottom,
        composer: composer ? box(composer) : null,
      };
    }, composerLabel ?? null);
  function assertPhoneToast(info, where) {
    assert.ok(info.onTop, `${where}: the pop-up is drawn behind ${info.covering}`);
    assert.ok(info.rect.left >= 0 && info.rect.right <= info.viewport, `${where}: the pop-up runs off the screen: ${JSON.stringify(info.rect)}`);
    assert.ok(info.barBottom !== null, `${where}: no top bar buttons on screen to measure by`);
    assert.ok(info.rect.top >= info.barBottom, `${where}: the pop-up overlaps the top bar: ${JSON.stringify([info.rect, info.barBottom])}`);
    assert.ok(info.close.width >= 44 && info.close.height >= 44, `${where}: the X is smaller than 44px: ${JSON.stringify(info.close)}`);
    assert.ok(info.body.height >= 44, `${where}: the pop-up's body is shorter than 44px: ${JSON.stringify(info.body)}`);
  }

  // 6a. On the list: a mention in Social pops up on top; a tap on it opens Social at that message.
  const phoneListMessageId = await post(bob, 'social', '@Alice phone list toast');
  await waitNudged(phone, 'the phone list toast', () => !!document.querySelector('[data-chat-toast="mentions"]'));
  // The pop-up slides in for 180ms; measure it once it has settled.
  await new Promise((r) => setTimeout(r, 400));
  const onList = await phoneToast(phone);
  assertPhoneToast(onList, 'phone list');
  if (process.env.CHAT_TOAST_PHONE_LIST_SHOT) await phone.screenshot({ path: process.env.CHAT_TOAST_PHONE_LIST_SHOT });
  await phone.touchscreen.tap(onList.body.left + 60, onList.body.top + onList.body.height / 2);
  await phone.waitForFunction(
    (id) => location.search.includes('room=social') && location.hash === `#chat-message-${id}`,
    { timeout: 20000 * SCALE },
    phoneListMessageId,
  );
  await phone.waitForSelector('[data-phone="true"][data-nav-open="false"]', { timeout: 20000 * SCALE });
  await phone.waitForSelector('textarea[aria-label="Message Social"]');
  assert.equal(await toastCount(phone), 0, 'The tapped phone toast goes away');

  // 6b. Inside a room: a mention from another room pops up on top, clear of the top bar (the back
  // button) and of the message box; a tap on its X closes it and the room stays open.
  await phone.waitForSelector('[role="status"][data-chat-toasts]');
  const phoneRoomBaseline = (await readActivity(phone)).mentionCount;
  await phone.waitForFunction(
    (expected, count) => new Function(`return (${count})()`)() === expected,
    { timeout: 20000 * SCALE },
    phoneRoomBaseline,
    bellCount.toString(),
  );
  await post(bob, 'main', '@Alice phone room toast');
  await waitNudged(phone, 'the phone room toast', () => !!document.querySelector('[data-chat-toast="mentions"]'));
  await new Promise((r) => setTimeout(r, 400));
  const inRoom = await phoneToast(phone, 'Message Social');
  assertPhoneToast(inRoom, 'phone room');
  assert.ok(inRoom.composer, 'phone room: no message box to measure');
  assert.ok(inRoom.rect.bottom <= inRoom.composer.top, `phone room: the pop-up covers the message box: ${JSON.stringify([inRoom.rect, inRoom.composer])}`);
  const phoneRoomText = await phone.$eval('[data-chat-toast="mentions"]', (el) => el.textContent || '');
  assert.ok(phoneRoomText.includes('Bob in LB') && phoneRoomText.includes('phone room toast'), `Unexpected phone toast: ${phoneRoomText}`);
  if (process.env.CHAT_TOAST_PHONE_ROOM_SHOT) await phone.screenshot({ path: process.env.CHAT_TOAST_PHONE_ROOM_SHOT });
  await phone.touchscreen.tap(inRoom.close.left + inRoom.close.width / 2, inRoom.close.top + inRoom.close.height / 2);
  await phone.waitForFunction(() => document.querySelectorAll('[data-chat-toast]').length === 0, {
    timeout: 5000 * SCALE,
  });
  assert.ok(await phone.evaluate(() => location.search.includes('room=social')), 'Closing a phone toast must not leave the room');
  assert.ok(await phone.$('[data-phone="true"][data-nav-open="false"]'), 'Closing a phone toast must keep the conversation open');
  console.log(
    'PASS in-app toasts on a phone: on the list and inside a room the pop-up is on top, under the top bar, clear of the message box, with 44px targets; a tap opens the room at the message; the X closes it.',
  );

  assert.deepEqual(errors, []);
  console.log(
    'PASS in-app toasts: default mentions off shows none; enabling mentions shows toast for other room with author/preview and click opens room; open room shows none; checkbox persists across reload; no page errors.',
  );
} finally {
  await browser.close();
}
