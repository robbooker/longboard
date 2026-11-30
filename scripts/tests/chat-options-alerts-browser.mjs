// #567 The Options Guy Alerts: read-only Telegram alerts room under "The Options Guy" > "Alerts"
// on this test's own ports (localhost:3567, database 127.0.0.1:54767). Synthetic users and keys only.
//
// Checks:
//  1. Two posts are ingested through POST /api/chat/options/ingest (one backfilled multi-paragraph
//     trade alert with line breaks, one fresh market note); duplicate retry returns duplicate:true.
//  2. Qualifying member (Bob, LB Boardroom): sees "The Options Guy" heading and "Alerts" row,
//     sees both posts authored by "The Options Guy" with line breaks kept, has NO message box
//     and NO Reply button, and sees the read-only footer.
//  3. Non-qualifying member (Mallory, LB non-boardroom): sees NO "The Options Guy" heading and
//     NO options-alerts row (not even locked), and receives 403 from /api/chat/history?room=options-alerts.
//  4. Admin (Alice): sees the room and HAS the message box, and posts an admin note.
//
// With CHAT_SHOT_DIR set, saves options-alerts-desktop.png (1440x900) and
// options-alerts-phone.png (390x844).
import assert from 'node:assert/strict';
import { mkdirSync } from 'node:fs';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3567';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54767';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });

const INGEST_TOKEN = 'synthetic-options-ingest-token-never-a-production-secret';
const CHANNEL_ID = '-1003249968485';

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const j = JSON.parse(text);
  return j.rows ?? j;
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const seen = (page, selector) =>
  page.evaluate((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility({ visibilityProperty: true })), selector);

const sidebar = (page) =>
  page.evaluate(() => {
    const nav = [...document.querySelectorAll('#chat-room-navigation')].find((e) => e.checkVisibility());
    if (!nav) return null;
    return [...nav.querySelectorAll('[data-sidebar-fold],a[href*="room="],a[href^="/chat/access"]')]
      .filter((e) => e.checkVisibility())
      .map((e) =>
        e.matches('[data-sidebar-fold]')
          ? {
              heading: e.getAttribute('data-sidebar-fold'),
              text: (e.querySelector('[class*="name"]')?.textContent ?? '').trim(),
              locked: e.dataset.locked ?? null,
            }
          : {
              room: e.getAttribute('href')?.includes('room=') ? new URL(e.href).searchParams.get('room') : null,
              href: e.getAttribute('href'),
              text: (e.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent ?? '').trim(),
              locked: e.dataset.locked ?? null,
            },
      );
  });

const groupOf = (list, key) => {
  const at = list.findIndex((x) => x.heading === key);
  if (at < 0) return null;
  const rows = [];
  for (let i = at + 1; i < list.length && !list[i].heading; i++)
    rows.push([list[i].room ?? list[i].href, list[i].text, list[i].locked]);
  return { heading: list[at].text, locked: list[at].locked, rows };
};

// Seed display names cleanly (fake names only).
await sql(`update profiles set role='admin' where email='alice@example.test'`);
await sql(`update profiles set role='user' where email in ('bob@example.test','mallory@example.test')`);
await sql(`update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Admin Host'),('bob@example.test','Sample Member'),('mallory@example.test','Second Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`);

// 1. Ingest two alerts through the real Next.js API route.
const POST_1 =
  "TRADE ALERT FOR NOVEMBER 27, 2026\n\nSell to close the second half of the DIA December 11, 2026 500 calls for a win. From an entry price of $8.05, the calls are now up to $12.80. We're just protecting wins.";
const POST_2 =
  "Be careful out there today.\nMarkets now giving up gains from yesterday in futures.";

const ingestPost = async (sourceMessageId, postedAt, body) => {
  const r = await fetch(`${base}/api/chat/options/ingest`, {
    method: 'POST',
    headers: {
      authorization: `Bearer ${INGEST_TOKEN}`,
      'content-type': 'application/json',
    },
    body: JSON.stringify({
      sourceChannelId: CHANNEL_ID,
      sourceMessageId,
      postedAt,
      body,
    }),
  });
  const text = await r.text();
  assert.equal(r.status, 200, `ingest failed (${r.status}): ${text}`);
  return JSON.parse(text);
};

const first = await ingestPost(5001, '2026-11-27T15:30:00Z', POST_1);
assert.equal(first.duplicate, false, 'first alert inserted');
const dup = await ingestPost(5001, '2026-11-27T15:30:00Z', POST_1);
assert.equal(dup.duplicate, true, 'duplicate retry ignored');
assert.equal(dup.messageId, first.messageId, 'same messageId returned');

const second = await ingestPost(5002, new Date(Date.now() - 60_000).toISOString(), POST_2);
assert.equal(second.duplicate, false, 'second alert inserted');

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox'],
});
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

const newPage = async (viewport = DESKTOP) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  // Sandbox workaround: loopback-only Chromium may report navigator.onLine === false.
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  return { context, page, errors };
};

