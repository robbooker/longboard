import { NextRequest } from "next/server";
import {
  CROSSWORD_DETAIL_COLUMNS,
  CROSSWORD_PROGRESS_COLUMNS,
  crosswordContext,
  crosswordJson,
  isCrosswordUuid,
  type CrosswordProgressRow,
  type CrosswordRow,
} from "@/lib/crosswordServer";
import { emptyRevealed, isPublished, type CrosswordDetailResponse } from "@/lib/crossword";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Returns one crossword puzzle (grid + clues) and this member's saved progress.
 * Returns 404 for unknown ids or unpublished puzzles unless the caller is an admin.
 */
export async function GET(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const gate = await crosswordContext(req);
  if (!gate.ok) return gate.response;
  const { db, auth, canSeeUpcoming } = gate.ctx;

  const { id } = await context.params;
  if (!isCrosswordUuid(id)) return crosswordJson({ error: "not_found" }, 404);

  try {
    const puzzleRes = await db
      .from("chat_crosswords")
      .select(CROSSWORD_DETAIL_COLUMNS)
      .eq("id", id)
      .maybeSingle();
    if (puzzleRes.error) return crosswordJson({ error: "crossword_unavailable" }, 503);
    const row = puzzleRes.data as CrosswordRow | null;
    if (!row) return crosswordJson({ error: "not_found" }, 404);

    const published = isPublished(row.publish_on, new Date());
    if (!published && !canSeeUpcoming) return crosswordJson({ error: "not_found" }, 404);

    const progressRes = await db
      .from("chat_crossword_progress")
      .select(CROSSWORD_PROGRESS_COLUMNS)
      .eq("account_id", auth.user.id)
      .eq("puzzle_id", row.id)
      .maybeSingle();
    if (progressRes.error) return crosswordJson({ error: "crossword_unavailable" }, 503);
    const saved = progressRes.data as CrosswordProgressRow | null;

    const body: CrosswordDetailResponse = {
      accountId: auth.user.id,
      puzzle: {
        id: row.id,
        publishOn: row.publish_on,
        title: row.title,
        size: row.size,
        grid: row.grid,
        across: row.across,
        down: row.down,
        ...(!published ? { upcoming: true } : {}),
      },
      progress: saved
        ? {
            letters: saved.letters,
            revealed: saved.revealed || emptyRevealed(row.grid),
            seconds: saved.seconds,
            checks: saved.checks,
            reveals: saved.reveals,
            solvedAt: saved.solved_at,
            updatedAt: saved.updated_at,
          }
        : null,
    };

    return crosswordJson(body);
  } catch {
    return crosswordJson({ error: "crossword_unavailable" }, 503);
  }
}
