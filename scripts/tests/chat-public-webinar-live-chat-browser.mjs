// #568 Public Webinar: chat opens while a webinar is live in the room and closes when it ends
// (localhost:3568, database 127.0.0.1:54768). No real LiveKit is reached and no real key exists:
// the server's LiveKit calls go to this test's stand-in on 127.0.0.1:54633 (manifest `livekit`
// preset), and webhooks are signed with the manifest's synthetic key and secret.
// Synthetic accounts and messages only. Alice is a chat admin; Casey Guest is an open-door
// public-webinar-only guest (isPublicOnlyAccount).
//  - before the webinar: Casey sees existing messages, footer "Read-only" + "Chat opens here while
//    a webinar is live.", no message box, and POST /api/chat returns 403;
//  - broadcast starts: Casey's message box appears without a reload (still text-only per #549),
//    Casey posts and edits, Alice sees Casey's post, #549 still blocks guest files & polls;
//  - broadcast stops: Casey's message box disappears by itself, footer returns, new posts and edits
//    return 403, Casey can still delete their own post, what was said stays readable, and Alice
//    (admin) still has the message box and posts.
// CHAT_SHOT_DIR saves public-webinar-before.png, public-webinar-live.png, public-webinar-after.png.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdirSync } from 'node:fs';
import http from 'node:http';
import { AccessToken } from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const base = process.env.CHAT_TEST_URL || 'http://localhost:3568';
const fixture = process.env.CHAT_FIXTURE_URL || 'http://127.0.0.1:54768';
const STUB = 'http://127.0.0.1:54633';
for (const url of [base, fixture, STUB]) assert(['localhost', '127.0.0.1'].includes(new URL(url).hostname));
const shots = process.env.CHAT_SHOT_DIR || '';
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
  const j = JSON.parse(text);
  return j.rows ?? j;
};
const sql = (text, args = []) => control('sql', { sql: text, args });
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const sha256 = (s) => createHash('sha256').update(s).digest('hex');
const until = async (check, what, ms = 30000) => {
  for (let waited = 0; ; waited += 200) {
    const value = await check();
    if (value) return value;
    assert(waited < ms * scale, `timed out: ${what}`);
    await sleep(200);
  }
};

// Stand-in LiveKit (Twirp over JSON).
const lk = { rooms: new Map() };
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
  const chunks = [];
  for await (const c of req) chunks.push(c);
  const body = chunks.length ? JSON.parse(Buffer.concat(chunks).toString('utf8') || '{}') : {};
  const send = (value, status = 200) => {
    res.writeHead(status, { 'content-type': 'application/json' });
    res.end(JSON.stringify(value));
  };
  const call = req.url.replace('/twirp/livekit.', '');
  const room = body.room_name ?? body.roomName ?? body.room;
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
  const body = JSON.stringify({ event, id: `EV_pub_chat_${++webhookNumber}`, room: { name: `chat-${room}` } });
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
const stops = async (room) => {
  Object.assign(lk.rooms.get(`chat-${room}`), { publishing: false, endedAt: Date.now() });
  await webhook('ingress_ended', room);
};

const CLOSED = 'Public Webinar chat opens while a webinar is live.';
const BOX = 'textarea[aria-label="Message Public Webinar"]';

// Seed admin + open-door public-webinar-only guest + one admin welcome message.
await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");
const [{ id: aliceMemberId }] = await sql(
  `select m.id from longboard_chat_members m join profiles p on p.id=m.user_id where p.email='alice@example.test'`,
);
await sql(`update longboard_chat_members set display_name='Webinar Host' where id=$1`, [aliceMemberId]);
await sql(
  `insert into longboard_chat_messages(guest_id, member_id, room_slug, author_label, body) values($1, $1, 'public-webinar', 'Webinar Host', 'Welcome! Today''s public webinar starts shortly.')`,
  [aliceMemberId],
);

const guestToken = `pub568-${randomUUID()}`;
const [{ r: guestSession }] = await sql(
  `select public.member_open_public_door_session($1, $2, 'public-webinar', 'Public webinar sign-up', $3, now() + interval '1 day') r`,
  ['casey568@example.test', 'Casey Guest', sha256(guestToken)],
);
assert.equal(guestSession.status, 'ok');
const [{ id: guestMemberId }] = await sql(
  `insert into longboard_chat_guests(display_name, token_hash) values('Casey Guest', $1) returning id`,
  [sha256(`guest-${guestSession.account}`)],
);
await sql(`insert into longboard_chat_members(id, user_id, display_name) values($1, $2, 'Casey Guest')`, [
  guestMemberId,
  guestSession.account,
]);

