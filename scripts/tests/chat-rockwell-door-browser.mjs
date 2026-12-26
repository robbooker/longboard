// #545 Rockwell Team email sign-in door: /join/rockwell, /chat/login chooser ordering, stage=1
// hand-off, cross-door entitlement isolation, and Longboard-account redirect, against the fixture
// on this test's own ports (localhost:3545, database 127.0.0.1:54745). Synthetic people and keys
// only; Resend is answered by chat-members-join-preload.mjs (nothing leaves the machine).
import assert from 'node:assert/strict';
import { existsSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3545';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54745';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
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
const readMails = () => (existsSync(outbox) ? readFileSync(outbox, 'utf8').trim().split('\n').filter(Boolean).map(l => JSON.parse(l)) : []);
const visibleText = page => page.evaluate(() => document.body.innerText);
const shown = (page, selector) => page.evaluateHandle(s => [...document.querySelectorAll(s)].find(e => e.checkVisibility({ visibilityProperty: true })) ?? null, selector);
const seen = (page, selector) => page.evaluate(s => [...document.querySelectorAll(s)].some(e => e.checkVisibility({ visibilityProperty: true })), selector);
const sidebar = page => page.evaluate(() => {
  const nav = [...document.querySelectorAll('#chat-room-navigation')].find(e => e.checkVisibility());
  if (!nav) return null;
  return [...nav.querySelectorAll('[data-sidebar-fold],a[href*="room="]')].filter(e => e.checkVisibility()).map(e =>
    e.matches('[data-sidebar-fold]')
      ? { heading: e.getAttribute('data-sidebar-fold'), text: (e.querySelector('[class*="name"]')?.textContent ?? '').trim() }
      : { room: new URL(e.href).searchParams.get('room'), text: (e.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent ?? '').trim(), locked: e.dataset.locked ?? null },
  );
});
const teamOf = list => {
  const at = list.findIndex(x => x.heading === 'rockwell');
  if (at < 0) return null;
  const rows = [];
  for (let i = at + 1; i < list.length && !list[i].heading; i++) rows.push([list[i].room, list[i].text, list[i].locked]);
  return { heading: list[at].text, rows };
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
  const field = await shown(page, selector);
  assert(field.asElement(), `nothing on screen for ${selector}`);
  for (let i = 0; ; i++) {
    await field.asElement().click();
    await sleep(150);
    if (await field.asElement().evaluate(e => document.activeElement === e)) break;
    assert(i < 20, 'the composer never took the focus');
  }
  await page.keyboard.type(text);
  await page.keyboard.press('Enter');
};

const grant = async (email, name, keys) => {
  const [{ id }] = await sql(`insert into member_people(email, name) values($1, $2) returning id`, [email, name]);
  for (const key of keys) await sql(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [id, key]);
  return id;
};

// Seed synthetic members:
// - Ruth & Sam: Rockwell-only (no Longboard account)
// - Bea: Booker Stock Club-only (no Longboard account, no rockwell)
// - Mallory: existing Longboard profile in fixture + rockwell grant
await grant('ruth@example.test', 'Ruth Rockwell', ['rockwell']);
await grant('sam@example.test', 'Sam Stage', ['rockwell']);
await grant('bea@example.test', 'Bea Buyer', ['gainers', 'club-room', 'reader']);
await grant('mallory@example.test', 'Mallory Member', ['rockwell']);

const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const DESKTOP = { width: 1280, height: 860 };
const COMPOSER = 'textarea[aria-label="Message Rockwell Webinar"]';
const NOT_FOUND_RE = /couldn.t find that email on the Rockwell Team list/;
const newPage = async () => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', e => errors.push(e.message));
  // Loopback-only environments report navigator.onLine === false even though localhost is reachable.
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  await page.setViewport(DESKTOP);
  return { context, page, errors };
};

