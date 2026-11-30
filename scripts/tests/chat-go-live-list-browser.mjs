// #563 Admin "Go live" webinar list in the left sidebar (localhost:3563, database 127.0.0.1:54763).
// No real LiveKit is reached: the server's LiveKit calls go to this test's stand-in on 127.0.0.1:54633
// (the manifest's `livekit` preset points LIVEKIT_URL at it), one made-up ingress per room.
// Synthetic members and messages only. Alice is a chat admin, Bob a member.
//  - Bob has no Go live group and his page never asks /api/chat/stage/status?rooms=;
//  - Alice sees the six rows in the right Central-time order for the test's clock, all "Needs stream key" at first;
//  - after Alice opens club's stream key (POST /api/chat/stage/live {room:'club',action:'open'}) and reloads,
//    the club row says Ready;
//  - after opening shortscout's key and starting club's broadcast (starts('club')) and reloading,
//    club says Live, shortscout says Ready, and the others say Needs stream key;
//  - clicking the club row lands on /chat?room=club&stage=1 with the stage open;
//  - folding the group hides the rows and survives a reload;
//  - phone room list (390x844) shows the Go live group cleanly with no sideways scroll.
// CHAT_SHOT_DIR saves go-live-list-desktop.png and go-live-list-phone.png.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import { AccessToken } from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3563';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54763';
const STUB = 'http://127.0.0.1:54633';
for (const url of [base, fixture, STUB]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));

const shots = process.env.CHAT_SHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);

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
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const stays = async (check, what, ms = 1500) => {
  for (let waited = 0; waited < ms; waited += 200) {
    assert(await check(), `did not stay so: ${what}`);
    await sleep(200);
  }
};
const until = async (check, what, ms = 30000) => {
  for (let waited = 0; ; waited += 200) {
    const value = await check();
    if (value) return value;
    assert(waited < ms * scale, `timed out: ${what}`);
    await sleep(200);
  }
};

// Expected Central-time webinar order for the test's current (clock-shifted) Date.now().
const SCHEDULE = [
  { name: 'Booker Stock Club Live', slug: 'club', days: [1], minutes: 7 * 60 },
  { name: 'Mastermind Live Trading', slug: 'shortscout', days: [1, 2, 3], minutes: 7 * 60 + 15 },
  { name: 'Rockwell Team Meeting', slug: 'rockwell', days: [2], minutes: 10 * 60 },
  { name: 'Short Selling Private Group', slug: 'public-webinar', days: [4], minutes: 7 * 60 + 15 },
  { name: 'IC Short Sellers Webinar', slug: 'ic-webinar', days: [], minutes: null },
  { name: 'Webinars (all members)', slug: 'webinars', days: [], minutes: null },
];
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
const expectedOrder = (now = Date.now()) => {
  const short = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short' }).format(new Date(now));
  const today = WEEKDAY_INDEX[short];
  assert(today !== undefined, `unexpected weekday: ${short}`);
  const offset = (item) => {
    if (!item.days.length) return 99;
    if (item.days.includes(today)) return 0;
    return Math.min(...item.days.map((d) => (d - today + 7) % 7));
  };
  return SCHEDULE.map((item, index) => ({ item, index, off: offset(item) }))
    .sort((a, b) => a.off - b.off || (a.item.minutes ?? 1e9) - (b.item.minutes ?? 1e9) || a.index - b.index)
    .map((x) => ({ ...x.item, today: x.off === 0 }));
};

