"use client";
// #660: a multi-card view's Direct messages card. It shows the member's conversations (the DM
// list's own rows, unread marked the same way); clicking a person opens that conversation in this
// card, and the back button returns to the list. The open conversation is the same PublicChat DM
// pane a single-conversation card uses, so reading, replying and every access check (a blocked,
// declined or removed conversation) work exactly as they do there.
import dynamic from "next/dynamic";
import type { DirectConversation } from "@/lib/chatDirectMessages";
import type { ChatRoom } from "@/lib/publicChat";
import { OTHER_PANES_RELOAD_NOTE } from "@/lib/chatPanelErrors";
import { isBotPage } from "@/lib/bringAi/yourAiState";
import PublicChat, { type PublicChatProps } from "../PublicChat";
import PanelErrorBoundary from "../PanelErrorBoundary";
import DirectConversationList from "../DirectConversationList";
import DirectAiRow from "../DirectAiRow";
import { useDirectAi } from "../yourAi/useDirectBots";
import styles from "./DmInboxCard.module.css";

const DirectAiChat = dynamic(() => import("../DirectAiChat"), { ssr: false });

export type DmInboxCardProps = {
  /** The conversations this card can open, as the view last read them. */
  conversations: DirectConversation[];
  /** The conversation open in this card: its id, or YOUR_AI_PAGE for the member's own bot (null: the list). */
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
  const aiName = useDirectAi(chat.showYourAi ? chat.accountId : null, openId)?.name ?? "Your Bot";
  const member = chat.bootstrap?.member;
  if (openId && isBotPage(openId) && chat.showYourAi && chat.accountId && member)
    return (
      <div className={styles.card} data-dm-card="your-ai">
        <div className={styles.bar}>
          <button type="button" className={styles.back} data-dm-card-back aria-label="Back to all conversations" onClick={onBack}>
            ← All conversations
          </button>
          <strong className={styles.name}>{aiName}</strong>
        </div>
        <div className={styles.conversation}>
          <PanelErrorBoundary reloadNote={OTHER_PANES_RELOAD_NOTE} name="Your Bot card">
            <DirectAiChat page={openId} key={openId} accountId={chat.accountId} member={member} visible={visible} />
          </PanelErrorBoundary>
        </div>
      </div>
    );
  if (!conversation)
    return (
      <div className={styles.list} data-dm-card="list" aria-label="Your direct messages">
        {chat.showYourAi && <DirectAiRow accountId={chat.accountId} onOpen={member ? onOpen : undefined} />}
        {conversations.length ? (
          <DirectConversationList conversations={conversations} onOpen={(c) => onOpen(c.id)} />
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
