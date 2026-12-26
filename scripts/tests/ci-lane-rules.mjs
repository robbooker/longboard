// Which lane a pull request's "Chat browser tests" run takes, from the files it changes. Pure, like
// browser-plan.mjs: nothing here reads a file or talks to GitHub, so lib/__tests__/ciLane.test.ts can
// try all of it. ci-lane.mjs (the "Lane" job of the workflow) is the one that uses it.
//
//   FULL  every browser test, as if there were no lanes. The answer for anything that is not a pull
//         request, for any file no rule below covers, and for every doubt or error.
//   FAST  every changed file is on the short list below: only the browser tests tied to those files
//         run, or none when no browser test can see them.
//
// The list is short on purpose. A file is on it only when it can be shown that no browser test other
// than the ones named for it reads the file or loads anything built from it, and
// lib/__tests__/ciLane.test.ts checks those reasons against the repository on every pull request
// ("Chat release checks"), so a new test that starts reading one of these files fails there until the
// rule is put right. Anything that is code the site runs (a .ts file of episode data counts) or a
// file the site serves or reads while it runs is not on the list, however small the change.
//
// Left off after a look (26 December), each for a reason:
//   content/tv/**, lib/webinar/secondPaycheckMedia.ts   code the site imports, on many pages
//   lib/__tests__/fixtures/**, lib/__tests__/*.ts that is not a *.test.ts
//                                                       browser tests read them (chat-crossword and
//                                                       chat-games the example puzzle, reader the fake database)
//   public/images/**, public/webinar/**                 pictures chat and the join pages show
//   content/chat-guide.md, content/**/*.mdx, public/og/**, public/captions/**
//                                                       read or served while the site runs; which
//                                                       tests see them cannot be checked cheaply
//   *.md outside docs/ and the top folder               some are read while the site runs (lib/clarity)
import { chooseTests, fullName } from './browser-plan.mjs';

/** The GitHub API lists at most this many of a pull request's files; at or past it the list may be cut short. */
export const MOST_FILES = 3000;
const FAST_SHARD_SECONDS = 240; // more planned test time than this and the fast lane adds a shard
const FAST_SHARDS_MOST = 12;
const WEIGHT_SLACK = 1.3;       // a test takes about this much longer than its weight on a slow runner
const SETUP_SECONDS = 60;       // checkout, the two caches, Chrome
/** A pull request's full run: about 10 minutes alone, 25 to 35 when runs wait for runners (25 and 26 December: 8.7 to 36.8, median 14.9). */
export const FULL_MINUTES = 30;
export const WARN_MINUTES = 10;

const ANY = ['added', 'modified', 'removed', 'renamed'];
const WRITTEN = ['added', 'modified'];
// Each rule: the changed files it covers, the statuses it takes, why that is safe, and the browser
// tests to run for it. First match wins. A file no rule covers sends the whole pull request to FULL.
export const RULES = [
  // chat-whats-new-pictures posts the pictures of docs/whats-new/581 with the real script; nothing
  // else under scripts/tests reads the folder (checked by the unit test).
  { name: "What's New pictures", match: f => f.startsWith('docs/whats-new/'), statuses: ANY,
    why: "pictures and captions for What's New notes; the test that posts a set of them runs", tests: ['chat-whats-new-pictures'] },
  // docs/strategies is read while the site runs (lib/strategies/long-short/morning-run.ts): no rule, so FULL.
  { name: 'docs', match: f => f.startsWith('docs/') && !f.startsWith('docs/strategies/'), statuses: ANY,
    why: 'docs are not part of the running site, and no browser test reads them', tests: [] },
  { name: 'notes in the top folder', match: f => /^[^/]+\.md$/i.test(f), statuses: ANY,
    why: 'README.md, CLAUDE.md and the like are not part of the running site', tests: [] },
  // Only *.test.ts, the files vitest runs: helpers and fixtures beside them are read by browser tests.
  { name: 'unit tests', match: f => /^lib\/(.+\/)?__tests__\/[^/]+\.test\.ts$/.test(f), statuses: WRITTEN,
    why: 'vitest files; "Chat release checks" runs them, and nothing imports them', tests: [] },
];

const OWN = /^scripts\/tests\/([a-z0-9-]+)-browser\.mjs$/;
const full = reason => ({ lane: 'full', reason, tests: [], shards: 0, minutes: FULL_MINUTES });

/**
 * The lane.
 *   files     [{ filename, status, previous_filename }] as GitHub's "list pull request files" gives them
 *   event     the event the run is for; only 'pull_request' can be FAST
 *   expected  how many files the pull request says it changes (its changed_files); a list of another
 *             length was cut short or is of another moment. Left out only when run by hand.
 *   tests     the manifest (browser-manifest.mjs TESTS); weights: browser-weights.json
 *   standsAlone(file)  true when no other file under scripts/tests names this browser test's file
 * Answers { lane, reason, tests: [names], shards, minutes, groups? }. FULL has no tests and no shard
 * count of its own: the workflow runs what it always ran.
 * @param {{ files: any, event: string, expected?: number | null, tests?: any, weights?: Record<string, number>, standsAlone?: (file: string) => boolean }} given
 */
