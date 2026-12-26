import type { NextRequest } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { buildBallot } from "@/lib/designVote/ballot";
import { COMMENT_THANKS, readCommentForm } from "@/lib/designVote/draw";
import { claimDesignVoteSlot, json, openDesignVoteRequest, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks, saveComment } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: the one optional question on the finished page, "What made you choose
// the ones you did?". Body: { text, website }. Plain text, up to 500 characters, one answer per
// voter (a second one gets the same thanks and is not saved), only from a voter who has finished
// every screen. `website` is the hidden trap field. Nothing comes back but the thanks.

const thanks = () => json({ ok: true, message: COMMENT_THANKS });

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  const { content, db } = opened;
  // An admin's preview while the vote is closed: checked, never saved.
  if (opened.preview) {
    const form = readCommentForm(await req.json().catch(() => null));
    return form.ok ? thanks() : json({ error: "invalid", message: form.error }, 400);
  }
  const voterId = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  if (!voterId) return json({ error: "no_voter", message: "Please finish the vote first." }, 401);
  if (!withinDesignVoteLimit("comment", req, voterId)) return json({ error: "rate_limited", message: "Please wait a few minutes and try again." }, 429);
  const form = readCommentForm(await req.json().catch(() => null));
  if (!form.ok) return json({ error: "invalid", message: form.error }, 400);
  if ("trap" in form) return thanks();
  try {
    if (!buildBallot(content, voterId, await readVoterPicks(db, voterId)).complete) return json({ error: "not_yet", message: "Please finish the vote first." }, 403);
    if (!(await claimDesignVoteSlot(db, "comment", req))) return json({ error: "rate_limited", message: "Please try again later." }, 429);
    return (await saveComment(db, voterId, form.text)) === "failed" ? json({ error: "unavailable", message: "We could not save that. Please try again." }, 503) : thanks();
  } catch {
    return json({ error: "unavailable", message: "We could not save that. Please try again." }, 503);
  }
}
