import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { TESTS } from "../../scripts/tests/browser-manifest.mjs";
import { checkOnly, chooseTests, fullName, portsIn, runsOnMain, shardLoads } from "../../scripts/tests/browser-plan.mjs";
import { CASES as SWITCH_CASES, PARTS as SWITCH_PARTS, WIDTHS as SWITCH_WIDTHS } from "../../scripts/tests/chat-room-switch-fast-cases.mjs";

// #666: which chat browser tests run for an event, and on which shard (scripts/tests/browser-plan.mjs),
// on the real manifest. Nothing is started: these are the lists run-browser-tests.mjs would make.

type Entry = { name: string; variant?: string; retired?: string; only?: unknown; coveredBy?: unknown; weight?: number; test?: string };
const manifest = TESTS as Entry[];
/** The manifest's entries as the runner hands them to the planner: full names, a weight each. */
const entries = manifest.map((t, i) => ({ ...t, test: t.name, name: fullName(t), weight: t.weight ?? 30 + (i % 7) * 20 }));
const live = entries.filter((t) => !t.retired);
const mainOnly = live.filter((t) => t.only === "main").map((t) => t.name);
const names = (list: { name: string }[]) => list.map((t) => t.name).sort();

describe("the browser tests planned for an event", () => {
  it("the manifest has a main-only test, and its `only` and `coveredBy` are in order", () => {
    expect(() => checkOnly(manifest)).not.toThrow();
    expect(mainOnly).toContain("chat-gainer-balloons:app-long");
  });

  it("a pull request leaves out exactly the only: 'main' tests", () => {
    const plan = chooseTests(entries, { event: "pull_request" });
    expect(names(plan.held)).toEqual([...mainOnly].sort());
    expect(names(plan.runnable)).toEqual(names(live.filter((t) => t.only !== "main")));
  });

  it("a push and a run started by hand run everything that is not retired", () => {
    for (const event of ["push", "workflow_dispatch"]) {
      const plan = chooseTests(entries, { event });
      expect(plan.held).toEqual([]);
      expect(names(plan.runnable)).toEqual(names(live));
    }
  });

  it("any other event, and no event at all, is planned like a pull request", () => {
    const pr = names(chooseTests(entries, { event: "pull_request" }).runnable);
    for (const event of ["merge_group", "schedule", ""]) {
      expect(runsOnMain(event)).toBe(false);
      expect(names(chooseTests(entries, { event }).runnable)).toEqual(pr);
    }
  });

  it("naming a main-only test runs it whatever the event; naming its file alone does not", () => {
    const named = chooseTests(entries, { event: "pull_request", named: new Set(["chat-gainer-balloons:app-long"]) });
    expect(names(named.runnable)).toEqual(["chat-gainer-balloons:app-long"]);
    const file = chooseTests(entries, { event: "pull_request", named: new Set(["chat-gainer-balloons"]) });
    expect(names(file.runnable)).not.toContain("chat-gainer-balloons:app-long");
    expect(names(file.runnable)).toContain("chat-gainer-balloons:app-place");
  });

  it("every planned test is on exactly one shard, for either event and several shard counts", () => {
    for (const event of ["pull_request", "push"]) {
      const { runnable } = chooseTests(entries, { event });
      for (const count of [1, 7, 36]) {
        const loads = shardLoads(runnable, count);
        expect(loads).toHaveLength(count);
        expect(names(loads.flatMap((l) => l.tests))).toEqual(names(runnable));
        expect(new Set(loads.flatMap((l) => l.tests.map((t: { name: string }) => t.name))).size).toBe(runnable.length);
      }
    }
  });

  it("a test far longer than a shard's share gets a shard to itself", () => {
    const made = [{ name: "long", weight: 1000 }, ...Array.from({ length: 20 }, (_, i) => ({ name: `t${i}`, weight: 50 }))];
    const loads = shardLoads(made, 4);
    expect(loads.find((l) => l.tests.some((t: { name: string }) => t.name === "long"))?.tests).toHaveLength(1);
  });
});

