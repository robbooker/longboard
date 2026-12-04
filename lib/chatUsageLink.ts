/** #602: admin-only link to the chat usage dashboard, opening in a new tab so chat stays open. */
export const CHAT_USAGE_LINK = {
  href: "/admin/usage",
  target: "_blank",
  rel: "noopener noreferrer",
} as const;

/** Only chat admins (profiles.role === "admin", the chat's existing admin setting) see the Chat usage link. */
export function showChatUsageLink(isAdmin: boolean | undefined) {
  return isAdmin === true;
}
