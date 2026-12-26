import type { NextRequest } from "next/server";
import { DESIGN_VOTE_PRIZE_LINE } from "@/content/designVoteRules";
import { buildBallot, publicState } from "@/lib/designVote/ballot";
import { json, openDesignVoteRequest } from "@/lib/designVote/server";
import { readVoterPicks, voterEntered } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, DESIGN_VOTER_COOKIE_OPTIONS, newVoter, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: where this voter is. A first visit gets a new random voter id in an
// httpOnly cookie (lib/designVote/voter.ts); after that the cookie is the voter, and their place is
// worked out from their saved picks. The answer holds only this voter's own state: design ids and
// pictures, never a style name (unless the reveal switch is on, and then only their own favourites),
// and nothing about any other voter.

export async function GET(req: NextRequest) {
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  const { content, flags, viewer, db } = opened;
  const known = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  const fresh = known ? null : newVoter();
  const voterId = known ?? fresh?.voterId;
  if (!voterId) return json({ error: "unavailable" }, 503);
  try {
    // A brand-new voter has nothing saved: no need to ask the database.
    const [picks, entered] = known ? await Promise.all([readVoterPicks(db, known), voterEntered(db, known)]) : [[], false];
    const state = publicState(buildBallot(content, voterId, picks), flags, { admin: viewer.admin, entered }, DESIGN_VOTE_PRIZE_LINE);
    const response = json(state);
    if (fresh) response.cookies.set(DESIGN_VOTER_COOKIE, fresh.cookie, DESIGN_VOTER_COOKIE_OPTIONS);
    return response;
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
