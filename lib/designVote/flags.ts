import { DESIGN_VOTE_ENTRIES, DESIGN_VOTE_OPEN, DESIGN_VOTE_REVEAL, DESIGN_VOTE_SCREENS } from "@/content/designVote";
import { DESIGN_VOTE_RULES_FINAL } from "@/content/designVoteRules";
import type { DesignVoteContent, DesignVoteFlags } from "./ballot";

// The vote's switches and content as the server reads them. In production the content files are the
// only switches. Outside production (the local dev server the browser tests run against),
// DESIGN_VOTE_TEST_FLAGS=open,reveal,rules-final can turn them on so the open vote can be tested
// while the content files still say closed. The setting is ignored when NODE_ENV is "production",
// which is every Vercel deployment, previews included.

function testFlags(): string[] {
  if (process.env.NODE_ENV === "production") return [];
  return (process.env.DESIGN_VOTE_TEST_FLAGS ?? "").split(",").map((flag) => flag.trim());
}

export function designVoteFlags(): DesignVoteFlags {
  const forced = testFlags();
  return {
    open: DESIGN_VOTE_OPEN || forced.includes("open"),
    reveal: DESIGN_VOTE_REVEAL || forced.includes("reveal"),
    rulesFinal: DESIGN_VOTE_RULES_FINAL || forced.includes("rules-final"),
  };
}

export function designVoteContent(): DesignVoteContent {
  return { screens: DESIGN_VOTE_SCREENS, entries: DESIGN_VOTE_ENTRIES };
}