// Stand-in LiveKit: Twirp over JSON, one ingress per room (same pattern as chat-stage-notice-browser.mjs).
const lk = { rooms: new Map(), calls: [] };
const ns = (ms) => String(BigInt(ms) * 1000000n);
const info = (room, i) => ({
  ingress_id: i.id,
  name: room,
  stream_key: i.key,
  url: 'rtmps://fake-livekit.example.test/x',
  input_type: 'RTMP_INPUT',
  room_name: room,
  participant_identity: 'stage-broadcast',
  reusable: true,
  state: {
    status: i.publishing ? 'ENDPOINT_PUBLISHING' : 'ENDPOINT_INACTIVE',
    room_id: 'RM_fake',
    ...(i.startedAt ? { started_at: ns(i.startedAt) } : {}),
    ...(i.endedAt ? { ended_at: ns(i.endedAt) } : {}),
  },
});
const stub = http.createServer(async (req, res) => {
  if (!req.url?.startsWith('/twirp/livekit.')) {
    res.writeHead(200, { 'content-type': 'text/plain' });
    return res.end('ok');
  }
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
  const send = (value, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const call = req.url.replace('/twirp/livekit.', '');
  const room = body.room_name ?? body.roomName ?? body.room;
  lk.calls.push(`${call} ${room ?? ''}`.trim());
  assert.match(req.headers.authorization ?? '', /^Bearer [\w-]+\.[\w-]+\.[\w-]+$/, 'the server signs its LiveKit calls');
  if (call === 'Ingress/ListIngress')
    return send({ items: [...lk.rooms].filter(([name]) => !room || name === room).map(([name, i]) => info(name, i)) });
  if (call === 'Ingress/CreateIngress') {
    const i = { id: `IN_fake_${lk.rooms.size + 1}`, key: `FAKE-STREAM-KEY-for-tests-only-${lk.rooms.size + 1}`, publishing: false };
    lk.rooms.set(room, i);
    return send(info(room, i));
  }
  if (call === 'RoomService/ListRooms') return send({ rooms: [] });
  if (call === 'RoomService/DeleteRoom') return send({});
  return send({ code: 'unimplemented', msg: call }, 501);
});
await new Promise((r) => stub.listen(54633, '127.0.0.1', r));

const WEBHOOK_KEY = 'APIsyntheticNeverReal';
const WEBHOOK_SECRET = 'synthetic-livekit-secret-never-a-production-secret';
let webhookNumber = 0;
const webhook = async (event, room) => {
  const body = JSON.stringify({ event, id: `EV_golive_${++webhookNumber}`, room: { name: `chat-${room}` } });
  const signer = new AccessToken(WEBHOOK_KEY, WEBHOOK_SECRET);
  signer.sha256 = createHash('sha256').update(body).digest('base64');
  const r = await fetch(base + '/api/chat/stage/livekit-webhook', {
    method: 'POST',
    headers: { 'content-type': 'application/webhook+json', authorization: await signer.toJwt() },
    body,
  });
  assert.equal(r.status, 200, `webhook ${event}`);
};
const starts = async (room) => {
  const i = lk.rooms.get(`chat-${room}`);
  assert(i, `${room} has its key`);
  Object.assign(i, { publishing: true, startedAt: Date.now() - 1500, endedAt: 0 });
  await webhook('ingress_started', room);
};

await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const shot = async (page, name) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const composer = (name) => `textarea[aria-label="Message ${name}"]`;
const ready = (page) =>
  page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll('button[aria-label="Chat settings"]')].find((e) => e.checkVisibility());
      return b && Object.keys(b).some((k) => k.startsWith('__reactProps$'));
    },
    { timeout: 60000 * scale },
  );

const newPage = async (viewport = { width: 1440, height: 900 }) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const asked = [];
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { get: () => true });
  });
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => {
    errors.push(`a browser dialog opened: ${d.message()}`);
    void d.dismiss().catch(() => {});
  });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    const url = new URL(request.url());
    if (url.pathname.startsWith('/api/chat/stage/')) asked.push(`${request.method()} ${url.pathname}${url.search}`);
    return void request.continue();
  });
  await page.setViewport(viewport);
  return { context, page, errors, asked };
};

const api = (page, path, payload) =>
  page.evaluate(
    async (p, b) => {
      const r = await fetch(p, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(b),
      });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    path,
    payload,
  );

