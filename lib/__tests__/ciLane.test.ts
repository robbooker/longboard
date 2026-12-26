import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, readdirSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { TESTS } from "../../scripts/tests/browser-manifest.mjs";
import { namedWithoutTests, plannedTests } from "../../scripts/tests/browser-plan.mjs";
import { gateDecision } from "../../scripts/tests/browser-queue.mjs";
import { laneOutputs, MOST_FILES, pickLane, RULES } from "../../scripts/tests/ci-lane-rules.mjs";

// The lanes of "Chat browser tests" (scripts/tests/ci-lane-rules.mjs): which pull requests may run
// fewer browser tests than all of them, and that everything else, every doubt included, runs them all.

type Changed = string | { filename: string; status: string; previous_filename?: string | null };
type Entry = { name: string; variant?: string; retired?: string; only?: string; coveredBy?: string[]; weight?: number; quarantine?: string };
type Lane = { lane: string; reason: string; tests: string[]; shards: number; minutes: number };

const asFiles = (changed: Changed[]) => changed.map((f) => (typeof f === "string" ? { filename: f, status: "modified" } : f));
const alone = () => true;
/** The lane for these changed files, on the real manifest; a changed browser test counts as used by nothing else. */
function lane(...changed: Changed[]): Lane {
  return pickLane({ files: asFiles(changed), event: "pull_request", expected: changed.length, tests: TESTS, standsAlone: alone });
}
const fast = (...tests: string[]) => expect.objectContaining({ lane: "fast", tests });
const FULL = expect.objectContaining({ lane: "full", tests: [], shards: 0 });

describe("the FAST lane's short list", () => {
  it("runs no browser test for docs and for notes in the top folder", () => {
    expect(lane("docs/chat-faq.md", "README.md", "CLAUDE.md")).toEqual(fast());
    expect(lane({ filename: "docs/new-note.md", status: "added" }, { filename: "docs/old-note.md", status: "removed" })).toEqual(fast());
    expect(lane({ filename: "docs/b.md", status: "renamed", previous_filename: "docs/a.md" })).toEqual(fast());
  });

  it("runs the What's New pictures test for docs/whats-new", () => {
    expect(lane({ filename: "docs/whats-new/999/1-after.png", status: "added" }, "docs/whats-new/581/captions.json")).toEqual(fast("chat-whats-new-pictures"));
    expect(lane({ filename: "docs/whats-new/581/1-pink-theme.png", status: "removed" })).toEqual(fast("chat-whats-new-pictures"));
    expect(lane("docs/whats-new/581/captions.json", "docs/chat-faq.md")).toMatchObject({ shards: 1 });
  });

  it("runs no browser test for unit test files", () => {
    expect(lane("lib/__tests__/chatGuide.test.ts", { filename: "lib/tv/__tests__/new.test.ts", status: "added" })).toEqual(fast());
  });

  it("runs a changed browser test by itself, and several together", () => {
    expect(lane("scripts/tests/chat-faq-browser.mjs")).toEqual(fast("chat-faq"));
    expect(lane("scripts/tests/chat-radio-browser.mjs", "scripts/tests/chat-clarity-browser.mjs", "docs/whats-new/581/captions.json", "README.md"))
      .toEqual(fast("chat-clarity", "chat-radio", "chat-whats-new-pictures"));
  });

  it("goes full as soon as one file is not on the list", () => {
    expect(lane("docs/chat-faq.md", "lib/chatGuide.ts")).toEqual(FULL);
    expect(lane("scripts/tests/chat-faq-browser.mjs", "components/chat/ChatFaq.tsx")).toEqual(FULL);
  });
});

