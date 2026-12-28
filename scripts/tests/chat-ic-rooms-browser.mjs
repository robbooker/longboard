// #550 IC Short Sellers: four rooms (ic-chat, ic-webinar, ic-announcements, short-selling-news)
// under the "IC Short Sellers" sidebar heading + closed email-code door (/join/ic), on this test's
// own ports (localhost:3550, database 127.0.0.1:54750). Synthetic people and keys only; Resend is
// answered by chat-members-join-preload.mjs (nothing leaves the machine).
//
// Checks:
//  1. Signed-out /chat/login chooser shows "IC Short Sellers" FIRST for any IC room (passing
//     room=ic-webinar&stage=1 through to /join/ic?room=ic-webinar&stage=1) and right after
//     "Rockwell Team" (before "Just here for a webinar?") for room=main.
//  2. /join/ic refuses non-entitled (Rockwell-only and unknown) emails with exact IC wording and
//     sends no email; IC-only email is refused at /join/rockwell and /join/club.
//  3. IC-only member signs in at /join/ic -> lands on /chat?room=ic-chat, sees the "IC Short Sellers"
//     heading with 4 rows (Chat, Webinar, Announcements, Short Selling News), posts in Chat, cannot
//     post in Announcements or Short Selling News, sees a 6,000-character bot digest folded behind
//     "Show more" (and expandable) in Short Selling News with no composer and no Reply button;
//     revisiting /join/ic?room=ic-webinar&stage=1 redirects straight to /chat?room=ic-webinar&stage=1.
//  4. ShortScout mastermind member (without an `ic` entitlement) sees the "IC Short Sellers" heading
//     and all four rooms, posts in Chat, and reads the long bot digest in Short Selling News.
//  5. Longboard Boardroom member (without `ic` or SS mastermind) sees NO "IC Short Sellers" heading
//     and NO IC rows (not even locked), and receives 403 on IC room APIs.
//
// CHAT_SHOT_DIR saves sidebar-desktop.png, sidebar-phone.png, ic-chat-desktop.png,
// short-selling-news-desktop.png, join-ic-desktop.png, and join-ic-phone.png (fake names only).
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { existsSync, mkdirSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3550';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54750';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const shots = process.env.CHAT_SHOT_DIR || '';
if (shots) mkdirSync(shots, { recursive: true });
const outbox = join(tmpdir(), `chat-members-outbox-${new URL(base).port}.jsonl`);
rmSync(outbox, { force: true });

const control = async (path, body = {}) => {
  const r = await fetch(fixture + '/test/' + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) });
  const text = await r.text();
  assert.equal(r.status, 200, text);
  const j = JSON.parse(text);
  return j.rows ?? j;
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = ms => new Promise(r => setTimeout(r, ms));
const sha256 = value => createHash('sha256').update(value).digest('hex');
const readMails = () => (existsSync(outbox) ? readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const visibleText = page => page.evaluate(() => document.body.innerText);
const shown = (page, selector) => page.evaluateHandle(s => [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true })) ?? null, selector);
const seen = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].some(e => e.checkVisibility({ visibilityProperty: true })), selector);

const sidebar = page => page.evaluate(() => {
  const nav = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility());
  if (!nav) return null;
  return [...nav.querySelectorAll('[data-sidebar-fold],a[href*="room="],a[href^="/chat/access"]')].filter(e => e.checkVisibility()).map(e =>
    e.matches('[data-sidebar-fold]')
      ? { heading: e.getAttribute('data-sidebar-fold'), text: (e.querySelector('[class*="name"]')?.textContent ?? '').trim(), locked: e.dataset.locked ?? null }
      : {
          room: e.getAttribute('href')?.includes('room=') ? new URL(e.href).searchParams.get('room') : null,
          href: e.getAttribute('href'),
          text: (e.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent ?? '').trim(),
          locked: e.dataset.locked ?? null,
        },
  );
});

const groupOf = (list, key) => {
  const at = list.findIndex(x => x.heading === key);
  if (at < 0) return null;
  const rows = [];
  for (let i = at + 1; i < list.length && !list[i].heading; i++) rows.push([list[i].room ?? list[i].href, list[i].text, list[i].locked]);
  return { heading: list[at].text, locked: list[at].locked, rows };
};

