// #601: clicking an unread room, folded section header, or DM lower in the scrolled sidebar must
// keep the sidebar's scroll position instead of jumping back to the top.
// Synthetic accounts and data only (localhost:3601, database 127.0.0.1:54801).
// CHAT_SHOT_DIR=<dir> saves screenshots (CHAT_SHOT_PHASE defaults to 'after').
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3601';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54801';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));

const shots = process.env.CHAT_SHOT_DIR || '';
const shotPhase = process.env.CHAT_SHOT_PHASE || 'after';
if (shots) mkdirSync(shots, { recursive: true });

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  return JSON.parse(text);
};
const sql = (text, args = [], broadcast) => control('sql', { sql: text, args, broadcast });
const {
  people: [alice, bob],
} = await control('identity');
await sql("update profiles set role='admin' where id=$1 returning id", [bob.id]);

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const desktop = { width: 1280, height: 520, isMobile: false, hasTouch: false };
const phone = { width: 390, height: 600, isMobile: true, hasTouch: true };

const say = (room, body) =>
  sql(
    "insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Bob',$2,$3) returning *",
    [bob.member.id, body, room],
    'longboard_chat_messages',
  );

const refreshActivity = (p) => p.evaluate(() => window.dispatchEvent(new Event('chat-activity-refresh')));
const foldSel = (group) => `#chat-room-navigation [data-sidebar-fold="${group}"]`;
const roomSel = (slug) => `#chat-room-navigation a[href^="/chat?room=${slug}"]`;

const shot = async (p, name) => {
  if (!shots) return;
  await pause(300);
  await p.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await p.screenshot({ path: join(shots, `${name}.png`) });
};

const navMetrics = (p) =>
  p.evaluate(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) return null;
    return { scrollTop: nav.scrollTop, scrollHeight: nav.scrollHeight, clientHeight: nav.clientHeight };
  });

const scrollNavTo = (p, targetTop) =>
  p.evaluate((y) => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) throw new Error('No visible #chat-room-navigation');
    nav.scrollTop = y;
    return { scrollTop: nav.scrollTop, scrollHeight: nav.scrollHeight, clientHeight: nav.clientHeight };
  }, targetTop);

const scrollTargetIntoView = (p, selector) =>
  p.evaluate((sel) => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) throw new Error('No visible #chat-room-navigation');
    const el = [...nav.querySelectorAll(sel)].find((e) => e.checkVisibility());
    if (!el) throw new Error(`Missing visible target in nav: ${sel}`);
    const navRect = nav.getBoundingClientRect();
    const elRect = el.getBoundingClientRect();
    const desired = nav.scrollTop + (elRect.top - navRect.top) - nav.clientHeight / 2 + elRect.height / 2;
    nav.scrollTop = Math.max(0, Math.min(nav.scrollHeight - nav.clientHeight, Math.round(desired)));
    return { scrollTop: nav.scrollTop, scrollHeight: nav.scrollHeight, clientHeight: nav.clientHeight };
  }, selector);

const clickVisibleInNav = async (p, selector) => {
  const box = await p.evaluate((sel) => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) return null;
    const el = [...nav.querySelectorAll(sel)].find((e) => e.checkVisibility());
    if (!el) return null;
    const r = el.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2, w: r.width, h: r.height };
  }, selector);
  assert.ok(box && box.w > 0 && box.h > 0, `visible nav target for ${selector}`);
  await p.mouse.click(box.x, box.y);
};

async function waitUnreadRoom(p, slug) {
  for (let i = 0; i < 60; i++) {
    const unread = await p.evaluate((sel) => {
      const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
      const el = nav?.querySelector(sel);
      return el?.getAttribute('data-unread') === 'true';
    }, `a[href^="/chat?room=${slug}"]`);
    if (unread) return;
    if (i % 8 === 7) await refreshActivity(p);
    await pause(250);
  }
  assert.fail(`Room ${slug} never showed unread badge`);
}

async function waitFoldUnread(p, group) {
  for (let i = 0; i < 60; i++) {
    const n = await p.evaluate((sel) => {
      const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
      const el = nav?.querySelector(sel);
      return Number(el?.querySelector('[data-fold-unread]')?.getAttribute('data-fold-unread') ?? 0);
    }, `[data-sidebar-fold="${group}"]`);
    if (n > 0) return n;
    if (i % 8 === 7) await refreshActivity(p);
    await pause(250);
  }
  assert.fail(`Folded group ${group} never showed unread badge`);
}

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const errors = [];

