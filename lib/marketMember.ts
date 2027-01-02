import type { NextRequest } from "next/server";
import { getCurrentUser } from "@/lib/auth";
import { requireChatUser } from "@/lib/chatAuth";
import { ENTITLEMENTS } from "@/lib/memberAccess";

// Who may use the members-only market pages (charts, scanners, the command center, the lab
// charts) and the data routes behind them: any member, signed in either way.
//
//   1. A Longboard sign-in with a profile (lib/auth.ts), or
//   2. a chat member's sign-in, checked by the chat's own server-side check (requireChatUser,
//      the one every /api/chat/* route uses), so an expired, removed or lapsed chat account is
//      refused here exactly as the chat refuses it.
//
// Not members for this purpose: API and agent tokens and bot accounts (they are for the chat's own
// routes), and a chat account whose only access is the open webinar door, which anyone can get
// with an email address and no purchase.

/** Entitlements that are handed out freely and so do not make someone a member here. */
const OPEN_DOOR_KEYS: readonly string[] = [ENTITLEMENTS.publicWebinar];

export type MarketMemberResult = { ok: true; id: string; via: "longboard"; role: "user" | "admin" } | { ok: true; id: string; via: "chat" } | { ok: false; status: 401 | 403 | 503; error: string };

export async function requireMarketMember(req?: NextRequest): Promise<MarketMemberResult> {
  const longboard = await getCurrentUser(req);
  if (longboard.ok) return { ok: true, id: longboard.user.id, via: "longboard", role: longboard.user.role };

  const chat = await requireChatUser(req);
  if (!chat.ok) {
    // The chat could not check right now: say so, never guess.
    if (chat.status === 503) return { ok: false, status: 503, error: chat.error };
    return { ok: false, status: longboard.status, error: longboard.error };
  }
  if (chat.apiToken || chat.agent || chat.access.botRooms) return { ok: false, status: 403, error: "members_only" };
  const access = chat.access;
  const bought = (access.member ?? []).some((key) => !OPEN_DOOR_KEYS.includes(key));
  if (!(access.longboard || access.shortscout || access.shortscoutMember || bought)) return { ok: false, status: 403, error: "members_only" };
  return { ok: true, id: chat.user.id, via: "chat" };
}
