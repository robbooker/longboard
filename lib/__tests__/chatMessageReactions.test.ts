import { describe, expect, it } from "vitest";
import {
  CHAT_REACTIONS,
  CHAT_REACTION_EMOJI,
  CHAT_REACTION_LABELS,
  isChatReaction,
  isKnownChatReaction,
} from "@/lib/chatMessageReactions";
import { boundChatActivity, emptyChatActivity, type ChatReactionNotification } from "@/lib/chatActivity";

describe("chatMessageReactions", () => {
  it("orders clap and congrats right after the existing positive reactions and before rob", () => {
    expect(CHAT_REACTIONS).toEqual(["like", "heart", "laugh", "clap", "congrats", "rob"]);
  });

  it("validates all six allowed keys and rejects unknown or non-string values", () => {
    for (const emoji of ["like", "heart", "laugh", "clap", "congrats", "rob"]) {
      expect(isChatReaction(emoji)).toBe(true);
      expect(isKnownChatReaction(emoji)).toBe(true);
    }
    for (const bad of ["", "future", "fire", "party", "👏", "🎉", "CLAP", null, undefined, 42, {}]) {
      expect(isChatReaction(bad)).toBe(false);
      expect(isKnownChatReaction(bad)).toBe(false);
    }
  });

  it("filters out unknown reaction keys on read in summaries and activity notifications", () => {
    const summaries = [
      { emoji: "like", count: 2, mine: false, names: ["Alice"] },
      { emoji: "future_key", count: 5, mine: false, names: ["Bob"] },
      { emoji: "clap", count: 1, mine: true, names: ["Carol"] },
      { emoji: "congrats", count: 1, mine: false, names: ["Dave"] },
    ];
    expect(summaries.filter((row) => isKnownChatReaction(row.emoji)).map((row) => row.emoji)).toEqual([
      "like",
      "clap",
      "congrats",
    ]);

    const activity = boundChatActivity({
      ...emptyChatActivity,
      reactions: [
        { id: "1", seq: 10, kind: "room", room: "main", messageId: "m1", author: "Alice", emoji: "clap", preview: "Nice", createdAt: "2026-12-02" },
        { id: "2", seq: 9, kind: "room", room: "main", messageId: "m2", author: "Bob", emoji: "future_key" as ChatReactionNotification["emoji"], preview: "Hidden", createdAt: "2026-12-02" },
        { id: "3", seq: 8, kind: "dm", conversationId: "c1", messageId: "m3", author: "Carol", emoji: "congrats", preview: "Yay", createdAt: "2026-12-02" },
      ],
    });
    expect(activity.reactions?.map((row) => row.emoji)).toEqual(["clap", "congrats"]);
  });

  it("provides labels and fixed emoji glyphs for clap and congrats", () => {
    for (const emoji of CHAT_REACTIONS) {
      expect(CHAT_REACTION_LABELS[emoji]).toBeTruthy();
    }
    expect(CHAT_REACTION_LABELS.clap).toBe("Hand clap");
    expect(CHAT_REACTION_LABELS.congrats).toBe("Congratulations");
    expect(CHAT_REACTION_EMOJI.heart).toBe("❤️");
    expect(CHAT_REACTION_EMOJI.laugh).toBe("😂");
    expect(CHAT_REACTION_EMOJI.clap).toBe("👏");
    expect(CHAT_REACTION_EMOJI.congrats).toBe("🎉");
    expect(CHAT_REACTION_EMOJI.like).toBeUndefined();
    expect(CHAT_REACTION_EMOJI.rob).toBeUndefined();
  });
});
