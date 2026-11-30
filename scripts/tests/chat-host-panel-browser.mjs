// #573 Pop-out host panel browser check (localhost:3573, fixture 127.0.0.1:54773).
// Stand-in LiveKit (127.0.0.1:54873) with signed webhooks + local Ably hub (127.0.0.1:54973).
// Synthetic accounts only (Alice = admin, Bob = member).
// Verifies:
//  1. Admin opens the host panel from the host view's "Pop out host panel" button (one window per room);
//  2. Watching starts closed showing count only; opening lists names; a member joining raises the count
//     and adds their name without reload;
//  3. A raised hand appears live in the host panel and can be lowered;
//  4. Launching a poll posts it into the room chat; the member votes in chat; live tally updates in the
//     host panel without reload; closing works;
//  5. Putting a stock on screen from the host panel reaches the member's stage;
//  6. Narrow window (480px wide) stacks tools above chat with a working collapse toggle and zero sideways scroll;
//  7. A member has no host-panel button, opening /chat/host-panel redirects to ordinary pop-out chat with
//     no host tools, and admin-only host APIs refuse them with 403.
// With CHAT_SHOT_DIR set, saves host-panel-closed.png, host-panel-watching-open.png, host-panel-poll.png
// (900x800) and host-panel-narrow.png (480x800).
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import { MsgPack as msgpack } from '@ably/pubsub-device/msgpack';
import { AccessToken } from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3573';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54773';
const STUB = 'http://127.0.0.1:54873';
const HUB_PORT = 54973;
for (const url of [base, fixture, STUB]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR;
if (shots) mkdirSync(shots, { recursive: true });
const scale = Number(process.env.CHAT_TIMING_SCALE || 1);
const ROOM = 'main';
const VIDEO_ROOM = `chat-${ROOM}`;
const WEBHOOK_KEY = 'APIsyntheticNeverReal';
const WEBHOOK_SECRET = 'synthetic-livekit-secret-never-a-production-secret';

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
const stays = async (check, what, ms = 1500) => {
  for (let waited = 0; waited < ms; waited += 200) {
    assert(await check(), `did not stay so: ${what}`);
    await sleep(200);
  }
};

// --- Stand-in LiveKit server + signed webhooks ---
const lk = { rooms: new Map(), people: new Map(), metadata: '' };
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
    room_id: 'RM_host',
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
  attributes: {
    ...(p.tab ? { tab: p.tab } : {}),
    ...(p.hand ? { hand: String(p.hand) } : {}),
  },
});

