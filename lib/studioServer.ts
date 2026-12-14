// Server-only helpers for the browser Studio (Stage 2): switch, server live truth, access guard,
// seat selection, and host LiveKit token minting. Never log tokens, API keys, or secrets.
import { AccessToken, RoomServiceClient, type VideoGrant } from "livekit-server-sdk";
import { allowedChatRooms, canAccessChatRoom } from "./chatAccess";
import type { ChatAuthResult } from "./chatAuth";
import { isChatOwner } from "./chatOwner";
import { newerStageOnScreen, type StageOnScreen } from "./chatStageLive";
import {
  pickStageSeat,
  readStageOnScreen,
  roomMemory,
  stageOnScreenOfMetadata,
  stageVideoApiUrl,
  stageVideoConfig,
  type StageVideoApi,
  type StageVideoConfig,
} from "./chatStageVideo";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import {
  STUDIO_HOST_IDENTITY,
  STUDIO_TOKEN_TTL_SECONDS,
  isStudioRoom,
  parseStudioAttributes,
  studioVideoRoom,
  studioWatchIdentities,
  type StudioRole,
} from "./studio";

/** Comma-separated list of studio room slugs open to members, or "all". Unset = off everywhere. */
export const STUDIO_MEMBER_ROOMS_ENV = "CHAT_STUDIO_MEMBER_ROOMS";

export function studioMembersEnabled(
  room: unknown,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!isStudioRoom(room)) return false;
  const raw = env[STUDIO_MEMBER_ROOMS_ENV]?.trim();
  if (!raw) return false;
  if (raw.toLowerCase() === "all") return true;
  const allowed = raw
    .split(",")
    .map((slug) => slug.trim())
    .filter((slug) => isStudioRoom(slug));
  return allowed.includes(room);
}

export type StudioLiveState = { live: boolean; startedAt: number | null };
const STUDIO_NOT_LIVE: StudioLiveState = { live: false, startedAt: null };
const studioLiveMemory = roomMemory<StudioLiveState>(STUDIO_NOT_LIVE, (state) => !state.live);
const toldStudioLive = new Map<ChatRoom, boolean>();

const isNotFound = (error: unknown) => {
  const { code, status } = (error ?? {}) as { code?: unknown; status?: unknown };
  return code === "not_found" || status === 404;
};

/**
 * Strict server read for whether Studio is currently live in `studio-<slug>`.
 * Missing participant (404 / not_found) returns `{ live: false, startedAt: null }`.
 * Any other LiveKit error is RETHROWN so notice/end/sweep logic does nothing on a LiveKit blip.
 */
export async function readStudioLiveStrict(
  room: ChatRoom,
  options?: {
    config?: StageVideoConfig | null;
    client?: Pick<RoomServiceClient, "getParticipant">;
  },
): Promise<StudioLiveState> {
  if (!isStudioRoom(room)) return STUDIO_NOT_LIVE;
  const config = options?.config !== undefined ? options.config : stageVideoConfig();
  if (!config && !options?.client) return STUDIO_NOT_LIVE;
  const client =
    options?.client ?? new RoomServiceClient(stageVideoApiUrl(config!), config!.apiKey, config!.apiSecret);
  try {
    const participant = await client.getParticipant(studioVideoRoom(room), STUDIO_HOST_IDENTITY);
    const parsed = parseStudioAttributes(participant?.attributes);
    return { live: parsed.live, startedAt: parsed.startedAt };
  } catch (error) {
    if (isNotFound(error)) return STUDIO_NOT_LIVE;
    throw error;
  }
}

/**
 * Server truth for whether Studio is currently live in `studio-<slug>`, read from the
 * `studio-host` participant's LiveKit attributes (`live="1"`). Missing participant or any error
 * answers not live (use only for token gating, status flag, and redirects).
 * Remembered for 4 s (30 s for a settled not-live answer on a non-fresh read).
 */
export async function readStudioLive(
  room: ChatRoom,
  options?: {
    longMemory?: boolean;
    now?: number;
    config?: StageVideoConfig | null;
    client?: Pick<RoomServiceClient, "getParticipant">;
  },
): Promise<StudioLiveState> {
  if (!isStudioRoom(room)) return STUDIO_NOT_LIVE;
  const config = options?.config !== undefined ? options.config : stageVideoConfig();
  if (!config && !options?.client) return STUDIO_NOT_LIVE;
  return studioLiveMemory.shared(
    room,
    () => readStudioLiveStrict(room, { config, client: options?.client }),
    options?.now ?? Date.now(),
    options?.longMemory === true,
  );
}

/** Seeds the short Studio live memory with a freshly verified read (avoids an immediate repeat call). */
export function rememberStudioLive(room: ChatRoom, state: StudioLiveState, now = Date.now()): void {
  void studioLiveMemory.shared(room, async () => state, now, false);
}

/** Forget remembered Studio live state for one room, or all rooms + told states (for tests). */
export function forgetStudioLive(room?: ChatRoom): void {
  studioLiveMemory.forget(room);
  if (!room) {
    toldStudioLive.clear();
  }
}

/**
 * Null when `live` matches what this server last acted on for the room; otherwise records it and
 * returns the previous value (`before: null` if this server had not acted on the room yet).
 */
