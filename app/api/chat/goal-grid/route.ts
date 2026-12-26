import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { canUseGoalGrid } from "@/lib/goalGrid/access";
import { GOAL_GRID_MAX_BYTES, parseGoalGrid } from "@/lib/goalGrid/model";
import { loadGoalGrid, saveGoalGrid } from "@/lib/goalGrid/store.server";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) => NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });
/** The grid plus its JSON wrapper: anything longer cannot be a valid grid, so it is not even parsed. */
const BODY_MAX = GOAL_GRID_MAX_BYTES + 1_000;

/**
 * A member's one Goal Grid. GET returns it (an empty grid when they have none yet). PUT {grid}
 * checks the whole grid's shape and size and saves it over the last one; a grid that is not
 * exactly a grid is a 400 and nothing is saved. The account always comes from the verified
 * sign-in, never from the request.
 */
async function handle(req: NextRequest, write: boolean) {
  if (write && !requestOriginAllowed(req)) return json({ error: "origin_not_allowed" }, 403);
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  if (!canUseGoalGrid(auth)) return json({ error: "not_found" }, 404);
  const db = createChatAdminClient();
  if (!db) return json({ error: "grid_unavailable" }, 503);
  if (!write) {
    const loaded = await loadGoalGrid(db, auth.user.id);
    return loaded.ok ? json({ grid: loaded.grid, updatedAt: loaded.updatedAt }) : json({ error: "grid_unavailable" }, 503);
  }
  const raw = await req.text().catch(() => "");
  if (raw.length > BODY_MAX) return json({ error: "too_large" }, 413);
  let payload: { grid?: unknown } | null = null;
  try {
    payload = JSON.parse(raw);
  } catch {
    return json({ error: "invalid_grid" }, 400);
  }
  const grid = parseGoalGrid(payload?.grid);
  if (!grid) return json({ error: "invalid_grid" }, 400);
  const updatedAt = await saveGoalGrid(db, auth.user.id, grid);
  return updatedAt ? json({ saved: true, updatedAt }) : json({ error: "grid_unavailable" }, 503);
}
export const GET = (req: NextRequest) => handle(req, false);
export const PUT = (req: NextRequest) => handle(req, true);