const readGoLiveRows = (page) =>
  page.$$eval('a[data-golive-row]', (els) =>
    els
      .filter((e) => e.checkVisibility())
      .map((e) => ({
        slug: e.getAttribute('data-golive-row'),
        href: e.getAttribute('href'),
        today: e.getAttribute('data-golive-today') === 'true',
        statusKind: e.getAttribute('data-golive-status'),
        name: e.querySelector('span[class*="goLiveName"]')?.textContent?.trim() ?? '',
        when: e.querySelector('time')?.textContent?.trim() ?? '',
        status: e.querySelector('em')?.textContent?.trim() ?? '',
      })),
  );

const waitStatusesLoaded = (page) =>
  until(
    async () => {
      const rows = await readGoLiveRows(page);
      return rows.length === 6 && rows.every((r) => r.status.length > 0) ? rows : null;
    },
    'six Go live rows with status marks',
  );

try {
  const bob = await newPage();
  const alice = await newPage();
  const a = alice.page;
  const b = bob.page;

  // 1. Bob (member): no Go live group and never asks /api/chat/stage/status?rooms=.
  await signIn(b, base, 'bob@example.test', { composer: composer('LB'), next: '/chat?room=main' });
  await ready(b);
  await stays(
    async () =>
      (await b.$('[data-sidebar-group="golive"]')) === null &&
      (await b.$('a[data-golive-row]')) === null &&
      !bob.asked.some((req) => req.includes('/status?rooms=')),
    'Bob has no Go live group and never asks status?rooms=',
  );

  // 2. Alice (admin): sees the Go live heading at the very top of the sidebar and 6 rows in Central-time order, all "Needs stream key".
  await signIn(a, base, 'alice@example.test', { composer: composer('LB'), next: '/chat?room=main' });
  await ready(a);
  await a.waitForSelector('[data-sidebar-fold="golive"]', { visible: true, timeout: 60000 * scale });
  assert.equal(
    await a.$eval('#chat-room-navigation', (nav) => {
      const firstGroup = nav.querySelector('[data-sidebar-group], a[href]');
      return firstGroup?.getAttribute('data-sidebar-group') ?? null;
    }),
    'golive',
    'Go live sits at the very top of the sidebar',
  );
  const initial = await waitStatusesLoaded(a);
  const expected = expectedOrder(Date.now());
  assert.deepEqual(
    initial.map((r) => r.slug),
    expected.map((e) => e.slug),
    `row order matches Central weekday (${expected.map((e) => e.slug).join(', ')})`,
  );
  for (let i = 0; i < expected.length; i++) {
    assert.equal(initial[i].name, expected[i].name);
    assert.equal(initial[i].href, `/chat?room=${expected[i].slug}&stage=1`);
    assert.equal(initial[i].today, expected[i].today);
    if (expected[i].today) assert.match(initial[i].when, /^Today \d+:\d\d [AP]M$/, `${expected[i].slug} marked Today`);
    if (!expected[i].days.length) assert.equal(initial[i].when, '', `undated ${expected[i].slug} shows no time`);
    assert.equal(initial[i].status, 'Needs stream key', `${expected[i].slug} initially Needs stream key`);
  }
  assert(alice.asked.some((req) => req.includes('/api/chat/stage/status?rooms=')), 'Alice asked status?rooms=');

  // 3. Alice opens club's stream key and reloads -> club row says Ready.
  const openedClub = await api(a, '/api/chat/stage/live', { room: 'club', action: 'open' });
  assert.equal(openedClub.status, 200, JSON.stringify(openedClub));
  await a.reload();
  await ready(a);
  const afterOpen = await waitStatusesLoaded(a);
  const bySlug = (rows) => Object.fromEntries(rows.map((r) => [r.slug, r]));
  assert.equal(bySlug(afterOpen).club.status, 'Ready', 'club says Ready after key is set up');
  assert.equal(bySlug(afterOpen).shortscout.status, 'Needs stream key', 'shortscout still Needs stream key');

  // 4. Alice opens shortscout's key (Ready) and starts club's broadcast (Live), reloads -> mix of Live / Ready / Needs stream key.
  const openedShortscout = await api(a, '/api/chat/stage/live', { room: 'shortscout', action: 'open' });
  assert.equal(openedShortscout.status, 200, JSON.stringify(openedShortscout));
  await starts('club');
  await a.reload();
  await ready(a);
  const afterLive = await waitStatusesLoaded(a);
  const liveMap = bySlug(afterLive);
  assert.equal(liveMap.club.status, 'Live', 'club says Live after broadcast starts');
  assert.equal(liveMap.shortscout.status, 'Ready', 'shortscout says Ready');
  for (const slug of ['rockwell', 'public-webinar', 'ic-webinar', 'webinars']) {
    assert.equal(liveMap[slug].status, 'Needs stream key', `${slug} still Needs stream key`);
  }
  await shot(a, 'go-live-list-desktop');

  // 5. Phone room list (390x844): Go live group visible with the same Live/Ready/Needs stream key mix and no sideways scroll.
  const phone = await newPage({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await signIn(phone.page, base, 'alice@example.test', { next: '/chat' });
  await phone.page.waitForSelector('[data-sidebar-fold="golive"]', { visible: true, timeout: 60000 * scale });
  const phoneRows = await waitStatusesLoaded(phone.page);
  assert.equal(bySlug(phoneRows).club.status, 'Live', 'phone shows club Live');
  assert.equal(bySlug(phoneRows).shortscout.status, 'Ready', 'phone shows shortscout Ready');
  assert.equal(
    await phone.page.evaluate(() => document.documentElement.scrollWidth <= window.innerWidth),
    true,
    'no horizontal overflow on phone room list',
  );
  await shot(phone.page, 'go-live-list-phone');
  assert.deepEqual(phone.errors, [], 'no phone page errors');
  await phone.context.close();

  // 6. Clicking the club Go live row lands on /chat?room=club&stage=1 with the stage open.
  await Promise.all([
    a.waitForNavigation({ waitUntil: 'domcontentloaded', timeout: 60000 * scale }),
    a.click('a[data-golive-row="club"]'),
  ]);
  const landed = new URL(a.url());
  assert.equal(landed.pathname, '/chat');
  assert.equal(landed.searchParams.get('room'), 'club');
  assert.equal(landed.searchParams.get('stage'), '1');
  await a.waitForSelector('[data-stage-root]', { timeout: 60000 * scale });
  await a.waitForSelector('[data-stage-column="stage"]', { visible: true, timeout: 60000 * scale });

  // 7. Folding the Go live group hides the rows and survives a reload.
  await a.goto(`${base}/chat?room=main`);
  await ready(a);
  await a.waitForSelector('[data-sidebar-fold="golive"]', { visible: true, timeout: 60000 * scale });
  assert.equal(await a.$eval('[data-sidebar-fold="golive"]', (el) => el.getAttribute('aria-expanded')), 'true');
  await a.click('[data-sidebar-fold="golive"]');
  await a.waitForFunction(
    () =>
      document.querySelector('[data-sidebar-fold="golive"]')?.getAttribute('aria-expanded') === 'false' &&
      document.querySelectorAll('a[data-golive-row]').length === 0,
    { timeout: 10000 * scale },
  );
  await a.reload();
  await ready(a);
  await a.waitForSelector('[data-sidebar-fold="golive"]', { visible: true, timeout: 60000 * scale });
  await sleep(400);
  assert.equal(
    await a.$eval('[data-sidebar-fold="golive"]', (el) => el.getAttribute('aria-expanded')),
    'false',
    'Go live stays folded after reload',
  );
  assert.equal(await a.$$eval('a[data-golive-row]', (els) => els.length), 0, 'Go live rows stay hidden after reload');

  assert.deepEqual(alice.errors, [], 'no Alice page errors');
  assert.deepEqual(bob.errors, [], 'no Bob page errors');
  await alice.context.close();
  await bob.context.close();
  console.log(
    'PASS go live list: hidden from members (no status?rooms=), ordered by Central day, Needs stream key -> Ready -> Live, opens /chat?room=club&stage=1, folds across reload, desktop and phone.',
  );
} finally {
  await browser.close();
  await new Promise((r) => stub.close(r));
}
