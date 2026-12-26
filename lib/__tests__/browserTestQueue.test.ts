import { describe, expect, it } from "vitest";
import { TESTS } from "../../scripts/tests/browser-manifest.mjs";
import { fullName, plannedTests, shardLoads } from "../../scripts/tests/browser-plan.mjs";
import { artifactSafe, claimName, gateDecision, holder, keepsTake, nextPick, readBoard, shardMarker, takeTests, GIVE_UP, SPREAD } from "../../scripts/tests/browser-queue.mjs";
import { backendIds, oneFileZip } from "../../scripts/tests/browser-artifacts.mjs";

// #666: how the shards of the chat browser tests share their work, and what the gate asks before it
// goes green (scripts/tests/browser-queue.mjs). Nothing is started and GitHub is not asked: the
// artifact store is a stand-in that, like the real one, keeps two marks with the same name.

type T = { name: string; weight: number };
type Load = { total: number; tests: T[] };
type Art = { name: string; job: string; id: number };
type Store = { job: string; create: (name: string, text: string) => Promise<void>; list: () => Promise<Art[]> };

const tests = (n: number): T[] => Array.from({ length: n }, (_, i) => ({ name: `t${String(i).padStart(3, "0")}`, weight: 10 + ((i * 37) % 90) }));
const sorted = (v: string[]) => [...v].sort();

/** A clock the test moves: `sleep` waits on it, `run` moves it on whenever everyone is waiting. */
function clock() {
  let now = 0;
  const timers: { at: number; go: () => void }[] = [];
  const sleep = (ms: number) => new Promise<void>((r) => timers.push({ at: now + ms, go: r }));
  async function run(all: Promise<unknown>[]) {
    let done = false, failed: unknown = null;
    Promise.all(all).then(() => (done = true), (e) => { failed = e; done = true; });
    while (!done) {
      await new Promise((r) => setImmediate(r));
      if (done) break;
      if (!timers.length) throw Error("everyone is waiting and no timer is set");
      timers.sort((a, b) => a.at - b.at);
      const t = timers.shift()!;
      now = t.at; t.go();
    }
    if (failed) throw failed;
  }
  return { sleep, run, now: () => now };
}

/** The run's artifacts. Like the real store it has no lock: a name made twice is there twice. */
function stores(sleep: (ms: number) => Promise<void>, { fails = () => false }: { fails?: (job: string, call: string, name?: string) => boolean } = {}) {
  const all: Art[] = [];
  let seq = 0;
  const of = (job: string): Store => ({
    job,
    async create(name) { await sleep(300); if (fails(job, "create", name)) throw Error("503"); const id = ++seq; await sleep(300); all.push({ name, job, id }); },
    async list() { await sleep(200); if (fails(job, "list")) throw Error("503"); return all.map((a) => ({ ...a })); },
  });
  return { all, of };
}

/** One attempt of a run: the given shards each work until takeTests has nothing more for them. */
async function attempt(loads: Load[], { number = 1, shards = loads.map((_, i) => i + 1), speed = () => 1, startAt = () => 0, store, c, noStore = [] as number[], dies = () => false }:
  { number?: number; shards?: number[]; speed?: (shard: number) => number; startAt?: (shard: number) => number; store: ReturnType<typeof stores>; c: ReturnType<typeof clock>; noStore?: number[]; dies?: (shard: number, test: string) => boolean }) {
  const ran: { shard: number; name: string; kind: string; at: number }[] = [], said: string[] = [], status = new Map<number, { fixed?: string }>();
  const weight = new Map(loads.flatMap((l) => l.tests.map((t) => [t.name, t.weight] as const)));
  await c.run(shards.map(async (shard) => {
    await c.sleep(startAt(shard) * 1000);
    status.set(shard, {});
    for await (const t of takeTests({ store: noStore.includes(shard) ? null : store.of(`job-${number}-${shard}`), loads, shard, attempt: number, sleep: c.sleep, say: (s: string) => said.push(`${shard}: ${s}`), status: status.get(shard) })) {
      if (dies(shard, t.name)) return; // the runner is lost: marked, not run, nothing handed in
      ran.push({ shard, name: t.name, kind: t.kind, at: c.now() });
      await c.sleep(weight.get(t.name)! * speed(shard) * 1000);
    }
  }));
  return { ran, said, status, end: c.now() };
}
const counts = (ran: { name: string }[]) => { const m = new Map<string, number>(); for (const r of ran) m.set(r.name, (m.get(r.name) ?? 0) + 1); return m; };