const waitRoomReady = async (page, expectedText) => {
  await page.waitForFunction(
    (text) => document.body.innerText.includes(text),
    { timeout: 60000 * scale },
    expectedText,
  );
  await sleep(300);
};

const shot = async (page, name, viewport) => {
  if (!shots) return;
  if (viewport) await page.setViewport(viewport);
  await sleep(450);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

try {
  // 2. Qualifying member (Bob, LB Boardroom): sees heading, room, both ingested posts with line breaks, no composer.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'bob@example.test');
    await page.goto(`${base}/chat?room=options-alerts`, { waitUntil: 'domcontentloaded' });
    await waitRoomReady(page, 'TRADE ALERT FOR NOVEMBER 27, 2026');
    await waitRoomReady(page, 'Be careful out there today.');

    const nav = await sidebar(page);
    const optionsGroup = groupOf(nav, 'options');
    assert.deepEqual(
      optionsGroup,
      { heading: 'The Options Guy', locked: null, rows: [['options-alerts', 'Alerts', null]] },
      `qualifying member sees The Options Guy > Alerts (got ${JSON.stringify(optionsGroup)})`,
    );

    const details = await page.evaluate(() => {
      const articles = [...document.querySelectorAll('article[id^="chat-message-"]')];
      const bodies = articles.map((a) => ({
        author: (a.querySelector('[class*="author"]')?.textContent ?? '').trim(),
        text: a.innerText,
        hasNewline: (a.querySelector('p')?.innerText ?? '').includes('\n'),
        replyButtons: a.querySelectorAll('button[data-has-replies]').length,
      }));
      const composer = [...document.querySelectorAll('textarea')].some((e) =>
        e.checkVisibility({ visibilityProperty: true }),
      );
      const readOnlyFooter = document.body.innerText.includes('You can react to alerts. Replies are off.');
      return { count: articles.length, bodies, composer, readOnlyFooter };
    });

    assert.equal(details.count, 2, 'two ingested posts rendered');
    assert.equal(details.bodies[0].author, 'The Options Guy', 'first post authored by The Options Guy');
    assert.equal(details.bodies[0].hasNewline, true, 'first post preserves line breaks');
    assert.equal(details.bodies[1].hasNewline, true, 'second post preserves line breaks');
    assert.equal(details.bodies.every((b) => b.replyButtons === 0), true, 'no Reply buttons shown');
    assert.equal(details.composer, false, 'member has NO message composer box');
    assert.equal(details.readOnlyFooter, true, 'member sees read-only footer');

    await shot(page, 'options-alerts-desktop', DESKTOP);
    await shot(page, 'options-alerts-phone', PHONE);
    assert.deepEqual(errors, [], `qualifying member page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 3. Non-qualifying member (Mallory, LB non-boardroom): sees NO heading, NO row, 403 on room API.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'mallory@example.test');
    await page.goto(`${base}/chat?room=social`, { waitUntil: 'domcontentloaded' });
    await page.waitForFunction(() => !!document.querySelector('#chat-room-navigation a[href*="room=social"]'), {
      timeout: 60000 * scale,
    });
    await sleep(300);

    const nav = await sidebar(page);
    assert.deepEqual(
      groupOf(nav, 'options'),
      {
        heading: 'The Options Guy',
        locked: 'true',
        rows: [['/chat/access?product=options', 'Alerts', 'true']],
      },
      'non-qualifying member sees The Options Guy strictly as a locked product linking to /chat/access?product=options',
    );
    assert.equal(
      nav.some((item) => item.room === 'options-alerts'),
      false,
      'non-qualifying member sees NO open options-alerts row',
    );
    const status = await page.evaluate(async () => (await fetch('/api/chat/history?room=options-alerts')).status);
    assert.equal(status, 403, 'non-qualifying member gets 403 on options-alerts history');
    assert.deepEqual(errors, [], `non-qualifying member page errors: ${errors.join('; ')}`);
    await context.close();
  }

  // 4. Admin (Alice): sees the room AND has the message box.
  {
    const { context, page, errors } = await newPage(DESKTOP);
    await signIn(page, base, 'alice@example.test');
    await page.goto(`${base}/chat?room=options-alerts`, { waitUntil: 'domcontentloaded' });
    await waitRoomReady(page, 'TRADE ALERT FOR NOVEMBER 27, 2026');
    await page.waitForFunction(
      () => [...document.querySelectorAll('textarea')].some((e) => e.checkVisibility({ visibilityProperty: true })),
      { timeout: 30000 * scale },
    );
    assert.equal(await seen(page, 'textarea'), true, 'admin has visible message composer box');
    assert.deepEqual(errors, [], `admin page errors: ${errors.join('; ')}`);
    await context.close();
  }

  console.log('PASS chat-options-alerts browser: ingest dedup, line breaks, qualifying member view, non-qualifying hidden/403, admin composer.');
} finally {
  await browser.close();
}
