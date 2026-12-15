import type { ChatAttachmentMediaMap } from "./chatAttachmentMedia";
import type { ChatMembership } from "./chatMemberships";
export type ChatMember = {
  id: string;
  display_name: string;
  accepts_requests: boolean;
  name_revision?: number;
  /** #410: the member's picture name; left out when they have none. */
  avatar_path?: string | null;
  /** #619: the member's own saved city and time zone (browser sessions only; never exposed to tokens or other members). */
  place_id?: string | null;
  place_name?: string | null;
  time_zone?: string | null;
  show_city?: boolean;
  /** #619: monotonic counter bumped by chat_member_set_location so stale caches cannot undo a save. */
  profile_revision?: number;
};
export type DirectConversation = {
  system?: boolean;
  latestIncomingSeq?: number;
  id: string;
  status: "pending" | "accepted" | "declined";
  incoming: boolean;
  otherId: string;
  otherName: string;
  /** #410: the other member's picture name, when they have one. */
  otherAvatar?: string;
  /** True when the other participant is a bot account (read-only conversation for the member). */
  otherBot?: boolean;
  blockedByMe: boolean;
  unavailable: boolean;
  lastBody: string | null;
  updatedAt: string;
  unread: number;
};
export type DirectMessage = {
  memberships?: ChatMembership[];
  client_id?: string;
  id: string;
  seq: number;
  sender_id: string;
  body: string;
  created_at: string;
  edited_at?: string | null;
  deleted_at?: string | null;
  attachment_ids?: string[];
  /** MEDIA-SIZE: kinds and image sizes for attachment_ids (server reads only). */
  attachment_media?: ChatAttachmentMediaMap;
  revision?: number;
};
/** The inbox route's answer for a database error it does not recognise (it may well pass). */
export const DM_UNRECOGNISED_ERROR = "Could not update your inbox. Please try again.";
export const DM_ERRORS: Record<string, string> = {
  message_not_found: "This message is not available or is not yours.",
  message_deleted: "This message was already deleted.",
  message_changed: "This message changed in another window. Close this editor and try again.",
  member_required: "Sign in and choose your member chat name first.",
  conversation_not_found: "This conversation is not available.",
  invalid_recipient: "Choose another member to message.",
  conversation_unavailable: "Messaging is unavailable for this conversation.",
  request_not_pending: "This request has already been handled.",
  request_not_accepted: "Wait for the recipient to accept your request before sending more messages.",
  requests_unavailable: "This member is not accepting message requests.",
  rate_limited: "Please pause before sending more messages.",
  request_rate_limited: "You can start up to 10 new requests per day. Please try again tomorrow.",
  invalid_message: "Write a message up to 10,000 characters, or attach a file.",
  attachment_not_ready: "A file is not ready to send. Remove it and upload it again.",
  attachment_wrong_conversation: "This file belongs to another conversation. Upload it here instead.",
  invalid_attachments: "Attach up to three different files.",
  invalid_report: "Add a reason for your report (up to 1,000 characters).",
  bot_dm_read_only: "Booker Bot sends updates here and can't read replies. To ask it something, use the ? button.",
};
export function canReply(conversation: DirectConversation) {
  return (
    !conversation.system &&
    !conversation.otherBot &&
    conversation.status === "accepted" &&
    !conversation.unavailable
  );
}