try {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(e.message));
  page.setDefaultTimeout(60000);
  await page.setViewport(desktop);

  // Sign in as Alice on LB (main), top of sidebar.
  await signIn(page, base, alice.email, {
    next: '/chat?room=main',
    composer: 'textarea[aria-label="Message LB"]',
  });
  await page.waitForSelector(foldSel('free'), { visible: true });
  await pause(500);

  // Confirm the sidebar actually scrolls at this small desktop viewport height.
  const initial = await navMetrics(page);
  assert.ok(initial, 'visible sidebar nav');
  assert.ok(
    initial.scrollHeight > initial.clientHeight + 120,
    `sidebar must scroll vertically (${JSON.stringify(initial)})`,
  );

  // Seed unread messages in rooms lower in the sidebar (social and developers under Community).
  await say('social', 'Unread alert in Social for scroll keep test');
  await say('developers', 'Unread alert in Developers for scroll keep test');
  await refreshActivity(page);
  await waitUnreadRoom(page, 'social');
  await waitUnreadRoom(page, 'developers');

  // 1. Desktop: scroll down to unread Social, click it, and verify scrollTop stays put.
  const beforeRoomClick = await scrollTargetIntoView(page, 'a[href^="/chat?room=social"]');
  assert.ok(beforeRoomClick.scrollTop >= 120, `scrolled down before clicking room (${beforeRoomClick.scrollTop})`);
  if (shotPhase === 'before') await shot(page, 'before-click-desktop');

  await clickVisibleInNav(page, 'a[href^="/chat?room=social"]');
  await page.waitForFunction(
    () => [...document.querySelectorAll('textarea[aria-label="Message Social"]')].some((e) => e.checkVisibility()),
  );
  // Wait a moment for room switch + unread read clearing to settle.
  await pause(700);

  const afterRoomClick = await navMetrics(page);
  if (shotPhase === 'before') await shot(page, 'before-fix-after-click-desktop');
  else await shot(page, 'after-fix-after-click-desktop');

  assert.ok(
    Math.abs(afterRoomClick.scrollTop - beforeRoomClick.scrollTop) <= 24,
    `desktop unread room click jumped sidebar scrollTop: before=${beforeRoomClick.scrollTop}, after=${afterRoomClick.scrollTop}`,
  );
  console.log(`PASS desktop unread room click kept scrollTop (${beforeRoomClick.scrollTop} -> ${afterRoomClick.scrollTop})`);

  // 2. Desktop: switch to a second unread room (developers), then switch back to the kept room (social).
  const beforeSecond = await scrollTargetIntoView(page, 'a[href^="/chat?room=developers"]');
  assert.ok(beforeSecond.scrollTop >= 120, `scrolled down before clicking second room (${beforeSecond.scrollTop})`);
  await clickVisibleInNav(page, 'a[href^="/chat?room=developers"]');
  await page.waitForFunction(
    () => [...document.querySelectorAll('textarea[aria-label="Message Developers"]')].some((e) => e.checkVisibility()),
  );
  await pause(600);
  const afterSecond = await navMetrics(page);
  assert.ok(
    Math.abs(afterSecond.scrollTop - beforeSecond.scrollTop) <= 24,
    `desktop second unread room click jumped sidebar scrollTop: before=${beforeSecond.scrollTop}, after=${afterSecond.scrollTop}`,
  );

  // Now click Social again: exercises SHELL-KEEP (<Activity mode="hidden"> -> mode="visible">).
  await say('social', 'Second unread alert in Social for kept-room switch');
  await refreshActivity(page);
  await waitUnreadRoom(page, 'social');
  const beforeKept = await scrollTargetIntoView(page, 'a[href^="/chat?room=social"]');
  await clickVisibleInNav(page, 'a[href^="/chat?room=social"]');
  await page.waitForFunction(
    () => [...document.querySelectorAll('textarea[aria-label="Message Social"]')].some((e) => e.checkVisibility()),
  );
  await pause(600);
  const afterKept = await navMetrics(page);
  assert.ok(
    Math.abs(afterKept.scrollTop - beforeKept.scrollTop) <= 24,
    `desktop kept-room unread click jumped sidebar scrollTop: before=${beforeKept.scrollTop}, after=${afterKept.scrollTop}`,
  );
  console.log(
    `PASS desktop second room & kept-room switch kept scrollTop (${beforeSecond.scrollTop} -> ${afterSecond.scrollTop}, ${beforeKept.scrollTop} -> ${afterKept.scrollTop})`,
  );

  // 3. Desktop: click a folded section header that shows unread.
  // First move back to LB so Community rooms can accumulate unread cleanly.
  await scrollNavTo(page, 0);
  await clickVisibleInNav(page, 'a[href^="/chat?room=main"]');
  await page.waitForFunction(
    () => [...document.querySelectorAll('textarea[aria-label="Message LB"]')].some((e) => e.checkVisibility()),
  );
  await pause(400);

  await scrollTargetIntoView(page, '[data-sidebar-fold="community"]');
  await clickVisibleInNav(page, '[data-sidebar-fold="community"]');
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('#chat-room-navigation')]
        .find((e) => e.checkVisibility())
        ?.querySelector('[data-sidebar-fold="community"]')
        ?.getAttribute('aria-expanded') === 'false',
  );
  await say('social', 'Unread while Community section is folded');
  await refreshActivity(page);
  await waitFoldUnread(page, 'community');

  const beforeFoldClick = await scrollTargetIntoView(page, '[data-sidebar-fold="community"]');
  assert.ok(beforeFoldClick.scrollTop >= 100, `scrolled down before clicking folded header (${beforeFoldClick.scrollTop})`);
  await clickVisibleInNav(page, '[data-sidebar-fold="community"]');
  await page.waitForFunction(
    () =>
      [...document.querySelectorAll('#chat-room-navigation')]
        .find((e) => e.checkVisibility())
        ?.querySelector('[data-sidebar-fold="community"]')
        ?.getAttribute('aria-expanded') === 'true',
  );
  await pause(400);
  const afterFoldClick = await navMetrics(page);
  assert.ok(
    Math.abs(afterFoldClick.scrollTop - beforeFoldClick.scrollTop) <= 24,
    `desktop folded section header click jumped sidebar scrollTop: before=${beforeFoldClick.scrollTop}, after=${afterFoldClick.scrollTop}`,
  );
  console.log(`PASS desktop folded section header click kept scrollTop (${beforeFoldClick.scrollTop} -> ${afterFoldClick.scrollTop})`);

  // 4. Desktop: click an unread DM lower in the sidebar (the fixture seeds an unread DM from Bob).
  await page.evaluate(() => window.dispatchEvent(new Event('chat-inbox-refresh')));
  await page.waitForFunction(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    return [...(nav?.querySelectorAll('button[data-active]') ?? [])].some(
      (b) => b.textContent?.includes('Bob') && b.querySelector('[class*="badge"]'),
    );
  });
  const beforeDmClick = await scrollTargetIntoView(page, 'button[data-active]');
  assert.ok(beforeDmClick.scrollTop >= 120, `scrolled down before clicking unread DM (${beforeDmClick.scrollTop})`);
  await clickVisibleInNav(page, 'button[data-active]');
  await page.waitForSelector('section[aria-label="Private conversation"]', { visible: true });
  await pause(500);
  const afterDmClick = await navMetrics(page);
  assert.ok(
    Math.abs(afterDmClick.scrollTop - beforeDmClick.scrollTop) <= 24,
    `desktop unread DM click jumped sidebar scrollTop: before=${beforeDmClick.scrollTop}, after=${afterDmClick.scrollTop}`,
  );
  console.log(`PASS desktop unread DM click kept scrollTop (${beforeDmClick.scrollTop} -> ${afterDmClick.scrollTop})`);

  // 5. Phone (390px width): scroll the phone room list, tap a folded unread section header, and
  //    tap an unread room then go back to the list — list scrollTop must stay put.
  const phonePage = await context.newPage();
  phonePage.on('pageerror', (e) => errors.push(e.message));
  phonePage.setDefaultTimeout(60000);
  await phonePage.setViewport(phone);
  await phonePage.goto(`${base}/chat`, { waitUntil: 'domcontentloaded' });
  await phonePage.waitForSelector(foldSel('free'), { visible: true });
  await pause(600);

  const phoneInitial = await navMetrics(phonePage);
  assert.ok(phoneInitial && phoneInitial.scrollHeight > phoneInitial.clientHeight + 120, `phone room list must scroll (${JSON.stringify(phoneInitial)})`);

  // Phone folded section header with unread.
  await scrollTargetIntoView(phonePage, '[data-sidebar-fold="community"]');
  // On a slow machine the list is on screen before the page answers taps: tap again (only while
  // the section is still open) until it folds.
  const communityFolded = () =>
    [...document.querySelectorAll('#chat-room-navigation')]
      .find((e) => e.checkVisibility())
      ?.querySelector('[data-sidebar-fold="community"]')
      ?.getAttribute('aria-expanded') === 'false';
  for (let attempt = 0; attempt < 12; attempt++) {
    if (await phonePage.evaluate(communityFolded)) break;
    await scrollTargetIntoView(phonePage, '[data-sidebar-fold="community"]');
    await clickVisibleInNav(phonePage, '[data-sidebar-fold="community"]');
    if (await phonePage.waitForFunction(communityFolded, { timeout: 4000 }).then(() => true, () => false)) break;
  }
  await phonePage.waitForFunction(communityFolded);
  await say('developers', 'Unread for phone folded section');
  await refreshActivity(phonePage);
  await waitFoldUnread(phonePage, 'community');
  const beforePhoneFold = await scrollTargetIntoView(phonePage, '[data-sidebar-fold="community"]');
  assert.ok(beforePhoneFold.scrollTop >= 100, `phone scrolled down before folded header (${beforePhoneFold.scrollTop})`);
  await clickVisibleInNav(phonePage, '[data-sidebar-fold="community"]');
  await phonePage.waitForFunction(
    () =>
      [...document.querySelectorAll('#chat-room-navigation')]
        .find((e) => e.checkVisibility())
        ?.querySelector('[data-sidebar-fold="community"]')
        ?.getAttribute('aria-expanded') === 'true',
  );
  await pause(400);
  const afterPhoneFold = await navMetrics(phonePage);
  assert.ok(
    Math.abs(afterPhoneFold.scrollTop - beforePhoneFold.scrollTop) <= 24,
    `phone folded section header click jumped list scrollTop: before=${beforePhoneFold.scrollTop}, after=${afterPhoneFold.scrollTop}`,
  );
  console.log(`PASS phone folded section header click kept scrollTop (${beforePhoneFold.scrollTop} -> ${afterPhoneFold.scrollTop})`);

  // Phone unread room tap -> room opens -> back to list keeps scrollTop.
  await waitUnreadRoom(phonePage, 'developers');
  const beforePhoneRoom = await scrollTargetIntoView(phonePage, 'a[href^="/chat?room=developers"]');
  assert.ok(beforePhoneRoom.scrollTop >= 120, `phone scrolled down before tapping unread room (${beforePhoneRoom.scrollTop})`);
  await clickVisibleInNav(phonePage, 'a[href^="/chat?room=developers"]');
  await phonePage.waitForFunction(
    () => [...document.querySelectorAll('textarea[aria-label="Message Developers"]')].some((e) => e.checkVisibility()),
  );
  await pause(500);
  // Tap Back to all chats to return to the phone room list.
  const backBtn = await phonePage.evaluate(() => {
    const b = [...document.querySelectorAll('button[aria-label="Back to all chats"]')].find((e) => e.checkVisibility());
    if (!b) return null;
    const r = b.getBoundingClientRect();
    return { x: r.left + r.width / 2, y: r.top + r.height / 2 };
  });
  assert.ok(backBtn, 'visible Back to all chats button on phone');
  await phonePage.mouse.click(backBtn.x, backBtn.y);
  await phonePage.waitForFunction(
    () => [...document.querySelectorAll('#chat-room-navigation')].some((e) => e.checkVisibility({ visibilityProperty: true })),
  );
  await pause(500);
  const afterPhoneRoom = await navMetrics(phonePage);
  assert.ok(
    Math.abs(afterPhoneRoom.scrollTop - beforePhoneRoom.scrollTop) <= 24,
    `phone unread room tap + back jumped list scrollTop: before=${beforePhoneRoom.scrollTop}, after=${afterPhoneRoom.scrollTop}`,
  );
  console.log(`PASS phone unread room tap + back kept scrollTop (${beforePhoneRoom.scrollTop} -> ${afterPhoneRoom.scrollTop})`);

  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
  await context.close();
  console.log('PASS chat-sidebar-scroll-keep: desktop unread room, kept-room switch, folded section header, unread DM, and phone list all keep sidebar scroll position.');
} finally {
  await browser.close();
}