describe("names of the marks", () => {
  it("no two tests of the manifest get the same mark, and a mark is a name an artifact may have", () => {
    const names = (TESTS as { name: string; variant?: string }[]).map(fullName);
    expect(new Set(names.map(artifactSafe)).size).toBe(new Set(names).size);
    for (const n of names) expect(claimName(1, n)).toMatch(/^claim-a1-[\w.-]+$/);
    expect(shardMarker(2, 7)).toBe("shard-a2-s7");
  });
  it("the job's ids are read from its token, and a broken token gives none", () => {
    const token = `h.${Buffer.from(JSON.stringify({ scp: "Actions.Other Actions.Results:run-1:job-9" })).toString("base64url")}.s`;
    expect(backendIds(token)).toEqual({ run: "run-1", job: "job-9" });
    expect(backendIds("not a token")).toBeNull();
    expect(backendIds(`h.${Buffer.from(JSON.stringify({ scp: "Actions.Other" })).toString("base64url")}.s`)).toBeNull();
  });
  it("a mark is a zip with one stored file", () => {
    const zip = oneFileZip("claim.json", '{"a":1}');
    expect(zip.readUInt32LE(0)).toBe(0x04034b50);
    expect(zip.subarray(30 + 10, 30 + 10 + 7).toString()).toBe('{"a":1}');
    expect(zip.readUInt32LE(zip.length - 22)).toBe(0x06054b50);
  });
});

