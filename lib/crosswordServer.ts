import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { canSeeUpcomingCrosswords, canUseCrossword } from "@/lib/crosswordAccess";
import type { CrosswordClue } from "@/lib/crossword";

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

export const crosswordJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export function isCrosswordUuid(value: string): boolean {
  return UUID_RE.test(value);
}

type Db = NonNullable<ReturnType<typeof createChatAdminClient>>;

export type CrosswordContext = {
  auth: Extract<ChatAuthResult, { ok: true }>;
  db: Db;
  canSeeUpcoming: boolean;
};

export type CrosswordRow = {
  id: string;
  publish_on: string;
  title: string;
  size: number;
  grid: string[];
  across: CrosswordClue[];
  down: CrosswordClue[];
  created_at: string;
};

export type CrosswordProgressRow = {
  account_id: string;
  puzzle_id: string;
  letters: string;
  revealed: string;
  seconds: number;
  checks: number;
  reveals: number;
  solved_at: string | null;
  updated_at: string;
};

export const CROSSWORD_LIST_COLUMNS = "id,publish_on,title,size,grid";
export const CROSSWORD_DETAIL_COLUMNS = "id,publish_on,title,size,grid,across,down,created_at";
export const CROSSWORD_PROGRESS_COLUMNS = "account_id,puzzle_id,letters,revealed,seconds,checks,reveals,solved_at,updated_at";

/** Signed in, allowed into Crossword, with the service-role client available. */
export async function crosswordContext(
  req: NextRequest,
  options: { write?: boolean } = {},
): Promise<{ ok: true; ctx: CrosswordContext } | { ok: false; response: NextResponse }> {
  if (options.write && !requestOriginAllowed(req)) {
    return { ok: false, response: crosswordJson({ error: "origin_not_allowed" }, 403) };
  }
  const auth = await requireChatUser(req);
  if (!auth.ok) {
    return { ok: false, response: crosswordJson({ error: auth.error }, auth.status) };
  }
  if (!canUseCrossword(auth)) {
    return { ok: false, response: crosswordJson({ error: "crossword_access_required" }, 403) };
  }
  const db = createChatAdminClient();
  if (!db) {
    return { ok: false, response: crosswordJson({ error: "crossword_unavailable" }, 503) };
  }
  return {
    ok: true,
    ctx: { auth, db, canSeeUpcoming: canSeeUpcomingCrosswords(auth) },
  };
}
