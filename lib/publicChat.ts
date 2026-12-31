import type { ChatMembership } from './chatMemberships';
import type { ChatAttachmentMediaMap } from './chatAttachmentMedia';
import type { ChatAnswered } from './chatAnswered';
import type { GainersAlertNews } from './chatGainersAlertNews';
import type { ChatMessageAgent } from './chatAgents';
// Room names in Title Case (D-216); LB and SS stay abbreviations.
export const CHAT_ROOMS = [{ slug: "main", label: "LB" }, { slug: "social", label: "Social" }, { slug: "shortscout", label: "SS" }, { slug: "lb-announcements", label: "LB Announcements" }, { slug: "ss-announcements", label: "SS Announcements" }, { slug: "gainers", label: "Gainers" }, { slug: "lb-recordings", label: "LB Recordings" }, { slug: "ss-recordings", label: "SS Recordings" }, { slug: "club-recordings", label: "Booker Stock Club Recordings" }, { slug: "whats-new", label: "What's New?" }, { slug: "developers", label: "Developers" }, { slug: "lb-review", label: "LB Review" }, { slug: "runner-watch", label: "Runner Watch" }, { slug: "club", label: "Booker Stock Club" }, { slug: "webinars", label: "Webinars" }, { slug: "public-webinar", label: "Public Webinar" }, { slug: "rockwell", label: "Rockwell Webinar" }, { slug: "rockwell-announcements", label: "Rockwell Announcements" }, { slug: "ic-chat", label: "IC Short Sellers Chat" }, { slug: "ic-webinar", label: "IC Short Sellers Webinar" }, { slug: "ic-announcements", label: "IC Short Sellers Announcements" }, { slug: "short-selling-news", label: "Short Selling News" }, { slug: "options-alerts", label: "The Options Guy Alerts" }, { slug: "sol-alerts", label: "SOL Alerts" }, { slug: "bsc-inner-circle", label: "BSC Inner Circle" }, { slug: "ai-insights", label: "AI Insights" }, { slug: "admins", label: "Admins" }, { slug: "mgmt", label: "Mgmt chat" }] as const;
export type ChatRoom = typeof CHAT_ROOMS[number]["slug"];
export function parseChatRoom(value: unknown): ChatRoom | null {
  if (value === undefined || value === null) return "main";
  return value === "main" || value === "social" || value === "shortscout" || value === "lb-announcements" || value === "ss-announcements" || value === "gainers" || value === "lb-recordings" || value === "ss-recordings" || value === "club-recordings" || value === "whats-new" || value === "developers" || value === "lb-review" || value === "runner-watch" || value === "club" || value === "webinars" || value === "public-webinar" || value === "rockwell" || value === "rockwell-announcements" || value === "ic-chat" || value === "ic-webinar" || value === "ic-announcements" || value === "short-selling-news" || value === "options-alerts" || value === "sol-alerts" || value === "bsc-inner-circle" || value === "ai-insights" || value === "admins" || value === "mgmt" ? value : null;
}

export type PublicChatMessage = {
  unread_seq?: number;
  memberships?: ChatMembership[];
  client_id?: string | null;
  buddy_status?: "pending" | "processing" | "failed" | "completed" | "cancelled" | null;
  deleted_at?: string | null;
  removed?: boolean;
  revision?: number;
  edited_at?: string | null;
  attachment_ids?: string[];
  /** MEDIA-SIZE: kinds and image sizes for attachment_ids (server reads only). */
  attachment_media?: ChatAttachmentMediaMap;
  id: string;
  room_slug?: ChatRoom;
  guest_id: string | null;
  member_id?: string | null;
  author_label: string;
  /** #410: the author's picture name (server reads only); left out when they have none. */
  author_avatar?: string;
  body: string;
  bot_slug?: string | null;
  /** #450: an agent's post (member_id is its owner): shown with an Agent badge and "run by". */
  agent?: ChatMessageAgent;
  reply_to_id?: string | null;
  /** #301: the reply this reply answered (reply_to_id is always the original message). */
  answered_id?: string | null;
  /** #301: who wrote answered_id, added by the thread read. */
  answered?: ChatAnswered;
  /** #436: Gainers alerts only: the press release headline posted under it (server reads only). */
  gainers_news?: GainersAlertNews;
  created_at: string;
  pending?: boolean;
  // Client-only: the retry-safe id of a pending send, and why it failed.
  send_client_id?: string;
  send_error?: string;
  /** Client-only: permanent non-401 send error (no retry button, only Delete). */
  send_error_permanent?: boolean;
  /** Client-only: signed-out (401) send error (offers "Try again" after signing back in). */
  send_error_auth?: boolean;
  /** Client-only: typed offline; waiting on this device to send when the connection returns. */
  send_queued?: boolean;
  /** Client-only: queued message whose send attempt is currently in flight. */
  send_retrying?: boolean;
  /** Client-only: another queued message in this room is currently in flight. */
  send_queue_busy?: boolean;
  /** Client-only: why a waiting message waits, when it is not the connection (a paused room). */
  send_wait_note?: string;
};