describe("who has a test", () => {
  const loads: Load[] = [{ total: 0, tests: [{ name: "a", weight: 50 }, { name: "b", weight: 30 }] }, { total: 0, tests: [{ name: "c", weight: 40 }] }, { total: 0, tests: [{ name: "d", weight: 20 }] }];
  const names = ["a", "b", "c", "d"];
  const marks = (...list: [string, string, number][]): Art[] => list.map(([name, job, id]) => ({ name, job, id }));
  const shardsOf = marks(["shard-a1-s1", "j1", 1], ["shard-a1-s2", "j2", 2], ["shard-a1-s3", "j3", 3]);

  it("nobody, when there is no mark; marks for tests that are not planned are not read", () => {
    const board = readBoard([...shardsOf, { name: "claim-a1-zzz", job: "j1", id: 9 }, { name: "browser-test-logs-1", job: "j1", id: 10 }], names);
    expect(holder(board, "a", 1)).toBeNull();
    expect(board.claims.size).toBe(0);
  });
  it("the owner's mark wins over an earlier mark of a shard taking it", () => {
    const board = readBoard([...shardsOf, ...marks(["claim-a1-c", "j3", 10], ["claim-a1-c", "j2", 11])], names);
    expect(holder(board, "c", 2)?.shard).toBe(2);
    expect(keepsTake({ board, test: "c", owner: 2, attempt: 1, job: "j3" })).toBe(false);
  });
  it("of two shards taking the same test the earlier mark has it, and each of them reads it that way", () => {
    const board = readBoard([...shardsOf, ...marks(["claim-a1-c", "j3", 10], ["claim-a1-c", "j1", 12])], names);
    expect(holder(board, "c", 2)?.shard).toBe(3);
    expect(keepsTake({ board, test: "c", owner: 2, attempt: 1, job: "j3" })).toBe(true);
    expect(keepsTake({ board, test: "c", owner: 2, attempt: 1, job: "j1" })).toBe(false);
  });
  it("a shard whose own mark is not in the list yet runs the test: a doubt is settled toward running", () => {
    const board = readBoard([...shardsOf, ...marks(["claim-a1-c", "j3", 10])], names);
    expect(keepsTake({ board, test: "c", owner: 2, attempt: 1, job: "j1" })).toBe(true);
    expect(keepsTake({ board: readBoard(shardsOf, names), test: "c", owner: 2, attempt: 1, job: "j1" })).toBe(true);
  });
  it("its own tests first, longest first; another shard's only when it has none left", () => {
    const board = readBoard(shardsOf, names), ask = (shard: number, done: string[] = []) => nextPick({ board, loads, shard, attempt: 1, done: new Set(done) });
    expect(ask(1)).toMatchObject({ name: "a", kind: "own" });
    expect(ask(1, ["a"])).toMatchObject({ name: "b", kind: "own" });
    expect(ask(1, ["a", "b"])).toMatchObject({ kind: "take" });
    expect(ask(3, ["d"])?.kind).toBe("take");
    expect(nextPick({ board: readBoard([...shardsOf, ...marks(["claim-a1-a", "j1", 5], ["claim-a1-b", "j1", 6], ["claim-a1-c", "j2", 7])], names), loads, shard: 3, attempt: 1, done: new Set(["d"]) })).toBeNull();
  });
  it("shards that look at the same moment do not all go for the same test", () => {
    // short tests free (the end of a run): the shards spread over the longest few
    const many: Load[] = Array.from({ length: 12 }, (_, i) => ({ total: 0, tests: i < 2 ? tests(20).slice(i * 10, i * 10 + 10).map((t) => ({ ...t, weight: 5 + (t.weight % 7) })) : [] }));
    many[2] = { total: 0, tests: [{ name: "running", weight: 3000 }] }; // the plan's weight is elsewhere, and under way
    const board = readBoard([{ name: "shard-a1-s1", job: "j1", id: 3 }, { name: "shard-a1-s2", job: "j2", id: 4 }, { name: "shard-a1-s3", job: "j3", id: 1 }, { name: "claim-a1-running", job: "j3", id: 2 }], many.flatMap((l) => l.tests.map((t) => t.name)));
    const picks = Array.from({ length: 9 }, (_, i) => nextPick({ board, loads: many, shard: i + 4, attempt: 1, done: new Set() })!.name);
    expect(new Set(picks).size).toBe(SPREAD);
  });
  it("but a long free test is taken first, by whichever shard looks", () => {
    const many: Load[] = [{ total: 0, tests: [{ name: "big", weight: 200 }, { name: "mid", weight: 120 }, ...tests(8)] }, ...Array.from({ length: 5 }, () => ({ total: 0, tests: [] as T[] }))];
    const names = many[0].tests.map((t) => t.name);
    const there = { name: "shard-a1-s1", job: "j1", id: 1 };
    for (const shard of [2, 3, 4, 5, 6]) expect(nextPick({ board: readBoard([there], names), loads: many, shard, attempt: 1, done: new Set() })!.name).toBe("big");
    // nothing is taken from a shard that has not left its marker
    expect(nextPick({ board: readBoard([], names), loads: many, shard: 4, attempt: 1, done: new Set() })).toBeNull();
    const next = readBoard([there, { name: "shard-a1-s2", job: "j2", id: 2 }, { name: "claim-a1-big", job: "j2", id: 3 }], names);
    expect(nextPick({ board: next, loads: many, shard: 5, attempt: 1, done: new Set() })!.name).toBe("mid");
  });
  it("a mark left by an own test's taker is respected by the owner", () => {
    const board = readBoard([...shardsOf, ...marks(["claim-a1-a", "j3", 10])], names);
    expect(nextPick({ board, loads, shard: 1, attempt: 1, done: new Set() })).toMatchObject({ name: "b", kind: "own" });
  });
  it("run again: a shard does what it had last time; what a shard that is not running again had stays with it", () => {
    // attempt 1: shard 3 took b (shard 1's) and ran its own d; shard 1 ran a; shard 2 ran c.
    const first = [...shardsOf, ...marks(["claim-a1-a", "j1", 10], ["claim-a1-c", "j2", 11], ["claim-a1-d", "j3", 12], ["claim-a1-b", "j3", 13])];
    const again = [...first, ...marks(["shard-a2-s3", "k3", 20])];
    const board = readBoard(again, names);
    const three = nextPick({ board, loads, shard: 3, attempt: 2, done: new Set() });
    expect(three).toMatchObject({ kind: "again" });
    expect(["b", "d"]).toContain(three!.name);
    expect(nextPick({ board, loads, shard: 3, attempt: 2, done: new Set(["b", "d"]) })).toBeNull();
    // and shard 1, were it running again, would not redo b: shard 3 has it
    expect(nextPick({ board, loads, shard: 1, attempt: 2, done: new Set(["a"]) })).toBeNull();
    // once shard 3 has marked b in attempt 2 it still has it (the shard that had it before has the right)
    const later = readBoard([...again, ...marks(["claim-a2-b", "k3", 21])], names);
    expect(holder(later, "b", 1)).toMatchObject({ shard: 3, attempt: 2 });
  });
});

