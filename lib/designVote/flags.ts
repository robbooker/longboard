import { DESIGN_VOTE_ENTRIES, DESIGN_VOTE_OFFER_ON, DESIGN_VOTE_OFFER_URL, DESIGN_VOTE_OPEN, DESIGN_VOTE_REVEAL, DESIGN_VOTE_SCREENS } from "@/content/designVote";
import { DESIGN_VOTE_CLOSES_AT, DESIGN_VOTE_RULES_FINAL } from "@/content/designVoteRules";
import { hasOfferEnded } from "@/lib/webinar/secondPaycheck";
import type { DesignVoteContent, DesignVoteFlags } from "./ballot";

// The vote's switches and content as the server reads them. In production the content files are the
// only switches. Outside production (the local dev server the browser tests run against),
// DESIGN_VOTE_TEST_FLAGS can override them so every state can be tested whatever the content files
// say today: open, closed (not open yet), reveal, no-reveal, rules-final, draft-rules, no-offer,
// ended (past the closing time), in-date (neither the vote nor the briefing has reached its closing
// time, so the browser test keeps working after both have). The setting is ignored when NODE_ENV is
// "production", which is every deployment of the site, previews included.

function testFlags(): string[] {
  if (process.env.NODE_ENV === "production") return [];
  return (process.env.DESIGN_VOTE_TEST_FLAGS ?? "").split(",").map((flag) => flag.trim());
}

/** True once the closing minute (DESIGN_VOTE_CLOSES_AT) is over. */
export function designVoteEnded(now: number = Date.now(), closesAt: string = DESIGN_VOTE_CLOSES_AT): boolean {
  const closes = Date.parse(closesAt);
  return !Number.isNaN(closes) && now >= closes + 60_000;
}

export function designVoteFlags(now: number = Date.now()): DesignVoteFlags {
  const forced = testFlags();
  return {
    open: !forced.includes("closed") && (DESIGN_VOTE_OPEN || forced.includes("open")),
    reveal: !forced.includes("no-reveal") && (DESIGN_VOTE_REVEAL || forced.includes("reveal")),
    rulesFinal: !forced.includes("draft-rules") && (DESIGN_VOTE_RULES_FINAL || forced.includes("rules-final")),
    ended: (designVoteEnded(now) && !forced.includes("in-date")) || forced.includes("ended"),
  };
}

/** Where the finished page's "Watch the video" button goes, or null: switched off, or the $1 price the card names has ended. */
export function designVoteOfferUrl(now: number = Date.now()): string | null {
  const forced = testFlags();
  if (forced.includes("no-offer")) return null;
  if (hasOfferEnded(new Date(now)) && !forced.includes("in-date")) return null;
  return DESIGN_VOTE_OFFER_ON ? DESIGN_VOTE_OFFER_URL : null;
}

export function designVoteContent(): DesignVoteContent {
  return { screens: DESIGN_VOTE_SCREENS, entries: DESIGN_VOTE_ENTRIES };
}
