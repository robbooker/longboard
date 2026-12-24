#!/usr/bin/env node
// Rewrites browser-weights.json from what the tests really took on CI: the median seconds of each
// test's passing first tries over the last green "Chat browser tests" runs. The runner balances the
// shards with these numbers, so stale ones make one shard far slower than the rest (in December 2026
// 77 of 242 tests had no weight and the slowest shard ran 9 minutes behind the average).
//
//   node scripts/tests/update-browser-weights.mjs [--runs 10] [--branch main]
//
// Needs the gh CLI, signed in. Run it when the step summary shows shards drifting apart, or after
// adding a batch of tests. A test with no weight yet counts as the median test.
//
// #666: the shards now share their work, and who runs a test depends on the runner's speed: a test
// taken over from another shard ran on a runner that had time to spare, and a long test is taken by a
// fast runner on purpose (browser-queue.mjs). Those times are shorter than an average runner's, and a
// weight made of them would plan the test too light (and a long test would stop counting as long). So
// a weight is made of the times a test took on its own shard; a test with fewer than two of those
// keeps the weight it has, and only a test with no weight at all is given its taken-over times.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { TESTS } from './browser-manifest.mjs';
import { fullName } from './browser-plan.mjs';

const args = process.argv.slice(2);
const opt = (name, fallback) => { const i = args.indexOf(name); return i < 0 ? fallback : args[i + 1]; };
const runs = Number(opt('--runs', 10)), branch = opt('--branch', null);
const gh = (...a) => execFileSync('gh', a, { encoding: 'utf8', maxBuffer: 64 << 20 });
const median = v => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2; };

const list = JSON.parse(gh('run', 'list', '--workflow', 'Chat browser tests', '--status', 'success', '--limit', String(runs * 2),
  ...(branch ? ['--branch', branch] : []), '--json', 'databaseId,attempt'));
// A re-run's artifacts hold only the shards that ran again, so first attempts only.
const ids = list.filter(r => r.attempt === 1).slice(0, runs).map(r => r.databaseId);
if (!ids.length) throw Error('no green runs found');
const seconds = {}, taken = {};
const work = mkdtempSync(join(tmpdir(), 'browser-weights-'));
try {
  for (const id of ids) {
    const dir = join(work, String(id));
    try { gh('run', 'download', String(id), '--pattern', 'browser-test-logs-*', '--dir', dir); } catch { console.error(`run ${id}: logs no longer kept, skipped`); continue; }
    for (const shard of readdirSync(dir)) {
      const file = join(dir, shard, 'results.json');
      if (!existsSync(file)) continue;
      for (const r of JSON.parse(readFileSync(file, 'utf8')).results) if (r.status === 'pass') ((r.kind === 'take' ? taken : seconds)[r.name] ??= []).push(r.seconds);
    }
  }
} finally { rmSync(work, { recursive: true, force: true }); }

const names = new Set(TESTS.filter(t => !t.retired).map(t => t.variant ? `${t.name}:${t.variant}` : t.name));
const file = new URL('./browser-weights.json', import.meta.url);
// An only: 'main' test is in none of a pull request's runs, and a long test is taken over in most: when
// the sampled runs do not have a test on its own shard twice, its weight stays as it was (without one
// it would be planned as a median test, on a shard with others).
const before = existsSync(file) ? JSON.parse(readFileSync(file, 'utf8')) : {};
for (const name of Object.keys(seconds)) if (seconds[name].length < 2 && name in before) delete seconds[name];
for (const [name, v] of Object.entries(taken)) if (!(name in seconds) && !(name in before)) seconds[name] = v;
const kept = TESTS.filter(t => !t.retired).map(fullName).filter(name => !(name in seconds) && name in before);
const weights = Object.fromEntries([...Object.entries(seconds).filter(([name]) => names.has(name)).map(([name, v]) => [name, Math.max(1, Math.round(median(v)))]), ...kept.map(name => [name, before[name]])].sort(([a], [b]) => a.localeCompare(b)));
writeFileSync(file, '{\n' + Object.entries(weights).map(([k, v]) => `${JSON.stringify(k)}: ${v}`).join(',\n') + '\n}\n');
const missing = [...names].filter(n => !(n in weights));
console.log(`${Object.keys(weights).length} weights from ${ids.length} runs, ${Math.round(Object.values(weights).reduce((a, b) => a + b, 0) / 60)} minutes in all`);
if (kept.length) console.log(`kept as it was (not run on its own shard twice in these runs: only on main, or taken over each time): ${kept.join(' ')}`);
if (missing.length) console.log(`no time yet for: ${missing.join(' ')}`);
