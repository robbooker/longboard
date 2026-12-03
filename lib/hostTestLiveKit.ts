// Server-only LiveKit token minting for the private owner-only Host Test page (Stage 1).
// Never log tokens, API keys, or secrets.
import { randomBytes } from "node:crypto";
import { AccessToken, type VideoGrant } from "livekit-server-sdk";
import type { StageVideoConfig } from "./chatStageVideo";
import {
  HOST_TEST_ROOM,
  HOST_TEST_SEND_IDENTITY,
  HOST_TEST_TOKEN_TTL_SECONDS,
  hostTestWatchIdentity,
  type HostTestRole,
} from "./hostTest";

/**
 * LiveKit video grant for the isolated "hosttest" room.
 * - "send": can publish media & data and subscribe.
 * - "watch": can subscribe and publish data (for clock ping/pong), and can NEVER publish media.
 */
export function hostTestGrant(role: HostTestRole): VideoGrant {
  if (role === "send") {
    return {
      room: HOST_TEST_ROOM,
      roomJoin: true,
      canPublish: true,
      canSubscribe: true,
      canPublishData: true,
      canUpdateOwnMetadata: false,
    };
  }
  return {
    room: HOST_TEST_ROOM,
    roomJoin: true,
    canPublish: false,
    canSubscribe: true,
    canPublishData: true,
    canUpdateOwnMetadata: false,
  };
}

export async function mintHostTestToken(
  config: StageVideoConfig,
  role: HostTestRole,
): Promise<{ token: string; identity: string }> {
  const identity =
    role === "send"
      ? HOST_TEST_SEND_IDENTITY
      : hostTestWatchIdentity(randomBytes(4).toString("hex"));
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity,
    name: role === "send" ? "Host test (send)" : "Host test (watch)",
    ttl: HOST_TEST_TOKEN_TTL_SECONDS,
  });
  token.addGrant(hostTestGrant(role));
  return { token: await token.toJwt(), identity };
}
