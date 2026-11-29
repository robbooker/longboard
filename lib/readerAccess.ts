import { hasNonPublicMembership, type ChatEntitlements } from "@/lib/chatAccess";

/**
 * #385 Reader: who may open the Reader (the shelf, a book, saving their place). This is the only
 * place that decides it; every Reader route, the /reader page, the sidebar's Apps section and the
 * Quad and Six pickers (lib/chatApps.server.ts) follow it.
 *
 * #406/#549: every signed-in chat member with a real membership or entitlement beyond the open
 * public-webinar door (Longboard, any ShortScout tier, Booker Stock Club, Rockwell, admins).
 * Public-webinar-only accounts and bot accounts never.
 */
export async function canUseReader(userId: string, access: ChatEntitlements): Promise<boolean> {
  void userId;
  return hasNonPublicMembership(access);
}

/** Who may upload, reorder, hide and delete books: chat admins only. */
export function canManageReader(access: ChatEntitlements): boolean {
  return !access.botRooms && access.admin;
}
