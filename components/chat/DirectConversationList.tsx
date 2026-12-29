"use client";
import { plainChatText } from "@/lib/chatTextStyle";
import type { DirectConversation } from "@/lib/chatDirectMessages";
import { AvatarBadge } from "./ChatAvatar";
import { BotBadge } from "./MembershipBadges";
import styles from "./DirectInbox.module.css";

/**
 * The rows of the Direct messages list: message requests first, then conversations, each with its
 * unread count. Drawn by the chat's own DM list (DirectInbox) and by the Direct messages card of the
 * multi-card views (#660), so a conversation is marked unread the same way in both.
 */
export default function DirectConversationList({
  conversations,
  activeId = null,
  disabled = false,
  draftFor,
  onOpen,
}: {
  conversations: DirectConversation[];
  /** The conversation on screen, if any (its row is marked as the current one). */
  activeId?: string | null;
  disabled?: boolean;
  /** UI-PHONE-NAV: an unsent draft to show ("Draft: …") in place of the last message. */
  draftFor?: (id: string) => string;
  onOpen: (conversation: DirectConversation) => void;
}) {
  return (
    <>
      {(["Requests", "Conversations"] as const).map((group) => {
        const rows = conversations.filter(
          (c) => (c.status === "pending" && c.incoming && !c.unavailable) === (group === "Requests"),
        );
        return rows.length ? (
          <section key={group}>
            <h3 className={styles.group}>{group}</h3>
            {rows.map((c) => {
              const draft = draftFor?.(c.id) ?? "";
              return (
                <button
                  type="button"
                  key={c.id}
                  className={styles.item}
                  data-active={activeId === c.id}
                  aria-current={activeId === c.id ? "page" : undefined}
                  disabled={disabled}
                  onClick={() => onOpen(c)}
                >
                  <span className={styles.itemName}>
                    {/* #418: the picture slot keeps its width without a picture, so every name starts
                        at the same spot. */}
                    <span className={styles.itemWho}>
                      <span className={styles.itemFace} aria-hidden="true">
                        <AvatarBadge memberId={c.otherId} path={c.otherAvatar} px={22} />
                      </span>
                      <span className={styles.itemText}>{c.otherName}</span>
                      {c.otherBot && (
                        <span className={styles.itemBot}>
                          <BotBadge memberships={["bot"]} />
                        </span>
                      )}
                    </span>
                    {c.unread > 0 && !c.unavailable ? (
                      <span className={styles.badge} aria-label={`${c.unread} unread messages or requests`}>
                        {c.unread}
                      </span>
                    ) : null}
                  </span>
                  <span className={styles.preview}>
                    {draft ? (
                      <>
                        <span className={styles.draftTag}>Draft:</span> {plainChatText(draft)}
                      </>
                    ) : c.unavailable ? (
                      "Messaging unavailable"
                    ) : c.status === "pending" ? (
                      c.incoming ? (
                        "Wants to message you"
                      ) : (
                        "Request sent · awaiting acceptance"
                      )
                    ) : c.status === "declined" ? (
                      "Request closed"
                    ) : (
                      plainChatText(c.lastBody ?? "")
                    )}
                  </span>
                </button>
              );
            })}
          </section>
        ) : null;
      })}
    </>
  );
}