try {
  // 1 & 2. Rockwell-only member signs in at /join/rockwell, lands in Rockwell Webinar, posts, and sees Announcements admin-only.
  console.log('STEP 1: rockwell-only sign-in at /join/rockwell');
  const ruth = await newPage();
  await ruth.page.goto(`${base}/join/rockwell`, { waitUntil: 'domcontentloaded' });
  await hydrated(ruth.page, '[data-join-step="email"] #join-email');
  {
    const text = await visibleText(ruth.page);
    assert.match(text, /Rockwell Team/, 'shows Rockwell Team wording');
    assert.doesNotMatch(text, /Booker Stock Club/i, 'shows no Booker Stock Club wording');
  }
  await fillAndSubmit(ruth.page, '#join-email', 'ruth@example.test');
  await hydrated(ruth.page, '[data-join-step="code"] #join-code');

  const ruthMails = readMails().filter(m => m.to.includes('ruth@example.test'));
  assert.equal(ruthMails.length, 1, 'fake Resend received exactly one email for ruth@example.test');
  const ruthCode = ruthMails[0].text.match(/\b(\d{8})\b/)?.[1];
  assert(ruthCode, 'the email contains an eight-digit code');
  assert.equal(ruthMails[0].subject, `${ruthCode} is your Rockwell Team code`, 'exact Rockwell Team subject');
  assert.doesNotMatch(ruthMails[0].html, /Booker Stock Club/i, 'email HTML has no Booker Stock Club wording');

  await fillAndSubmit(ruth.page, '#join-code', ruthCode);
  await hydrated(ruth.page, '[data-join-step="name"] #join-name');
  assert.equal(await ruth.page.$eval('#join-name', e => e.value), 'Ruth Rockwell', 'name box is prefilled from member_people.name');

  await Promise.all([
    ruth.page.waitForNavigation({ timeout: 90000 * scale }),
    fillAndSubmit(ruth.page, '#join-name', null),
  ]);
  {
    const landed = new URL(ruth.page.url());
    assert.equal(landed.pathname, '/chat', `landed on /chat (${ruth.page.url()})`);
    assert.equal(landed.searchParams.get('room'), 'rockwell', `landed on room=rockwell (${ruth.page.url()})`);
    assert.equal(landed.searchParams.get('stage'), null, 'no stage param when none requested');
  }
  await ruth.page.waitForFunction(() => [...document.querySelectorAll('h1,h2')].some(e => e.checkVisibility() && e.textContent.trim() === 'Rockwell Webinar'), { timeout: 60000 * scale });
  await ruth.page.waitForFunction(sel => [...document.querySelectorAll(sel)].some(e => e.checkVisibility({ visibilityProperty: true })), { timeout: 60000 * scale }, COMPOSER);
  const [linkedRuth] = await sql(`select p.chat_account_id, m.display_name from member_people p join longboard_chat_members m on m.user_id=p.chat_account_id where p.email='ruth@example.test'`);
  assert.equal(linkedRuth?.display_name, 'Ruth Rockwell', 'chat member saved with the confirmed name');

  console.log('STEP 2: sidebar Rockwell Team group, posting in Webinar, and Announcements admin-only');
  await ruth.page.waitForFunction(() => [...document.querySelectorAll('#chat-room-navigation')].some(e => e.checkVisibility()), { timeout: 60000 * scale });
  {
    const list = await sidebar(ruth.page);
    const team = teamOf(list);
    assert(team, 'sidebar has the Rockwell Team group');
    assert.equal(team.heading, 'Rockwell Team');
    assert.deepEqual(team.rows, [['rockwell', 'Chat + Webinars', null], ['rockwell-announcements', 'Announcements', null]], 'Chat + Webinars and Announcements are open under Rockwell Team');
    const openRooms = list.filter(x => x.room && x.locked === null).map(x => x.room);
    assert.deepEqual(openRooms, ['rockwell', 'rockwell-announcements', 'options-alerts', 'public-webinar'], 'only Rockwell Team, The Options Guy Alerts and Public Webinar are open');
  }
  const POST_BODY = 'Hello from the Rockwell Team email door!';
  await typeAndSend(ruth.page, COMPOSER, POST_BODY);
  await ruth.page.waitForFunction(
    text => [...document.querySelectorAll('article[id^="chat-message-"]:not([data-pending])')].some(a => a.checkVisibility() && a.innerText.includes(text)),
    { timeout: 45000 * scale },
    POST_BODY,
  );
  const savedPosts = await sql(`select body from longboard_chat_messages where room_slug='rockwell' and body=$1`, [POST_BODY]);
  assert.equal(savedPosts.length, 1, 'message posted in Rockwell Webinar is persisted');

  // Switch to Rockwell Announcements: no composer, admin-only notice shown.
  await ruth.page.goto(`${base}/chat?room=rockwell-announcements`, { waitUntil: 'domcontentloaded' });
  await ruth.page.waitForFunction(() => [...document.querySelectorAll('h1,h2')].some(e => e.checkVisibility() && e.textContent.trim() === 'Rockwell Announcements'), { timeout: 60000 * scale });
  await ruth.page.waitForFunction(() => [...document.querySelectorAll('strong')].some(e => e.checkVisibility() && /Admin posts only/i.test(e.textContent)), { timeout: 45000 * scale });
  assert.equal(await seen(ruth.page, 'textarea[aria-label^="Message "]'), false, 'no message composer in Rockwell Announcements');
  assert.match(await visibleText(ruth.page), /Only admins can post/i, 'shows admin-only notice in Rockwell Announcements');

  // Already signed-in visit to /join/rockwell?stage=1 redirects straight to /chat?room=rockwell&stage=1.
  await ruth.page.goto(`${base}/join/rockwell?stage=1`, { waitUntil: 'domcontentloaded' });
  await ruth.page.waitForFunction(() => location.pathname === '/chat' && new URL(location.href).searchParams.get('stage') === '1', { timeout: 60000 * scale });
  assert.equal(new URL(ruth.page.url()).searchParams.get('room'), 'rockwell');
  assert.deepEqual(ruth.errors, [], 'ruth: no page errors');
  await ruth.context.close();

  // 3. Full sign-in at /join/rockwell?stage=1 ends on /chat?room=rockwell&stage=1.
  console.log('STEP 3: /join/rockwell?stage=1 full sign-in flow');
  const sam = await newPage();
  await sam.page.goto(`${base}/join/rockwell?stage=1`, { waitUntil: 'domcontentloaded' });
  await fillAndSubmit(sam.page, '[data-join-step="email"] #join-email', 'sam@example.test');
  await hydrated(sam.page, '[data-join-step="code"] #join-code');
  const samMails = readMails().filter(m => m.to.includes('sam@example.test'));
  assert.equal(samMails.length, 1, 'one email sent to sam@example.test');
  const samCode = samMails[0].text.match(/\b(\d{8})\b/)?.[1];
  assert(samCode);
  await fillAndSubmit(sam.page, '#join-code', samCode);
  await hydrated(sam.page, '[data-join-step="name"] #join-name');
  assert.equal(await sam.page.$eval('#join-name', e => e.value), 'Sam Stage');
  await Promise.all([
    sam.page.waitForNavigation({ timeout: 90000 * scale }),
    fillAndSubmit(sam.page, '#join-name', null),
  ]);
  {
    const landed = new URL(sam.page.url());
    assert.equal(landed.pathname, '/chat');
    assert.equal(landed.searchParams.get('room'), 'rockwell');
    assert.equal(landed.searchParams.get('stage'), '1', '/join/rockwell?stage=1 ends on /chat?room=rockwell&stage=1');
  }
  assert.deepEqual(sam.errors, [], 'sam: no page errors');
  await sam.context.close();

  // 4. Signed-out chooser ordering and links.
  console.log('STEP 4: signed-out chooser ordering for rockwell&stage=1 vs main');
  const out = await newPage();
  await out.page.goto(`${base}/chat?room=rockwell&stage=1`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login', { timeout: 60000 * scale });
  {
    const url = new URL(out.page.url());
    assert.equal(url.searchParams.get('room'), 'rockwell');
    assert.equal(url.searchParams.get('stage'), '1');
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6, 'chooser has six options');
    assert.deepEqual(options[0], { title: 'Rockwell Team', href: '/join/rockwell?stage=1' }, 'Rockwell Team is FIRST with /join/rockwell?stage=1');
  }
  await out.page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await out.page.waitForFunction(() => location.pathname === '/chat/login' && new URL(location.href).searchParams.get('room') === 'main', { timeout: 60000 * scale });
  {
    const options = await chooserOptions(out.page);
    assert.equal(options.length, 6, 'chooser has six options');
    assert.deepEqual(options[3], { title: 'Rockwell Team', href: '/join/rockwell' }, 'for room=main, Rockwell Team is after Booker Stock Club with /join/rockwell');
    assert.deepEqual(options.at(-1), { title: 'Just here for a webinar?', href: '/join/webinar' }, 'for room=main, webinar option is LAST');
  }

  // 5. Club-only email and unknown email refused at /join/rockwell; no email sent.
  console.log('STEP 5: club-only and unknown emails refused at /join/rockwell');
  const mailsBeforeRefusals = readMails().length;
  for (const email of ['bea@example.test', 'stranger@example.test']) {
    await out.page.goto(`${base}/join/rockwell`, { waitUntil: 'domcontentloaded' });
    await fillAndSubmit(out.page, '[data-join-step="email"] #join-email', email);
    await out.page.waitForSelector('[role="alert"]', { timeout: 30000 * scale });
    const alert = await out.page.$eval('[role="alert"]', e => e.textContent);
    assert.match(alert, NOT_FOUND_RE, `${email}: refused with Rockwell Team list message`);
    assert.equal(await out.page.$eval('[data-join-step]', e => e.dataset.joinStep), 'email', `${email}: stays on email step`);
    assert.equal(readMails().length, mailsBeforeRefusals, `${email}: no email sent`);
  }

  // 6. Rockwell-only email at /join/club is refused the same way an unknown email is, and no email is sent.
  console.log('STEP 6: rockwell-only email refused at /join/club like an unknown email');
  await out.page.goto(`${base}/join/club`, { waitUntil: 'domcontentloaded' });
  await hydrated(out.page, '[data-join-step="email"] #join-email');
  const [clubRuthApi, clubUnknownApi] = await out.page.evaluate(async () => {
    const ask = async email => {
      const r = await fetch('/api/members/join/code', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ email }) });
      return { status: r.status, body: await r.json() };
    };
    return [await ask('ruth@example.test'), await ask('stranger@example.test')];
  });
  assert.deepEqual(clubRuthApi, { status: 404, body: { error: 'no_purchase' } }, 'rockwell-only email at club code route gets 404 no_purchase');
  assert.deepEqual(clubRuthApi, clubUnknownApi, 'rockwell-only email gets the exact same response as an unknown email');
  await fillAndSubmit(out.page, '#join-email', 'ruth@example.test');
  await out.page.waitForSelector('[data-join-step="confirming"]', { timeout: 30000 * scale });
  await sleep(3000);
  assert.equal(await out.page.$eval('[data-join-step]', e => e.dataset.joinStep), 'confirming', 'club UI stays confirming (never sends a code)');
  assert.equal(readMails().length, mailsBeforeRefusals, 'no email sent for rockwell-only email at /join/club');

  // 7. Longboard-profile email on the Rockwell list sees the Longboard step with /login?next=%2Fchat%3Froom%3Drockwell.
  console.log('STEP 7: Longboard-account email at /join/rockwell');
  await out.page.goto(`${base}/join/rockwell`, { waitUntil: 'domcontentloaded' });
  await fillAndSubmit(out.page, '[data-join-step="email"] #join-email', 'mallory@example.test');
  await out.page.waitForSelector('[data-join-step="longboard"]', { timeout: 30000 * scale });
  assert.match(await visibleText(out.page), /already have a Rob Booker Chat account/i);
  assert.equal(
    await out.page.$eval('[data-join-step="longboard"] a[href^="/login"]', e => e.getAttribute('href')),
    '/login?next=%2Fchat%3Froom%3Drockwell',
    'Longboard link returns to /chat?room=rockwell',
  );
  assert.equal(readMails().length, mailsBeforeRefusals, 'no code email sent for Longboard account');

  assert.deepEqual(out.errors, [], 'out: no page errors');
  await out.context.close();
  console.log('chat-rockwell-door: ok');
} finally {
  await browser.close();
  rmSync(outbox, { force: true });
}