const chooserOptions = page => page.evaluate(() => {
  const section = document.querySelector('section[aria-labelledby="membership-title"]');
  return [...(section?.querySelectorAll('a[href]') ?? [])].map(a => ({
    title: (a.querySelector('strong')?.textContent ?? '').trim(),
    href: a.getAttribute('href'),
  }));
});

const hydrated = (page, selector) =>
  page.waitForFunction(
    s => {
      const el = document.querySelector(s);
      return !!el && Object.keys(el).some(k => k.startsWith('__reactProps$'));
    },
    { timeout: 60000 * scale },
    selector,
  );

const fillAndSubmit = async (page, selector, value) => {
  await hydrated(page, selector);
  if (value !== null) {
    await page.click(selector, { clickCount: 3 });
    await page.keyboard.press('Backspace');
    await page.type(selector, value);
  }
  await page.waitForSelector('form button[type="submit"]:not([disabled])', { timeout: 30000 * scale });
  await page.click('form button[type="submit"]');
};

const typeAndSend = async (page, selector, text) => {
  // Wait for the visible composer AND its form to be hydrated (React props attached),
  // avoiding typing/submitting into SSR HTML before React attaches handlers.
  await page.waitForFunction(
    s => {
      const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
      if (!el) return false;
      const form = el.form;
      const hasInputProps = Object.keys(el).some(k => k.startsWith('__reactProps$') && typeof el[k]?.onChange === 'function');
      const hasFormProps = !!form && Object.keys(form).some(k => k.startsWith('__reactProps$') && typeof form[k]?.onSubmit === 'function');
      return hasInputProps && hasFormProps;
    },
    { timeout: 60000 * scale },
    selector,
  );
  const field = await shown(page, selector);
  assert(field.asElement(), `nothing on screen for ${selector}`);
  for (let i = 0; ; i++) {
    await field.asElement().click();
    await sleep(150);
    if (await field.asElement().evaluate(e => document.activeElement === e)) break;
    assert(i < 20, 'the composer never took the focus');
  }
  await page.keyboard.type(text);
  // Wait until React has processed the draft and enabled the form's Send button (ComposerSend).
  await page.waitForFunction(
    (s, want) => {
      const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
      if (!el || el.value !== want) return false;
      const btn = el.form?.querySelector('button[type="submit"][title="Send"]:not([hidden]):not([disabled])');
      return !!btn && btn.checkVisibility({ visibilityProperty: true });
    },
    { timeout: 30000 * scale },
    selector,
    text,
  );
  const sendBtn = await page.evaluateHandle(s => {
    const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
    return el?.form?.querySelector('button[type="submit"][title="Send"]:not([hidden]):not([disabled])') ?? null;
  }, selector);
  assert(sendBtn.asElement(), `send button not found for ${selector}`);
  await sendBtn.asElement().click();
  // Assert the composer cleared immediately after clicking Send so a failed submit fails fast.
  try {
    await page.waitForFunction(
      s => {
        const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
        return !!el && el.value === '';
      },
      { timeout: 15000 * scale },
      selector,
    );
  } catch {
    const remaining = await page.evaluate(s => {
      const el = [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true }));
      return el?.value ?? null;
    }, selector);
    assert.fail(`composer ${selector} did not clear after clicking Send (remaining value: ${JSON.stringify(remaining)})`);
  }
};

const shot = async (page, name, viewport) => {
  if (!shots) return;
  if (viewport) await page.setViewport(viewport);
  await sleep(400);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach(e => e.remove()));
  await page.screenshot({ path: join(shots, `${name}.png`) });
};

const grant = async (email, name, keys) => {
  const [{ id }] = await sql(`insert into member_people(email, name) values($1, $2) returning id`, [email, name]);
  for (const key of keys) await sql(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [id, key]);
  return id;
};

// --- Seed synthetic accounts & messages (fake names only) ---
const ALICE = '00000000-0000-4000-8000-000000000001';
const BOT_ID = '00000000-0000-4000-8000-000000005501';
const SCOUT_ID = '00000000-0000-4000-8000-000000005502';

