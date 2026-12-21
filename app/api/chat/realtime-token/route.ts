import { createHttpClient } from "@ably/pubsub-server";
import { NextRequest, NextResponse } from "next/server";
import { allowedChatRooms } from "@/lib/chatAccess";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { requireChatUser } from "@/lib/chatAuth";
import { chatAblyKey } from "@/lib/chatRealtimeChannels";
import { chatRealtimeAllowed, chatRealtimeRights } from "@/lib/chatRealtimeGrant";
import { chatTypingEnabled } from "@/lib/chatTyping";
import { chatTypingGrants } from "@/lib/chatTypingGrants";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/**
 * Signed locally: subscribe-only access to exactly the rooms this account may read, plus
 * typing channels (publish only where the member may post). The clientId is the member's
 * id, so Ably stamps every typing signal with the sender's real login.
 * The rights come from chatRealtimeRights, which the chat page also uses to check a stored
 * token before reusing it (#652).
 */
export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req);
  if (!auth.ok) return json({ error: auth.error }, auth.status);
  const key = chatAblyKey();
  if (!key || !chatRealtimeAllowed(auth)) return json({ error: "realtime_unavailable" }, 404);
  if (!allowedChatRooms(auth.access).length) return json({ error: "room_forbidden" }, 403);
  const admin = chatTypingEnabled(process.env.CHAT_TYPING) ? createChatAdminClient() : null;
  const grants = admin ? await chatTypingGrants(admin, auth.user.id) : { memberId: null, conversations: [] };
  const { clientId, capability } = chatRealtimeRights(auth, grants.memberId, grants.conversations);
  const tokenRequest = await createHttpClient({ key }).auth.createTokenRequest({
    clientId,
    capability,
    ttl: 60 * 60 * 1000,
  });
  return json(tokenRequest);
}