const browser = await puppeteer.launch({
  headless: true,
  executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium',
  args: ['--no-sandbox', '--autoplay-policy=no-user-gesture-required'],
});
const shot = async (page, name) => {
  if (!shots) return;
  await page.addStyleTag({ content: 'nextjs-portal{display:none!important}' });
  await sleep(250);
  await page.screenshot({ path: `${shots}/${name}.png` });
};
const shown = (page, selector) =>
  page.evaluate((s) => [...document.querySelectorAll(s)].some((e) => e.checkVisibility({ visibilityProperty: true })), selector);
const ready = (page) =>
  page.waitForFunction(
    () => {
      const b = [...document.querySelectorAll('button[aria-label="Chat settings"]')].find((e) => e.checkVisibility());
      return b && Object.keys(b).some((k) => k.startsWith('__reactProps$'));
    },
    { timeout: 60000 * scale },
  );
const newPage = async () => {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  const errors = [];
  page.on('pageerror', (e) => errors.push(e.message));
  await page.evaluateOnNewDocument(() => {
    if (!navigator.onLine) Object.defineProperty(navigator, 'onLine', { configurable: true, get: () => true });
  });
  await page.setViewport({ width: 1440, height: 900 });
  return { context, page, errors };
};
const api = (page, path, payload) =>
  page.evaluate(
    async (p, b) => {
      const r = await fetch(p, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(b) });
      return { status: r.status, body: await r.json().catch(() => null) };
    },
    path,
    payload,
  );
const send = (page, body, extra = {}) =>
  api(page, '/api/chat', { action: 'send', room: 'public-webinar', body, clientId: randomUUID(), ...extra });
const text = (page) => page.evaluate(() => document.querySelector('main[data-chat-view]')?.innerText.replace(/\s+/g, ' ') ?? '');
const guestPosts = () =>
  sql(
    `select m.id, m.body, m.deleted_at from longboard_chat_messages m where m.room_slug='public-webinar' and m.member_id=$1 order by m.created_at, m.unread_seq`,
    [guestMemberId],
  );

