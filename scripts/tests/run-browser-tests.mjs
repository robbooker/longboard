#!/usr/bin/env node
// Runs the chat browser tests listed in browser-manifest.mjs: for each, a fresh synthetic fixture,
// a Next dev server pointed at it, then the test. Used by the "Chat browser tests" workflow.
//
//   node scripts/tests/run-browser-tests.mjs [options] [test names...]
//     --shard i/N      run only shard i of N (1-based), balanced by each test's weight. On GitHub a shard
//                      that has finished its own tests also takes over tests a slower shard has not
//                      started (browser-queue.mjs); anywhere else it runs its own list and stops.
//     --offset N       shift every app/fixture port by N, so a run can sit beside another (local use)
//     --out DIR        logs and results.json (default /tmp/chat-browser-tests)
//     --retries N      re-run a failed test up to N times on a fresh fixture (default 0)
//     --list           print the plan and exit
//     --event NAME     plan as GitHub would for this event (pull_request, push, workflow_dispatch);
//                      default GITHUB_EVENT_NAME. It decides whether `only: 'main'` tests run.
//     --serve          start the first named test's fixture and dev server, print the test command,
//                      and keep them up until interrupted (for debugging one test)
//
// Exit code 1 when a test that is not quarantined fails. Only synthetic keys are used.
// Environment: CHAT_TIMING_SCALE multiplies the few timing budgets in the tests (CI sets 3);
// CHAT_AUTH_SOURCE_HANDLER points the ShortScout fixtures at a handler other than the vendored copy.
// Tests use /usr/bin/chromium; CI links the runner's Chrome there.
import { spawn } from 'node:child_process';
import { existsSync, readFileSync, readdirSync, writeFileSync, mkdirSync, rmSync, appendFileSync, openSync, closeSync } from 'node:fs';
import { connect, createServer } from 'node:net';
import { join, resolve } from 'node:path';
import { createHash } from 'node:crypto';
import { PRESETS, TESTS } from './browser-manifest.mjs';
import { checkOnly, chooseTests, shardLoads } from './browser-plan.mjs';
import { artifactStore } from './browser-artifacts.mjs';
import { takeTests } from './browser-queue.mjs';
import { offsetToEastern } from './test-clock.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const dir = join(root, 'scripts/tests');
const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); if (i < 0) return fallback; const [v] = args.splice(i, 2).slice(1); return v; };
const flag = name => { const i = args.indexOf(name); if (i < 0) return false; args.splice(i, 1); return true; };
const shard = opt('--shard', '1/1').split('/').map(Number);
const offset = Number(opt('--offset', process.env.OFF || 0));
const out = resolve(opt('--out', '/tmp/chat-browser-tests'));
const retries = Number(opt('--retries', 0));
const listOnly = flag('--list');
const event = opt('--event', process.env.GITHUB_EVENT_NAME ?? '');
const serve = flag('--serve');
const only = new Set(args.map(a => a.replace(/-browser\.mjs$/, '').replace(/^(?!chat-)/, 'chat-')));
const sleep = ms => new Promise(r => setTimeout(r, ms));
// #666: the job's artifact credentials (.github/actions/artifact-access), for the marks the shards
// leave each other. Read once here and taken out of the environment, so that no fixture, dev server,
// test or browser started below is handed them.
let store = shard[1] > 1 && !only.size && !listOnly && !serve ? artifactStore() : null;
// TEMPORARY (#666 proof runs; reverted): PROOF=nostore takes the store away from shards 1-12 and breaks it after 90 s for shards 13-24.
const PROOF = process.env.PROOF ?? '';
if (PROOF === 'nostore' && shard[0] <= 12) store = null;
if (PROOF === 'nostore' && store && shard[0] <= 24) { const real = store, t0 = Date.now(), gone = () => { if (Date.now() - t0 > 90000) throw Error('PROOF: the store is gone'); }; store = { job: real.job, create: async (...a) => { gone(); return real.create(...a); }, list: async () => { gone(); return real.list(); } }; }
delete process.env.ACTIONS_RUNTIME_TOKEN; delete process.env.ACTIONS_RESULTS_URL;
const src = f => readFileSync(join(dir, f), 'utf8');

// The shortscout membership-export handler lives in a sibling repo; CI uses the vendored copy.
process.env.CHAT_AUTH_SOURCE_HANDLER ||= new URL('./fixtures/shortscout-chat-membership-export-handler.ts', import.meta.url).href;

