#!/usr/bin/env node
// "Chat size budget", for a run started by a label or a description edit: finds the sizes already
// measured for this commit, so the run does not build the branch and main a second time. A label or
// a "Size note:" line changes what the comparison allows, never the sizes.
//
//   node scripts/size/find-measurements.mjs      (in the workflow; reads the environment below)
// GH_TOKEN (actions: read), GITHUB_REPOSITORY, GITHUB_RUN_ID, HEAD_SHA (the pull request's head commit).
// Writes to $GITHUB_OUTPUT: run=<id> (the run whose chat-sizes-* files to download), or wait=true
// (this commit is still being measured; that run reads the label and the description itself when it
// compares). Exits 1 when the commit was never measured: its own run failed or was cancelled, and a
// label cannot make up for that.
import { appendFileSync } from 'node:fs';

export const BRANCH = 'chat-sizes-branch', MAIN = 'chat-sizes-main';

/**
 * Pure. `runs`: this workflow's runs for the commit, [{ id, status, created_at }]. `artifactsOf`:
 * run id -> [{ name, expired }]. `self`: this run's id.
 * -> { run: id }   the newest run that holds the measurements
 *    { wait: true } none does, and another run for the commit has not finished
 *    { missing: true } none does and none will
 */
export function chooseMeasurements(runs, artifactsOf, self) {
  const others = runs.filter(r => String(r.id) !== String(self)).sort((a, b) => String(b.created_at).localeCompare(String(a.created_at)) || Number(b.id) - Number(a.id));
  for (const r of others) {
    const names = new Set((artifactsOf.get(r.id) ?? []).filter(a => !a.expired).map(a => a.name));
    // Both sides, or the branch alone once that run is over (main did not build there: the comparison
    // says so, as it does in that run). A run still going with one side so far is not taken half done.
    if (names.has(BRANCH) && (names.has(MAIN) || r.status === 'completed')) return { run: r.id };
  }
  if (others.some(r => r.status !== 'completed')) return { wait: true };
  return { missing: true };
}

async function main() {
  const { GH_TOKEN: token, GITHUB_REPOSITORY: repo, GITHUB_RUN_ID: self, HEAD_SHA: sha, GITHUB_OUTPUT: out } = process.env;
  if (!token || !repo || !self || !/^[0-9a-f]{40}$/.test(sha ?? '')) throw Error('GH_TOKEN, GITHUB_REPOSITORY, GITHUB_RUN_ID or HEAD_SHA is missing');
  const api = async path => {
    const res = await fetch(`https://api.github.com/repos/${repo}/${path}`, { headers: { authorization: `Bearer ${token}`, accept: 'application/vnd.github+json' } });
    if (!res.ok) throw Error(`GitHub answered ${res.status} for ${path}`);
    return res.json();
  };
  const runs = (await api(`actions/workflows/chat-size-budget.yml/runs?head_sha=${sha}&per_page=100`)).workflow_runs
    .filter(r => r.head_sha === sha).map(r => ({ id: r.id, status: r.status, created_at: r.created_at }));
  const artifactsOf = new Map();
  for (const r of runs) if (String(r.id) !== String(self)) artifactsOf.set(r.id, (await api(`actions/runs/${r.id}/artifacts?per_page=100`)).artifacts);
  const choice = chooseMeasurements(runs, artifactsOf, self);
  if (choice.run) { console.log(`Using the sizes measured in run ${choice.run} for ${sha}.`); if (out) appendFileSync(out, `run=${choice.run}\n`); return; }
  if (choice.wait) { console.log(`${sha} is still being measured. That run reads the label and the description when it compares, so there is nothing to do here.`); if (out) appendFileSync(out, 'wait=true\n'); return; }
  console.error(`No run measured ${sha}: its "Chat size budget" run failed or was cancelled. Fix or re-run that one; a label or a note does not replace the measurement.`);
  process.exit(1);
}

if (import.meta.url === `file://${process.argv[1]}`) main().catch(error => { console.error(String(error.message || error)); process.exit(1); });
