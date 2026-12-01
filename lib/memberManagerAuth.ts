import type { NextRequest } from "next/server";
import { getCurrentUser, type AuthedUser } from "@/lib/auth";
import { createChatAdminClient } from "@/lib/chatAdmin";

export type MemberManagerAuthResult =
  | { ok: true; user: AuthedUser }
  | { ok: false; status: 401 | 403 | 503; error: string };

/**
 * #574: gate for /admin/members and every API route it uses.
 * Requires ALL three: signed in, profiles.role = 'admin', AND a row in public.chat_member_managers.
 * Fails closed on any missing configuration or lookup error.
 */
export async function requireMemberManager(req?: NextRequest): Promise<MemberManagerAuthResult> {
  const auth = await getCurrentUser(req);
  if (!auth.ok) {
    if (auth.status === 401) return { ok: false, status: 401, error: "unauthenticated" };
    return { ok: false, status: 403, error: "member_manager_only" };
  }
  if (auth.user.role !== "admin") {
    return { ok: false, status: 403, error: "member_manager_only" };
  }
  const db = createChatAdminClient();
  if (!db) {
    return { ok: false, status: 503, error: "server_not_configured" };
  }
  const { data, error } = await db
    .from("chat_member_managers")
    .select("user_id")
    .eq("user_id", auth.user.id)
    .maybeSingle();
  if (error) {
    return { ok: false, status: 503, error: "member_manager_check_failed" };
  }
  if (!data?.user_id) {
    return { ok: false, status: 403, error: "member_manager_only" };
  }
  return { ok: true, user: auth.user };
}