let webhookSeq = 0;
const sendWebhook = async (event, extra = {}) => {
  const payload = {
    event,
    id: `EV_host_${++webhookSeq}`,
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
      const existing = lk.people.get(id);
      lk.people.set(id, { name, tab, joinedAt: existing?.joinedAt ?? Date.now(), hand: existing?.hand ?? '' });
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
    const i = { id: `IN_host_${lk.rooms.size + 1}`, key: 'FAKE-KEY-HOST-PANEL', publishing: false };
    lk.rooms.set(room, i);
    return send(info(room, i));
  }
  if (call === 'RoomService/ListRooms') {
    return send({ rooms: live ? [{ name: VIDEO_ROOM, metadata: lk.metadata }] : [] });
  }
  if (call === 'RoomService/CreateRoom') {
    if (room === VIDEO_ROOM && typeof body.metadata === 'string') lk.metadata = body.metadata;
    return send({ name: room, metadata: lk.metadata });
  }
  if (call === 'RoomService/UpdateRoomMetadata') {
    if (room === VIDEO_ROOM && typeof body.metadata === 'string') lk.metadata = body.metadata;
    return send({ name: room, metadata: lk.metadata });
  }
  if (call === 'RoomService/DeleteRoom') {
    if (room === VIDEO_ROOM) {
      lk.people.clear();
      lk.metadata = '';
    }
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
  if (call === 'RoomService/UpdateParticipant') {
    const found = room === VIDEO_ROOM ? lk.people.get(body.identity) : null;
    if (!found) return send({ code: 'not_found', msg: 'none' }, 404);
    if (body.attributes && 'hand' in body.attributes) {
      found.hand = body.attributes.hand || '';
    }
    return send(personProto([body.identity, found]));
  }
  return send({ code: 'unimplemented', msg: call }, 501);
});
await new Promise((r) => stub.listen(54873, '127.0.0.1', r));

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
    ctx.fillStyle = '#182b49';
    ctx.fillRect(0, 0, 1280, 720);
    ctx.fillStyle = '#fff';
    ctx.textAlign = 'center';
    ctx.font = '700 56px sans-serif';
    ctx.fillText('WEBINAR LIVE', 640, 360);
    const stream = canvas.captureStream(5);
    let on = false;
    let closed = false;
    let lastViewers = -1;
    events.connection('connected');
    events.audioBlocked(false);
    const poll = setInterval(async () => {
      const state = await fetch(`${stubUrl}/test/state`).then((r) => r.json()).catch(() => null);
      if (closed || !state) return;
      if (state.publishing && !on) {
        on = true;
        video.srcObject = stream;
        void video.play().catch(() => {});
        events.video(true);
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
async function attachFakeAbly(page, who) {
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
const HOST_DESKTOP = { width: 900, height: 800 };
const HOST_NARROW = { width: 480, height: 800 };
const errors = [];

const newPage = async (who, viewport = DESKTOP) => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  page.on('pageerror', (e) => errors.push(`${who}: ${e.message}`));
  await attachFakeAbly(page, who);
  await page.setViewport(viewport);
  await page.evaluateOnNewDocument(fakeFeed, STUB);
  return { who, context, page };
};

const shot = async (page, name) => {
  if (!shots) return;
  await sleep(500);
  await page.evaluate(() => {
    document.querySelectorAll('nextjs-portal').forEach((e) => e.remove());
    document.activeElement?.blur();
  });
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

const sideways = (page) => page.evaluate(() => document.documentElement.scrollWidth - document.documentElement.clientWidth);

try {
  // 1. Alice sets up LB ingress, starts broadcast, and opens host view.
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

  const startedAt = Date.now() - 3 * 60_000;
  Object.assign(lk.rooms.get(VIDEO_ROOM), { publishing: true, startedAt, endedAt: 0 });
  await sendWebhook('ingress_started');
  await until(
    async () => (await sql(`select count(*)::int n from chat_stage_broadcasts where room_slug='main' and ended_at is null`))[0].n === 1,
    'open broadcast created',
  );

  lk.people.set(aliceSeat, { name: 'Alice', joinedAt: Date.now() - 180_000, hand: '' });
  await sendWebhook('participant_joined', {
    created_at: Math.floor((Date.now() - 180_000) / 1000),
    participant: { identity: aliceSeat, name: 'Alice' },
  });

  await alice.page.goto(`${base}/chat?room=main&stage=1`, { waitUntil: 'domcontentloaded' });
  // The host view's own button: the room header has one too ("Host panel"), which is on the page
  // before the stage opens, so the bare attribute could match either.
  await alice.page.waitForSelector('[data-stage-root]', { timeout: 60_000 * scale });
  const popoutBtn = '[data-stage-root] [data-host-panel-popout="main"]';
  await alice.page.waitForSelector(popoutBtn, { visible: true, timeout: 60_000 * scale });
  assert.equal(await alice.page.$eval(popoutBtn, (e) => e.textContent.trim()), 'Pop out host panel');

  // Click "Pop out host panel" -> opens one window at /chat/host-panel?room=main.
  await alice.page.click(popoutBtn);
  const hostPage = await until(
    async () => (await alice.context.pages()).find((p) => p.url().includes('/chat/host-panel')),
    'host panel window opens',
    60_000,
  );
  // The pop-out opens before the stand-in Ably can be attached to it (attachFakeAbly + reload, below).
  // Until then its Ably client reaches the real service with the test's made-up key, which answers
  // "no application id found in request" when it answers in time. Only that message, and only before
  // the stand-in is attached, is expected; every other page error still fails the test.
  let hostFakeAbly = false;
  hostPage.on('pageerror', (e) => {
    if (!hostFakeAbly && /no application id found in request/.test(e.message)) return;
    errors.push(`host-panel: ${e.message}`);
  });
  await hostPage.waitForSelector('[data-host-panel="main"]', { visible: true, timeout: 60_000 * scale });
  assert.equal(new URL(hostPage.url()).pathname + new URL(hostPage.url()).search, '/chat/host-panel?room=main');
  assert.equal(await hostPage.evaluate(() => window.opener), null, 'host panel has no opener handle');

  // Pressing again focuses existing window without opening a second one.
  await alice.page.click(popoutBtn);
  await stays(
    async () => (await alice.context.pages()).filter((p) => p.url().includes('/chat/host-panel')).length === 1,
    'second click opens no second host panel',
  );

  // Attach fake Ably to the popup and reload once at 900x800 so all subsequent live events push over Ably without reload.
  await attachFakeAbly(hostPage, 'alice-host');
  await hostPage.setViewport(HOST_DESKTOP);
  await hostPage.reload({ waitUntil: 'domcontentloaded' });
  hostFakeAbly = true;
  await hostPage.waitForSelector('[data-host-panel="main"]', { visible: true, timeout: 60_000 * scale });
  await hostPage.waitForSelector('[data-host-panel-live="live"]', { visible: true, timeout: 30_000 * scale });
  await hostPage.waitForSelector('[data-stage-watching-header]', { visible: true, timeout: 30_000 * scale });
  await hostPage.waitForSelector('textarea[aria-label="Message LB"]', { visible: true, timeout: 30_000 * scale });

  // No video and no sample Trade tape / Question queue.
  assert.equal(await hostPage.$('video'), null, 'host panel has no video');
  const bodyText = await hostPage.evaluate(() => document.body.innerText);
  assert(!/Trade tape/i.test(bodyText), 'no sample Trade tape in host panel');
  assert(!/Question queue/i.test(bodyText), 'no sample Question queue in host panel');

  // 2. Watching starts CLOSED by default, showing count "Watching · 1".
  await until(
    () => hostPage.evaluate(() => document.querySelector('[data-stage-watching-header]')?.textContent?.trim() === 'Watching · 1'),
    'Watching shows count 1 while closed',
  );
  assert.equal(
    await hostPage.$eval('[data-stage-watching-header]', (e) => e.getAttribute('aria-expanded')),
    'false',
    'Watching is closed by default',
  );
  assert.equal(await hostPage.$('[data-stage-watching-row]'), null, 'no attendee rows mounted while closed');
  await shot(hostPage, 'host-panel-closed');

  // Mark no reload from here on.
  await hostPage.evaluate(() => { window.__notReloaded = true; });

  // Open Watching -> lists Alice (Admin).
  await hostPage.click('[data-stage-watching-header]');
  await until(async () => (await watchingNames(hostPage)).length === 1, 'Alice listed when Watching opened');
  assert.deepEqual(await watchingNames(hostPage), [{ name: 'Alice', admin: true }]);

  // Bob joins -> count rises to 2 and Bob appears in Watching without reload!
  lk.people.set(bobSeat, { name: 'Bob', joinedAt: Date.now() - 30_000, hand: '' });
  await sendWebhook('participant_joined', {
    created_at: Math.floor((Date.now() - 30_000) / 1000),
    participant: { identity: bobSeat, name: 'Bob' },
  });
  await until(
    () => hostPage.evaluate(() => document.querySelector('[data-stage-watching-header]')?.textContent?.trim() === 'Watching · 2'),
    'Watching count rises to 2 without reload',
  );
  await until(async () => (await watchingNames(hostPage)).length === 2, 'Bob appears in Watching without reload');
  assert.deepEqual(await watchingNames(hostPage), [
    { name: 'Alice', admin: true },
    { name: 'Bob', admin: false },
  ]);
  assert.equal(await hostPage.evaluate(() => window.__notReloaded), true, 'host panel did not reload on join');
  await shot(hostPage, 'host-panel-watching-open');

  // 3. Bob signs in and opens LB stage; Bob raises hand -> appears in host panel -> Alice lowers it.
  const bob = await newPage('bob', DESKTOP);
  await signIn(bob.page, base, 'bob@example.test', { composer: 'textarea[aria-label="Message LB"]' });
  assert.equal(await bob.page.$('[data-host-panel-popout]'), null, 'member sees no Host panel button in room header');

  await bob.page.goto(`${base}/chat?room=main&stage=1`, { waitUntil: 'domcontentloaded' });
  await bob.page.waitForSelector('[data-stage-root="main"]', { timeout: 60_000 * scale });
  await bob.page.waitForSelector('[data-stage-video]', { visible: true, timeout: 60_000 * scale });
  assert.equal(await bob.page.$('[data-host-panel-popout]'), null, 'member sees no Pop out host panel on stage');

  // Bob raises his hand via the real stage hand API.
  const bobRaiseStatus = await bob.page.evaluate(async (identity) => {
    const r = await fetch('/api/chat/stage/hand', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ room: 'main', identity, raised: true }),
    });
    return r.status;
  }, bobSeat);
  assert.equal(bobRaiseStatus, 200, 'Bob raises hand');

  await until(
    () => hostPage.evaluate(() => [...document.querySelectorAll('[data-stage-hand-name]')].some((e) => e.textContent?.trim() === 'Bob')),
    'Bob hand appears live in host panel',
  );
  await hostPage.click('[data-stage-hand-lower]');
  await until(
    () => hostPage.evaluate(() => document.querySelectorAll('[data-stage-hand-name]').length === 0),
    'Alice lowers Bob hand from host panel',
  );

  // 4. Launch a poll from host panel -> posts to room chat -> Bob votes -> live tally moves in host panel!
  await hostPage.click('[data-host-poll-launch]');
  await hostPage.waitForSelector('[data-poll-composer]', { visible: true, timeout: 15_000 * scale });
  await hostPage.type('[data-poll-composer] textarea', 'Which setup next?');
  await hostPage.type('[data-poll-composer] input[aria-label="Answer 1"]', 'Breakout');
  await hostPage.type('[data-poll-composer] input[aria-label="Answer 2"]', 'Pullback');
  await hostPage.click('[data-poll-composer] button[type="submit"]');

  await hostPage.waitForSelector('[data-host-poll-card]', { visible: true, timeout: 20_000 * scale });
  assert.equal(
    await hostPage.$eval('[data-host-poll-total]', (e) => e.textContent?.trim()),
    '0 people voted',
    'poll starts at 0 votes in host panel',
  );

  // Bob sees the poll in the stage's room chat and votes for "Breakout".
  const bobPollOption = await until(
    async () =>
      bob.page.evaluateHandle(() => {
        const btn = [...document.querySelectorAll('[data-poll-option]')].find(
          (b) => b.checkVisibility() && b.textContent?.includes('Breakout'),
        );
        return btn ?? null;
      }).then(async (h) => ((await h.asElement()) ? h : (await h.dispose(), null))),
    'Bob sees the poll in room chat',
    30_000,
  );
  await bobPollOption.asElement().click();
  await bobPollOption.dispose();

  await until(
    () => hostPage.evaluate(() => document.querySelector('[data-host-poll-total]')?.textContent?.trim() === '1 person voted'),
    'host panel tally moves to 1 person voted without reload',
  );
  assert(
    await hostPage.evaluate(() =>
      [...document.querySelectorAll('[data-host-poll-tally]')].some((e) => e.textContent?.includes('100%') && e.textContent?.includes('1 vote')),
    ),
    'host panel shows 100% · 1 vote for Breakout',
  );
  assert.equal(await hostPage.evaluate(() => window.__notReloaded), true, 'host panel did not reload during poll');
  await shot(hostPage, 'host-panel-poll');

  // Alice closes the poll from the host panel.
  await hostPage.click('[data-host-poll-close]');
  await hostPage.waitForSelector('[data-host-poll-confirm-close]', { visible: true, timeout: 10_000 * scale });
  await hostPage.click('[data-host-poll-confirm-close]');
  await until(
    () => hostPage.evaluate(() => document.querySelectorAll('[data-host-poll-card]').length === 0),
    'closed poll clears from open polls list in host panel',
  );

  // 5. Stock on screen: Alice puts APUS on screen from host panel -> reaches Bob's stage!
  await hostPage.type('[data-stage-on-screen-input]', 'APUS');
  await hostPage.click('[data-stage-on-screen-set]');
  await until(
    () => bob.page.evaluate(() => document.querySelector('[data-stage-host="APUS"]') !== null),
    'APUS on screen reaches Bob stage',
  );

  // 6. Narrow window (480px wide): tools stack above chat, collapsible, zero sideways scroll.
  await hostPage.setViewport(HOST_NARROW);
  await hostPage.waitForSelector('[data-host-panel-tools-toggle]', { visible: true, timeout: 10_000 * scale });
  assert(await sideways(hostPage) <= 0, 'narrow host panel has no sideways scroll');
  await shot(hostPage, 'host-panel-narrow');
  await hostPage.click('[data-host-panel-tools-toggle]');
  await until(
    () => hostPage.evaluate(() => !document.querySelector('[data-host-panel-tools]')?.checkVisibility()),
    'narrow toggle collapses tools',
  );
  await hostPage.click('[data-host-panel-tools-toggle]');
  await until(
    () => hostPage.evaluate(() => !!document.querySelector('[data-host-panel-tools]')?.checkVisibility()),
    'narrow toggle re-opens tools',
  );

  // 7. Member opening /chat/host-panel?room=main gets ordinary pop-out chat (no host tools) & 403 on host APIs.
  const handApiStatus = await bob.page.evaluate(async () => (await fetch('/api/chat/stage/hand?room=main')).status);
  const pollApiStatus = await bob.page.evaluate(async () => (await fetch('/api/chat/stage/polls?room=main')).status);
  assert.equal(handApiStatus, 403, 'GET /api/chat/stage/hand refuses member with 403');
  assert.equal(pollApiStatus, 403, 'GET /api/chat/stage/polls refuses member with 403');

  const navRes = await bob.page.goto(`${base}/chat/host-panel?room=main`, { waitUntil: 'domcontentloaded' });
  const chain = navRes.request().redirectChain();
  assert.equal(chain[0]?.response()?.status(), 307, 'member redirected from /chat/host-panel');
  assert.equal(chain[0]?.response()?.headers().location, '/chat?popout=1&room=main', 'member sent to ordinary pop-out chat');
  await bob.page.waitForSelector('textarea[aria-label="Message LB"]', { visible: true, timeout: 60_000 * scale });
  assert.equal(await bob.page.$('[data-host-panel]'), null, 'member gets no host panel');
  assert.equal(await bob.page.$('[data-host-panel-tools]'), null, 'member gets no host tools');

  assert.deepEqual(errors, [], `page errors: ${errors.join('; ')}`);
  console.log('chat-host-panel browser test passed');
} finally {
  await browser.close();
  stub.close();
  hub.close();
}