await sql(`update profiles set role='admin' where email='alice@example.test'`);
await sql(`update profiles set role='user' where email in ('bob@example.test','mallory@example.test')`);
await sql(`update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Admin Host'),('bob@example.test','Sample Member'),('mallory@example.test','Second Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`);

await grant('iris@example.test', 'Iris Inner', ['ic']);
await grant('rita@example.test', 'Rita Rockwell', ['rockwell']);

// Seed a bot account limited to short-selling-news + shortscout and post a 6,000-character digest.
await sql(`insert into auth.users(id) values($1) on conflict (id) do nothing`, [BOT_ID]);
await sql(`insert into profiles(id, email, role) values($1, 'ic-news@bot.longboard.invalid', 'user') on conflict (id) do update set role='user'`, [BOT_ID]);
await sql(`insert into chat_accounts(id, longboard_user_id) values($1, $1) on conflict (id) do nothing`, [BOT_ID]);
await sql(`select longboard_chat_link_member($1, 'Short Selling News Bot', null)`, [BOT_ID]);
await sql(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['short-selling-news', 'shortscout'])`, [BOT_ID]);

const DIGEST_HEAD = 'MORNING SHORT SELLING DIGEST — TUESDAY BRIEFING\n\n';
const DIGEST_PARA = '1. Overnight borrow rates tightened across small-cap biotech and EV names after secondary shelf filings hit the tape before the bell. Watch opening range failures and VWAP retests on high-volume extensions rather than chasing first-minute spikes. Risk management note: keep position sizing disciplined around halt levels and premarket liquidity pockets.\n\n';
const DIGEST_TAIL = 'END OF DIGEST — KEY WATCHLIST: ACME, BETA, GAMMA, DELTA.';
let digest = DIGEST_HEAD;
while (digest.length + DIGEST_PARA.length + DIGEST_TAIL.length <= 6000) digest += DIGEST_PARA;
digest = digest + 'Note: ' + 'x'.repeat(6000 - digest.length - DIGEST_TAIL.length - 7) + '\n' + DIGEST_TAIL;
assert.equal(digest.length, 6000, 'synthetic digest is exactly 6,000 characters');

const botSend = (await sql(`select send_chat_room_message($1, 'short-selling-news', $2, null, '{}'::uuid[], $3) r`, [BOT_ID, digest, '00000000-0000-4000-8000-000000550001']))[0].r;
assert.equal(botSend.status, 'sent', `bot 6,000-char digest sent: ${JSON.stringify(botSend)}`);

const hostChat = (await sql(`select send_chat_room_message($1, 'ic-chat', $2, null, '{}'::uuid[], $3) r`, [ALICE, 'Welcome to IC Short Sellers Chat! Share your morning watchlist and setups below.', '00000000-0000-4000-8000-000000550002']))[0].r;
assert.equal(hostChat.status, 'sent', `host chat post sent: ${JSON.stringify(hostChat)}`);
await sql(`update longboard_chat_messages set created_at = now() - interval '2 minutes' where id = $1`, [hostChat.message.id]);

const hostAnn = (await sql(`select send_chat_room_message($1, 'ic-announcements', $2, null, '{}'::uuid[], $3) r`, [ALICE, 'IC Short Sellers live webinar starts Thursday at 11 AM Eastern. Recording will be posted here afterward.', '00000000-0000-4000-8000-000000550003']))[0].r;
assert.equal(hostAnn.status, 'sent', `host announcement sent: ${JSON.stringify(hostAnn)}`);

// Seed a ShortScout mastermind account (NO `ic` entitlement in member_entitlements) + session token.
await sql(`insert into chat_accounts(id) values($1)`, [SCOUT_ID]);
await sql(`insert into chat_provider_identities(provider, subject, account_id, membership_level) values('shortscout', $1, $1, 'mastermind')`, [SCOUT_ID]);
await sql(`select longboard_chat_link_member($1, 'Scout Mastermind', null)`, [SCOUT_ID]);
const scoutToken = randomBytes(32).toString('base64url');
await sql(`insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')`, [sha256(scoutToken), SCOUT_ID]);

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const DESKTOP = { width: 1280, height: 860 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const NOT_FOUND_RE = /couldn.t find that email on the IC Short Sellers list/;

const newPage = async () => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  await page.setViewport(DESKTOP);
  return { context, page, errors };
};