describe("what is not on the list runs the full suite", () => {
  it.each([
    ["app code", "app/chat/page.tsx"], ["a component", "components/chat/PublicChat.tsx"], ["lib code", "lib/chatAccess.ts"],
    ["a style sheet", "app/globals.css"], ["a migration", "supabase/migrations/20261226000000_x.sql"],
    ["package.json", "package.json"], ["package-lock.json", "package-lock.json"], ["next.config.mjs", "next.config.mjs"],
    ["this workflow", ".github/workflows/chat-browser-tests.yml"], ["another workflow", ".github/workflows/chat-release-checks.yml"],
    ["a workflow's action", ".github/actions/artifact-access/index.js"],
    ["the lane rules", "scripts/tests/ci-lane-rules.mjs"], ["the lane script", "scripts/tests/ci-lane.mjs"],
    ["the manifest", "scripts/tests/browser-manifest.mjs"], ["the weights", "scripts/tests/browser-weights.json"],
    ["the runner", "scripts/tests/run-browser-tests.mjs"], ["the gate", "scripts/tests/browser-gate.mjs"],
    ["a fixture", "scripts/tests/chat-mobile-fixture.mjs"], ["a preload", "scripts/tests/chat-faq-preload.mjs"],
    ["a database test", "scripts/tests/chat-faq-database.mjs"], ["another script", "scripts/whats-new/post-pictures.mjs"],
    ["the service worker", "public/chat-sw.js"], ["a picture chat shows", "public/images/powered-by-giphy.png"],
    ["a picture the join page shows", "public/webinar/rob-booker.jpg"], ["captions", "public/captions/second-paycheck/en.vtt"],
    ["a share card", "public/og/some-essay-a-og.png"], ["a markdown file the site serves", "public/chat-api.md"],
    ["the standards the site reads", "lib/clarity/COMMUNICATION_STANDARDS.md"], ["markdown under lib", "lib/README.md"],
    ["markdown under scripts", "scripts/README.md"], ["a strategy the site reads", "docs/strategies/long-short.md"],
    ["an essay", "content/essays/001-some-essay.mdx"], ["the chat guide", "content/chat-guide.md"],
    ["episode data", "content/tv/financialTomfoolery.ts"], ["the briefing's media list", "lib/webinar/secondPaycheckMedia.ts"],
    ["the example puzzle two browser tests load", "lib/__tests__/fixtures/crossword-example.json"],
    ["a helper beside the unit tests that a browser test bundles", "lib/__tests__/readerFakeDb.ts"],
    ["a .test.tsx file, which vitest does not run", "lib/__tests__/thing.test.tsx"],
  ])("%s", (_what, file) => {
    expect(lane(file)).toEqual(FULL);
    expect(lane("docs/chat-faq.md", file)).toEqual(FULL);
  });

  it("a deleted or renamed unit test, and a file that moves on or off the list", () => {
    expect(lane({ filename: "lib/__tests__/chatGuide.test.ts", status: "removed" })).toEqual(FULL);
    expect(lane({ filename: "lib/__tests__/b.test.ts", status: "renamed", previous_filename: "lib/__tests__/a.test.ts" })).toEqual(FULL);
    expect(lane({ filename: "docs/moved.md", status: "renamed", previous_filename: "lib/clarity/COMMUNICATION_STANDARDS.md" })).toEqual(FULL);
    expect(lane({ filename: "docs/moved.md", status: "renamed", previous_filename: "docs/strategies/long-short.md" })).toEqual(FULL);
    expect(lane({ filename: "docs/whats-new/1/a.png", status: "renamed", previous_filename: "docs/a.png" })).toEqual(FULL);
    expect(lane({ filename: "docs/moved.md", status: "renamed" })).toEqual(FULL);
    expect(lane({ filename: "docs/moved.md", status: "renamed", previous_filename: null })).toEqual(FULL);
  });

  it("a status the rules do not know", () => {
    for (const status of ["copied", "changed", "unchanged", ""]) expect(lane({ filename: "docs/a.md", status })).toEqual(FULL);
  });

  it("a browser test that is new, deleted, renamed, shared, or not in the manifest", () => {
    expect(lane({ filename: "scripts/tests/chat-brand-new-browser.mjs", status: "added" })).toEqual(FULL);
    expect(lane({ filename: "scripts/tests/chat-faq-browser.mjs", status: "added" })).toEqual(FULL);
    expect(lane({ filename: "scripts/tests/chat-faq-browser.mjs", status: "removed" })).toEqual(FULL);
    expect(lane({ filename: "scripts/tests/chat-faq-browser.mjs", status: "renamed", previous_filename: "scripts/tests/chat-faq-old-browser.mjs" })).toEqual(FULL);
    // In the folder, but run only through chat-skip-latest: the manifest has no entry of its name.
    expect(TESTS.some((t: Entry) => t.name === "chat-quad-advance")).toBe(false);
    expect(lane("scripts/tests/chat-quad-advance-browser.mjs")).toEqual(FULL);
    expect(lane("scripts/tests/chat-not-in-the-manifest-browser.mjs")).toEqual(FULL);
    // Another file under scripts/tests names it.
    const files = asFiles(["scripts/tests/chat-faq-browser.mjs"]);
    expect(pickLane({ files, event: "pull_request", expected: 1, tests: TESTS, standsAlone: () => false })).toEqual(FULL);
    expect(pickLane({ files, event: "pull_request", expected: 1, tests: TESTS })).toEqual(FULL);
  });

  it("a retired test", () => {
    const tests: Entry[] = [{ name: "chat-a" }, { name: "chat-old", retired: "gone" }];
    const pick = (file: string) => pickLane({ files: asFiles([file]), event: "pull_request", expected: 1, tests, standsAlone: alone });
    expect(pick("scripts/tests/chat-a-browser.mjs")).toEqual(fast("chat-a"));
    expect(pick("scripts/tests/chat-old-browser.mjs")).toEqual(FULL);
  });

  it("a manifest that no longer has the test a rule names, or none at all", () => {
    const files = asFiles(["docs/whats-new/581/captions.json"]);
    const pick = (tests: unknown) => pickLane({ files, event: "pull_request", expected: 1, tests, standsAlone: alone });
    expect(pick(TESTS)).toEqual(fast("chat-whats-new-pictures"));
    expect(pick(TESTS.filter((t: Entry) => t.name !== "chat-whats-new-pictures"))).toEqual(FULL);
    expect(pick(TESTS.map((t: Entry) => (t.name === "chat-whats-new-pictures" ? { ...t, retired: "gone" } : t)))).toEqual(FULL);
    expect(pick([])).toEqual(FULL);
    expect(pick(undefined)).toEqual(FULL);
  });

  it("a test whose only entries run on main", () => {
    const tests: Entry[] = [{ name: "chat-a" }, { name: "chat-b", variant: "long", only: "main", coveredBy: ["chat-a"] }];
    expect(pickLane({ files: asFiles(["scripts/tests/chat-b-browser.mjs"]), event: "pull_request", expected: 1, tests, standsAlone: alone })).toEqual(FULL);
  });

  it("every event but a pull request", () => {
    for (const event of ["push", "workflow_dispatch", "merge_group", "schedule", ""]) {
      expect(pickLane({ files: asFiles(["docs/a.md"]), event, expected: 1, tests: TESTS, standsAlone: alone })).toEqual(FULL);
    }
  });

  it("a list of changed files that is empty, unreadable, or not the length the pull request says", () => {
    const pick = (files: unknown, expected: number | null = null) => pickLane({ files, event: "pull_request", expected, tests: TESTS, standsAlone: alone });
    expect(pick([{ filename: "docs/a.md", status: "modified" }], 1)).toEqual(fast());
    expect(pick([])).toEqual(FULL);
    expect(pick(undefined)).toEqual(FULL);
    expect(pick([null])).toEqual(FULL);
    expect(pick([{ status: "modified" }])).toEqual(FULL);
    expect(pick([{ filename: "", status: "modified" }])).toEqual(FULL);
    expect(pick([{ filename: "docs/a.md" }])).toEqual(FULL);
    // GitHub lists 30 files a page unless asked for more: a first page alone is not the pull request.
    const docs = (n: number) => Array.from({ length: n }, (_, i) => ({ filename: `docs/note-${i}.md`, status: "added" }));
    expect(pick(docs(30), 31)).toEqual(FULL);
    expect(pick(docs(100), 101)).toEqual(FULL);
    expect(pick(docs(101), 101)).toEqual(fast());
    expect(pick(docs(2), 1)).toEqual(FULL);
    expect(pick(docs(1), Number.NaN)).toEqual(FULL);
    // GitHub never lists more than 3,000 files, so a list that long may be missing some.
    expect(pick(docs(MOST_FILES - 1), MOST_FILES - 1)).toEqual(fast());
    expect(pick(docs(MOST_FILES), MOST_FILES)).toEqual(FULL);
  });
});