describe("mistakes in `only` and `coveredBy` stop the plan", () => {
  const a = { name: "chat-a" }, long = { name: "chat-a", variant: "long", only: "main", coveredBy: ["chat-a"] };
  const bad = (tests: Entry[]) => () => checkOnly(tests);

  it("accepts a main-only entry covered by a pull-request entry", () => {
    expect(bad([a, long])).not.toThrow();
  });
  it("an `only` that is not 'main'", () => {
    expect(bad([a, { ...long, only: "mian" }])).toThrow(/only: "mian" is not known/);
    expect(bad([a, { ...long, only: true }])).toThrow(/is not known/);
  });
  it("only: 'main' without coveredBy, or with an empty one, or one that is not a list", () => {
    expect(bad([a, { ...long, coveredBy: undefined }])).toThrow(/needs coveredBy/);
    expect(bad([a, { ...long, coveredBy: [] }])).toThrow(/needs coveredBy/);
    expect(bad([a, { ...long, coveredBy: "chat-a" }])).toThrow(/needs coveredBy/);
  });
  it("coveredBy naming an entry that is not there, is retired, or is main-only itself", () => {
    expect(bad([a, { ...long, coveredBy: ["chat-b"] }])).toThrow(/not in the manifest/);
    expect(bad([{ ...a, retired: "gone" }, long])).toThrow(/is retired/);
    expect(bad([a, long, { name: "chat-a", variant: "longer", only: "main", coveredBy: ["chat-a:long"] }])).toThrow(/does not run on pull requests either/);
  });
  it("coveredBy on an entry that is not main-only", () => {
    expect(bad([{ ...a, coveredBy: ["chat-a"] }])).toThrow(/coveredBy is for only: 'main' entries/);
  });
});

describe("the ports --offset shifts", () => {
  it("finds both ports of a replaceAll, with or without a space after the comma", () => {
    expect([...portsIn("s.replaceAll('54404','54466').replaceAll('3204','3266')")].sort()).toEqual(["3204", "3266", "54404", "54466"]);
    expect([...portsIn("s.replaceAll('54404', '54466').replaceAll('3204',  '3266')")].sort()).toEqual(["3204", "3266", "54404", "54466"]);
  });

  it("finds addresses, listen() and defaults, and nothing in other numbers", () => {
    const text = "fetch('http://localhost:3266/x'); connect('127.0.0.1:54466'); server.listen(54404,'127.0.0.1'); const p = process.env.P || '3204'; const q = env.Q || 54510; wait(20000); id('20261231120000');";
    expect([...portsIn(text)].sort()).toEqual(["3204", "3266", "54404", "54466", "54510"]);
  });

  it("the pop-up alerts fixture's own database port is one of them", () => {
    const fixture = readFileSync(new URL("../../scripts/tests/chat-toasts-fixture.mjs", import.meta.url), "utf8");
    expect(portsIn(fixture).has("54466")).toBe(true);
  });
});

// chat-room-switch-fast runs in parts (scripts/tests/chat-room-switch-fast-cases.mjs), each part at each
// width its own manifest entry. A part with no entry would leave its cases unrun without anything failing.
describe("the parts of chat-room-switch-fast", () => {
  const parts = SWITCH_PARTS as Record<string, string[]>;
  const widths = SWITCH_WIDTHS as Record<string, number>;
  const claimed = (manifest as (Entry & { args?: string[] })[]).filter((t) => t.name === "chat-room-switch-fast" && !t.retired);

  it("every case is in exactly one part", () => {
    const all = Object.values(parts).flat();
    expect(all.length).toBeGreaterThanOrEqual(14);
    expect(new Set(all).size).toBe(all.length);
    expect([...(SWITCH_CASES as string[])].sort()).toEqual([...all].sort());
    for (const cases of Object.values(parts)) expect(cases.length).toBeGreaterThan(0);
  });

  it("every part at every width is run by exactly one manifest entry, on the default time limit", () => {
    const wanted = Object.values(widths).flatMap((width) => Object.keys(parts).map((part) => `--width=${width} --part=${part}`));
    expect(claimed.map((t) => (t.args ?? []).join(" ")).sort()).toEqual(wanted.sort());
    expect(new Set(claimed.map((t) => t.variant)).size).toBe(claimed.length);
    for (const t of claimed) expect((t as { timeout?: number }).timeout).toBeUndefined();
    // All of them run on a pull request.
    const planned = names(chooseTests(entries, { event: "pull_request" }).runnable);
    for (const t of claimed) expect(planned).toContain(fullName(t));
  });
});

it("runs the text style browser test with the current-schema SQL and identity fixture", () => {
  expect(TESTS.find(t => t.name === "chat-text-style")).toMatchObject({
    fixture: "chat-search-jump-fixture.mjs", portEnv: true,
  });
});
