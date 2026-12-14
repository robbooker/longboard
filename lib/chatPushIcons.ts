/** Default RB logo push notification icon path. */
export const DEFAULT_CHAT_PUSH_ICON = "/chat-rb-icon-v1-192.png";

/**
 * Push notification icon paths keyed by short icon key.
 * Keep in sync with `ICONS` in `public/chat-sw.js`.
 * Adding another room's colour is a one-line addition here (and in `public/chat-sw.js`).
 */
export const CHAT_PUSH_ICONS = {
  club: "/chat-rb-icon-club-v1-192.png",
} as const satisfies Record<string, string>;

export type ChatPushIconKey = keyof typeof CHAT_PUSH_ICONS;

/**
 * Returns the short push icon key for a room slug, or null to use the default icon.
 */
export function pushIconKeyForRoom(room: string | null | undefined): string | null {
  if (typeof room !== "string") return null;
  return Object.prototype.hasOwnProperty.call(CHAT_PUSH_ICONS, room) ? room : null;
}
