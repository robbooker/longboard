import type { SupabaseClient } from "@supabase/supabase-js";
import type { PickMeasure, VoterPick } from "./ballot";
import { canonicalPair } from "./bracket";
import type { DrawEntry } from "./draw";
import type { SavedPick } from "./results";

// The design vote's three tables (supabase/migrations/20270209120100_chat_design_vote.sql), read
// and written with the service role only. Nothing here logs: an email address never reaches a log line.

const PAGE = 1000;
type PickRow = { id: number; voter_id: string; member_account_id: string | null; screen_id: string; entry_a: string; entry_b: string; winner: string | null; decision_ms: number | null; winner_side: "left" | "right" | null; device: "phone" | "tablet" | "desktop" | null; created_at: string };
const toPick = (row: Pick<PickRow, "screen_id" | "entry_a" | "entry_b" | "winner">): VoterPick => ({ screen: row.screen_id, a: row.entry_a, b: row.entry_b, winner: row.winner });

/** One voter's saved picks. Throws when the database does not answer. */
export async function readVoterPicks(db: SupabaseClient, voterId: string): Promise<VoterPick[]> {
  const { data, error } = await db.from("chat_design_vote_picks").select("screen_id,entry_a,entry_b,winner").eq("voter_id", voterId).order("id").limit(PAGE);
  if (error) throw new Error("design_vote_read_failed");
  return ((data ?? []) as PickRow[]).map(toPick);
}

/**
 * Saves a pick that has already passed checkPick. "duplicate" means this voter had already answered
 * this pair (a double tap, or two tabs): the first answer stands.
 */
export async function savePick(db: SupabaseClient, voterId: string, accountId: string | null, pick: VoterPick, measure: PickMeasure): Promise<"saved" | "duplicate" | "failed"> {
  const [entry_a, entry_b] = canonicalPair(pick.a, pick.b);
  const row = { voter_id: voterId, screen_id: pick.screen, entry_a, entry_b, winner: pick.winner, decision_ms: measure.decisionMs, winner_side: measure.winnerSide, device: measure.device };
  let { error } = await db.from("chat_design_vote_picks").insert({ ...row, member_account_id: accountId });
  // The account went away between the sign-in check and here: the vote still counts, unlinked.
  if (error?.code === "23503" && accountId) ({ error } = await db.from("chat_design_vote_picks").insert({ ...row, member_account_id: null }));
  if (!error) return "saved";
  return error.code === "23505" ? "duplicate" : "failed";
}

export async function voterEntered(db: SupabaseClient, voterId: string): Promise<boolean> {
  const { data, error } = await db.from("chat_design_vote_entries").select("voter_id").eq("voter_id", voterId).limit(1);
  if (error) throw new Error("design_vote_read_failed");
  return (data ?? []).length > 0;
}

/**
 * Records a draw entry. "duplicate": this voter is already in (their first entry stands). The same
 * email address from another voter is saved like any other; the draw counts an address once.
 */
export async function saveEntry(db: SupabaseClient, entry: { voterId: string; email: string; emailLower: string; completedScreens: number }): Promise<"saved" | "duplicate" | "failed"> {
  const { error } = await db.from("chat_design_vote_entries").insert({ voter_id: entry.voterId, email: entry.email, email_lower: entry.emailLower, completed_screens: entry.completedScreens });
  if (!error) return "saved";
  return error.code === "23505" ? "duplicate" : "failed";
}

/** Every saved pick, for the admin results. Read a page at a time, oldest first. */
export async function readAllPicks(db: SupabaseClient): Promise<SavedPick[]> {
  const picks: SavedPick[] = [];
  for (let after = 0; ; ) {
    const { data, error } = await db.from("chat_design_vote_picks").select("id,voter_id,member_account_id,screen_id,entry_a,entry_b,winner,decision_ms,winner_side,device,created_at").gt("id", after).order("id").limit(PAGE);
    if (error) throw new Error("design_vote_read_failed");
    const rows = (data ?? []) as PickRow[];
    for (const row of rows) picks.push({ ...toPick(row), voter: row.voter_id, member: row.member_account_id !== null, ms: row.decision_ms, side: row.winner_side, device: row.device, at: row.created_at });
    if (rows.length < PAGE) return picks;
    after = Number(rows[rows.length - 1].id);
  }
}

