import type { SupabaseClient } from "@supabase/supabase-js";
import type { VoterPick } from "./ballot";
import { canonicalPair } from "./bracket";
import type { DrawEntry } from "./draw";
import type { SavedPick } from "./results";

// The design vote's three tables (supabase/migrations/20270209120000_chat_design_vote.sql), read
// and written with the service role only. Nothing here logs: an email address never reaches a log line.

const PAGE = 1000;
type PickRow = { id: number; voter_id: string; member_account_id: string | null; screen_id: string; entry_a: string; entry_b: string; winner: string | null };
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
export async function savePick(db: SupabaseClient, voterId: string, accountId: string | null, pick: VoterPick): Promise<"saved" | "duplicate" | "failed"> {
  const [entry_a, entry_b] = canonicalPair(pick.a, pick.b);
  const row = { voter_id: voterId, screen_id: pick.screen, entry_a, entry_b, winner: pick.winner };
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

/** Records a draw entry. "duplicate": this voter or this email address is already in. */
export async function saveEntry(db: SupabaseClient, entry: { voterId: string; email: string; emailLower: string; completedScreens: number }): Promise<"saved" | "duplicate" | "failed"> {
  const { error } = await db.from("chat_design_vote_entries").insert({ voter_id: entry.voterId, email: entry.email, email_lower: entry.emailLower, completed_screens: entry.completedScreens });
  if (!error) return "saved";
  return error.code === "23505" ? "duplicate" : "failed";
}

/** Every saved pick, for the admin results. Read a page at a time, oldest first. */
export async function readAllPicks(db: SupabaseClient): Promise<SavedPick[]> {
  const picks: SavedPick[] = [];
  for (let after = 0; ; ) {
    const { data, error } = await db.from("chat_design_vote_picks").select("id,voter_id,member_account_id,screen_id,entry_a,entry_b,winner").gt("id", after).order("id").limit(PAGE);
    if (error) throw new Error("design_vote_read_failed");
    const rows = (data ?? []) as PickRow[];
    for (const row of rows) picks.push({ ...toPick(row), voter: row.voter_id, member: row.member_account_id !== null });
    if (rows.length < PAGE) return picks;
    after = Number(rows[rows.length - 1].id);
  }
}

/** Every draw entry (voter and email), for admins only: the count on the results page, and the draw. */
export async function readAllEntries(db: SupabaseClient): Promise<DrawEntry[]> {
  const entries: DrawEntry[] = [];
  for (let after = "00000000-0000-0000-0000-000000000000"; ; ) {
    const { data, error } = await db.from("chat_design_vote_entries").select("voter_id,email").gt("voter_id", after).order("voter_id").limit(PAGE);
    if (error) throw new Error("design_vote_read_failed");
    const rows = (data ?? []) as Array<{ voter_id: string; email: string }>;
    for (const row of rows) entries.push({ voter: row.voter_id, email: row.email });
    if (rows.length < PAGE) return entries;
    after = rows[rows.length - 1].voter_id;
  }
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
