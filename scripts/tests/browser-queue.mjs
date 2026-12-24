// #666: a shard that has finished its own tests takes over tests a slower shard has not started, and
// the gate decides from what was recorded. Pure, like browser-plan.mjs: nothing here reads a file or
// talks to GitHub, so lib/__tests__/browserTestQueue.test.ts can try all of it. run-browser-tests.mjs
// (the shards) and browser-gate.mjs (the gate) are the ones that use it.
//
// How the shards share the work. browser-plan.mjs still puts every test on exactly one shard, its
// owner, and a shard still works through its own list (longest first). What is new: before a shard
// starts a test it leaves a mark on the run (a small artifact, claim-a<attempt>-<test>), and a shard
// with nothing left of its own looks at the marks, picks a test nobody has marked, marks it, and runs
// it. Runners differ in speed by half again, so the fast ones used to sit finished while the check
// waited for the slowest one to work through a list planned for an average runner.
//
// The store gives no lock: two shards can mark the same test at the same moment and both marks are
// kept (measured: 36 jobs made the same name at once and all 36 were accepted). So the rule is by
// reading, not by refusal:
//   - the owner's mark wins. The owner marks and starts at once; it leaves a test alone only when it
//     has seen another shard's mark on it before marking it.
//   - a shard taking somebody else's test marks it, waits (SETTLE, longer than an owner needs to make
//     its mark), reads the marks again, and gives way to the owner's mark or to an earlier mark (a
//     lower artifact id) of another taker. With nothing better in sight it runs the test.
// Every doubt is settled toward running the test: the worst a lost race does is run a test twice.
// Nothing here can make a test count that did not pass: that is the gate's job (gateDecision), and it
// reads results, not marks.
//
// When the store cannot be used (no credentials, or its calls fail) a shard runs its own list, all of
// it, as it did before any of this: that is the fixed plan, and with every shard on it the run is
// exactly the earlier one.
//
// A shard says it is there with a marker (shard-a<attempt>-s<n>) before its first test, and tests are
// taken only from a shard that has left its marker in this attempt. A shard without one is not running
// (in "Re-run failed jobs": it passed last time), has not started yet, or is on the fixed plan and
// running its tests unmarked; taking from it would run a whole list twice, or one shard would redo
// the run. It does its own list when it comes, as before.
//
// Long tests go to fast runners. A test that is most of a shard's share (LONG_SHARE) on a slow runner
// is the check's time by itself, and no later help shortens a test that has started. So a shard on
// a fast runner (`pace: 'fast'`, from the runner's own short measurement) first looks for such a test
// of another shard that is not marked yet, and takes it; a shard on a slow runner (`pace: 'slow'`)
// leaves its own long test for last and gives the fast ones HOLD to come for it. Its owner still runs
// it when nobody came. This changes who runs a test, never whether it runs.
//
// Run again from the GitHub page ("Re-run failed jobs"): a shard that runs again does what it marked
// last time (its results from last time are replaced by the new ones, so each of those tests has to
// pass again), plus anything of its own still unmarked. Marks of shards that are not running again
// stand: their results stand too.

/** Artifact names may not hold ':' (a variant's name does). */
export const artifactSafe = name => name.replace(':', '--');
export const claimName = (attempt, test) => `claim-a${attempt}-${artifactSafe(test)}`;
export const shardMarker = (attempt, shard) => `shard-a${attempt}-s${shard}`;
/** How long a shard taking another's test waits before it reads the marks again (ms). */
export const SETTLE = 2000;
/**
 * Shards that go looking at the same moment spread over this many of the longest free tests, once the
 * free tests are short (under SPREAD_UNDER of the average shard's planned work): that is the end of a
 * run, when most shards finish within seconds of each other. A longer free test is taken first, by
 * whoever looks: it has to start early to end in time (in one run a slow shard took the two longest
 * free tests one after the other, 483 s, because two faster shards had each stepped past the second).
 */
export const SPREAD = 6;
export const SPREAD_UNDER = 0.2;
/** After this many failed calls in a row a shard stops asking the store. */
export const GIVE_UP = 3;
/** A test is long when it is at least this share of the average shard's planned work. */
export const LONG_SHARE = 0.6;
/** How long a shard on a slow runner waits for a fast one to take its long test (ms). */
export const HOLD = 12000;

/** The names of the long tests of a plan (see LONG_SHARE). */
export function longTests(loads) {
  const all = loads.flatMap(l => l.tests), share = all.reduce((a, t) => a + t.weight, 0) / loads.length;
  return new Set(all.filter(t => t.weight >= LONG_SHARE * share).map(t => t.name));
}

