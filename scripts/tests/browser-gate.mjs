#!/usr/bin/env node
// The "Chat browser tests" gate (#666): reads the results every shard handed in and decides, by
// browser-queue.mjs's gateDecision, whether the run is green. The shards share their work as they go
// (a free shard takes over tests a slower one has not started), so "every shard passed" no longer
// says that every test ran: this does, from the manifest's plan and the recorded results.
//
//   node scripts/tests/browser-gate.mjs --results DIR --event NAME --needs RESULT
//     DIR      holds one folder per shard (browser-test-results-<n>) with its results.json
//     RESULT   needs.shard.result
// GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_SHA say which run this is. Exit code 1 when not green.
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TESTS } from './browser-manifest.mjs';
import { plannedTests } from './browser-plan.mjs';
import { gateDecision } from './browser-queue.mjs';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); if (i < 0 || args[i + 1] === undefined) { console.error(`${name} is missing`); process.exit(1); } return args[i + 1]; };
const dir = opt('--results'), event = opt('--event'), needs = opt('--needs');
const run = { id: process.env.GITHUB_RUN_ID, attempt: Number(process.env.GITHUB_RUN_ATTEMPT), sha: process.env.GITHUB_SHA, event };
if (!run.id || !run.sha || !Number.isInteger(run.attempt)) { console.error('which run this is could not be told (GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA)'); process.exit(1); }

const files = (existsSync(dir) ? readdirSync(dir) : []).sort().map(folder => {
  const file = join(folder, 'results.json');
  try { return { file, data: JSON.parse(readFileSync(join(dir, file), 'utf8')) }; } catch { return { file, data: null }; }
});
// How many shards there are is what the files say (each is "shard i of N"); gateDecision then wants
// every one of the N, and a plan fully passed, so a wrong N cannot make a run green.
const counts = files.map(f => f.data?.shard?.[1]).filter(Number.isInteger);
const shards = counts.sort((a, b) => counts.filter(n => n === b).length - counts.filter(n => n === a).length)[0] ?? 0;
const d = gateDecision({ planned: plannedTests(TESTS, event), shards, files, run, needs });
const took = files.flatMap(f => (f.data?.results ?? []).filter(r => r.kind === 'take').map(r => r.name));
// Shards on the fixed plan, by reason: "no artifact credentials in this job: shards 1, 2, 3".
const reasons = new Map();
for (const f of files) if (f.data?.fixed) reasons.set(f.data.fixed, [...(reasons.get(f.data.fixed) ?? []), f.data.shard?.[0]]);
const fixed = [...reasons].map(([why, list]) => `${why}: shard ${list.sort((a, b) => a - b).join(', ')}`);
const some = (list, n = 12) => list.length > n ? `${list.slice(0, n).join(', ')} and ${list.length - n} more` : list.join(', ');
const benches = files.map(f => f.data?.runner?.bench).filter(Number.isFinite).sort((a, b) => a - b);
const paces = p => files.filter(f => f.data?.runner?.pace === p).length;
const lines = [`### Chat browser tests: ${d.ok ? 'passed' : 'FAILED'}`, '',
  `${d.passed} of ${d.planned} planned tests have a recorded pass in this run (run ${run.id}, attempt ${run.attempt}, ${run.sha.slice(0, 9)}, planned as ${event}).`,
  `${took.length} tests were taken over by a shard that had finished its own.${d.twice.length ? ` ${d.twice.length} ran more than once: ${some(d.twice)}.` : ''}`,
  ...(benches.length ? [`Runners: ${benches[0]} to ${benches.at(-1)} ms on the runner's own measurement (median ${benches[benches.length >> 1]}); ${paces('fast')} counted as fast, ${paces('slow')} as slow.`] : []),
  ...(fixed.length ? ['', 'On the fixed plan (the artifact store could not be used, so these shards ran their own tests and took none over):', ...fixed.map(f => `- ${f}`)] : []),
  ...(d.problems.length ? ['', 'Not green because:', ...d.problems.slice(0, 60).map(p => `- ${p}`), ...(d.problems.length > 60 ? [`- and ${d.problems.length - 60} more`] : [])] : []), ''];
console.log(lines.join('\n'));
for (const p of d.problems.slice(0, 30)) console.log(`::error title=Chat browser tests::${p.replaceAll('%', '%25').replaceAll('\r', ' ').replaceAll('\n', ' ')}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
process.exit(d.ok ? 0 : 1);
