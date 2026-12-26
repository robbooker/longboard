import { createHttpClient } from "@ably/pubsub-server";
import { NextRequest, NextResponse } from "next/server";
import { allowedChatRooms } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chatAblyKey } from "@/lib/chatRealtimeChannels";
import { chatRealtimeAllowed, chatRealtimeRights } from "@/lib/chatRealtimeGrant";
import { chatTypingEnabled } from "@/lib/chatTyping";
import { chatTypingGrants } from "@/lib/chatTypingGrants";
import { CHAT_UUID, findChatMember } from "@/lib/chatMembers";
import { chatDmLiveEnabled } from "@/lib/chatRealtimeDm";
import { CHAT_REALTIME_API_TOKEN_TTL_MS, CHAT_REALTIME_TOKEN_TTL_MS } from "@/lib/chatRealtimeToken";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * The member this account signs in as, for its DM signal channel when the typing grants did not
 * already find it. Fails closed: a read error means no member, so no DM signal channel.
 */
async function signedInMemberId(admin: NonNullable<ReturnType<typeof createChatAdminClient>>, userId: string): Promise<string | null> {
  try {
    const member = await findChatMember(admin, userId);
    return member && CHAT_UUID.test(member.id) ? member.id : null;
  } catch {
    return null;
  }
}

/**
 * Signed locally: subscribe-only access to exactly the rooms this account may read, plus
 * typing channels (publish only where the member may post). The clientId is the member's
 * id, so Ably stamps every typing signal with the sender's real login.
 * Direct messages: subscribe-only access to the member's own DM signal channel and no other
 * (chatDmSignalMember in lib/chatRealtimeGrant.ts decides who gets one).
 * The rights come from chatRealtimeRights, which the chat page also uses to check a stored
 * token before reusing it (#652).
 * The token is short-lived (CHAT_REALTIME_TOKEN_TTL_MS): an open window comes back here for the
 * next one, and gets only what the account may read then.
 */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const key = chatAblyKey();
  if (!key || !chatRealtimeAllowed(auth)) return json({ error: "realtime_unavailable" }, 404);
  if (!allowedChatRooms(auth.access).length) return json({ error: "room_forbidden" }, 403);
  const typing = chatTypingEnabled(process.env.CHAT_TYPING);
  const dmLive = chatDmLiveEnabled(process.env.CHAT_DM_LIVE);
  const admin = typing || dmLive ? createChatAdminClient() : null;
  const grants = admin && typing ? await chatTypingGrants(admin, auth.user.id) : { memberId: null, conversations: [] };
  // The member is derived from the verified sign-in only, never from anything the request sends.
  const dmMember = admin && dmLive ? (grants.memberId ?? (await signedInMemberId(admin, auth.user.id))) : null;
  const { clientId, capability } = chatRealtimeRights(auth, grants.memberId, grants.conversations, dmMember);
  const tokenRequest = await createHttpClient({ key }).auth.createTokenRequest({
    clientId,
    capability,
    ttl: auth.apiToken ? CHAT_REALTIME_API_TOKEN_TTL_MS : CHAT_REALTIME_TOKEN_TTL_MS,
  });
  return json(tokenRequest);
}
