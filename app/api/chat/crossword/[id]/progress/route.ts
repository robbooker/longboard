import { NextRequest } from "next/server";
import {
  crosswordContext,
  crosswordJson,
  isCrosswordUuid,
  type CrosswordProgressRow,
  type CrosswordRow,
} from "@/lib/crosswordServer";
import {
  CROSSWORD_MAX_BODY_BYTES,
  CROSSWORD_MAX_COUNTER,
  CROSSWORD_MAX_SECONDS,
  cleanLetters,
  cleanRevealed,
  emptyRevealed,
  isPublished,
  parseCrosswordInt,
} from "@/lib/crossword";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Saves this member's progress for one puzzle via the atomic chat_crossword_save() SQL function.
 * Counters are bounded and monotonic; once solved_at is set on the server, further saves change
 * nothing and return 200 with the stored solved state.
 */
export async function PUT(req: NextRequest, context: { params: Promise<{ id: string }> }) {
  const gate = await crosswordContext(req, { write: true });
  if (!gate.ok) return gate.response;
  const { db, auth, canSeeUpcoming } = gate.ctx;

  const { id } = await context.params;
  if (!isCrosswordUuid(id)) return crosswordJson({ error: "not_found" }, 404);

  let rawText: string;
  try {
    rawText = await req.text();
  } catch {
    return crosswordJson({ error: "invalid_progress" }, 400);
  }
  if (Buffer.byteLength(rawText, "utf8") > CROSSWORD_MAX_BODY_BYTES) {
    return crosswordJson({ error: "payload_too_large" }, 413);
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(rawText);
  } catch {
    return crosswordJson({ error: "invalid_progress" }, 400);
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    return crosswordJson({ error: "invalid_progress" }, 400);
  }

  const body = parsed as Record<string, unknown>;
  const seconds = parseCrosswordInt(body.seconds, CROSSWORD_MAX_SECONDS);
  const checks = parseCrosswordInt(body.checks, CROSSWORD_MAX_COUNTER);
  const reveals = parseCrosswordInt(body.reveals, CROSSWORD_MAX_COUNTER);
  if (seconds === null || checks === null || reveals === null) {
    return crosswordJson({ error: "invalid_progress" }, 400);
  }
  if (body.clear !== undefined && typeof body.clear !== "boolean") {
    return crosswordJson({ error: "invalid_progress" }, 400);
  }
  const clear = body.clear === true;

  try {
    const puzzleRes = await db
      .from("chat_crosswords")
      .select("id,publish_on,size,grid")
      .eq("id", id)
      .maybeSingle();
    if (puzzleRes.error) return crosswordJson({ error: "crossword_unavailable" }, 503);
    const puzzle = puzzleRes.data as Pick<CrosswordRow, "id" | "publish_on" | "size" | "grid"> | null;
    if (!puzzle) return crosswordJson({ error: "not_found" }, 404);
    if (!isPublished(puzzle.publish_on, new Date()) && !canSeeUpcoming) {
      return crosswordJson({ error: "not_found" }, 404);
    }

    const cleaned = cleanLetters(puzzle.grid, body.letters);
    if (!cleaned) return crosswordJson({ error: "invalid_progress" }, 400);

    const cleanedRevealed =
      body.revealed === undefined
        ? emptyRevealed(puzzle.grid)
        : cleanRevealed(puzzle.grid, body.revealed);
    if (cleanedRevealed === null) return crosswordJson({ error: "invalid_progress" }, 400);

    const rpcRes = await db.rpc("chat_crossword_save", {
      p_account: auth.user.id,
      p_puzzle: puzzle.id,
      p_letters: cleaned,
      p_seconds: seconds,
      p_checks: checks,
      p_reveals: reveals,
      p_revealed: cleanedRevealed,
      p_clear: clear,
    });
    if (rpcRes.error || !rpcRes.data) {
      return crosswordJson({ error: "crossword_unavailable" }, 503);
    }

    const row = (Array.isArray(rpcRes.data) ? rpcRes.data[0] : rpcRes.data) as CrosswordProgressRow | undefined;
    if (!row) return crosswordJson({ error: "crossword_unavailable" }, 503);

    return crosswordJson({
      saved: true,
      letters: row.letters,
      revealed: row.revealed || emptyRevealed(puzzle.grid),
      seconds: row.seconds,
      checks: row.checks,
      reveals: row.reveals,
      solvedAt: row.solved_at,
      updatedAt: row.updated_at,
    });
  } catch {
    return crosswordJson({ error: "crossword_unavailable" }, 503);
  }
}