try {
  const alice = await newPage();
  const casey = await newPage();
  const a = alice.page;
  const g = casey.page;

  await signIn(a, base, 'alice@example.test', { composer: 'textarea[aria-label="Message LB"]', next: '/chat?room=main' });
  await casey.context.setCookie({ name: 'lb-chat-session', value: guestToken, url: base, httpOnly: true });

  // 1. Before the webinar: read-only for a guest; footer tells them chat opens while live.
  await g.goto(`${base}/chat?room=public-webinar`, { waitUntil: 'domcontentloaded' });
  await ready(g);
  await until(async () => (await text(g)).includes("Today's public webinar starts shortly."), 'welcome message visible before webinar');
  await until(async () => {
    const t = await text(g);
    return t.includes('Read-only') && t.includes('Chat opens here while a webinar is live.');
  }, 'footer says Read-only and Chat opens here while a webinar is live.');
  assert.equal(await shown(g, BOX), false, 'guest has no message box before the webinar');
  assert.deepEqual(await send(g, 'too early'), { status: 403, body: { error: CLOSED } });
  assert.deepEqual(await guestPosts(), []);
  await shot(g, 'public-webinar-before');
  console.log('PASS before webinar: guest sees read-only footer, no message box, and send returns 403');

  // 2. Broadcast starts: guest's message box appears without a reload; guest posts and edits.
  await a.goto(`${base}/chat?room=public-webinar`, { waitUntil: 'domcontentloaded' });
  await a.waitForSelector(BOX, { visible: true, timeout: 60000 * scale });
  await ready(a);
  assert.equal((await api(a, '/api/chat/stage/live', { room: 'public-webinar', action: 'open' })).status, 200);
  await starts('public-webinar');
  await until(
    async () => (await sql("select count(*)::int n from chat_stage_broadcasts where room_slug='public-webinar' and ended_at is null"))[0].n === 1,
    'public-webinar broadcast is on record',
  );
  await g.waitForSelector(BOX, { visible: true, timeout: 90000 * scale });
  // #549 guest composer restrictions stay intact while live (no file input or "+" menu).
  assert.equal(await shown(g, 'input[type="file"]'), false, 'guest has no file input while live');
  assert.equal(await shown(g, 'button[aria-label="Add to message"]'), false, 'guest has no "+" button while live');
  await g.type(BOX, 'Hello from Casey Guest during the webinar!');
  await g.keyboard.press('Enter');
  const [post] = await until(async () => {
    const rows = await guestPosts();
    return rows.length ? rows : null;
  }, "Casey's post is stored");
  assert.equal(post.body, 'Hello from Casey Guest during the webinar!');
  await until(async () => (await text(a)).includes('Hello from Casey Guest during the webinar!'), "Casey's post reaches Alice without reload", 60000);

  // Guest edits own post while live; #549 still blocks files and polls.
  const edit = await api(g, '/api/chat/message', {
    action: 'edit',
    room: 'public-webinar',
    messageId: post.id,
    body: 'Hello from Casey Guest during the webinar! (edited)',
    expectedBody: post.body,
  });
  assert.equal(edit.status, 200, JSON.stringify(edit));
  assert.equal((await guestPosts())[0].body, 'Hello from Casey Guest during the webinar! (edited)');
  const fileBlocked = await send(g, 'with file', { attachmentIds: ['00000000-0000-4000-8000-0000000000aa'] });
  assert.equal(fileBlocked.status, 403);
  assert.equal(fileBlocked.body?.error, 'files_not_allowed');
  const pollBlocked = await api(g, '/api/chat/polls', {
    action: 'create',
    room: 'public-webinar',
    question: 'Test?',
    options: ['A', 'B'],
  });
  assert.equal(pollBlocked.status, 403);
  assert.equal(pollBlocked.body?.error, 'polls_not_allowed');

  await sleep(1700);
  const second = await send(g, 'Second question to delete after');
  assert.equal(second.status, 200, JSON.stringify(second));

  await g.reload({ waitUntil: 'domcontentloaded' });
  await ready(g);
  await g.waitForSelector(BOX, { visible: true, timeout: 90000 * scale });
  await until(async () => (await text(g)).includes('Hello from Casey Guest during the webinar! (edited)'), 'guest sees edited post while live');
  await shot(g, 'public-webinar-live');
  console.log('PASS live: guest message box opens without reload, guest posts & edits, #549 restrictions hold');

  // 3. Broadcast stops: message box disappears by itself; footer returns; own delete still allowed; admin still posts.
  await stops('public-webinar');
  await until(async () => !(await shown(g, BOX)), "guest's message box goes away by itself", 90000);
  await until(
    async () => (await sql("select count(*)::int n from chat_stage_broadcasts where room_slug='public-webinar' and ended_at is null"))[0].n === 0,
    'broadcast row closed',
    60000,
  );
  await until(async () => {
    const t = await text(g);
    return t.includes('Read-only') && t.includes('Chat opens here while a webinar is live.');
  }, 'footer returns after webinar');
  assert.deepEqual(await send(g, 'after webinar'), { status: 403, body: { error: CLOSED } });
  const lateEdit = await api(g, '/api/chat/message', {
    action: 'edit',
    room: 'public-webinar',
    messageId: post.id,
    body: 'late edit',
    expectedBody: 'Hello from Casey Guest during the webinar! (edited)',
  });
  assert.deepEqual(lateEdit, { status: 403, body: { error: CLOSED } });
  // Deleting one's own post is still allowed after the webinar ends.
  const ownDelete = await api(g, '/api/chat/message', {
    action: 'delete',
    room: 'public-webinar',
    messageId: second.body.message.id,
  });
  assert.equal(ownDelete.status, 200, JSON.stringify(ownDelete));

  await g.reload({ waitUntil: 'domcontentloaded' });
  await ready(g);
  await until(async () => (await text(g)).includes('Hello from Casey Guest during the webinar! (edited)'), 'messages stay readable after webinar');
  assert.equal(await shown(g, BOX), false, 'still no message box after reload');
  assert.equal(await shown(a, BOX), true, 'admin still has the message box after webinar');
  assert.equal((await send(a, 'Thanks for joining today!')).status, 200, 'admin still posts after webinar');
  await shot(g, 'public-webinar-after');
  console.log('PASS after webinar: guest loses message box, posts/edits return 403, own delete works, history stays readable, admin still posts');

  assert.deepEqual([...alice.errors, ...casey.errors], [], 'no page errors');
  console.log('chat-public-webinar-live-chat-browser: ok');
} finally {
  await browser.close();
  stub.close();
}
