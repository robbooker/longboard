import { NextRequest } from "next/server";
import {
  CROSSWORD_LIST_COLUMNS,
  crosswordContext,
  crosswordJson,
  type CrosswordProgressRow,
  type CrosswordRow,
} from "@/lib/crosswordServer";
import { isPublished, progressStatus, type CrosswordSummary } from "@/lib/crossword";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Lists puzzles for Crossword and its Archive, newest first.
 * Members only receive published puzzles; admins also receive future ones flagged upcoming: true.
 */
export async function GET(req: NextRequest) {
  const gate = await crosswordContext(req);
  if (!gate.ok) return gate.response;
  const { db, auth, canSeeUpcoming } = gate.ctx;

  try {
    const now = new Date();
    const res = await db
      .from("chat_crosswords")
      .select(CROSSWORD_LIST_COLUMNS)
      .order("publish_on", { ascending: false });
    if (res.error) return crosswordJson({ error: "crossword_unavailable" }, 503);

    const allRows = (res.data ?? []) as Pick<CrosswordRow, "id" | "publish_on" | "title" | "size" | "grid">[];
    const visible = allRows.filter((row) => canSeeUpcoming || isPublished(row.publish_on, now));

    const progressRes = visible.length
      ? await db
          .from("chat_crossword_progress")
          .select("puzzle_id,letters,seconds,solved_at")
          .eq("account_id", auth.user.id)
          .in("puzzle_id", visible.map((row) => row.id))
      : { data: [], error: null };
    if (progressRes.error) return crosswordJson({ error: "crossword_unavailable" }, 503);

    const progressByPuzzle = new Map<string, Pick<CrosswordProgressRow, "puzzle_id" | "letters" | "seconds" | "solved_at">>();
    for (const p of (progressRes.data ?? []) as Pick<CrosswordProgressRow, "puzzle_id" | "letters" | "seconds" | "solved_at">[]) {
      progressByPuzzle.set(p.puzzle_id, p);
    }

    const puzzles: CrosswordSummary[] = visible.map((row) => {
      const p = progressByPuzzle.get(row.id) ?? null;
      const upcoming = !isPublished(row.publish_on, now);
      return {
        id: row.id,
        publishOn: row.publish_on,
        title: row.title,
        size: row.size,
        status: progressStatus(row.grid, p ? { letters: p.letters, solvedAt: p.solved_at } : null),
        seconds: p?.seconds ?? 0,
        solvedAt: p?.solved_at ?? null,
        ...(upcoming ? { upcoming: true } : {}),
      };
    });

    return crosswordJson({ accountId: auth.user.id, puzzles });
  } catch {
    return crosswordJson({ error: "crossword_unavailable" }, 503);
  }
}
