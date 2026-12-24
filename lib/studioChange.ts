// Server-only handler for Studio broadcast start/stop/heartbeat changes.
// Shared by POST /api/chat/studio/live and the LiveKit webhook (studio-* rooms).
import { after } from "next/server";
import { createChatAdminClient } from "./chatAdmin";
import { publishRoomEvent, publishRoomEventAfterResponse } from "./chatRealtimePublish";
import { syncLiveBroadcastAttendees } from "./chatStageAttendeesServer";
import { STAGE_CLOSE_AFTER_MS, STAGE_RECHECK_MS } from "./chatStageChange";
import type { StageHandApi } from "./chatStageHand";
import { stageHandApi, stageVideoApi } from "./chatStageLiveKit";
import { latestStageBroadcast, recordStageBroadcastHost, syncStageNoticeNow } from "./chatStageNotifyServer";
import {
  forgetStageOnScreen,
  stageVideoConfig,
  type StageVideoApi,
  type StageVideoConfig,
} from "./chatStageVideo";
import type { ChatRoom } from "./publicChat";
import { isStudioWatcherIdentity, studioVideoRoom } from "./studio";
import {
  forgetStudioLive,
  readStudioLiveStrict,
  rememberStudioLive,
  studioLiveNews,
  studioMembersEnabled,
  type StudioLiveState,
} from "./studioServer";

/** How long after a mismatched hint we re-read LiveKit once (mirrors STAGE_RECHECK_MS). */
export const STUDIO_RECHECK_MS = STAGE_RECHECK_MS;

/** How post-end watcher cleanup and re-checks wait. Unit tests replace `wait` so nothing sleeps. */
export const studioChangeTiming = {
  wait: (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)),
};

const sweeping = new Set<ChatRoom>();
const rechecking = new Set<ChatRoom>();

function afterResponse(run: () => Promise<unknown>) {
  const safe = () => run().catch(() => undefined);
  try {
    after(safe);
  } catch {
    void safe();
  }
}

/**
 * Removes remaining `studio-watch-*` participants and clears `studio-<slug>` on-screen stock
 * metadata after a Studio broadcast end is confirmed (leaving `studio-host` untouched so the
 * host's device check stays open). Waits `graceMs` first, re-reads LiveKit strictly (on LiveKit
 * error, does nothing), and cancels if Studio went live again meanwhile.
 */
export async function removeStudioWatchers(
  room: ChatRoom,
  api: Pick<StageVideoApi, "removeViewer"> & Partial<Pick<StageVideoApi, "roomMetadata" | "setRoomMetadata">>,
  handsApi: Pick<StageHandApi, "participants">,
  config?: StageVideoConfig | null,
  graceMs = STAGE_CLOSE_AFTER_MS,
  wait: (ms: number) => Promise<void> = (ms) => studioChangeTiming.wait(ms),
): Promise<"removed" | "live" | "busy" | "failed"> {
  if (graceMs > 0) {
    if (sweeping.has(room)) return "busy";
    sweeping.add(room);
  }
  try {
    if (graceMs > 0) {
      await wait(graceMs);
      forgetStudioLive(room);
      if ((await readStudioLiveStrict(room, { config })).live) return "live";
    }
    const videoRoom = studioVideoRoom(room);
    const participants = await handsApi.participants(videoRoom);
    const watchers = participants.filter((p) => isStudioWatcherIdentity(p.identity));
    await Promise.all(watchers.map((p) => api.removeViewer(videoRoom, p.identity, true).catch(() => false)));
    // Clear studio-<slug> on-screen metadata only if the room still exists and has metadata (never create an empty room).
    if (api.roomMetadata && api.setRoomMetadata) {
      const existing = await api.roomMetadata(videoRoom).catch(() => null);
      if (existing) {
        await api.setRoomMetadata(videoRoom, "").catch(() => undefined);
      }
    }
    forgetStageOnScreen(room);
    return "removed";
  } catch {
    console.info("[chat-studio] watcher-sweep-failed");
    return "failed";
  } finally {
    if (graceMs > 0) sweeping.delete(room);
  }
}

/** For tests: clears in-flight watcher sweeps and rechecks. */
export function forgetStudioChanges(): void {
  sweeping.clear();
  rechecking.clear();
}

