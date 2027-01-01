"use client";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { chatMessagePlacement } from "@/lib/chatTimestamp";
import { chatGroupActions } from "@/lib/chatGroupActions";
import { CHAT_IMPROVEMENTS_BOT } from "@/lib/chatImprovements";
import { shortSellingReportPageHref } from "@/lib/shortSellingNews/parse";
import { useRevealGroupedActions } from "../hooks/useRevealGroupedActions";
import { REQUEST_UPDATES_BOT, type ChatRoom, type PublicChatMessage } from "@/lib/publicChat";
import { Fragment, memo } from "react";
import { useChatTimeZone } from "../ChatUpdates";
import ChatIcon from "../ChatIcon";
import type { MessagePinControls } from "../RoomMessagePins";
import RoomMessageRow, { type RoomMessageRowProps } from "../RoomMessageRow";
import type { ReplyThreads } from "@/lib/chatReplyCounts";
import styles from "../PublicChat.module.css";

export type RoomMessageListProps = {
  loading: boolean;
  messages: PublicChatMessage[];
  /**
   * Render only this many of the newest rows (DEVICE-STORE: a room drawn at once shows one screen
   * first and the rest right after the first paint). Default: every row.
   */
  limit?: number;
  /** A fixed history window is showing (after an unread, pin or page jump). */
  windowed: boolean;
  searchOpen: boolean;
  onToggleSearch: () => void;
  room: ChatRoom;
  roomLabel: string;
  gainers: boolean;
  recordings: boolean;
  announcement: boolean;
  juniper?: boolean;
  earlyLayout?: boolean;
  themeReady: boolean;
  unreadStart: string | null;
  /** When the room finished loading; newer messages slide in. 0 while loading. */
  loadedAt: number;
  pinControls: MessagePinControls;
  member: ChatMember | null;
  guestId: string;
  isAdmin: boolean;
  roomPaused: boolean;
  readOnlyAnnouncement: boolean;
  replyCounts: Record<string, number>;
  replyThreads: ReplyThreads;
  replyTarget: string | null;
  reactionsActive: boolean;
  mentionNames: string[];
  onPrivateMessage: RoomMessageRowProps["onPrivateMessage"];
  onReply: RoomMessageRowProps["onReply"];
  onEdited: RoomMessageRowProps["onEdited"];
  onDeleted: RoomMessageRowProps["onDeleted"];
  onRetrySend: NonNullable<RoomMessageRowProps["onRetrySend"]>;
  onDiscardSend: NonNullable<RoomMessageRowProps["onDiscardSend"]>;
};

