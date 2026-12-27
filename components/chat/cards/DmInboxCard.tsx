"use client";
// #660: a multi-card view's Direct messages card. It shows the member's conversations (the DM
// list's own rows, unread marked the same way); clicking a person opens that conversation in this
// card, and the back button returns to the list. The open conversation is the same PublicChat DM
// pane a single-conversation card uses, so reading, replying and every access check (a blocked,
// declined or removed conversation) work exactly as they do there.
import { useState } from "react";
import dynamic from "next/dynamic";
import type { DirectConversation } from "@/lib/chatDirectMessages";
import type { ChatRoom } from "@/lib/publicChat";
import { OTHER_PANES_RELOAD_NOTE } from "@/lib/chatPanelErrors";
import PublicChat, { type PublicChatProps } from "../PublicChat";
import PanelErrorBoundary from "../PanelErrorBoundary";
import DirectConversationList from "../DirectConversationList";
import DirectAiRow, { useDirectAi } from "../DirectAiRow";
import styles from "./DmInboxCard.module.css";

const DirectAiChat = dynamic(() => import("../DirectAiChat"), { ssr: false });

export type DmInboxCardProps = {
  /** The conversations this card can open, as the view last read them. */
  conversations: DirectConversation[];
  /** The conversation open in this card (null: the list). */
  openId: string | null;
  onOpen: (id: string) => void;
  onBack: () => void;
  visible: boolean;
  active: boolean;
  /** The page's own chat props (bootstrap, account, version). */
  chat: PublicChatProps;
  allowedRooms: ChatRoom[];
  onSkipLatest: (handler: (() => void) | null) => void;
  onPrivateMessage: (otherId: string) => void;
};

export default function DmInboxCard({ conversations, openId, onOpen, onBack, visible, active, chat, allowedRooms, onSkipLatest, onPrivateMessage }: DmInboxCardProps) {
  const conversation = openId ? conversations.find((c) => c.id === openId) : undefined;
  // The member's own AI opens in this card too, until they go back or open a conversation.
  const [aiOpen, setAiOpen] = useState(false);
  const aiName = useDirectAi(chat.showYourAi ? chat.accountId : null)?.name ?? "Your AI";
  const member = chat.bootstrap?.member;
  if (!conversation && aiOpen && chat.accountId && member)
    return (
      <div className={styles.card} data-dm-card="your-ai">
        <div className={styles.bar}>
          <button type="button" className={styles.back} data-dm-card-back aria-label="Back to all conversations" onClick={() => setAiOpen(false)}>
            ← All conversations
          </button>
          <strong className={styles.name}>{aiName}</strong>
        </div>
        <div className={styles.conversation}>
          <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Your AI card">
            <DirectAiChat accountId={chat.accountId} member={member} />
          </PanelErrorBoundary>
        </div>
      </div>
    );
  if (!conversation)
    return (
      <div className={styles.list} data-dm-card="list" aria-label="Your direct messages">
        {chat.showYourAi && <DirectAiRow accountId={chat.accountId} onOpen={member ? () => setAiOpen(true) : undefined} />}
        {conversations.length ? (
          <DirectConversationList conversations={conversations} onOpen={(c) => {
            setAiOpen(false);
            onOpen(c.id);
          }} />
        ) : (
          <p className={styles.hint}>No conversations yet. Start a new DM in Single chat and it will appear here.</p>
        )}
      </div>
    );
  return (
    <div className={styles.card} data-dm-card="conversation">
      <div className={styles.bar}>
        <button type="button" className={styles.back} data-dm-card-back aria-label="Back to all conversations" onClick={onBack}>
          ← All conversations
        </button>
        <strong className={styles.name}>{conversation.otherName}</strong>
      </div>
      <div className={styles.conversation}>
        <PanelErrorBoundary key={conversation.id} reloadNote={OTHER_PANES_RELOAD_NOTE} name="DM card" detail={conversation.id}>
          <PublicChat
            key={conversation.id}
            {...chat}
            allowedRooms={allowedRooms}
            room={chat.room}
            bootstrap={{ ...chat.bootstrap!, room: chat.room, opening: undefined, messages: [], reactions: [], counts: {} }}
            pane={{ visible, active, onSkipLatest, conversationId: conversation.id, onPrivateMessage }}
          />
        </PanelErrorBoundary>
      </div>
    </div>
  );
}
