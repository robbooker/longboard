#!/usr/bin/env node
// The "Chat browser tests" gate (#666): reads the results every shard handed in and decides, by
// browser-queue.mjs's gateDecision, whether the run is green. The shards share their work as they go
// (a free shard takes over tests a slower one has not started), so "every shard passed" no longer
// says that every test ran: this does, from the manifest's plan and the recorded results.
//
//   node scripts/tests/browser-gate.mjs --results DIR --shards N --event NAME --needs RESULT
//     N        how many shards the run has (the workflow's matrix)
//     DIR      holds one folder per shard and attempt (browser-test-results-<n>-a<attempt>) with its
//              results.json: after "Re-run failed jobs" a shard that ran again has one for each attempt
//              it ran in, and gateDecision judges each test by the last attempt it was run in
//     RESULT   needs.shard.result
// GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT and GITHUB_SHA say which run this is. Exit code 1 when not green.
import { appendFileSync, existsSync, readFileSync, readdirSync } from 'node:fs';
import { join } from 'node:path';
import { TESTS } from './browser-manifest.mjs';
import { plannedTests } from './browser-plan.mjs';
import { gateDecision } from './browser-queue.mjs';

const args = process.argv.slice(2);
const opt = name => { const i = args.indexOf(name); if (i < 0 || args[i + 1] === undefined) { console.error(`${name} is missing`); process.exit(1); } return args[i + 1]; };
const dir = opt('--results'), shards = Number(opt('--shards')), event = opt('--event'), needs = opt('--needs');
const run = { id: process.env.GITHUB_RUN_ID, attempt: Number(process.env.GITHUB_RUN_ATTEMPT), sha: process.env.GITHUB_SHA, event };
if (!run.id || !run.sha || !Number.isInteger(run.attempt) || !Number.isInteger(shards) || shards < 1) { console.error('which run this is could not be told (GITHUB_RUN_ID, GITHUB_RUN_ATTEMPT, GITHUB_SHA, --shards)'); process.exit(1); }

const files = (existsSync(dir) ? readdirSync(dir) : []).sort().map(folder => {
  const file = join(folder, 'results.json');
  try { return { file, data: JSON.parse(readFileSync(join(dir, file), 'utf8')) }; } catch { return { file, data: null }; }
});
// --shards is the workflow's own count; gateDecision refuses a file that says another ("shard i of N").
const d = gateDecision({ planned: plannedTests(TESTS, event), shards, files, run, needs });
const took = new Set(files.flatMap(f => (f.data?.results ?? []).filter(r => r.kind === 'take').map(r => r.name)));
// Shards on the fixed plan, by reason: "no artifact credentials in this job: shards 1, 2, 3".
const reasons = new Map();
for (const f of files) if (f.data?.fixed) reasons.set(f.data.fixed, [...(reasons.get(f.data.fixed) ?? []), f.data.shard?.[0]]);
const fixed = [...reasons].map(([why, list]) => `${why}: shard ${[...new Set(list)].sort((a, b) => a - b).join(', ')}`);
const some = (list, n = 12) => list.length > n ? `${list.slice(0, n).join(', ')} and ${list.length - n} more` : list.join(', ');
const lines = [`### Chat browser tests: ${d.ok ? 'passed' : 'FAILED'}`, '',
  `${d.passed} of ${d.planned} planned tests have a recorded pass in this run (run ${run.id}, attempt ${run.attempt}, ${run.sha.slice(0, 9)}, planned as ${event}).`,
  `${took.size} tests were taken over by a shard that had finished its own.${d.twice.length ? ` ${d.twice.length} ran more than once: ${some(d.twice)}.` : ''}`,
  ...(d.again.length ? [`${d.again.length} were run again in a later attempt, and that attempt's result is the one that counts: ${some(d.again)}.`] : []),
  ...(fixed.length ? ['', 'On the fixed plan (the artifact store could not be used, so these shards ran their own tests and took none over):', ...fixed.map(f => `- ${f}`)] : []),
  ...(d.problems.length ? ['', 'Not green because:', ...d.problems.slice(0, 60).map(p => `- ${p}`), ...(d.problems.length > 60 ? [`- and ${d.problems.length - 60} more`] : [])] : []), ''];
console.log(lines.join('\n'));
for (const p of d.problems.slice(0, 30)) console.log(`::error title=Chat browser tests::${p.replaceAll('%', '%25').replaceAll('\r', ' ').replaceAll('\n', ' ')}`);
if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, lines.join('\n') + '\n');
process.exit(d.ok ? 0 : 1);
