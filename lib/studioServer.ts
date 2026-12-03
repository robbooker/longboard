// Server-only helpers for the browser Studio (Stage 2): access guard and LiveKit token minting.
// Never log tokens, API keys, or secrets.
import { randomBytes } from "node:crypto";
import { AccessToken, type VideoGrant } from "livekit-server-sdk";
import { allowedChatRooms, canAccessChatRoom } from "./chatAccess";
import type { ChatAuthResult } from "./chatAuth";
import { isChatOwner } from "./chatOwner";
import type { StageVideoConfig } from "./chatStageVideo";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import {
  STUDIO_HOST_IDENTITY,
  STUDIO_TOKEN_TTL_SECONDS,
  isStudioRoom,
  studioVideoRoom,
  studioWatchIdentity,
  type StudioRole,
} from "./studio";

/**
 * Single decision point for who may open or connect to the Studio watch page (/chat/studio/watch).
 * Today this returns true ONLY for the chat owner (with room access when a room is given),
 * so opening the watch page to room members later is a one-place change here.
 */
export function studioWatchAllowed(
  auth: ChatAuthResult,
  room?: ChatRoom | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!auth.ok) return false;
  if (!isChatOwner(auth, env)) return false;
  if (room !== undefined && room !== null) {
    if (!isStudioRoom(room)) return false;
    if (!canAccessChatRoom(auth.access, room)) return false;
  }
  return true;
}

/** Stage rooms this signed-in account can open in Studio, in CHAT_ROOMS order. */
export function studioAccessibleRooms(auth: Extract<ChatAuthResult, { ok: true }>): { slug: ChatRoom; label: string }[] {
  const allowed = new Set(allowedChatRooms(auth.access));
  return CHAT_ROOMS.filter((room) => isStudioRoom(room.slug) && allowed.has(room.slug)).map((room) => ({
    slug: room.slug,
    label: room.label,
  }));
}

/**
 * Exact LiveKit VideoGrant for a Studio room ("studio-<slug>"):
 * - host: tied to that room; can publish media & data, subscribe, and update its own attributes/metadata.
 * - watch: tied to that room; can ONLY subscribe; can NEVER publish media, data, or metadata/attributes.
 */
export function studioGrant(room: ChatRoom, role: StudioRole): VideoGrant {
  const videoRoom = studioVideoRoom(room);
  if (role === "host") {
    return {
      room: videoRoom,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: true,
    };
  }
  return {
    room: videoRoom,
    roomJoin: true,
    canPublish: false,
    canSubscribe: true,
    canPublishData: false,
    canUpdateOwnMetadata: false,
  };
}

export async function mintStudioToken(
  config: StageVideoConfig,
  room: ChatRoom,
  role: StudioRole,
  options?: { name?: string; memberId?: string },
): Promise<{ token: string; identity: string }> {
  let identity: string;
  if (role === "host") {
    identity = STUDIO_HOST_IDENTITY;
  } else {
    const memberId = options?.memberId?.trim();
    if (!memberId) {
      throw new Error("Studio watch token requires memberId");
    }
    identity = studioWatchIdentity(memberId, randomBytes(2).toString("hex"));
  }
  const displayName = options?.name?.trim() || (role === "host" ? "Host" : "Viewer");
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity,
    name: displayName,
    ttl: STUDIO_TOKEN_TTL_SECONDS,
  });
  token.addGrant(studioGrant(room, role));
  return { token: await token.toJwt(), identity };
}
