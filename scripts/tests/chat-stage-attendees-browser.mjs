// #570 Webinar attendees browser check (localhost:3570, fixture 127.0.0.1:54770).
// Stand-in LiveKit (127.0.0.1:54870) with signed webhooks + local Ably hub (127.0.0.1:54970).
// Synthetic accounts only (Alice = admin, Bob = member).
// Verifies:
//  1. Live host view (desktop): admin sees "Watching" list grow when Bob joins and shrink when Bob
//     leaves, alphabetically with Admin badge, without reloading the page;
//  2. Phone host view (390x844): admin taps "2 watching" -> opens "Watching" sheet with both names;
//  3. Member view: Bob sees NO "Watching" list or toggle, downloads/requests nothing from
//     /api/chat/stage/attendees, and a direct fetch to /api/chat/stage/attendees gets 403;
//  4. After broadcast ends: admin opens "Who watched" on the ended notice (and in the host view)
//     and sees both names alphabetically with first-joined time, minutes watched, total count, and
//     Copy list button; Bob sees no "Who watched" control.
// With CHAT_SHOT_DIR set, saves watching-live.png, watching-phone.png, and who-watched.png.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import { MsgPack as msgpack } from '@ably/pubsub-device/msgpack';
import { AccessToken } from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3570';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54770';
const STUB = 'http://127.0.0.1:54870';
const HUB_PORT = 54970;
for (const url of [base, fixture, STUB]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const ROOM = 'main';
const VIDEO_ROOM = `chat-${ROOM}`;
const WEBHOOK_KEY = 'APIsyntheticNeverReal';
const WEBHOOK_SECRET = 'synthetic-livekit-secret-never-a-production-secret';
const GRACE_MS = 20_000;

const control = async (path, body = {}) => {
  const r = await fetch(`${fixture}/test/${path}`, {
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
const until = async (check, what, ms = 45_000) => {
  for (let waited = 0; ; waited += 200) {
    const val = await check();
    if (val) return val;
    assert(waited < ms * scale, `timed out: ${what}`);
    await sleep(200);
  }
};

// --- Stand-in LiveKit server + signed webhooks ---
const lk = { rooms: new Map(), people: new Map() };
const ns = (ms) => String(BigInt(ms) * 1_000_000n);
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
    room_id: 'RM_att',
    ...(i.startedAt ? { started_at: ns(i.startedAt) } : {}),
    ...(i.endedAt ? { ended_at: ns(i.endedAt) } : {}),
  },
});
const distinctMembers = () => new Set([...lk.people.keys()].map((id) => id.split('#')[0])).size;
const personProto = ([identity, p]) => ({
  identity,
  name: p.name,
  joined_at: String(Math.floor(p.joinedAt / 1000)),
  joined_at_ms: String(p.joinedAt),
  attributes: p.tab ? { tab: p.tab } : {},
});

let webhookSeq = 0;
const sendWebhook = async (event, extra = {}) => {
  const payload = {
    event,
    id: `EV_att_${++webhookSeq}`,
    room: { name: VIDEO_ROOM },
    ...extra,
  };
  const body = JSON.stringify(payload);
  const signer = new AccessToken(WEBHOOK_KEY, WEBHOOK_SECRET);
  signer.sha256 = createHash('sha256').update(body).digest('base64');
  const r = await fetch(`${base}/api/chat/stage/livekit-webhook`, {
    method: 'POST',
    headers: { 'content-type': 'application/webhook+json', authorization: await signer.toJwt() },
    body,
  });
  assert.equal(r.status, 200, `webhook ${event} status ${r.status}`);
};

const stub = http.createServer(async (req, res) => {
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const url = new URL(req.url, STUB);
  const send = (value, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json', 'access-control-allow-origin': '*' });
    res.end(JSON.stringify(value));
  };
  const live = lk.rooms.get(VIDEO_ROOM);
  if (url.pathname === '/test/state') {
    return send({
      started: !!live,
      publishing: !!live?.publishing,
      viewers: Math.max(1, distinctMembers()),
    });
  }
  if (url.pathname === '/test/join') {
    const id = url.searchParams.get('identity');
    const name = url.searchParams.get('name') ?? '';
    const tab = url.searchParams.get('tab') || undefined;
    if (id) {
      lk.people.set(id, { name, tab, joinedAt: Date.now() });
    }
    return send({ ok: true });
  }
  if (url.pathname === '/test/leave') {
    const id = url.searchParams.get('identity');
    if (id) lk.people.delete(id);
    return send({ ok: true });
  }
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
  const call = req.url.replace('/twirp/livekit.', '');
  const room = body.room_name ?? body.roomName ?? body.room;
  if (call === 'Ingress/ListIngress') {
    return send({ items: [...lk.rooms].filter(([n]) => !room || n === room).map(([n, i]) => info(n, i)) });
  }
  if (call === 'Ingress/CreateIngress') {
    const i = { id: `IN_att_${lk.rooms.size + 1}`, key: 'FAKE-KEY-ATTENDEES', publishing: false };
    lk.rooms.set(room, i);
    return send(info(room, i));
  }
  if (call === 'RoomService/ListRooms') {
    return send({ rooms: live ? [{ name: VIDEO_ROOM, metadata: '' }] : [] });
  }
  if (call === 'RoomService/DeleteRoom') {
    if (room === VIDEO_ROOM) lk.people.clear();
    return send({});
  }
  if (call === 'RoomService/GetParticipant') {
    const found = room === VIDEO_ROOM ? lk.people.get(body.identity) : null;
    return found ? send(personProto([body.identity, found])) : send({ code: 'not_found', msg: 'none' }, 404);
  }
  if (call === 'RoomService/ListParticipants') {
    return room === VIDEO_ROOM && live
      ? send({ participants: [...lk.people].map(personProto) })
      : send({ code: 'not_found', msg: 'none' }, 404);
  }
  return send({ code: 'unimplemented', msg: call }, 501);
});
await new Promise((r) => stub.listen(54870, '127.0.0.1', r));

// --- Fake WebRTC stage feed ---
const fakeFeed = (stubUrl) => {
  window.__chatStageFeedForTests = async ({ token, video, events }) => {
    const claims = JSON.parse(atob(token.split('.')[1].replace(/-/g, '+').replace(/_/g, '/')));
    const identity = claims.sub;
    const tell = (path) =>
      fetch(
        `${stubUrl}/test/${path}?identity=${encodeURIComponent(identity)}&name=${encodeURIComponent(claims.name ?? '')}&tab=${encodeURIComponent(claims.attributes?.tab ?? '')}`,
        { keepalive: true },
      ).catch(() => {});
    await tell('join');
    const canvas = document.createElement('canvas');
    canvas.width = 1280;
    canvas.height = 720;
    const ctx = canvas.getContext('2d');
    let tick = 0;
    const draw = () => {
      tick++;
      const g = ctx.createLinearGradient(0, 0, 1280, 720);
      g.addColorStop(0, '#16324f');
      g.addColorStop(1, '#3b1f4a');
      ctx.fillStyle = g;
      ctx.fillRect(0, 0, 1280, 720);
      ctx.fillStyle = 'rgba(255,255,255,.12)';
      ctx.fillRect((tick * 8) % 1280, 0, 80, 720);
      ctx.fillStyle = '#fff';
      ctx.textAlign = 'center';
      ctx.font = '700 60px sans-serif';
      ctx.fillText('WEBINAR LIVE', 640, 350);
    };
    draw();
    const drawing = setInterval(draw, 120);
    const stream = canvas.captureStream(10);
    let on = false;
    let closed = false;
    let lastViewers = -1;
    events.connection('connected');
    events.audioBlocked(false);
    const poll = setInterval(async () => {
      const state = await fetch(`${stubUrl}/test/state`).then((r) => r.json()).catch(() => null);
      if (closed || !state) return;
      if (!state.started) {
        events.video(false);
        events.connection('ended');
        clearInterval(poll);
        return;
      }
      if (state.publishing && !on) {
        on = true;
        video.srcObject = stream;
        void video.play().catch(() => {});
        events.video(true);
      } else if (!state.publishing && on) {
        on = false;
        video.srcObject = null;
        events.video(false);
      }
      if (state.viewers !== lastViewers) {
        lastViewers = state.viewers;
        events.viewers(state.viewers);
      }
    }, 200);
    return {
      startAudio: async () => {},
      setVolume: () => {},
      close: () => {
        closed = true;
        clearInterval(poll);
        clearInterval(drawing);
        void tell('leave');
      },
    };
  };
};

// --- Fake Ably hub ---
const conns = new Map();
let serial = 0;
const decode = (token) => JSON.parse(Buffer.from(token.replace(/^fake\./, ''), 'base64url').toString());
function deliver(conn, frame) {
  void conn.page.evaluate((id, f) => window.__ablyFakeDeliver(id, f), conn.id, JSON.stringify(frame)).catch(() => {});
}
function connected(conn) {
  deliver(conn, {
    action: 4,
    connectionId: `c${conn.key}:${++serial}`,
    connectionDetails: {
      clientId: conn.clientId,
      connectionKey: `k${conn.key}:${serial}`,
      maxMessageSize: 65536,
      maxFrameSize: 524288,
      maxInboundRate: 250,
      connectionStateTtl: 120000,
      maxIdleInterval: 0,
      serverId: 'fake',
    },
  });
}
function grant(conn, token) {
  const t = decode(token);
  conn.clientId = t.clientId;
  conn.capability = JSON.parse(t.capability);
}
function handleFrame(page, who, id, kind, data) {
  const key = `${who}:${id}`;
  if (kind === 'open') {
    const conn = { page, who, id, key, channels: new Set() };
    grant(conn, new URL(data).searchParams.get('access_token'));
    conns.set(key, conn);
    connected(conn);
    return;
  }
  const conn = conns.get(key);
  if (!conn) return;
  if (kind === 'close') {
    conns.delete(key);
    return;
  }
  const m = JSON.parse(data);
  const can = (op) => conn.capability[m.channel]?.includes(op);
  if (m.action === 0) return deliver(conn, { action: 0 });
  if (m.action === 17) {
    grant(conn, m.auth.accessToken);
    return connected(conn);
  }
  if (m.action === 10) {
    if (!can('subscribe')) return deliver(conn, { action: 9, channel: m.channel, error: { code: 40160, statusCode: 401, message: 'denied' } });
    conn.channels.add(m.channel);
    return deliver(conn, { action: 11, channel: m.channel, flags: (can('publish') ? 131072 : 0) | 262144 });
  }
  if (m.action === 12) {
    conn.channels.delete(m.channel);
    return deliver(conn, { action: 13, channel: m.channel });
  }
  if (m.action === 7) return deliver(conn, { action: 8 });
  if (m.action === 15) return deliver(conn, { action: 1, msgSerial: m.msgSerial, count: m.messages.length });
}
async function attachFakeAbly(page, who, attendeeRequests) {
  await page.exposeFunction('__ablyFake', (id, kind, data) => handleFrame(page, who, id, kind, data));
  await page.evaluateOnNewDocument(() => {
    const Real = window.WebSocket;
    const open = new Map();
    let n = 0;
    window.__ablyFakeDeliver = (id, f) => open.get(id)?.onmessage?.({ data: f });
    class Fake {
      static CONNECTING = 0;
      static OPEN = 1;
      static CLOSING = 2;
      static CLOSED = 3;
      constructor(url, protocols) {
        if (!String(url).includes('ably')) return new Real(url, protocols);
        this.url = String(url);
        this.readyState = 0;
        this.id = ++n;
        this.binaryType = 'blob';
        open.set(this.id, this);
        setTimeout(() => {
          this.readyState = 1;
          this.onopen?.({});
          window.__ablyFake(this.id, 'open', this.url);
        }, 0);
      }
      send(data) {
        window.__ablyFake(this.id, 'frame', String(data));
      }
      close() {
        if (this.readyState === 3) return;
        this.readyState = 3;
        open.delete(this.id);
        window.__ablyFake(this.id, 'close', '');
        setTimeout(() => this.onclose?.({ code: 1000, wasClean: true }), 0);
      }
    }
    window.WebSocket = Fake;
  });
  await page.setRequestInterception(true);
  page.on('request', (request) => {
    if (request.url().includes('/api/chat/stage/attendees')) attendeeRequests.push(request.url());
    if (!request.url().includes('/requestToken')) return void request.continue();
    const cors = {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Headers': '*',
      'Access-Control-Allow-Methods': 'POST,OPTIONS',
    };
    if (request.method() === 'OPTIONS') return void request.respond({ status: 204, headers: cors });
    const body = JSON.parse(request.postData());
    const token =
      'fake.' + Buffer.from(JSON.stringify({ clientId: body.clientId, capability: body.capability })).toString('base64url');
    void request.respond({
      status: 200,
      contentType: 'application/json',
      headers: cors,
      body: JSON.stringify({
        token,
        keyName: body.keyName,
        issued: Date.now(),
        expires: Date.now() + 3600e3,
        capability: body.capability,
        clientId: body.clientId,
      }),
    });
  });
}

const hub = http.createServer((req, res) => {
  const chunks = [];
  req.on('data', (c) => chunks.push(c));
  req.on('end', () => {
    const match = req.url.match(/^\/channels\/([^/]+)\/messages/);
    if (req.method !== 'POST' || !match) {
      res.writeHead(404);
      return res.end();
    }
    const channel = decodeURIComponent(match[1]);
    const raw = Buffer.concat(chunks);
    const body = String(req.headers['content-type']).includes('msgpack')
      ? msgpack.decode(raw)
      : JSON.parse(raw.toString());
    const messages = (Array.isArray(body) ? body : [body]).map((x) => ({
      ...x,
      data: typeof x.data === 'string' || Buffer.isBuffer(x.data) ? String(x.data) : JSON.stringify(x.data),
      encoding: typeof x.data === 'string' || Buffer.isBuffer(x.data) ? x.encoding : 'json',
      id: `s${++serial}:0`,
      timestamp: Date.now(),
    }));
    res.writeHead(201, { 'content-type': 'application/json' });
    res.end('{}');
    for (const conn of conns.values()) {
      if (conn.channels.has(channel)) {
        deliver(conn, { action: 15, channel, id: `p${serial}`, connectionId: 'server', timestamp: Date.now(), messages });
      }
    }
  });
});
await new Promise((r) => hub.listen(HUB_PORT, '127.0.0.1', r));

await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");
const members = Object.fromEntries(
  (await sql(`select p.email, m.id, m.display_name from profiles p join longboard_chat_members m on m.user_id=p.id where p.email in ('alice@example.test','bob@example.test')`))
    .map((r) => [r.email, { id: r.id, name: r.display_name }]),
);
const aliceSeat = `${members['alice@example.test'].id}#00000001`;
const bobSeat = `${members['bob@example.test'].id}#00000001`;

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const DESKTOP = { width: 1440, height: 900 };
const PHONE = { width: 390, height: 844, isMobile: true, hasTouch: true };

const newPage = async (who, viewport = DESKTOP) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  const attendeeRequests = [];
  page.on('pageerror', (e) => errors.push(e.message));
  page.on('dialog', (d) => {
    errors.push(`dialog: ${d.message()}`);
    void d.dismiss().catch(() => {});
  });
  await attachFakeAbly(page, who, attendeeRequests);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(fakeFeed, STUB);
  return { who, context, page, errors, attendeeRequests };
};

