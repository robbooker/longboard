#!/usr/bin/env node
// Picks the lane for the "Chat browser tests" workflow from the files a PR changes.
//
//   FAST  every changed file is content-only (the allow-list below): run just the browser tests tied
//         to those paths, usually in one shard, or none at all.
//   FULL  anything else, and whenever unsure: every browser test, 10 shards (~30 minutes).
//
// See the lane for your branch before you push (compares with origin/main):
//   node scripts/tests/ci-lane.mjs              # or: ... ci-lane.mjs <base-ref>
// See it for an open PR: the "Lane" job's summary on the PR's "Chat browser tests" run, or
//   gh api repos/robbooker/longboard/pulls/<number>/files --paginate --jq '.[]' > /tmp/files.jsonl
//   node scripts/tests/ci-lane.mjs --files-json /tmp/files.jsonl
//
// In CI this file, the manifest and the weights are read from the PR's BASE commit, so a PR cannot
// pick its own lane by editing them (any change under scripts/tests other than a test is FULL anyway).
// "Chat release checks" (vitest, tsc, next build) runs on every PR in both lanes; pushes to main
// always run the full suite, so a fast-lane change still meets every test right after it merges.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';

const root = resolve(new URL('../..', import.meta.url).pathname);
const dir = join(root, 'scripts/tests');
const FULL_SHARDS = 10;
const FULL_MINUTES = 30;       // measured: shards take 26-36 minutes
const SETUP_SECONDS = 120;     // checkout, npm ci, Chrome, cache
const WEIGHT_SLACK = 1.3;      // CI runs about 30% over browser-weights.json
const FAST_SHARD_SECONDS = 240; // more test time than this and the fast lane adds a shard
const WARN_MINUTES = 10;

const MEDIA = /\.(png|jpe?g|webp|avif|gif|vtt)$/i;
// Each rule: which changed files it covers, why that is safe, and the browser tests to run for it.
// First match wins. A file no rule covers sends the whole PR to the FULL lane.
const RULES = [
  { name: "What's New pictures", match: f => f.startsWith('docs/whats-new/'),
    why: "pictures and captions for What's New notes; the test posts a set of them", tests: ['chat-whats-new-pictures'], anyStatus: true },
  // Not under lib/ (lib/clarity/COMMUNICATION_STANDARDS.md is read while the site runs) and not
  // docs/strategies/: no rule covers those, so they go FULL.
  { name: 'docs', match: f => !f.startsWith('lib/') && !f.startsWith('docs/strategies/')
      && (f.startsWith('docs/') || (/\.md$/i.test(f) && !f.startsWith('content/') && !f.startsWith('public/'))),
    why: 'docs and markdown are not part of the running site', tests: [], anyStatus: true },
  { name: 'crossword example', match: f => f === 'lib/__tests__/fixtures/crossword-example.json',
    why: 'the puzzle the crossword browser test loads', tests: ['chat-crossword'] },
  { name: 'unit tests', match: f => /^lib\/(.+\/)?__tests__\//.test(f),
    why: 'vitest files; "Chat release checks" runs them', tests: [] },
  { name: 'briefing captions and media list', match: f => f.startsWith('public/captions/') && MEDIA.test(f) || f === 'lib/webinar/secondPaycheckMedia.ts',
    why: 'captions and the list of video IDs for the briefing', tests: ['chat-webinar-followups'] },
  { name: 'webinar pictures', match: f => f.startsWith('public/webinar/') && MEDIA.test(f),
    why: 'pictures on the webinar pages', tests: ['chat-webinar-followups'] },
  { name: 'TV episode list', match: f => f.startsWith('content/tv/'),
    why: 'episode data for the TV pages', tests: ['chat-tv-home'] },
  { name: 'chat guide', match: f => f === 'content/chat-guide.md',
    why: 'the guide the FAQ answers are drafted from', tests: ['chat-faq'] },
  // Only written files: content/*.ts is code the site imports, so it goes FULL.
  { name: 'content', match: f => f.startsWith('content/') && /\.mdx?$/i.test(f),
    why: 'essays and other written content; the build in "Chat release checks" compiles it', tests: [] },
  { name: 'pictures', match: f => /^public\/(images|og)\//.test(f) && MEDIA.test(f),
    why: 'pictures no browser test looks at', tests: [] },
];

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const filesJson = opt('--files-json');
const event = opt('--event') || 'pull_request';
const baseRef = args[0] || 'origin/main';

