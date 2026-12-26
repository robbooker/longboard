import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { canUseGoalGrid } from "@/lib/goalGrid/access";
import { consumeGoalGridTip } from "@/lib/goalGrid/store.server";
import { parseGoalGridTipsRequest, type GoalGridTipKind } from "@/lib/goalGrid/tips";
import { GOAL_GRID_TIPS_MESSAGES, type GoalGridTipsError } from "@/lib/goalGrid/tipsText";
import { GOAL_GRID_TIPS_BODY_MAX } from "@/lib/goalGrid/tipsConfig";
import { askGoalGridTips, goalGridTipsOn } from "@/lib/goalGrid/tipsModel.server";
export const dynamic = "force-dynamic";
export const maxDuration = 30;
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
const refuse = (error: GoalGridTipsError, status: number) => json({ error, message: GOAL_GRID_TIPS_MESSAGES[error] }, status);

/** One line per request that got as far as Tips: what happened and how long it took. Never the grid's text or who asked. */
function record(outcome: string, kind: GoalGridTipKind | null, started: number, status?: number) {
  console.info("[goal-grid-tips]", { outcome, kind, ms: Date.now() - started, ...(status ? { status } : {}) });
}

/**
 * Tips for a member's Goal Grid, from an AI model. POST {kind, grid, area?, question?}: kind is
 * "areas" (areas for the goal), "actions" (actions for one area), "review" (the whole grid) or
 * "ask" (the member's own question). The answer is {suggestions: [{text}], note}.
 *
 * Signed-in members only, from this site only, a limited number an hour and a day per member and
 * a daily ceiling for all members together (counted in the database). The model is sent the grid's text and the question and nothing else;
 * its reply is checked before anything is returned, and every failure reads as a plain sentence
 * in `message`. With no key set, or the switch off, it answers "tips_off" and makes no call.
 */
export async function POST(req: NextRequest) {
  const started = Date.now();
  if (!requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canUseGoalGrid(auth)) return json({ error: "not_found" }, 404);
  if (!goalGridTipsOn()) {
    record("off", null, started);
    return refuse("tips_off", 503);
  }
  const raw = await req.text().catch(() => "");
  if (raw.length > GOAL_GRID_TIPS_BODY_MAX) return refuse("too_large", 413);
  let payload: unknown = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    return refuse("invalid_request", 400);
  }
  const parsed = parseGoalGridTipsRequest(payload);
  if (!parsed.ok) return refuse(parsed.error, 400);
  const { request } = parsed;
  const db = createChatAdminClient();
  const allowance = db ? await consumeGoalGridTip(db, auth.user.id) : "unavailable";
  if (allowance !== "ok") {
    record(allowance === "unavailable" ? "limit_unavailable" : `limit_${allowance}`, request.kind, started);
    if (allowance === "unavailable") return refuse("tips_failed", 503);
    if (allowance === "total") return refuse("tips_busy", 503);
    return refuse(allowance === "hour" ? "tips_limit_hour" : "tips_limit_day", 429);
  }
  const answer = await askGoalGridTips(request);
  record(answer.outcome, request.kind, started, answer.outcome === "ok" ? undefined : answer.status);
  if (answer.outcome === "ok") return json({ kind: request.kind, area: request.area, suggestions: answer.tips.suggestions, note: answer.tips.note });
  if (answer.outcome === "off") return refuse("tips_off", 503);
  if (answer.outcome === "timeout") return refuse("tips_slow", 504);
  return refuse("tips_failed", 502);
}
