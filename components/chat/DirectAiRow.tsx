"use client";
import { botPage, pageBotId, unreadBadgeText } from "@/lib/bringAi/yourAiState";
import DirectAiFace from "./DirectAiFace";
import inbox from "./DirectInbox.module.css";
import { useDirectBots, type Row } from "./yourAi/useDirectBots";
import styles from "./DirectAiRow.module.css";
export { useDirectAi } from "./yourAi/useDirectBots";

type RowProps = {
  accountId?: string | null;
  /** The conversation is on screen. */
  active?: string | false;
  /** Opens the conversation here. Without it, or in a new tab, the row is a link to it. */
  onOpen?: (page: string) => void;
};

/** Connected bots stay together above ordinary conversations. */
export default function DirectAiRow({ accountId, active = false, onOpen }: RowProps) {
  const bots = useDirectBots(accountId);
  return (
    <>
      {bots?.map((current, index) => {
        const page = botPage(current.id);
        const selected = !!active && (pageBotId(active) ? active === page : index === 0);
        return <BotRow key={page} current={current} active={selected} onOpen={onOpen} />;
      })}
    </>
  );
}

function BotRow({ current, active, onOpen }: { current: Row; active: boolean; onOpen: RowProps["onOpen"] }) {
  const page = botPage(current.id);
  const unread = active ? null : unreadBadgeText(current.unread);
  return (
    <a
      href={`/chat?page=${page}`}
      className={`${inbox.item} ${styles.row}`}
      data-your-ai-dm=""
      data-active={active}
      aria-current={active ? "page" : undefined}
      onClick={(event) => {
        if (!onOpen || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey) return;
        event.preventDefault();
        onOpen(page);
      }}
    >
      <span className={inbox.itemName}>
        <span className={inbox.itemWho}>
          <span className={inbox.itemFace} aria-hidden="true">
            <DirectAiFace picture={current.picture} px={22} />
          </span>
          <span className={inbox.itemText}>{current.name}</span>
          <span className={inbox.itemBot}>
            <span className={styles.mark}>AI</span>
          </span>
        </span>
        {unread && (
          <span className={inbox.badge} aria-label={`${unread} unread messages`} data-your-ai-dm-unread="">
            {unread}
          </span>
        )}
      </span>
      <span className={inbox.preview}>Private chat with your bot</span>
    </a>
  );
}
