import type { NextRequest } from "next/server";
import { buildBallot } from "@/lib/designVote/ballot";
import { everyoneResults } from "@/lib/designVote/everyone";
import { json, openDesignVoteRequest, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: "How everyone voted", for the finished page. Only a voter who has
// finished every screen gets it (the same gate as the code names): anyone else, and anyone without
// a voter cookie, is refused, so results cannot sway a vote still being cast. The answer is totals
// over all voters and nothing about any one of them; it holds no breakdown until 20 voters have
// finished; and it is worked out at most once a minute (lib/designVote/everyone.ts).

export async function GET(req: NextRequest) {
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  // An admin's preview saves nothing, so there is no finished ballot to check: nothing to show.
  if (opened.preview) return json({ ready: false, voters: 0, needed: 0, preview: true });
  const voterId = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  if (!voterId) return json({ error: "no_voter" }, 401);
  if (!withinDesignVoteLimit("everyone", req, voterId)) return json({ error: "rate_limited" }, 429);
  try {
    if (!buildBallot(opened.content, voterId, await readVoterPicks(opened.db, voterId)).complete) return json({ error: "not_yet" }, 403);
    return json(await everyoneResults(opened.db));
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