describe("what the Lane job hands the workflow", () => {
  const outputs = (result: unknown) => Object.fromEntries(laneOutputs(result).map((l: string) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));

  it("FULL names no tests and no shards: the workflow runs what it always ran", () => {
    expect(outputs(lane("app/chat/page.tsx"))).toMatchObject({ lane: "full", run: "true", tests: "", shards: "" });
  });

  it("FAST names its tests and shards, or says there is nothing to run", () => {
    expect(outputs(lane("docs/a.md"))).toMatchObject({ lane: "fast", run: "false", tests: "", shards: "" });
    expect(outputs(lane("docs/whats-new/581/captions.json"))).toMatchObject({ lane: "fast", run: "true", tests: "chat-whats-new-pictures", shards: "[1]" });
  });

  it("FAST plans every variant of a named test, never more shards than tests, and at most 12", () => {
    const names = [...new Set(TESTS.filter((t: Entry) => !t.retired).map((t: Entry) => t.name))] as string[];
    const all = lane(...names.map((n) => `scripts/tests/${n}-browser.mjs`));
    expect(all.tests).toEqual([...names].sort());
    expect(all.shards).toBe(12);
    const two = pickLane({ files: asFiles(["scripts/tests/chat-a-browser.mjs"]), event: "pull_request", expected: 1, standsAlone: alone,
      tests: [{ name: "chat-a", variant: "one", weight: 900 }, { name: "chat-a", variant: "two", weight: 900 }, { name: "chat-a", variant: "long", only: "main", coveredBy: ["chat-a:one"] }] });
    expect(two).toMatchObject({ lane: "fast", tests: ["chat-a"], shards: 2 });
  });

  it("the real script: a list from a file, a file that is not there, a line that is not JSON, a push", () => {
    const dir = mkdtempSync(path.join(tmpdir(), "ci-lane-"));
    const run = (lines: string[] | null, ...more: string[]) => {
      const files = path.join(dir, "files.jsonl"), output = path.join(dir, `output-${Math.random()}`);
      if (lines) writeFileSync(files, lines.join("\n"));
      writeFileSync(output, "");
      const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_OUTPUT: output };
      delete env.GITHUB_STEP_SUMMARY; delete env.GITHUB_ACTIONS;
      execFileSync(process.execPath, ["scripts/tests/ci-lane.mjs", "--files-json", lines ? files : path.join(dir, "missing.jsonl"), ...more], { env, encoding: "utf8" });
      return Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((l) => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
    };
    const doc = JSON.stringify({ filename: "docs/a.md", status: "modified", previous_filename: null });
    expect(run([doc], "--expected", "1")).toMatchObject({ lane: "fast", run: "false", tests: "" });
    expect(run([doc], "--expected", "2")).toMatchObject({ lane: "full", run: "true" });
    expect(run([doc], "--expected", "")).toMatchObject({ lane: "full", run: "true" });
    expect(run([doc, "{not json"], "--expected", "2")).toMatchObject({ lane: "full", run: "true" });
    expect(run([], "--expected", "0")).toMatchObject({ lane: "full", run: "true" });
    expect(run(null, "--expected", "1")).toMatchObject({ lane: "full", run: "true" });
    expect(run([doc], "--expected", "1", "--event", "push")).toMatchObject({ lane: "full", run: "true", tests: "", shards: "" });
    // A real test that stands alone on disk, and one that chat-skip-latest imports.
    const test = (name: string) => JSON.stringify({ filename: `scripts/tests/${name}-browser.mjs`, status: "modified" });
    expect(run([test("chat-whats-new-pictures")], "--expected", "1")).toMatchObject({ lane: "fast", run: "true", tests: "chat-whats-new-pictures", shards: "[1]" });
    expect(run([test("chat-quad-advance")], "--expected", "1")).toMatchObject({ lane: "full" });
  });
});

