"use client";
import { useCallback, useEffect, useMemo, useState } from "react";
import type { DirectConversation } from "@/lib/chatDirectMessages";
import { YOUR_AI_PAGE } from "@/lib/bringAi/yourAiState";
import { dmOpensInCard } from "@/lib/chatQuad";
import { CHAT_SHOW_DMS_HREF, publishUnreadDms, unreadDmsTotal } from "@/lib/chatUnreadDms";

/**
 * #660: direct messages in the multi-card views (Dual, Quad, Six).
 *
 * - The Unread DMs button's number: the same total the single chat's sidebar shows, from the
 *   conversation list the view already keeps fresh for its pickers (no request of its own).
 * - Which conversation each Direct messages card has open (null: its list; YOUR_AI_PAGE: the
 *   chat with the member's own bot). Each card is on its
 *   own, so two cards can have two different conversations open. This is not saved: a card set to
 *   Direct messages opens on its list.
 * - What the button does here: a Direct messages card goes back to its list and comes forward;
 *   with no such card, the single chat opens with its DM list in view. The same happens when
 *   something unread is in a conversation the card does not list (a blocked or closed one), so the
 *   member can always reach what the number counts.
 */
export function useMultiViewDms({
  conversations,
  cards,
  single,
  active,
  guard,
  focus,
  onNotice,
}: {
  /** The member's conversations, as the view last read them. */
  conversations: DirectConversation[];
  /** Per slot: this card shows the Direct messages list. */
  cards: boolean[];
  /** Per slot: the one conversation a plain DM card shows (null for every other card). */
  single: Array<string | null>;
  /** The card the member last used. */
  active: number;
  /** False (with its own notice) when something unsent would be lost by changing a card. */
  guard: () => boolean;
  /** Brings a card forward. */
  focus: (index: number) => void;
  onNotice: (text: string) => void;
}) {
  const [chosen, setChosen] = useState<Array<string | null>>([]);
  const openable = useMemo(() => conversations.filter(dmOpensInCard), [conversations]);
  // A conversation that can no longer be opened (blocked, declined, gone) puts its card back on the list.
  const open = useMemo(
    () => cards.map((card, i) => (card && chosen[i] && (chosen[i] === YOUR_AI_PAGE || openable.some((c) => c.id === chosen[i])) ? chosen[i] : null)),
    [cards, chosen, openable],
  );
  // A card changed to something else forgets its conversation, so it starts on its list next time.
  useEffect(() => {
    setChosen((current) => (current.some((id, i) => id && !cards[i]) ? current.map((id, i) => (cards[i] ? id : null)) : current));
  }, [cards]);

  const total = unreadDmsTotal(conversations);
  useEffect(() => {
    publishUnreadDms(total);
  }, [total]);
  useEffect(() => () => publishUnreadDms(0), []);

  const set = useCallback((index: number, id: string | null) => {
    setChosen((current) => {
      const next = Array.from({ length: Math.max(current.length, index + 1) }, (_, i) => current[i] ?? null);
      next[index] = id;
      return next;
    });
  }, []);

  /** A person was clicked in card `index`'s list. One conversation is never open on two cards. */
  const openConversation = (index: number, id: string) => {
    const elsewhere = [...single.map((value, i) => (i !== index && value === id ? i : -1)), ...open.map((value, i) => (i !== index && value === id ? i : -1))].find((i) => i >= 0);
    if (elsewhere !== undefined) {
      onNotice(`That conversation is already open on card ${elsewhere + 1}.`);
      focus(elsewhere);
      return;
    }
    // Leaving a conversation that is open in this card (for another one) must not lose unsent work.
    if (open[index] && open[index] !== id && !guard()) return;
    onNotice("");
    set(index, id);
  };
  /** Card `index` goes back to its list. */
  const back = (index: number) => {
    if (open[index] && !guard()) return false;
    onNotice("");
    set(index, null);
    return true;
  };
  /** "Message privately" inside a Direct messages card opens that person in the same card. */
  const message = (index: number, otherId: string) => {
    const conversation = openable.find((c) => c.otherId === otherId);
    if (!conversation) return false;
    openConversation(index, conversation.id);
    return true;
  };
  /** The Unread DMs button. */
  const show = () => {
    const mine = cards.flatMap((card, i) => (card ? [i] : []));
    if (!mine.length || total > unreadDmsTotal(openable)) {
      if (guard()) window.location.href = CHAT_SHOW_DMS_HREF;
      return;
    }
    // A card already on its list just comes forward; otherwise the one in use (or the first) goes back to its list.
    const target = mine.find((i) => !open[i]) ?? (mine.includes(active) ? active : mine[0]);
    if (back(target)) focus(target);
  };
  return { openable, open, openConversation, back, message, show };
}
