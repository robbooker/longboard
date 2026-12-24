// Which chat browser tests run for an event, and on which shard. Pure: no files read, nothing started,
// so lib/__tests__/browserTestPlan.test.ts can try it. run-browser-tests.mjs is the one that uses it.

/** A manifest entry's name as it is reported: <name>, or <name>:<variant>. */
export const fullName = t => (t.variant ? `${t.name}:${t.variant}` : t.name);

/** `only: 'main'` tests run for these events (a push, or a run started by hand); every other event is planned like a pull request. */
export const runsOnMain = event => event === 'push' || event === 'workflow_dispatch';

/**
 * Stops on a manifest mistake in `only` or `coveredBy` (see the manifest's header): `only` is 'main' or
 * left out; an `only: 'main'` entry names, in `coveredBy`, the entries that make its checks on every
 * pull request, each of them a real entry that is not retired and not itself `only`.
 */
export function checkOnly(tests) {
  const byName = new Map(tests.map(t => [fullName(t), t]));
  for (const t of tests) {
    const name = fullName(t);
    if (t.only !== undefined && t.only !== 'main') throw Error(`${name}: only: ${JSON.stringify(t.only)} is not known (the one value is 'main')`);
    if (t.only === undefined) { if (t.coveredBy !== undefined) throw Error(`${name}: coveredBy is for only: 'main' entries`); continue; }
    if (!Array.isArray(t.coveredBy) || !t.coveredBy.length) throw Error(`${name}: only: 'main' needs coveredBy, the entries that make its checks on every pull request`);
    for (const other of t.coveredBy) {
      const o = byName.get(other);
      if (!o) throw Error(`${name}: coveredBy names ${JSON.stringify(other)}, which is not in the manifest`);
      if (o.retired) throw Error(`${name}: coveredBy names ${other}, which is retired`);
      if (o.only !== undefined) throw Error(`${name}: coveredBy names ${other}, which does not run on pull requests either`);
    }
  }
}

/**
 * What runs. `entries`: the manifest's entries with `name` already the full name (and `test` the file's
 * name for a variant) and a `weight`. `named`: the names given on the command line (none: everything).
 * `held` are the only: 'main' tests left out for this event; naming one runs it whatever the event.
 */
export function chooseTests(entries, { event = '', named = new Set() } = {}) {
  const selected = entries.filter(t => !named.size || named.has(t.name) || named.has(t.test));
  const held = selected.filter(t => !t.retired && t.only === 'main' && !runsOnMain(event) && !named.has(t.name));
  return { selected, held, runnable: selected.filter(t => !t.retired && !held.includes(t)), retired: selected.filter(t => t.retired) };
}

/**
 * The tests an event's run has to pass, by full name, straight from the manifest: what the gate
 * (browser-gate.mjs) holds the shards' results against. { name, quarantine } each.
 */
export function plannedTests(tests, event) {
  checkOnly(tests);
  return chooseTests(tests.map(t => ({ ...t, test: t.name, name: fullName(t) })), { event }).runnable.map(t => ({ name: t.name, quarantine: t.quarantine }));
}

/** Longest-first onto the lightest shard: deterministic, and every test lands on exactly one shard. */
export function shardLoads(runnable, count) {
  const loads = Array.from({ length: count }, () => ({ total: 0, tests: [] }));
  for (const t of [...runnable].sort((a, b) => b.weight - a.weight || a.name.localeCompare(b.name))) {
    const lightest = loads.reduce((a, b) => (b.total < a.total ? b : a));
    lightest.total += t.weight; lightest.tests.push(t);
  }
  return loads;
}
