import type { SupabaseClient } from "@supabase/supabase-js";
import type { ChatMessageAgent } from "./chatAgents";
import { isPublicOnlyAccount } from "./chatAccess";
import type { ChatAuthResult } from "./chatAuth";
import { memberBadges, type ChatMembership } from "./chatMemberships";
import { withCurrentChatNames } from "./chatNameProjection";
import { CHAT_UUID } from "./chatMembers";
import { createSessionCache, onChatSessionForget, type SessionCache } from "./chatSessionCache";

/** #557: keep each member's badges for 5 minutes per function instance (off when CHAT_SESSION_CACHE=off). */
export const CHAT_BADGE_CACHE_TTL_MS = 5 * 60_000;

/** Call only after authorizing the message result. Never accepts client-selected members. */
// prettier-ignore
export async function withMessageMemberships<T extends { member_id?: string | null; sender_id?: string | null; agent_id?: string | null; agent?: ChatMessageAgent; bot_slug?: string | null; author_label?: string }>(db: SupabaseClient, messages: T[], viewer?: Viewer): Promise<Array<T & { memberships: ChatMembership[] }>> {
  const names = withCurrentChatNames(db, messages);
  const memberId = (message: T) => (message.bot_slug || message.agent_id || message.agent ? null : (message.member_id ?? message.sender_id));
  const ids = [
    ...new Set(
      messages.map(memberId).filter((id): id is string => typeof id === "string" && CHAT_UUID.test(id)),
    ),
  ];
  const badges = await roomMemberships(db, ids, viewer);
  return (await names).map((message) => ({
    ...message,
    memberships: badges.get(memberId(message) ?? "") ?? [],
  }));
}

/**
 * #557: cached reader for membership labels (5-minute TTL, turned off by CHAT_SESSION_CACHE=off).
 * When ANY id in a call is not in memory, reads ALL ids of that call from the database and stores
 * them together so they expire together. Failed reads are never stored, and any session-cache
 * forget clears the whole badge cache.
 */
export function createBadgeCache(
  cache: SessionCache<ChatMembership[]> = createSessionCache<ChatMembership[]>({ ttlMs: CHAT_BADGE_CACHE_TTL_MS }),
  directory = false,
) {
  onChatSessionForget({
    session: () => cache.clear(),
    tag: () => cache.clear(),
    all: () => cache.clear(),
  });
  return async function readMemberMemberships(
    db: SupabaseClient,
    memberIds: string[],
  ): Promise<Map<string, ChatMembership[]>> {
    const ids = [...new Set(memberIds.filter((id) => typeof id === "string" && CHAT_UUID.test(id)))];
    const badges = new Map<string, ChatMembership[]>();
    if (!ids.length) return badges;

    let allHit = true;
    for (const id of ids) {
      const cached = cache.get(id.toLowerCase());
      if (cached === undefined) {
        allHit = false;
        break;
      }
      badges.set(id, cached);
    }
    if (allHit) return badges;
    badges.clear();

    const epoch = cache.epoch();
    let failed = false;
    try {
      // Readers are bounded, but chunk defensively rather than widening the RPC input.
      for (let offset = 0; offset < ids.length; offset += 200) {
        const batch = ids.slice(offset, offset + 200);
        if (directory) {
          const { data, error } = await db.rpc("chat_member_badges", { p_member_ids: batch });
          if (error || !Array.isArray(data)) {
            failed = true;
            continue;
          }
          for (const row of data) {
            if (!row || !batch.includes(row.member_id) || !Array.isArray(row.badges)) continue;
            badges.set(row.member_id, row.badges.includes("bot") ? ["bot"] : memberBadges(row.badges));
          }
          continue;
        }
        const { data, error } = await db.rpc("chat_member_membership_sources", { p_member_ids: batch });
        if (error || !Array.isArray(data)) {
          failed = true;
          continue;
        }
        const sources = data.filter((row) => row && batch.includes(row.member_id));
        // The local ShortScout copy (A6), not a live call to ShortScout.
        const subjects = sources
          .map((row) => row.shortscout_subject)
          .filter((subject): subject is string => typeof subject === "string" && CHAT_UUID.test(subject));
        const copy = subjects.length
          ? await db.rpc("chat_shortscout_paid_subjects", { p_subjects: subjects })
          : { data: [], error: null };
        if (copy.error || !Array.isArray(copy.data)) failed = true;
        const paid = new Set<string>(
          copy.error || !Array.isArray(copy.data)
            ? []
            : copy.data.map((row: unknown) =>
                typeof row === "string"
                  ? row
                  : (row as { chat_shortscout_paid_subjects: string }).chat_shortscout_paid_subjects,
              ),
        );
        for (const row of sources)
          badges.set(
            row.member_id,
            row.bot === true
              ? (["bot"] as const)
              : [
                  ...(row.longboard === true ? ["LB" as const] : []),
                  ...(paid.has(row.shortscout_subject) ? ["SS" as const] : []),
                ],
          );
      }
    } catch {
      /* Badge lookup failures hide badges; they never block authorized messages. */
      failed = true;
    }
    if (!failed) {
      for (const id of ids) cache.set(id.toLowerCase(), badges.get(id) ?? [], [], epoch);
    }
    return badges;
  };
}

// Keep legacy DM and token responses isolated from the member-only cache.
export const chatMemberMemberships = createBadgeCache();
const directoryMemberships = createBadgeCache(undefined, true);
type Viewer = Extract<ChatAuthResult, { ok: true }>;

// Members see each other's levels; a free webinar guest does not.
function canSeeLevels(viewer?: Viewer) {
  return viewer?.ok && !viewer.apiToken && !viewer.agent && !viewer.access?.botRooms && !isPublicOnlyAccount(viewer.access);
}

export function roomMemberships(db: SupabaseClient, ids: string[], viewer?: Viewer) {
  return canSeeLevels(viewer)
    ? directoryMemberships(db, ids)
    : chatMemberMemberships(db, ids);
}

// Send and poll RPCs return the old labels. Replace them only in the sender's
// browser response. Published rows and token responses keep their existing shape.
export async function sentRoomMessage(db: SupabaseClient, message: Record<string, unknown>, viewer: Viewer) {
  const id = message.member_id;
  if (!canSeeLevels(viewer) || typeof id !== "string") return message;
  const memberships = (await directoryMemberships(db, [id])).get(id) ?? [];
  return { ...message, memberships };
}