describe("the gate in the FAST lane", () => {
  const manifest: Entry[] = [{ name: "chat-a" }, { name: "chat-b", variant: "one" }, { name: "chat-b", variant: "two" },
    { name: "chat-b", variant: "long", only: "main", coveredBy: ["chat-b:one"] }, { name: "chat-c" }, { name: "chat-old", retired: "gone" }];
  const run = { id: "7", attempt: 1, sha: "abc", event: "pull_request" };
  const file = (results: { name: string; status: string }[]) => ({ file: "browser-test-results-1-a1/results.json", data: { shard: [1, 1], runId: "7", runAttempt: 1, sha: "abc", event: "pull_request", results } });
  const names = (list: { name: string }[]) => list.map((t) => t.name);

  it("plans the named tests as the runner chooses them, and everything when none is named", () => {
    expect(names(plannedTests(manifest, "pull_request", new Set(["chat-b"])))).toEqual(["chat-b:one", "chat-b:two"]);
    expect(names(plannedTests(manifest, "pull_request", new Set()))).toEqual(["chat-a", "chat-b:one", "chat-b:two", "chat-c"]);
    expect(names(plannedTests(manifest, "pull_request"))).toEqual(["chat-a", "chat-b:one", "chat-b:two", "chat-c"]);
    expect(names(plannedTests(TESTS, "pull_request", new Set(["chat-whats-new-pictures"])))).toEqual(["chat-whats-new-pictures"]);
  });

  it("a name with no test to run is a failure, not an empty plan that passes", () => {
    expect(namedWithoutTests(manifest, "pull_request", new Set(["chat-b", "chat-a"]))).toEqual([]);
    expect(namedWithoutTests(manifest, "pull_request", new Set(["chat-gone", "chat-old", "chat-a"]))).toEqual(["chat-gone", "chat-old"]);
    expect(namedWithoutTests(manifest, "pull_request", new Set())).toEqual([]);
  });

  it("is green only when every named test has its pass, and red for a failure or a test outside the plan", () => {
    const planned = plannedTests(manifest, "pull_request", new Set(["chat-b"]));
    const decide = (results: { name: string; status: string }[], needs = "success") => gateDecision({ planned, shards: 1, files: [file(results)], run, needs }).ok;
    expect(decide([{ name: "chat-b:one", status: "pass" }, { name: "chat-b:two", status: "flaky" }])).toBe(true);
    expect(decide([{ name: "chat-b:one", status: "pass" }])).toBe(false);
    expect(decide([{ name: "chat-b:one", status: "pass" }, { name: "chat-b:two", status: "fail" }])).toBe(false);
    expect(decide([{ name: "chat-b:one", status: "pass" }, { name: "chat-b:two", status: "pass" }, { name: "chat-a", status: "pass" }])).toBe(false);
    expect(decide([{ name: "chat-b:one", status: "pass" }, { name: "chat-b:two", status: "pass" }], "failure")).toBe(false);
    expect(decide([{ name: "chat-b:one", status: "pass" }, { name: "chat-b:two", status: "pass" }], "skipped")).toBe(false);
    expect(gateDecision({ planned, shards: 1, files: [], run, needs: "success" }).ok).toBe(false);
  });
});