export function pickLane({ files, event, expected = null, tests, weights = {}, standsAlone = () => false }) {
  if (event !== 'pull_request') return full(`runs for "${event}" always use the full suite`);
  if (!Array.isArray(files) || !files.length) return full('no changed files were found');
  if (files.some(f => !f || typeof f.filename !== 'string' || !f.filename || typeof f.status !== 'string')) return full('the list of changed files could not be read');
  if (expected !== null && (!Number.isInteger(expected) || expected !== files.length)) return full(`the list has ${files.length} changed files and the pull request says ${expected}`);
  if (files.length >= MOST_FILES) return full(`${files.length} changed files: the list may be cut short`);
  if (!Array.isArray(tests) || !tests.length) return full('the test manifest could not be read');

  const live = new Set(tests.filter(t => !t.retired).map(t => t.name));
  const run = new Set(), groups = new Map(), blockers = [];
  const note = (group, why, file) => { if (!groups.has(group)) groups.set(group, { why, files: [] }); groups.get(group).files.push(file); };
  for (const { filename: f, status, previous_filename: prev } of files) {
    const own = f.match(OWN)?.[1];
    if (own) {
      // A browser test that changed runs itself, when it is in the manifest and nothing else uses its file.
      if (status !== 'modified') blockers.push(`${f} (${status})`);
      else if (!live.has(own)) blockers.push(`${f} (not a test in the manifest)`);
      else if (!standsAlone(`${own}-browser.mjs`)) blockers.push(`${f} (other tests use it)`);
      else { run.add(own); note('browser tests', 'a changed browser test runs itself; no other test uses its file', f); }
      continue;
    }
    const rule = RULES.find(r => r.match(f));
    if (!rule) { blockers.push(f); continue; }
    if (!rule.statuses.includes(status)) { blockers.push(`${f} (${status})`); continue; }
    if (status === 'renamed' && (typeof prev !== 'string' || RULES.find(r => r.match(prev)) !== rule)) { blockers.push(`${f} (renamed from ${prev})`); continue; }
    for (const t of rule.tests) {
      if (!live.has(t)) return full(`the test ${t} (for ${rule.name}) is not in the manifest`);
      run.add(t);
    }
    note(rule.name, rule.why, f);
  }
  if (blockers.length) return full(`${blockers.length} of ${files.length} changed files can change what a browser test sees: ${blockers.slice(0, 5).join(', ')}${blockers.length > 5 ? ', ...' : ''}`);

  const names = [...run].sort();
  const reason = `every changed file (${files.length}) is a doc, a unit test or a browser test that stands alone`;
  if (!names.length) return { lane: 'fast', reason, tests: [], shards: 0, minutes: 1, groups };
  if (names.some(n => !/^[a-z0-9-]+$/.test(n))) return full('unexpected test name');
  // What the runner will make of these names on a pull request (browser-plan.mjs): every variant of
  // each, less the only: 'main' ones.
  const typical = (v => v.length ? v.sort((a, b) => a - b)[v.length >> 1] : 45)(Object.values(weights).filter(Number.isFinite));
  const entries = tests.map(t => ({ ...t, test: t.name, name: fullName(t), weight: weights[fullName(t)] ?? t.weight ?? typical }));
  const { runnable } = chooseTests(entries, { event, named: new Set(names) });
  if (names.some(n => !runnable.some(t => t.test === n))) return full('a test to run has no entry that runs on a pull request');
  const seconds = runnable.reduce((sum, t) => sum + t.weight, 0) * WEIGHT_SLACK;
  const shards = Math.max(1, Math.min(FAST_SHARDS_MOST, runnable.length, Math.ceil(seconds / FAST_SHARD_SECONDS)));
  return { lane: 'fast', reason, tests: names, shards, minutes: Math.ceil((SETUP_SECONDS + seconds / shards) / 60), groups };
}

/** The lines the "Lane" job hands the workflow (GITHUB_OUTPUT). `run` is false only for FAST with no test. */
export function laneOutputs(result) {
  const fast = result.lane === 'fast';
  return [`lane=${fast ? 'fast' : 'full'}`, `run=${!fast || result.tests.length > 0}`, `tests=${fast ? result.tests.join(' ') : ''}`,
    `shards=${fast && result.shards ? JSON.stringify(Array.from({ length: result.shards }, (_, i) => i + 1)) : ''}`, `minutes=${result.minutes}`];
}

/** What the job's summary says. */
export function laneSummary(result) {
  const fast = result.lane === 'fast', n = result.tests.length;
  return [
    `## Chat browser tests: ${fast ? 'FAST' : 'FULL'} lane, about ${result.minutes} minute${result.minutes === 1 ? '' : 's'}`, '',
    `Why: ${result.reason}.`, '',
    !fast ? 'Running every browser test.'
      : n ? `Running ${n} browser test${n === 1 ? '' : 's'} in ${result.shards} shard${result.shards === 1 ? '' : 's'}: ${result.tests.join(', ')}.`
        : 'No browser test can see these files, so none run. "Chat release checks" still runs the unit tests, type check and build.',
    ...(result.groups ? ['', '| Changed | Files | Why it is safe |', '| --- | --- | --- |', ...[...result.groups].map(([g, v]) => `| ${g} | ${v.files.length} | ${v.why} |`)] : []),
    ...(result.minutes > WARN_MINUTES ? ['', `**Heads up: these checks can take more than ${WARN_MINUTES} minutes (about ${result.minutes} when runs wait for runners).** Plan for that before promising a time.`] : []),
    ...(fast ? ['', 'The full suite runs on main right after the merge.'] : []),
  ];
}