const byLongest = (a, b) => b.weight - a.weight || a.name.localeCompare(b.name);

/**
 * The run's artifact list (browser-artifacts.mjs `list()`: [{ name, job, id }]) as marks.
 * `names`: the planned tests. Marks for anything else are not ours and are left out.
 * Answers { shardOf: job -> shard number, claims: test -> [{ job, id, attempt, shard }],
 * started: attempt -> the shard numbers that left their marker in it }.
 */
export function readBoard(artifacts, names) {
  const testOf = new Map(names.map(n => [artifactSafe(n), n]));
  const shardOf = new Map(), claims = new Map();
  const started = new Map();
  for (const a of artifacts) {
    const m = /^shard-a(\d+)-s(\d+)$/.exec(a.name);
    if (!m || !a.job) continue;
    shardOf.set(a.job, Number(m[2]));
    if (!started.has(Number(m[1]))) started.set(Number(m[1]), new Set());
    started.get(Number(m[1])).add(Number(m[2]));
  }
  for (const a of artifacts) {
    const m = /^claim-a(\d+)-(.+)$/.exec(a.name), test = m && testOf.get(m[2]);
    if (!test || !a.job || !Number.isFinite(a.id)) continue;
    if (!claims.has(test)) claims.set(test, []);
    claims.get(test).push({ job: a.job, id: a.id, attempt: Number(m[1]), shard: shardOf.get(a.job) ?? null });
  }
  return { shardOf, claims, started };
}

/**
 * Who has a test: attempt by attempt, the mark of the shard whose test it is (its owner, or the shard
 * that had it in the attempt before) and otherwise the earliest mark; the last attempt with a mark
 * decides. Null when nobody has marked it. `upTo`: marks of later attempts are not looked at.
 */
export function holder(board, test, owner, upTo = Infinity) {
  const all = (board.claims.get(test) ?? []).filter(c => c.attempt <= upTo);
  let has = null;
  for (const attempt of [...new Set(all.map(c => c.attempt))].sort((a, b) => a - b)) {
    const now = all.filter(c => c.attempt === attempt).sort((a, b) => a.id - b.id);
    const prev = has;
    has = now.find(c => c.shard !== null && (c.shard === owner || c.shard === prev?.shard)) ?? now[0];
  }
  return has;
}

/** test name -> the number (from 1) of the shard that owns it. `loads` is shardLoads()'s answer. */
export const ownersOf = loads => new Map(loads.flatMap((l, i) => l.tests.map(t => [t.name, i + 1])));

/**
 * The next test for this shard, or null when there is nothing left for it.
 *   'again': it had the test in an earlier attempt of this run, and is running again
 *   'own':   its own, not marked by anyone
 *   'take':  another shard's, not marked by anyone, when that shard has left its marker in this
 *            attempt (only when this shard has nothing of the first two kinds)
 * `done`: the tests this job has already run or given way on.
 * `pace`: 'fast' (before anything else, a long test of another shard that nobody has marked), 'slow'
 * (its own long tests last), or left out.
 */
export function nextPick({ board, loads, shard, attempt, done, pace = /** @type {'fast' | 'slow' | undefined} */ (undefined) }) {
  const owners = ownersOf(loads), mine = [], free = [], far = [], long = pace ? longTests(loads) : new Set();
  for (const t of loads.flatMap(l => l.tests)) {
    if (done.has(t.name)) continue;
    const has = holder(board, t.name, owners.get(t.name));
    const owner = owners.get(t.name);
    if (!has && owner === shard) mine.push({ ...t, kind: 'own' });
    else if (!has) {
      const there = Boolean(board.started.get(attempt)?.has(owner));
      if (there) free.push({ ...t, kind: 'take' });
      // A long test is looked for in a shard's first seconds, when its owner may be a moment behind:
      // in a first attempt it does not wait for the owner's marker.
      if (long.has(t.name) && (there || attempt === 1)) far.push({ ...t, kind: 'take' });
    }
    else if (has.attempt < attempt && has.shard === shard) mine.push({ ...t, kind: 'again' });
  }
  free.sort(byLongest); far.sort(byLongest);
  // (a fast shard with a long test of its own starts with that one)
  if (pace === 'fast' && !done.size && far.length && !mine.some(t => long.has(t.name))) return far[(shard - 1) % far.length];
  if (mine.length) return mine.sort((a, b) => (pace === 'slow' ? long.has(a.name) - long.has(b.name) : 0) || byLongest(a, b))[0];
  if (!free.length) return null;
  const share = loads.reduce((a, l) => a + l.tests.reduce((b, t) => b + t.weight, 0), 0) / loads.length;
  return free[0].weight >= SPREAD_UNDER * share ? free[0] : free[(shard - 1) % Math.min(free.length, SPREAD)];
}