describe("the workflow", () => {
  const workflow = readFileSync(".github/workflows/chat-browser-tests.yml", "utf8");
  const CLEAN_FAST = "needs.lane.result == 'success' && needs.lane.outputs.lane == 'fast'";

  it("takes anything but a clean FAST from the Lane job for FULL, in the shards and in the gate alike", () => {
    // The shards start unless a clean FAST found nothing to run, and the gate skips its check only then.
    expect(workflow).toContain(`if: \${{ !cancelled() && !(${CLEAN_FAST} && needs.lane.outputs.run == 'false') }}`);
    expect(workflow).toContain(`NOTHING_TO_RUN: \${{ ${CLEAN_FAST} && needs.lane.outputs.run == 'false' }}`);
    expect(workflow).toContain('test "$SHARDS_RESULT" = skipped');
    // The shard list is the 36 unless a clean FAST gave its own.
    const all = `[${Array.from({ length: 36 }, (_, i) => i + 1).join(", ")}]`;
    expect(workflow).toContain(`shard: \${{ fromJSON(${CLEAN_FAST} && needs.lane.outputs.shards || '${all}') }}`);
    // The shards and the gate get the named tests from the same expression: one in each job.
    expect(workflow.split(`LANE_TESTS: \${{ ${CLEAN_FAST} && needs.lane.outputs.tests || '' }}`)).toHaveLength(3);
    expect(workflow).toContain('--needs "$SHARDS_RESULT" --only "$LANE_TESTS"');
  });

  it("reads the lane rules from the base branch, and only for a pull request", () => {
    expect(workflow).toContain("ref: ${{ github.event.pull_request.base.ref }}");
    expect(workflow).toContain("if: github.event_name == 'pull_request'");
    expect(workflow).toContain("name: Chat browser tests\n    needs: [lane, shard]\n    if: always()");
  });
});

