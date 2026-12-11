import type { ChatMember } from "./chatDirectMessages";
import { validAvatarPath } from "./chatAvatar";
import { validPlaceId, validPlaceName, validTimeZoneShape } from "./chatMemberLocation";
export type ChatMemberNameUpdate = { accountId: string; member: ChatMember };
export function validChatMember(value: unknown): value is ChatMember {
  if (!value || typeof value !== "object") return false;
  const m = value as ChatMember;
  return (
    typeof m.id === "string" &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(m.id) &&
    typeof m.display_name === "string" &&
    m.display_name.length >= 2 &&
    m.display_name.length <= 28 &&
    typeof m.accepts_requests === "boolean" &&
    (m.name_revision === undefined || (Number.isSafeInteger(m.name_revision) && m.name_revision >= 0)) &&
    (m.avatar_path === undefined || m.avatar_path === null || validAvatarPath(m.avatar_path)) &&
    (m.place_id === undefined || m.place_id === null || validPlaceId(m.place_id) !== null) &&
    (m.place_name === undefined || m.place_name === null || validPlaceName(m.place_name) !== null) &&
    // Shape-only check: a zone saved in another browser engine must never invalidate the member object.
    (m.time_zone === undefined || m.time_zone === null || validTimeZoneShape(m.time_zone) !== null) &&
    (m.show_city === undefined || typeof m.show_city === "boolean") &&
    (m.profile_revision === undefined ||
      (Number.isSafeInteger(m.profile_revision) && m.profile_revision >= 0))
  );
}
/**
 * Revision omission from an older server cannot undo an acknowledged rename or location save.
 * Compares `name_revision` (for name/avatar) and `profile_revision` (for location/time_zone)
 * independently so a stale cache or a rename/avatar response never wipes out a newer location save.
 */
export function newerChatMember(current: ChatMember | null, incoming: ChatMember): ChatMember {
  if (!current) return incoming;
  if (current.id !== incoming.id) return current;
  const currentNameRev = current.name_revision ?? 0;
  const incomingNameRev = incoming.name_revision ?? 0;
  const currentProfileRev = current.profile_revision ?? 0;
  const incomingProfileRev = incoming.profile_revision ?? 0;

  if (currentNameRev > incomingNameRev && currentProfileRev >= incomingProfileRev) return current;
  if (incomingNameRev >= currentNameRev && incomingProfileRev >= currentProfileRev) return incoming;

  const base = currentNameRev > incomingNameRev ? current : incoming;
  const loc = currentProfileRev > incomingProfileRev ? current : incoming;
  const {
    place_id: _pid,
    place_name: _pname,
    time_zone: _tz,
    show_city: _sc,
    profile_revision: _pr,
    ...identity
  } = base;
  return {
    ...identity,
    ...(typeof loc.place_id === "string" ? { place_id: loc.place_id } : {}),
    ...(typeof loc.place_name === "string" ? { place_name: loc.place_name } : {}),
    ...(typeof loc.time_zone === "string" ? { time_zone: loc.time_zone } : {}),
    ...(loc.show_city === true ? { show_city: true } : {}),
    ...(loc.profile_revision !== undefined ? { profile_revision: loc.profile_revision } : {}),
  };
}
/** Display-only identity selection; a different member can never supply a self label. */
export function chatSelfName(
  memberId: string | null | undefined,
  member: ChatMember | null | undefined,
  current: ChatMember | null | undefined,
): string | undefined {
  const supplied = memberId && member?.id === memberId ? member : null;
  const shared = memberId && current?.id === memberId ? current : null;
  return (supplied && shared ? newerChatMember(supplied, shared) : (supplied ?? shared))?.display_name;
}