const shot = async (page, name) => {
  if (!shots) return;
  await sleep(500);
  await page.evaluate(() => document.querySelectorAll('nextjs-portal').forEach((e) => e.remove()));
  await page.screenshot({ path: `${shots}/${name}.png` });
};

const watchingNames = (page) =>
  page.evaluate(() =>
    [...document.querySelectorAll('[data-stage-watching-row]')]
      .filter((e) => e.checkVisibility())
      .map((e) => ({
        name: e.querySelector('[data-stage-watching-name]')?.textContent?.trim() ?? '',
        admin: !!e.querySelector('[data-stage-watching-admin]'),
      })),
  );

try {
  // 1. Set up LB ingress & start broadcast.
  const alice = await newPage('alice', DESKTOP);
  await signIn(alice.page, base, 'alice@example.test', { composer: 'textarea[aria-label="Message LB"]' });
  const setupRes = await alice.page.evaluate(async () => {
    const r = await fetch('/api/chat/stage/live', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room: 'main', action: 'open' }),
    });
    return r.status;
  });
  assert.equal(setupRes, 200, 'admin sets up LB ingress');

  const startedAt = Date.now() - 4 * 60_000;
  Object.assign(lk.rooms.get(VIDEO_ROOM), { publishing: true, startedAt, endedAt: 0 });
  await sendWebhook('ingress_started');

  await until(
    async () => (await sql(`select count(*)::int n from chat_stage_broadcasts where room_slug='main' and ended_at is null`))[0].n === 1,
    'open broadcast row created in chat_stage_broadcasts',
  );

  // Alice opens desktop host view & joins via webhook (4 min ago so ended minutes show cleanly).
  await alice.page.goto(`${base}/chat?room=main&stage=1`, { waitUntil: 'domcontentloaded' });
  await alice.page.waitForSelector('[data-stage-watching-header]', { visible: true, timeout: 60_000 * scale });
  // #573: Watching starts closed by default, showing count only; clicking opens it.
  assert.equal(await alice.page.$eval('[data-stage-watching-header]', (e) => e.getAttribute('aria-expanded')), 'false');
  await alice.page.click('[data-stage-watching-header]');
  await alice.page.evaluate(() => { window.__notReloaded = true; });

  lk.people.set(aliceSeat, { name: 'Alice', joinedAt: Date.now() - 240_000 });
  await sendWebhook('participant_joined', {
    created_at: Math.floor((Date.now() - 240_000) / 1000),
    participant: { identity: aliceSeat, name: 'Alice' },
  });

  await until(async () => (await watchingNames(alice.page)).length === 1, 'Alice sees herself in Watching list');
  assert.deepEqual(await watchingNames(alice.page), [{ name: 'Alice', admin: true }], 'Alice marked Admin');
  assert.equal(await alice.page.evaluate(() => window.__notReloaded), true, 'no page reload for Alice');

  // 2. Bob joins -> Alice's Watching list grows to ['Alice', 'Bob'] without reload!
  lk.people.set(bobSeat, { name: 'Bob', joinedAt: Date.now() - 180_000 });
  await sendWebhook('participant_joined', {
    created_at: Math.floor((Date.now() - 180_000) / 1000),
    participant: { identity: bobSeat, name: 'Bob' },
  });

  await until(async () => (await watchingNames(alice.page)).length === 2, 'Alice sees Watching list grow to 2 without reload');
  assert.deepEqual(
    await watchingNames(alice.page),
    [
      { name: 'Alice', admin: true },
      { name: 'Bob', admin: false },
    ],
    'alphabetical Watching list with Alice marked Admin',
  );
  assert.equal(await alice.page.evaluate(() => window.__notReloaded), true, 'still no page reload');
  await shot(alice.page, 'watching-live');

  // 3. Phone host view (390x844): admin taps "2 watching" -> opens Watching sheet with both names!
  const alicePhone = await newPage('alice-phone', PHONE);
  await signIn(alicePhone.page, base, 'alice@example.test', { next: '/chat?room=main&stage=1' });
  await alicePhone.page.waitForSelector('[data-stage-watching-toggle]', { visible: true, timeout: 60_000 * scale });
  await alicePhone.page.click('[data-stage-watching-toggle]');
  await alicePhone.page.waitForSelector('[data-stage-watching-sheet]', { visible: true, timeout: 30_000 * scale });
  await until(async () => (await watchingNames(alicePhone.page)).length === 2, 'phone host sheet shows 2 watching');
  assert.deepEqual(await watchingNames(alicePhone.page), [
    { name: 'Alice', admin: true },
    { name: 'Bob', admin: false },
  ]);
  await shot(alicePhone.page, 'watching-phone');
  await alicePhone.context.close();

  // 4. Member view: Bob has NO Watching list/toggle, makes zero attendees requests, and API refuses with 403.
  const bob = await newPage('bob', DESKTOP);
  await signIn(bob.page, base, 'bob@example.test');
  await bob.page.goto(`${base}/chat?room=main&stage=1`, { waitUntil: 'domcontentloaded' });
  await bob.page.waitForSelector('[data-stage-root="main"]', { timeout: 60_000 * scale });
  await bob.page.waitForSelector('[data-stage-video]', { visible: true, timeout: 60_000 * scale });
  await sleep(800);
  assert.equal(await bob.page.$('[data-stage-watching]'), null, 'member has no Watching panel');
  assert.equal(await bob.page.$('[data-stage-watching-toggle]'), null, 'member has no Watching button');
  assert.equal(await bob.page.$('[data-stage-who-watched-panel]'), null, 'member has no Who watched panel');
  assert.deepEqual(bob.attendeeRequests, [], 'member made zero /api/chat/stage/attendees requests');
  const bobApiStatus = await bob.page.evaluate(async () => (await fetch('/api/chat/stage/attendees?room=main')).status);
  assert.equal(bobApiStatus, 403, 'attendees API refuses member with 403');

  // 5. Bob leaves -> Alice's Watching list shrinks back to ['Alice'] without reload!
  await bob.page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  const bobPrefix = `${members['bob@example.test'].id}#`;
  for (const id of [...lk.people.keys()]) {
    if (id.startsWith(bobPrefix)) lk.people.delete(id);
  }
  await sendWebhook('participant_left', {
    created_at: Math.floor(Date.now() / 1000),
    participant: { identity: bobSeat, name: 'Bob' },
  });
  await until(async () => (await watchingNames(alice.page)).length === 1, 'Alice sees Watching list shrink when Bob leaves');
  assert.deepEqual(await watchingNames(alice.page), [{ name: 'Alice', admin: true }]);
  assert.equal(await alice.page.evaluate(() => window.__notReloaded), true, 'still no reload after leave');

  // 6. Broadcast ends -> ended notice appears; admin opens "Who watched" and sees both names with minutes!
  Object.assign(lk.rooms.get(VIDEO_ROOM), { publishing: false, endedAt: Date.now() });
  await sendWebhook('ingress_ended');
  await until(
    async () => (await sql(`select count(*)::int n from chat_stage_broadcasts where room_slug='main' and ended_at is not null`))[0].n === 1,
    'broadcast marked ended after grace period',
    GRACE_MS + 60_000,
  );

  // Open LB room as Alice and open "Who watched" on the ended notice.
  await alice.page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await alice.page.waitForSelector('[data-stage-who-watched-button]', { visible: true, timeout: 60_000 * scale });
  await alice.page.click('[data-stage-who-watched-button]');
  await alice.page.waitForSelector('[data-stage-who-watched-card]', { visible: true, timeout: 30_000 * scale });
  await until(
    () => alice.page.evaluate(() => document.querySelectorAll('[data-stage-who-watched-row]').length === 2),
    'Who watched card lists both attendees',
  );
  const report = await alice.page.evaluate(() => ({
    count: document.querySelector('[data-stage-who-watched-count]')?.textContent?.trim(),
    hasCopy: !!document.querySelector('[data-stage-who-watched-copy]'),
    rows: [...document.querySelectorAll('[data-stage-who-watched-row]')].map((row) => ({
      name: row.querySelector('[data-stage-who-watched-name]')?.textContent?.trim(),
      admin: !!row.querySelector('[data-stage-who-watched-admin]'),
      minutes: row.querySelector('[data-stage-who-watched-minutes]')?.textContent?.trim(),
    })),
  }));
  assert.equal(report.count, 'Who watched · 2', 'total count shown');
  assert.equal(report.hasCopy, true, 'Copy list button present');
  assert.deepEqual(
    report.rows.map((r) => [r.name, r.admin]),
    [
      ['Alice', true],
      ['Bob', false],
    ],
    'alphabetical attendees with Alice marked Admin',
  );
  for (const r of report.rows) assert.match(r.minutes, /min|hr/, `minutes shown for ${r.name}: ${r.minutes}`);
  await alice.page.evaluate(() => document.querySelector('[data-stage-who-watched-card]')?.scrollIntoView({ block: 'center' }));
  await shot(alice.page, 'who-watched');

  // Verify Bob (member) sees NO "Who watched" button on the ended notice.
  await bob.page.goto(`${base}/chat?room=main`, { waitUntil: 'domcontentloaded' });
  await bob.page.waitForSelector('textarea[aria-label="Message LB"]', { visible: true, timeout: 60_000 * scale });
  await sleep(600);
  assert.equal(await bob.page.$('[data-stage-who-watched-control]'), null, 'member sees no Who watched button on ended notice');

  // Verify host view when no broadcast is live also shows "Who watched" with the past broadcast selector.
  await alice.page.goto(`${base}/chat?room=main&stage=1`, { waitUntil: 'domcontentloaded' });
  await alice.page.waitForSelector('[data-stage-who-watched-panel]', { visible: true, timeout: 60_000 * scale });
  await until(
    () => alice.page.evaluate(() => document.querySelectorAll('[data-stage-who-watched-panel] [data-stage-who-watched-row]').length === 2),
    'host view shows past broadcast attendees when not live',
  );
  assert(await alice.page.$('[data-stage-broadcast-select]'), 'past broadcasts selector present in host view');

  assert.deepEqual(alice.errors, [], 'alice: no page errors');
  assert.deepEqual(bob.errors, [], 'bob: no page errors');
  await alice.context.close();
  await bob.context.close();
  console.log('PASS chat-stage-attendees: live Watching list updates without reload, phone sheet, member blocked/403, ended Who watched with minutes & Copy list, host view history.');
} finally {
  await browser.close();
  stub.close();
  hub.close();
}