export function studioLiveNews(room: ChatRoom, live: boolean): { before: boolean | null } | null {
  const before = toldStudioLive.has(room) ? toldStudioLive.get(room)! : null;
  if (before === live) return null;
  toldStudioLive.set(room, live);
  return { before };
}

/**
 * Single decision point for who may open the Studio host page (/chat/studio?room=<slug>).
 * - Must be the chat owner's own signed-in browser (never another admin, member, bot, apiToken, or agent).
 * - With a room given: that room must be a Studio room the owner can access (matching app/chat/studio/page.tsx).
 * - With no room given: the owner must be able to access at least one Studio room.
 */
export function studioHostAllowed(
  auth: ChatAuthResult,
  room?: ChatRoom | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!auth.ok) return false;
  if (!isChatOwner(auth, env)) return false;
  if (room !== undefined && room !== null) {
    return isStudioRoom(room) && canAccessChatRoom(auth.access, room);
  }
  return CHAT_ROOMS.some((known) => isStudioRoom(known.slug) && canAccessChatRoom(auth.access, known.slug));
}

/**
 * Single decision point for who may open or connect to the Studio watch page (/chat/studio/watch).
 * - Must be signed in via browser (never apiToken, agent, or botRooms).
 * - Owner: any studio room they can access (or with no room given).
 * - Members: any studio room enabled by CHAT_STUDIO_MEMBER_ROOMS that they can access.
 */
export function studioWatchAllowed(
  auth: ChatAuthResult,
  room?: ChatRoom | null,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (!auth.ok) return false;
  if (auth.apiToken || auth.agent || auth.access.botRooms) return false;
  if (isChatOwner(auth, env)) {
    if (room !== undefined && room !== null) {
      if (!isStudioRoom(room)) return false;
      if (!canAccessChatRoom(auth.access, room)) return false;
    }
    return true;
  }
  if (room !== undefined && room !== null) {
    return isStudioRoom(room) && studioMembersEnabled(room, env) && canAccessChatRoom(auth.access, room);
  }
  return CHAT_ROOMS.some(
    (known) => isStudioRoom(known.slug) && studioMembersEnabled(known.slug, env) && canAccessChatRoom(auth.access, known.slug),
  );
}

/** Stage rooms this signed-in account can open in Studio, in CHAT_ROOMS order. */
export function studioAccessibleRooms(
  auth: Extract<ChatAuthResult, { ok: true }>,
  env: Record<string, string | undefined> = process.env,
): { slug: ChatRoom; label: string }[] {
  const allowed = new Set(allowedChatRooms(auth.access));
  const owner = isChatOwner(auth, env);
  return CHAT_ROOMS.filter(
    (room) => isStudioRoom(room.slug) && allowed.has(room.slug) && (owner || studioMembersEnabled(room.slug, env)),
  ).map((room) => ({
    slug: room.slug,
    label: room.label,
  }));
}

/** Picks one of the member's two Studio watch seats (`studio-watch-<memberId>-0001..0002`). */
export async function studioSeatFor(
  api: Pick<StageVideoApi, "viewer">,
  videoRoom: string,
  memberId: string,
  tab: string | null,
  preferred = 1,
): Promise<string> {
  const identities = studioWatchIdentities(memberId);
  const holders = await Promise.all(identities.map((identity) => api.viewer(videoRoom, identity))).catch(() => null);
  return identities[pickStageSeat(holders ?? identities.map(() => null), holders ? tab : null, preferred) - 1];
}

/**
 * Reads on-screen stock from `chat-<slug>`, and when Studio members are enabled for the room also
 * reads `studio-<slug>` and returns the newer of the two. With the switch off, behaves identically
 * to `readStageOnScreen`.
 */
export async function readStageOnScreenWithStudio(
  api: Pick<StageVideoApi, "roomMetadata">,
  room: ChatRoom,
  env: Record<string, string | undefined> = process.env,
): Promise<StageOnScreen | null> {
  if (!studioMembersEnabled(room, env)) {
    return readStageOnScreen(api as StageVideoApi, room);
  }
  const [stageResult, studioResult] = await Promise.allSettled([
    readStageOnScreen(api as StageVideoApi, room),
    api.roomMetadata(studioVideoRoom(room)).then((metadata) => stageOnScreenOfMetadata(metadata)),
  ]);
  if (stageResult.status === "rejected" && studioResult.status === "rejected") {
    throw stageResult.reason;
  }
  const stage = stageResult.status === "fulfilled" ? stageResult.value : null;
  const studio = studioResult.status === "fulfilled" ? studioResult.value : null;
  return newerStageOnScreen(stage, studio);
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

/**
 * Mints a Studio LiveKit token for the host only.
 * Watch tokens are minted via `stageVideoApi(config).viewerToken` (`stageViewerGrant`, 60 s TTL).
 */
export async function mintStudioToken(
  config: StageVideoConfig,
  room: ChatRoom,
  role: "host",
  options?: { name?: string },
): Promise<{ token: string; identity: string }> {
  if (role !== "host") {
    throw new Error("mintStudioToken is for the host role only");
  }
  const identity = STUDIO_HOST_IDENTITY;
  const displayName = options?.name?.trim() || "Host";
  const token = new AccessToken(config.apiKey, config.apiSecret, {
    identity,
    name: displayName,
    ttl: STUDIO_TOKEN_TTL_SECONDS,
  });
  token.addGrant(studioGrant(room, "host"));
  return { token: await token.toJwt(), identity };
}
