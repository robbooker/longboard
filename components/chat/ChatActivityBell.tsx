"use client";
import { chatPreviewText } from "@/lib/chatTextStyle";
import { useEffect, useRef, useState } from "react";
import Image from "next/image";
import { isAnnouncementRoom, isRecordingRoom, type ChatRoom } from "@/lib/publicChat";
import { STAGE_NOTICE_AUTHOR, isStageNoticeStoredAuthor, stageLiveLine, stageLiveNotice } from "@/lib/chatStageNotice";
import { stageOpensInPlace, stageWatchClick, stageWatchLink } from "@/lib/chatStageWindow";
import type { ChatActivity, ChatReactionNotification } from "@/lib/chatActivity";
import { TOAST_EXAMPLE_EVENT, resolveToastPreferences } from "@/lib/chatToasts";
import {
  holdUnreadNotifications,
  noHeldNotifications,
  orderedChatNotifications,
  unreadFirstNotifications,
} from "@/lib/chatNotificationOrder";
import { CHAT_REACTION_EMOJI, CHAT_REACTION_LABELS } from "@/lib/chatMessageReactions";
import { noteFeature } from "@/lib/chatUsage";
import styles from "./ChatActivityBell.module.css";
import { useOptionalSharedChatActivity } from "./ChatActivityContext";
import {
  FeatureNotificationList,
  FeatureUpdateBanner,
  useFeatureNotifications,
  type FeatureInbox,
} from "./FeatureNotifications";
// Alert labels in Title Case, like the room names (D-216).
const labels = {
  main: "LB",
  social: "Social",
  shortscout: "SS",
  "lb-announcements": "LB Announcements",
  "ss-announcements": "SS Announcements",
  gainers: "Gainers",
  "lb-recordings": "LB Recordings",
  "ss-recordings": "SS Recordings",
  "club-recordings": "Booker Stock Club Recordings",
  "whats-new": "What's New?",
  developers: "Developers",
  "lb-review": "LB Review",
  "runner-watch": "Runner Watch",
  club: "Booker Stock Club",
  webinars: "Webinars",
  "public-webinar": "Public Webinar",
  rockwell: "Rockwell Webinar",
  "rockwell-announcements": "Rockwell Announcements",
  "ic-chat": "IC Short Sellers Chat",
  "ic-webinar": "IC Short Sellers Webinar",
  "bsc-inner-circle": "BSC Inner Circle",
  "ic-announcements": "IC Short Sellers Announcements",
  "short-selling-news": "Short Selling News",
  "sol-alerts": "SOL Alerts",
  "options-alerts": "The Options Guy Alerts",
  "ai-insights": "AI Insights",
  admins: "Admins",
  mgmt: "Mgmt chat",
};
function ReactionIcon({ notification: n }: { notification: ChatReactionNotification }) {
  return (
    <span className={styles.reactionIcon} aria-hidden="true">
      {n.emoji === "rob" ? (
        <Image src="/chat/reactions/rob.png" alt="" width={22} height={22} sizes="22px" />
      ) : CHAT_REACTION_EMOJI[n.emoji] ? (
        CHAT_REACTION_EMOJI[n.emoji]
      ) : n.kind === "dm" ? (
        "👍"
      ) : n.room === "shortscout" || n.room.startsWith("ss-") ? (
        "🍋"
      ) : (
        "🌴"
      )}
    </span>
  );
}
type BellProps = {
  data: ChatActivity;
  error: string;
  read: (body: Record<string, unknown>) => Promise<void>;
};
/** Shared navigation actions used by both the activity bell and in-app toasts. */
export function openChatMentionTarget(room: ChatRoom, messageId: string) {
  window.location.href = `/chat?room=${room}#chat-message-${messageId}`;
}
export function openChatStageTarget(room: ChatRoom, messageId: string) {
  window.location.href = `/chat?room=${room}&stage=1#chat-message-${messageId}`;
}
/** A Stock Club alert's pop-up: the alert in the Stock Club room (the room alone when its message is not known). */
export function openChatClubAlertTarget(messageId: string | null) {
  window.location.href = messageId ? `/chat?room=club#chat-message-${messageId}` : "/chat?room=club";
}
export function openChatDmTarget(conversationId: string) {
  window.dispatchEvent(new CustomEvent("chat-open-dm", { detail: conversationId }));
}
/** One bell for chat activity; Features members also get their Product updates here (UI-MENUS). */
export default function ChatActivityBell({
  productUpdates = false,
  canAccessSuperstar = false,
  ...props
}: BellProps & { productUpdates?: boolean; canAccessSuperstar?: boolean }) {
  return productUpdates ? (
    <BellWithProductUpdates {...props} canAccessSuperstar={canAccessSuperstar} />
  ) : (
    <Bell {...props} canAccessSuperstar={canAccessSuperstar} />
  );
}
function BellWithProductUpdates(props: BellProps & { canAccessSuperstar?: boolean }) {
  // Same single feature-inbox load/watch the separate Features bell used; no extra requests.
  const inbox = useFeatureNotifications();
  return (
    <>
      <Bell {...props} inbox={inbox} />
      <FeatureUpdateBanner inbox={inbox} />
    </>
  );
}
// #294: the counts are filters for the list below them; "All" again each time the bell opens.
type Filter = "all" | "mention" | "dm" | "reaction";
function Bell({
  data,
  error,
  read,
  inbox,
  canAccessSuperstar = false,
}: BellProps & { inbox?: FeatureInbox; canAccessSuperstar?: boolean }) {
  const [open, setOpen] = useState(false),
    [busy, setBusy] = useState(false),
    [failure, setFailure] = useState(""),
    [updatesOpen, setUpdatesOpen] = useState(false),
    [filter, setFilter] = useState<Filter>("all");
  const root = useRef<HTMLDivElement>(null),
    button = useRef<HTMLButtonElement>(null);
  // D-212: the closed bell reads only its numbers; while open it asks for the lists too.
  const wantLists = useOptionalSharedChatActivity()?.wantLists;
  useEffect(() => {
    if (!open) return;
    noteFeature("activity-bell");
    if (!wantLists) return;
    wantLists(true);
    return () => wantLists(false);
  }, [open, wantLists]);
  const reactionCount = data.reactionCount ?? 0;
  // D-327: unread first. Rows unread while the panel is open stay up top until it closes, so
  // reading one never makes the list jump; the next open puts it back among the read rows.
  const ordered = orderedChatNotifications(data);
  const [held, setHeld] = useState(noHeldNotifications);
  const holding = open ? holdUnreadNotifications(ordered, held) : noHeldNotifications;
  if (holding !== held) setHeld(holding);
  const items = unreadFirstNotifications(ordered, holding).filter(
    (item) => filter === "all" || item.kind === filter,
  );
  const updates = inbox?.unread ?? 0;
  const total = data.mentionCount + data.dmCount + reactionCount + updates;
  const toastPreferences = resolveToastPreferences(data.toastPreferences);
  // The server sends the Stock Club choice only to accounts that can open the Stock Club room.
  const canSeeClubAlerts = typeof data.toastPreferences?.club === "boolean";
  // The example needs the pop-ups' own place on the page; views without one (Quad, Six, a pop-out) have no button.
  const [toastHost, setToastHost] = useState(false);
  useEffect(() => {
    if (open) setToastHost(!!document.querySelector("[data-chat-toasts]"));
  }, [open]);
  useEffect(() => {
    if (!open) return;
    const outside = (e: PointerEvent) => {
      if (!root.current?.contains(e.target as Node)) setOpen(false);
    };
    const escape = (e: KeyboardEvent) => {
      if (e.key === "Escape") {
        setOpen(false);
        button.current?.focus();
      }
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  async function act(body: Record<string, unknown>, after?: () => void) {
    setBusy(true);
    setFailure("");
    try {
      await read(body);
      after?.();
    } catch (e) {
      setFailure(e instanceof Error ? e.message : "Could not mark read.");
    } finally {
      setBusy(false);
    }
  }
  function revisit(isRead: boolean, body: Record<string, unknown>, open: () => void) {
    if (isRead) open();
    else void act(body, open);
  }
  return (
    <div className={styles.root} ref={root}>
      <button
        ref={button}
        type="button"
        data-tour="bell"
        className={styles.bell}
        aria-label={`Chat notifications, ${data.mentionCount} room alerts, ${data.dmCount} unread DMs, ${reactionCount} reactions${inbox ? `, ${updates} product updates` : ""}`}
        aria-expanded={open}
        onClick={() => {
          // Product updates start expanded only when something in them is new.
          if (!open) {
            setUpdatesOpen(updates > 0);
            setFilter("all");
            // #498: the closed bell checks Product updates once a minute; opening it checks now.
            inbox?.check();
          }
          setOpen(!open);
        }}
      >
        <svg
          width="18"
          height="18"
          viewBox="0 0 24 24"
          fill="none"
          stroke="currentColor"
          strokeWidth="1.7"
          aria-hidden="true"
        >
          <path d="M18 8a6 6 0 0 0-12 0c0 7-3 7-3 9h18c0-2-3-2-3-9M10 21h4" />
        </svg>
        {total > 0 && (
          <span className={styles.badge} data-important={!!inbox?.important}>
            {total > 99 ? "99+" : total}
          </span>
        )}
      </button>
      {open && (
        <section className={styles.panel} aria-label="Chat notifications">
          <header>
            <strong>Chat notifications</strong>
            <button
              aria-label="Close chat notifications"
              onClick={() => {
                setOpen(false);
                button.current?.focus();
              }}
            >
              ×
            </button>
          </header>
          {inbox && (
            <details
              className={styles.updates}
              open={updatesOpen}
              onToggle={(event) => setUpdatesOpen(event.currentTarget.open)}
            >
              <summary>
                <span>Product updates</span>
                {updates > 0 && (
                  <span className={styles.badge} data-important={inbox.important}>
                    {updates > 99 ? "99+" : updates}
                  </span>
                )}
              </summary>
              <section aria-label="Product updates">
                <FeatureNotificationList inbox={inbox} devBoard onNavigate={() => setOpen(false)} />
              </section>
            </details>
          )}
          <div className={styles.filters} role="group" aria-label="Show">
            {(
              [
                ["all", "All", data.mentionCount + data.dmCount + reactionCount],
                ["mention", "Room alerts", data.mentionCount],
                ["dm", "Unread DMs", data.dmCount],
                ["reaction", "Reactions", reactionCount],
              ] as const
            ).map(([value, label, count]) => (
              <button
                key={value}
                type="button"
                aria-pressed={filter === value}
                aria-label={`${label}, ${count}`}
                onClick={() => setFilter(value)}
              >
                {label} <span className={styles.count}>{count > 99 ? "99+" : count}</span>
              </button>
            ))}
          </div>
          {(error || failure) && <p role="alert">{failure || error}</p>}
          <button
            disabled={busy || !total}
            onClick={() =>
              void act({
                kind: "all",
                mentionThrough: data.mentionThrough,
                dmThrough: data.dmThrough,
                reactionThrough: data.reactionThrough ?? 0,
              })
            }
          >
            Mark all as read
          </button>
          <label className={styles.preferences}>
            <input
              type="checkbox"
              checked={data.replyNotifications !== false}
              disabled={busy}
              onChange={(e) => void act({ kind: "preferences", replies: e.target.checked })}
            />{" "}
            Reply alerts in this inbox
          </label>
          <p>
            Notify me when someone replies to a conversation I started or joined. This setting affects future
            alerts; existing alerts stay in your inbox.
          </p>
          <fieldset className={styles.toastPreferences}>
            <legend>Pop-up alerts</legend>
            <label className={styles.preferences}>
              <input
                type="checkbox"
                checked={toastPreferences.mentions}
                disabled={busy}
                onChange={(e) => void act({ kind: "toastPreferences", mentions: e.target.checked })}
              />{" "}
              Mentions and DMs from other rooms
            </label>
            <label className={styles.preferences}>
              <input
                type="checkbox"
                checked={toastPreferences.webinar}
                disabled={busy}
                onChange={(e) => void act({ kind: "toastPreferences", webinar: e.target.checked })}
              />{" "}
              A webinar going live
            </label>
            {canAccessSuperstar && (
              <label className={styles.preferences}>
                <input
                  type="checkbox"
                  checked={toastPreferences.superstar}
                  disabled={busy}
                  onChange={(e) => void act({ kind: "toastPreferences", superstar: e.target.checked })}
                />{" "}
                Superstar Shorts (a stock alert at 200% or more)
              </label>
            )}
            {canSeeClubAlerts && (
              <label className={styles.preferences}>
                <input
                  type="checkbox"
                  checked={toastPreferences.club}
                  disabled={busy}
                  onChange={(e) => void act({ kind: "toastPreferences", club: e.target.checked })}
                />{" "}
                Booker Stock Club alerts
              </label>
            )}
            <p>Small pop-ups inside the app while it is open.</p>
            {/* A sample on this device only: nothing is sent to the server or to anyone else. */}
            {toastHost && (
              <button
                type="button"
                className={styles.example}
                data-toast-example=""
                onClick={() => window.dispatchEvent(new Event(TOAST_EXAMPLE_EVENT))}
              >
                Show me an example
              </button>
            )}
          </fieldset>
          {items.map((item) => {
            if (item.kind === "mention") {
              const n = item.value;
              // #503: a room's "live now" notice: it opens the stage link (the stage while the room is live).
              const live = isStageNoticeStoredAuthor(n.author) && n.category !== "reply" ? stageLiveNotice(n.preview) : null;
              const entry = (
                <>
                  <strong>
                    {labels[n.room]} –{" "}
                    {live
                      ? STAGE_NOTICE_AUTHOR
                      : `${n.author} – ${
                          n.category === "reply"
                            ? "replied"
                            : isRecordingRoom(n.room)
                              ? "posted a recording"
                              : isAnnouncementRoom(n.room)
                                ? "posted an announcement"
                                : "mentioned you"
                        }`}
                  </strong>
                  <span className={styles.preview}>
                    {live ? `${stageLiveLine(live.roomName)} ${live.label}` : chatPreviewText(n.preview || "") || "Shared an attachment"}
                  </span>
                  {n.category === "reply" && (
                    <span className={styles.context}>
                      Reply to: {chatPreviewText(n.parentPreview || "", 96) || "An attachment or deleted message"}
                    </span>
                  )}
                </>
              );
              return (
                <article key={item.key} data-unread={!n.read} data-stage-notice-alert={live ? n.room : undefined}>
                  {live ? (
                    // #505: a real link that opens the stage in a tab of its own; this page stays as it is.
                    // #509: on a phone (held either way up) it opens the viewing room in this tab instead.
                    <a
                      {...stageWatchLink(n.room)}
                      className={styles.open}
                      onClick={(event) => {
                        const mark = { kind: "mention", id: n.id, mentionThrough: n.seq };
                        if (stageOpensInPlace()) {
                          event.preventDefault();
                          if (!busy)
                            revisit(n.read === true, mark, () => {
                              openChatStageTarget(n.room, n.messageId);
                            });
                          return;
                        }
                        stageWatchClick(event, n.room);
                        if (!n.read && !busy) void act(mark);
                      }}
                    >
                      {entry}
                    </a>
                  ) : (
                    <button
                      className={styles.open}
                      disabled={busy}
                      onClick={() =>
                        revisit(n.read === true, { kind: "mention", id: n.id, mentionThrough: n.seq }, () => {
                          openChatMentionTarget(n.room, n.messageId);
                        })
                      }
                    >
                      {entry}
                    </button>
                  )}
                  {n.read ? (
                    <span className={styles.read}>Read</span>
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() => void act({ kind: "mention", id: n.id, mentionThrough: n.seq })}
                    >
                      Mark as read
                    </button>
                  )}
                </article>
              );
            }
            if (item.kind === "dm") {
              const dm = item.value;
              return (
                <article key={item.key} data-unread={dm.unread > 0}>
                  <button
                    className={styles.open}
                    disabled={busy}
                    onClick={() =>
                      revisit(dm.unread === 0, { kind: "dm", id: dm.id, dmThrough: dm.throughSeq }, () => {
                        setOpen(false);
                        openChatDmTarget(dm.id);
                      })
                    }
                  >
                    <strong>
                      DM – {dm.name} – {dm.pending ? "sent a request" : "sent a message"}{" "}
                      {dm.unread > 0 && <span className={styles.badge}>{dm.unread}</span>}
                    </strong>
                    <span className={styles.preview}>{chatPreviewText(dm.preview || "") || "Open conversation"}</span>
                  </button>
                  {dm.unread === 0 ? (
                    <span className={styles.read}>Read</span>
                  ) : (
                    <button
                      disabled={busy}
                      onClick={() => void act({ kind: "dm", id: dm.id, dmThrough: dm.throughSeq })}
                    >
                      Mark as read
                    </button>
                  )}
                </article>
              );
            }
            const n = item.value;
            return (
              <article key={item.key} data-unread={!n.read}>
                <button
                  className={styles.open}
                  disabled={busy}
                  onClick={() =>
                    revisit(n.read === true, { kind: "reaction", id: n.id, reactionThrough: n.seq }, () => {
                      if (n.kind === "room")
                        openChatMentionTarget(n.room, n.messageId);
                      else {
                        setOpen(false);
                        openChatDmTarget(n.conversationId);
                      }
                    })
                  }
                >
                  <strong>
                    {n.kind === "room" ? labels[n.room] : "DM"} – {n.author} – reacted{" "}
                    <ReactionIcon notification={n} />
                    <span className={styles.reactionLabel}>{CHAT_REACTION_LABELS[n.emoji]}</span>
                  </strong>
                  <span className={styles.preview}>{chatPreviewText(n.preview || "") || "Shared an attachment"}</span>
                  <span className={styles.context}>Reaction to your message</span>
                </button>
                {n.read ? (
                  <span className={styles.read}>Read</span>
                ) : (
                  <button
                    disabled={busy}
                    onClick={() => void act({ kind: "reaction", id: n.id, reactionThrough: n.seq })}
                  >
                    Mark as read
                  </button>
                )}
              </article>
            );
          })}
          {(filter === "all" || filter === "mention") && !data.mentions.length && (
            <p>{data.mentionCount ? "Older room alerts are not shown here." : "No recent room alerts."}</p>
          )}
          {(filter === "all" || filter === "dm") && !data.dms.length && (
            <p>{data.dmCount ? "Older direct messages are not shown here." : "No recent direct messages."}</p>
          )}
          {(filter === "all" || filter === "reaction") && !(data.reactions ?? []).length && (
            <p>
              {reactionCount ? "Older reaction alerts are not shown here." : "No recent reaction alerts."}
            </p>
          )}
        </section>
      )}
    </div>
  );
}
