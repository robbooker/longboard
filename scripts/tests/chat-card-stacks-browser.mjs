// Card stacks in the multi views (Dual, Quad, Six): the actual React components and transport with
// synthetic, in-memory API responses. Never connects to production services or sends member messages.
//
// Checks:
//  - a layout saved before stacks (one card per pane) opens as one-card stacks, nothing lost;
//  - the arrows, the dots and the keyboard move along a pane's stack; one past the last card is the
//    new card page, whose box adds a card; screen readers hear "Card 2 of 3: SS";
//  - the same room on two panes at once: one presence channel, a draft typed in one shows in the
//    other, a message sent from one appears in both and is sent once;
//  - only the card being shown is mounted: sixteen stacked cards hold the same live channels and
//    make the same requests as four (the numbers are printed);
//  - coming back to a card restores its draft and the message that was being read;
//  - removing cards, down to an empty pane that shows the picker; the limit of eight with its note;
//  - a reload restores every stack and which card each was on;
//  - touch (a 1000px tablet): swiping the top bar or the card strip moves along the stack; a swipe
//    across the messages, an up-and-down drag and a swipe from the screen's edge do not; no slide
//    for members who ask for reduced motion;
//  - Six: the new card page is the picker, stacks are saved to the server and restored from it, and
//    a sideways-scrolling table inside a card still scrolls sideways under a finger;
//  - with live updates connected (when nothing re-reads every two seconds), a card opened with the
//    arrow shows its messages at once, also a room another card already follows; and a room with
//    an unread reply opens on its main chat, not in the reply's thread (D-676).
//
// Usage: node scripts/tests/chat-card-stacks-browser.mjs [--shots <dir>]
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import puppeteer from 'puppeteer';

const args = process.argv.slice(2), shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const root = new URL('../../', import.meta.url).pathname, dir = await mkdtemp(join(tmpdir(), 'card-stacks-test-'));
const member = { id: '11111111-1111-4111-8111-111111111111', display_name: 'Alice', accepts_requests: true };
const conversations = ['Bob', 'Carol'].map((name, i) => ({ id: `22222222-2222-4222-8222-22222222222${i}`, otherId: `33333333-3333-4333-8333-33333333333${i}`, otherName: name, status: 'accepted', incoming: false, blockedByMe: false, unavailable: false, unread: 0, lastBody: 'Hi', updatedAt: new Date().toISOString() }));
const roomState = { isOpen: true, notice: null, pausedAt: null, updatedAt: new Date().toISOString() };
const rooms = ['main', 'social', 'shortscout', 'gainers', 'developers', 'lb-review', 'runner-watch'];
const at = (minutes) => new Date(Date.now() - minutes * 60000).toISOString();
const messages = Object.fromEntries(rooms.map((room) => [room, [{ id: randomUUID(), room_slug: room, member_id: conversations[0].otherId, guest_id: null, author_label: 'Bob', body: `Welcome to ${room}`, created_at: at(600), unread_seq: 1 }]]));
// LB has a long history, so there is somewhere to scroll back to.
for (let i = 2; i <= 70; i++) messages.main.push({ id: randomUUID(), room_slug: 'main', member_id: conversations[i % 2].otherId, guest_id: null, author_label: i % 2 ? 'Carol' : 'Bob', body: `LB line ${i}`, created_at: at(600 - i), unread_seq: i });
const dms = Object.fromEntries(conversations.map((c) => [c.id, [{ id: randomUUID(), seq: 1, sender_id: c.otherId, body: `Hello from ${c.otherName}`, created_at: new Date().toISOString() }]]));
const table = { day: '2026-12-26', rows: ['ABCD', 'WXYZ', 'QRST', 'LMNO'].map((sym, i) => ({ sym, lastAlertAt: at(3 + i * 7), alerts: i + 1, country: 'United States', countryChecked: true, cashUsd: 12500000, cashMonthsLeft: 8, cashFlowPositive: false, cashChecked: true, instOwnPct: 4.2, instOwnChecked: true, notFound: false, quote: { price: 3.42 + i, changePct: 48.7 - i * 9, volume: 18250000 } })) };
const activity = { mentions: [], dms: [], mentionCount: 0, dmCount: 0, mentionThrough: 0, dmThrough: 0, roomCounts: {}, roomThrough: {}, roomMessageCounts: Object.fromEntries(rooms.map((room) => [room, 0])), roomMessageThrough: {} };
const writes = [], requests = [];
let unreadReply = null;
let savedSix = null, sixVersion = null, sixClashes = 0;
// What the real route does about two devices (unit-tested in chatCardLayoutRoute.test.ts): every
// save is a new version, and a save made from an older one is refused with the cards as they are.
const sixSave = (layout) => { savedSix = layout; sixVersion = new Date(Date.parse(sixVersion ?? '2026-12-26T10:00:00.000Z') + 1000).toISOString(); };

// The Supabase client's own rules, which the page must live with: asking for a channel by a name
// that is already open hands back that same channel, a channel can be subscribed once, removing it
// removes it for everyone holding it, and removal takes a round trip to the server. Until that is
// over the leaving channel is still the one handed back for its name, and subscribing to it does
// nothing at all (recorded in window.deadSubscribes: the page must never do it).
const supabaseMock = `export function createClient(){
  const live=(window.liveChannels??=new Map());window.openedChannels??=[];
  return {
    channel(name){let c=live.get(name);if(c)return c;
      c={name,state:'closed',tracked:0,on(){if(this.state!=='closed')throw new Error('listener added after subscribe: '+name);return this},subscribe(cb){if(this.state==='joined')throw new Error('subscribed twice: '+name);if(this.state==='leaving'){(window.deadSubscribes??=[]).push(name);return this}this.state='joined';cb?.('SUBSCRIBED');return this},async track(){this.tracked++},presenceState:()=>({})};
      live.set(name,c);window.openedChannels.push(name);return c},
    removeChannel(c){c.state='leaving';return new Promise(done=>setTimeout(()=>{if(live.get(c.name)===c)live.delete(c.name);done('ok')},600))},
    auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}
  }}`;
