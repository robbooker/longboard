import type { NextRequest } from "next/server";
import { DESIGN_VOTE_PRIZE_LINE } from "@/content/designVoteRules";
import { buildBallot, publicState } from "@/lib/designVote/ballot";
import { json, offerUrlFor, openDesignVoteRequest, PREVIEW_VOTER, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks, voterCommented, voterEntered } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, DESIGN_VOTER_COOKIE_OPTIONS, newVoter, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: where this voter is. A first visit gets a new random voter id in an
// httpOnly cookie (lib/designVote/voter.ts); after that the cookie is the voter, and their place is
// worked out from their saved picks. The answer holds only this voter's own state: design ids and
// pictures, never a style name (unless the reveal switch is on, and then only their own favourites),
// and nothing about any other voter.
// While the vote is closed only an admin gets here, as a preview: the start of the vote, no cookie,
// nothing read or saved. The page holds the preview's picks itself.

export async function GET(req: NextRequest) {
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  const { content, flags, viewer, db } = opened;
  if (opened.preview) return json(publicState(buildBallot(content, PREVIEW_VOTER, []), flags, { admin: viewer.admin, entered: false, preview: true }, DESIGN_VOTE_PRIZE_LINE));
  const known = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  // Generous: a page asks once when it opens. Only a script asking over and over meets this.
  if (known && !withinDesignVoteLimit("state", req, known)) return json({ error: "rate_limited" }, 429);
  const fresh = known ? null : newVoter();
  const voterId = known ?? fresh?.voterId;
  if (!voterId) return json({ error: "unavailable" }, 503);
  try {
    // A brand-new voter has nothing saved: no need to ask the database.
    const [picks, entered] = known ? await Promise.all([readVoterPicks(db, known), voterEntered(db, known)]) : [[], false];
    const ballot = buildBallot(content, voterId, picks);
    // Only a finished voter is asked the question, so only then is it worth a read.
    const commented = known && ballot.complete ? await voterCommented(db, known) : false;
    const state = publicState(ballot, flags, { admin: viewer.admin, entered, commented, offerUrl: offerUrlFor(viewer) }, DESIGN_VOTE_PRIZE_LINE);
    const response = json(state);
    if (fresh) response.cookies.set(DESIGN_VOTER_COOKIE, fresh.cookie, DESIGN_VOTER_COOKIE_OPTIONS);
    return response;
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
