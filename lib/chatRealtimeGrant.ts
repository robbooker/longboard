// Server code (the token route and chat pages); it only decides rights and never reads the key's secret.
import { allowedChatRooms, canUseDirectMessages, canWriteChatRoom } from "./chatAccess";
import type { ChatAuthResult } from "./chatAuth";
import { CHAT_UUID } from "./chatMembers";
import { chatAblyKey, chatRealtimeRollout } from "./chatRealtimeChannels";
import { chatDmLiveEnabled } from "./chatRealtimeDm";
import type { ChatRealtimeExpectation } from "./chatRealtimeToken";
import { chatRealtimeCapability, chatTypingClientId, chatTypingEnabled, type ChatCapability } from "./chatTyping";

type ChatAuthOk = Extract<ChatAuthResult, { ok: true }>;

/** Whether this account gets a realtime token at all (a key is set and the rollout includes them). */
export function chatRealtimeAllowed(auth: ChatAuthOk, env: Record<string, string | undefined> = process.env) {
  const rollout = chatRealtimeRollout(env.CHAT_ABLY_ROLLOUT);
  return !!chatAblyKey(env) && rollout !== "off" && (rollout === "all" || auth.access.admin);
}

/**
 * The one place a chat realtime token's clientId and rights are decided, so the token route and
 * the page's check of a stored token (#652) can never disagree. `memberId` is the member's id when
 * typing is on and the member is known; `conversations` the DMs that may signal typing.
 * `dmMemberId`: the member whose own DM signal channel the token may subscribe to (see
 * chatDmSignalMember for who gets one).
 */
export function chatRealtimeRights(
  auth: ChatAuthOk,
  memberId: string | null,
  conversations: readonly string[] = [],
  dmMemberId: string | null = null,
): { clientId: string; capability: ChatCapability } {
  const rooms = allowedChatRooms(auth.access);
  return {
    // A member id is public (it is on every message); the account id never leaves the server.
    clientId: memberId ? chatTypingClientId(memberId) : `chat:${auth.user.id}`,
    capability: chatRealtimeCapability({
      rooms,
      writableRooms: rooms.filter((room) => canWriteChatRoom(auth.access, room, auth)),
      conversations: canUseDirectMessages(auth.access) ? conversations : [],
      typing: !!memberId,
      dmSignalMember: chatDmSignalMember(auth, dmMemberId),
    }),
  };
}

/**
 * THE DM SIGNAL RULE. Whose DM signal channel a token carries: the signed-in member's own, and
 * only when this sign-in may use direct messages today. None for a bot account or an agent
 * (canUseDirectMessages refuses both), for a public-webinar-only guest, for any API token (a
 * script reads the inbox when it wants to; it gets no live DM signals), or with no member row.
 * Never another member's channel and never a pattern: the caller passes the member found for
 * this account's verified sign-in, and chatRealtimeCapability writes that one exact name.
 */
export function chatDmSignalMember(auth: ChatAuthOk, memberId: string | null | undefined): string | null {
  if (!memberId || !CHAT_UUID.test(memberId)) return null;
  if (!canUseDirectMessages(auth.access) || auth.apiToken || auth.agent) return null;
  return memberId;
}

/**
 * #652: what a token for this account would carry if the server signed one now (DM typing aside),
 * for the page's early script. Null when no token would be given. `memberId`: the page's member,
 * as chatTypingGrants finds it (the same lookup).
 */
export function chatRealtimeExpectation(
  auth: ChatAuthResult,
  memberId: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): ChatRealtimeExpectation | null {
  if (!auth.ok || !chatRealtimeAllowed(auth, env) || !allowedChatRooms(auth.access).length) return null;
  const typingMember = chatTypingEnabled(env.CHAT_TYPING) && memberId && CHAT_UUID.test(memberId) ? memberId : null;
  const dmMember = chatDmLiveEnabled(env.CHAT_DM_LIVE) && memberId ? memberId : null;
  return { account: auth.user.id, ...chatRealtimeRights(auth, typingMember, [], dmMember) };
}
/**
 * Whether this server publishes DM signals at all. Every batched read tells the window
 * (`dmLive`), so a window whose channel is still attached stops trusting it at its next read
 * when the switch goes off (CHAT_DM_LIVE=off) or realtime is taken away.
 */
export function chatDmSignalsPublishing(env: Record<string, string | undefined> = process.env): boolean {
  return chatDmLiveEnabled(env.CHAT_DM_LIVE) && !!chatAblyKey(env) && chatRealtimeRollout(env.CHAT_ABLY_ROLLOUT) !== "off";
}
