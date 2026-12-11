import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import {
  chatSignInSessionKey,
  chatSessionCacheKey,
  createSessionCache,
  memberTag,
  onChatSessionForget,
  sessionTag,
  userTag,
} from "./chatSessionCache";
export { chatName } from "./chatDisplayName";

export const CHAT_UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
/**
 * #410: true when a read failed only because the picture column isn't there yet (the code went
 * live before its migration). Such reads are retried without it for five minutes.
 */
export function avatarColumnMissing(error: { code?: string; message?: string } | null | undefined) {
  return !!error && (error.code === "42703" || /avatar_path/.test(error.message ?? ""));
}
let avatarColumnMissingAt = -Infinity;
/** Reads with the picture column, or without it while it's missing (see avatarColumnMissing). */
export async function withAvatarColumn<R extends { error: { code?: string; message?: string } | null }>(
  read: (avatar: boolean) => PromiseLike<R>,
): Promise<R> {
  if (Date.now() - avatarColumnMissingAt < 300_000) return read(false);
  const result = await read(true);
  if (!avatarColumnMissing(result.error)) return result;
  avatarColumnMissingAt = Date.now();
  return read(false);
}
export async function findChatMember(admin: SupabaseClient, userId: string) {
  const { data, error } = await withAvatarColumn((avatar) =>
    admin
      .from("longboard_chat_members")
      .select(`id, display_name, accepts_requests, name_revision${avatar ? ", avatar_path" : ""}`)
      .eq("user_id", userId)
      .maybeSingle(),
  );
  if (error) throw new Error("member_lookup_failed");
  if (!data) return null;
  // #410: no picture means no field, so members without one look exactly as before.
  const { avatar_path, ...member } = data as unknown as {
    id: string;
    display_name: string;
    accepts_requests: boolean;
    name_revision?: number;
    avatar_path?: string | null;
  };
  return (typeof avatar_path === "string" ? { ...member, avatar_path } : member) as {
    id: string;
    display_name: string;
    accepts_requests: boolean;
    name_revision?: number;
    avatar_path?: string;
  };
}

export type ChatMemberLocationRow = {
  place_id?: string;
  place_name?: string;
  time_zone?: string;
  show_city?: boolean;
  profile_revision?: number;
};

let locationColumnsMissingAt = -Infinity;
function locationColumnsMissing(error: { code?: string } | null | undefined) {
  return !!error && error.code === "42703";
}
/** Clears the missing-columns memo after a successful location save (so reads pick up the columns immediately). */
export function clearLocationColumnsMissingMemo() {
  locationColumnsMissingAt = -Infinity;
}

/**
 * #619: own-profile location & time zone helper. Called ONLY for signed-in browser sessions
 * (SSR bootstrap, browser-session path of /api/chat/updates, /chat/calendar, and /api/chat/member/location).
 * Never called for API tokens, agent tokens, or bots.
 */
export async function findChatMemberLocation(
  admin: SupabaseClient,
  userId: string,
): Promise<ChatMemberLocationRow | null> {
  if (Date.now() - locationColumnsMissingAt < 300_000) return {};
  const { data, error } = await admin
    .from("longboard_chat_members")
    .select("place_id, place_name, time_zone, show_city, profile_revision")
    .eq("user_id", userId)
    .maybeSingle();
  if (locationColumnsMissing(error)) {
    locationColumnsMissingAt = Date.now();
    return {};
  }
  if (error) throw new Error("location_lookup_failed");
  if (!data) return null;
  const row = data as unknown as {
    place_id?: string | null;
    place_name?: string | null;
    time_zone?: string | null;
    show_city?: boolean | null;
    profile_revision?: number | string | null;
  };
  const rev =
    typeof row.profile_revision === "number"
      ? row.profile_revision
      : typeof row.profile_revision === "string" && /^\d+$/.test(row.profile_revision)
        ? Number(row.profile_revision)
        : 0;
  return {
    ...(typeof row.place_id === "string" ? { place_id: row.place_id } : {}),
    ...(typeof row.place_name === "string" ? { place_name: row.place_name } : {}),
    ...(typeof row.time_zone === "string" ? { time_zone: row.time_zone } : {}),
    ...(row.show_city === true ? { show_city: true } : {}),
    ...(rev > 0 ? { profile_revision: rev } : {}),
  };
}

export function createMemberLocationCache(cache = createSessionCache<ChatMemberLocationRow>()) {
  onChatSessionForget({
    session: (tokenHash) => cache.invalidateTag(sessionTag(chatSignInSessionKey(tokenHash))),
    tag: (tag) => cache.invalidateTag(tag),
    all: () => cache.clear(),
  });
  return async function findChatMemberLocationForSession(
    admin: SupabaseClient,
    userId: string,
    sessionKey: string | undefined,
  ): Promise<{ location: ChatMemberLocationRow | null; cached: boolean }> {
    if (!sessionKey) return { location: await findChatMemberLocation(admin, userId), cached: false };
    const key = chatSessionCacheKey("member-location", sessionKey, userId);
    const hit = cache.get(key);
    if (hit) return { location: hit, cached: true };
    const epoch = cache.epoch();
    const location = await findChatMemberLocation(admin, userId);
    if (location) cache.set(key, location, [userTag(userId), sessionTag(sessionKey)], epoch);
    return { location, cached: false };
  };
}
export const findChatMemberLocationForSession = createMemberLocationCache();
type ChatMemberRow = NonNullable<Awaited<ReturnType<typeof findChatMember>>>;
/**
 * #489/#557: the member row behind one sign-in, kept for 5 minutes per function instance (see
 * lib/chatSessionCache.ts), for the batch of reads in POST /api/chat/updates. Keyed by the
 * sign-in's hashed sessionKey and the account, so it never crosses between sessions. Only a found
 * row is kept: "no member yet" and failed reads are asked again, so a name picked a moment ago
 * shows at once. cached tells the window the row may be up to 5 minutes old.
 */
export function createMemberCache(cache = createSessionCache<ChatMemberRow>()) {
  onChatSessionForget({
    session: (tokenHash) => cache.invalidateTag(sessionTag(chatSignInSessionKey(tokenHash))),
    tag: (tag) => cache.invalidateTag(tag),
    all: () => cache.clear(),
  });
  return async function findChatMemberForSession(
    admin: SupabaseClient,
    userId: string,
    sessionKey: string | undefined,
  ): Promise<{ member: ChatMemberRow | null; cached: boolean }> {
    if (!sessionKey) return { member: await findChatMember(admin, userId), cached: false };
    const key = chatSessionCacheKey("member", sessionKey, userId);
    const hit = cache.get(key);
    if (hit) return { member: hit, cached: true };
    const epoch = cache.epoch();
    const member = await findChatMember(admin, userId);
    if (member) cache.set(key, member, [userTag(userId), memberTag(member.id), sessionTag(sessionKey)], epoch);
    return { member, cached: false };
  };
}
export const findChatMemberForSession = createMemberCache();
export function guestTokenHash(token: unknown) {
  return typeof token === "string" && CHAT_UUID.test(token)
    ? createHash("sha256").update(token).digest("hex")
    : null;
}