export type PublicChatRoomState = {
  isOpen: boolean;
  pausedAt: string | null;
  notice: string | null;
  updatedAt: string;
};

const RESERVED_CHAT_NAMES = new Set([
  "buddy",
  "longboard",
  "longboard admin",
  "longboard bot",
  "rob booker chat",
  "rob booker admin",
  "rob booker bot",
  "booker chat updates",
  "live video",
  "request updates",
]);

export function isReservedChatName(name: string) {
  return RESERVED_CHAT_NAMES.has(name.normalize("NFKC").replace(/\s+/g, " ").trim().toLocaleLowerCase("en-US"));
}

export type PublicChatReaction = {
  message_id: string;
  guest_id: string;
  active: boolean;
  created_at: string;
  updated_at: string;
};

// D-366: one link finder for every chat surface (room, replies, DMs, composer previews).
export { tokenizeChatMessage, tradingViewSnapshotFromText } from "./boardroomChatLinks";
export type { ChatMessagePart, TradingViewSnapshot } from "./boardroomChatLinks";

export function mergeMessage(list: PublicChatMessage[], incoming: PublicChatMessage) {
  const previous=list.find(message=>message.id===incoming.id);
  if(previous&&(previous.revision??0)>(incoming.revision??0))return list;
  // #488: the saved copy of a pending send replaces it (matched by client id), so it never shows twice.
  const withoutExisting = list.filter(
    (message) =>
      message.id !== incoming.id &&
      !(incoming.client_id && !incoming.pending && message.pending && message.send_client_id === incoming.client_id),
  );
  // #436: a realtime row never carries the Gainers headline (only history reads attach it): keep it.
  const news = previous?.gainers_news && !incoming.gainers_news && (previous.revision ?? 0) === (incoming.revision ?? 0) ? { ...incoming, gainers_news: previous.gainers_news } : incoming;
  // #450: who posted a message never changes: a row without its agent keeps the one on screen.
  const kept = previous?.agent && !news.agent ? { ...news, agent: previous.agent, author_label: previous.agent.name } : news;
  return [...withoutExisting, kept]
    .sort((left, right) => new Date(left.created_at).getTime() - new Date(right.created_at).getTime())
    // The newest page holds 80; #473: a window grown by Earlier/Newer messages keeps its size.
    .slice(-Math.max(80, list.length));
}

export function mergeReaction(list: PublicChatReaction[], incoming: PublicChatReaction) {
  return [
    ...list.filter((reaction) => reaction.message_id !== incoming.message_id || reaction.guest_id !== incoming.guest_id),
    incoming,
  ].slice(-500);
}

export function reactionSummary(reactions: PublicChatReaction[], messageId: string, guestId: string) {
  const active = reactions.filter((reaction) => reaction.message_id === messageId && reaction.active);
  return {
    count: active.length,
    reacted: active.some((reaction) => reaction.guest_id === guestId),
  };
}

export function countChatters(presenceState: Record<string, unknown[]>) {
  return Object.keys(presenceState).length;
}