/**
 * Shared handler for POST /api/chat/studio/live and LiveKit webhooks on `studio-<slug>`:
 * - When the switch is off for the room: returns `{ enabled: false, live: false }` and does nothing.
 * - Forgets remembered live state and reads LiveKit strictly (on a LiveKit error, does nothing —
 *   no close, no sweep).
 * - If `expect` ("live" | "stopped") does not match the first read, re-reads once after ~3 s
 *   (STUDIO_RECHECK_MS) after the response, matching stageMayHaveChanged.
 * - Publishes the `["stage"]` room event when the live boolean is new to this server.
 * - After the response: runs `syncStageNoticeNow`, then `syncLiveBroadcastAttendees` if an open
 *   broadcast exists, and sweeps lingering `studio-watch-*` + clears studio on-screen metadata
 *   ONLY when a real end occurred (previous state live -> now not live, or notice result "ended").
 */
export async function studioMayHaveChanged(
  room: ChatRoom,
  options: {
    actor?: string | null;
    expect?: "live" | "stopped";
    config?: StageVideoConfig | null;
    api?: StageVideoApi;
    handsApi?: Pick<StageHandApi, "participants">;
  } = {},
): Promise<{ enabled: boolean; live: boolean }> {
  if (!studioMembersEnabled(room)) {
    return { enabled: false, live: false };
  }
  const config = options.config !== undefined ? options.config : stageVideoConfig();
  if (!config) {
    return { enabled: true, live: false };
  }

  forgetStudioLive(room);
  let state: StudioLiveState;
  try {
    state = await readStudioLiveStrict(room, { config });
  } catch {
    return { enabled: true, live: false };
  }
  rememberStudioLive(room, state);

  const api = options.api ?? stageVideoApi(config);
  const handsApi = options.handsApi ?? stageHandApi(config);

  const recordAndTell = (read: StudioLiveState) => {
    const news = studioLiveNews(room, read.live);
    if (news) {
      publishRoomEventAfterResponse(room, { kind: "changed", topics: ["stage"] });
    }
    return { news, wasLive: news?.before === true };
  };

  const syncAndMaybeSweep = async (live: boolean, wasLive: boolean) => {
    const startedAt = Date.now();
    // The Go Live alert's host: the signed-in account whose Studio call this is, while Studio is
    // live. The webhook has no account, so a broadcast it announced first has its host filled in here.
    const host = live && options.actor ? options.actor : null;
    const noticeResult = await syncStageNoticeNow(room, api, options.actor ?? null, { tellRoom: false, host });
    const db = createChatAdminClient();
    if (db) {
      const latest = await latestStageBroadcast(db, room).catch(() => null);
      if (latest && latest.endedAt === null) {
        // Recorded just now on a broadcast already announced: the bells are asked to read again,
        // so alerts that are showing gain the name.
        if (host && (await recordStageBroadcastHost(db, latest.id, host))) await publishRoomEvent(room, { kind: "changed", topics: [] });
        await syncLiveBroadcastAttendees(db, room, latest.id, handsApi);
      }
    }
    if (!live && (wasLive || noticeResult === "ended")) {
      const remaining = Math.max(0, STAGE_CLOSE_AFTER_MS - (Date.now() - startedAt));
      await removeStudioWatchers(room, api, handsApi, config, remaining);
    }
  };

  const first = recordAndTell(state);
  const mismatch = Boolean(options.expect && (options.expect === "live") !== state.live);

  if (mismatch && !rechecking.has(room)) {
    rechecking.add(room);
    afterResponse(async () => {
      try {
        await studioChangeTiming.wait(STUDIO_RECHECK_MS);
        forgetStudioLive(room);
        let reread: StudioLiveState;
        try {
          reread = await readStudioLiveStrict(room, { config });
        } catch {
          return;
        }
        rememberStudioLive(room, reread);
        const second = recordAndTell(reread);
        await syncAndMaybeSweep(reread.live, first.wasLive || second.wasLive);
      } finally {
        rechecking.delete(room);
      }
    });
  } else {
    afterResponse(() => syncAndMaybeSweep(state.live, first.wasLive));
  }

  return { enabled: true, live: state.live };
}