function plan(t) {
  const base = t.name, file = `${base}-browser.mjs`;
  if (t.variant) t = { ...t, test: base, name: `${base}:${t.variant}` };
  if (!existsSync(join(dir, file))) throw Error(`${t.name}: ${file} is missing`);
  const text = src(file);
  const fixture = t.fixture ?? (existsSync(join(dir, `${base}-fixture.mjs`)) ? `${base}-fixture.mjs` : 'shared');
  if (fixture === 'none') return { ...t, file, fixture };
  const app = t.app ?? Number(text.match(/localhost:(3\d{3})(?!\d)/)?.[1]);
  if (!app) throw Error(`${t.name}: no app port found`);
  const namedDb = Number(text.match(/127\.0\.0\.1:(5\d{4})(?!\d)/)?.[1]) || null;
  const db = t.db ?? namedDb ?? app + 51200;
  const preload = t.preload === false ? null : t.preload ?? (existsSync(join(dir, `${base}-preload.mjs`)) ? `${base}-preload.mjs` : null);
  return { ...t, file, fixture, app, db, preload, portEnv: t.portEnv ?? Boolean(namedDb && fixture !== 'shared') };
}

// Seconds each test took on CI (browser-weights.json, written by update-browser-weights.mjs from
// recent green runs), to balance the shards. The measured time wins over a weight in the manifest;
// a test with neither counts as the median test, so a batch of new tests does not pile onto one shard.
const WEIGHTS = existsSync(join(dir, 'browser-weights.json')) ? JSON.parse(src('browser-weights.json')) : {};
const typical = (v => v.length ? v.sort((a, b) => a - b)[v.length >> 1] : 45)(Object.values(WEIGHTS));
checkOnly(TESTS); // a mistake in `only` or `coveredBy` stops every shard here, before anything runs
const all = TESTS.map(t => t.retired ? t : plan(t)).map(t => ({ ...t, weight: WEIGHTS[t.name] ?? t.weight ?? typical }));
// browser-plan.mjs: only: 'main' tests are left out unless this is a push or a run started by hand, or
// the test was named; then longest-first onto the lightest shard.
const { selected, held, runnable } = chooseTests(all, { event, named: only });
const loads = shardLoads(runnable, shard[1]);

if (listOnly) {
  for (const [i, l] of loads.entries()) console.log(`shard ${i + 1}/${shard[1]} (~${l.total}s): ${l.tests.map(t => t.name).join(' ')}`);
  for (const t of held) console.log(`not run ${t.name}: only on main (a push, or a run started by hand)`);
  for (const t of selected.filter(t => t.retired)) console.log(`retired ${t.name}: ${t.retired}`);
  process.exit(0);
}