// Replies belong only in their conversation, including bot and realtime replies.
export function mergeRoomMessage(list:PublicChatMessage[],incoming:PublicChatMessage){
 if(incoming.reply_to_id)return list.filter(message=>message.id!==incoming.id);
 return mergeMessage(list.filter(message=>!message.reply_to_id),incoming);
}

// What's New (#302) reuses the announcement rules: admins post, everyone reacts.
// #541: "rockwell-announcements" is the Rockwell Team's announcement room (admins post, members read and react).
// #550: "ic-announcements" is IC Short Sellers' announcement room (admins post); "short-selling-news" is read-only for members (admins & listed bots post).
// #567: "options-alerts" is The Options Guy Alerts (Telegram feed bot and browser-signed-in admins post, members read and react).
export function isAnnouncementRoom(room:ChatRoom){return room === "lb-announcements" || room === "ss-announcements" || room === "rockwell-announcements" || room === "ic-announcements" || room === "short-selling-news" || room === "options-alerts" || room === "sol-alerts" || isRecordingRoom(room) || isWhatsNewRoom(room);}

/** #334: the private admins room has no summaries of any kind. Search and embeddings are separate.
 * #482: nor AI Insights, which is itself a summary of SS. Nor the private Mgmt chat room (which also
 * has no search and no embeddings). */
export function roomHasSummaries(room: ChatRoom) { return room !== "admins" && room !== "ai-insights" && room !== "mgmt"; }

/** #537: "club-recordings" holds the recordings of all-member webinars (Recordings > Booker Stock Club). */
export function isRecordingRoom(room: ChatRoom) { return room === "lb-recordings" || room === "ss-recordings" || room === "club-recordings"; }

/**
 * #541/#550: rooms where a YouTube, Loom or StreamYard link in a post gets a player card: the
 * recordings rooms, Rockwell's announcement room, and IC Short Sellers' announcement room.
 */
export function roomPlaysRecordings(room: ChatRoom) { return isRecordingRoom(room) || room === "rockwell-announcements" || room === "ic-announcements"; }

/**
 * #541/#550/#567: rooms a member who cannot open them never sees, not even as a locked row in the sidebar:
 * the private Admins room (#332), the private Mgmt chat room, the two Rockwell rooms, the four IC Short Sellers rooms, The Options Guy Alerts, and BSC Inner Circle.
 */
export function roomHiddenWhenLocked(room: ChatRoom) { return room === "admins" || room === "mgmt" || room === "rockwell" || room === "rockwell-announcements" || room === "ic-chat" || room === "ic-webinar" || room === "ic-announcements" || room === "short-selling-news" || room === "options-alerts" || room === "sol-alerts" || room === "bsc-inner-circle"; }

/** #302: Longboard update notes. Admin posts and automatic notes only; no replies, no alerts. */
export function isWhatsNewRoom(room: ChatRoom) { return room === "whats-new"; }

/** Rooms where nobody replies or starts a conversation under a message. */
export function roomRepliesOff(room: ChatRoom) { return isRecordingRoom(room) || isWhatsNewRoom(room) || room === "gainers" || room === "short-selling-news" || room === "options-alerts" || room === "sol-alerts"; }

/**
 * #457: replies under this message are off. Booker Stock Club takes replies under an admin's post
 * (only admins write them, as in the announcement rooms), never under a bot's post: the stock-pick
 * cards and Longboard Bot. The database guard (enforce_chat_club_post) has the same rule.
 */
export function messageRepliesOff(room: ChatRoom, message: { bot_slug?: string | null }) {
  return roomRepliesOff(room) || (room === "club" && !!message.bot_slug);
}

/** D-304: What's New?'s description, shown under the room title in place of "Admin posts only"
 * (exact wording from the ticket). */
export const WHATS_NEW_DESCRIPTION = "Chat Improvements… Real time updates as they go live.";
export const WHATS_NEW_AUTHOR = "Booker Chat Updates";
export const REQUEST_UPDATES_BOT = "request-updates";
export const REQUEST_UPDATES_AUTHOR = "Request Updates";
