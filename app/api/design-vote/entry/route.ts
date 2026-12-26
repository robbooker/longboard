import type { NextRequest } from "next/server";
import { requestOriginAllowed } from "@/lib/chatAdmin";
import { buildBallot } from "@/lib/designVote/ballot";
import { DRAW_ENTERED_MESSAGE, readEntryForm } from "@/lib/designVote/draw";
import { claimDesignVoteSlot, json, openDesignVoteRequest, withinDesignVoteLimit } from "@/lib/designVote/server";
import { readVoterPicks, saveEntry } from "@/lib/designVote/store";
import { DESIGN_VOTER_COOKIE, voterFromCookie } from "@/lib/designVote/voter";
export const dynamic = "force-dynamic";

// The design vote, public: an optional prize draw entry. Body: { email, agree, website }.
// It only records the entry. Nobody is subscribed to anything and no email is sent.
//  - Refused while the rules are a draft (admins excepted), and until the voter has finished a screen.
//  - One entry per voter. Every valid entry is saved, also when another voter has entered the same
//    address, so neither this answer nor the voter's state afterwards says whether an address is
//    already known. The draw counts an address once (lib/designVote/draw.ts, eligibleEntries).
//  - While the vote is closed (an admin's preview) the form is checked and nothing is saved.
//  - `website` is a hidden field: a script that fills it in gets the same answer and nothing is saved.
//  - The email address goes into the table and nowhere else: not a URL, not a log line, not the answer.

const done = () => json({ ok: true, message: DRAW_ENTERED_MESSAGE });

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const opened = await openDesignVoteRequest(req);
  if (!opened.ok) return opened.response;
  const { content, flags, viewer, db } = opened;
  if (!flags.rulesFinal && !viewer.admin) return json({ error: "draw_not_open", message: "The prize draw is not open yet." }, 403);
  if (opened.preview) {
    const form = readEntryForm(await req.json().catch(() => null));
    return form.ok ? done() : json({ error: "invalid", message: form.error }, 400);
  }
  const voterId = voterFromCookie(req.cookies.get(DESIGN_VOTER_COOKIE)?.value);
  if (!voterId) return json({ error: "no_voter", message: "Please vote on a screen first." }, 401);
  if (!withinDesignVoteLimit("entry", req, voterId)) return json({ error: "rate_limited", message: "Please wait a few minutes and try again." }, 429);
  const form = readEntryForm(await req.json().catch(() => null));
  if (!form.ok) return json({ error: "invalid", message: form.error }, 400);
  if ("trap" in form) return done();
  try {
    const ballot = buildBallot(content, voterId, await readVoterPicks(db, voterId));
    if (ballot.completed < 1) return json({ error: "not_yet", message: "Please finish a screen first." }, 403);
    if (!(await claimDesignVoteSlot(db, "entry", req))) return json({ error: "rate_limited", message: "Please try again later." }, 429);
    const saved = await saveEntry(db, { voterId, email: form.email, emailLower: form.emailLower, completedScreens: ballot.completed });
    return saved === "failed" ? json({ error: "unavailable", message: "We could not save that. Please try again." }, 503) : done();
  } catch {
    return json({ error: "unavailable", message: "We could not save that. Please try again." }, 503);
  }
}