// Port isolation (--offset): copy the test, fixture, preload and the local files they import to
// .iso<offset>-<name> with every port shifted. Text that a fixture reads from another fixture's
// source and then rewrites with replaceAll('<port>', …) keeps its original first argument.
const temp = new Set();
function localImports(text) {
  return [...text.matchAll(/(?:from\s*|import\s*\(?\s*)['"]\.\/([\w.-]+\.c?mjs|[\w.-]+\.cjs)['"]/g)].map(m => m[1]).filter(f => existsSync(join(dir, f)));
}
function isolate(files, offset) {
  if (!offset) return Object.fromEntries(files.map(f => [f, f]));
  const closure = [...files];
  for (let i = 0; i < closure.length; i++) for (const f of localImports(src(closure[i]))) if (!closure.includes(f)) closure.push(f);
  const ports = new Set(['3204', '54404']);
  for (const f of closure) {
    const s = src(f);
    for (const re of [/localhost:(\d{4})\b/g, /127\.0\.0\.1:(\d{5})\b/g, /listen\((\d{4,5})/g, /\|\|=?\s*'(3\d{3}|5\d{4})'/g, /\|\|\s*(3\d{3}|5\d{4})\b/g]) for (const m of s.matchAll(re)) ports.add(m[1]);
    for (const m of s.matchAll(/replaceAll\('(\d{4,5})','(\d{4,5})'\)/g)) { ports.add(m[1]); ports.add(m[2]); }
  }
  const names = Object.fromEntries(closure.map(f => [f, `.iso${offset}-${f}`]));
  const byLength = [...ports].sort((a, b) => b.length - a.length);
  for (const f of closure) {
    let s = src(f).replace(/replaceAll\('(\d{4,5})'([,"`])/g, (_, p, c) => `replaceAll('@@${p}@@'${c}`);
    for (const p of byLength) s = s.replace(new RegExp(`(?<![\\d@])${p}(?![\\d@])`, 'g'), String(Number(p) + offset));
    s = s.replace(/@@(\d+)@@/g, '$1');
    for (const [a, b] of Object.entries(names)) s = s.split(`./${a}`).join(`./${b}`);
    writeFileSync(join(dir, names[f]), s); temp.add(join(dir, names[f]));
  }
  return names;
}
function sharedFixture(t) {
  if (t.db === 54404 && t.app === 3204) return 'chat-mobile-fixture.mjs';
  const name = `.gen-${t.name}-fixture.mjs`;
  writeFileSync(join(dir, name), src('chat-mobile-fixture.mjs').replaceAll('54404', String(t.db)).replaceAll('3204', String(t.app)));
  temp.add(join(dir, name));
  return name;
}

const WARM = ['/chat/quad', '/chat/features', '/api/chat/activity', '/api/chat/history', '/api/chat/inbox', '/api/chat/thread',
  '/api/chat/thread-counts', '/api/chat/room-members', '/api/chat/message-pins', '/api/chat/pins', '/api/chat/mentions',
  '/api/chat/member', '/api/chat/reactions', '/api/chat/quad-options', '/api/chat/opening', '/api/chat/dm-members',
  '/api/chat/search', '/api/chat/features', '/api/chat/version', '/api/chat', '/api/chat/updates', '/api/chat/summary',
  '/api/chat/message', '/api/chat/message-reactions', '/api/chat/attachments', '/api/chat/timings', '/api/chat/events', '/api/chat/admin',
  // Compiled mid-test on CI before (counted from the dev logs of a week of runs): the login page's
  // session check, the app manifest and the first signed-in requests.
  '/api/auth/me', '/chat/login', '/chat/manifest.webmanifest', '/api/chat/realtime-token', '/api/chat/clarity', '/api/chat/favorite',
  '/api/chat/features/notifications', '/api/chat/attachments/00000000-0000-4000-8000-000000000000',
  // #666: what a signed-in chat page asks for first. Each was compiled in the middle of the test, in
  // passes of its own (in one run: /api/chat/pages in 162 tests, /api/chat/usage in 186, /icon.svg in
  // 195, /api/chat/superstar in 125; about 1,300 s of compiling a run, a median of 8 s a test). Here
  // they join the one pass of the routes above. Signed out, each answers 401 or 405 and writes nothing.
  '/api/chat/pages', '/api/chat/theme', '/api/chat/usage', '/api/chat/superstar', '/icon.svg'];
const children = new Set();
function start(command, argv, env, log) {
  const fd = openSync(log, 'a');
  const child = spawn(command, argv, { cwd: root, env: { ...process.env, ...env }, stdio: ['ignore', fd, fd], detached: true });
  closeSync(fd);
  child.exited = new Promise(r => child.on('exit', (code, signal) => r(code ?? (signal ? 128 : 1))));
  children.add(child); child.exited.then(() => children.delete(child));
  return child;
}
async function stop(child) {
  if (!child || child.exitCode !== null || child.signalCode !== null) return;
  try { process.kill(-child.pid, 'SIGTERM'); } catch {}
  if (await Promise.race([child.exited.then(() => true), sleep(5000).then(() => false)])) return;
  try { process.kill(-child.pid, 'SIGKILL'); } catch {}
  await child.exited;
}
const listening = port => new Promise(r => { const s = connect(port, '127.0.0.1'); s.once('connect', () => { s.destroy(); r(true); }); s.once('error', () => r(false)); });
// #516: a port can be taken while nothing listens on it. When the kernel hands a fixture's port out
// as the local end of some outgoing connection, the port stays taken for a minute after that
// connection closes (TIME-WAIT); connecting to it is refused, so `listening` calls it free, and the
// fixture then fails with EADDRINUSE. Binding it is the real question, so ask that.
const bindable = port => new Promise(r => { const s = createServer(); s.once('error', () => r(false)); s.listen(port, '127.0.0.1', () => s.close(() => r(true))); });
// Asked every quarter second (it was every half): 240 tests each wait here three or four times.
async function until(check, seconds, alive) {
  for (const end = Date.now() + seconds * 1000; Date.now() < end;) { if (await check()) return true; if (alive && !alive()) return false; await sleep(250); }
  return false;
}
const alive = c => () => c.exitCode === null && c.signalCode === null;
const holders = port => new Promise(r => { const c = spawn('ss', ['-tanp'], { stdio: ['ignore', 'pipe', 'ignore'] }); let o = ''; c.stdout.on('data', d => (o += d)); c.on('error', () => r('(ss unavailable)')); c.on('close', () => r(o.split('\n').filter(l => l.includes(`:${port} `)).join('\n') || '(no socket shown)')); });
// #461: why an attempt failed, in one line, so the weekly health report can group flakes by cause:
// the first error the test printed (or the runner's own reason, or the last step before a timeout)
// and where in the test it was thrown.
function failureLine(base, r) {
  if (r.error) return r.error;
  const log = existsSync(`${base}.test.log`) ? readFileSync(`${base}.test.log`, 'utf8').split('\n') : [];
  if (r.code === 124) return ['timed out', log.filter(l => l.startsWith('STEP ')).pop()].filter(Boolean).join(' after ');
  const lines = log.map(l => l.trim()), i = lines.findIndex(l => /^[A-Z]\w*(Error|Exception)\b[^:]*:/.test(l) && !/\bnew \w*Error\(/.test(l));
  // "Expected values to be strictly equal:" says nothing alone: add the values that follow it.
  const error = i < 0 ? null : lines[i].endsWith(':') ? [lines[i], ...lines.slice(i + 1).filter(Boolean).slice(0, 1)].join(' ') : lines[i];
  const at = log.map(l => l.match(/([\w.-]+-browser\.mjs:\d+)(?::\d+)?\)?(?: \{)?$/)?.[1]).find(Boolean);
  return [(error ?? `exit ${r.code}`).replace(/\s+/g, ' ').slice(0, 300), at && `(${at.replace(/^\.iso\d+-/, '')})`].filter(Boolean).join(' ');
}
const tail = (file, n = 40) => existsSync(file) ? readFileSync(file, 'utf8').split('\n').slice(-n).join('\n') : '';
// A long error (a React hydration diff runs past 40 lines) lost its first lines to the tail alone, which hid what the error said.
const headTail = (file, n = 40, head = 25) => {
  const lines = existsSync(file) ? readFileSync(file, 'utf8').split('\n') : [];
  return lines.length <= n + head ? lines.join('\n') : [...lines.slice(0, head), `... ${lines.length - n - head} lines left out ...`, ...lines.slice(-n)].join('\n');
};
async function fetchOk(url, ms) { try { await fetch(url, { signal: AbortSignal.timeout(ms) }); return true; } catch { return false; } }

// `off`: a preset value that names a port on this machine (the stand-in LiveKit) moves with --offset too.
function appEnv(t, dbPort, appPort, preload, off = 0) {
  const env = { NEXT_PUBLIC_SITE_URL: `http://localhost:${appPort}`, NEXT_PUBLIC_SUPABASE_URL: `http://127.0.0.1:${dbPort}`,
    NEXT_PUBLIC_SUPABASE_ANON_KEY: 'test-anon', SUPABASE_SERVICE_ROLE_KEY: 'test-service-role', NEXT_TELEMETRY_DISABLED: '1',
    // #489: these tests change roles, tags and ShortScout levels straight in the fixture database
    // and expect the next request to see it. In production such outside changes take up to 30 s
    // (lib/chatSessionCache.ts); the cache itself is covered by its unit tests.
    CHAT_SESSION_CACHE: 'off',
    // #663: sidebar groups now start folded. The tests written before that click rows in every
    // group, so they keep the earlier start (every group open); a test with the 'sidebarFolded'
    // preset runs with the real default.
    NEXT_PUBLIC_CHAT_SIDEBAR_START: 'open' };
  const node = [];
  const presets = [...(t.env ?? [])];
  if (preload) {
    presets.push('membership');
    const p = src(preload);
    if (p.includes('scanner')) presets.push('scanner');
    if (p.includes('openai')) presets.push('openai');
  }
  for (const name of presets) {
    const { require, ...vars } = PRESETS[name] ?? (() => { throw Error(`${t.name}: unknown preset ${name}`); })();
    for (const [key, value] of Object.entries(vars)) env[key] = off && typeof value === 'string' ? value.replace(/\b(127\.0\.0\.1|localhost):(\d{4,5})\b/g, (_, host, port) => `${host}:${Number(port) + off}`) : value;
    if (require && !node.includes(`--require ${require}`)) node.push(`--require ${require}`);
  }
  const imported = nextImport(t, preload);
  if (imported) node.push(`--import ./scripts/tests/${imported}`);
  if (node.length) env.NODE_OPTIONS = node.join(' ');
  return env;
}
// The one file the Next server loads with --import. Next re-reads NODE_OPTIONS and keeps one value
// per flag, so two --import files would break it: a test with both a pinned clock and a preload
// (#525) gets one small file that loads the clock first, then the preload.
function nextImport(t, preload) {
  if (!t.clock || !preload) return t.clock ? 'test-clock.mjs' : preload;
  const name = `.gen-clock-${preload.replace(/^\./, '')}`;
  writeFileSync(join(dir, name), `import './test-clock.mjs';\nimport './${preload}';\n`);
  temp.add(join(dir, name));
  return name;
}

async function runOnce(t, base) {
  const logs = { test: `${base}.test.log`, fixture: `${base}.fixture.log`, dev: `${base}.dev.log` };
  for (const f of Object.values(logs)) rmSync(f, { force: true });
  // #499: `clock` pins the fixture, the Next server and the test to one moved clock (test-clock.mjs),
  // worked out once here so all three agree.
  const clockImport = t.clock ? '--import ./scripts/tests/test-clock.mjs' : '';
  const clockEnv = t.clock ? { CHAT_TEST_CLOCK_OFFSET_MS: String(offsetToEastern(t.clock)) } : {};
  const withClock = env => t.clock ? { ...env, ...clockEnv, NODE_OPTIONS: [env.NODE_OPTIONS, clockImport].filter(Boolean).join(' ') } : env;
  // The debug preload saves a screenshot and the page text when a wait fails (see the file). #525: a
  // pinned test also loads test-clock-pages.mjs, which moves the clock of every page it opens.
  const testEnv = withClock({ NODE_OPTIONS: ['--import ./scripts/tests/browser-debug-preload.mjs', t.clock && '--import ./scripts/tests/test-clock-pages.mjs', t.testNodeOptions].filter(Boolean).join(' '), CHAT_BROWSER_DEBUG_DIR: `${base}.debug`, ...(t.sharedEnv ?? {}) });
  rmSync(`${base}.debug`, { recursive: true, force: true });
  const timeout = (t.timeout ?? 240) * 1000;
  const runTest = async file => {
    const child = start(process.execPath, [`scripts/tests/${file}`, ...(t.args ?? [])], testEnv, logs.test);
    const code = await Promise.race([child.exited, sleep(timeout).then(() => 'timeout')]);
    // Written before the stop: SIGTERM makes Puppeteer close the browser while the test is still
    // running, so its next page call fails ("Attempted to use detached Frame", "Target closed").
    // That error is printed after this line and comes from the stop, not from the app.
    if (code === 'timeout') { appendFileSync(logs.test, `\n[runner] timed out after ${timeout / 1000}s; stopping the test (an error printed below this line comes from the stop)\n`); await stop(child); return 124; }
    return code;
  };
  // Next refuses a few ports (4045, 6000, ...); move a test whose shifted app port is one of them a little further.
  const off = offset && [4045, 5060, 5061, 6000, 6566, 6665, 6666, 6667, 6668, 6669, 6697].includes((t.app ?? 0) + offset) ? offset + 10 : offset;
  if (t.fixture === 'none') { const names = isolate([t.file], off); return { code: await runTest(names[t.file]) }; }
  const fixtureFile = t.fixture === 'shared' ? sharedFixture(t) : t.fixture;
  const names = isolate([fixtureFile, t.file, ...(t.preload ? [t.preload] : [])], off);
  const app = t.app + off, db = t.db + off;
  let fixture, dev, setup = 0;
  const startDev = () => start(process.execPath, ['node_modules/next/dist/bin/next', 'dev', '--port', String(app)], { ...appEnv(t, db, app, t.preload && names[t.preload], off), ...clockEnv }, logs.dev);
  const began = Date.now();
  // Where the set-up time goes, in milliseconds since `began` (results.json, `setupParts`).
  const parts = {}, mark = name => { parts[name] = Date.now() - began; };
  try {
    // Another run on this machine may hold a port for a moment; wait for it rather than fail. #516:
    // "free" means the fixture can bind its port, waited for longer than a closed connection keeps
    // one (60 s on Linux). Two rounds of fixture starts used to give up after about 55 s.
    let noted = false;
    const free = async (appToo = true) => {
      if ((appToo && await listening(app)) || await listening(db)) return false;
      if (await bindable(db)) return true;
      if (!noted) { noted = true; appendFileSync(logs.fixture, `[runner] nothing listens on ${db} but it cannot be bound yet; waiting for it:\n${await holders(db)}\n`); }
      return false;
    };
    if (!await until(free, 90)) return { code: 1, error: `port ${app} or ${db} is already in use` };
    // #666: the Next server boots while the fixture loads its database (they were started one after
    // the other). It is a fresh server on a fresh fixture as before, and it is asked nothing until
    // the fixture listens: a booting dev server makes no request of its own.
    dev = startDev();
    for (let tries = 0; ; tries++) {
      if (tries && !await until(() => free(false), 90)) return { code: 1, error: `port ${db} is already in use` };
      fixture = start(process.execPath, [`scripts/tests/${names[fixtureFile]}`], withClock({ ...(t.portEnv ? { CHAT_FIXTURE_PORT: String(db), CHAT_APP_PORT: String(app) } : {}), ...(t.sharedEnv ?? {}) }), logs.fixture);
      mark('portsFree');
      if (await until(() => listening(db), 180, alive(fixture))) break;
      await stop(fixture);
      // EADDRINUSE with nothing listening: the port is the local end of some outgoing connection
      // (544xx-545xx sit in Linux's ephemeral range; CI reserves them, see the workflow). Log who
      // holds it, wait, and try again; any other start failure gets one more fresh start.
      const inUse = tail(logs.fixture).includes('EADDRINUSE');
      if (inUse) appendFileSync(logs.fixture, `\n[runner] ${db} in use:\n${await holders(db)}\n`);
      if (tries < (inUse ? 2 : 1)) { await sleep(inUse ? 10000 : 2000); continue; }
      return { code: 1, error: `fixture did not listen on ${db}` };
    }
    mark('fixture');
    if (!await until(() => listening(app), 240, alive(dev))) return { code: 1, error: 'Next dev server did not start' };
    mark('listening');
    // Compile the chat pages and the read routes before the test's clock starts: a dev server
    // compiles each route on its first request, which on CI can outlast a test's short waits.
    // Signed-out GETs only (a POST-only route answers 405), so nothing is written.
    // #666: every route is asked for at once, as soon as the server listens. The dev server compiles
    // routes asked for together in one pass; /login, then /chat, then /chat/login (where /chat sends
    // a signed-out visitor), then the rest were four passes, and one pass is about 2.5 s a test
    // shorter on CI (measured in one run, odd shards against even). /login is asked until it
    // answers, as before, and a route whose one request failed is asked once more.
    const warm = path => fetchOk(`http://localhost:${app}${path}`, 180000);
    const [up, ...warmed] = await Promise.all([until(() => fetchOk(`http://localhost:${app}/login`, 120000), 240, alive(dev)), ...['/chat', ...WARM].map(warm)]);
    if (!up) return { code: 1, error: 'Next dev server did not start' };
    await Promise.all(['/chat', ...WARM].filter((_, i) => !warmed[i]).map(warm));
    mark('warm');
    setup = Date.now() - began;
    if (serve) { console.log(`serving: ${t.clock ? `CHAT_TEST_CLOCK_OFFSET_MS=${clockEnv.CHAT_TEST_CLOCK_OFFSET_MS} ` : ''}NODE_OPTIONS='${testEnv.NODE_OPTIONS}' CHAT_BROWSER_DEBUG_DIR=${testEnv.CHAT_BROWSER_DEBUG_DIR} node scripts/tests/${names[t.file]}`); await new Promise(() => {}); }
    const code = await runTest(names[t.file]);
    mark('test');
    return { code, setup, parts };
  } finally {
    await stop(dev); await stop(fixture);
    // Fixtures built on another fixture write a .<name>-<pid>.mjs copy and remove it on exit; a stopped one cannot.
    if (fixture) for (const f of readdirSync(dir)) if (f.startsWith('.') && f.endsWith(`-${fixture.pid}.mjs`)) rmSync(join(dir, f), { force: true });
    await until(async () => !(await listening(app)) && !(await listening(db)), 20);
    mark('stopped');
  }
}

mkdirSync(out, { recursive: true });
const cleanup = () => { for (const f of temp) rmSync(f, { force: true }); };
const abort = async () => { for (const c of [...children]) await stop(c); cleanup(); process.exit(130); };
process.on('SIGINT', abort); process.on('SIGTERM', abort);

// How fast this runner is, for the record (results.json): the model of its processor and the time
// one fixed piece of work takes. Hosted runners differ by half again, and that is the check's time.
function runner() {
  let cpu = ''; try { cpu = readFileSync('/proc/cpuinfo', 'utf8'); } catch {}
  const began = process.hrtime.bigint();
  let h = Buffer.alloc(64), x = 0; for (let i = 0; i < 150000; i++) h = createHash('sha256').update(h).digest(); for (let i = 0; i < 3e7; i++) x = (x * 31 + i) % 1000003;
  const list = Array.from({ length: 300000 }, (_, i) => ({ s: `k${i}` })); list.sort((a, b) => (a.s < b.s ? -1 : 1));
  return { cpu: cpu.match(/model name\s*:\s*(.*)/)?.[1] ?? null, cores: (cpu.match(/^processor/gm) ?? []).length, bench: Math.round(Number(process.hrtime.bigint() - began) / 1e6) };
}
const machine = runner();
// Fast and slow, for browser-queue.mjs's "long tests go to fast runners". Measured over one run of 36
// shards (51502042027): runners under 420 ms took 0.83 to 1.05 times the planned time (median 0.87),
// runners over 500 ms 0.86 to 1.36 (median 1.07). The gate's summary shows each run's spread; when
// GitHub's machines change and nobody is fast or everybody is, the shards simply stop trading long tests.
const pace = machine.bench <= 420 ? 'fast' : machine.bench >= 500 ? 'slow' : undefined;
const results = [];
const byName = new Map(runnable.map(t => [t.name, t]));
const status = {};
const attemptOfRun = Number(process.env.GITHUB_RUN_ATTEMPT) || 1;
console.log(`shard ${shard.join('/')}: ${loads[shard[0] - 1].tests.length} tests of its own${offset ? `, ports +${offset}` : ''}; logs in ${out}; ${store ? 'taking over free tests when done' : 'the fixed plan'}; runner: ${machine.cpu}, ${machine.bench} ms${pace ? ` (${pace})` : ''}`);
for await (const { name, kind } of takeTests({ store, loads, shard: shard[0], attempt: attemptOfRun, sleep, say: text => { if (store || process.env.GITHUB_ACTIONS) console.log(`  [shared] ${text}`); }, status, pace })) {
  const t = byName.get(name);
  // TEMPORARY (#666 proof): PROOF=skip marks this test and does not run it (first attempt only).
  if (PROOF === 'skip' && name === 'chat-clipboard' && attemptOfRun === 1) { console.log(`  PROOF: ${name} is marked (${kind}) and NOT run`); continue; }
  const started = Date.now();
  let r, base, attempt = 0;
  const failures = [];
  for (; attempt <= retries; attempt++) {
    const file = t.name.replace(':', '--'); // artifact uploads refuse ':' in file names
    base = join(out, attempt ? `${file}.retry${attempt}` : file);
    r = await runOnce(t, base);
    // TEMPORARY (#666 proof): PROOF=fail fails this test on both tries (first attempt only).
    if (PROOF === 'fail' && name === 'chat-api-tokens' && attemptOfRun === 1) r = { code: 1, error: 'PROOF: deliberate failure' };
    if (r.code === 0) break;
    failures.push({ attempt, exit: r.code, error: failureLine(base, r) });
    if (attempt < retries) {
      const log = tail(`${base}.test.log`, 400).split('\n');
      // A timeout: name the last step the test reported, not the error its stop caused.
      const why = r.code === 124
        ? [log.find(l => l.startsWith('[runner] timed out')), log.filter(l => l.startsWith('STEP ')).pop()].filter(Boolean).join('\n    ')
        : log.filter(l => /Error|assert|browser\.mjs:\d+/.test(l) && !l.includes('node_modules')).slice(0, 4).join('\n    ');
      console.log(`  ${t.name} failed (exit ${r.code}${r.error ? `: ${r.error}` : ''}); retrying on a fresh fixture\n    ${why}`);
    }
  }
  const passed = r.code === 0;
  const status = passed ? (attempt ? 'flaky' : 'pass') : t.quarantine ? 'quarantined-fail' : 'fail';
  const seconds = Math.round((Date.now() - started) / 1000);
  // `setup`: the part of `seconds` (last try) spent starting the fixture and the dev server and compiling the routes.
  results.push({ name: t.name, kind, status, exit: r.code, error: r.error, seconds, ...(r.setup ? { setup: Math.round(r.setup / 1000) } : {}), ...(r.parts ? { setupParts: r.parts } : {}), quarantine: t.quarantine, ...(failures.length ? { failures } : {}) });
  console.log(`${status.padEnd(16)} ${t.name} (${seconds}s)${kind === 'take' ? ' taken over' : kind === 'again' ? ' again' : ''}${r.error ? ` ${r.error}` : ''}`);
  if (!passed) {
    console.log(`::group::${t.name} logs\n--- test\n${headTail(`${base}.test.log`)}\n--- fixture\n${tail(`${base}.fixture.log`, 15)}\n--- next dev\n${tail(`${base}.dev.log`, 25)}\n::endgroup::`);
  }
}
cleanup();
const retired = selected.filter(t => t.retired).map(t => ({ name: t.name, status: 'retired', reason: t.retired }));
// Which run these results are of (#666): the gate (browser-gate.mjs) counts them only for that run.
const of = { runId: process.env.GITHUB_RUN_ID ?? null, runAttempt: attemptOfRun, sha: process.env.GITHUB_SHA ?? null, event, ...(status.fixed ? { fixed: status.fixed } : {}), runner: { ...machine, pace: pace ?? null } };
writeFileSync(join(out, 'results.json'), JSON.stringify({ shard, ...of, results, retired: shard[0] === 1 ? retired : [] }, null, 1));
if (status.fixed && process.env.GITHUB_ACTIONS && shard[1] > 1) console.log(`::warning title=Chat browser tests, shard ${shard[0]}: the fixed plan::${status.fixed}. The shard ran its own tests and took none over.`);
const failed = results.filter(r => r.status === 'fail');
const took = results.reduce((a, r) => a + r.seconds, 0), planned = Math.round(results.reduce((a, r) => a + byName.get(r.name).weight, 0)), mean = Math.round(loads.reduce((a, l) => a + l.total, 0) / loads.length);
// Planned against real: when these drift apart on every shard, run update-browser-weights.mjs.
const lines = [`### Chat browser tests, shard ${shard.join('/')}`, '', `Tests took ${took}s (${results.reduce((a, r) => a + (r.setup ?? 0), 0)}s of it starting servers); the same tests are planned at ${planned}s, the average shard at ${mean}s. Runner: ${machine.cpu}, ${machine.bench} ms.${status.fixed ? ` On the fixed plan: ${status.fixed}.` : ''}`, '', '| Test | Result | Time |', '|---|---|---|',
  ...results.map(r => `| ${r.name}${r.kind === 'take' ? ' (taken over)' : ''} | ${r.status}${r.quarantine ? ` (quarantined: ${r.quarantine})` : ''} | ${r.seconds}s |`),
  ...(shard[0] === 1 ? retired.map(r => `| ${r.name} | retired: ${r.reason} | |`) : []), ''];
// #461: every failed attempt (a flake's first try, or both tries of a failure) with its first error
// line; results.json in the logs artifact has the same as `failures`.
const failedAttempts = results.flatMap(r => (r.failures ?? []).map(f => ({ ...f, name: r.name, status: r.status })));
const md = text => String(text).replaceAll('|', '\\|').replaceAll('\n', ' ');
if (failedAttempts.length) lines.push('#### Failed attempts', '', '| Test | Result | Attempt | First error |', '|---|---|---|---|',
  ...failedAttempts.map(f => `| ${f.name} | ${f.status} | ${f.attempt + 1} | ${md(f.error)} |`), '');
for (const f of failedAttempts) console.log(`::warning title=${f.status} ${f.name} (attempt ${f.attempt + 1})::${f.error.replaceAll('%', '%25').replaceAll('\r', '').replaceAll('\n', ' ')}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
console.log(`\n${results.filter(r => r.status === 'pass' || r.status === 'flaky').length} passed, ${failed.length} failed, ${results.filter(r => r.status === 'quarantined-fail').length} quarantined failures`);
process.exit(failed.length ? 1 : 0);
