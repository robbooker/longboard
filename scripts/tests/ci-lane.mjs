#!/usr/bin/env node
// Picks the lane for the "Chat browser tests" workflow from the files a pull request changes. The
// rules, and what FAST and FULL mean, are in ci-lane-rules.mjs; this reads the files and says the answer.
//
// See the lane for your branch before you push (compares with origin/main):
//   node scripts/tests/ci-lane.mjs              # or: ... ci-lane.mjs <base-ref>
// See it for an open pull request: the "Lane" job's summary on its "Chat browser tests" run, or
//   gh api repos/robbooker/longboard/pulls/<number>/files --paginate --jq '.[] | {filename, status, previous_filename}' > /tmp/files.jsonl
//   node scripts/tests/ci-lane.mjs --files-json /tmp/files.jsonl
//
//   --files-json FILE   the changed files, one JSON object a line, as the GitHub API lists them
//   --expected N        how many files the pull request says it changes; another count is FULL
//   --event NAME        the event the run is for (default pull_request); anything else is FULL
//
// In CI this file, the rules, the manifest and the weights are read from main, never from the pull
// request, so a pull request cannot pick its own lane by editing them (and a change to any of them is
// FULL anyway). "Chat release checks" (vitest, tsc, next build) runs on every pull request in both
// lanes; pushes to main always run the full suite, so a fast-lane change meets every test right
// after it merges. Whatever goes wrong here, the answer is FULL.
import { execFileSync } from 'node:child_process';
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { laneOutputs, laneSummary, pickLane, WARN_MINUTES } from './ci-lane-rules.mjs';

const root = resolve(new URL('../..', import.meta.url).pathname);
const dir = join(root, 'scripts/tests');
const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1]; };
const filesJson = opt('--files-json');
const expected = opt('--expected');
const event = opt('--event') || 'pull_request';
const baseRef = args[0] || 'origin/main';

// [{ filename, status, previous_filename }] as the GitHub "list pull request files" API gives them.
function changedFiles() {
  if (filesJson) return readFileSync(filesJson, 'utf8').split('\n').filter(l => l.trim()).map(l => JSON.parse(l));
  const text = execFileSync('git', ['diff', '--name-status', '-M', `${baseRef}...HEAD`], { cwd: root, encoding: 'utf8' });
  return text.split('\n').filter(Boolean).map(line => {
    const [s, a, b] = line.split('\t');
    if (s[0] === 'R') return { filename: b, status: 'renamed', previous_filename: a };
    return { filename: a, status: { A: 'added', M: 'modified', D: 'removed' }[s[0]] || 'changed' };
  });
}

// Every file under scripts/tests, folders included (posting-links/entry.tsx and the like import tests' helpers).
function everyFile(folder, prefix = '') {
  return readdirSync(join(folder, prefix), { withFileTypes: true }).flatMap(e => e.isDirectory() ? everyFile(folder, join(prefix, e.name)) : [join(prefix, e.name)]);
}
// A browser test's file that any other file under scripts/tests names (imports it, runs it, or reads
// its source) is shared: changing it can change another test.
function standsAlone(file) {
  return !everyFile(dir).some(f => f !== file && /\.(c?mjs|cjs|[jt]sx?|json)$/.test(f) && readFileSync(join(dir, f), 'utf8').includes(file));
}

let result;
try {
  if (event !== 'pull_request') result = pickLane({ files: [], event });
  else {
    const { TESTS } = await import('./browser-manifest.mjs');
    const weights = existsSync(join(dir, 'browser-weights.json')) ? JSON.parse(readFileSync(join(dir, 'browser-weights.json'), 'utf8')) : {};
    result = pickLane({ files: changedFiles(), event, expected: expected === null ? null : Number(expected), tests: TESTS, weights, standsAlone });
  }
} catch (error) {
  result = pickLane({ files: [], event: 'error' });
  result.reason = `the lane could not be worked out (${String(error?.message || error).split('\n')[0]})`;
}

const lines = laneSummary(result);
console.log(lines.join('\n'));
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
if (result.minutes > WARN_MINUTES && process.env.GITHUB_ACTIONS) console.log(`::warning title=Chat browser tests can take about ${result.minutes} minutes::${result.lane.toUpperCase()} lane. ${result.reason.replaceAll('%', '%25').replaceAll('\r', ' ').replaceAll('\n', ' ')}.`);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, laneOutputs(result).join('\n') + '\n');