/**
 * For a shard that marked another shard's test and has read the marks again: does it run it?
 * No only when the marks show somebody with a better right: the shard whose test it is, or another
 * taker whose mark is earlier than ours. Our own mark not in the list yet is a doubt, so: run.
 */
export function keepsTake({ board, test, owner, attempt, job }) {
  const now = (board.claims.get(test) ?? []).filter(c => c.attempt === attempt);
  const before = holder(board, test, owner, attempt - 1);
  const ours = now.find(c => c.job === job);
  return !now.some(c => c.job !== job && ((c.shard !== null && (c.shard === owner || c.shard === before?.shard)) || (ours && c.id < ours.id)));
}

/**
 * The tests one shard runs, one at a time, as { name, kind }; the caller runs each before asking for
 * the next. `store`: browser-artifacts.mjs's artifactStore(), or null (then the fixed plan).
 * `say(text)`: what happened, for the log. `sleep(ms)`: injected so the tests need no clock.
 * kind is 'own', 'again' or 'take' as in nextPick, or 'fixed': run on the fixed plan, unmarked.
 * `status.fixed` is set to the reason when the shard goes over to the fixed plan. `pace`: see nextPick.
 */
export async function* takeTests({ store, loads, shard, attempt, sleep, say = /** @type {(text: string) => void} */ (() => {}), settle = SETTLE, status = /** @type {{ fixed?: string }} */ ({}), pace = /** @type {'fast' | 'slow' | undefined} */ (undefined), hold = HOLD }) {
  const own = [...loads[shard - 1].tests].sort(byLongest), names = loads.flatMap(l => l.tests.map(t => t.name)), owners = ownersOf(loads);
  const done = new Set(), long = longTests(loads);
  let failures = 0, fixed = null, held = false;
  const ask = async fn => { try { const v = await fn(); failures = 0; return { v }; } catch (e) { failures++; return { error: String(e?.message ?? e) }; } };
  if (!store) fixed = 'no artifact credentials in this job';
  else { const made = await ask(() => store.create(shardMarker(attempt, shard), JSON.stringify({ shard, attempt }))); if (made.error) fixed = `the artifact store did not answer (${made.error})`; }
  while (!fixed) {
    const listed = await ask(() => store.list());
    if (listed.error) { if (failures >= GIVE_UP) fixed = `the artifact store stopped answering (${listed.error})`; else await sleep(1000 * failures); continue; }
    const pick = nextPick({ board: readBoard(listed.v, names), loads, shard, attempt, done, pace });
    if (!pick) return;
    // A slow runner about to start a long test of its own, with nothing else of its own to do first:
    // it waits once, and looks again (a fast runner may have taken the test by then).
    if (pace === 'slow' && !held && !done.size && pick.kind === 'own' && long.has(pick.name)) { held = true; say(`${pick.name}: long, and this runner is slow; leaving it ${hold / 1000}s for a fast one`); await sleep(hold); continue; }
    const marked = await ask(() => store.create(claimName(attempt, pick.name), JSON.stringify({ test: pick.name, shard, attempt, kind: pick.kind })));
    if (pick.kind !== 'take') {
      // Ours by right: run it whether or not the mark could be made (unmarked, another shard may run it too).
      if (marked.error) say(`${pick.name}: could not be marked (${marked.error}); running it anyway`);
      done.add(pick.name); yield { name: pick.name, kind: pick.kind };
      if (marked.error && failures >= GIVE_UP) fixed = `the artifact store stopped answering (${marked.error})`;
      continue;
    }
    // Another shard's test. A mark that failed may still have been made (the last of its three calls
    // timing out), and a mark we cannot read back still stands: either way nobody else would run the
    // test, so we do.
    if (marked.error) say(`${pick.name}: could not be marked (${marked.error}); running it anyway`);
    else await sleep(settle);
    const again = marked.error ? marked : await ask(() => store.list());
    const keep = again.error ? true : keepsTake({ board: readBoard(again.v, names), test: pick.name, owner: owners.get(pick.name), attempt, job: store.job });
    done.add(pick.name);
    if (keep) yield { name: pick.name, kind: 'take' }; else say(`${pick.name}: another shard has it`);
    if (again.error && failures >= GIVE_UP) fixed = `the artifact store stopped answering (${again.error})`;
  }
  status.fixed = fixed;
  say(`FIXED PLAN: ${fixed}. This shard runs its own tests and takes none over.`);
  for (const t of own) if (!done.has(t.name)) { done.add(t.name); yield { name: t.name, kind: 'fixed' }; }
}

