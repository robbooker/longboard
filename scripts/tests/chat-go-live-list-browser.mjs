// #563 Admin "Go live" webinar list in the left sidebar (localhost:3563, database 127.0.0.1:54763).
// No real LiveKit is reached: the server's LiveKit calls go to this test's stand-in on 127.0.0.1:54633
// (the manifest's `livekit` preset points LIVEKIT_URL at it), one made-up ingress per room.
// Synthetic members and messages only. Alice is a chat admin, Bob a member.
//  - Bob has no Go live group and his page never asks /api/chat/stage/status?rooms=;
//  - the list is read from the real schedule in the database (chat_webinar_series + chat_webinar_dates), seeded
//    here: five rooms, a paused series that must stay out, and a one-off Longboard webinar today at 9:30 AM;
//  - Alice (also the chat owner here) sees the five rows in the right Central-time order for the test's clock,
//    the Longboard row with "Today 9:30 AM" and a link to the Studio host page (/chat/studio?room=main,
//    the Studio is on for main in this test), the others "Needs stream key" at first with the usual link;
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
  { name: 'IC Short Sellers Webinar', slug: 'ic-webinar', days: [4], minutes: 7 * 60 + 15 },
  { name: 'Longboard AI Webinar', slug: 'main', days: [1, 3, 4], minutes: 10 * 60 },
];
const WEEKDAY_INDEX = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
// The one-off Longboard webinar seeded for today: it wins over the room's usual 10:00 AM.
const ONE_OFF = { slug: 'main', minutes: 9 * 60 + 30, when: 'Today 9:30 AM' };
// The Studio is on for this room only (CHAT_STUDIO_MEMBER_ROOMS in the manifest's goLiveStudio preset).
const STUDIO_ROOM = 'main';
const expectedHref = (slug) => (slug === STUDIO_ROOM ? `/chat/studio?room=${slug}` : `/chat?room=${slug}&stage=1`);
const chicagoDate = (now = Date.now()) =>
  new Intl.DateTimeFormat('en-CA', { timeZone: 'America/Chicago', year: 'numeric', month: '2-digit', day: '2-digit' }).format(new Date(now));