// The live connection. Off, as a window whose connection fails, unless the test turns it on for the
// page: then every room channel attaches and nothing polls, as for a member on a good connection.
const ablyMock = `export function createClient(){
  const on=[],channels=new Map(),state=localStorage.getItem('test-live')?'connected':'disconnected';
  const connection={state:'connecting',on(a,b){on.push(typeof a==='function'?{cb:a}:{names:[].concat(a),cb:b})}};
  setTimeout(()=>{connection.state=state;for(const l of on)if(!l.names||l.names.includes(state))l.cb({current:state})},50);
  return {connection,auth:{authorize:async()=>({})},close(){},channels:{get(name){if(!channels.has(name))channels.set(name,{state:'attached',on(){},subscribe:async()=>null,unsubscribe(){},detach:async()=>{},publish:async()=>{},whenState:async()=>null});return channels.get(name)}}};
}`;
await build({
  stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import QuadChat from './components/chat/QuadChat';import SixChat from './components/chat/SixChat';const Shell=location.pathname==='/chat/six'?SixChat:QuadChat;createRoot(document.getElementById('root')).render(<Shell dual={location.pathname==='/chat/dual'} accountId="test-account" bootstrap={${JSON.stringify({ accountId: 'test-account', room: 'main', member, roomState, messages: [], reactions: [], counts: {}, featureChannel: false, opening: { messageId: null, unreadMessageId: null, parentId: null, readThrough: 0 } })}} allowedRooms={${JSON.stringify(rooms)}} serverSession={false} room="main" popout fontVariableClass="" appVersion="test"/>);`, resolveDir: root, loader: 'tsx' },
  bundle: true, platform: 'browser', jsx: 'automatic', outfile: join(dir, 'bundle.js'), define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
  plugins: [{ name: 'test-platform', setup(b) {
    b.onResolve({ filter: /^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client|@ably\/pubsub-device)$/ }, (a) => ({ path: a.path, namespace: 'mock' }));
    b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({ loader: 'tsx', resolveDir: root, contents: a.path === 'next/dynamic' ? `import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={<p>Loading…</p>}><C {...props}/></React.Suspense>;}` : a.path === 'next/navigation' ? `export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;` : a.path.includes('supabase') ? supabaseMock : a.path.includes('ably') ? ablyMock : `import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,...props}){return React.createElement(${a.path === 'next/link' ? "'a'" : "'img'"},props,children);}` }));
  } }],
});
function read(path) {
  const u = new URL(path, 'http://localhost'); const room = u.searchParams.get('room') || 'main';
  requests.push({ at: Date.now(), path: u.pathname + (u.searchParams.get('room') ? `?room=${room}` : u.searchParams.get('conversation') ? `?conversation` : '') });
  if (u.pathname === '/api/chat/quad-options') return { accountId: 'test-account', rooms, conversations, gainersTable: true };
  if (u.pathname === '/api/chat/history') return { messages: messages[room] || [], reactions: [], hasMore: false };
  if (u.pathname === '/api/chat/thread-counts') return { counts: unreadReply && room === unreadReply.parent.room_slug ? { [unreadReply.parent.id]: 1 } : {} };
  if (u.pathname === '/api/chat/opening' && unreadReply && room === unreadReply.parent.room_slug && !u.searchParams.get('thread')) {
    const { parent, reply } = unreadReply;
    return { messageId: parent.id, parentId: parent.id, unreadMessageId: reply.id, readThrough: reply.unread_seq, latestThrough: reply.unread_seq, combined: true, page: { messages: messages[room], reactions: [], range: `${messages[room][0].unread_seq},${messages[room].at(-1).unread_seq}`, hasMore: false, hasNewer: false }, replies: { counts: { [parent.id]: 1 } } };
  }
  if (u.pathname === '/api/chat/opening') return { messageId: null, readThrough: 0 };
  if (u.pathname === '/api/chat/realtime-token') return { mac: 'test', capability: JSON.stringify(Object.fromEntries(rooms.map((r) => [`private:chat:room:${r}`, ['subscribe']]))) };
  if (u.pathname === '/api/chat/events') return { head: 100, complete: true, events: [], pins: 0, state: 0 };
  if (u.pathname === '/api/chat/thread' && unreadReply?.parent.id === u.searchParams.get('messageId')) return { parent: unreadReply.parent, replies: [unreadReply.reply], hasMore: false, hasNewer: false };
  if (u.pathname === '/api/chat/thread') return { parent: (messages[room] || []).find((m) => m.id === u.searchParams.get('messageId')) ?? messages[room][0], replies: [], hasMore: false };
  if (u.pathname === '/api/chat/inbox') { const id = u.searchParams.get('conversation'); return id ? { messages: dms[id] || [], hasMore: false } : { conversations }; }
  if (u.pathname === '/api/chat/activity') return activity;
  if (u.pathname === '/api/chat') return roomState;
  if (u.pathname === '/api/chat/app-version') return { version: 'test' };
  if (u.pathname === '/api/chat/pins') return { pins: [] };
  if (u.pathname === '/api/chat/gainers/table') return table;
  return {};
}
const page = '<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>';
const server = createServer(async (req, res) => {
  const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  if (/^\/chat\/(quad|dual|six)/.test(req.url)) { res.setHeader('Content-Type', 'text/html'); return res.end(page); }
  if (['/bundle.js', '/bundle.css'].includes(req.url)) { res.setHeader('Content-Type', req.url.endsWith('css') ? 'text/css' : 'text/javascript'); return res.end(await readFile(join(dir, req.url.slice(1)))); }
  if (req.url === '/chat-sw.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(''); }
  if (req.url.startsWith('/api/chat/card-layout')) {
    // The real route checks every card and keeps the stacks (unit-tested in chatCardLayoutRoute.test.ts); here it stores what it is sent.
    if (req.method === 'GET') return send({ layout: savedSix, saved: !!savedSix, version: savedSix ? sixVersion : null });
    let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw || '{}'); writes.push({ path: '/api/chat/card-layout', body });
    if ('base' in body && body.base !== (savedSix ? sixVersion : null)) { sixClashes++; return send({ error: 'layout_changed', layout: savedSix, saved: !!savedSix, version: savedSix ? sixVersion : null }, 409); }
    sixSave(body.layout); return send({ layout: savedSix, saved: true, version: sixVersion });
  }
  if (req.method !== 'POST') return send(read(req.url));
  let raw = ''; for await (const chunk of req) raw += chunk; const body = JSON.parse(raw || '{}');
  if (req.url === '/api/chat/updates') return send({ results: body.paths.map((path) => ({ path, status: 200, data: read(path) })) });
  if (req.url === '/api/chat/message-reactions') return send({ messages: {} });
  writes.push({ path: req.url, body });
  if (req.url === '/api/chat' && body.body) { const message = { id: randomUUID(), room_slug: body.room, member_id: member.id, guest_id: member.id, author_label: 'Alice', body: body.body, created_at: new Date().toISOString(), client_id: body.clientId, unread_seq: 1000 + writes.length }; messages[body.room].push(message); return send({ message }); }
  return send({});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const pane = (i) => `section[aria-label^="Pane ${i + 1}:"]`;
const strip = (i) => `${pane(i)} [data-card-strip]`;
const QUAD_KEY = 'rb-chat-quad-v1:test-account', STACKS_KEY = 'rb-chat-quad-stacks-v1:test-account';
let browser;
try {
  browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', args: ['--no-sandbox'] });
  const p = await browser.newPage(), errors = [];
  p.on('pageerror', (e) => { errors.push(e.message); console.log('pageerror:', e.message); });
  p.on('console', (m) => { if (m.type() === 'error') console.log('console:', m.text()); });
  const shot = async (name) => { if (shots) { await pause(700); await p.screenshot({ path: join(shots, `${name}.png`) }); } };
  /** Where a pane's stack is: [card being shown (1-based), cards in the stack]. */
  const where = (i) => p.$eval(strip(i), (e) => [Number(e.dataset.cardAt), Number(e.dataset.cardCount)]);
  const waitWhere = (i, shown, count) => p.waitForFunction((s, a, c) => { const e = document.querySelector(s); return e && Number(e.dataset.cardAt) === a && Number(e.dataset.cardCount) === c; }, {}, strip(i), shown, count);
  const shows = (i, text) => p.waitForFunction((s, t) => document.querySelector(s)?.textContent.includes(t), {}, pane(i), text);
  const next = (i) => p.click(`${strip(i)} button[aria-label="Next card"]`);
  const previous = (i) => p.click(`${strip(i)} button[aria-label="Previous card"]`);
  const addCard = async (i, key) => { await p.waitForSelector(`${pane(i)} [data-new-card-select]`); await p.select(`${pane(i)} [data-new-card-select]`, key); await p.click(`${pane(i)} [data-new-card] button[type=submit]`); };
  const liveChannels = (prefix) => p.evaluate((x) => [...window.liveChannels.keys()].filter((n) => n.startsWith(x)).sort(), prefix);
  const mounted = () => p.$$eval('[data-stack-card]', (e) => e.length);
  const stored = () => p.evaluate((k) => JSON.parse(localStorage.getItem(k)), STACKS_KEY);

  // 1. A layout saved before stacks: one key per pane. It opens as it was, each pane a one-card stack.
  await p.setViewport({ width: 1440, height: 1000 });
  await p.goto(base + '/chat/quad'); await p.waitForSelector('select');
  const old = ['room:main', 'room:shortscout', `dm:${conversations[0].id}`, 'room:gainers'];
  await p.evaluate((k, s, v) => { localStorage.removeItem(s); localStorage.setItem(k, JSON.stringify(v)); }, QUAD_KEY, STACKS_KEY, old);
  await p.reload(); await p.waitForSelector(strip(3));
  await shows(0, 'LB line 70'); await shows(1, 'Welcome to shortscout'); await shows(2, 'Hello from Bob'); await shows(3, 'Welcome to gainers');
  for (let i = 0; i < 4; i++) { assert.deepEqual(await where(i), [1, 1], `pane ${i + 1} is a one-card stack`); assert.equal(await p.$eval(`${pane(i)} header select`, (e) => e.value), old[i]); }
  assert.deepEqual(await stored(), { v: 2, panes: old.map((key) => ({ cards: [key], at: 0 })) }, 'the old layout was carried into stacks');
  assert.deepEqual(await p.evaluate((k) => JSON.parse(localStorage.getItem(k)), QUAD_KEY), old, 'the older key still says what each pane shows');
  assert.equal(await mounted(), 4);

  // Before stacks: what four panes cost. Counted again below with sixteen cards stacked.
  const cost = async (label) => {
    await pause(6000); const from = Date.now(); await pause(16000);
    const seen = requests.filter((r) => r.at >= from);
    const result = { cards: await p.$$eval('[data-card-strip]', (e) => e.reduce((sum, s) => sum + Number(s.dataset.cardCount), 0)), mounted: await mounted(), presenceChannels: (await liveChannels('longboard-public-chat-presence-')).length, channels: await p.evaluate(() => window.liveChannels.size), requestsIn16s: seen.length, distinctPaths: new Set(seen.map((r) => r.path)).size };
    const roomReads = [...new Set(seen.map((r) => r.path).filter((path) => path.includes('?room=')))].sort();
    console.log(`${label}: ${JSON.stringify(result)}`); return { ...result, roomReads };
  };
  const before = await cost('Four panes, one card each');
  assert.equal(before.presenceChannels, 3, 'one presence channel per room on screen');

  // 2. The arrows: one past the last card is the new card page, and its box adds a card.
  assert.equal(await p.$eval(`${strip(0)} button[aria-label="Previous card"]`, (e) => e.disabled), true);
  await next(0); await waitWhere(0, 2, 1);
  await p.waitForSelector(`${pane(0)} [data-new-card]`);
  assert.match(await p.$eval(`${pane(0)} [data-new-card]`, (e) => e.textContent), /What do you want here\?/);
  assert.equal(await p.$(`${pane(0)} textarea`), null, 'the card that was left is no longer mounted');
  assert.equal(await p.$eval(`${strip(0)} button[aria-label="Next card"]`, (e) => e.disabled), true);
  // Its presence channel closes with it, a few seconds later (kept that long in case the card comes straight back).
  assert.equal((await liveChannels('longboard-public-chat-presence-main')).length, 1, 'still open just after the card went');
  await p.waitForFunction(() => !window.liveChannels.has('longboard-public-chat-presence-main'), { timeout: 12000 });
  assert.deepEqual(await liveChannels('longboard-public-chat-presence-'), ['longboard-public-chat-presence-gainers', 'longboard-public-chat-presence-shortscout']);
  await shot('3-new-card-box-quad');
  // The same room that pane 2 shows: allowed, and both work.
  assert.equal(await p.$eval(`${pane(0)} [data-new-card-select] option[value="room:shortscout"]`, (e) => e.disabled), false);
  await addCard(0, 'room:shortscout'); await waitWhere(0, 2, 2); await shows(0, 'Welcome to shortscout');
  assert.equal(await p.$eval(`${pane(0)} header select`, (e) => e.value), 'room:shortscout');
  // The box whose button was pressed has gone: the keyboard's place moves to the new card's dot
  // (which names it, and where the arrow keys work), not to the top of the page.
  await p.waitForFunction((s) => document.activeElement?.closest(s) && document.activeElement.getAttribute('aria-current') === 'true', {}, strip(0));
  assert.equal(await p.evaluate(() => document.activeElement.getAttribute('aria-label')), 'Card 2 of 2: SS');
  assert.deepEqual(await liveChannels('longboard-public-chat-presence-'), ['longboard-public-chat-presence-gainers', 'longboard-public-chat-presence-shortscout'], 'two panes on one room share one presence channel');

  // 3. The same room on two panes: one draft, and a message sent from one shows in both, sent once.
  await p.waitForSelector(`${pane(0)} textarea`, { visible: true });
  await p.type(`${pane(0)} textarea`, 'Typed on the left');
  await p.waitForFunction((s) => document.querySelector(s)?.value === 'Typed on the left', {}, `${pane(1)} textarea`);
  await p.$eval(`${pane(0)} textarea`, (e) => { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(e, 'Sent from the left pane'); e.dispatchEvent(new Event('input', { bubbles: true })); });
  await p.waitForFunction((s) => document.querySelector(s)?.value === 'Sent from the left pane', {}, `${pane(1)} textarea`);
  await p.$eval(`${pane(0)} textarea`, (e) => e.form.requestSubmit());
  for (const i of [0, 1]) await p.waitForFunction((s) => [...document.querySelectorAll(`${s} article`)].some((e) => e.textContent.includes('Sent from the left pane')), { timeout: 45000 }, pane(i));
  await p.waitForFunction((a, b) => document.querySelector(a).value === '' && document.querySelector(b).value === '', {}, `${pane(0)} textarea`, `${pane(1)} textarea`);
  assert.deepEqual(writes.filter((w) => w.path === '/api/chat').map((w) => [w.body.room, w.body.body]), [['shortscout', 'Sent from the left pane']], 'sent once');
  // And from the other pane.
  await p.type(`${pane(1)} textarea`, 'Sent from the right pane'); await p.$eval(`${pane(1)} textarea`, (e) => e.form.requestSubmit());
  for (const i of [0, 1]) await p.waitForFunction((s) => [...document.querySelectorAll(`${s} article`)].some((e) => e.textContent.includes('Sent from the right pane')), { timeout: 45000 }, pane(i));
  assert.equal(writes.filter((w) => w.path === '/api/chat').length, 2);
  for (const i of [0, 1]) assert.equal(await p.$$eval(`${pane(i)} article`, (e) => e.filter((a) => a.textContent.includes('Sent from the left pane')).length), 1, 'shown once in each pane');
  await shot('6-same-room-on-two-panes');

  // 4. The keyboard, on the dots: Left, Right, Home and End. Screen readers hear where they are.
  const dot = `${strip(0)} button[aria-current="true"]`;
  assert.equal(await p.$eval(dot, (e) => e.getAttribute('aria-label')), 'Card 2 of 2: SS');
  assert.equal(await p.$eval(`${strip(0)}`, (e) => e.getAttribute('aria-label')), 'Cards in pane 1');
  await p.focus(dot); await p.keyboard.press('ArrowLeft'); await waitWhere(0, 1, 2); await shows(0, 'LB line 70');
  assert.equal(await p.$eval(`${strip(0)} [data-card-status]`, (e) => e.textContent), 'Card 1 of 2: LB');
  assert.equal(await p.evaluate((s) => document.activeElement === document.querySelector(s), dot), true, 'the keyboard stays on the dot of the card being shown');
  await p.keyboard.press('ArrowLeft'); await pause(150); assert.deepEqual(await where(0), [1, 2], 'the first card is the end');
  await p.keyboard.press('End'); await waitWhere(0, 3, 2); assert.equal(await p.$eval(dot, (e) => e.getAttribute('aria-label')), 'New card');
  await p.keyboard.press('ArrowRight'); await pause(150); assert.deepEqual(await where(0), [3, 2], 'the new card page is the other end');
  await p.keyboard.press('Home'); await waitWhere(0, 1, 2);
  await p.keyboard.press('ArrowRight'); await waitWhere(0, 2, 2); await shows(0, 'Welcome to shortscout');
  // Arrow keys typed into a message move the caret, not the stack.
  await p.type(`${pane(0)} textarea`, 'ab'); await p.keyboard.press('ArrowLeft'); await pause(150); assert.deepEqual(await where(0), [2, 2]);
  await p.$eval(`${pane(0)} textarea`, (e) => { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })); });
  // A dot goes straight to its card.
  await p.click(`${strip(0)} button[aria-label="Card 1 of 2: LB"]`); await waitWhere(0, 1, 2); await shows(0, 'LB line 70');

  // 5. Coming back to a card: its draft and the message that was being read.
  await p.type(`${pane(0)} textarea`, 'A draft to come back to');
  const list = `${pane(0)} article[id^="chat-message-"]`;
  await p.waitForSelector(list);
  const box = await (await p.$(`${pane(0)} article[id^="chat-message-"]:last-of-type`)).boundingBox();
  await p.mouse.move(box.x + 40, box.y - 60); await p.mouse.wheel({ deltaY: -1400 }); await pause(500); await p.mouse.wheel({ deltaY: -600 }); await pause(700);
  const reading = await p.$eval(pane(0), (root) => { const rows = [...root.querySelectorAll('article[id^="chat-message-"]')], scroller = rows[0].closest('[class*="messages"]') ?? rows[0].parentElement, top = scroller.getBoundingClientRect().top; const row = rows.find((r) => r.getBoundingClientRect().bottom > top + 4); return { id: row.id, text: row.textContent.match(/LB line \d+/)?.[0] ?? '', newestShown: rows.at(-1).getBoundingClientRect().top < scroller.getBoundingClientRect().bottom }; });
  assert.equal(reading.newestShown, false, 'scrolled away from the newest message');
  const mainPresence = () => p.evaluate(() => { const c = window.liveChannels.get('longboard-public-chat-presence-main'); return c ? { state: c.state, tracked: c.tracked, opened: window.openedChannels.filter((n) => n === c.name).length } : null; });
  await p.waitForFunction(() => window.liveChannels.get('longboard-public-chat-presence-main')?.tracked >= 1);
  const presenceBefore = await mainPresence();
  await next(0); await waitWhere(0, 2, 2); await shows(0, 'Welcome to shortscout');
  await previous(0); await waitWhere(0, 1, 2);
  await p.waitForFunction((s) => document.querySelector(s)?.value === 'A draft to come back to', {}, `${pane(0)} textarea`);
  // A quick flip away and back: the room's presence channel was never closed, so the count of
  // people online and the member's own "here" carry straight on.
  await pause(5500);
  assert.deepEqual(await mainPresence(), presenceBefore, 'the same open channel after a quick flip');
  assert.equal(presenceBefore.state, 'joined');
  // Away long enough for it to start closing, and back while it still is: the page waits for the
  // old channel to go and opens a new one (it must never subscribe to the one that is leaving).
  await next(0); await waitWhere(0, 2, 2);
  await p.waitForFunction(() => window.liveChannels.get('longboard-public-chat-presence-main')?.state === 'leaving', { timeout: 12000, polling: 20 });
  await previous(0); await waitWhere(0, 1, 2);
  await p.waitForFunction((n) => { const c = window.liveChannels.get('longboard-public-chat-presence-main'); return c?.state === 'joined' && c.tracked >= 1 && window.openedChannels.filter((x) => x === c.name).length === n + 1; }, { timeout: 12000 }, presenceBefore.opened);
  assert.deepEqual(await p.evaluate(() => window.deadSubscribes ?? []), [], 'never subscribed to a channel that was closing');
  await p.waitForFunction((s) => document.querySelector(s)?.value === 'A draft to come back to', {}, `${pane(0)} textarea`);
  await p.waitForFunction((s, id) => { const root = document.querySelector(s), row = root?.querySelector(`[id="${id}"]`); if (!row) return false; const rows = [...root.querySelectorAll('article[id^="chat-message-"]')], scroller = row.closest('[class*="messages"]') ?? row.parentElement, a = scroller.getBoundingClientRect(), b = row.getBoundingClientRect(); return b.bottom > a.top && b.top < a.bottom && rows.at(-1).getBoundingClientRect().top >= a.bottom; }, { timeout: 20000 }, pane(0), reading.id);
  console.log(`Came back to "${reading.text}" with the draft kept.`);
  await p.$eval(`${pane(0)} textarea`, (e) => { const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value').set; set.call(e, ''); e.dispatchEvent(new Event('input', { bubbles: true })); });

  // 6. Sixteen cards stacked, four to a pane: still four mounted, and the same cost as four cards.
  const fill = { 0: ['room:social', 'room:developers'], 1: ['room:main', 'room:lb-review', `dm:${conversations[1].id}`], 2: ['room:runner-watch', 'room:social', 'room:main'], 3: ['room:developers', 'room:lb-review', `dm:${conversations[0].id}`] };
  for (const [i, keys] of Object.entries(fill)) for (const key of keys) { const [, count] = await where(Number(i)); await p.click(`${strip(Number(i))} button[aria-label="New card"]`); await addCard(Number(i), key); await waitWhere(Number(i), count + 1, count + 1); }
  // Back to the first card of each pane: the same four that were on screen before.
  for (let i = 0; i < 4; i++) { await p.click(`${strip(i)} button[aria-label^="Card 1 of 4"]`); await waitWhere(i, 1, 4); }
  await shows(0, 'LB line 70'); await shows(3, 'Welcome to gainers');
  await shot('1-quad-desktop-stacks');
  const after = await cost('Four panes, four cards each');
  assert.equal(after.cards, 16); assert.equal(after.mounted, 4, 'only the card being shown in each pane is mounted');
  assert.equal(after.presenceChannels, before.presenceChannels, 'stacked cards hold no live channels');
  assert.equal(after.channels, before.channels);
  // By name, and rooms only: the page's own lists (conversations, choices) are read once a minute, in one count or the other.
  assert.deepEqual(after.roomReads.filter((path) => !before.roomReads.includes(path)), [], 'stacked cards are not read');
  assert.ok(after.requestsIn16s <= Math.ceil(before.requestsIn16s * 1.25) + 2, `stacked cards add no requests (${after.requestsIn16s} in 16s, ${before.requestsIn16s} before)`);

  // 7. A reload restores every stack and which card each was on.
  await next(1); await waitWhere(1, 2, 4); await p.click(`${strip(2)} button[aria-label^="Card 3 of 4"]`); await waitWhere(2, 3, 4);
  const saved = await stored();
  assert.deepEqual(saved.panes.map((s) => [s.cards.length, s.at]), [[4, 0], [4, 1], [4, 2], [4, 0]]);
  await p.evaluate(() => window.dispatchEvent(new Event('chat-before-refresh', { cancelable: true }))); await p.reload(); await p.waitForSelector(strip(3));
  assert.deepEqual(await Promise.all([0, 1, 2, 3].map(where)), [[1, 4], [2, 4], [3, 4], [1, 4]]);
  await shows(1, 'LB line 70'); await shows(2, 'Welcome to social');
  assert.deepEqual(await stored(), saved);
  assert.equal(await mounted(), 4);

  // 8. The limit: eight cards, then a plain note in place of the box.
  for (const key of ['room:gainers', 'room:lb-review', 'room:runner-watch', `dm:${conversations[0].id}`]) { const [, count] = await where(0); await p.click(`${strip(0)} button[aria-label="New card"]`); await addCard(0, key); await waitWhere(0, count + 1, count + 1); }
  assert.deepEqual(await where(0), [8, 8]);
  // A card already in the stack is shown, not added again.
  await p.select(`${pane(0)} header select`, 'room:social'); await waitWhere(0, 3, 8); assert.equal(await p.$eval(`${pane(0)} header select`, (e) => e.value), 'room:social');
  await p.click(`${strip(0)} button[aria-label="New card"]`); await p.waitForSelector(`${pane(0)} [data-new-card="full"]`);
  assert.match(await p.$eval(`${pane(0)} [data-new-card="full"]`, (e) => e.textContent), /That's 8 cards here, which is the most one spot holds\. Remove one to add another\./);
  assert.equal(await p.$(`${pane(0)} [data-new-card-select]`), null);
  // The pane's own picker cannot push it past eight either.
  await p.select(`${pane(0)} header select`, `dm:${conversations[1].id}`); await pause(200); assert.equal((await where(0))[1], 8);
  await p.waitForFunction(() => document.querySelector('p[role="status"]')?.textContent.includes("That's 8 cards here"));

  // 9. Removing cards. The card after the one removed slides in; an emptied pane shows the picker.
  await p.click(`${strip(0)} button[aria-label="Card 8 of 8: Bob"]`); await waitWhere(0, 8, 8);
  await p.click(`${strip(0)} button[aria-label="Remove Bob from pane 1"]`); await waitWhere(0, 7, 7);
  await p.click(`${strip(0)} button[aria-label^="Card 1 of 7"]`); await waitWhere(0, 1, 7);
  await p.click(`${strip(0)} button[aria-label="Remove LB from pane 1"]`); await waitWhere(0, 1, 6); await shows(0, 'Welcome to shortscout');
  // "Choose a conversation" in the pane's own picker takes the card out too, as it always did.
  await p.select(`${pane(0)} header select`, ''); await waitWhere(0, 1, 5);
  for (let left = 4; left >= 0; left--) { await p.click(`${strip(0)} button[aria-label^="Remove "]`); await waitWhere(0, 1, left); }
  // An emptied pane is as an empty pane always was: one list, in its top bar, and a line pointing to it.
  await p.waitForSelector(`${pane(0)} [data-pane-empty]`);
  assert.match(await p.$eval(`${pane(0)} [data-pane-empty]`, (e) => e.textContent), /Choose a room or an existing DM above\./);
  assert.equal(await p.$$eval(`${pane(0)} select`, (e) => e.length), 1, 'one list in an empty pane');
  assert.equal(await p.$(`${strip(0)} button[aria-label^="Remove "]`), null, 'nothing left to remove');
  // The remove button that was pressed has gone with the last card: the keyboard's place is that list.
  await p.waitForFunction((s) => document.activeElement?.matches('header select') && !!document.activeElement.closest(s), {}, pane(0));
  assert.equal(await p.$eval(`${pane(0)} header select`, (e) => e.value), '');
  await p.select(`${pane(0)} header select`, 'room:main'); await waitWhere(0, 1, 1); await shows(0, 'LB line 70');
  await addCardAfter(0, 'room:shortscout'); await addCardAfter(0, 'room:social');
  async function addCardAfter(i, key) { const [, count] = await where(i); await p.click(`${strip(i)} button[aria-label="New card"]`); await addCard(i, key); await waitWhere(i, count + 1, count + 1); }

  // 10. Touch, on a tablet about 1000px wide. Quad first.
  await p.setViewport({ width: 1000, height: 700, hasTouch: true, isMobile: true, deviceScaleFactor: 1 }); await p.reload(); await p.waitForSelector(strip(3));
  assert.equal(await p.$$eval('section[aria-label^="Pane "]:not([hidden])', (e) => e.length), 4, 'four panes on a tablet');
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await waitWhere(0, 3, 3); await shows(0, 'Welcome to social');
  const middle = async (selector) => { const b = await (await p.$(selector)).boundingBox(); return { x: b.x + b.width / 2, y: b.y + b.height / 2, w: b.width, h: b.height, left: b.x, top: b.y }; };
  /** A finger dragged from one point to another, in small moves. */
  const drag = async (from, to, { steps = 10, wait = 12, midway } = {}) => {
    await p.touchscreen.touchStart(from.x, from.y);
    for (let s = 1; s <= steps; s++) { await p.touchscreen.touchMove(from.x + ((to.x - from.x) * s) / steps, from.y + ((to.y - from.y) * s) / steps); await pause(wait); if (midway && s === Math.ceil(steps * 0.6)) await midway(); }
    await p.touchscreen.touchEnd(); await pause(250);
  };
  await shot('2a-quad-tablet');
  // Swipe the card strip right: the card before.
  let bar = await middle(strip(0));
  await drag({ x: bar.x - 60, y: bar.y }, { x: bar.x + 140, y: bar.y + 4 }); await waitWhere(0, 2, 3); await shows(0, 'Welcome to shortscout');
  // Swipe the top bar left: the card after. Half-way, the next card's name shows behind the one leaving.
  let head = await middle(`${pane(0)} header`);
  let peeked = '';
  await drag({ x: head.x + 100, y: head.y }, { x: head.x - 110, y: head.y - 3 }, { midway: async () => { peeked = await p.$eval(`${pane(0)} [data-card-peek]`, (e) => e.textContent); assert.match(await p.$eval(`${pane(0)} [data-stack-card]`, (e) => e.parentElement.style.transform), /translateX\(-\d/); await shot('4-mid-swipe'); } });
  assert.equal(peeked, 'Social'); await waitWhere(0, 3, 3); await shows(0, 'Welcome to social');
  assert.equal(await p.$eval(`${pane(0)} [data-stack-card]`, (e) => e.parentElement.style.transform), '', 'nothing is left on the card after the swipe');
  // Swiping past the last card: the new card page.
  bar = await middle(strip(0));
  await drag({ x: bar.x + 100, y: bar.y }, { x: bar.x - 110, y: bar.y }); await waitWhere(0, 4, 3); await p.waitForSelector(`${pane(0)} [data-new-card]`);
  await drag({ x: bar.x + 100, y: bar.y }, { x: bar.x - 110, y: bar.y }); assert.deepEqual(await where(0), [4, 3], 'nothing past the new card page');
  await drag({ x: bar.x - 60, y: bar.y }, { x: bar.x + 140, y: bar.y }); await waitWhere(0, 3, 3);
  // A short nudge, and an up-and-down drag, move nothing.
  await drag({ x: bar.x, y: bar.y }, { x: bar.x + 22, y: bar.y }, { wait: 40 }); assert.deepEqual(await where(0), [3, 3]);
  await drag({ x: bar.x, y: bar.y }, { x: bar.x + 30, y: bar.y + 160 }); assert.deepEqual(await where(0), [3, 3]);
  // A press on an arrow still presses it; the press that ends a swipe does not.
  await p.tap(`${strip(0)} button[aria-label="Previous card"]`); await waitWhere(0, 2, 3);
  const arrow = await middle(`${strip(0)} button[aria-label="Previous card"]`);
  await drag({ x: arrow.x, y: arrow.y }, { x: arrow.x + 200, y: arrow.y }); await waitWhere(0, 1, 3); await pause(300); assert.deepEqual(await where(0), [1, 3], 'one swipe, one step');
  // A swipe that starts in the strip at the screen's edge is the device's own "back": not ours.
  bar = await middle(strip(0));
  await drag({ x: 12, y: bar.y }, { x: 230, y: bar.y }); assert.deepEqual(await where(0), [1, 3]);
  // (The browser gives the touch right after a flick it handled itself to stopping that flick.)
  await pause(1000);
  await p.tap(`${strip(0)} button[aria-label="Next card"]`); await waitWhere(0, 2, 3);
  await drag({ x: 12, y: bar.y }, { x: 230, y: bar.y }); assert.deepEqual(await where(0), [2, 3], 'the screen edge is left alone'); await pause(1000);
  // A sideways swipe across the messages belongs to the messages (swipe to reply), never the stack.
  await shows(0, 'Welcome to shortscout');
  // (The newest message: one that is on screen, not scrolled up behind the top bar.)
  const row = await p.$$eval(`${pane(0)} article[id^="chat-message-"]`, (rows) => { const b = rows.at(-1).getBoundingClientRect(); return { left: b.x, y: b.y + b.height / 2 }; });
  assert.equal(await p.evaluate((s, x, y) => !!document.elementFromPoint(x, y)?.closest(`${s} article`), pane(0), row.left + 60, row.y), true);
  await drag({ x: row.left + 60, y: row.y }, { x: row.left + 260, y: row.y }); assert.deepEqual(await where(0), [2, 3]);
  // That swipe did its own job: the message's replies opened, in this pane.
  await p.waitForSelector(`${pane(0)} aside[aria-label="Comment replies"]`); await p.$$eval(`${pane(0)} aside header button`, (b) => b.at(-1).click()); await p.waitForFunction((s) => !document.querySelector(`${s} aside[aria-label="Comment replies"]`), {}, pane(0));
  await drag({ x: row.left + 300, y: row.y }, { x: row.left + 60, y: row.y }); assert.deepEqual(await where(0), [2, 3]);
  // Reduced motion: the card changes with no slide, during the swipe or after it.
  await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'reduce' }]);
  bar = await middle(strip(0));
  await drag({ x: bar.x + 100, y: bar.y }, { x: bar.x - 110, y: bar.y }, { midway: async () => assert.equal(await p.$eval(`${pane(0)} [data-stack-card]`, (e) => e.parentElement.style.transform), '') }); await waitWhere(0, 3, 3);
  assert.equal(await p.$eval(`${pane(0)} [data-stack-card]`, (e) => getComputedStyle(e).animationName), 'none');
  await p.emulateMediaFeatures([{ name: 'prefers-reduced-motion', value: 'no-preference' }]);
  await drag({ x: bar.x - 60, y: bar.y }, { x: bar.x + 140, y: bar.y }); await waitWhere(0, 2, 3);
  assert.notEqual(await p.$eval(`${pane(0)} [data-stack-card]`, (e) => getComputedStyle(e).animationName), 'none');

  // Dual on the same tablet: its own saved stacks, and the same swipe.
  await p.goto(base + '/chat/dual'); await p.waitForSelector(strip(1)); await shows(0, 'LB line 70');
  assert.equal(await p.$$eval('section[aria-label^="Pane "]:not([hidden])', (e) => e.length), 2);
  await p.tap(`${strip(1)} button[aria-label="New card"]`); await addCard(1, 'room:main'); await waitWhere(1, 2, 2); await shows(1, 'LB line 70');
  await shot('2b-dual-tablet');
  bar = await middle(strip(1));
  await drag({ x: bar.x - 60, y: bar.y }, { x: bar.x + 140, y: bar.y }); await waitWhere(1, 1, 2);
  assert.deepEqual(await p.evaluate(() => JSON.parse(localStorage.getItem('rb-chat-dual-stacks-v1:test-account')).panes.map((s) => [s.cards.length, s.at])), [[1, 0], [2, 0]]);
  // A phone shows one pane at a time, as before, with that pane's strip.
  await p.setViewport({ width: 390, height: 844, hasTouch: true, isMobile: true, deviceScaleFactor: 2 }); await pause(300);
  assert.equal(await p.$$eval('section[aria-label^="Pane "]:not([hidden])', (e) => e.length), 1);
  assert.equal(await p.evaluate(() => document.documentElement.scrollWidth > innerWidth), false);
  await p.click('nav[aria-label="Choose visible conversation"] button:nth-child(2)'); await p.tap(`${strip(1)} button[aria-label="Next card"]`); await waitWhere(1, 2, 2); await shows(1, 'LB line 70');
  await shot('7-dual-phone');

  // 11. Six. A layout saved before stacks (plain cards) opens as it was; the new card page is the picker.
  const card = (i) => `section[data-card="${i}"]`, sixStrip = (i) => `${card(i)} [data-card-strip]`;
  const sixWhere = (i) => p.$eval(sixStrip(i), (e) => [Number(e.dataset.cardAt), Number(e.dataset.cardCount)]);
  const sixWait = (i, shown, count) => p.waitForFunction((s, a, c) => { const e = document.querySelector(s); return e && Number(e.dataset.cardAt) === a && Number(e.dataset.cardCount) === c; }, {}, sixStrip(i), shown, count);
  const title = (i) => p.$eval(`${card(i)} h2`, (e) => e.textContent.replace(/^Card \d+: /, '').trim());
  savedSix = [{ type: 'room', source: 'main' }, { type: 'gainers-table', source: '' }, { type: 'room', source: 'social' }, null, { type: 'dm', source: conversations[0].id }, { type: 'room', source: 'shortscout' }];
  await p.setViewport({ width: 1920, height: 1080 }); await p.goto(base + '/chat/six'); await p.waitForSelector(card(6)); await p.waitForFunction(() => !document.body.textContent.includes('Loading your cards'));
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6].map(title)), ['#LB', 'Gainers Table', '#Social', 'Empty card', 'DMBob', '#SS']);
  assert.deepEqual(await Promise.all([1, 2, 3, 4, 5, 6].map(sixWhere)), [[1, 1], [1, 1], [1, 1], [1, 0], [1, 1], [1, 1]]);
  await p.click(`${sixStrip(3)} button[aria-label="Next card"]`); await sixWait(3, 2, 1);
  await p.waitForSelector(`${card(3)} [data-card-picker]`); assert.equal(await title(3), 'New card');
  assert.match(await p.$eval(`${card(3)} [data-card-picker] h3`, (e) => e.textContent), /New card: what do you want here\?/);
  // The same room as card 1, on purpose.
  assert.equal(await p.$eval(`${card(3)} [data-card-picker] select option[value="main"]`, (e) => e.disabled), false);
  await p.select(`${card(3)} [data-card-picker] select`, 'main'); await shot('3b-new-card-box-six');
  await p.click(`${card(3)} [data-card-picker] button[type=submit]`); await sixWait(3, 2, 2); assert.equal(await title(3), '#LB');
  await p.waitForFunction((s) => document.querySelector(s)?.textContent.includes('LB line 70'), {}, card(3));
  const sixSaved = () => writes.filter((w) => w.path === '/api/chat/card-layout').at(-1).body.layout;
  await p.waitForFunction(() => true); await pause(300);
  assert.deepEqual(sixSaved()[2], { type: 'room', source: 'main', stack: [{ type: 'room', source: 'social' }, { type: 'room', source: 'main' }], at: 1 }, 'the stack is saved with the card being shown');
  assert.deepEqual(sixSaved()[0], { type: 'room', source: 'main' }, 'a spot with one card is saved as it always was');
  // Flipping through a stack is this device's own business: nothing is sent to the account's copy.
  const sixPosts = () => writes.filter((w) => w.path === '/api/chat/card-layout').length;
  {
    const posts = sixPosts(), versionWas = sixVersion;
    await p.click(`${sixStrip(3)} button[aria-label="Previous card"]`); await sixWait(3, 1, 2); assert.equal(await title(3), '#Social');
    await p.click(`${sixStrip(3)} button[aria-label="New card"]`); await sixWait(3, 3, 2);
    await p.click(`${sixStrip(3)} button[aria-label="Card 1 of 2: Social"]`); await sixWait(3, 1, 2);
    await pause(800);
    assert.equal(sixPosts(), posts, 'moving along a stack saved nothing to the account'); assert.equal(sixVersion, versionWas);
    // It is remembered here, in this browser: a reload comes back to the same card of the stack.
    assert.equal(await p.evaluate(() => JSON.parse(localStorage.getItem('rb-chat-six-v1:test-account'))[2].at), 0);
    await p.reload(); await p.waitForSelector(card(6)); await p.waitForFunction(() => !document.body.textContent.includes('Loading your cards'));
    assert.deepEqual(await sixWhere(3), [1, 2]); assert.equal(await title(3), '#Social');
    assert.equal(savedSix[2].at, 1, "the account's copy still has it as it was saved");

    // Two devices. This page stays open while the member's other device adds a stack to spot 4 and
    // a card to spot 3. Then this page, which has seen none of that, flips a card (nothing sent,
    // nothing lost) and adds a card of its own: its save is refused, it takes up the other
    // device's cards, adds its own on top, and saves that. Nothing the other device did is lost.
    const theirs = JSON.parse(JSON.stringify(savedSix));
    theirs[2] = { type: 'room', source: 'gainers', stack: [{ type: 'room', source: 'social' }, { type: 'room', source: 'main' }, { type: 'room', source: 'gainers' }], at: 2 };
    theirs[3] = { type: 'room', source: 'developers', stack: [{ type: 'room', source: 'shortscout' }, { type: 'room', source: 'developers' }], at: 1 };
    sixSave(theirs);
    await p.click(`${sixStrip(3)} button[aria-label="Next card"]`); await sixWait(3, 2, 2); await pause(600);
    assert.equal(sixPosts(), posts); assert.deepEqual(savedSix, theirs, 'a swipe on a page that is behind overwrote nothing');
    const clashes = sixClashes;
    await p.click(`${sixStrip(3)} button[aria-label="New card"]`); await p.waitForSelector(`${card(3)} [data-card-picker]`);
    await p.$$eval(`${card(3)} [data-card-picker] input[type=radio]`, (r) => r.find((e) => e.value === 'room').click()); await p.select(`${card(3)} [data-card-picker] select`, 'lb-review');
    await p.click(`${card(3)} [data-card-picker] button[type=submit]`);
    // Spot 3: their Gainers card and this page's LB Review, both. Spot 4: their stack, where this page had nothing.
    await sixWait(3, 4, 4); await sixWait(4, 2, 2);
    assert.equal(sixClashes, clashes + 1, 'the save made from the old copy was refused once');
    await p.waitForFunction(() => true); await pause(400);
    assert.deepEqual(savedSix[2].stack.map((c) => c.source), ['social', 'main', 'gainers', 'lb-review'], "the other device's card and this page's are both saved");
    assert.deepEqual(savedSix[3], theirs[3], "the other device's new stack is untouched");
    assert.deepEqual([savedSix[0], savedSix[1], savedSix[4], savedSix[5]], [theirs[0], theirs[1], theirs[4], theirs[5]]);
    assert.equal(await title(4), '#Developers');
    assert.doesNotMatch(await p.evaluate(() => document.querySelector('p[role="status"]')?.textContent ?? ''), /couldn't be updated/);
    // Removing on a page that is behind takes out only the card that was meant.
    sixSave(savedSix.map((slot, i) => (i === 3 ? { type: 'room', source: 'developers' } : slot)));
    await p.click(`${card(3)} button[aria-label="Remove card 3"]`); await sixWait(3, 3, 3); await sixWait(4, 1, 1);
    await pause(400);
    assert.deepEqual(savedSix[2].stack.map((c) => c.source), ['social', 'main', 'gainers']); assert.deepEqual(savedSix[3], { type: 'room', source: 'developers' });
    // Back to the two cards the checks below expect in spot 3, and none in spot 4.
    await p.click(`${card(3)} button[aria-label="Remove card 3"]`); await sixWait(3, 2, 2);
    await p.click(`${card(4)} button[aria-label="Remove card 4"]`); await sixWait(4, 1, 0); await pause(400);
    assert.deepEqual(savedSix[2].stack.map((c) => c.source), ['social', 'main']); assert.equal(savedSix[3], null);
  }
  // Cancel on the new card page goes back to the last card.
  await p.click(`${sixStrip(1)} button[aria-label="New card"]`); await p.waitForSelector(`${card(1)} [data-card-picker]`);
  await p.$$eval(`${card(1)} [data-card-picker] button[type=button]`, (b) => b.find((e) => e.textContent.trim() === 'Cancel').click()); await sixWait(1, 1, 1);
  // The server's copy restores the stack; the card's own ✕ takes out the card being shown.
  await p.evaluate(() => localStorage.removeItem('rb-chat-six-v1:test-account')); await p.reload(); await p.waitForSelector(card(6)); await p.waitForFunction(() => !document.body.textContent.includes('Loading your cards'));
  assert.deepEqual(await sixWhere(3), [2, 2]); assert.equal(await title(3), '#LB');
  await p.click(`${sixStrip(3)} button[aria-label="Previous card"]`); await sixWait(3, 1, 2); assert.equal(await title(3), '#Social');
  await p.click(`${card(3)} button[aria-label="Remove card 3"]`); await sixWait(3, 1, 1); assert.equal(await title(3), '#LB');
  assert.deepEqual(sixSaved()[2], { type: 'room', source: 'main' });
  for (const [i, text] of [[1, 'LB line 70'], [3, 'LB line 70'], [6, 'Welcome to shortscout']]) await p.waitForFunction((s, t) => document.querySelector(s)?.textContent.includes(t), {}, card(i), text);
  await shot('5-six-desktop');

  // A table that scrolls sideways inside a card still does, under a finger, and the stack stays put.
  await p.click(`${sixStrip(2)} button[aria-label="New card"]`); await p.waitForSelector(`${card(2)} [data-card-picker]`);
  await p.$$eval(`${card(2)} [data-card-picker] input[type=radio]`, (r) => r.find((e) => e.value === 'room').click()); await p.select(`${card(2)} [data-card-picker] select`, 'social');
  await p.click(`${card(2)} [data-card-picker] button[type=submit]`); await sixWait(2, 2, 2);
  await p.setViewport({ width: 1000, height: 700, hasTouch: true, isMobile: true, deviceScaleFactor: 1 }); await p.reload(); await p.waitForSelector(card(6)); await p.waitForFunction(() => !document.body.textContent.includes('Loading your cards'));
  await p.tap(`${sixStrip(2)} button[aria-label="Previous card"]`); await sixWait(2, 1, 2);
  await p.waitForFunction((s) => document.querySelector(s)?.textContent.includes('ABCD'), {}, card(2));
  const frame = await p.evaluateHandle((s) => [...document.querySelectorAll(`${s} *`)].find((e) => e.querySelector('table') && e.scrollWidth > e.clientWidth + 20 && /auto|scroll/.test(getComputedStyle(e).overflowX)), card(2));
  assert.ok(await frame.evaluate((e) => !!e), 'the Gainers Table is wider than its card');
  const f = await frame.boundingBox();
  await drag({ x: f.x + f.width - 40, y: f.y + f.height / 2 }, { x: f.x + 40, y: f.y + f.height / 2 }, { steps: 14 });
  await p.waitForFunction((e) => e.scrollLeft > 40, {}, frame);
  assert.deepEqual(await sixWhere(2), [1, 2], 'scrolling the table sideways did not change the card');
  // Swiping the card's top bar does.
  const sixHead = await middle(`${card(2)} header`);
  await drag({ x: sixHead.x + 90, y: sixHead.y }, { x: sixHead.x - 110, y: sixHead.y }); await sixWait(2, 2, 2); assert.equal(await title(2), '#Social');
  await drag({ x: sixHead.x - 60, y: sixHead.y }, { x: sixHead.x + 140, y: sixHead.y }); await sixWait(2, 1, 2);
  // Back on the table: it is where it was left.
  await p.waitForFunction((s) => { const e = [...document.querySelectorAll(`${s} *`)].find((n) => n.querySelector('table') && n.scrollWidth > n.clientWidth + 20); return e && e.scrollLeft > 40; }, { timeout: 15000 }, card(2));
  await shot('2c-six-tablet');

  // 12. D-676, with live updates connected: nothing re-reads a room every two seconds, so a card shows
  // only what it reads itself. Card 1 stacks SS and LB. Card 2 is a DM, which counts as following
  // the page's room (LB): LB is then up to date as far as the live updates know, and nothing but
  // the card's own first read fills it.
  const live = await browser.newPage(); live.on('pageerror', (e) => { errors.push(e.message); console.log('pageerror:', e.message); });
  await live.evaluateOnNewDocument(() => { localStorage.removeItem('rb-chat-six-v1:test-account'); localStorage.setItem('test-live', '1'); });
  sixSave([{ type: 'room', source: 'shortscout', stack: [{ type: 'room', source: 'shortscout' }, { type: 'room', source: 'main' }], at: 0 }, { type: 'dm', source: conversations[0].id }, null, null, null, null]);
  await live.setViewport({ width: 1920, height: 1080 }); await live.goto(base + '/chat/six');
  const liveList = `${card(1)} [role=log]`, holds = (text, timeout = 4000) => live.waitForFunction((s, t) => document.querySelector(s)?.textContent.includes(t), { timeout }, liveList, text);
  await holds('Welcome to shortscout', 15000);
  await live.waitForFunction((s) => document.querySelector(s)?.textContent.includes('Hello from Bob'), { timeout: 15000 }, card(2)); await pause(1500);
  // Really live: the rooms are not read again on a two-second timer.
  const reads = (room) => requests.filter((r) => r.path === `/api/chat/history?room=${room}`).length, quiet = reads('shortscout'); await pause(5000);
  assert.equal(reads('shortscout'), quiet, 'no two-second reads while live');
  const step = (name) => live.click(`${sixStrip(1)} button[aria-label="${name}"]`);
  await step('Next card'); await holds('LB line 70');
  await step('Previous card'); await holds('Welcome to shortscout');
  await step('Next card'); await holds('LB line 70');
  // Someone replied in an SS conversation meanwhile: SS opens on its main chat, at that conversation.
  const parent = messages.shortscout[0];
  unreadReply = { parent, reply: { id: randomUUID(), room_slug: 'shortscout', member_id: conversations[0].otherId, guest_id: null, author_label: 'Bob', body: 'Unread card reply', reply_to_id: parent.id, created_at: new Date().toISOString(), unread_seq: 5000 } };
  await step('Previous card'); await holds('Welcome to shortscout'); await pause(1200);
  assert.equal(await live.$(`${card(1)} aside[aria-label="Comment replies"]`), null, 'the room opened on its main chat, not in the thread');
  assert.equal(await live.$eval(liveList, (e) => getComputedStyle(e).visibility), 'visible');
  if (shots) await live.screenshot({ path: join(shots, '8-six-live.png') });
  // The conversation is on screen with its count; its thread opens when that is chosen.
  await live.waitForSelector(`${card(1)} [data-thread-link]`); assert.match(await live.$eval(`${card(1)} [data-thread-link]`, (e) => e.textContent), /1 reply/);
  await live.click(`${card(1)} [data-thread-link]`);
  await live.waitForFunction((s) => document.querySelector(`${s} aside[aria-label="Comment replies"]`)?.textContent.includes('Unread card reply'), { timeout: 8000 }, card(1));
  // The same in LB, the page's own room. Nothing was unread there when the page loaded; its card asks
  // again where to open, so what arrived since is not skipped (and marked read) unseen.
  const lbParent = messages.main[0], asked = () => requests.filter((r) => r.path === '/api/chat/opening?room=main').length, askedBefore = asked();
  unreadReply = { parent: lbParent, reply: { ...unreadReply.reply, id: randomUUID(), room_slug: 'main', body: 'Unread LB reply', reply_to_id: lbParent.id } };
  await step('Next card');
  await live.waitForFunction((s, id) => { const row = document.querySelector(`${s} [id="chat-message-${id}"]`), box = row?.getBoundingClientRect(), view = row?.closest('[role=log]')?.getBoundingClientRect(); return box && box.top >= view.top - 5 && box.top < view.bottom && getComputedStyle(row).visibility === 'visible'; }, { timeout: 8000 }, card(1), lbParent.id);
  assert.ok(asked() > askedBefore, 'the card asked where to open');
  await pause(800); assert.equal(await live.$(`${card(1)} aside[aria-label="Comment replies"]`), null, 'LB opened on its main chat too');
  await live.close(); unreadReply = null;

  assert.deepEqual(errors, []);
  console.log('chat-card-stacks-browser: all checks passed');
} catch (e) { console.error(e); process.exitCode = 1; if (shots) { const open = (await browser?.pages())?.at(-1); console.log('notice:', await open?.evaluate(() => document.querySelector('p[role="status"]')?.textContent ?? '').catch(() => '')); await open?.screenshot({ path: join(shots, 'failed.png') }).catch(() => {}); } } finally { server.closeAllConnections(); await browser?.close(); await new Promise((r) => server.close(r)); await rm(dir, { recursive: true, force: true }); }