/**
 * The gate. Green only when the results recorded in this run say so:
 *   - every shard job ended in success (`needs`, GitHub's own word on the jobs);
 *   - each of the `shards` shards has handed in one results file, and it is of this run (run id), this
 *     commit (sha), this event's plan, and an attempt no later than this one. A shard that ran again
 *     hands in a new file, which replaces its old one; a shard that did not run again keeps the file,
 *     and the success, of the attempt it last ran in;
 *   - no test is recorded as failed (after its retry), on any shard, even if another shard passed it.
 *     (A test is on two shards only after a lost race or on the fixed plan. When it then failed on the
 *     shard that does not hold its mark, "Re-run failed jobs" runs that shard again without the test,
 *     its new results replace the failed record, and the gate goes green on the holder's pass: the
 *     same as running a flaky test again, which was always possible.)
 *   - every planned test has a recorded pass (first try or retry). A quarantined test has to have
 *     run, as before: its failure does not count, its absence does;
 *   - nothing was run that is not in the plan (the shards and the gate would then disagree on the plan).
 * `planned`: [{ name, quarantine }] from the manifest, for this event. `files`: [{ file, data }].
 * Answers { ok, problems: [text], passed, planned, twice } (twice: tests with more than one record).
 */
export function gateDecision({ planned, shards, files, run, needs }) {
  const problems = [], records = new Map(), seen = new Map();
  if (needs !== 'success') problems.push(`the shard jobs ended in "${needs}", not success`);
  for (const { file, data } of files) {
    const where = `${file}:`;
    if (!data || typeof data !== 'object' || !Array.isArray(data.results) || !Array.isArray(data.shard)) { problems.push(`${where} not a results file`); continue; }
    const [i, n] = data.shard;
    if (n !== shards || !Number.isInteger(i) || i < 1 || i > shards) { problems.push(`${where} is for shard ${i}/${n}, and this run has ${shards} shards`); continue; }
    if (seen.has(i)) { problems.push(`${where} a second results file for shard ${i} (${seen.get(i)} is the other)`); continue; }
    seen.set(i, file);
    if (String(data.runId) !== String(run.id)) problems.push(`${where} from run ${data.runId}, not this run (${run.id})`);
    if (data.sha !== run.sha) problems.push(`${where} from commit ${data.sha}, not this commit (${run.sha})`);
    if (data.event !== run.event) problems.push(`${where} planned for "${data.event}", not "${run.event}"`);
    if (!Number.isInteger(data.runAttempt) || data.runAttempt < 1 || data.runAttempt > run.attempt) problems.push(`${where} from attempt ${data.runAttempt}; this is attempt ${run.attempt}`);
    if (String(data.runId) !== String(run.id) || data.sha !== run.sha || data.event !== run.event) continue; // its results count for nothing
    for (const r of data.results) { if (!records.has(r.name)) records.set(r.name, []); records.get(r.name).push({ status: r.status, shard: i }); }
  }
  for (let i = 1; i <= shards; i++) if (!seen.has(i)) problems.push(`shard ${i} handed in no results`);
  const names = new Set(planned.map(t => t.name));
  for (const [name, recs] of records) {
    if (!names.has(name)) problems.push(`${name} was run (shard ${recs.map(r => r.shard).join(', ')}) and is not in the plan`);
    for (const r of recs) if (r.status === 'fail') problems.push(`${name} failed on shard ${r.shard}`);
  }
  let passed = 0;
  for (const t of planned) {
    const recs = records.get(t.name) ?? [];
    if (recs.some(r => r.status === 'pass' || r.status === 'flaky')) passed++;
    else if (t.quarantine && recs.some(r => r.status === 'quarantined-fail')) passed++;
    else if (!recs.length) problems.push(`${t.name} was never run`);
    else if (!recs.some(r => r.status === 'fail')) problems.push(`${t.name} has no pass (recorded: ${recs.map(r => r.status).join(', ')})`);
  }
  return { ok: problems.length === 0, problems, passed, planned: planned.length, twice: [...records].filter(([, r]) => r.length > 1).map(([name]) => name).sort() };
}