/** The room's rows inside the scrolling log: skeleton, empty state, or messages with day dividers. */
function RoomMessageList({
  loading,
  messages,
  limit = Infinity,
  windowed,
  searchOpen,
  onToggleSearch,
  room,
  roomLabel,
  gainers,
  recordings,
  announcement,
  juniper,
  earlyLayout,
  themeReady,
  unreadStart,
  loadedAt,
  pinControls,
  member,
  guestId,
  isAdmin,
  roomPaused,
  readOnlyAnnouncement,
  replyCounts,
  replyThreads,
  replyTarget,
  reactionsActive,
  mentionNames,
  onPrivateMessage,
  onReply,
  onEdited,
  onDeleted,
  onRetrySend,
  onDiscardSend,
}: RoomMessageListProps) {
  useRevealGroupedActions();
  const timeZone = useChatTimeZone();
  // Reserve the groups before paint. Local dates wait for the viewer's clock.
  const placements = messages.map((message, index) =>
    themeReady || earlyLayout
      ? chatMessagePlacement(messages[index - 1], message, {
          // A thread link under the message before sits between them: start a new group.
          // #343: in LB Review every post keeps its own name and time. #352: so does each suggestion.
          // #586: each Short Selling News report keeps its own header and "Read this as a page" link.
          breakGroup:
            room === "lb-review" ||
            message.bot_slug === CHAT_IMPROVEMENTS_BOT ||
            message.bot_slug === REQUEST_UPDATES_BOT ||
            unreadStart === message.id ||
            !!replyCounts[messages[index - 1]?.id] ||
            !!shortSellingReportPageHref({ ...message, room }),
          timeZone: themeReady ? timeZone : member?.time_zone || "UTC",
        })
      : { day: null, continued: false },
  );
  // #331: the group's buttons act on its newest message that can take a reply and a reaction.
  const groups = chatGroupActions(
    messages,
    placements.map((placement) => placement.continued),
    (message) =>
      !message.deleted_at &&
      !message.removed &&
      !message.pending &&
      !message.send_error &&
      !message.send_queued &&
      !message.reply_to_id,
  );
  return loading ? (
    <div className={styles.loading} data-skeleton>
      <span className={styles.srOnly}>Loading the room…</span>
      {[64, 42, 78, 55, 70].map((width, index) => (
        <div key={index} className={styles.skeletonRow} aria-hidden="true">
          <span />
          <span style={{ width: `${width}%` }} />
        </div>
      ))}
    </div>
  ) : messages.length === 0 ? (
    <div className={styles.empty}>
      <strong>{windowed ? "No messages remain on this page." : "No messages yet."}</strong>
      <button type="button" className={styles.searchTab} aria-pressed={searchOpen} onClick={onToggleSearch}>
        <ChatIcon name="search" /> Search
      </button>
      <span>
        {gainers
          ? "New Gainers alerts will appear here."
          : recordings
            ? "New recordings will appear here."
            : room === "whats-new"
              ? "Rob Booker Chat updates will appear here as they go live."
            : room === "short-selling-news"
              ? "Daily short selling news will appear here."
            : room === "sol-alerts"
              ? "SOL alerts will appear here."
            : room === "options-alerts"
              ? "The Options Guy alerts will appear here."
            : announcement
              ? "New announcements will appear here."
              : room === "social"
                ? "Seen a good movie lately? Start the conversation."
                : room === "developers"
                  ? "Building something with an API, a web page, a dashboard or an app? Share it here."
                  : room === "lb-review"
                    ? "Each trading day's gainers page is posted here in the evening."
                  : room === "runner-watch"
                    ? "Runner Risk Watch updates from Jake's watchlist appear here. AI-generated research, not trade advice."
                  : room === "club"
                    ? "The #1 stock of the day posts here once the market opens."
                  : room === "webinars"
                    ? "Webinars for all members happen here. Chat is open to everyone."
                  : room === "public-webinar"
                    ? "Public webinars happen here. Chat opens while a webinar is live."
                  : room === "rockwell"
                    ? "Rockwell Team webinars happen here. Chat is open to everyone in the room."
                  : room === "ic-chat"
                    ? "IC Short Sellers chat is open to Inner Circle and Mastermind members."
                  : room === "ic-webinar"
                    ? "IC Short Sellers webinars happen here. Chat is open to everyone in the room."
                  : room === "bsc-inner-circle"
                    ? "The Inner Circle Q&A and masterclasses happen here. Only Inner Circle members can open this room."
                  : room === "ai-insights"
                    ? "Each trading day at 8:30 PM New York time, the AI posts what it learned from the SS room. Reply under it to ask a question."
                  : room === "admins"
                    ? "Only admins can see this room. FAQ topic and chat improvement suggestions arrive here."
                  : room === "mgmt"
                    ? "Only the management team can see this room. Post here to talk to the dev agent; it answers as Booker Bot."
                  : `Start the ${roomLabel} conversation below.`}
      </span>
    </div>
  ) : (
    <>
      {(limit < messages.length ? messages.slice(-limit) : messages).map((message, shown) => {
        const index = shown + Math.max(0, messages.length - limit);
        const placement = placements[index],
          group = groups[index],
          target = group.targetId;
        return (
          <Fragment key={message.id}>
            {placement.day && (
              <div className={styles.dayDivider} role="separator" aria-label={themeReady ? placement.day : undefined}>
                <span>{themeReady ? placement.day : "\u00a0"}</span>
              </div>
            )}
            <RoomMessageRow
              juniperBot={juniper && !!message.bot_slug}
              pinControls={pinControls}
              continued={placement.continued}
              inGroup={group.inGroup}
              groupHead={group.head}
              groupTargetId={group.inGroup ? target : null}
              groupTargetReplies={group.inGroup && target ? (replyCounts[target] ?? 0) : 0}
              groupTargetOpen={group.inGroup && !!target && replyTarget === target}
              fresh={loadedAt > 0 && Date.parse(message.created_at) > loadedAt}
              message={message}
              room={room}
              memberId={member?.id}
              selfMember={member ?? undefined}
              guestId={guestId}
              themeReady={themeReady}
              isAdmin={isAdmin}
              roomPaused={roomPaused}
              readOnlyAnnouncement={readOnlyAnnouncement}
              unreadStart={unreadStart === message.id}
              replyCount={replyCounts[message.id] ?? 0}
              replyThread={replyThreads[message.id]}
              replyOpen={replyTarget === message.id}
              reactionsActive={reactionsActive}
              mentionNames={mentionNames}
              onPrivateMessage={onPrivateMessage}
              onReply={onReply}
              onEdited={onEdited}
              onDeleted={onDeleted}
              onRetrySend={onRetrySend}
              onDiscardSend={onDiscardSend}
            />
          </Fragment>
        );
      })}
    </>
  );
}

export default memo(RoomMessageList);
