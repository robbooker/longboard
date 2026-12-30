// #468 Trading Desk (mock-up, owner only): the real PublicChat sidebar and page, the real Quad pane
// and the real /api/chat/trading-desk route (bundled for Node, with sign-in stubbed). The data is the
// route's own sample data. Nothing leaves this machine and nothing talks to TradeZero.
//
// Checks: the owner (CHAT_OWNER_ACCOUNT_ID) has Trading Desk in the Apps section; it opens the desk
// with its Sample data badge, the read-only automation pill, "Updated …s ago from home computer",
// the account strip (day P&L first), positions with a totals row, open orders (every type, the range
// as low – high), and the activity newest first; there is no button anywhere in it; numbers are
// coloured with the look's own gain and loss colours in all five looks; the table headings stick;
// data over 30 seconds old turns amber; a phone (390 wide) has a 2-column strip, tables that scroll
// inside their frame with the symbol pinned and no sideways page scroll; the desk works on a Quad
// pane. Another admin has the desk too, but empty until they connect (never the sample book, Rob's
// snapshot, bot pill or desk strip link). With the default setting a member and a bot get no Trading
// Desk row, nothing opens at its address and its route answers 404. With TRADING_DESK_AUDIENCE=members
// (Rob 12-15) a Longboard member has the row under Apps and the desk opens EMPTY on the Connect card
// (no sample numbers, positions, orders or activity); with a connection that needs renewing it shows
// the reconnect line and still nothing else; a bot is still refused. Rob 12-21: a $1 Booker Stock
// Club member without the Inner Circle is refused the same way (no row, no page, 404), and one with
// the Inner Circle has the row.
// #469: with a home-computer snapshot saved (the store is stubbed), the desk shows it instead: no
// Sample data badge, a Paper badge, "Automated · Off", "—" where TradeZero sent nothing, and the
// feed's problem when it has one.
//
// Usage: node scripts/tests/chat-trading-desk-browser.mjs [--shots <dir>]
//   --shots writes desk-desktop-{dark,light,paper,terminal}.png (2560x1440), desk-phone-top.png and
//   desk-phone-orders.png (390 wide @2x), desk-stale.png and sidebar-apps.png into <dir>.
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdir, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';

const args = process.argv.slice(2), shots = args.includes('--shots') ? args[args.indexOf('--shots') + 1] : null;
const root = new URL('../../', import.meta.url).pathname, dir = join(root, 'node_modules', '.cache', `trading-desk-test-${process.pid}`);
await mkdir(dir, { recursive: true });
if (shots) await mkdir(shots, { recursive: true });

// Synthetic accounts. Only ROB's id is the configured owner.
const ROB_ID = '0000468a-0000-4000-8000-00000000000a';
process.env.CHAT_OWNER_ACCOUNT_ID = ROB_ID;
// The default audience (the owner and admins) until the members case below turns it on. This test
// never has a database: the desk's store answers "no connection".
delete process.env.TRADING_DESK_AUDIENCE;
delete process.env.SUPABASE_SERVICE_ROLE_KEY;
const ADMIN_ACCESS = { longboard: true, boardroom: true, shortscout: false, admin: true };
const ROB = { ok: true, user: { id: ROB_ID, email: 'rob@example.test', role: 'admin' }, access: ADMIN_ACCESS, serverSession: false };
const OTHER_ADMIN = { ok: true, user: { id: '0000468a-0000-4000-8000-00000000000b', email: 'admin@example.test', role: 'admin' }, access: ADMIN_ACCESS, serverSession: false };
const MEMBER = { ok: true, user: { id: '0000468a-0000-4000-8000-00000000000c', email: 'member@example.test', role: 'user' }, access: { longboard: true, boardroom: true, shortscout: false, admin: false }, serverSession: false };
// Rob 12-21: the $1 Booker Stock Club on its own, and the same member with the $99 Inner Circle.
const CLUB_ONLY = { ok: true, user: { id: '0000468a-0000-4000-8000-00000000000d', email: 'club@example.test', role: 'user' }, access: { longboard: false, shortscout: false, admin: false, member: ['club-room', 'gainers', 'reader'] }, serverSession: false };
const INNER_CIRCLE = { ok: true, user: { id: '0000468a-0000-4000-8000-00000000000e', email: 'inner@example.test', role: 'user' }, access: { longboard: false, shortscout: false, admin: false, member: ['bsc-inner-circle', 'club-room', 'gainers', 'reader'] }, serverSession: false };
const BOT = { ok: true, user: { id: ROB_ID, email: '', role: 'user' }, access: { longboard: false, shortscout: false, admin: false, botRooms: ['social'] }, serverSession: false, apiToken: true };
globalThis.__deskTest = { auth: ROB };

