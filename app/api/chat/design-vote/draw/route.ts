import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { drawWinners, eligibleEntries } from "@/lib/designVote/draw";
import { designVoteContent, designVoteFlags } from "@/lib/designVote/flags";
import { votersWhoFinished } from "@/lib/designVote/results";
import { readAllEntries, readAllPicks, readDraws, saveDraw } from "@/lib/designVote/store";
export const dynamic = "force-dynamic";

// The design vote's prize draw. Admins only, signed in as a person (no API tokens).
// It can only be run once voting has closed (DESIGN_VOTE_CLOSES_AT); before that it answers 409.
// Two winners are chosen with the server's cryptographic random numbers from the entries whose
// voter finished every screen having chosen at least one design (an email address entered more than
// once counts once), and the draw is written down (chat_design_vote_draws, which cannot be
// changed or deleted) before anything is shown. So it cannot be quietly run again until the result
// suits: a first draw needs { }; once there is a draw, another needs { redraw: true, reason } and is
// recorded beside the first with its reason. Nobody is emailed. The winners' addresses are not in
// this answer; the results page (admins only) shows them from the record.

const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function POST(req: NextRequest) {
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req, undefined, { fresh: true });
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (auth.apiToken || auth.agent || !isChatAdmin(auth)) return json({ error: "not_found" }, 404);
  // Not while people are still voting and entering: the draw opens once the closing time has passed.
  if (!designVoteFlags().ended) return json({ error: "not_closed", message: "The draw opens after voting closes." }, 409);
  const body = (await req.json().catch(() => null)) as { redraw?: unknown; reason?: unknown } | null;
  const redraw = body?.redraw === true;
  const reason = typeof body?.reason === "string" ? body.reason.trim() : "";
  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable", message: "The draw is unavailable. Please try again." }, 503);
  try {
    const draws = await readDraws(db);
    if (draws.length && !redraw) return json({ error: "already_drawn", message: "The draw has already been made." }, 409);
    if (!draws.length && redraw) return json({ error: "no_draw_yet", message: "There is no draw to do again yet." }, 409);
    if (redraw && (reason.length < 3 || reason.length > 300)) return json({ error: "reason_needed", message: "Please say why the draw is being done again." }, 400);
    const [entries, picks] = await Promise.all([readAllEntries(db), readAllPicks(db)]);
    const eligible = eligibleEntries(entries, votersWhoFinished(designVoteContent(), picks));
    const winners = drawWinners(eligible);
    if (!winners) return json({ error: "too_few", message: "A draw needs at least two different email addresses from voters who finished every screen." }, 409);
    const saved = await saveDraw(db, { number: draws.length + 1, drawnBy: auth.user.id, eligible: eligible.length, winners, reason: redraw ? reason : null });
    if (saved === "taken") return json({ error: "already_drawn", message: "Someone else has just made this draw." }, 409);
    if (saved === "failed") return json({ error: "unavailable", message: "The draw could not be recorded, so no winners were chosen. Please try again." }, 503);
    return json({ ok: true, draw: draws.length + 1 }, 201);
  } catch {
    return json({ error: "unavailable", message: "The draw is unavailable. Please try again." }, 503);
  }
}
