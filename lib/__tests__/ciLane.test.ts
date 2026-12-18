import { execFileSync } from "node:child_process";
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import { describe, expect, it } from "vitest";

// Runs the real lane picker (scripts/tests/ci-lane.mjs) on a list of changed files, the way CI does.
type Changed = string | { filename: string; status: string; previous_filename?: string };

function lane(...changed: Changed[]) {
  const dir = mkdtempSync(path.join(tmpdir(), "ci-lane-"));
  const files = path.join(dir, "files.jsonl");
  const output = path.join(dir, "output");
  writeFileSync(files, changed.map(f => JSON.stringify(typeof f === "string" ? { filename: f, status: "modified" } : f)).join("\n"));
  writeFileSync(output, "");
  const env: NodeJS.ProcessEnv = { ...process.env, GITHUB_OUTPUT: output };
  delete env.GITHUB_STEP_SUMMARY;
  delete env.GITHUB_ACTIONS;
  execFileSync(process.execPath, ["scripts/tests/ci-lane.mjs", "--files-json", files], { env, encoding: "utf8" });
  const out = Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map(l => [l.slice(0, l.indexOf("=")), l.slice(l.indexOf("=") + 1)]));
  return { lane: out.lane as string, tests: out.tests ? out.tests.split(" ") : [], run: out.run === "true" };
}

const FULL = { lane: "full", tests: [], run: true };

describe("CI lane for Chat browser tests", () => {
  it("runs no browser test for essays and other written content", () => {
    expect(lane("content/essays/some-essay.mdx")).toEqual({ lane: "fast", tests: [], run: false });
    expect(lane("content/business/update.md")).toEqual({ lane: "fast", tests: [], run: false });
  });

  it("sends code under content/ to the full suite", () => {
    expect(lane("content/podcastEpisodes.ts")).toEqual(FULL);
    expect(lane("content/essays/some-essay.mdx", "content/podcastEpisodes.ts")).toEqual(FULL);
    expect(lane("content/essays/data.json")).toEqual(FULL);
  });

  it("runs the FAQ test when the chat guide changes", () => {
    expect(lane("content/chat-guide.md")).toEqual({ lane: "fast", tests: ["chat-faq"], run: true });
  });

  it("keeps the TV episode list on the TV test", () => {
    expect(lane("content/tv/financialTomfoolery.ts")).toEqual({ lane: "fast", tests: ["chat-tv-home"], run: true });
  });

  it("runs no browser test for plain docs", () => {
    expect(lane("docs/chat-faq.md", "README.md", "scripts/README.md")).toEqual({ lane: "fast", tests: [], run: false });
    expect(lane({ filename: "docs/old-note.md", status: "removed" })).toEqual({ lane: "fast", tests: [], run: false });
  });

  it("sends anything under lib/ that is not a unit test to the full suite, markdown included", () => {
    expect(lane("lib/clarity/COMMUNICATION_STANDARDS.md")).toEqual(FULL);
    expect(lane("lib/README.md")).toEqual(FULL);
    expect(lane("docs/chat-faq.md", "lib/clarity/COMMUNICATION_STANDARDS.md")).toEqual(FULL);
  });

  it("sends docs/strategies to the full suite", () => {
    expect(lane("docs/strategies/black-swan.md")).toEqual(FULL);
    expect(lane({ filename: "docs/strategies/new.md", status: "added" })).toEqual(FULL);
  });

  it("runs the crossword test when its example puzzle changes", () => {
    expect(lane("lib/__tests__/fixtures/crossword-example.json")).toEqual({ lane: "fast", tests: ["chat-crossword"], run: true });
    expect(lane({ filename: "lib/__tests__/fixtures/crossword-example.json", status: "removed" })).toEqual(FULL);
  });

  it("runs no browser test for other unit test files", () => {
    expect(lane("lib/__tests__/chatGuide.test.ts", "lib/__tests__/fixtures/avatar-sample.heic")).toEqual({ lane: "fast", tests: [], run: false });
  });

  it("runs the What's New pictures test for docs/whats-new", () => {
    expect(lane({ filename: "docs/whats-new/999/after.png", status: "added" }, "docs/whats-new/581/captions.json"))
      .toEqual({ lane: "fast", tests: ["chat-whats-new-pictures"], run: true });
  });

  it("runs every mapped test together and goes full when one file is not covered", () => {
    expect(lane("content/chat-guide.md", "docs/whats-new/581/captions.json", "lib/__tests__/fixtures/crossword-example.json", "docs/chat-faq.md").tests)
      .toEqual(["chat-crossword", "chat-faq", "chat-whats-new-pictures"]);
    expect(lane("content/chat-guide.md", "lib/chatGuide.ts")).toEqual(FULL);
  });

  it("goes full when a file moves between rules", () => {
    expect(lane({ filename: "docs/moved.md", status: "renamed", previous_filename: "lib/clarity/COMMUNICATION_STANDARDS.md" })).toEqual(FULL);
    expect(lane({ filename: "content/essays/guide.md", status: "renamed", previous_filename: "content/chat-guide.md" })).toEqual(FULL);
  });
});
