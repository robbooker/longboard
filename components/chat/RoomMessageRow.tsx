"use client";
import UnreadStart from "./UnreadStart";
import { useChatDisplayName, useChatSelfName, useChatTimeZone } from "./ChatUpdates";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { memo, useMemo, useRef, type PointerEvent as ReactPointerEvent, lazy, Suspense } from "react";
import dynamic from "next/dynamic";
import { STAGE_NOTICE_BOT, stageEndedNotice, stageNoticeAuthor } from "@/lib/chatStageNotice";
import { isStageRoom } from "@/lib/chatStageLive";
import { stageRecordingVideos } from "@/lib/chatStageRecording";
import { CHAT_ROOMS, REQUEST_UPDATES_BOT, messageRepliesOff } from "@/lib/publicChat";
import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";
import { chatTimestamp, chatTimestampTitle } from "@/lib/chatTimestamp";
import { AvatarTile } from "./ChatAvatar";
import { PictureName, type PicturePerson } from "./MemberPictureView";
import BuddyStatus from "./BuddyStatus";
import ChatMessageBody from "./ChatMessageBody";
import ChatRecordingVideos from "./ChatRecordingVideos";
import { recordingVideosFromText } from "@/lib/chatRecordingVideos";
import { CHAT_IMPROVEMENTS_BOT } from "@/lib/chatImprovements";
import { ChatAttachments } from "./ChatAttachments";
import MessageActions from "./MessageActions";
import PanelErrorBoundary from "./PanelErrorBoundary";
import ChatIcon from "./ChatIcon";
import MembershipBadges from "./MembershipBadges";
import { AgentByline, PersonalAiMuteMenuItem, agentPerson, useAgentMuted } from "./AgentByline";
import { canPinMessage, MessagePinButton, type MessagePinControls } from "./RoomMessagePins";
import MessageReactions, { openRowReactionPicker } from "./MessageReactions";
import { ChatPollCard } from "./ChatPoll";
import { solCardData } from "@/lib/chatSolCard";
import SolAlertCard from "./cards/SolAlertCard";
import { ShortSellerPostcard } from "./ShortSellerPostcard";
import { StockClubCard } from "./StockClubCard";
import GainersAlertNews from "./GainersAlertNews";
import { CLUB_BOT } from "@/lib/stockClub";
import { isPollBody } from "@/lib/chatPollsText";
import {
  extractShortSellingReportTickers,
  parseShortSellingReport,
  shortSellingReportPageHref,
} from "@/lib/shortSellingNews/parse";
import ThreadLink from "./ThreadLink";
import type { ReplyThread } from "@/lib/chatReplyCounts";
import styles from "./PublicChat.module.css";
import SendingMark from "./SendingMark";
import { SendWaitText } from "./room/SendWaitText";

export type RoomMessageRowProps = {
  unreadStart?: boolean;
  /** Continues the previous message's group: same person, minutes apart (name line hidden). */
  juniperBot?: boolean;
  continued?: boolean;
  /** #331: part of a run of two or more messages from one person. */
  inGroup?: boolean;
  /** #331: first message of its group; it carries the group's Reply and reaction buttons. */
  groupHead?: boolean;
  /** #331: the message the group's buttons act on (its most recent one that can take them). */
  groupTargetId?: string | null;
  groupTargetReplies?: number;
  groupTargetOpen?: boolean;
  /** Arrived after the room loaded; it slides in. */
  fresh?: boolean;
  message: PublicChatMessage;
  room: ChatRoom;
  memberId?: string;
  selfMember?: ChatMember;
  guestId: string;
  themeReady: boolean;
  isAdmin: boolean;
  roomPaused: boolean;
  readOnlyAnnouncement: boolean;
  replyCount: number;
  /** Latest repliers and last reply time, when the server sends them. */
  replyThread?: ReplyThread;
  replyOpen: boolean;
  reactionsActive: boolean;
  mentionNames: string[];
  pinControls?: MessagePinControls;
  onPrivateMessage: (memberId: string, label: string) => void;
  onReply: (messageId: string, trigger: HTMLButtonElement) => void;
  onEdited: (message: PublicChatMessage) => void;
  onDeleted: (messageId: string, message?: PublicChatMessage | null) => void;
  onRetrySend?: (message: PublicChatMessage) => void;
  onDiscardSend?: (messageId: string) => void;
};
// #524: an admin's "Add recording link" under an ended live-video notice; nobody else downloads it.
const StageRecordingControl = dynamic(() => import("./stage/StageRecordingControl"), { ssr: false });
// #570: an admin's "Who watched" attendee list under an ended live-video notice; nobody else downloads it.
const StageWhoWatchedNotice = dynamic(() => import("./stage/StageWhoWatchedNotice"), { ssr: false });
// Counts/permissions can change independently of message text and media tokenization.
const MessageBody = memo(ChatMessageBody);
// #419: a Gainers alert shows its date as well as its time, today's included.
const ALERT_STAMP = { withDate: true };
// #586: loaded only when a Short Selling News report is on screen, so rows elsewhere never pull in the link.
const ShortSellingReportLink = lazy(() => import("./ShortSellingReportLink"));

