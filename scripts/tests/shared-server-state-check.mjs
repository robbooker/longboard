#!/usr/bin/env node
// Why every chat browser test gets its own Next dev server (docs/chat-browser-tests-shared-server.md).
// Not a test and not run by the "Chat browser tests" workflow: a demonstration to run by hand.
//
//   node scripts/tests/shared-server-state-check.mjs [log file]
//
// It keeps ONE dev server while the fixture behind it is replaced, the way a shared server would be
// used, and asks the same signed-in question of each fixture: how many members the Social room has
// (/api/chat/room-members?room=social&summary=1; the server keeps each account's answer for a
// minute, lib/chatRoomMemberLookup.ts). Fixture A has three people, fixture B has a fourth.
// Printed at the end, as JSON:
//   fixtureA             the count with fixture A (asked twice, so the route is compiled)
//   fixtureB_sameServer  the count with fixture B on the server that served fixture A
//   fixtureB_freshServer the count with fixture B on a server started for it
// Exit code 0 when the kept server answered fixture B from fixture A's database (state carried
// over; measured on 2026-12-24: 4, 4, 5 in three runs of three), 1 when it did not. A 1 is not
// proof that sharing is safe: the dev server throws its modules' memory away whenever it compiles a
// route it has not compiled before, so whether an answer carries over depends on what ran earlier
// (before this script compiled its routes first, a run gave 4, 5, 5: /api/chat/timings, which one
// page load in five asks for, was compiled for the first time while fixture B was up).
// Synthetic data only; ports 3790 and 54990 (no test in the manifest uses them).
import { spawn } from 'node:child_process';
import { readFileSync, writeFileSync, rmSync, openSync, closeSync } from 'node:fs';
import { connect } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';

const APP = 3790, DB = 54990;
const dir = new URL('.', import.meta.url).pathname, root = join(dir, '../..');
const log = process.argv[2] ?? join(tmpdir(), 'shared-server-state-check.log');
const sleep = ms => new Promise(r => setTimeout(r, ms));
const listening = port => new Promise(r => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
const until = async (check, what, seconds = 180) => { for (const end = Date.now() + seconds * 1000; Date.now() < end;) { if (await check()) return; await sleep(250); } throw Error(`timed out waiting for ${what}`); };

// The fixture most tests use (chat-mobile-fixture.mjs) on this script's ports; B gets a fourth person.
const fixtureFile = name => join(dir, `.state-check-${name}-${process.pid}-fixture.mjs`);
const base = readFileSync(join(dir, 'chat-mobile-fixture.mjs'), 'utf8').replaceAll('54404', String(DB)).replaceAll('3204', String(APP));
const people = "['Alice','Bob','Mallory']";
if (!base.includes(people)) throw Error('chat-mobile-fixture.mjs no longer lists its people the way this script expects');
writeFileSync(fixtureFile('a'), base);
writeFileSync(fixtureFile('b'), base.replace(people, "['Alice','Bob','Mallory','Dave']"));

const started = new Set();
const run = (argv, env = {}) => {
  const fd = openSync(log, 'a');
  const child = spawn(process.execPath, argv, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd], detached: true });
  closeSync(fd);
  child.done = new Promise(r => child.on('exit', r));
  started.add(child); child.done.then(() => started.delete(child));
  return child;
};
// Only what this script started, by process group.
const stop = async child => { if (!child || child.exitCode !== null || child.signalCode !== null) return; try { process.kill(-child.pid, 'SIGTERM'); } catch {} await child.done; };
// The same settings run-browser-tests.mjs gives a test with no presets.
const startDev = async () => {
  const dev = run(['node_modules/next/dist/bin/next', 'dev', '--port', String(APP)], { NEXT_PUBLIC_SITE_URL: `http://localhost:${APP}`, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${DB}`, NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon', SUPABASE_SERVICE_ROLE_KEY: 'test-service-role', NEXT_TELEMETRY_DISABLED: '1', CHAT_SESSION_CACHE: 'off', NEXT_PUBLIC_CHAT_SIDEBAR_START: 'open' });
  await until(() => listening(APP), 'the dev server');
  return dev;
};
const startFixture = async name => { const fixture = run([fixtureFile(name)]); await until(() => listening(DB), `fixture ${name}`); return fixture; };
const stopFixture = async fixture => { await stop(fixture); await until(async () => !(await listening(DB)), 'the fixture to stop', 30); };

if (await listening(APP) || await listening(DB)) throw Error(`port ${APP} or ${DB} is already in use`);
const browser = await puppeteer.launch({ executablePath: '/usr/bin/chromium', headless: true, args: ['--no-sandbox'] });
// A fresh browser profile each time: nothing is carried over on the browser's side.
const socialMembers = async () => {
  const context = await browser.createBrowserContext(), page = await context.newPage();
  try {
    await signIn(page, `http://localhost:${APP}`, 'alice@example.test');
    return (await page.evaluate(async () => (await fetch('/api/chat/room-members?room=social&summary=1')).json())).total;
  } finally { await context.close(); }
};
let dev, fixture, carried = false;
try {
  dev = await startDev();
  // Compile first, on a fixture that is then thrown away: the routes a signed-in chat page may ask
  // for (/api/chat/timings is asked by one page load in five), then the page and the question itself.
  // A route compiled for the first time later would wipe the server's memory (see the top).
  fixture = await startFixture('a');
  await Promise.all(['/login', '/chat', ...['', '/activity', '/features', '/history', '/inbox', '/pages', '/room-members', '/superstar', '/theme', '/timings', '/updates', '/usage', '/version'].map(p => `/api/chat${p}`)]
    .map(path => fetch(`http://localhost:${APP}${path}`, { signal: AbortSignal.timeout(180000) }).catch(() => null)));
  await socialMembers(); await stopFixture(fixture);
  fixture = await startFixture('a'); const fixtureA = await socialMembers(); await stopFixture(fixture);
  fixture = await startFixture('b'); const fixtureB_sameServer = await socialMembers();
  await stop(dev); await until(async () => !(await listening(APP)), 'the dev server to stop', 30);
  dev = await startDev();
  const fixtureB_freshServer = await socialMembers();
  carried = fixtureB_sameServer !== fixtureB_freshServer;
  console.log(JSON.stringify({ fixtureA, fixtureB_sameServer, fixtureB_freshServer }));
  console.log(carried ? 'The kept server answered fixture B from fixture A\'s database.' : 'No answer was carried over this time (see the note at the top: that is not proof of safety).');
} finally {
  await browser.close();
  for (const child of [...started]) await stop(child);
  for (const name of ['a', 'b']) rmSync(fixtureFile(name), { force: true });
}
process.exit(carried ? 0 : 1);