// The real route and app rules, with sign-in stubbed. Written under node_modules so `next` resolves.
await build({ stdin: { contents: `
  export * as desk from './app/api/chat/trading-desk/route';
  export { chatAppsFor } from './lib/chatApps.server';`, resolveDir: root, loader: 'ts' },
  bundle: true, platform: 'node', format: 'esm', outfile: join(dir, 'server.mjs'), alias: { '@': root }, external: ['next', 'next/*'],
  plugins: [{ name: 'server-stubs', setup(b) {
    b.onResolve({ filter: /^next\/(server|navigation|headers)$/ }, (a) => ({ path: `${a.path}.js`, external: true }));
    b.onResolve({ filter: /^@\/lib\/chatAuth$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onResolve({ filter: /^@\/lib\/tradingDeskStore$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onResolve({ filter: /^@\/lib\/tradeZeroStore$/ }, (a) => ({ path: a.path, namespace: 'stub' }));
    b.onLoad({ filter: /.*/, namespace: 'stub' }, (a) => ({ loader: 'ts', contents: a.path.endsWith('tradingDeskStore')
      ? 'export async function readDeskSnapshot(){const s=globalThis.__deskTest.snapshot;return s?{feed:s(),receivedAt:new Date().toISOString()}:null;}'
      // The stored TradeZero connection of whoever is signed in (none unless a case sets one).
      : a.path.endsWith('tradeZeroStore')
      ? 'export async function readTradeZeroConnection(userId){const c=globalThis.__deskTest.connection;return c&&c.userId===userId?c:null;}export async function updateTradeZeroConnection(){return "saved";}export async function upsertTradeZeroConnection(){return "saved";}export async function deleteTradeZeroConnection(){return "deleted";}'
      : 'export async function requireChatUser(){return globalThis.__deskTest.auth;}' }));
  } }] });
const server_ = await import(join(dir, 'server.mjs'));
const appsNow = () => server_.chatAppsFor(globalThis.__deskTest.auth);

const member = { id: '11111111-1111-4111-8111-1111111111aa', display_name: 'Rob', accepts_requests: true };
const roomState = { isOpen: true, notice: null, pausedAt: null, updatedAt: new Date().toISOString() };
const rooms = ['main', 'social', 'gainers'];
const messages = Object.fromEntries(rooms.map((room) => [room, [{ id: `m-${room}`, room_slug: room, member_id: null, guest_id: null, author_label: 'Bob', body: `Welcome to ${room}`, created_at: new Date(Date.now() - 60000).toISOString(), unread_seq: 1 }]]));
const bootstrap = { accountId: 'test-account', room: 'main', member, roomState, messages: [], reactions: [], counts: {}, featureChannel: false };
// The page's apps come from the server (lib/chatApps.server.ts) in production; here the test page asks /test/apps.
await build({ stdin: { contents: `import React from 'react';import {createRoot} from 'react-dom/client';import PublicChat from './components/chat/PublicChat';import QuadChat from './components/chat/QuadChat';
  const q=new URLSearchParams(location.search);
  const apps=await (await fetch('/test/apps')).json();
  const props={accountId:'test-account',bootstrap:${JSON.stringify(bootstrap)},allowedRooms:${JSON.stringify(rooms)},serverSession:false,room:'main',fontVariableClass:'',appVersion:'test',apps,phoneList:q.has('list')};
  const Shell=location.pathname==='/chat/quad'?QuadChat:PublicChat;
  createRoot(document.getElementById('root')).render(<Shell {...props} popout={location.pathname!=='/chat'}/>);`, resolveDir: root, loader: 'tsx' },
  bundle: true, platform: 'browser', format: 'esm', target: 'es2022', jsx: 'automatic', outdir: dir, entryNames: 'bundle', alias: { '@': root }, loader: { '.module.css': 'local-css' }, define: { 'process.env.NODE_ENV': '"development"', 'process.env': '{}' },
  plugins: [{ name: 'test-platform', setup(b) {
    b.onResolve({ filter: /^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client)$/ }, (a) => ({ path: a.path, namespace: 'mock' }));
    b.onLoad({ filter: /.*/, namespace: 'mock' }, (a) => ({ loader: 'tsx', resolveDir: root, contents:
      a.path === 'next/dynamic' ? `import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={<p>Loading…</p>}><C {...props}/></React.Suspense>;}`
      : a.path === 'next/navigation' ? `export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;`
      : a.path.includes('supabase') ? `export function createClient(){const channel={on(){return this},subscribe(cb){cb?.('SUBSCRIBED');return this},track:async()=>{},presenceState:()=>({})};return {channel:()=>channel,removeChannel:()=>{},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}`
      : `import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,prefetch,...props}){return React.createElement(${a.path === 'next/link' ? "'a'" : "'img'"},props,children);}` }));
  } }] });

const activity = { mentions: [], dms: [], mentionCount: 0, dmCount: 0, mentionThrough: 0, dmThrough: 0, roomCounts: {}, roomThrough: {}, roomMessageCounts: {}, roomMessageThrough: {} };
async function read(path) {
  const u = new URL(path, 'http://localhost'); const room = u.searchParams.get('room') || 'main';
  if (u.pathname === '/api/chat/quad-options') return { accountId: 'test-account', rooms, conversations: [], gainersTable: true, apps: await appsNow() };
  if (u.pathname === '/api/chat/app-version') return { version: 'test' };
  if (u.pathname === '/api/chat/history') return { messages: messages[room] || [], reactions: [], hasMore: false };
  if (u.pathname === '/api/chat/thread-counts') return { counts: {} };
  if (u.pathname === '/api/chat/opening') return { messageId: null, readThrough: 0 };
  if (u.pathname === '/api/chat/inbox') return { conversations: [], summaries: [] };
  if (u.pathname === '/api/chat/activity') return activity;
  if (u.pathname === '/api/chat') return roomState;
  if (u.pathname === '/api/chat/pins') return { pins: [] };
  if (u.pathname === '/api/chat/pages') return { pages: [], canManage: false, suggestions: [], waiting: [] };
  if (u.pathname === '/api/chat/members') return { members: [] };
  if (u.pathname === '/api/chat/news/feed') return { gainers: [], items: [], partial: false };
  if (u.pathname === '/api/chat/gainers/table') return { day: '2026-11-19', rows: [] };
  return {};
}
// The site's IBM Plex Mono, as app/layout.tsx loads it (the desk's numbers use it).
const PLEX = [400, 500, 600].map((w) => `@font-face{font-family:"IBM Plex Mono";font-weight:${w};font-style:normal;src:url(/fonts/IBMPlexMono-${w}-latin.woff2) format("woff2")}`).join('');
// Set by the stale check: the desk's data is this much older than the route says.
let staleBy = 0;
let connectedDeskOverride = null;
let gainersTableOverride = null;
let gainersReads = 0;
let deskLocateMock = false;
let mockCancelAll = false;
const deskTradeZeroRequests = [];
const deskReads = [];
// Everything the page asked TradeZero to DO (the routes list, Your locates and an offer's status are reads).
const deskActions = () => deskTradeZeroRequests.filter((r) => r.method !== 'GET' && !/\/locates\/(inventory|offers)$/.test(r.path)).map((r) => r.path.split('/').pop());
const body = async (req) => { const chunks = []; for await (const c of req) chunks.push(c); return Buffer.concat(chunks); };
const server = createServer(async (req, res) => {
  const send = (data, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(data)); };
  const url = new URL(req.url, 'http://x');
  if (['/chat', '/chat/quad'].includes(url.pathname)) { res.setHeader('Content-Type', 'text/html'); return res.end(`<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}${PLEX}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script type="module" src="/bundle.js"></script>`); }
  if (['/bundle.js', '/bundle.css'].includes(url.pathname)) { res.setHeader('Content-Type', url.pathname.endsWith('css') ? 'text/css' : 'text/javascript'); return res.end(await readFile(join(dir, url.pathname.slice(1)))); }
  if (url.pathname.startsWith('/fonts/') && /^\/fonts\/IBMPlexMono-\d00-latin\.woff2$/.test(url.pathname)) { res.setHeader('Content-Type', 'font/woff2'); return res.end(await readFile(join(root, 'lib/fonts/ibm-plex-mono', url.pathname.slice(7)))); }
  if (url.pathname === '/chat-sw.js') { res.setHeader('Content-Type', 'text/javascript'); return res.end(''); }
  if (url.pathname === '/test/apps') return send(await appsNow());
  if (url.pathname === '/api/chat/gainers/table') {
    gainersReads += 1;
    if (gainersTableOverride) {
      return send(gainersTableOverride.body, gainersTableOverride.status ?? 200);
    }
    return send(await read(req.url));
  }
  if (url.pathname.startsWith('/api/trading-desk/tradezero/')) {
    deskTradeZeroRequests.push({ path: url.pathname, method: req.method });
    if (mockCancelAll && req.method === 'POST' && url.pathname === '/api/trading-desk/tradezero/orders/cancel-all') {
      return send({ ok: true, message: 'Cancel request submitted.' });
    }
    if (url.pathname === '/api/trading-desk/tradezero/routes') {
      return send({
        ok: true,
        routes: [{ routeName: 'SMART', orderTypes: ['Market', 'Limit'], securityTypes: ['Stock'], timesInForce: ['Day', 'Day_Plus'] }],
      });
    }
    if (url.pathname === '/api/trading-desk/tradezero/locates/inventory') {
      return send({ ok: true, inventory: [], totalLocateCosts: null });
    }
    if (deskLocateMock && req.method === 'POST' && url.pathname.startsWith('/api/trading-desk/tradezero/locates/')) {
      const sent = JSON.parse((await body(req)).toString() || '{}');
      const offer = (status, rawStatus) => ({ id: 'rbl-desk9', kind: 'Locate', rawLocateType: 2, status, rawStatus, pricePerShare: 0.02, totalCost: 6, quantity: 300, text: null });
      if (url.pathname.endsWith('/quote')) return send({ ok: true, kind: 'quoted', quoteReqId: 'rbl-desk9', symbol: sent.symbol, quantity: sent.quantity });
      if (url.pathname.endsWith('/offers')) return send({ ok: true, quoteReqId: 'rbl-desk9', symbol: 'NEWT', quantity: 300, state: 'offered', keepPolling: false, hasPendingSibling: false, offers: [offer('offered', 65)] });
      if (url.pathname.endsWith('/accept')) return send({ ok: true, status: 'accepted', quoteReqId: 'rbl-desk9', acceptId: 'rbl-desk9', offer: offer('filled', 50) });
    }
    return send({ ok: false, error: 'unexpected_trade_request' }, 500);
  }
  // The Trading Desk route, called as Next would call it.
  if (url.pathname === '/api/chat/trading-desk') {
    if (connectedDeskOverride) {
      deskReads.push(200);
      return send(connectedDeskOverride);
    }
    const response = await server_.desk[req.method]?.(new Request(base + req.url, { method: req.method }));
    if (!response) { res.writeHead(405); return res.end(); }
    deskReads.push(response.status);
    const text = await response.text();
    if (response.status === 200 && staleBy) {
      const data = JSON.parse(text); data.desk.updatedAt = new Date(Date.parse(data.desk.updatedAt) - staleBy).toISOString();
      return send(data);
    }
    res.writeHead(response.status, { 'Content-Type': 'application/json' }); return res.end(text);
  }
  if (url.pathname === '/api/chat/card-layout') return send({ layout: null, saved: false });
  if (req.method !== 'POST') return send(await read(req.url));
  const sent = JSON.parse((await body(req)).toString() || '{}');
  if (req.url === '/api/chat/updates') return send({ results: await Promise.all(sent.paths.map(async (path) => ({ path, status: 200, data: await read(path) }))) });
  if (req.url === '/api/chat/message-reactions') return send({ messages: {} });
  return send({});
});
await new Promise((r) => server.listen(0, '127.0.0.1', r)); const base = `http://127.0.0.1:${server.address().port}`;

const pause = (ms) => new Promise((r) => setTimeout(r, ms));
const noSideScroll = (p) => p.evaluate(() => document.documentElement.scrollWidth <= innerWidth);
const DESK = '[data-trading-desk][data-desk-state="ready"]';
const ROW = 'a[data-chat-app="trading-desk"]';
// #663: this page has no open-start switch, so Apps starts folded (it opens by itself only while one of its
// apps is the page on screen). Open it the way a member does, so its rows can be read.
const APPS_FOLD = '[data-sidebar-fold="apps"]';
const openApps = (p) => p.evaluate((sel) => document.querySelector(`${sel}[aria-expanded="false"]`)?.click(), APPS_FOLD);
const THEME_KEY = 'longboard-public-chat-theme-v1';
const openDesk = async (p, theme) => {
  await p.evaluate((k, t) => localStorage.setItem(k, t), THEME_KEY, theme);
  await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector(DESK, { timeout: 15000 });
  await p.evaluate(() => document.fonts.ready); await pause(250);
};
let browser;
try {
  browser = await puppeteer.launch({ executablePath: process.env.CHROMIUM_PATH || '/usr/bin/chromium', args: ['--no-sandbox'] });
  const p = await browser.newPage(), errors = [];
  p.on('pageerror', (e) => { errors.push(e.message); console.log('pageerror:', e.message); });
  p.on('console', (m) => { if (m.type() === 'error' && !/Failed to load resource/.test(m.text())) console.log('console:', m.text()); });
  await p.setViewport({ width: 1440, height: 900 });
  await p.goto(base + '/chat'); await p.evaluate((k) => localStorage.setItem(k, 'dark'), THEME_KEY);

  // 1. Rob: Trading Desk sits in the Apps section and opens the desk.
  await p.goto(base + '/chat'); await p.waitForSelector(APPS_FOLD);
  assert.equal(await p.$eval(APPS_FOLD, (e) => e.getAttribute('aria-expanded')), 'false', 'Apps starts folded');
  assert.equal(await p.$(ROW), null, 'no app rows while Apps is folded');
  await openApps(p); await p.waitForSelector(ROW);
  assert.deepEqual(await p.$$eval('a[data-chat-app]', (a) => a.map((e) => e.dataset.chatApp)), ['reader', 'trading-desk', 'tasks', 'live-chart', 'balloons', 'superstar', 'free-willy', 'project-5k', 'big-trades'], 'Apps: the Reader, then the Trading Desk (then Tasks, the owner\'s alone, and the Live Chart; #528: then Gainer Balloons; the Crossword is inside Games, a link row of its own kind)');
  assert.match(await p.$eval(ROW, (a) => a.textContent), /Trading Desk/);
  if (shots) {
    await p.setViewport({ width: 1440, height: 1000 });
    await pause(300);
    const nav = await p.$eval('[data-sidebar-group="apps"]', (h) => { const n = h.closest('nav') ?? h.parentElement; const r = n.getBoundingClientRect(); const a = h.getBoundingClientRect(); return { x: r.left, width: r.width, top: Math.max(0, a.top - 220), bottom: Math.min(innerHeight, a.bottom + 140) }; });
    await p.screenshot({ path: join(shots, 'sidebar-apps.png'), clip: { x: nav.x, y: nav.top, width: nav.width, height: nav.bottom - nav.top } });
    await p.setViewport({ width: 1440, height: 900 });
  }
  await p.click(ROW); await p.waitForSelector(DESK);
  assert.equal(await p.$eval(ROW, (a) => a.getAttribute('aria-current')), 'page');
  assert.match(p.url(), /[?&]page=trading-desk/, 'its address is /chat?page=trading-desk');

  // 2. What the desk shows.
  assert.equal(await p.$eval('[data-desk-sample]', (e) => e.textContent.trim()), 'Sample data');
  assert.equal(await p.$eval('[data-desk-automation]', (e) => e.textContent.trim()), 'Automated · Running');
  assert.equal(await p.$eval('[data-desk-automation]', (e) => e.tagName), 'SPAN', 'the automation pill only reports');
  assert.equal(await p.$eval('[data-desk-strip-link]', (a) => a.getAttribute('href')), '/chat/desk-strip', 'Rob has the link to his desk strip');
  assert.match(await p.$eval('[data-desk-updated]', (e) => e.textContent), /^Updated \ds ago from home computer$/);
  assert.equal(await p.$('[data-desk-stale]'), null, 'fresh data is not stale');
  assert.deepEqual(await p.$$eval('[data-desk-section]', (s) => s.map((e) => e.dataset.deskSection)), ['account', 'positions', 'orders', 'done-orders', 'activity']);
  const strip = await p.$eval('[data-desk-section="account"]', (s) => s.innerText);
  for (const label of [/Day P&L/i, /Realized/, /Unrealized/, /Open P&L/i, /Equity/i, /Buying power/i, /Exposure/i, /Long/, /Short/]) assert.match(strip, label, `the strip has ${label}`);
  const hero = await p.$eval('[data-desk-section="account"] > div:first-child', (h) => ({ first: h.textContent.startsWith('Day P&L'), size: parseFloat(getComputedStyle(h.querySelector('[data-tone]')).fontSize) }));
  assert.ok(hero.first && hero.size >= 34, `the day P&L comes first and biggest (${hero.size}px)`);
  assert.equal(await p.$$eval('[data-desk-position]', (r) => r.length), 6, 'six positions');
  assert.match(await p.$eval('[data-desk-totals]', (r) => r.textContent), /Total.*6 positions/);
  assert.deepEqual([...new Set(await p.$$eval('[data-desk-order]', (r) => r.map((e) => e.dataset.deskOrder)))].sort(), ['Limit', 'Market', 'Range', 'Stop', 'Stop Limit']);
  assert.equal(await p.$eval('[data-desk-order="Range"] [data-desk-price]', (e) => e.textContent), '1.98 – 2.70', 'a range shows low – high');
  const tifs = await p.$$eval('[data-desk-order] td:nth-child(4)', (c) => c.map((e) => e.textContent));
  for (const tif of ['Day', 'Day+', 'GTC', 'GTC+']) assert.ok(tifs.includes(tif), `has ${tif}`);
  const times = await p.$$eval('[data-desk-activity] time', (t) => t.map((e) => Date.parse(e.dateTime)));
  assert.equal(times.length, 10, 'ten activity lines');
  assert.deepEqual(times, [...times].sort((a, b) => b - a), 'newest first');
  assert.equal(await p.$$eval('[data-trading-desk] button, [data-trading-desk] input, [data-trading-desk] select, [data-trading-desk] form', (b) => b.length), 0, 'nothing in the desk can trade, cancel or close');
  const sticky = await p.$$eval('[data-desk-section] thead th', (t) => t.every((e) => getComputedStyle(e).position === 'sticky'));
  assert.ok(sticky, 'table headings stick');
  const numbers = await p.$eval('[data-desk-position] td:nth-child(3)', (c) => ({ align: getComputedStyle(c).textAlign, figures: getComputedStyle(c).fontVariantNumeric }));
  assert.deepEqual(numbers, { align: 'right', figures: 'tabular-nums' }, 'numbers are right aligned with tabular figures');
  assert.match(await p.$eval('[data-desk-position] td:nth-child(3)', (c) => getComputedStyle(c).fontFamily), /^"IBM Plex Mono"/, 'numbers are monospace');
  assert.ok(await noSideScroll(p));

  // 3. Every look: gains and losses use the look's own colours. Screenshots at 2560x1440.
  const colours = async () => p.evaluate(() => {
    const page = document.querySelector('[data-theme]');
    const probe = (v) => { const s = document.createElement('span'); s.style.color = `var(${v})`; page.appendChild(s); const c = getComputedStyle(s).color; s.remove(); return c; };
    return { theme: page.dataset.theme, up: getComputedStyle(document.querySelector('td [data-tone="up"]')).color, down: getComputedStyle(document.querySelector('td [data-tone="down"]')).color, success: probe('--chat-success'), error: probe('--chat-error') };
  });
  for (const [theme, shot] of [['dark', 'desk-desktop-dark.png'], ['light', 'desk-desktop-light.png'], ['paper-terminal', 'desk-desktop-paper.png'], ['terminal', 'desk-desktop-terminal.png'], ['blade-runner', null]]) {
    await p.setViewport({ width: 2560, height: 1440 });
    await openDesk(p, theme);
    const c = await colours();
    assert.equal(c.theme, theme);
    assert.equal(c.up, c.success, `${theme}: gains use the look's gain colour`);
    assert.equal(c.down, c.error, `${theme}: losses use the look's loss colour`);
    assert.notEqual(c.up, c.down);
    assert.ok(await noSideScroll(p), `${theme}: no sideways scroll`);
    // A computer: the activity is a column beside the tables.
    const side = await p.evaluate(() => { const t = document.querySelector('[data-desk-section="positions"]').getBoundingClientRect(), a = document.querySelector('[data-desk-section="activity"]').getBoundingClientRect(); return a.left > t.right && a.width < t.width; });
    assert.ok(side, `${theme}: activity is a narrower column beside the tables`);
    if (shots && shot) await p.screenshot({ path: join(shots, shot) });
  }

  // 4. Stale: data over 30 seconds old turns amber, with a note.
  staleBy = 125_000;
  await p.setViewport({ width: 2560, height: 1440 });
  await openDesk(p, 'dark');
  await p.waitForSelector('[data-desk-stale]');
  assert.match(await p.$eval('[data-desk-updated]', (e) => e.textContent), /Updated 2 min ago from home computer/);
  assert.match(await p.$eval('[data-desk-stale-note]', (e) => e.textContent), /out of date/);
  const amber = await p.evaluate(() => { const page = document.querySelector('[data-theme]'); const s = document.createElement('span'); s.style.color = 'var(--chat-draft)'; page.appendChild(s); const c = getComputedStyle(s).color; s.remove(); return { want: c, got: getComputedStyle(document.querySelector('[data-desk-updated]')).color }; });
  assert.equal(amber.got, amber.want, 'the time turns the look\'s amber');
  if (shots) await p.screenshot({ path: join(shots, 'desk-stale.png') });
  staleBy = 0;

  // 4b. #469: a real snapshot from the home computer (a paper account; TradeZero left out order types,
  // times in force, placed times and per-position day P&L).
  globalThis.__deskTest.snapshot = () => ({
    sample: false,
    account: { accountStatus: 'Active', accountType: 'Paper', availableCash: 5000, buyingPower: 20000, equity: 10000, leverage: 2, overnightBp: null, totalLocateCosts: null, sharesTraded: 300 },
    positions: [{ positionId: 'ZQXA', symbol: 'ZQXA', shares: 300, side: 'Long', priceAvg: 2 }],
    pnl: { accountValue: 10060, exposure: 660, dayPnl: 60, dayUnrealized: 60, totalUnrealized: 60, pnl: [{ positionId: 'ZQXA', unrealizedPnL: 60, exposure: 660, dayPnl: null }] },
    orders: [{ clientOrderId: 'o-1', symbol: 'ZQXA', side: 'Sell', orderQuantity: 300, orderStatus: 'New', limitPrice: 2.5, leavesQuantity: 300, priceAvg: 0, route: 'SMART', orderType: null, timeInForce: null, stopPrice: null, rangeLowPrice: null, rangeHighPrice: null, createdDate: null }],
    bridge: { updatedAt: new Date().toISOString(), source: 'home computer', automation: 'off', positions: {}, activity: [], feed: { state: 'error', stream: 'off', pollEveryMs: 5000, errors: ['TradeZero said slow down (429)'] } },
  });
  await openDesk(p, 'dark');
  assert.equal(await p.$('[data-desk-sample]'), null, 'real data: no Sample data badge');
  assert.equal(await p.$eval('[data-desk-account-type]', (e) => e.textContent.trim()), 'Paper', 'real data: the Paper badge');
  assert.equal(await p.$eval('[data-desk-automation]', (e) => e.textContent.trim()), 'Automated · Off');
  assert.equal(await p.$$eval('[data-desk-position]', (r) => r.length), 1);
  assert.equal(await p.$eval('[data-desk-position] td:nth-child(8)', (c) => c.textContent.trim()), '—', 'no day P&L for the position: —');
  const orderCells = await p.$eval('[data-desk-order]', (r) => [...r.querySelectorAll('td')].map((c) => c.textContent.trim()));
  assert.equal(orderCells[1], '—', 'no order type: —');
  assert.equal(orderCells[2], '—', 'no time in force: —');
  assert.equal(orderCells[8], '—', 'no placed time: —');
  assert.equal(await p.$eval('[data-desk-order] [data-desk-price]', (e) => e.textContent), '2.50', 'the limit price still shows');
  assert.match(await p.$eval('[data-desk-feed-error]', (e) => e.textContent), /Reading TradeZero: TradeZero said slow down \(429\)/);
  assert.equal(await p.$('[data-desk-stale]'), null, 'fresh real data is not stale');
  assert.ok(await noSideScroll(p));
  if (shots) await p.screenshot({ path: join(shots, 'desk-real-paper.png') });
  globalThis.__deskTest.snapshot = null;

  // 5. A phone, 390 wide: 2-column strip, tables scroll inside their frames with the symbol pinned.
  await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
  await openDesk(p, 'dark');
  assert.ok(await noSideScroll(p), 'phone: no sideways page scroll');
  const phone = await p.evaluate(() => {
    const s = document.querySelector('[data-desk-section="account"]');
    const frame = document.querySelector('[data-desk-section="orders"] [tabindex]');
    return { columns: getComputedStyle(s).gridTemplateColumns.split(' ').length, scrolls: frame.scrollWidth > frame.clientWidth, symbol: getComputedStyle(frame.querySelector('tbody th')).position, deskRight: document.querySelector('[data-trading-desk]').getBoundingClientRect().right };
  });
  assert.equal(phone.columns, 2, 'phone: the strip is two columns');
  assert.ok(phone.scrolls, 'phone: the orders table scrolls inside its frame');
  assert.equal(phone.symbol, 'sticky', 'phone: the symbol stays pinned');
  assert.ok(phone.deskRight <= 391, 'phone: the desk fits the screen');
  if (shots) await p.screenshot({ path: join(shots, 'desk-phone-top.png') });
  await p.$eval('[data-desk-section="orders"]', (s) => s.scrollIntoView({ block: 'start' }));
  // Scrolled a little sideways, so the pinned symbol shows.
  await p.$eval('[data-desk-section="orders"] [tabindex]', (f) => { f.scrollLeft = 120; });
  await pause(250);
  const pinned = await p.$eval('[data-desk-section="orders"] [tabindex]', (f) => Math.round(f.querySelector('tbody th').getBoundingClientRect().left - f.getBoundingClientRect().left));
  assert.ok(pinned <= 2, `phone: the symbol stays at the left edge while the table scrolls (${pinned})`);
  assert.ok(await noSideScroll(p), 'phone: still no sideways page scroll');
  if (shots) await p.screenshot({ path: join(shots, 'desk-phone-orders.png') });
  await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });

  // 6. On a Quad pane.
  const pane = (i) => `section[aria-label^="Pane ${i}:"]`;
  await p.goto(base + '/chat/quad'); await p.waitForSelector(`${pane(2)} select`);
  assert.deepEqual(await p.$$eval(`${pane(2)} select optgroup[label="Apps"] option`, (o) => o.map((e) => e.value)), ['app:reader', 'app:trading-desk', 'app:tasks', 'app:live-chart', 'app:balloons', 'app:superstar', 'app:crossword', 'app:calendar', 'app:free-willy', 'app:project-5k', 'app:big-trades'], 'Trading Desk is a pane choice for Rob');
  await p.select(`${pane(2)} select`, 'app:trading-desk');
  await p.waitForSelector(`${pane(2)} ${DESK}`);
  const inPane = await p.$eval(pane(2), (s) => { const a = s.getBoundingClientRect(), b = s.querySelector('[data-trading-desk]').getBoundingClientRect(); return b.left >= a.left - 1 && b.right <= a.right + 1; });
  assert.ok(inPane, 'the desk stays inside its pane');
  assert.ok(await noSideScroll(p));

  // 7a. #617 Another admin: the desk is theirs to open too, but never with Rob's own data. With no
  // TradeZero connection of their own they get sample data, not the home computer's snapshot.
  {
    globalThis.__deskTest.auth = OTHER_ADMIN;
    const apps = await appsNow();
    assert.ok(apps.includes('trading-desk'), 'another admin: the server offers the Trading Desk');
    const response = await fetch(`${base}/api/chat/trading-desk`);
    assert.equal(response.status, 200, 'another admin: the route answers');
    const body = await response.json();
    assert.equal(body.desk.sample, false, "another admin: never the sample book");
    assert.deepEqual([body.desk.positions, body.desk.orders, body.desk.activity, body.desk.account.equity], [[], [], [], null], "another admin: an empty desk, never Rob's snapshot");
    assert.equal(body.tradezero?.source, 'none', "another admin: not the home computer's feed");
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector(DESK);
    assert.ok(await p.$('[data-desk-empty]'), 'another admin with no connection: an empty desk');
    assert.equal(await p.$('[data-desk-sample]'), null, 'another admin: no Sample data');
    assert.equal(await p.$$eval('[data-desk-section]', (s) => s.length), 0, 'another admin: no account strip, tables or activity');
    assert.equal(body.owner, false, 'another admin is not told they are the owner');
    assert.equal(await p.$('[data-desk-strip-link]'), null, "another admin: no link to Rob's desk strip (it would not open for them)");
    assert.equal(await p.$('[data-desk-automation]'), null, "another admin: no pill for Rob's home-computer bot");
  }

  // 7b. With the default setting, everyone else: no Trading Desk row, nothing opens at its address, the route says 404.
  for (const [who, auth] of [['a member', MEMBER], ['a bot', BOT]]) {
    globalThis.__deskTest.auth = auth;
    const apps = await appsNow();
    assert.ok(!apps.includes('trading-desk'), `${who}: the server gives no Trading Desk`);
    const reads = deskReads.length;
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector('nav'); await pause(600); await openApps(p); await pause(200); // Apps open, so a missing row means no row
    assert.equal(await p.$(ROW), null, `${who}: no Trading Desk row`);
    assert.equal(await p.$('[data-trading-desk]'), null, `${who}: nothing opens at its address`);
    assert.equal(deskReads.length, reads, `${who}: the page doesn't even ask for it`);
    const response = await fetch(`${base}/api/chat/trading-desk`);
    assert.equal(response.status, 404, `${who}: the route refuses`);
    assert.deepEqual(await response.json(), { error: 'not_found' });
  }
  globalThis.__deskTest.auth = MEMBER;
  await p.goto(base + '/chat/quad'); await p.waitForSelector(`${pane(2)} select`);
  assert.deepEqual(await p.$$eval(`${pane(2)} select optgroup[label="Apps"] option`, (o) => o.map((e) => e.value)), ['app:reader', 'app:live-chart', 'app:balloons', 'app:superstar', 'app:crossword', 'app:calendar', 'app:free-willy', 'app:project-5k', 'app:big-trades'], 'a member has no Trading Desk pane');

  // 8. Rob 12-15: TRADING_DESK_AUDIENCE=members opens the desk to members, each on their own
  // TradeZero account. Rob 12-21: only Longboard, SS Mastermind, BSC Inner Circle and IC Short Sellers. The relay settings are made up (nothing is ever sent to them here: with no
  // connection the desk makes no relay call).
  process.env.TRADING_DESK_AUDIENCE = 'members';
  process.env.TRADEZERO_RELAY_URL = 'http://127.0.0.1:9/never-called';
  process.env.TRADEZERO_RELAY_SHARED_KEY = 'synthetic-relay-key-never-a-production-secret';
  try {
    globalThis.__deskTest.auth = MEMBER;
    assert.deepEqual(await appsNow(), ['reader', 'trading-desk', 'live-chart', 'balloons', 'superstar', 'crossword', 'calendar', 'free-willy', 'project-5k', 'big-trades'], 'members audience: the server offers a member the Trading Desk');
    await p.goto(base + '/chat'); await p.waitForSelector(APPS_FOLD); await openApps(p); await p.waitForSelector(ROW);
    assert.deepEqual(await p.$$eval('a[data-chat-app]', (a) => a.map((e) => e.dataset.chatApp)), ['reader', 'trading-desk', 'live-chart', 'balloons', 'superstar', 'free-willy', 'project-5k', 'big-trades'], 'members audience: Trading Desk sits under Apps for a member');
    assert.ok(await p.$eval(ROW, (a) => { const h = document.querySelector('[data-sidebar-group="apps"]'); return !!(h.compareDocumentPosition(a) & Node.DOCUMENT_POSITION_FOLLOWING); }), 'the row is in the Apps section');
    await p.click(ROW); await p.waitForSelector(DESK);
    assert.match(p.url(), /[?&]page=trading-desk/);
    // The first-run screen: the Connect card, in one plain sentence, on an EMPTY desk.
    const card = await p.$eval('[data-desk-tz-status="disconnected"]', (c) => ({ text: c.innerText, link: c.querySelector('[data-desk-tz-connect]').getAttribute('href'), button: c.querySelector('[data-desk-tz-connect]').textContent.trim() }));
    assert.match(card.text, /Connect your TradeZero account/);
    assert.match(card.text, /Sign in with your own TradeZero account, paper or real money\. Orders you place here go to that account, and the desk shows which one it is\./);
    assert.doesNotMatch(card.text, /admin|owner|Rob|\u2014/i, 'the Connect card says nothing admin-only and has no long dash');
    assert.equal(card.button, 'Connect TradeZero');
    assert.equal(card.link, '/api/trading-desk/tradezero/connect?env=paper');
    // F3: nothing made up is ever shown to a member. No sample badge, numbers, positions, orders,
    // bot rows or activity: only the heading and the Connect card.
    const NO_BOOK = async (who) => {
      assert.ok(await p.$('[data-desk-empty]'), `${who}: the desk is empty`);
      assert.equal(await p.$('[data-desk-sample]'), null, `${who}: no Sample data badge`);
      assert.equal(await p.$$eval('[data-desk-section], [data-desk-position], [data-desk-order], [data-desk-activity], [data-desk-totals], [data-desk-updated]', (e) => e.length), 0, `${who}: no account strip, positions, orders, activity or updated time`);
      const text = await p.$eval('[data-trading-desk]', (d) => d.innerText);
      assert.doesNotMatch(text, /\$|\d{2,}|Sample|Bot\b|Rob\b|Equity|P&L|Buying power|Automated|home computer|ZQX|\u2014/i, `${who}: no figures, no sample tickers, no bot, no long dash (${JSON.stringify(text)})`);
    };
    await NO_BOOK('a member who has not connected');
    // Desk speed-ups: with no order ticket there is nothing for a Gainers click to fill, so no list and no read.
    const readsOnEmptyDesk = gainersReads;
    await pause(400);
    assert.equal(await p.$('[data-desk-gainers]'), null, 'a member who has not connected sees no Gainers list');
    assert.equal(gainersReads, readsOnEmptyDesk, 'the empty desk reads no gainers');
    assert.equal(await p.$('[data-desk-strip-link]'), null, "a member: no link to Rob's desk strip");
    assert.equal(await p.$('[data-desk-automation]'), null, "a member: no pill for Rob's home-computer bot");
    assert.doesNotMatch(await p.$eval('[data-trading-desk]', (d) => d.innerText), /home computer/i, 'a member: nothing about the home computer');
    assert.equal(await p.$$eval('[data-trading-desk] button, [data-trading-desk] input, [data-trading-desk] select, [data-trading-desk] form', (b) => b.length), 0, 'a member who has not connected has nothing to trade with yet');
    const memberDesk = await (await fetch(`${base}/api/chat/trading-desk`)).json();
    assert.equal(memberDesk.owner, false);
    assert.equal(memberDesk.desk.sample, false, "a member: never the sample book");
    assert.deepEqual([memberDesk.desk.positions, memberDesk.desk.orders, memberDesk.desk.doneOrders, memberDesk.desk.activity, memberDesk.desk.account.equity, memberDesk.desk.account.buyingPower], [[], [], [], [], null, null], 'a member: the server sends an empty desk');
    assert.deepEqual({ configured: memberDesk.tradezero.configured, status: memberDesk.tradezero.status, source: memberDesk.tradezero.source }, { configured: true, status: 'disconnected', source: 'none' });
    assert.ok(await noSideScroll(p));
    if (shots) await p.screenshot({ path: join(shots, 'desk-member-connect.png') });
    // A connection that needs renewing: the Reconnect bar with its one line, and still an empty desk.
    globalThis.__deskTest.connection = { userId: MEMBER.user.id, env: 'paper', sealed: 'synthetic-sealed-blob', accessExpiresAt: null, accountId: 'TEST-ACCT-1', status: 'reconnect', generation: 'gen-test-1', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector('[data-desk-tz-status="reconnect"]');
    const renew = await p.$eval('[data-desk-tz-status="reconnect"]', (c) => ({ note: c.querySelector('[data-desk-tz-reconnect-note]').textContent.trim(), link: c.querySelector('[data-desk-tz-reconnect]').getAttribute('href'), disconnect: !!c.querySelector('[data-desk-tz-disconnect]') }));
    assert.equal(renew.note, 'Your TradeZero connection needs to be renewed. Nothing here is live until you reconnect.');
    assert.equal(renew.link, '/api/trading-desk/tradezero/connect?env=paper');
    assert.ok(renew.disconnect, 'a member can still disconnect');
    assert.ok(await p.$('[data-desk-empty]'), 'reconnect needed: the desk is empty');
    assert.equal(await p.$$eval('[data-desk-section], [data-desk-position], [data-desk-order], [data-desk-activity], [data-desk-sample]', (e) => e.length), 0, 'reconnect needed: no positions, orders, activity or sample');
    assert.doesNotMatch(await p.$eval('[data-trading-desk]', (d) => d.innerText), /\$|Sample|Bot\b|Rob\b|Equity|P&L|home computer/i, 'reconnect needed: no figures, nothing made up');
    const renewDesk = await (await fetch(`${base}/api/chat/trading-desk`)).json();
    assert.deepEqual([renewDesk.desk.sample, renewDesk.desk.positions, renewDesk.desk.orders, renewDesk.desk.activity, renewDesk.tradezero.status, renewDesk.tradezero.source], [false, [], [], [], 'reconnect', 'none']);
    if (shots) await p.screenshot({ path: join(shots, 'desk-member-reconnect.png') });
    globalThis.__deskTest.connection = null;
    // Its deep link opens it, and it is a Quad pane choice.
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector(DESK); await p.waitForSelector('[data-desk-tz-connect]');
    await p.goto(base + '/chat/quad'); await p.waitForSelector(`${pane(2)} select`);
    assert.deepEqual(await p.$$eval(`${pane(2)} select optgroup[label="Apps"] option`, (o) => o.map((e) => e.value)), ['app:reader', 'app:trading-desk', 'app:live-chart', 'app:balloons', 'app:superstar', 'app:crossword', 'app:calendar', 'app:free-willy', 'app:project-5k', 'app:big-trades'], 'members audience: Trading Desk is a pane choice for a member');
    // The pane's desk is the same empty desk with the Connect card.
    await p.select(`${pane(2)} select`, 'app:trading-desk');
    await p.waitForSelector(`${pane(2)} [data-desk-empty] [data-desk-tz-connect]`);
    assert.equal(await p.$$eval(`${pane(2)} [data-desk-section], ${pane(2)} [data-desk-sample], ${pane(2)} [data-desk-position]`, (e) => e.length), 0, 'a member\'s pane: no sample book either');
    // A phone: the Connect card fits.
    await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector('[data-desk-tz-connect]');
    assert.ok(await noSideScroll(p), 'phone: the Connect card causes no sideways scroll');
    if (shots) await p.screenshot({ path: join(shots, 'desk-member-connect-phone.png') });
    await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
    // Rob still has his own desk, with what is his alone.
    globalThis.__deskTest.auth = ROB;
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector(DESK);
    assert.ok(await p.$('[data-desk-strip-link]'), 'members audience: Rob keeps his desk strip link');
    assert.ok(await p.$('[data-desk-automation]'), 'members audience: Rob keeps his bot pill');
    assert.equal(await p.$eval('[data-desk-sample]', (e) => e.textContent.trim()), 'Sample data', 'members audience: Rob keeps his sample book');
    assert.equal(await p.$$eval('[data-desk-position]', (r) => r.length), 6, 'members audience: Rob keeps his six sample positions');
    assert.equal(await p.$$eval('[data-desk-activity]', (r) => r.length), 10, 'members audience: Rob keeps his activity');
    // Rob 12-21: a $1 club member without the Inner Circle has no row, no page and a 404, even with
    // an earlier connection still stored.
    globalThis.__deskTest.auth = CLUB_ONLY;
    globalThis.__deskTest.connection = { userId: CLUB_ONLY.user.id, env: 'paper', sealed: 'synthetic-sealed-blob', accessExpiresAt: null, accountId: 'TEST-ACCT-2', status: 'connected', generation: 'gen-test-2', createdAt: new Date().toISOString(), updatedAt: new Date().toISOString() };
    assert.ok(!(await appsNow()).includes('trading-desk'), 'members audience: the server gives a $1 club member no Trading Desk');
    const clubReads = deskReads.length;
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector('nav'); await pause(600); await openApps(p); await pause(200); // Apps open, so a missing row means no row
    assert.equal(await p.$(ROW), null, 'members audience: a $1 club member has no Trading Desk row');
    assert.equal(await p.$('[data-trading-desk]'), null, 'members audience: nothing opens at its address for a $1 club member');
    assert.equal(deskReads.length, clubReads, "members audience: a $1 club member's page doesn't even ask for it");
    const clubResponse = await fetch(`${base}/api/chat/trading-desk`);
    assert.equal(clubResponse.status, 404, 'members audience: the route refuses a $1 club member');
    assert.deepEqual(await clubResponse.json(), { error: 'not_found' });
    globalThis.__deskTest.connection = null;
    // The same member with the Inner Circle has it.
    globalThis.__deskTest.auth = INNER_CIRCLE;
    assert.ok((await appsNow()).includes('trading-desk'), 'members audience: the server offers a BSC Inner Circle member the Trading Desk');
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector(DESK); await p.waitForSelector('[data-desk-tz-connect]');
    assert.ok(await p.$(ROW), 'members audience: a BSC Inner Circle member has the Trading Desk row');
    assert.equal((await fetch(`${base}/api/chat/trading-desk`)).status, 200, 'members audience: the route answers a BSC Inner Circle member');
    // A bot is refused whatever the setting.
    globalThis.__deskTest.auth = BOT;
    assert.ok(!(await appsNow()).includes('trading-desk'), 'members audience: a bot still gets no Trading Desk');
    await p.goto(`${base}/chat?page=trading-desk`); await p.waitForSelector('nav'); await pause(600); await openApps(p); await pause(200); // Apps open, so a missing row means no row
    assert.equal(await p.$(ROW), null, 'members audience: a bot has no Trading Desk row');
    assert.equal(await p.$('[data-trading-desk]'), null);
    assert.equal((await fetch(`${base}/api/chat/trading-desk`)).status, 404, 'members audience: the route still refuses a bot');
  } finally {
    delete process.env.TRADING_DESK_AUDIENCE; delete process.env.TRADEZERO_RELAY_URL; delete process.env.TRADEZERO_RELAY_SHARED_KEY;
  }
  // Back on the default, the member is refused again.
  globalThis.__deskTest.auth = MEMBER;
  assert.ok(!(await appsNow()).includes('trading-desk'), 'default again: no Trading Desk for a member');
  assert.equal((await fetch(`${base}/api/chat/trading-desk`)).status, 404, 'default again: the route refuses a member');

  // 9. Desk Gainers list (click to fill both locate & order ticket symbol boxes, no quote/order sent,
  //    collapsed by default under 700px, hidden without error when member has no gainers access).
  {
    const makeConnectedLiveDesk = ({ canReadGainers, oldestMs = 600 }) => {
      const now = Date.now();
      const nowIso = new Date(now).toISOString();
      const at = (offset) => new Date(now - oldestMs + offset).toISOString();
      return {
        desk: {
          sample: false,
          accountType: 'Live',
          updatedAt: at(0),
          readAt: { account: at(0), positions: at(180), orders: at(360), pnl: at(550) },
          source: 'TradeZero',
          automation: 'off',
          staleAfterMs: 30000,
          feedErrors: [],
          account: {
            equity: 50000,
            buyingPower: 200000,
            dayPnl: 120,
            dayRealized: 120,
            dayUnrealized: 0,
            openPnl: 0,
            exposure: { gross: 0, long: 0, short: 0 },
          },
          positions: [],
          totals: { count: 0, openPnl: 0, openPnlPct: 0, dayPnl: 0, exposure: 0 },
          orders: [],
          doneOrders: [],
          activity: [],
        },
        serverNow: nowIso,
        owner: false,
        canReadGainers,
        tradezero: {
          configured: true,
          connected: true,
          status: 'connected',
          env: 'live',
          accountId: 'TZ-LIVE-9',
          generation: 'gen-live-9',
          accounts: [{ accountId: 'TZ-LIVE-9', accountType: 'Live', accountStatus: 'Active' }],
          source: 'tradezero',
          canLocate: true,
        },
        unconfirmedOrder: null,
      };
    };

    const gainerRows = [
      {
        sym: 'NEWT',
        lastAlertAt: '2026-12-15T14:25:00.000Z',
        alerts: 1,
        country: null,
        countryChecked: true,
        cashUsd: null,
        cashMonthsLeft: null,
        cashFlowPositive: false,
        cashChecked: true,
        instOwnPct: null,
        instOwnChecked: true,
        notFound: false,
        quote: { price: 0.4512, changePct: -12.34, volume: 450000 },
      },
      {
        sym: 'AEHL',
        lastAlertAt: '2026-12-15T14:35:00.000Z',
        alerts: 2,
        country: null,
        countryChecked: true,
        cashUsd: null,
        cashMonthsLeft: null,
        cashFlowPositive: false,
        cashChecked: true,
        instOwnPct: null,
        instOwnChecked: true,
        notFound: false,
        quote: { price: 2.5, changePct: 52.34, volume: 300000 },
      },
      {
        sym: 'GONE',
        lastAlertAt: '2026-12-15T14:10:00.000Z',
        alerts: 1,
        country: null,
        countryChecked: true,
        cashUsd: null,
        cashMonthsLeft: null,
        cashFlowPositive: false,
        cashChecked: true,
        instOwnPct: null,
        instOwnChecked: true,
        notFound: false,
        quote: null,
      },
    ];

    const DESK_GAINERS_STORAGE_KEY = 'longboard-desk-gainers-collapsed-v1';
    try {
      globalThis.__deskTest.auth = ROB;
      // Connected cold outage, independent partial results, and recovery on the same page.
      for (const phone of [false, true]) {
        await p.setViewport(phone
          ? { width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true }
          : { width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
        connectedDeskOverride = makeConnectedLiveDesk({ canReadGainers: false });
        const { desk, serverNow } = connectedDeskOverride;
        desk.readAt = { account: null, pnl: null, positions: null, orders: null };
        desk.updatedAt = null;
        desk.feedErrors = ["TradeZero isn't answering right now"];
        Object.assign(desk.account, { dayPnl: null, dayRealized: null, dayUnrealized: null, openPnl: null, equity: null, buyingPower: null });
        await p.goto(`${base}/chat?page=trading-desk`, { waitUntil: 'domcontentloaded' });
        await p.waitForSelector('[data-desk-unavailable="orders"]');
        for (const section of ['positions', 'orders']) {
          const panel = `[data-desk-unavailable="${section}"]`;
          assert.equal(await p.$eval(panel + ' p', (e) => e.textContent.trim()),
            `TradeZero isn't answering. Your ${section} can't be shown right now. Check them in TradeZero.`);
          assert.doesNotMatch(await p.$eval(panel, (e) => e.textContent), /0/);
          assert.equal(await p.$(panel + ' table'), null);
        }
        assert.equal(await p.$('[data-desk-updated], [data-desk-totals], [data-desk-section="done-orders"]'), null);
        assert.doesNotMatch(await p.$eval('[data-desk-section="account"]', (e) => e.textContent), /0 positions|\$/);
        assert.equal((await p.$$('[data-desk-section="account"] [data-desk-missing]')).length, 7);
        assert.ok(await noSideScroll(p), 'outage messages fit the screen');
        const poll = () => p.evaluate(() => document.dispatchEvent(new Event('visibilitychange')));
        desk.updatedAt = serverNow;
        desk.readAt.positions = serverNow;
        await poll();
        await p.waitForSelector('[data-desk-totals]');
        assert.ok(await p.$('[data-desk-unavailable="orders"]'));
        desk.readAt.positions = null;
        desk.readAt.orders = serverNow;
        await poll();
        await p.waitForSelector('[data-desk-section="done-orders"]');
        assert.ok(await p.$('[data-desk-unavailable="positions"]'));
        assert.equal(await p.$('[data-desk-totals]'), null);
        connectedDeskOverride = makeConnectedLiveDesk({ canReadGainers: false });
        await poll();
        await p.waitForSelector('[data-desk-totals]');
        assert.ok(await p.$('[data-desk-updated]'));
        assert.equal(await p.$('[data-desk-unavailable], [data-desk-feed-error]'), null);
        const healthyLayout = () => p.evaluate(async () => {
          await document.fonts.ready;
          const account = document.querySelector('[data-desk-section="account"]');
          return {
            labels: document.querySelectorAll('[data-desk-updated]').length,
            inHeader: Boolean(document.querySelector('header [data-desk-updated]')),
            ticketTop: document.querySelector('[data-desk-section="ticket"]').getBoundingClientRect().top,
            flat: account.textContent.includes('Long $0') && account.textContent.includes('Short $0'),
          };
        });
        const before = await healthyLayout();
        assert.equal(before.labels, 1);
        assert.ok(before.inHeader && before.flat, 'healthy flat desk has one header age and the exposure split');
        // Cross a displayed second between responses. Wait for a changed figure to prove the poll rendered.
        connectedDeskOverride = makeConnectedLiveDesk({ canReadGainers: false, oldestMs: 1200 });
        connectedDeskOverride.desk.account.equity = 51000;
        await poll();
        await p.waitForFunction(() => document.querySelector('[data-desk-section="account"]').textContent.includes('51,000'));
        assert.deepEqual(await healthyLayout(), before, 'ordinary skew keeps one header age and the ticket in place');

        connectedDeskOverride.desk.orders = [{
          id: 'test-open', symbol: 'ABCD', side: 'Buy', type: 'Limit', tif: 'Day', qty: 10, filled: 0, remaining: 10,
          price: '1.50', route: 'SMART', status: 'Working', placedAt: serverNow, placedBy: 'You',
        }];
        await poll();
        await p.waitForSelector('[data-desk-cancel-all]');
        await p.click('[data-desk-cancel-all]');
        await p.waitForSelector('[data-desk-cancel-all-confirm]');
        connectedDeskOverride.desk.orders = [];
        connectedDeskOverride.desk.readAt.orders = null;
        await poll();
        await p.waitForSelector('[data-desk-unavailable="orders"]');
        assert.ok(await p.$('[data-desk-cancel-all-confirm]'), 'a bound confirmation survives the outage');
        mockCancelAll = true;
        try {
          await p.click('[data-desk-cancel-all-confirm]');
          await p.waitForFunction(() => document.querySelector('[data-desk-unavailable="orders"]')?.textContent.includes('Cancel request submitted.'));
          const message = await p.$eval('[data-desk-unavailable="orders"]', (el) => el.textContent);
          assert.ok(message.indexOf('Cancel request submitted.') < message.indexOf("Your orders can't be shown"));
        } finally {
          mockCancelAll = false;
        }
      }
      connectedDeskOverride = makeConnectedLiveDesk({ canReadGainers: true });
      gainersTableOverride = { status: 200, body: { day: '2026-12-15', rows: gainerRows } };
      deskTradeZeroRequests.length = 0;

      await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
      await p.evaluate((k) => localStorage.removeItem(k), DESK_GAINERS_STORAGE_KEY);
      const readsBeforeList = gainersReads;
      await p.goto(`${base}/chat?page=trading-desk`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-desk-gainers-row="AEHL"]', { timeout: 15000 });
      await p.waitForSelector('[data-ticket-symbol]', { timeout: 15000 });
      await p.waitForSelector('[data-locates-symbol]', { timeout: 15000 });
      await pause(600);
      assert.equal(gainersReads - readsBeforeList, 1, 'opening the desk makes one gainers read, not one per render');
      // A hidden tab stops reading; coming back reads once, at once.
      const setVisibility = (v) => p.evaluate((value) => { Object.defineProperty(document, 'visibilityState', { configurable: true, get: () => value }); document.dispatchEvent(new Event('visibilitychange')); }, v);
      await setVisibility('hidden');
      const readsHidden = gainersReads;
      await setVisibility('visible');
      { const end = Date.now() + 5000; while (gainersReads === readsHidden) { if (Date.now() > end) throw new Error('no gainers read when the tab came back'); await pause(25); } }
      await pause(300);
      assert.equal(gainersReads - readsHidden, 1, 'coming back to the tab reads once');
      // The toggle and every row are real buttons with a name a screen reader can say.
      const names = await p.$$eval('[data-desk-gainers] button', (bs) => bs.map((b) => ({ type: b.type, name: (b.getAttribute('aria-label') || b.textContent || '').trim(), tab: b.tabIndex })));
      assert.ok(names.length === 4 && names.every((n) => n.type === 'button' && n.name.length > 0 && n.tab === 0), `gainers buttons are reachable and named: ${JSON.stringify(names)}`);
      assert.match(await p.$eval('[data-desk-gainers-row="AEHL"]', (b) => b.getAttribute('aria-label')), /^Fill in AEHL, \S+ today, \S+$/);

      // Ordered newest alert first, real buttons >= 32px tall, no em dashes, no data-source notes.
      const gainerInfo = await p.$$eval('[data-desk-gainers-row]', (btns) =>
        btns.map((b) => ({
          sym: b.dataset.deskGainersRow,
          tag: b.tagName,
          height: b.getBoundingClientRect().height,
          text: b.textContent.trim(),
        })),
      );
      assert.deepEqual(gainerInfo.map((r) => r.sym), ['AEHL', 'NEWT', 'GONE'], 'desk gainers ordered newest first');
      assert.ok(gainerInfo.every((r) => r.tag === 'BUTTON' && r.height >= 32), `gainer rows are >= 32px buttons: ${JSON.stringify(gainerInfo)}`);
      const gainerPanelText = await p.$eval('[data-desk-gainers]', (el) => el.textContent || '');
      assert.ok(!gainerPanelText.includes('\u2014'), 'desk gainers has no em dashes');
      assert.doesNotMatch(gainerPanelText, /polygon|dilutiontracker|gainers room/i, 'desk gainers has no data-source note');

      // Set non-default shares on the ticket before clicking to prove click does NOT alter shares or side.
      await p.click('[data-ticket-shares]', { clickCount: 3 });
      await p.keyboard.press('Backspace');
      await p.type('[data-ticket-shares]', '250');

      // Click AEHL -> fills BOTH locate box and order ticket box, marks row selected, sends NO quote or order.
      await p.click('[data-desk-gainers-row="AEHL"]');
      await p.waitForFunction(
        () =>
          document.querySelector('[data-locates-symbol]')?.value === 'AEHL' &&
          document.querySelector('[data-ticket-symbol]')?.value === 'AEHL',
        { timeout: 5000 },
      );
      assert.equal(await p.$eval('[data-desk-gainers-row="AEHL"]', (b) => b.getAttribute('data-selected')), 'true', 'clicked row shows selected');
      assert.equal(await p.$eval('[data-desk-gainers-row="AEHL"]', (b) => b.getAttribute('aria-pressed')), 'true');
      assert.equal(await p.$eval('[data-ticket-shares]', (el) => el.value), '250', 'gainer click leaves ticket shares unchanged');
      assert.equal(await p.$eval('[data-action="buy"]', (el) => el.getAttribute('data-active')), 'true', 'gainer click leaves ticket side unchanged');
      assert.equal(await p.$eval('[data-locates-shares]', (el) => el.value), '100', 'gainer click leaves locate shares unchanged');
      assert.equal(
        deskTradeZeroRequests.filter((r) => r.path.includes('/locates/quote') || r.path.includes('/order')).length,
        0,
        'clicking a gainer sends no quote and no order request',
      );
      // Focus stays on the row that was clicked (never a ticket or locate button), so a key still
      // going down can only pick the same row again.
      assert.equal(await p.evaluate(() => document.activeElement?.getAttribute('data-desk-gainers-row')), 'AEHL', 'focus stays on the clicked gainers row');
      await p.keyboard.press('Enter');
      await p.keyboard.press('Space');
      await pause(250);
      assert.equal(await p.$('[data-ticket-review]'), null, 'Enter or Space after a gainers click opens no confirmation');
      assert.equal(await p.$('[data-locates-accept-confirm]'), null);
      assert.deepEqual(deskActions(), [], 'Enter or Space after a gainers click sends nothing at all');
      // By keyboard too: Enter on a focused row fills both boxes.
      await p.focus('[data-desk-gainers-row="GONE"]');
      await p.keyboard.press('Enter');
      await p.waitForFunction(() => document.querySelector('[data-locates-symbol]')?.value === 'GONE' && document.querySelector('[data-ticket-symbol]')?.value === 'GONE', { timeout: 5000 });
      await p.click('[data-desk-gainers-row="AEHL"]');
      await p.waitForFunction(() => document.querySelector('[data-ticket-symbol]')?.value === 'AEHL' && document.querySelector('[data-desk-gainers-row="GONE"]')?.getAttribute('aria-pressed') === 'false', { timeout: 5000 });
      assert.deepEqual(deskActions(), []);

      // While an order Review confirmation is open, clicking a gainer ONLY fills the locate box.
      await p.type('[data-ticket-limit]', '2.50');
      await p.click('[data-ticket-review-btn]');
      await p.waitForSelector('[data-ticket-review]');
      await p.click('[data-desk-gainers-row="NEWT"]');
      await p.waitForFunction(() => document.querySelector('[data-locates-symbol]')?.value === 'NEWT', { timeout: 5000 });
      assert.ok(await p.$('[data-ticket-review]'), 'open confirmation stays open when clicking a gainer');
      assert.match(
        await p.$eval('[data-ticket-review-sentence]', (el) => el.textContent),
        /Buy 250 AEHL/,
        'open confirmation keeps AEHL intact when clicking NEWT',
      );
      assert.equal(
        deskTradeZeroRequests.filter((r) => r.path.includes('/locates/quote') || r.path.includes('/order')).length,
        0,
        'still no quote or order request sent',
      );
      await p.click('[data-ticket-back]');
      await p.waitForSelector('[data-ticket-symbol]');
      // Back from the confirmation: the ticket is exactly what was reviewed, not what was clicked meanwhile.
      assert.deepEqual(
        await p.evaluate(() => ({ symbol: document.querySelector('[data-ticket-symbol]').value, shares: document.querySelector('[data-ticket-shares]').value, limit: document.querySelector('[data-ticket-limit]').value, buy: document.querySelector('[data-action="buy"]').getAttribute('aria-pressed') })),
        { symbol: 'AEHL', shares: '250', limit: '2.50', buy: 'true' },
        'a gainers click during a confirmation never reaches the ticket, even after Back',
      );

      // A locate accepted on the real desk page, with the list open: the ticket gets the symbol, 100
      // shares, Short, a blank price, and nothing is sent but the locate requests the member pressed.
      deskLocateMock = true;
      const acceptNewtLocate = async () => {
        await p.click('[data-locates-shares]', { clickCount: 3 });
        await p.keyboard.press('Backspace');
        await p.type('[data-locates-shares]', '300');
        await p.click('[data-locates-quote]');
        await p.waitForSelector('[data-locates-accept="rbl-desk9"]', { timeout: 10000 });
        const before = await p.$eval('[data-ticket-symbol]', (el) => el.value);
        await p.click('[data-locates-accept="rbl-desk9"]');
        await p.waitForSelector('[data-locates-accept-confirm="rbl-desk9"]');
        assert.equal(await p.$eval('[data-ticket-symbol]', (el) => el.value), before, 'a quote, an offer and pressing Accept fill nothing');
        await p.focus('[data-locates-accept-confirm="rbl-desk9"]');
        await p.keyboard.press('Enter');
        await p.waitForFunction(() => document.querySelector('[data-ticket-symbol]')?.value === 'NEWT' && document.querySelector('[data-action="short"]')?.getAttribute('aria-pressed') === 'true', { timeout: 10000 });
      };
      await acceptNewtLocate();
      assert.deepEqual(
        await p.evaluate(() => ({ shares: document.querySelector('[data-ticket-shares]').value, limit: document.querySelector('[data-ticket-limit]').value, active: [...document.querySelectorAll('[data-action][data-active]')].map((b) => b.dataset.action) })),
        { shares: '100', limit: '', active: ['short'] },
        'the accepted locate fills 100 shares, Short only, and a blank price',
      );
      assert.equal(await p.$eval('[data-ticket-locate-notice]', (el) => el.textContent.trim()), 'Filled in from your NEWT locate.');
      // Focus is on nothing in the ticket; Enter and Space, pressed again right away, start nothing.
      assert.equal(await p.evaluate(() => Boolean(document.activeElement?.closest('[data-desk-section="ticket"]'))), false, 'the fill does not move focus into the ticket');
      await p.keyboard.press('Enter');
      await p.keyboard.press('Space');
      await pause(250);
      assert.equal(await p.$('[data-ticket-review]'), null, 'Enter or Space after the fill opens no order confirmation');
      assert.equal(await p.$('[data-ticket-error]'), null, 'and does not even try to review');
      assert.deepEqual(deskActions(), ['quote', 'accept'], 'only the quote and the accept the member pressed were sent: no order, no second accept');
      // Review with no price typed is refused as it always is: the fill invents none.
      await p.click('[data-ticket-review-btn]');
      await p.waitForSelector('[data-ticket-error]');
      assert.equal(await p.$('[data-ticket-review]'), null, 'no confirmation opens without a price');
      assert.deepEqual(deskActions(), ['quote', 'accept']);

      // Both looks: the list sits beside the locates panel, its text is 4.5:1 on its own background,
      // and (with --shots) a picture of the list open with the ticket filled from a locate.
      for (const look of ['dark', 'light']) {
        await p.setViewport({ width: 1440, height: 1500, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
        await openDesk(p, look);
        await p.waitForSelector('[data-desk-gainers-row="NEWT"]', { timeout: 15000 });
        await p.waitForSelector('[data-locates-symbol]', { timeout: 15000 });
        assert.equal(await p.$eval('[data-theme]', (e) => e.dataset.theme), look);
        assert.equal(await p.$eval('[data-ticket-symbol]', (el) => el.value), '', `${look}: a reload does not fill the ticket again`);
        // The list sits directly above the locates panel and never squeezes its offers table.
        const placed = await p.evaluate(() => { const g = document.querySelector('[data-desk-gainers]').getBoundingClientRect(), l = document.querySelector('[data-desk-locates]').getBoundingClientRect(); return { above: g.bottom <= l.top + 1 && l.top - g.bottom < 40, sameWidth: Math.abs(g.width - l.width) < 2 }; });
        assert.deepEqual(placed, { above: true, sameWidth: true }, `${look}: the list sits right above the locates panel`);
        await p.click('[data-desk-gainers-row="NEWT"]');
        await p.waitForFunction(() => document.querySelector('[data-locates-symbol]')?.value === 'NEWT');
        await acceptNewtLocate();
        const ratios = await p.evaluate(() => {
          const canvas = document.createElement('canvas'); canvas.width = canvas.height = 1; const ctx = canvas.getContext('2d', { willReadFrequently: true });
          const rgba = (c) => { ctx.clearRect(0, 0, 1, 1); ctx.fillStyle = c; ctx.fillRect(0, 0, 1, 1); const d = ctx.getImageData(0, 0, 1, 1).data; return [d[0], d[1], d[2], d[3] / 255]; };
          const over = (top, under) => top.slice(0, 3).map((v, i) => v * top[3] + under[i] * (1 - top[3])).concat(1);
          const bgOf = (el) => { const layers = []; for (let n = el; n; n = n.parentElement) { const c = rgba(getComputedStyle(n).backgroundColor); if (c[3] > 0) { layers.push(c); if (c[3] === 1) break; } } let base = [255, 255, 255, 1]; for (const l of layers.reverse()) base = over(l, base); return base; };
          const lum = (c) => { const [r, g, b] = c.slice(0, 3).map((v) => { v /= 255; return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4; }); return 0.2126 * r + 0.7152 * g + 0.0722 * b; };
          const out = [];
          for (const el of document.querySelectorAll('[data-desk-gainers] h3, [data-desk-gainers-count], [data-desk-gainers-toggle] span, [data-desk-gainers-scroll] > div > span, [data-desk-gainers-row] > span, [data-ticket-locate-notice]')) {
            if (!el.textContent.trim()) continue;
            const bg = bgOf(el), fg = over(rgba(getComputedStyle(el).color), bg);
            const a = lum(fg), b = lum(bg);
            out.push({ text: el.textContent.trim(), selected: el.closest('[data-selected]') !== null, ratio: Math.round(((Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05)) * 100) / 100 });
          }
          return out;
        });
        assert.ok(ratios.length >= 15 && ratios.some((r) => r.selected), `${look}: measured the list's text, the selected row included (${ratios.length})`);
        console.log(`gainers list contrast, ${look}: lowest ${Math.min(...ratios.map((r) => r.ratio))} of ${ratios.length}`);
        assert.deepEqual(ratios.filter((r) => r.ratio < 4.5), [], `${look}: every text in the Gainers list is at least 4.5:1`);
        const offers = await p.$eval('[data-locates-offer="rbl-desk9"]', (row) => { let f = row.parentElement; while (f && f.scrollWidth <= f.clientWidth && f.tagName !== 'SECTION') f = f.parentElement; return { cut: f.tagName !== 'SECTION', text: row.textContent }; });
        assert.equal(offers.cut, false, `${look}: the offers table is not cut off beside or under the list`);
        if (shots) {
          await p.evaluate(() => document.activeElement?.blur());
          await pause(300);
          await p.screenshot({ path: join(shots, `desk-speed-desktop-${look}.png`) });
        }
      }
      // A very wide desk: the list is a narrow column beside the locates panel, whose table still fits.
      await p.setViewport({ width: 1900, height: 1200, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
      await openDesk(p, 'dark');
      await p.waitForSelector('[data-desk-gainers-row="NEWT"]', { timeout: 15000 });
      await p.waitForSelector('[data-locates-symbol]', { timeout: 15000 });
      await p.click('[data-desk-gainers-row="NEWT"]');
      await p.waitForFunction(() => document.querySelector('[data-locates-symbol]')?.value === 'NEWT');
      await acceptNewtLocate();
      const wide = await p.evaluate(() => { const g = document.querySelector('[data-desk-gainers]').getBoundingClientRect(), l = document.querySelector('[data-desk-locates]').getBoundingClientRect(); let f = document.querySelector('[data-locates-offer="rbl-desk9"]').parentElement; while (f && f.scrollWidth <= f.clientWidth && f.tagName !== 'SECTION') f = f.parentElement; return { beside: g.right <= l.left && g.width < l.width / 2, cut: f.tagName !== 'SECTION' }; });
      assert.deepEqual(wide, { beside: true, cut: false }, 'wide desk: list beside the locates panel, offers table whole');
      if (shots) { await p.evaluate(() => document.activeElement?.blur()); await pause(300); await p.screenshot({ path: join(shots, 'desk-speed-desktop-wide-dark.png') }); }
      await p.evaluate((k, t) => localStorage.setItem(k, t), THEME_KEY, 'dark');
      deskLocateMock = false;

      // Phone width (< 700px): collapsed by default, ticket buttons stay on screen, expanding gives >= 44px touch buttons.
      await p.setViewport({ width: 390, height: 844, deviceScaleFactor: 2, isMobile: true, hasTouch: true });
      await p.evaluate((k) => localStorage.removeItem(k), DESK_GAINERS_STORAGE_KEY);
      await p.goto(`${base}/chat?page=trading-desk`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-desk-gainers][data-collapsed="true"]', { timeout: 15000 });
      await p.waitForSelector('[data-ticket-review-btn]', { timeout: 15000 });
      assert.equal(await p.$eval('[data-desk-gainers-toggle]', (b) => b.getAttribute('aria-expanded')), 'false', 'phone: gainers collapsed by default');
      assert.equal(await p.$('[data-desk-gainers-body]'), null, 'phone: gainers body hidden when collapsed');
      const phonePos = await p.evaluate(() => ({
        reviewBottom: document.querySelector('[data-ticket-review-btn]').getBoundingClientRect().bottom,
        gainersTop: document.querySelector('[data-desk-gainers]').getBoundingClientRect().top,
      }));
      assert.ok(phonePos.reviewBottom <= phonePos.gainersTop + 2, 'phone: gainers does not push the ticket buttons off screen');
      assert.ok(await noSideScroll(p), 'phone: no sideways scroll with collapsed gainers');
      await p.click('[data-desk-gainers-toggle]');
      await p.waitForSelector('[data-desk-gainers-row="AEHL"]', { timeout: 5000 });
      const phoneBtnHeight = await p.$eval('[data-desk-gainers-row="AEHL"]', (b) => b.getBoundingClientRect().height);
      assert.ok(phoneBtnHeight >= 44, `phone touch target >= 44px (got ${phoneBtnHeight})`);
      if (shots) {
        await p.evaluate(() => window.scrollTo(0, 0));
        await p.click('[data-desk-gainers-toggle]');
        await p.waitForSelector('[data-desk-gainers][data-collapsed="true"]');
        await p.evaluate(() => document.activeElement?.blur());
        await p.screenshot({ path: join(shots, 'desk-speed-phone-dark-collapsed.png'), fullPage: true });
        await p.click('[data-desk-gainers-toggle]');
        await p.waitForSelector('[data-desk-gainers-row="AEHL"]');
        await p.tap('[data-desk-gainers-row="AEHL"]');
        await p.waitForFunction(() => document.querySelector('[data-ticket-symbol]')?.value === 'AEHL');
        await p.evaluate(() => { document.activeElement?.blur(); document.querySelector('[data-desk-gainers]').scrollIntoView({ block: 'center' }); });
        await pause(300);
        await p.screenshot({ path: join(shots, 'desk-speed-phone-dark-open.png') });
        await p.evaluate((k) => localStorage.removeItem(k), DESK_GAINERS_STORAGE_KEY);
      }
      assert.ok(await noSideScroll(p), 'phone: no sideways scroll with expanded gainers');

      // Member without gainers access:
      // (a) Server says canReadGainers: false -> no list, no error, zero /api/chat/gainers/table requests.
      await p.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1, isMobile: false, hasTouch: false });
      await p.evaluate((k) => localStorage.removeItem(k), DESK_GAINERS_STORAGE_KEY);
      connectedDeskOverride = makeConnectedLiveDesk({ canReadGainers: false });
      const readsBeforeNoAccess = gainersReads;
      await p.goto(`${base}/chat?page=trading-desk`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-ticket-symbol]', { timeout: 15000 });
      await p.waitForSelector('[data-locates-symbol]', { timeout: 15000 });
      assert.equal(await p.$('[data-desk-gainers]'), null, 'member without gainers access sees no gainers list');
      assert.equal(await p.$('[data-trading-desk] [role="alert"]'), null, 'member without gainers access sees no error');
      assert.equal(gainersReads, readsBeforeNoAccess, 'no gainers table fetch when canReadGainers is false');

      // (b) 403 from /api/chat/gainers/table -> no list, no error.
      connectedDeskOverride = makeConnectedLiveDesk({ canReadGainers: true });
      gainersTableOverride = { status: 403, body: { error: 'room_access_required' } };
      const readsBefore403 = gainersReads;
      await p.goto(`${base}/chat?page=trading-desk`, { waitUntil: 'domcontentloaded' });
      await p.waitForSelector('[data-ticket-symbol]', { timeout: 15000 });
      const deadline403 = Date.now() + 5000;
      while (gainersReads === readsBefore403) {
        if (Date.now() > deadline403) throw new Error('Timed out waiting for gainers 403 read');
        await new Promise((r) => setImmediate(r));
      }
      await p.waitForFunction(() => document.querySelector('[data-desk-gainers]') === null, { timeout: 5000 });
      assert.equal(await p.$('[data-desk-gainers]'), null, '403 hides the desk gainers list');
      assert.equal(await p.$('[data-trading-desk] [role="alert"]'), null, '403 shows no error on the desk');
    } finally {
      connectedDeskOverride = null;
      gainersTableOverride = null;
    }
  }

  assert.deepEqual(errors, []);
  console.log('Trading Desk browser checks passed: Apps row for Rob, sample badge, a real paper snapshot with its badge, — for missing fields and the feed\'s error, read-only automation pill, account strip with day P&L first, positions with totals, every order type and time in force, range low – high, activity newest first, no controls, sticky headings, tabular right-aligned numbers, gain/loss colours in all five looks, amber stale state, phone strip and pinned symbols with no sideways scroll, Quad pane, an empty desk for another admin (never the sample book or what is Rob\'s alone), no row, no page and a 404 for a member and a bot by default, and with TRADING_DESK_AUDIENCE=members the Apps row, an empty desk with the Connect card (or the reconnect line) and a pane choice for a member, with no sample numbers anywhere (a bot still refused), and no row, no page and a 404 for a $1 club member without the Inner Circle (a BSC Inner Circle member has the desk).');
} catch (e) { console.error(e); process.exitCode = 1; } finally { server.closeAllConnections(); await browser?.close(); await new Promise((r) => server.close(r)); await rm(dir, { recursive: true, force: true }); }
