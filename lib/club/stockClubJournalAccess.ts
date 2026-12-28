// Who may see the members' Stock Club journal (/chat/club-journal and its chart route): exactly the
// people who can open the Booker Stock Club room. There is no rule of its own here: the answer is
// the chat's canAccessChatRoom(access, "club") (lib/chatAccess.ts) on the chat's own sign-in check
// (requireChatUser, lib/chatAuth.ts), the same pair the room's card route uses
// (app/api/chat/club/pick/route.ts). Admins are in because that rule gives admins every such room.
import type { NextRequest } from "next/server";
import { canAccessChatRoom } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { groupClubAlerts, memberClubJournal, readClubAlerts, type MemberJournalDay } from "@/lib/club/stockClubAlerts";

export const CLUB_JOURNAL_LOGIN_URL = "/chat/login?room=club";
export const CLUB_JOURNAL_ACCESS_URL = "/chat/access?product=club";

export type ClubJournalAccess = { ok: true; admin: boolean } | { ok: false; reason: "signed_out" | "no_access" | "unavailable" };

/** Whether this request may see the journal. Pass the request in a route so an API token is judged by its path (and refused). */
export async function clubJournalAccess(request?: NextRequest): Promise<ClubJournalAccess> {
  const auth = await requireChatUser(request);
  if (!auth.ok) return { ok: false, reason: auth.status === 503 ? "unavailable" : auth.status === 401 ? "signed_out" : "no_access" };
  // A page for people in a browser: never a bot account, an API token or an agent, even one whose
  // rooms list the club (the same narrowing canChatInLiveClub makes). The token routes list
  // (chatApiRouteAllowed) already refuses them before this line; this keeps it true if that list changes.
  if (auth.apiToken || auth.agent || auth.access.botRooms) return { ok: false, reason: "no_access" };
  return canAccessChatRoom(auth.access, "club") ? { ok: true, admin: auth.access.admin } : { ok: false, reason: "no_access" };
}

export type MemberClubJournal = { status: "ok"; admin: boolean; days: MemberJournalDay[] } | { status: "signed_out" | "no_access" | "unavailable" };

/** The members' page: the access check first, and the alerts are read only after it passes. */
export async function loadMemberClubJournal(): Promise<MemberClubJournal> {
  const access = await clubJournalAccess();
  if (!access.ok) return { status: access.reason };
  const db = createChatAdminClient();
  if (!db) return { status: "unavailable" };
  try {
    return { status: "ok", admin: access.admin, days: memberClubJournal(groupClubAlerts(await readClubAlerts(db))) };
  } catch (err) {
    console.error("[chat/club-journal] load failed:", err instanceof Error ? err.message : "unknown_error");
    return { status: "unavailable" };
  }
}
