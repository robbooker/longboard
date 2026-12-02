/** Fixed reaction keys shared by the picker and API. No user-supplied image URLs. */
export const CHAT_REACTIONS = ["like", "heart", "laugh", "clap", "congrats", "rob"] as const;
export type ChatReaction = (typeof CHAT_REACTIONS)[number];
export function isChatReaction(value: unknown): value is ChatReaction {
  return typeof value === "string" && CHAT_REACTIONS.some((reaction) => reaction === value);
}
/** Read-side guard: older/current UIs ignore reaction keys outside their known set. */
export const isKnownChatReaction = isChatReaction;
export const CHAT_REACTION_LABELS: Record<ChatReaction, string> = {
  like: "Like",
  heart: "Heart",
  laugh: "Laughing",
  clap: "Hand clap",
  congrats: "Congratulations",
  rob: "Rob",
};
/** Fixed display glyph for standard emoji reactions ("like" is room/DM-dependent; "rob" is an image). */
export const CHAT_REACTION_EMOJI: Partial<Record<ChatReaction, string>> = {
  heart: "❤️",
  laugh: "😂",
  clap: "👏",
  congrats: "🎉",
};
