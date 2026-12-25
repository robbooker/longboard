import type { SupabaseClient } from "@supabase/supabase-js";

// Does this email have a Rob Booker (Longboard) account? One read of profiles, nothing written. Moved unchanged
// from lib/members/join.ts (which passes it on) so the club's Monday reminders can ask without reaching into
// the sign-in code. Shared: it belongs to no area (docs/chat-area-walls.md).
export async function isLongboardEmail(db: SupabaseClient, email: string) {
  const { data, error } = await db.from("profiles").select("id").ilike("email", email.replace(/[\\%_]/g, (c) => `\\${c}`)).limit(1);
  if (error) throw new Error("status_unavailable");
  return (data ?? []).length > 0;
}
