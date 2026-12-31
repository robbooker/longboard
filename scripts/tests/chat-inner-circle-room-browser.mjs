// The BSC Inner Circle room (?room=bsc-inner-circle), against the synthetic fixture on this test's
// own ports (localhost:3967, database 127.0.0.1:55167). Checks:
//  1. signed out, the room's link offers the club's email sign-in first, and that sign-in comes back
//     to the room;
//  2. an Inner Circle member lands in the room from that link, sees its row under Booker Stock Club,
//     and posts there, on a computer and on a phone;
//  3. a club member without the Inner Circle and an IC Short Sellers member have no row, land in a
//     room of their own from the link, and can neither read nor post there.
// CHAT_SHOT_DIR=<dir> also saves pictures there.
import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir } from 'node:fs/promises';
import puppeteer from 'puppeteer';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3967';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:55167';
for (const url of [base, fixture]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) await mkdir(shots, { recursive: true });
const ROOM = 'bsc-inner-circle', LINK = `/chat?room=${ROOM}`, SIGN_IN = `/join/club?next=${encodeURIComponent(LINK)}`;

const sql = async (text, args = []) => {
  const r = await fetch(fixture + '/test/sql', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ sql: text, args }) });
  const body = await r.text();
  assert.equal(r.status, 200, body);
  return JSON.parse(body);
};
const browser = await puppeteer.launch({ headless: true, executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
const errors = [];
const watch = (page, who) => {
  page.on('pageerror', (e) => errors.push(`${who} pageerror: ${e.message}`));
  page.setDefaultTimeout(60000);
  return page;
};
const shot = async (page, name) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.evaluate(async () => { await document.fonts.ready; await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))); });
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const DESKTOP = { width: 1280, height: 800 }, PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };
const tokens = {};
/** A club account by email, with these entitlements and nothing else. */
const member = async (n, name, keys) => {
  const account = `00000000-0000-4000-8000-00000009810${n}`, token = randomBytes(32).toString('base64url');
  await sql('insert into chat_accounts(id) values($1)', [account]);
  await sql('insert into member_people(email, name, chat_account_id) values($1, $2, $3)', [`inner-circle-${n}@example.test`, name, account]);
  for (const key of keys) await sql("insert into member_entitlements(person_id, entitlement_key, granted_by) select id, $2, 'admin' from member_people where chat_account_id = $1", [account, key]);
  await sql('select longboard_chat_link_member($1, $2, null)', [account, name]);
  await sql("insert into chat_sessions(token_hash, account_id, expires_at) values($1, $2, now() + interval '1 day')", [createHash('sha256').update(token).digest('hex'), account]);
  tokens[name] = token;
};
const open = async (name, viewport) => {
  const page = watch(await (await browser.createBrowserContext()).newPage(), name);
  await page.setViewport(viewport);
  await page.setCookie({ name: 'lb-chat-session', value: tokens[name], url: base, httpOnly: true });
  return page;
};
const roomIn = (page) => new URL(page.url()).searchParams.get('room');
const COMPOSER = 'textarea[aria-label="Message BSC Inner Circle"]';
const composer = async (page) => {
  await page.waitForFunction((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility() && Object.keys(e).some((k) => k.startsWith('__reactProps$'))), {}, COMPOSER);
  for (const box of await page.$$(COMPOSER)) if (await box.evaluate((e) => e.checkVisibility())) return box;
};
const post = async (page, text) => {
  await (await composer(page)).type(text);
  await page.keyboard.press('Enter');
  await page.waitForFunction((t) => [...document.querySelectorAll('article')].some((e) => e.checkVisibility() && e.textContent.includes(t)), {}, text);
};
/** The room rows this person sees: [room, name]. */
const rows = async (page) => {
  await page.waitForFunction(() => [...document.querySelectorAll('nav[aria-label="Chat rooms"] a[href*="room="]')].some((e) => e.checkVisibility()));
  return page.$$eval('nav[aria-label="Chat rooms"] a[href*="room="]', (links) => links.filter((e) => e.checkVisibility()).map((e) => [new URL(e.href).searchParams.get('room'), (e.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent ?? e.innerText).trim()]));
};