/** Every draw entry (voter and email), for admins only: the count on the results page, and the draw. */
export async function readAllEntries(db: SupabaseClient): Promise<DrawEntry[]> {
  const entries: DrawEntry[] = [];
  for (let after = "00000000-0000-0000-0000-000000000000"; ; ) {
    const { data, error } = await db.from("chat_design_vote_entries").select("voter_id,email,email_lower,created_at").gt("voter_id", after).order("voter_id").limit(PAGE);
    if (error) throw new Error("design_vote_read_failed");
    const rows = (data ?? []) as Array<{ voter_id: string; email: string; email_lower: string; created_at: string }>;
    for (const row of rows) entries.push({ voter: row.voter_id, email: row.email, emailLower: row.email_lower, at: row.created_at });
    if (rows.length < PAGE) return entries;
    after = rows[rows.length - 1].voter_id;
  }
}

export async function voterCommented(db: SupabaseClient, voterId: string): Promise<boolean> {
  const { data, error } = await db.from("chat_design_vote_comments").select("voter_id").eq("voter_id", voterId).limit(1);
  if (error) throw new Error("design_vote_read_failed");
  return (data ?? []).length > 0;
}

/** Saves a voter's answer to "What made you choose the ones you did?". "duplicate": they already answered. */
export async function saveComment(db: SupabaseClient, voterId: string, body: string): Promise<"saved" | "duplicate" | "failed"> {
  const { error } = await db.from("chat_design_vote_comments").insert({ voter_id: voterId, body });
  if (!error) return "saved";
  return error.code === "23505" ? "duplicate" : "failed";
}

/** The answers, newest first, for the admin page. The text and when it was written: no voter, no email. */
export async function readComments(db: SupabaseClient, limit = 500): Promise<Array<{ body: string; at: string }>> {
  const { data, error } = await db.from("chat_design_vote_comments").select("body,created_at").order("created_at", { ascending: false }).limit(limit);
  if (error) throw new Error("design_vote_read_failed");
  return ((data ?? []) as Array<{ body: string; created_at: string }>).map((row) => ({ body: row.body, at: row.created_at }));
}

/** Notes that a voter pressed "Watch the video" (once per voter). Nothing else is kept about it. */
export async function saveOfferClick(db: SupabaseClient, voterId: string): Promise<void> {
  await db.from("chat_design_vote_offer_clicks").insert({ voter_id: voterId });
}

/** How many voters pressed "Watch the video". */
export async function countOfferClicks(db: SupabaseClient): Promise<number> {
  const { count, error } = await db.from("chat_design_vote_offer_clicks").select("voter_id", { count: "exact", head: true });
  if (error) throw new Error("design_vote_read_failed");
  return count ?? 0;
}

export type DrawRecord = { number: number; at: string; eligible: number; winners: [string, string]; reason: string | null };

/** Every draw made so far, first to last. Holds the winners' email addresses: admins only. */
export async function readDraws(db: SupabaseClient): Promise<DrawRecord[]> {
  const { data, error } = await db.from("chat_design_vote_draws").select("draw_number,created_at,eligible_count,winner_one_email,winner_two_email,reason").order("draw_number").limit(PAGE);
  if (error) throw new Error("design_vote_read_failed");
  return ((data ?? []) as Array<{ draw_number: number; created_at: string; eligible_count: number; winner_one_email: string; winner_two_email: string; reason: string | null }>).map((row) => ({
    number: row.draw_number,
    at: row.created_at,
    eligible: row.eligible_count,
    winners: [row.winner_one_email, row.winner_two_email],
    reason: row.reason,
  }));
}

/** Records a draw under its number. "taken": a draw with that number was recorded first. */
export async function saveDraw(db: SupabaseClient, draw: { number: number; drawnBy: string; eligible: number; winners: [DrawEntry, DrawEntry]; reason: string | null }): Promise<"saved" | "taken" | "failed"> {
  const { error } = await db.from("chat_design_vote_draws").insert({
    draw_number: draw.number,
    drawn_by: draw.drawnBy,
    eligible_count: draw.eligible,
    winner_one_voter: draw.winners[0].voter,
    winner_one_email: draw.winners[0].email,
    winner_two_voter: draw.winners[1].voter,
    winner_two_email: draw.winners[1].email,
    reason: draw.reason,
  });
  if (!error) return "saved";
  return error.code === "23505" ? "taken" : "failed";
}
