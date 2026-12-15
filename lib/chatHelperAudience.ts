export type ChatHelperAudience = "off" | "admins" | "members";

export type ChatHelperViewer = {
  isAdmin: boolean;
  canUseAi: boolean;
  apiToken?: boolean;
  agent?: unknown;
  botRooms?: unknown;
};

/**
 * Resolves who may use the chat Helper from environment flags:
 * - CHAT_HELPER !== "on" -> "off"
 * - CHAT_HELPER === "on" and CHAT_HELPER_AUDIENCE === "members" -> "members"
 * - CHAT_HELPER === "on" and anything else (including unset) -> "admins"
 */
export function helperAudience(
  env: Readonly<Record<string, string | undefined>> = process.env,
): ChatHelperAudience {
  if (env.CHAT_HELPER !== "on") return "off";
  if (env.CHAT_HELPER_AUDIENCE === "members") return "members";
  return "admins";
}

/**
 * Returns whether a signed-in viewer may use the chat Helper under the given audience.
 * Always false when off, when the account cannot use chat AI (e.g. public-webinar-only guests),
 * or for API tokens, agents, or bot-room accounts.
 */
export function helperAllowedFor(
  audience: ChatHelperAudience,
  viewer: ChatHelperViewer,
): boolean {
  if (audience === "off") return false;
  if (!viewer.canUseAi) return false;
  if (viewer.apiToken || viewer.agent || viewer.botRooms) return false;
  if (audience === "admins") return viewer.isAdmin === true;
  if (audience === "members") return true;
  return false;
}