// [{ filename, status, previous_filename }] as the GitHub "list PR files" API gives them.
function changedFiles() {
  if (filesJson) return readFileSync(filesJson, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
  const text = execFileSync('git', ['diff', '--name-status', '-M', `${baseRef}...HEAD`], { cwd: root, encoding: 'utf8' });
  return text.split('\n').filter(Boolean).map(line => {
    const [s, a, b] = line.split('\t');
    if (s[0] === 'R') return { filename: b, status: 'renamed', previous_filename: a };
    return { filename: a, status: { A: 'added', M: 'modified', D: 'removed' }[s[0]] || 'changed' };
  });
}

async function classify(files) {
  const { TESTS } = await import('./browser-manifest.mjs');
  const weights = existsSync(join(dir, 'browser-weights.json')) ? JSON.parse(readFileSync(join(dir, 'browser-weights.json'), 'utf8')) : {};
  const live = TESTS.filter(t => !t.retired);
  const known = new Set(live.map(t => t.name));
  const others = readdirSync(dir).filter(f => /\.(c?mjs|cjs|ts|json)$/.test(f));
  // A test file that another file in scripts/tests names (imports it, or reads its source) is shared.
  const standsAlone = file => !others.some(f => f !== file && readFileSync(join(dir, f), 'utf8').includes(file));

  if (!files.length) return { lane: 'full', reason: 'no changed files were found' };
  if (files.length >= 300) return { lane: 'full', reason: `${files.length} changed files` };
  const tests = new Set(), groups = new Map(), blockers = [];
  const note = (group, why, file) => { if (!groups.has(group)) groups.set(group, { why, files: [] }); groups.get(group).files.push(file); };
  for (const { filename: f, status, previous_filename: prev } of files) {
    const plain = status === 'added' || status === 'modified';
    const own = f.match(/^scripts\/tests\/([a-z0-9-]+)-browser\.mjs$/)?.[1];
    if (own && status === 'modified' && known.has(own) && standsAlone(`${own}-browser.mjs`)) {
      tests.add(own); note('browser tests', 'a changed browser test runs itself', f); continue;
    }
    const rule = RULES.find(r => r.match(f));
    if (!rule) { blockers.push(f); continue; }
    if (!plain && !rule.anyStatus) { blockers.push(`${f} (${status})`); continue; }
    if (prev && RULES.find(r => r.match(prev)) !== rule) { blockers.push(`${f} (renamed from ${prev})`); continue; }
    for (const t of rule.tests) {
      if (!known.has(t)) return { lane: 'full', reason: `the test ${t} is not in the manifest` };
      tests.add(t);
    }
    note(rule.name, rule.why, f);
  }
  if (blockers.length) {
    return { lane: 'full', reason: `${blockers.length} of ${files.length} changed files can affect how the site runs: ${blockers.slice(0, 5).join(', ')}${blockers.length > 5 ? ', ...' : ''}` };
  }
  const names = [...tests].sort();
  if (names.some(n => !/^[a-z0-9-]+$/.test(n))) return { lane: 'full', reason: 'unexpected test name' };
  const seconds = live.filter(t => tests.has(t.name)).reduce((sum, t) => sum + (t.weight ?? weights[t.variant ? `${t.name}:${t.variant}` : t.name] ?? 45), 0);
  const shards = Math.min(FULL_SHARDS, Math.max(1, Math.ceil(seconds * WEIGHT_SLACK / FAST_SHARD_SECONDS)));
  const minutes = names.length ? Math.ceil((SETUP_SECONDS + seconds * WEIGHT_SLACK / shards) / 60) : 1;
  return { lane: 'fast', tests: names, shards, minutes, groups,
    reason: `every changed file (${files.length}) is content-only or a browser test` };
}

let result;
try {
  result = event === 'pull_request' ? await classify(changedFiles()) : { lane: 'full', reason: `runs for "${event}" always use the full suite` };
} catch (error) {
  result = { lane: 'full', reason: `the lane could not be worked out (${String(error.message || error).split('\n')[0]})` };
}
if (result.lane === 'full') Object.assign(result, { tests: [], shards: FULL_SHARDS, minutes: FULL_MINUTES });
const run = result.lane === 'full' || result.tests.length > 0;

const lines = [
  `## Chat browser tests: ${result.lane.toUpperCase()} lane, about ${result.minutes} minute${result.minutes === 1 ? '' : 's'}`,
  '',
  `Why: ${result.reason}.`,
  '',
  result.lane === 'full' ? `Running every browser test in ${FULL_SHARDS} shards.`
    : run ? `Running ${result.tests.length} browser test${result.tests.length === 1 ? '' : 's'} in ${result.shards} shard${result.shards === 1 ? '' : 's'}: ${result.tests.join(', ')}.`
      : 'No browser test covers these files, so none run. "Chat release checks" still runs the unit tests, type check and build.',
  ...(result.groups ? ['', '| Changed | Files | Why it is safe |', '| --- | --- | --- |', ...[...result.groups].map(([g, v]) => `| ${g} | ${v.files.length} | ${v.why} |`)] : []),
  ...(result.minutes > WARN_MINUTES ? ['', `**Heads up: these checks take more than ${WARN_MINUTES} minutes (about ${result.minutes}).** Plan for that before promising a time.`] : []),
  ...(result.lane === 'fast' ? ['', 'The full suite runs on main right after the merge.'] : []),
];
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
if (result.minutes > WARN_MINUTES && process.env.GITHUB_ACTIONS) console.log(`::warning title=Chat browser tests take about ${result.minutes} minutes::${result.lane.toUpperCase()} lane. ${result.reason}.`);
if (process.env.GITHUB_OUTPUT) {
  appendFileSync(process.env.GITHUB_OUTPUT, [
    `lane=${result.lane}`, `run=${run}`, `tests=${result.tests.join(' ')}`, `total=${result.shards}`,
    `shards=${JSON.stringify(Array.from({ length: result.shards }, (_, i) => i + 1))}`, `minutes=${result.minutes}`,
  ].join('\n') + '\n');
}