const expectedOrder = (now = Date.now()) => {
  const short = new Intl.DateTimeFormat('en-US', { timeZone: 'America/Chicago', weekday: 'short' }).format(new Date(now));
  const today = WEEKDAY_INDEX[short];
  assert(today !== undefined, `unexpected weekday: ${short}`);
  const offset = (item) => {
    if (!item.days.length) return 99;
    if (item.days.includes(today)) return 0;
    return Math.min(...item.days.map((d) => (d - today + 7) % 7));
  };
  return SCHEDULE.map((item, index) =>
    item.slug === ONE_OFF.slug
      ? { item: { ...item, minutes: ONE_OFF.minutes }, index, off: 0 }
      : { item, index, off: offset(item) },
  )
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
  // Nobody is in the Studio: the Studio's "live" read finds no host.
  if (call === 'RoomService/GetParticipant') return send({ code: 'not_found', msg: 'participant does not exist' }, 404);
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
// The Studio link is for the chat owner: the manifest names this account as the owner.
assert.equal(
  (await sql("select id from profiles where email='alice@example.test'"))[0]?.id,
  '00000000-0000-4000-8000-000000000001',
  'Alice is the account the manifest names as the chat owner',
);

// The real schedule: one series per webinar (ISO weekdays; 1-4 are the same numbers as SCHEDULE's),
// a paused series that must not be listed, and a one-off Longboard webinar today.
for (const item of SCHEDULE) {
  const hhmm = `${String(Math.floor(item.minutes / 60)).padStart(2, '0')}:${String(item.minutes % 60).padStart(2, '0')}:00`;
  await sql(
    `insert into chat_webinar_series(room_slug, title, weekdays, start_time, duration_minutes, starts_on)
     values($1, $2, $3::smallint[], $4::time, 60, '2026-01-01')`,
    [item.slug, item.name, `{${item.days.join(',')}}`, hhmm],
  );
}
await sql(
  `insert into chat_webinar_series(room_slug, title, weekdays, start_time, duration_minutes, starts_on, active)
   values('public-webinar', 'Paused Public Webinar', '{1,2,3,4,5,6,7}'::smallint[], '06:00', 60, '2026-01-01', false)`,
);
await sql(
  `insert into chat_webinar_dates(room_slug, kind, on_date, start_time, duration_minutes, title)
   values('main', 'extra', $1::date, '09:30', 60, 'Longboard AI Webinar')`,
  [chicagoDate()],
);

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
      // The Studio row shows no "Needs stream key" note (the Studio needs no key), so it is not waited on.
      return rows.length === SCHEDULE.length && rows.every((r) => r.slug === STUDIO_ROOM || r.status.length > 0)
        ? rows
        : null;
    },
    'every Go live row with a status mark',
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

  // 2. Alice (admin): sees the Go live heading at the very top of the sidebar and 5 rows in Central-time order, all "Needs stream key".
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
  const expected = expectedOrder(Date.now());
  // #663: this test runs with the real start, so Go live is folded until its heading is clicked. Folded, it
  // shows no rows, says a webinar is due today, and has asked about today's rooms only.
  const foldedMark = () => a.$eval('[data-sidebar-fold="golive"]', (el) => el.querySelector('[data-golive-folded]')?.getAttribute('data-golive-folded') ?? null);
  assert.equal(await a.$eval('[data-sidebar-fold="golive"]', (el) => el.getAttribute('aria-expanded')), 'false', 'Go live starts folded');
  assert.equal(await a.$$eval('a[data-golive-row]', (els) => els.length), 0, 'no Go live rows while folded');
  assert.equal(await foldedMark(), 'today', 'the folded heading says a webinar is due today');
  const todaySlugs = expected.filter((e) => e.today).map((e) => e.slug).sort();
  const askedRooms = () => alice.asked.filter((req) => req.includes('/status?rooms=')).map((req) => new URL(req.split(' ')[1], base).searchParams.get('rooms').split(',').sort().join(','));
  await until(async () => askedRooms().length > 0, 'the folded list asks about today\'s webinars');
  assert.deepEqual([...new Set(askedRooms())], [todaySlugs.join(',')], 'folded: only the rooms due today are checked');
  await a.click('[data-sidebar-fold="golive"]');
  const initial = await waitStatusesLoaded(a);
  assert.deepEqual(
    initial.map((r) => r.slug),
    expected.map((e) => e.slug),
    `row order matches Central weekday (${expected.map((e) => e.slug).join(', ')})`,
  );
  for (let i = 0; i < expected.length; i++) {
    assert.equal(initial[i].name, expected[i].name);
    assert.equal(initial[i].href, expectedHref(expected[i].slug), `${expected[i].slug} link`);
    assert.equal(initial[i].today, expected[i].today);
    if (expected[i].today) assert.match(initial[i].when, /^Today \d+:\d\d [AP]M$/, `${expected[i].slug} marked Today`);
    else assert.match(initial[i].when, /^(Sun|Mon|Tue|Wed|Thu|Fri|Sat) \d+:\d\d [AP]M$/, `${expected[i].slug} shows its next day`);
    assert.equal(
      initial[i].status,
      expected[i].slug === STUDIO_ROOM ? '' : 'Needs stream key',
      `${expected[i].slug} initial status`,
    );
  }
  // The Longboard room is in the list, from the database: today's one-off time, not the usual 10:00 AM,
  // and its link is the Studio host page.
  const longboard = initial.find((r) => r.slug === 'main');
  assert(longboard, 'the Longboard room has a Go live row');
  assert.equal(longboard.name, 'Longboard AI Webinar');
  assert.equal(longboard.when, ONE_OFF.when, 'the one-off time today wins over the usual time');
  assert.equal(longboard.href, '/chat/studio?room=main', 'the Longboard row opens the Studio host page');
  assert(!initial.some((r) => r.slug === 'public-webinar'), 'a paused series is not listed');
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
  for (const slug of ['rockwell', 'ic-webinar']) {
    assert.equal(liveMap[slug].status, 'Needs stream key', `${slug} still Needs stream key`);
  }
  assert.equal(liveMap.main.status, '', 'the Studio row shows no stream key note');
  await shot(a, 'go-live-list-desktop');

  // 5. Phone room list (390x844): Go live group visible with the same Live/Ready/Needs stream key mix and no sideways scroll.
  const phone = await newPage({ width: 390, height: 844, isMobile: true, hasTouch: true });
  await signIn(phone.page, base, 'alice@example.test', { next: '/chat' });
  await phone.page.waitForSelector('[data-sidebar-fold="golive"]', { visible: true, timeout: 60000 * scale });
  // #663: a new device starts folded here too; the heading carries the mark and a tap opens the list.
  assert.equal(await phone.page.$eval('[data-sidebar-fold="golive"]', (el) => el.getAttribute('aria-expanded')), 'false', 'phone: Go live starts folded');
  await phone.page.waitForSelector('[data-sidebar-fold="golive"] [data-golive-folded]', { visible: true, timeout: 60000 * scale });
  await phone.page.tap('[data-sidebar-fold="golive"]');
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
  // Alice opened the list in step 2. A saved choice is applied just after the page starts up (the first paint
  // is the folded start), so wait for it; reading at once was 'false' on a slow machine.
  await a.waitForFunction(() => document.querySelector('[data-sidebar-fold="golive"]')?.getAttribute('aria-expanded') === 'true', { timeout: 30000 * scale });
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

  // 8. #663: folded, the heading says Live once a webinar due today is live (today's one-off is in the Longboard room).
  assert.equal(await foldedMark(), 'today', 'folded again: still marked for today');
  const openedMain = await api(a, '/api/chat/stage/live', { room: 'main', action: 'open' });
  assert.equal(openedMain.status, 200, JSON.stringify(openedMain));
  await starts('main');
  await a.reload();
  await ready(a);
  await a.waitForSelector('[data-sidebar-fold="golive"] [data-golive-folded="live"]', { visible: true, timeout: 60000 * scale });
  assert.equal(await a.$eval('[data-sidebar-fold="golive"]', (el) => el.getAttribute('aria-expanded')), 'false', 'still folded while it says Live');
  assert.equal(await a.$$eval('a[data-golive-row]', (els) => els.length), 0);
  await shot(a, 'go-live-folded-live');

  assert.deepEqual(alice.errors, [], 'no Alice page errors');
  assert.deepEqual(bob.errors, [], 'no Bob page errors');
  await alice.context.close();
  await bob.context.close();
  console.log(
    'PASS go live list: hidden from members (no status?rooms=), read from the database schedule (Longboard row, one-off time, Studio link), ordered by Central day, Needs stream key -> Ready -> Live, opens /chat?room=club&stage=1, folds across reload, desktop and phone.',
  );
} finally {
  await browser.close();
  await new Promise((r) => stub.close(r));
}
