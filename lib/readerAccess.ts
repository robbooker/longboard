import { isPublicOnlyAccount, type ChatEntitlements } from "@/lib/chatAccess";

/**
 * #385 Reader: who may open the Reader (the shelf, a book, saving their place). This is the only
 * place that decides it; every Reader route, the /reader page, the sidebar's Apps section and the
 * Quad and Six pickers (lib/chatApps.server.ts) follow it.
 *
 * #406/#549: everyone who had Reader on main (!access.botRooms), minus public-webinar-only guests
 * (and empty access).
 */
export async function canUseReader(userId: string, access: ChatEntitlements): Promise<boolean> {
  void userId;
  return !!access && !access.botRooms && !isPublicOnlyAccount(access);
}

/** Who may upload, reorder, hide and delete books: chat admins only. */
export function canManageReader(access: ChatEntitlements): boolean {
  return !access.botRooms && access.admin;
}
