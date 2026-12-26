import type { NextRequest } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { buildBallot } from "@/lib/designVote/ballot";
import { json, openDesignVoteRequest, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks, saveOfferClick } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: notes that a finished voter pressed "Watch the video", so the admin page
// can show a count. No body is read, and nothing is kept but the voter id the vote already holds
// (once per voter). The answer is always the same and says nothing.

const noted = () => json({ ok: true });

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  if (opened.preview) return noted();
  const voterId = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  if (!voterId || !withinDesignVoteLimit("click", req, voterId)) return noted();
  try {
    // The card is only on the finished page, so only a finished voter's press is counted.
    if (buildBallot(opened.content, voterId, await readVoterPicks(opened.db, voterId)).complete) await saveOfferClick(opened.db, voterId);
  } catch {
    // A count that misses one press is fine; the voter is on their way to the video.
  }
  return noted();
}