try {
  // 1. Signed-out chooser ordering.
  console.log('STEP 1: /chat/login chooser ordering for IC rooms vs main');
  const out = await newPage();
  await out.page.goto(`${base}/chat?room=ic-webinar&stage=1`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login', { timeout: 60000 * scale });
  {
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6, 'chooser has six options');
    assert.deepEqual(options[0], { title: 'IC Short Sellers', href: '/join/ic?room=ic-webinar&stage=1' }, 'IC Short Sellers FIRST with room=ic-webinar&stage=1');
  }

  await out.page.goto(`${base}/chat?room=short-selling-news`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login' && new URL(location.href).searchParams.get('room') === 'short-selling-news', { timeout: 60000 * scale });
  {
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6);
    assert.deepEqual(options[0], { title: 'IC Short Sellers', href: '/join/ic' }, 'IC Short Sellers FIRST for short-selling-news');
  }

  await out.page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login' && new URL(location.href).searchParams.get('room') === 'main', { timeout: 60000 * scale });
  {
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6);
    assert.deepEqual(options[3], { title: 'Rockwell Team', href: '/join/rockwell' });
    assert.deepEqual(options[4], { title: 'IC Short Sellers', href: '/join/ic' }, 'IC Short Sellers after Rockwell Team for room=main');
    assert.deepEqual(options[5], { title: 'Just here for a webinar?', href: '/join/webinar' });
  }

  // 2. /join/ic page copy, screenshots & refusals.
  console.log('STEP 2: /join/ic door wording, screenshots and non-entitled refusals');
  await out.page.goto(`${base}/join/ic`, { waitUntil: 'domcontentloaded' });
  await hydrated(out.page, '[data-join-step="email"] #join-email');
  {
    const text = await visibleText(out.page);
    assert.match(text, /IC Short Sellers/, 'shows IC Short Sellers heading');
    assert.match(text, /Enter the email you use with the Inner Circle\. We'll email you an eight-digit code\./, 'shows IC lead copy');
    assert.doesNotMatch(text, /Rockwell Team|Booker Stock Club/i, 'no other door wording');
  }
  await shot(out.page, 'join-ic-desktop', DESKTOP);
  await shot(out.page, 'join-ic-phone', PHONE);
  await out.page.setViewport(DESKTOP);

  const mailsBeforeRefusals = readMails().length;
  for (const email of ['rita@example.test', 'stranger@example.test']) {
    await out.page.goto(`${base}/join/ic`, { waitUntil: 'domcontentloaded' });
    await fillAndSubmit(out.page, '[data-join-step="email"] #join-email', email);
    await out.page.waitForSelector('[role="alert"]', { timeout: 30000 * scale });
    const alert = await out.page.$eval('[role="alert"]', e => e.textContent);
    assert.match(alert, NOT_FOUND_RE, `${email}: refused with IC list message`);
    assert.equal(await out.page.$eval('[data-join-step]', e => e.dataset.joinStep), 'email');
    assert.equal(readMails().length, mailsBeforeRefusals, `${email}: no email sent`);
  }

  // Cross-door check: IC-only email refused at /join/rockwell and /join/club with no email sent.
  for (const door of ['rockwell', 'club']) {
    const res = await out.page.evaluate(async d => {
      const r = await fetch('/api/members/join/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email: 'iris@example.test', door: d }) });
      return { status: r.status, body: await r.json() };
    }, door);
    assert.equal(res.status, 404, `iris refused at ${door} door`);
  }
  assert.equal(readMails().length, mailsBeforeRefusals, 'cross-door refusals sent no email');
  assert.deepEqual(out.errors, [], 'out: no page errors');
  await out.context.close();

  // 3. IC-only member signs in at /join/ic, lands on ic-chat, sees 4 rows, posts, checks read-only & 6,000-char bot digest.
  console.log('STEP 3: IC-only member sign-in at /join/ic -> sidebar, ic-chat, ic-announcements, short-selling-news');
  const iris = await newPage();
  await iris.page.goto(`${base}/join/ic`, { waitUntil: 'domcontentloaded' });
  await fillAndSubmit(iris.page, '[data-join-step="email"] #join-email', 'iris@example.test');
  await hydrated(iris.page, '[data-join-step="code"] #join-code');

  const irisMails = readMails().filter(m => m.to.includes('iris@example.test'));
  assert.equal(irisMails.length, 1, 'exactly one code email sent to iris@example.test');
  const irisCode = irisMails[0].text.match(/\b(\d{8})\b/)?.[1];
  assert(irisCode, 'email contains 8-digit code');
  assert.equal(irisMails[0].subject, `${irisCode} is your IC Short Sellers code`, 'exact IC email subject');

  await fillAndSubmit(iris.page, '#join-code', irisCode);
  await hydrated(iris.page, '[data-join-step="name"] #join-name');
  await Promise.all([
    iris.page.waitForNavigation({ timeout: 90000 * scale }),
    fillAndSubmit(iris.page, '#join-name', 'Iris Inner'),
  ]);

  const IC_COMPOSER = 'textarea[aria-label="Message IC Short Sellers Chat"]';
  await iris.page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => e.checkVisibility()), { timeout: 90000 * scale }, IC_COMPOSER);
  {
    const landed = new URL(iris.page.url());
    assert.equal(landed.pathname, '/chat');
    assert.equal(landed.searchParams.get('room'), 'ic-chat', 'lands on /chat?room=ic-chat');
  }

  // Verify "IC Short Sellers" heading and exact 4 rows in order for an IC-only member.
  const nav = await sidebar(iris.page);
  const icGroup = groupOf(nav, 'ic');
  assert.deepEqual(icGroup, {
    heading: 'IC Short Sellers',
    locked: null,
    rows: [
      ['ic-chat', 'Chat', null],
      ['ic-webinar', 'Webinar', null],
      ['ic-announcements', 'Announcements', null],
      ['short-selling-news', 'Short Selling News', null],
    ],
  }, 'IC Short Sellers group has heading and four rows in order for IC-only member');
  assert.equal(groupOf(nav, 'rockwell'), null);
  assert.equal(groupOf(nav, 'ss'), null);
  assert.deepEqual(groupOf(nav, 'more'), {
    heading: 'More memberships',
    locked: null,
    rows: [
      ['/chat/access?product=lb', 'LB Boardroom', 'true'],
      ['/chat/access?product=ss', 'SS Mastermind', 'true'],
      ['/chat/access?product=club', 'Booker Stock Club', 'true'],
      ['/chat/access?product=rockwell', 'Rockwell Team', 'true'],
      ['/chat/access?product=options', 'The Options Guy', 'true'],
    ],
  });

  // Post in IC Chat and wait for the server-confirmed row (no longer pending).
  const IRIS_MSG = 'Checking borrow availability on ACME before the open.';
  await typeAndSend(iris.page, IC_COMPOSER, IRIS_MSG);
  await iris.page.waitForFunction(
    t => [...document.querySelectorAll('article[id^="chat-message-"]:not([data-pending])')].some(a => a.checkVisibility() && a.innerText.includes(t)),
    { timeout: 30000 * scale },
    IRIS_MSG,
  );
  await iris.page.evaluate(() => document.activeElement?.blur());
  await shot(iris.page, 'sidebar-desktop', DESKTOP);
  await shot(iris.page, 'ic-chat-desktop', DESKTOP);

  // Phone sidebar screenshot with IC Short Sellers heading + 4 rows (fresh phone viewport in same session).
  const phonePage = await iris.context.newPage();
  await phonePage.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  await phonePage.setViewport(PHONE);
  await phonePage.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
  await phonePage.waitForFunction(() => [...document.querySelectorAll('button[aria-label="Back to all chats"]')].some(e => e.checkVisibility({ visibilityProperty: true })), { timeout: 60000 * scale });
  await sleep(400);
  await (await shown(phonePage, 'button[aria-label="Back to all chats"]')).asElement().tap();
  await phonePage.waitForFunction(() => [...document.querySelectorAll('[data-sidebar-fold="ic"]')].some(e => e.checkVisibility({ visibilityProperty: true })), { timeout: 30000 * scale });
  assert.deepEqual(groupOf(await sidebar(phonePage), 'ic'), {
    heading: 'IC Short Sellers',
    locked: null,
    rows: [
      ['ic-chat', 'Chat', null],
      ['ic-webinar', 'Webinar', null],
      ['ic-announcements', 'Announcements', null],
      ['short-selling-news', 'Short Selling News', null],
    ],
  }, 'phone room list has IC Short Sellers heading and four rows for IC-only member');
  await (await shown(phonePage, '[data-sidebar-fold="ic"]')).asElement().evaluate(e => e.scrollIntoView({ block: 'center' }));
  await shot(phonePage, 'sidebar-phone', PHONE);
  await phonePage.close();

  // Open IC Short Sellers Announcements: admin-only, no composer, API 403.
  await iris.page.click('#chat-room-navigation a[href="/chat?room=ic-announcements"]');
  await iris.page.waitForFunction(() => document.body.innerText.includes('IC Short Sellers live webinar starts Thursday'), { timeout: 30000 * scale });
  assert.equal(await seen(iris.page, 'textarea[aria-label^="Message "]'), false, 'no composer in ic-announcements for IC member');
  {
    const status = await iris.page.evaluate(async () => {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room: 'ic-announcements', action: 'send', body: 'blocked' }) });
      return r.status;
    });
    assert.equal(status, 403, 'IC member gets 403 posting in ic-announcements');
  }

  // Open Short Selling News: read-only, no composer, no Reply button, 6,000-char bot digest folded behind "Show more" and expandable.
  await iris.page.click('#chat-room-navigation a[href="/chat?room=short-selling-news"]');
  await iris.page.waitForFunction(() => document.body.innerText.includes('MORNING SHORT SELLING DIGEST'), { timeout: 30000 * scale });
  assert.equal(await seen(iris.page, 'textarea[aria-label^="Message "]'), false, 'no composer in short-selling-news for IC member');
  assert.equal(await seen(iris.page, 'button[aria-label^="Reply"]'), false, 'no Reply button in short-selling-news');
  {
    const status = await iris.page.evaluate(async () => {
      const r = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room: 'short-selling-news', action: 'send', body: 'blocked' }) });
      return r.status;
    });
    assert.equal(status, 403, 'IC member gets 403 posting in short-selling-news');
  }
  await shot(iris.page, 'short-selling-news-desktop', DESKTOP);

  // Expand the 6,000-char digest via "Show more" and verify the tail text is present.
  await iris.page.waitForFunction(() => [...document.querySelectorAll('button')].some(b => b.checkVisibility() && /Show more/i.test(b.textContent ?? '')), { timeout: 15000 * scale });
  await iris.page.evaluate(() => {
    const btn = [...document.querySelectorAll('button')].find(b => b.checkVisibility() && /Show more/i.test(b.textContent ?? ''));
    btn?.click();
  });
  await iris.page.waitForFunction(tail => document.body.innerText.includes(tail) && [...document.querySelectorAll('button')].some(b => b.checkVisibility() && /Show less/i.test(b.textContent ?? '')), { timeout: 15000 * scale }, DIGEST_TAIL);

  // Revisiting /join/ic?room=ic-webinar&stage=1 (and ?room=ic-chat&stage=1) redirects to /chat?room=ic-webinar&stage=1.
  for (const roomParam of ['ic-chat', 'ic-webinar']) {
    await iris.page.goto(`${base}/join/ic?room=${roomParam}&stage=1`, { waitUntil: 'domcontentloaded' });
    await iris.page.waitForFunction(() => location.pathname === '/chat' && new URL(location.href).searchParams.get('room') === 'ic-webinar' && new URL(location.href).searchParams.get('stage') === '1', { timeout: 30000 * scale });
  }
  assert.deepEqual(iris.errors, [], 'iris: no page errors');
  await iris.context.close();

  // 4. ShortScout mastermind member (without `ic` entitlement) sees IC Short Sellers (Chat, Webinar, Announcements) and Short Selling News once under SS Mastermind.
  console.log('STEP 4: ShortScout mastermind sees IC Short Sellers heading & rooms, Short Selling News once under SS Mastermind, posts in Chat');
  const scout = await newPage();
  await scout.context.setCookie({ name: 'lb-chat-session', value: scoutToken, url: base, httpOnly: true });
  await scout.page.goto(`${base}/chat?room=ic-chat`, { waitUntil: 'domcontentloaded' });
  await scout.page.waitForFunction(s => [...document.querySelectorAll(s)].some(e => e.checkVisibility()), { timeout: 90000 * scale }, IC_COMPOSER);
  {
    const scoutNav = await sidebar(scout.page);
    assert.deepEqual(groupOf(scoutNav, 'ic'), {
      heading: 'IC Short Sellers',
      locked: null,
      rows: [
        ['ic-chat', 'Chat', null],
        ['ic-webinar', 'Webinar', null],
        ['ic-announcements', 'Announcements', null],
      ],
    }, 'ShortScout mastermind sees IC Short Sellers without duplicate Short Selling News');
    assert.equal(
      groupOf(scoutNav, 'ss')?.rows.some(([slug]) => slug === 'short-selling-news'),
      true,
      'ShortScout mastermind sees Short Selling News under SS Mastermind',
    );
    assert.equal(
      scoutNav.filter(x => x.room === 'short-selling-news').length,
      1,
      'Short Selling News appears exactly once',
    );
  }
  const SCOUT_MSG = 'Mastermind member checking in on IC Short Sellers Chat.';
  await typeAndSend(scout.page, IC_COMPOSER, SCOUT_MSG);
  await scout.page.waitForFunction(
    t => [...document.querySelectorAll('article[id^="chat-message-"]:not([data-pending])')].some(a => a.checkVisibility() && a.innerText.includes(t)),
    { timeout: 30000 * scale },
    SCOUT_MSG,
  );
  assert.deepEqual(scout.errors, [], 'scout: no page errors');
  await scout.context.close();

  // 5. Longboard Boardroom member (bob@example.test) sees IC Short Sellers open with ONLY ic-webinar (gets 200 on ic-webinar and 403 on ic-chat, ic-announcements, short-selling-news).
  console.log('STEP 5: Longboard member sees IC Short Sellers Webinar open only, gets 200 on ic-webinar and 403 on other IC rooms');
  const bob = await newPage();
  await signIn(bob.page, base, 'bob@example.test', { composer: 'textarea[aria-label="Message LB"]' });
  {
    const bobNav = await sidebar(bob.page);
    assert.deepEqual(
      groupOf(bobNav, 'ic'),
      { heading: 'IC Short Sellers', locked: null, rows: [['ic-webinar', 'Webinar', null]] },
      'Longboard member sees IC Short Sellers open with Webinar (ic-webinar) only',
    );
    assert.equal(bobNav.some(x => x.room === 'ic-webinar'), true, 'Longboard member sees open ic-webinar row');
    for (const slug of ['ic-chat', 'ic-announcements', 'short-selling-news']) {
      assert.equal(bobNav.some(x => x.room === slug), false, `Longboard member sees no open ${slug} row`);
    }
    const statuses = await bob.page.evaluate(async () => {
      const results = [];
      for (const room of ['ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news']) {
        const r = await fetch(`/api/chat/history?room=${room}`);
        results.push([room, r.status]);
      }
      return results;
    });
    for (const [room, status] of statuses) {
      assert.equal(status, room === 'ic-webinar' ? 200 : 403, `Longboard member gets ${room === 'ic-webinar' ? 200 : 403} on ${room}`);
    }
  }
  assert.deepEqual(bob.errors, [], 'bob: no page errors');
  await bob.context.close();

  console.log('PASS chat-ic-rooms: /chat/login chooser ordering, /join/ic closed door & cross-door refusals, IC-only + ShortScout mastermind access, 4 sidebar rows, ic-chat posting, read-only ic-announcements & short-selling-news with 6,000-char bot digest fold/expand, and Longboard member hiding/403.');
} finally {
  await browser.close();
}
