import type { NextRequest } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { DESIGN_VOTE_PRIZE_LINE } from "@/content/designVoteRules";
import { buildBallot, checkPick, publicState } from "@/lib/designVote/ballot";
import { claimDesignVoteSlot, json, openDesignVoteRequest, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks, savePick, voterEntered } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: one pick. Body: { screen, a, b, winner } with winner one of a and b, or
// null for a skip. It is saved only when it is the pair this voter's bracket shows next
// (checkPick), so a script cannot add picks of its own choosing. The answer is the voter's new state.

const SLOW_DOWN = "That was a lot of picks very quickly. Please wait a minute and carry on.";

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  const { content, flags, viewer, db } = opened;
  // No cookie, or one this server did not sign: the page asks for its state again and starts there.
  const voterId = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  if (!voterId) return json({ error: "no_voter" }, 401);
  if (!withinDesignVoteLimit("pick", req, voterId)) return json({ error: "rate_limited", message: SLOW_DOWN }, 429);
  const body = await req.json().catch(() => null);
  try {
    const picks = await readVoterPicks(db, voterId);
    const stateOf = async (all: typeof picks) => publicState(buildBallot(content, voterId, all), flags, { admin: viewer.admin, entered: await voterEntered(db, voterId) }, DESIGN_VOTE_PRIZE_LINE);
    const checked = checkPick(content, buildBallot(content, voterId, picks), body);
    // Not the pair that is next (an old tab, a double tap, a script): nothing is saved, and the
    // page is told where the voter really is.
    if (!checked.ok) return json({ error: checked.error, ...(checked.status === 409 ? { state: await stateOf(picks) } : {}) }, checked.status);
    if (picks.length === 0 && !(await claimDesignVoteSlot(db, "ballot", req))) return json({ error: "rate_limited", message: "Too many votes have come from this connection. Please try again later." }, 429);
    const saved = await savePick(db, voterId, viewer.accountId, checked.pick);
    if (saved === "failed") return json({ error: "unavailable" }, 503);
    return json({ state: await stateOf(saved === "saved" ? [...picks, checked.pick] : await readVoterPicks(db, voterId)) }, 201);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
