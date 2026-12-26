import { cache } from "react";
import type { SupabaseClient } from "@supabase/supabase-js";
import { findChatMember } from "@/lib/chatMembers";

type MemberLookup = ReturnType<typeof findChatMember>;
// One slot per account for the page request being drawn. React keeps it for that request only, so it
// is never shared between people or requests; outside a page render every call gets a fresh slot.
const slot = cache((_userId: string): { lookup: MemberLookup | null } => ({ lookup: null }));

/**
 * findChatMember, asked once per page request: the first chat page's bootstrap and its sidebar page
 * list both need the member, start at the same moment, and share the one lookup instead of each
 * making their own. Whoever asks first starts it; neither waits for the other.
 */
export function chatMemberForRequest(admin: SupabaseClient, userId: string): MemberLookup {
  const held = slot(userId);
  return (held.lookup ??= findChatMember(admin, userId));
}