// #659: everything a message draws sits in one boundary, so a message that cannot be drawn shows a
// small line in its own place (same <article id>, so the unread line, jumps and scroll anchors
// still find it) and every other message stays. The memo is on the outside: a row whose props did
// not change costs nothing more than before. An edit or a delete mounts the message again.
const RoomMessageRow = memo(function RoomMessageRow(props: RoomMessageRowProps) {
  const { message, unreadStart } = props;
  return (
    <PanelErrorBoundary
      name="Message"
      detail={message.id}
      variant="inline"
      label="This message"
      resetKey={`${message.edited_at ?? ""}:${message.deleted_at ?? ""}:${message.removed ?? ""}`}
      fallbackFrame={(fallback) => (
        <article className={styles.message} id={`chat-message-${message.id}`} data-unread-start={unreadStart || undefined} data-message-error>
          {unreadStart && <UnreadStart />}
          {fallback}
        </article>
      )}
    >
      <RoomMessageRowContent {...props} />
    </PanelErrorBoundary>
  );
});

function RoomMessageRowContent({
  unreadStart,
  juniperBot,
  continued = false,
  inGroup = false,
  groupHead = false,
  groupTargetId = null,
  groupTargetReplies = 0,
  groupTargetOpen = false,
  fresh = false,
  message: original,
  room,
  memberId,
  selfMember,
  guestId,
  themeReady,
  isAdmin,
  roomPaused,
  readOnlyAnnouncement,
  replyCount,
  replyThread,
  replyOpen,
  reactionsActive,
  mentionNames,
  pinControls,
  onPrivateMessage,
  onReply,
  onEdited,
  onDeleted,
  onRetrySend,
  onDiscardSend,
}: RoomMessageRowProps) {
  // #450: an agent's post is a row of its owner's member, but it is never shown as the owner.
  const agent = original.bot_slug ? undefined : original.agent;
  // #504: a room's "live now" notice (and its ended form) is shown as "Live Video".
  const author = useChatDisplayName(
    original.bot_slug || agent ? null : original.member_id,
    stageNoticeAuthor(original.bot_slug, original.body) ?? original.author_label,
  );
  const agentMuted = useAgentMuted(agent?.id);
  // HOVER-ACTIONS: on touch screens, swipe a message right to reply (its buttons stay visible).
  const articleRef = useRef<HTMLElement>(null);
  const gesture = useRef<{ x: number; y: number; swiped: boolean } | null>(null);
  const message = author === original.author_label ? original : { ...original, author_label: author };
  const selfName = useChatSelfName(memberId, selfMember);
  const timeZone = useChatTimeZone();
  // #419: every Gainers alert shows its own date and time. A group's first alert has them by the
  // name. A later alert has no name line, so its stamp sits at the end of the alert's first line
  // (inside the text, which wraps around it), and the hidden name line leaves the time out so a
  // screen reader says it once. Gainers is broadcast only: no sending, editing or deleting states.
  const alert = room === "gainers";
  // #513: in the recordings rooms (only there) a YouTube, Loom or StreamYard link gets a player card.
  // #524: and the ended live-video notice of a room, once it carries a recording (Longboard Bot's
  // notice only; nothing else posted in an ordinary room gets a player).
  // #541: the notice's own card comes first, so its copy in a room that plays recordings (Rockwell
  // Announcements, Recordings > Booker Stock Club) is titled "Watch the recording" like the notice
  // itself, not with the whole sentence.
  const videos = useMemo(() => {
    const noticed = stageRecordingVideos(original.bot_slug, original.body);
    return noticed.length ? noticed : recordingVideosFromText(room, original.body);
  }, [room, original.body, original.bot_slug]);
  // #537: only on the room's own notice. A Webinars notice's copy in another room names Webinars,
  // not this room: its recording is added in Webinars, and the copy follows.
  const endedNotice = useMemo(() => {
    if (!isAdmin || original.bot_slug !== STAGE_NOTICE_BOT || original.deleted_at || !isStageRoom(room)) return null;
    const ended = stageEndedNotice(original.body);
    return ended && ended.roomName === CHAT_ROOMS.find((known) => known.slug === room)?.label ? ended : null;
  }, [isAdmin, room, original.bot_slug, original.body, original.deleted_at]);
  const reportPageHref = useMemo(
    () =>
      shortSellingReportPageHref({
        room,
        author_label: original.author_label,
        body: original.body,
        created_at: original.created_at,
        deleted_at: original.deleted_at,
        removed: original.removed,
        pending: original.pending,
        bot_slug: original.bot_slug,
        agent,
      }),
    [
      room,
      original.author_label,
      original.body,
      original.created_at,
      original.deleted_at,
      original.removed,
      original.pending,
      original.bot_slug,
      agent,
    ],
  );
  const reportTickers = useMemo(
    () =>
      reportPageHref
        ? extractShortSellingReportTickers(
            parseShortSellingReport(original.body, original.created_at),
          )
        : [],
    [reportPageHref, original.body, original.created_at],
  );
  const stampInBody = alert && continued && !original.deleted_at && !isPollBody(original.body);
  // #439: a sent message's tags are stored with the person they point to (not yet while it is sending).
  const tagMessageId = message.pending ? undefined : message.id;
  const bodyStamp = useMemo(() => {
    if (!stampInBody) return undefined;
    // "Nov 10, 07:51" in two halves, so a narrow screen can stack them.
    const text = themeReady
      ? chatTimestamp(original.created_at, undefined, timeZone ? { ...ALERT_STAMP, timeZone } : ALERT_STAMP)
      : original.created_at;
    const cut = themeReady ? text.lastIndexOf(", ") : -1;
    return (
      <span className={styles.alertStamp}>
        <time
          className={styles.time}
          dateTime={original.created_at}
          title={themeReady ? chatTimestampTitle(original.created_at, timeZone) : original.created_at}
        >
          {cut < 0 ? (
            text
          ) : (
            <>
              <span>{text.slice(0, cut)}</span>
              <span className={styles.alertStampJoin}>, </span>
              <span>{text.slice(cut + 2)}</span>
            </>
          )}
        </time>
      </span>
    );
  }, [stampInBody, original.created_at, themeReady, timeZone]);
  if (message.removed) return null;
  // #450: a member who muted this agent doesn't see its posts.
  if (agentMuted) return null;
  const own = !!memberId && message.member_id === memberId && !agent;
  const ownPersonalAi = !!memberId && message.member_id === memberId && agent?.kind === "personal";
  const canMutePersonalAi = !!memberId && message.member_id !== memberId && agent?.kind === "personal";
  const canReply =
    !messageRepliesOff(room, message) &&
    !!memberId &&
    !message.pending &&
    // #301: one level of replies; a reply shown in the room (if any) has no Reply of its own.
    !message.reply_to_id &&
    (!readOnlyAnnouncement || !!replyCount);
  // #331: the group's one Reply button, by the name on its first message.
  const groupReply =
    inGroup &&
    groupHead &&
    !!groupTargetId &&
    !messageRepliesOff(room, message) &&
    !!memberId &&
    (!readOnlyAnnouncement || !!groupTargetReplies);
  const canReactToThis =
    inGroup && !!memberId && !roomPaused && reactionsActive && !message.pending && !message.deleted_at;
  // #414: the name and the picture open the larger view of this person. Tapping another member's
  // name used to open a private message; their view offers that as a button. #330: nobody can
  // message a bot privately, so a bot's view (like your own and a guest's) has no such button.
  const solAlert = solCardData(room, message.bot_slug, message.body);
  const postcard = room === "shortscout" && message.bot_slug === "ss-postcard";
  const buddy = message.bot_slug === "buddy";
  const authorId = message.member_id;
  const otherMember = !!authorId && authorId !== memberId && !message.memberships?.includes("bot") && !agent;
  const person: PicturePerson = agent
    ? agentPerson(agent)
    : {
        memberId: message.bot_slug ? null : authorId,
        path: message.author_avatar,
        bot: !!message.bot_slug,
        buddy,
        name: buddy
          ? "Buddy"
          : !otherMember && !message.bot_slug && (own || (!!guestId && message.guest_id === guestId))
            ? (selfName ?? message.author_label)
            : message.author_label,
        colorKey: authorId ?? message.guest_id ?? message.author_label,
        onMessage: otherMember ? () => onPrivateMessage(authorId, message.author_label) : undefined,
      };
  const endGesture = () => {
    if (!gesture.current) return;
    gesture.current = null;
    if (articleRef.current) articleRef.current.style.transform = "";
  };
  const touchHandlers = {
    onPointerDown: (event: ReactPointerEvent<HTMLElement>) => {
      if (event.pointerType !== "touch" || !event.isPrimary) return;
      if ((event.target as Element).closest("button,a,summary,input,textarea,audio,video,[role='button']"))
        return;
      endGesture();
      gesture.current = { x: event.clientX, y: event.clientY, swiped: false };
    },
    onPointerMove: (event: ReactPointerEvent<HTMLElement>) => {
      const current = gesture.current;
      if (!current) return;
      const dx = event.clientX - current.x,
        dy = event.clientY - current.y;
      if (Math.abs(dy) > 12 || dx < -12) return endGesture();
      if (canReply && dx > 0 && articleRef.current)
        articleRef.current.style.transform = `translateX(${Math.min(dx, 72)}px)`;
      if (canReply && dx > 64 && !current.swiped) {
        current.swiped = true;
        navigator.vibrate?.(8);
      }
    },
    onPointerUp: (event: ReactPointerEvent<HTMLElement>) => {
      const swiped = gesture.current?.swiped;
      endGesture();
      const trigger =
        event.currentTarget.querySelector<HTMLButtonElement>("button[data-has-replies]") ??
        event.currentTarget.querySelector<HTMLButtonElement>("button");
      if (swiped && trigger) onReply(message.id, trigger);
    },
    onPointerCancel: endGesture,
  };
  const reply = replyCount ? (
    <ThreadLink
      className={styles.replyButton}
      count={replyCount}
      thread={replyThread}
      showAge={themeReady}
      expanded={replyOpen}
      onClick={(event) => onReply(message.id, event.currentTarget)}
    />
  ) : (
    <button
      type="button"
      className={styles.replyButton}
      data-has-replies={false}
      aria-expanded={replyOpen}
      onClick={(event) => onReply(message.id, event.currentTarget)}
    >
      ↳ Reply
    </button>
  );
  return (
    <article
      data-unread-start={unreadStart || undefined}
      className={styles.message}
      id={`chat-message-${message.id}`}
      data-own={own}
      data-continued={continued || undefined}
      data-fresh={fresh || undefined}
      ref={articleRef}
      {...touchHandlers}
      data-pending={message.pending || undefined}
      data-send-failed={message.send_error ? true : undefined}
      data-send-queued={(message.send_queued && !message.send_error && !message.send_retrying) || undefined}
      data-send-retrying={(message.send_retrying && !message.send_error) || undefined}
      data-send-client-id={message.send_client_id}
      data-bot={message.bot_slug === "buddy" || undefined}
      data-juniper-bot={juniperBot || undefined}
    >
      {unreadStart && <UnreadStart />}
      <AvatarTile className={styles.avatar} {...person} view />
      <div className={styles.messageIdentity} data-member-byline={(!agent && !message.bot_slug && !continued) || undefined}>
        <PictureName className={`${styles.author} ${styles.memberAuthor}`} person={person} hidden={continued}>
          {buddy ? "@Buddy" : person.name}
        </PictureName>
        {!continued && !agent && !message.bot_slug && <MembershipBadges ownerId={own ? memberId : undefined} name={person.name} memberships={message.memberships} />}
        <AgentByline agent={agent} />
        {own && <span className={styles.youTag}>you</span>}
        {!stampInBody && (
          <time
            className={styles.time}
            dateTime={message.created_at}
            title={themeReady ? chatTimestampTitle(message.created_at, timeZone) : message.created_at}
          >
            {message.send_error ? (
              "Not sent"
            ) : message.send_retrying ? (
              <SendingMark />
            ) : message.send_queued ? (
              "Waiting"
            ) : message.pending ? (
              <SendingMark />
            ) : themeReady ? (
              chatTimestamp(
                message.created_at,
                undefined,
                alert ? (timeZone ? { ...ALERT_STAMP, timeZone } : ALERT_STAMP) : timeZone ? { timeZone } : undefined,
              )
            ) : (
              message.created_at
            )}
            {message.edited_at && !message.deleted_at ? " · edited" : ""}
          </time>
        )}
      </div>
      <div className={styles.messageMeta}>
        {/* Until a message has replies or reactions, its actions share the name line. */}
        {inGroup
          ? groupReply && (
              <button
                type="button"
                className={styles.replyButton}
                data-has-replies={false}
                data-group-reply
                aria-label={`Reply to ${message.author_label}'s latest message`}
                aria-expanded={groupTargetOpen}
                onClick={(event) => onReply(groupTargetId!, event.currentTarget)}
              >
                ↳ Reply
              </button>
            )
          : canReply && !replyCount && reply}
        <span data-dm-reaction-host>
          {inGroup && groupHead && groupTargetId && (
            <MessageReactions
              active={reactionsActive}
              target={{ kind: "room", room, messageId: groupTargetId }}
              disabled={roomPaused || !memberId}
              compact
              part="add"
            />
          )}
        </span>
        <MessageActions
          message={message}
          room={room}
          own={own || ownPersonalAi}
          // #457: in Booker Stock Club a stock-pick card (any bot post) never changes. #562: members
          // chat there during a webinar, so an admin can remove a person's post, as in any room.
          admin={isAdmin && !postcard && room !== "gainers" && (room !== "club" || !message.bot_slug)}
          paused={roomPaused}
          onEdited={onEdited}
          onDeleted={onDeleted}
          extra={
            <>
              {/* On touch screens the empty "Reply" link is hidden; reply from here or swipe right. */}
              {/* #331: in a group this is how to answer this message rather than the newest one. */}
              {canReply && (inGroup ? !message.deleted_at : !replyCount) && (
                <button
                  type="button"
                  data-menu-reply
                  data-menu-always={inGroup || undefined}
                  onClick={(event) => {
                    const trigger =
                      articleRef.current?.querySelector<HTMLButtonElement>("button[data-has-replies]") ??
                      articleRef.current?.querySelector<HTMLElement>("summary");
                    onReply(message.id, (trigger ?? event.currentTarget) as HTMLButtonElement);
                  }}
                >
                  <ChatIcon name="reply" />
                  {inGroup ? "Reply to this message" : "Reply"}
                </button>
              )}
              {canReactToThis && (
                <button
                  type="button"
                  data-menu-react
                  onClick={(event) => openRowReactionPicker(event.currentTarget)}
                >
                  <ChatIcon name="reaction" />
                  React to this message
                </button>
              )}
              {!message.deleted_at && message.body.trim() && (
                <button type="button" onClick={() => void navigator.clipboard?.writeText(message.body)}>
                  <ChatIcon name="copy" />
                  Copy text
                </button>
              )}
              {canMutePersonalAi && agent && <PersonalAiMuteMenuItem agent={agent} />}
              {canPinMessage(message, pinControls) && (
                <MessagePinButton message={message} controls={pinControls} />
              )}
            </>
          }
        />
      </div>
      {!messageRepliesOff(room, message) && message.reply_to_id && (
        <button
          type="button"
          className={styles.replyButton}
          onClick={(event) => onReply(message.reply_to_id!, event.currentTarget)}
        >
          ↳ View parent conversation
        </button>
      )}
      {reportPageHref && (
        <PanelErrorBoundary name="Short-selling report link" detail={message.id} variant="inline" label="This link">
        <Suspense fallback={null}>
          <ShortSellingReportLink href={reportPageHref} tickers={reportTickers} />
        </Suspense>
        </PanelErrorBoundary>
      )}
      {message.deleted_at ? (
        <p className={styles.deletedMessage}>Message deleted</p>
      ) : solAlert ? (
        <SolAlertCard alert={solAlert} body={message.body} />
      ) : postcard ? (
        <PanelErrorBoundary name="Short seller postcard" detail={message.id} variant="inline" label="This card"
          fallbackContent={<MessageBody body={message.body} names={mentionNames} plain />}>
          <ShortSellerPostcard key={message.id} messageId={message.id} createdAt={message.created_at}
            fallback={<MessageBody body={message.body} names={mentionNames} plain />} />
        </PanelErrorBoundary>
      ) : room === "club" && message.bot_slug === CLUB_BOT ? (
        <PanelErrorBoundary
          name="Stock Club card"
          detail={message.id}
          variant="inline"
          label="This card"
          fallbackContent={<MessageBody body={message.body} names={mentionNames} plain />}
        >
        <StockClubCard
          key={message.id}
          createdAt={message.created_at}
          messageId={message.id}
          fallback={<MessageBody body={message.body} names={mentionNames} plain />}
        />
        </PanelErrorBoundary>
      ) : isPollBody(message.body) && !message.pending ? (
        <PanelErrorBoundary name="Poll card" detail={message.id} variant="inline" label="This poll">
        <ChatPollCard
          room={room}
          messageId={message.id}
          body={message.body}
          disabled={roomPaused || !memberId}
          fallback={
            <MessageBody
              body={message.body}
              names={mentionNames}
              botSlug={message.bot_slug}
              messageId={tagMessageId}
            />
          }
        />
        </PanelErrorBoundary>
      ) : (
        // The words alone: the name, the time and the message's menu (Delete) stay when they fail.
        <PanelErrorBoundary name="Message text" detail={message.id} variant="inline" label="This message" resetKey={message.body}>
        <MessageBody
          body={message.body}
          names={mentionNames}
          plain={message.bot_slug === CHAT_IMPROVEMENTS_BOT || message.bot_slug === REQUEST_UPDATES_BOT}
          noMentions={agent?.kind === "personal"}
          botSlug={message.bot_slug}
          lead={bodyStamp}
          messageId={tagMessageId}
        />
        </PanelErrorBoundary>
      )}
      {!message.deleted_at && (
        <>
          {videos.length > 0 && <PanelErrorBoundary name="Recording videos" detail={message.id} variant="inline" label="This video"><ChatRecordingVideos videos={videos} /></PanelErrorBoundary>}
          {endedNotice && <PanelErrorBoundary name="Stage recording control" detail={message.id} variant="inline" label="This card"><StageRecordingControl room={room} messageId={original.id} recordingUrl={endedNotice.recordingUrl} /></PanelErrorBoundary>}
          {endedNotice && <PanelErrorBoundary name="Stage who watched" detail={message.id} variant="inline" label="This card"><StageWhoWatchedNotice room={room} messageId={original.id} /></PanelErrorBoundary>}
          <PanelErrorBoundary name="Message attachments" detail={message.id} variant="inline" label="This attachment"><ChatAttachments ids={message.attachment_ids} room={room} media={message.attachment_media} /></PanelErrorBoundary>
          <BuddyStatus status={message.buddy_status} />
          {alert && message.gainers_news && (
            <PanelErrorBoundary name="Gainers alert news" detail={message.id} variant="inline" label="This card"><GainersAlertNews news={message.gainers_news} alertAt={message.created_at} /></PanelErrorBoundary>
          )}
        </>
      )}
      {(message.send_queued || message.send_retrying) && !message.send_error && (
        <div className={styles.sendFailed} data-send-waiting>
          <p className={styles.sendWaiting} role="status">
            {message.send_retrying
              ? "Sending..."
              : (message.send_wait_note ?? <SendWaitText />)}
          </p>
          <button
            type="button"
            disabled={roomPaused || Boolean(message.send_retrying || message.send_queue_busy)}
            onClick={() => onRetrySend?.(original)}
          >
            Retry now
          </button>
          {/* Not while its send is on the way: it may still post. */}
          <button type="button" disabled={Boolean(message.send_retrying)} onClick={() => onDiscardSend?.(message.id)}>
            Delete
          </button>
        </div>
      )}
      {message.send_error && (
        <div className={styles.sendFailed}>
          <p role="alert">{message.send_error}</p>
          {/* A way to keep the text of a message that will not be sent again. */}
          {message.send_error_permanent && (
            <button type="button" onClick={() => void navigator.clipboard?.writeText(message.body).catch(() => {})}>
              Copy text
            </button>
          )}
          {message.send_error_auth ? (
            <button
              type="button"
              disabled={roomPaused}
              onClick={() => onRetrySend?.(original)}
            >
              Try again
            </button>
          ) : !message.send_error_permanent ? (
            <button type="button" disabled={roomPaused} onClick={() => onRetrySend?.(original)}>
              Retry
            </button>
          ) : null}
          <button type="button" onClick={() => onDiscardSend?.(message.id)}>
            Delete
          </button>
        </div>
      )}
      <div className={styles.messageFooter}>
        {canReply && !!replyCount && reply}
        {!message.pending && !message.deleted_at && (
          <MessageReactions
            active={reactionsActive}
            target={{ kind: "room", room, messageId: message.id }}
            disabled={roomPaused || !memberId}
            compact
            part={inGroup ? "chips" : "all"}
          />
        )}
      </div>
    </article>
  );
}
export default RoomMessageRow;