// The reasons the list is safe, checked against the repository. When one of these fails, a file on
// the FAST list has become something a browser test or the running site can see: take the rule out of
// scripts/tests/ci-lane-rules.mjs (or name the tests to run for it) before changing the lists here.
describe("why the short list is safe, on the repository as it is", () => {
  const SKIP = new Set(["node_modules", ".next", ".git"]);
  const walk = (dir: string): string[] => readdirSync(dir, { withFileTypes: true }).flatMap((e) =>
    SKIP.has(e.name) ? [] : e.isDirectory() ? walk(path.join(dir, e.name)) : [path.join(dir, e.name)]);
  const code = (f: string) => /\.(c?mjs|cjs|[jt]sx?|json)$/.test(f) && !/\.test\.ts$/.test(f);
  const sources = ["app", "components", "lib", "scripts"].flatMap(walk).filter(code).map((file) => ({ file, text: readFileSync(file, "utf8") }));
  const tests = sources.filter((s) => s.file.startsWith("scripts/tests/"));
  const site = sources.filter((s) => /^(app|components|lib)\//.test(s.file) && !s.file.includes("__tests__/"));
  const LANE = ["scripts/tests/ci-lane-rules.mjs", "scripts/tests/ci-lane.mjs"];
  const naming = (list: { file: string; text: string }[], re: RegExp) => list.filter((s) => re.test(s.text) && !LANE.includes(s.file)).map((s) => s.file).sort();
  // A path in quotes that goes into docs/, or "docs" as a piece of a joined path.
  const DOCS = /['"`](?:[^'"`\n]*\/)?docs\/[^'"`\n]*['"`]|['"`]docs['"`]/;

  it("looks at the code it means to", () => {
    expect(tests.length).toBeGreaterThan(500);
    expect(site.length).toBeGreaterThan(1000);
  });

  it("docs: under scripts/tests only the What's New pictures test reads the folder (three benchmarks write their results there)", () => {
    expect(naming(tests, DOCS)).toEqual([
      "scripts/tests/chat-s06-render-browser.mjs", "scripts/tests/chat-s07-bundle.mjs", "scripts/tests/chat-s07-network.mjs",
      "scripts/tests/chat-whats-new-pictures-browser.mjs",
    ]);
    const pictures = readFileSync("scripts/tests/chat-whats-new-pictures-browser.mjs", "utf8");
    expect(pictures).toContain("docs/whats-new/");
    expect(RULES.find((r: { match: (f: string) => boolean }) => r.match("docs/whats-new/581/captions.json"))?.tests).toEqual(["chat-whats-new-pictures"]);
    for (const bench of ["chat-s06-render-browser.mjs", "chat-s07-bundle.mjs", "chat-s07-network.mjs"]) {
      expect(readFileSync(`scripts/tests/${bench}`, "utf8")).not.toMatch(/readFile[^;\n]*docs\//);
    }
  });

  it("docs: the running site reads only docs/strategies, which is not on the list", () => {
    expect(naming(site, DOCS)).toEqual(["lib/strategies/long-short/morning-run.ts"]);
    expect(readFileSync("lib/strategies/long-short/morning-run.ts", "utf8")).toContain('"docs", "strategies"');
    expect(RULES.some((r: { match: (f: string) => boolean }) => r.match("docs/strategies/long-short.md"))).toBe(false);
  });

  it("notes in the top folder: no browser test and no site code reads one", () => {
    const notes = readdirSync(".").filter((f) => /\.md$/i.test(f));
    expect(notes).toContain("README.md");
    const re = new RegExp(`['"\`](?:[^'"\`\\n]*/)?(?:${notes.map((n) => n.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("|")})['"\`]`);
    expect(naming([...tests, ...site], re)).toEqual([]);
  });

  it("unit tests: nothing outside the unit tests imports or reads a *.test.ts file", () => {
    const re = /['"`][^'"`\n]*__tests__\/[^'"`\n]*\.test(?:\.ts)?['"`]|['"`]\.{1,2}\/[^'"`\n]*\.test(?:\.ts)?['"`]/;
    // The site, the browser tests with their fixtures, and the helpers that sit beside the unit tests.
    const helpers = sources.filter((s) => s.file.startsWith("lib/") && s.file.includes("__tests__/"));
    expect(helpers.length).toBeGreaterThan(0);
    expect(naming([...tests, ...site, ...helpers], re)).toEqual([]);
    // "Chat release checks" runs exactly the files the rule covers.
    expect(readFileSync("vitest.config.ts", "utf8")).toContain('include: ["lib/**/__tests__/**/*.test.ts"]');
  });

  it("every test a rule names is in the manifest", () => {
    const live = new Set(TESTS.filter((t: Entry) => !t.retired).map((t: Entry) => t.name));
    for (const rule of RULES as { name: string; tests: string[] }[]) for (const t of rule.tests) expect(live, rule.name).toContain(t);
  });
});
