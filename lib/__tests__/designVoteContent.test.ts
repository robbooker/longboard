import { existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { DESIGN_VOTE_ENTRIES, DESIGN_VOTE_OPEN, DESIGN_VOTE_REVEAL, DESIGN_VOTE_SCREENS } from "@/content/designVote";
import { DESIGN_VOTE_PRIZE_LINE, DESIGN_VOTE_RULES, DESIGN_VOTE_RULES_FINAL } from "@/content/designVoteRules";
import { designVoteContentProblems } from "../designVote/ballot";
import { designVoteFlags } from "../designVote/flags";

// Checks the two content files as they are today. Whoever swaps in the real screens, designs and
// rules gets told here, in plain words, if something is off.
const root = process.cwd();

describe("content/designVote.ts", () => {
  it("has no mistakes (ids, screens, pictures, nothing that gives a style away)", () => {
    expect(designVoteContentProblems({ screens: DESIGN_VOTE_SCREENS, entries: DESIGN_VOTE_ENTRIES })).toEqual([]);
  });

  it("every picture is a real file in public/design-vote/, and none is heavy", () => {
    for (const entry of DESIGN_VOTE_ENTRIES) {
      const file = join(root, "public", entry.image);
      expect(existsSync(file), `${entry.image} is missing from public/`).toBe(true);
      expect(statSync(file).size, `${entry.image} is over 1.5 MB`).toBeLessThan(1_500_000);
    }
  });

  it("no picture in public/design-vote/ is named after a style", () => {
    const words = new Set(DESIGN_VOTE_ENTRIES.flatMap((entry) => entry.style.toLowerCase().split(/[^a-z0-9]+/).filter((word) => word.length >= 4)));
    for (const file of readdirSync(join(root, "public/design-vote"))) for (const word of words) expect(file.toLowerCase(), `${file} names a style`).not.toContain(word);
  });

  it("the switches are booleans, and the server reads them as they are", () => {
    expect(typeof DESIGN_VOTE_OPEN).toBe("boolean");
    expect(typeof DESIGN_VOTE_REVEAL).toBe("boolean");
    const before = process.env.DESIGN_VOTE_TEST_FLAGS;
    delete process.env.DESIGN_VOTE_TEST_FLAGS;
    expect(designVoteFlags()).toEqual({ open: DESIGN_VOTE_OPEN, reveal: DESIGN_VOTE_REVEAL, rulesFinal: DESIGN_VOTE_RULES_FINAL });
    if (before !== undefined) process.env.DESIGN_VOTE_TEST_FLAGS = before;
  });

  it("the test switch can never open the vote in production", () => {
    const env = process.env as Record<string, string | undefined>;
    const before = { flags: env.DESIGN_VOTE_TEST_FLAGS, node: env.NODE_ENV };
    env.DESIGN_VOTE_TEST_FLAGS = "open,reveal,rules-final";
    expect(designVoteFlags()).toEqual({ open: true, reveal: true, rulesFinal: true });
    env.NODE_ENV = "production";
    expect(designVoteFlags()).toEqual({ open: DESIGN_VOTE_OPEN, reveal: DESIGN_VOTE_REVEAL, rulesFinal: DESIGN_VOTE_RULES_FINAL });
    env.NODE_ENV = before.node;
    if (before.flags === undefined) delete env.DESIGN_VOTE_TEST_FLAGS;
    else env.DESIGN_VOTE_TEST_FLAGS = before.flags;
  });
});

describe("content/designVoteRules.ts", () => {
  it("covers every part the giveaway rules need", () => {
    const text = DESIGN_VOTE_RULES.map((section) => `${section.title} ${section.paragraphs.join(" ")}`).join(" ").toLowerCase();
    for (const part of ["no purchase", "who can enter", "entry dates", "at random", "finished every screen", "$150", "contacted", "sponsor"]) expect(text, `the rules do not mention "${part}"`).toContain(part);
    for (const section of DESIGN_VOTE_RULES) expect(section.paragraphs.length).toBeGreaterThan(0);
  });

  it("cannot be marked final while any PLACEHOLDER text is left", () => {
    const placeholders = DESIGN_VOTE_RULES.flatMap((section) => section.paragraphs).filter((paragraph) => paragraph.includes("PLACEHOLDER"));
    if (DESIGN_VOTE_RULES_FINAL) expect(placeholders, "DESIGN_VOTE_RULES_FINAL is true but these are still placeholders").toEqual([]);
    else expect(DESIGN_VOTE_RULES_FINAL).toBe(false);
  });

  it("the prize line says what Rob asked for", () => {
    expect(DESIGN_VOTE_PRIZE_LINE).toBe("Want to be in the draw? Two voters will each win a library of trading books worth $150.");
  });
});

describe("design vote copy", () => {
  it("has no em or en dashes in anything a visitor reads", () => {
    const files = ["content/designVote.ts", "content/designVoteRules.ts", "components/designVote/DesignVote.tsx", "components/designVote/DrawForm.tsx", "components/designVote/DrawPanel.tsx", "app/design-vote/page.tsx", "app/design-vote/rules/page.tsx", "app/chat/design-vote/results/page.tsx", "app/api/design-vote/pick/route.ts", "app/api/design-vote/entry/route.ts", "app/api/chat/design-vote/draw/route.ts", "lib/designVote/draw.ts"];
    for (const file of files) expect(readFileSync(resolve(root, file), "utf8"), file).not.toMatch(/\u2014|\u2013/);
  });
});
