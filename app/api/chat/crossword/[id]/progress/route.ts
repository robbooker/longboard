import { NextRequest } from "next/server";
import {
  CROSSWORD_PROGRESS_COLUMNS,
  crosswordContext,
  crosswordJson,
  isCrosswordUuid,
  type CrosswordProgressRow,
  type CrosswordRow,
} from "@/lib/crosswordServer";
import { CROSSWORD_MAX_BODY_BYTES, cleanLetters, isPublished, isSolved } from "@/lib/crossword";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const MAX_COUNTER = 10_000_000;

function parseNonNegInt(value: unknown): number | null {
  if (typeof value !== "number" || !Number.isFinite(value) || !Number.isInteger(value)) return null;
  if (value < 0 || value > MAX_COUNTER) return null;
  return value;
}

/**
 * Saves this member's progress for one puzzle: { letters, seconds, checks, reveals }.
 * Counters never decrease; the server decides solved_at from the grid, sets it once,
 * and stops advancing seconds once solved_at is set.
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
  const seconds = parseNonNegInt(body.seconds);
  const checks = parseNonNegInt(body.checks);
  const reveals = parseNonNegInt(body.reveals);
  if (seconds === null || checks === null || reveals === null) {
    return crosswordJson({ error: "invalid_progress" }, 400);
  }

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

    const existingRes = await db
      .from("chat_crossword_progress")
      .select(CROSSWORD_PROGRESS_COLUMNS)
      .eq("account_id", auth.user.id)
      .eq("puzzle_id", puzzle.id)
      .maybeSingle();
    if (existingRes.error) return crosswordJson({ error: "crossword_unavailable" }, 503);
    const existing = existingRes.data as CrosswordProgressRow | null;

    const nowIso = new Date().toISOString();
    const alreadySolved = Boolean(existing?.solved_at);
    const solvedNow = !alreadySolved && isSolved(puzzle.grid, cleaned);

    const nextSeconds = alreadySolved ? existing!.seconds : Math.max(existing?.seconds ?? 0, seconds);
    const nextChecks = Math.max(existing?.checks ?? 0, checks);
    const nextReveals = Math.max(existing?.reveals ?? 0, reveals);
    const nextSolvedAt = alreadySolved ? existing!.solved_at : solvedNow ? nowIso : null;

    const saved = await db.from("chat_crossword_progress").upsert({
      account_id: auth.user.id,
      puzzle_id: puzzle.id,
      letters: cleaned,
      seconds: nextSeconds,
      checks: nextChecks,
      reveals: nextReveals,
      solved_at: nextSolvedAt,
      updated_at: nowIso,
    }, { onConflict: "account_id,puzzle_id" });
    if (saved.error) return crosswordJson({ error: "crossword_unavailable" }, 503);

    return crosswordJson({
      saved: true,
      letters: cleaned,
      seconds: nextSeconds,
      checks: nextChecks,
      reveals: nextReveals,
      solvedAt: nextSolvedAt,
      updatedAt: nowIso,
    });
  } catch {
    return crosswordJson({ error: "crossword_unavailable" }, 503);
  }
}
