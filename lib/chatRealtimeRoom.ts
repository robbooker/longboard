import type { PublicChatMessage } from "./publicChat";

// The same columns history readers select; realtime rows carry every column.
const ROOM_MESSAGE_FIELDS = [
  "id",
  "room_slug",
  "guest_id",
  "member_id",
  "author_label",
  "body",
  "bot_slug",
  "reply_to_id",
  "answered_id",
  "created_at",
  "edited_at",
  "deleted_at",
  "removed",
  "revision",
  "attachment_ids",
  "client_id",
  "buddy_status",
  "unread_seq",
  // #450: present only on agent posts.
  "agent",
] as const;

/**
 * Turn a realtime room row into a list message without a history reload.
 * Realtime rows lack the server's membership badges and current-name projection, so
 * reuse them from the same message or another message by the same author already on
 * screen. `needsProjection` is true only when nothing on screen can supply them.
 */
export function realtimeRoomMessage(
  current: PublicChatMessage[],
  row: Record<string, unknown>,
): { message: PublicChatMessage; needsProjection: boolean } {
  const picked = Object.fromEntries(
    ROOM_MESSAGE_FIELDS.filter((field) => field in row).map((field) => [field, row[field]]),
  ) as PublicChatMessage;
  const existing = current.find((message) => message.id === picked.id && !message.pending);
  // Postgres can arrive before the projected agent byline. Never borrow the owner's levels.
  if (row.agent_id && !picked.agent && !existing?.agent)
    return { message: picked, needsProjection: true };
  if (existing)
    return {
      message: {
        ...picked,
        author_label: existing.member_id === picked.member_id ? existing.author_label : picked.author_label,
        // #410: the picture, like the name, comes from the row already on screen.
        ...(existing.member_id === picked.member_id && existing.author_avatar
          ? { author_avatar: existing.author_avatar }
          : {}),
        memberships: existing.memberships ?? [],
        // #450: who posted a message never changes; keep its agent when the row lacks it.
        ...(existing.agent && !picked.agent
          ? { agent: existing.agent, author_label: existing.author_label }
          : {}),
      },
      needsProjection: existing.memberships === undefined,
    };
  if (picked.bot_slug || !picked.member_id || picked.agent)
    return { message: { ...picked, memberships: [] }, needsProjection: false };
  const sameAuthor = current.findLast(
    (message) =>
      message.member_id === picked.member_id &&
      !message.agent &&
      !message.bot_slug &&
      !message.pending &&
      message.memberships !== undefined,
  );
  return sameAuthor
    ? {
        message: {
          ...picked,
          memberships: sameAuthor.memberships,
          ...(sameAuthor.author_avatar ? { author_avatar: sameAuthor.author_avatar } : {}),
        },
        needsProjection: false,
      }
    : { message: picked, needsProjection: true };
}

/** Only replies and edits/deletes change reply counts, pins or the open thread. */
export function realtimeRoomEventChangesThreads(event: {
  eventType: string;
  new?: Record<string, unknown>;
  old?: Record<string, unknown>;
}): boolean {
  return event.eventType !== "INSERT" || !!event.new?.reply_to_id;
}
