import type { NextRequest } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { DESIGN_VOTE_PRIZE_LINE } from "@/content/designVoteRules";
import { buildBallot, checkPick, publicState, readPreviewPicks } from "@/lib/designVote/ballot";
import { claimDesignVoteSlot, json, offerUrlFor, openDesignVoteRequest, PREVIEW_VOTER, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks, savePick, voterCommented, voterEntered } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: one pick. Body: { screen, a, b, winner } with winner one of a and b, or
// null for a skip, plus two things the page measured: decisionMs (how long the choice took) and
// width (the page's width, kept only as phone, tablet or desktop). It is saved only when it is the pair this voter's bracket shows next
// (checkPick), so a script cannot add picks of its own choosing. The answer is the voter's new state.
// While the vote is closed only an admin gets here, as a preview: the body also carries the picks
// the page is holding (previewPicks), the new pick is checked against them the same way, and the
// answer is the state after it. Nothing is saved.

const SLOW_DOWN = "That was a lot of picks very quickly. Please wait a minute and carry on.";

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  const { content, flags, viewer, db } = opened;
  if (opened.preview) {
    const body = (await req.json().catch(() => null)) as { previewPicks?: unknown } | null;
    const held = readPreviewPicks(body?.previewPicks);
    const stateOf = (all: typeof held) => publicState(buildBallot(content, PREVIEW_VOTER, all), flags, { admin: viewer.admin, entered: false, preview: true, offerUrl: offerUrlFor(viewer) }, DESIGN_VOTE_PRIZE_LINE);
    const checked = checkPick(content, buildBallot(content, PREVIEW_VOTER, held), body);
    if (!checked.ok) return json({ error: checked.error, ...(checked.status === 409 ? { state: stateOf(held) } : {}) }, checked.status);
    return json({ state: stateOf([...held, checked.pick]) }, 201);
  }
  // No cookie, or one this server did not sign: the page asks for its state again and starts there.
  const voterId = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  if (!voterId) return json({ error: "no_voter" }, 401);
  if (!withinDesignVoteLimit("pick", req, voterId)) return json({ error: "rate_limited", message: SLOW_DOWN }, 429);
  const body = await req.json().catch(() => null);
  try {
    const picks = await readVoterPicks(db, voterId);
    const stateOf = async (all: typeof picks) => {
      const ballot = buildBallot(content, voterId, all);
      const [entered, commented] = await Promise.all([voterEntered(db, voterId), ballot.complete ? voterCommented(db, voterId) : false]);
      return publicState(ballot, flags, { admin: viewer.admin, entered, commented, offerUrl: offerUrlFor(viewer) }, DESIGN_VOTE_PRIZE_LINE);
    };
    const checked = checkPick(content, buildBallot(content, voterId, picks), body);
    // Not the pair that is next (an old tab, a double tap, a script): nothing is saved, and the
    // page is told where the voter really is.
    if (!checked.ok) return json({ error: checked.error, ...(checked.status === 409 ? { state: await stateOf(picks) } : {}) }, checked.status);
    if (picks.length === 0 && !(await claimDesignVoteSlot(db, "ballot", req))) return json({ error: "rate_limited", message: "Too many votes have come from this connection. Please try again later." }, 429);
    const saved = await savePick(db, voterId, viewer.accountId, checked.pick, checked.measure);
    if (saved === "failed") return json({ error: "unavailable" }, 503);
    return json({ state: await stateOf(saved === "saved" ? [...picks, checked.pick] : await readVoterPicks(db, voterId)) }, 201);
  } catch {
    return json({ error: "unavailable" }, 503);
  }
}