try {
  const CLUB = ['club-room', 'gainers', 'reader'];
  await member(1, 'Ivy Inner', [...CLUB, ROOM]);
  await member(2, 'Cal Club', CLUB);
  await member(3, 'Sam Shorts', ['ic']);

  // 1. Signed out.
  const visitor = watch(await (await browser.createBrowserContext()).newPage(), 'visitor');
  await visitor.setViewport(DESKTOP);
  await visitor.goto(base + LINK, { waitUntil: 'domcontentloaded' });
  assert.equal(new URL(visitor.url()).pathname, '/chat/login');
  const options = await visitor.$$eval('section[aria-labelledby="membership-title"] a', (links) => links.map((e) => [e.querySelector('strong').textContent, e.getAttribute('href')]));
  assert.deepEqual(options[0], ['Booker Stock Club', SIGN_IN]);
  assert.equal(options.filter(([name]) => name === 'Booker Stock Club').length, 1, 'offered once');
  await visitor.goto(base + SIGN_IN, { waitUntil: 'domcontentloaded' });
  await visitor.waitForSelector('[data-join-step="email"]');
  await visitor.close();

  // 2. An Inner Circle member. The sign-in's own address sends a signed-in member straight on.
  const ivy = await open('Ivy Inner', DESKTOP);
  await ivy.goto(base + SIGN_IN, { waitUntil: 'domcontentloaded' });
  assert.equal(roomIn(ivy), ROOM, ivy.url());
  await post(ivy, 'What time do we start on Saturday?');
  assert.deepEqual((await rows(ivy)).filter(([room]) => ['club', ROOM, 'club-recordings'].includes(room)), [['club', 'Alerts + Webinars'], [ROOM, 'BSC Inner Circle'], ['club-recordings', 'Recordings']]);
  assert(await ivy.evaluate(() => [...document.querySelectorAll('h1')].some((e) => e.checkVisibility() && e.textContent === 'BSC Inner Circle')), 'the header names the room');
  const phone = await open('Ivy Inner', PHONE);
  await phone.goto(base + LINK, { waitUntil: 'domcontentloaded' });
  await post(phone, 'See you all there.');
  assert.equal(await phone.evaluate(() => document.documentElement.scrollWidth <= innerWidth), true, 'nothing hangs over the side on a phone');
  await ivy.waitForFunction(() => [...document.querySelectorAll('article')].some((e) => e.textContent.includes('See you all there.')));
  await shot(ivy, 'inner-circle-room-computer');
  await shot(phone, 'inner-circle-room-phone');
  await phone.close();

  // 3. Everyone else.
  for (const [name, home] of [['Cal Club', 'gainers'], ['Sam Shorts', 'ic-chat']]) {
    const page = await open(name, DESKTOP);
    await page.goto(base + LINK, { waitUntil: 'domcontentloaded' });
    assert.equal(roomIn(page), home, `${name}: the link opens a room of their own`);
    assert(!(await rows(page)).some(([room]) => room === ROOM), `${name}: no row`);
    const refused = await page.evaluate(async (room) => {
      const read = await fetch(`/api/chat?room=${room}`);
      const write = await fetch('/api/chat', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ room, body: 'let me in', clientId: crypto.randomUUID() }) });
      return { read: read.status, words: await read.text(), write: write.status };
    }, ROOM);
    assert.equal(refused.read, 403, `${name}: reading`);
    assert(!refused.words.includes('Saturday'));
    assert.equal(refused.write, 403, `${name}: posting`);
    await page.close();
  }
  assert.deepEqual(await sql('select count(*)::int n from longboard_chat_messages where room_slug=$1', [ROOM]), [{ n: 2 }]);
  assert.deepEqual(errors, []);
  console.log('PASS BSC Inner Circle room: its link, its row, and nobody else gets in');
} finally {
  await browser.close();
}