describe("a whole run, shards working side by side", () => {
  const plan = tests(60), loads = shardLoads(plan, 6) as Load[], all = sorted(plan.map((t) => t.name));

  it("every test is run once, whatever the runners' speeds, and a slow shard's tests are taken over", async () => {
    for (const slow of [1, 4, 6]) {
      const c = clock(), store = stores(c.sleep);
      const { ran } = await attempt(loads, { store, c, speed: (s) => (s === slow ? 2.5 : 0.8), startAt: (s) => s * 3 });
      expect(sorted(ran.map((r) => r.name))).toEqual(all);
      const taken = ran.filter((r) => r.kind === "take");
      expect(taken.length).toBeGreaterThan(0);
      expect(taken.every((r) => loads[slow - 1].tests.some((t) => t.name === r.name) || r.shard !== slow)).toBe(true);
    }
  });
  it("is shorter than the fixed plan when one runner is slow, and the fixed plan is what it was", async () => {
    const speed = (s: number) => (s === 2 ? 1.6 : 0.9);
    const c1 = clock(), shared = await attempt(loads, { store: stores(c1.sleep), c: c1, speed });
    const c2 = clock(), fixed = await attempt(loads, { store: stores(c2.sleep), c: c2, speed, noStore: [1, 2, 3, 4, 5, 6] });
    expect(shared.end).toBeLessThan(fixed.end * 0.85);
    // without the store every shard runs exactly its own list: the plan of before
    for (const [i, l] of loads.entries()) expect(sorted(fixed.ran.filter((r) => r.shard === i + 1).map((r) => r.name))).toEqual(sorted(l.tests.map((t) => t.name)));
    expect(fixed.ran.every((r) => r.kind === "fixed")).toBe(true);
    expect([...fixed.status.values()].every((s) => s.fixed)).toBe(true);
  });
  it("shards that all go looking at once still run each test once", async () => {
    // one shard holds everything; fourteen have nothing of their own and start in the same instant,
    // more of them than the tests they spread over: several mark the same test, one of them runs it
    const lopsided: Load[] = [{ total: 0, tests: plan }, ...Array.from({ length: 14 }, () => ({ total: 0, tests: [] as T[] }))];
    const c = clock(), store = stores(c.sleep), { ran, said } = await attempt(lopsided, { store, c });
    expect(sorted(ran.map((r) => r.name))).toEqual(all);
    expect(new Set(ran.filter((r) => r.kind === "take").map((r) => r.shard)).size).toBe(14);
    expect(said.filter((s) => s.includes("another shard has it")).length).toBeGreaterThan(0);
    expect(store.all.filter((a) => a.name.startsWith("claim-")).length).toBeGreaterThan(plan.length);
  });
  it("a store that fails now and then never leaves a test out (a test may run twice)", async () => {
    for (const seed of [1, 2, 3, 4, 5]) {
      let x = seed * 7919;
      const flaky = () => (x = (x * 1103515245 + 12345) % 2147483648) / 2147483648 < 0.25;
      const c = clock(), { ran } = await attempt(loads, { store: stores(c.sleep, { fails: flaky }), c, speed: (s) => 0.7 + s * 0.15 });
      expect(sorted([...counts(ran).keys()])).toEqual(all);
    }
  });
  it("a shard with no credentials runs its own list in full, and nobody runs its tests a second time", async () => {
    const c = clock(), { ran, status } = await attempt(loads, { store: stores(c.sleep), c, noStore: [3], speed: (s) => (s === 3 ? 2 : 1) });
    expect(sorted(ran.map((r) => r.name))).toEqual(all);
    expect(sorted(ran.filter((r) => r.shard === 3).map((r) => r.name))).toEqual(sorted(loads[2].tests.map((t) => t.name)));
    expect(status.get(3)?.fixed).toMatch(/no artifact credentials/);
    expect(status.get(1)?.fixed).toBeUndefined();
  });
  it("a store that stops answering part of the way: each shard goes over to its own list, and says so", async () => {
    const c = clock(), store = stores(c.sleep, { fails: () => c.now() > 60000 });
    const { ran, status, said } = await attempt(loads, { store, c });
    expect(sorted([...counts(ran).keys()])).toEqual(all);
    expect([...status.values()].filter((s) => s.fixed).length).toBeGreaterThan(0);
    expect(said.some((s) => s.includes("FIXED PLAN"))).toBe(true);
    // after it stopped, nobody took over a test it could not mark more than GIVE_UP times
    expect(ran.filter((r) => r.kind === "take" && r.at > 60000 + 5000).length).toBeLessThanOrEqual(6 * GIVE_UP);
  });
  it("a store that never answers: exactly the fixed plan", async () => {
    const c = clock(), { ran, status } = await attempt(loads, { store: stores(c.sleep, { fails: () => true }), c });
    expect(sorted(ran.map((r) => r.name))).toEqual(all);
    for (const [i, l] of loads.entries()) expect(sorted(ran.filter((r) => r.shard === i + 1).map((r) => r.name))).toEqual(sorted(l.tests.map((t) => t.name)));
    expect([...status.values()].every((s) => /did not answer/.test(s.fixed ?? ""))).toBe(true);
  });
  it("a shard that has not started is left its tests: it runs its list when it comes, as before", async () => {
    const c = clock(), { ran } = await attempt(loads, { store: stores(c.sleep), c, startAt: (s) => (s === 5 ? 10000 : 0) });
    expect(sorted(ran.map((r) => r.name))).toEqual(all);
    expect(sorted(ran.filter((r) => r.shard === 5).map((r) => r.name))).toEqual(sorted(loads[4].tests.map((t) => t.name)));
  });
  it("a shard that started and was then lost: the tests it had not marked are taken by the others", async () => {
    let started = 0;
    const c = clock(), { ran } = await attempt(loads, { store: stores(c.sleep), c, dies: (shard) => shard === 2 && ++started > 2 });
    const left = loads[1].tests.map((t) => t.name).filter((n) => !ran.some((r) => r.name === n));
    expect(left.length).toBe(1); // the one it had marked when it was lost: only running that job again brings it back
    expect(ran.filter((r) => r.kind === "take" && loads[1].tests.some((t) => t.name === r.name)).length).toBe(loads[1].tests.length - 3);
  });
  it("run again after a shard was lost: it redoes what it had marked, the others have nothing to do", async () => {
    const c = clock(), store = stores(c.sleep);
    let started = 0; // shard 4's runner is lost as it starts its fourth test: four marked, three run
    const first = await attempt(loads, { store, c, speed: (s) => (s === 4 ? 0.5 : 1), dies: (shard) => shard === 4 && ++started > 3 });
    const had = sorted(store.all.filter((a) => a.job === "job-1-4" && a.name.startsWith("claim-")).map((a) => a.name.replace("claim-a1-", "")));
    expect(had.length).toBe(4);
    expect(sorted(first.ran.filter((r) => r.shard === 4).map((r) => r.name)).length).toBe(3);
    // "Re-run failed jobs": only shard 4 runs again. It runs all four it had marked, and nothing else.
    const second = await attempt(loads, { number: 2, shards: [4], store, c });
    expect(sorted(second.ran.map((r) => r.name))).toEqual(had);
    expect(second.ran.every((r) => r.kind === "again")).toBe(true);
    // The same when the first attempt left no marks at all (every shard on the fixed plan): the one
    // shard that runs again does its own list and does not take the other shards' tests, though unmarked.
    const bare = stores(c.sleep);
    const alone = await attempt(loads, { number: 2, shards: [4], store: bare, c });
    expect(sorted(alone.ran.map((r) => r.name))).toEqual(sorted(loads[3].tests.map((t) => t.name)));
    // "Re-run all jobs": every shard redoes what it had last, so everything runs again, once.
    const third = await attempt(loads, { number: 3, store, c });
    expect(sorted(third.ran.map((r) => r.name))).toEqual(all);
    // and with no marks from before, all shards running again share the work as in a first attempt
    const fresh = await attempt(loads, { number: 3, store: bare, c, speed: (s) => (s === 2 ? 3 : 1) });
    expect(sorted([...counts(fresh.ran).keys()])).toEqual(all);
    expect(fresh.ran.filter((r) => r.kind === "take").length).toBeGreaterThan(0);
  });
});

