// A member's saved Goal Grid, and the count of their Tips requests. Service role only: the account
// id always comes from the verified sign-in, never from the request.
import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyGoalGrid, parseGoalGrid, type GoalGrid } from "@/lib/goalGrid/model";
import { GOAL_GRID_TIPS_PER_DAY, GOAL_GRID_TIPS_PER_HOUR, GOAL_GRID_TIPS_TOTAL_PER_DAY } from "@/lib/goalGrid/tipsConfig";

type Db = Pick<SupabaseClient, "from" | "rpc">;

export type GoalGridLoad = { ok: true; grid: GoalGrid; updatedAt: string | null } | { ok: false };

/** The member's grid, or an empty one when they have none yet. Not ok when it could not be read. */
export async function loadGoalGrid(db: Db, accountId: string): Promise<GoalGridLoad> {
  try {
    const { data, error } = await db.from("chat_goal_grids").select("grid,updated_at").eq("account_id", accountId).maybeSingle();
    if (error) return { ok: false };
    if (!data) return { ok: true, grid: emptyGoalGrid(), updatedAt: null };
    const row = data as { grid: unknown; updated_at: string };
    const grid = parseGoalGrid(row.grid);
    // A row this code cannot read is never shown as an empty grid: the next save would wipe it.
    return grid ? { ok: true, grid, updatedAt: row.updated_at } : { ok: false };
  } catch {
    return { ok: false };
  }
}

/** Saves the member's one grid (already checked by parseGoalGrid). Returns the save's time, or null when it failed. */
export async function saveGoalGrid(db: Db, accountId: string, grid: GoalGrid): Promise<string | null> {
  const updatedAt = new Date().toISOString();
  try {
    const { error } = await db.from("chat_goal_grids").upsert({ account_id: accountId, grid, updated_at: updatedAt }, { onConflict: "account_id" });
    return error ? null : updatedAt;
  } catch {
    return null;
  }
}

export type GoalGridTipsAllowance = "ok" | "hour" | "day" | "total" | "unavailable";

/**
 * Counts one Tips request against the member's hourly and daily limits and the daily ceiling for
 * all members together, in the database so every server instance shares the count. When the count cannot be kept the answer is "unavailable" and
 * no model call is made: a limit that cannot be checked is not a reason to spend without one.
 */
export async function consumeGoalGridTip(db: Db, accountId: string): Promise<GoalGridTipsAllowance> {
  try {
    const { data, error } = await db.rpc("chat_goal_grid_tips_consume", { p_account: accountId, p_per_hour: GOAL_GRID_TIPS_PER_HOUR, p_per_day: GOAL_GRID_TIPS_PER_DAY, p_total_per_day: GOAL_GRID_TIPS_TOTAL_PER_DAY });
    if (error) return "unavailable";
    return data === "ok" || data === "hour" || data === "day" || data === "total" ? data : "unavailable";
  } catch {
    return "unavailable";
  }
}