describe("the gate", () => {
  const manifest = [{ name: "chat-a" }, { name: "chat-b" }, { name: "chat-c", variant: "x" }, { name: "chat-q", quarantine: "known" }, { name: "chat-old", retired: "gone" }, { name: "chat-c", variant: "long", only: "main", coveredBy: ["chat-c:x"] }];
  const planned = plannedTests(manifest, "pull_request");
  const run = { id: "900", attempt: 1, sha: "abc", event: "pull_request" };
  const file = (shard: number, results: [string, string][], more: object = {}) => ({ file: `browser-test-results-${shard}/results.json`, data: { shard: [shard, 2], runId: "900", runAttempt: 1, sha: "abc", event: "pull_request", results: results.map(([name, status]) => ({ name, status })), ...more } });
  const green = [file(1, [["chat-a", "pass"], ["chat-b", "flaky"]]), file(2, [["chat-c:x", "pass"], ["chat-q", "quarantined-fail"]])];
  const decide = (files: { file: string; data: unknown }[], more: object = {}) => gateDecision({ planned, shards: 2, files, run, needs: "success", ...more });

  it("the plan is the manifest's: not the retired test, not the main-only one on a pull request", () => {
    expect(planned.map((t: { name: string }) => t.name)).toEqual(["chat-a", "chat-b", "chat-c:x", "chat-q"]);
    expect(plannedTests(manifest, "push").map((t: { name: string }) => t.name)).toContain("chat-c:long");
    expect(plannedTests(TESTS, "pull_request").length).toBeGreaterThan(200);
  });
  it("green when every planned test has a pass in this run (a pass on the retry counts, as before)", () => {
    expect(decide(green)).toMatchObject({ ok: true, problems: [], passed: 4, planned: 4 });
  });
  it("red when a test failed", () => {
    const d = decide([file(1, [["chat-a", "pass"], ["chat-b", "fail"]]), green[1]]);
    expect(d.ok).toBe(false);
    expect(d.problems).toEqual(["chat-b failed on shard 1"]);
  });
  it("red when a test failed on one shard although another shard passed it", () => {
    const d = decide([file(1, [["chat-a", "pass"], ["chat-b", "fail"]]), file(2, [["chat-c:x", "pass"], ["chat-q", "pass"], ["chat-b", "pass"]])]);
    expect(d.ok).toBe(false);
    expect(d.problems).toEqual(["chat-b failed on shard 1"]);
    expect(d.twice).toEqual(["chat-b"]);
  });
  it("red when a planned test was never run, though every job is green", () => {
    const d = decide([file(1, [["chat-a", "pass"]]), green[1]]);
    expect(d).toMatchObject({ ok: false, problems: ["chat-b was never run"], passed: 3 });
  });
  it("red when a shard handed in nothing, or something that is not a results file", () => {
    expect(decide([green[0]]).problems).toContain("shard 2 handed in no results");
    expect(decide([green[0], { file: "browser-test-results-2/results.json", data: null }]).ok).toBe(false);
    expect(decide([]).ok).toBe(false);
  });
  it("red when the shard jobs did not all succeed, whatever the results say", () => {
    for (const needs of ["failure", "cancelled", "skipped", ""]) expect(decide(green, { needs }).ok).toBe(false);
  });
  it("results of another run, another commit or another event's plan count for nothing", () => {
    for (const more of [{ runId: "899" }, { sha: "abd" }, { event: "push" }]) {
      const d = decide([green[0], file(2, [["chat-c:x", "pass"], ["chat-q", "pass"]], more)]);
      expect(d.ok).toBe(false);
      expect(d.problems.join("\n")).toMatch(/chat-c:x was never run/);
    }
  });
  it("results of a later attempt than this one are refused; a shard that did not run again keeps its earlier results", () => {
    expect(decide([green[0], file(2, [["chat-c:x", "pass"], ["chat-q", "pass"]], { runAttempt: 2 })]).ok).toBe(false);
    expect(decide([green[0], file(2, [["chat-c:x", "pass"], ["chat-q", "pass"]], { runAttempt: 0 })]).ok).toBe(false);
    expect(gateDecision({ planned, shards: 2, files: [green[0], file(2, [["chat-c:x", "flaky"], ["chat-q", "pass"]], { runAttempt: 2 })], run: { ...run, attempt: 2 }, needs: "success" }).ok).toBe(true);
  });
  it("red when something ran that is not in the plan, or two files are for one shard, or the shard count differs", () => {
    expect(decide([file(1, [["chat-a", "pass"], ["chat-b", "pass"], ["chat-c:long", "pass"]]), green[1]]).problems.join()).toMatch(/chat-c:long was run .* not in the plan/);
    expect(decide([...green, file(2, [["chat-a", "pass"]])]).ok).toBe(false);
    expect(gateDecision({ planned, shards: 3, files: green, run, needs: "success" }).ok).toBe(false);
  });
  describe("run again (\"Re-run failed jobs\"): each test is judged by the last attempt it was run in", () => {
    // As the workflow names them: one results file per shard and attempt, the attempt written in every result.
    const of = (shard: number, attempt: number, results: [string, string, string?][], more: object = {}) => ({ file: `browser-test-results-${shard}-a${attempt}/results.json`, data: { shard: [shard, 2], runId: "900", runAttempt: attempt, sha: "abc", event: "pull_request", results: results.map(([name, status, kind]) => ({ name, status, attempt, ...(kind ? { kind } : {}) })), ...more } });
    const at = (attempt: number, files: { file: string; data: unknown }[], more: object = {}) => gateDecision({ planned, shards: 2, files, run: { ...run, attempt }, needs: "success", ...more });
    const one = of(1, 1, [["chat-a", "pass"], ["chat-b", "fail"]]), two = of(2, 1, [["chat-c:x", "pass"], ["chat-q", "quarantined-fail"]]);

    it("a failure in attempt 1 and a pass in attempt 2: green, and the order the files come in does not matter", () => {
      const again = of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]]);
      for (const files of [[one, two, again], [again, two, one], [two, again, one]]) expect(at(2, files)).toMatchObject({ ok: true, problems: [], passed: 4, planned: 4, again: ["chat-a", "chat-b"], twice: [] });
      // The first attempt's own gate saw the failure, and the shard's job failing is still a failure.
      expect(at(1, [one, two], { needs: "failure" }).problems).toEqual(['the shard jobs ended in "failure", not success', "chat-b failed on shard 1"]);
    });
    it("a pass in attempt 1 and a failure in attempt 2: red", () => {
      const d = at(2, [of(1, 1, [["chat-a", "pass"], ["chat-b", "pass"]]), two, of(1, 2, [["chat-a", "pass"], ["chat-b", "fail"]])]);
      expect(d).toMatchObject({ ok: false, problems: ["chat-b failed on shard 1 in attempt 2"], passed: 3 });
    });
    it("a third attempt decides over the second, whatever the first said", () => {
      const first = of(1, 1, [["chat-a", "pass"], ["chat-b", "fail"]]), second = of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]]);
      expect(at(3, [first, two, second, of(1, 3, [["chat-a", "pass"], ["chat-b", "fail"]])]).problems).toEqual(["chat-b failed on shard 1 in attempt 3"]);
      expect(at(3, [first, two, of(1, 2, [["chat-a", "pass"], ["chat-b", "fail"]]), of(1, 3, [["chat-a", "pass"], ["chat-b", "flaky"]])]).ok).toBe(true);
    });
    it("a test missing in every attempt: red, though the shard ran twice and every job is green", () => {
      const d = at(2, [of(1, 1, [["chat-a", "fail"]]), two, of(1, 2, [["chat-a", "pass"]])]);
      expect(d).toMatchObject({ ok: false, problems: ["chat-b was never run"], passed: 3 });
    });
    it("what a shard passed and did not run again stands; a shard that never ran in any attempt is red", () => {
      // Shard 1 ran again on the fixed plan and left out the test it had taken over from shard 2: that pass stands.
      const took = of(1, 1, [["chat-a", "fail"], ["chat-b", "pass"], ["chat-c:x", "pass", "take"]]), gave = of(2, 1, [["chat-q", "pass"]]);
      expect(at(2, [took, gave, of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]])])).toMatchObject({ ok: true, passed: 4, again: ["chat-a", "chat-b"] });
      const d = at(2, [of(1, 1, [["chat-a", "pass"], ["chat-b", "pass"], ["chat-c:x", "pass"], ["chat-q", "pass"]]), of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"], ["chat-c:x", "pass"], ["chat-q", "pass"]])]);
      expect(d.problems).toEqual(["shard 2 handed in no results"]);
    });
    it("taken over: the taker's later result decides, pass or fail, and the owner's pass does not cover a later failure", () => {
      // Attempt 1: shard 2 took chat-b over from shard 1 and failed it. Attempt 2: shard 2 ran again what it had.
      const owner = of(1, 1, [["chat-a", "pass"]]), taker = of(2, 1, [["chat-c:x", "pass"], ["chat-q", "pass"], ["chat-b", "fail", "take"]]);
      expect(at(1, [owner, taker]).problems).toEqual(["chat-b failed on shard 2"]);
      expect(at(2, [owner, taker, of(2, 2, [["chat-c:x", "pass", "again"], ["chat-q", "pass", "again"], ["chat-b", "pass", "again"]])])).toMatchObject({ ok: true, passed: 4 });
      expect(at(2, [owner, taker, of(2, 2, [["chat-c:x", "pass", "again"], ["chat-q", "pass", "again"], ["chat-b", "fail", "again"]])]).problems).toEqual(["chat-b failed on shard 2 in attempt 2"]);
      // A test both shards ran in attempt 1 (a lost race), passed by both; the taker runs it again and fails it.
      const both = of(1, 1, [["chat-a", "pass"], ["chat-b", "pass"]]), raced = of(2, 1, [["chat-c:x", "pass"], ["chat-q", "pass"], ["chat-b", "pass", "take"]]);
      expect(at(1, [both, raced])).toMatchObject({ ok: true, twice: ["chat-b"] });
      expect(at(2, [both, raced, of(2, 2, [["chat-c:x", "pass"], ["chat-q", "pass"], ["chat-b", "fail"]])]).problems).toEqual(["chat-b failed on shard 2 in attempt 2"]);
      // The same race with a failure on the shard that is not asked to run it again: nothing later replaces it, so it stays red.
      const lost = of(1, 1, [["chat-a", "pass"], ["chat-b", "fail"]]);
      expect(at(2, [lost, raced, of(1, 2, [["chat-a", "pass"]])]).problems).toEqual(["chat-b failed on shard 1 in attempt 1"]);
    });
    it("quarantined tests as before: a later failure of one is no failure, but it has to have run, and it excuses no other test", () => {
      expect(at(2, [of(1, 1, [["chat-a", "fail"], ["chat-b", "pass"]]), of(2, 1, [["chat-c:x", "pass"], ["chat-q", "pass"]]), of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]]), of(2, 2, [["chat-c:x", "pass"], ["chat-q", "quarantined-fail"]])]).ok).toBe(true);
      expect(at(2, [of(1, 1, [["chat-a", "fail"], ["chat-b", "pass"]]), of(2, 1, [["chat-c:x", "pass"]]), of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]])]).problems).toEqual(["chat-q was never run"]);
      const d = at(2, [of(1, 1, [["chat-a", "pass"], ["chat-b", "pass"]]), two, of(1, 2, [["chat-a", "quarantined-fail"], ["chat-b", "pass"]])]);
      expect(d.ok).toBe(false);
      expect(d.problems[0]).toMatch(/chat-a has no pass \(recorded in attempt 2: quarantined-fail\)/);
    });
    it("cannot be told a later attempt by a file: two files for one shard and attempt, an attempt after this one, or a result that names another attempt are refused", () => {
      const again = of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]]);
      expect(at(2, [one, two, again, of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]])]).problems.join()).toMatch(/a second results file for shard 1 in attempt 2/);
      expect(at(2, [one, two, of(1, 3, [["chat-a", "pass"], ["chat-b", "pass"]])]).problems.join("\n")).toMatch(/from attempt 3; this is attempt 2\nchat-b failed on shard 1 in attempt 1/);
      expect(at(1, [one, two, again]).ok).toBe(false);
      const lying = of(1, 1, [["chat-a", "pass"]]);
      (lying.data.results as { name: string; status: string; attempt: number }[]).push({ name: "chat-b", status: "pass", attempt: 2 });
      expect(at(2, [one, two, { file: "browser-test-results-1-a2/results.json", data: { ...lying.data, runAttempt: 2 } }]).ok).toBe(false);
      // Results of another commit or run in the later file do not replace the failure either.
      for (const more of [{ sha: "abd" }, { runId: "899" }, { event: "push" }]) expect(at(2, [one, two, of(1, 2, [["chat-a", "pass"], ["chat-b", "pass"]], more)]).problems).toContain("chat-b failed on shard 1 in attempt 1");
    });
    it("in a first attempt the rule is the one it was: one file a shard, every record counts", () => {
      expect(at(1, [one, two]).problems).toEqual(["chat-b failed on shard 1"]);
      expect(at(1, [of(1, 1, [["chat-a", "pass"], ["chat-b", "pass"]]), two])).toMatchObject({ ok: true, again: [], twice: [] });
      expect(at(1, [of(1, 1, [["chat-a", "pass"], ["chat-b", "pass"]]), two, of(2, 1, [["chat-c:x", "pass"]])]).problems.join()).toMatch(/a second results file for shard 2 \(/);
    });
  });
  it("a quarantined test may fail but has to have run; a test that is not quarantined cannot pass that way", () => {
    expect(decide([green[0], file(2, [["chat-c:x", "pass"]])]).problems).toEqual(["chat-q was never run"]);
    const d = decide([file(1, [["chat-a", "quarantined-fail"], ["chat-b", "pass"]]), green[1]]);
    expect(d.ok).toBe(false);
    expect(d.problems[0]).toMatch(/chat-a has no pass/);
  });
});
