// Tests the REAL syncStageNoticeNow / stageNoticeAfterResponse pipeline (mocking only LiveKit
// reads and the notice store): switch off inertness, announce, heartbeat refresh, 20 s drop grace
// on rooms with no StreamYard ingress, resume, end, overlap start time (both directions), and
// thrown LiveKit reads doing nothing.
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const publishMock = vi.hoisted(() => vi.fn(async () => undefined));
vi.mock("@/lib/chatRealtimePublish", () => ({ publishRoomEvent: publishMock }));

import { STAGE_DROP_GRACE_MS, type StageBroadcast, type StageNoticeStore } from "@/lib/chatStageNotify";
import { syncStageNoticeNow } from "@/lib/chatStageNotifyServer";
import { forgetStageState, type StageIngress, type StageVideoApi } from "@/lib/chatStageVideo";
import type { ChatRoom } from "@/lib/publicChat";
import { STUDIO_MEMBER_ROOMS_ENV, forgetStudioLive, type StudioLiveState } from "@/lib/studioServer";

const MIN = 60_000;
const HOUR = 60 * MIN;
const T0 = Date.UTC(2026, 11, 11, 15, 3, 0);
const ORIGIN = "https://chat.example.test";

type Row = StageBroadcast & { room: ChatRoom; body: string; bells: number };

function fakeStore() {
  const rows = new Map<string, Row>();
  let clock = T0;
  let seenWrites = 0;
  let closes = 0;
  let opens = 0;
  const store: StageNoticeStore = {
    latest: async (room) =>
      [...rows.values()].filter((r) => r.room === room).sort((a, b) => b.createdAt - a.createdAt)[0] ?? null,
    broadcast: async (id) => rows.get(id) ?? null,
    open: async (id, room, body, startedAt, staleBody) => {
      opens++;
      if (rows.has(id)) return false;
      for (const row of rows.values()) {
        if (row.room === room && row.endedAt === null) {
          row.endedAt = Math.max(row.lastLiveAt, row.startedAt);
          row.body = staleBody;
        }
      }
      rows.set(id, {
        id,
        room,
        body,
        startedAt: Math.min(startedAt, clock),
        lastLiveAt: clock,
        endedAt: null,
        recordingUrl: null,
        recordingSource: null,
        notifiedAt: null,
        createdAt: clock,
        bells: 0,
      });
      return true;
    },
    seen: async (id, at, gap) => {
      const row = rows.get(id);
      if (row && row.endedAt === null && row.lastLiveAt < at - gap) {
        row.lastLiveAt = at;
        seenWrites++;
      }
    },
    close: async (_room, id, body, endedAt) => {
      const row = rows.get(id);
      if (!row || row.endedAt !== null) return false;
      row.endedAt = Math.min(Math.max(endedAt, row.startedAt), clock);
      row.body = body;
      closes++;
      return true;
    },
    reopen: async (_room, id, body) => {
      const row = rows.get(id);
      if (!row || row.endedAt === null) return false;
      row.endedAt = null;
      row.lastLiveAt = clock;
      row.body = body;
      return true;
    },
    notifyPage: async (id) => {
      const row = rows.get(id);
      if (row) {
        row.bells += 1;
        row.notifiedAt = clock;
      }
      return { done: true };
    },
    copy: async () => undefined,
  };
  return {
    store,
    rows,
    setClock: (ms: number) => {
      clock = ms;
    },
    getClock: () => clock,
    counts: () => ({ opens, seenWrites, closes }),
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  forgetStageState();
  forgetStudioLive();
  delete process.env[STUDIO_MEMBER_ROOMS_ENV];
});

afterEach(() => {
  delete process.env[STUDIO_MEMBER_ROOMS_ENV];
  forgetStageState();
  forgetStudioLive();
});

describe("#620 REAL syncStageNoticeNow with Studio pseudo-source", () => {
  it("with switch OFF: never reads Studio and preserves identical StreamYard behaviour (no drop wait on deleted ingress)", async () => {
    const db = fakeStore();
    let ingresses: StageIngress[] = [{ id: "IN_1", url: "u", streamKey: "k", publishing: true, startedAt: T0 }];
    const api = { ingresses: vi.fn(async () => ingresses) } as unknown as StageVideoApi;
    const readStudioLive = vi.fn(async (): Promise<StudioLiveState> => ({ live: true, startedAt: T0 }));
    const waits: number[] = [];

    expect(
      await syncStageNoticeNow("club", api, null, {
        store: db.store,
        now: db.getClock,
        wait: async (ms) => void waits.push(ms),
        origin: ORIGIN,
        readStudioLive,
      }),
    ).toBe("announced");
    expect(readStudioLive).not.toHaveBeenCalled();

    // Ingress deleted -> closes immediately with zero drop wait (exact StreamYard behaviour).
    ingresses = [];
    db.setClock(T0 + 10 * MIN);
    expect(
      await syncStageNoticeNow("club", api, null, {
        store: db.store,
        now: db.getClock,
        wait: async (ms) => void waits.push(ms),
        origin: ORIGIN,
        readStudioLive,
      }),
    ).toBe("ended");
    expect(waits).toEqual([]);
    expect(readStudioLive).not.toHaveBeenCalled();
  });

  it("with switch ON: announces, refreshes last_live_at on heartbeat, gives 20 s drop grace on room with no ingress, resumes, and ends", async () => {
    process.env[STUDIO_MEMBER_ROOMS_ENV] = "club";
    const db = fakeStore();
    // Room has NO StreamYard ingress at all.
    const api = { ingresses: vi.fn(async () => []) } as unknown as StageVideoApi;
    let studio: StudioLiveState = { live: true, startedAt: T0 };
    const waits: number[] = [];
    let onWait: (() => void) | null = null;

    const run = () =>
      syncStageNoticeNow("club", api, null, {
        store: db.store,
        now: db.getClock,
        wait: async (ms) => {
          waits.push(ms);
          onWait?.();
        },
        origin: ORIGIN,
        readStudioLive: async () => studio,
      });

    // 1. Announce.
    expect(await run()).toBe("announced");
    expect(db.rows.size).toBe(1);
    const [row] = db.rows.values();
    expect(row.endedAt).toBeNull();

    // 2. 60 s heartbeat refreshes last_live_at.
    db.setClock(T0 + 2 * MIN);
    expect(await run()).toBe("already");
    expect(db.counts().seenWrites).toBe(1);
    expect(row.lastLiveAt).toBe(T0 + 2 * MIN);

    // 3. Host reloads page (brief drop in a room with NO StreamYard ingress):
    //    MUST wait STAGE_DROP_GRACE_MS (20 s), see Studio back, and stay live ("already") — never flip ended->resumed!
    studio = { live: false, startedAt: null };
    db.setClock(T0 + 5 * MIN);
    onWait = () => {
      studio = { live: true, startedAt: T0 + 5 * MIN + 8_000 };
    };
    expect(await run()).toBe("already");
    expect(waits).toEqual([STAGE_DROP_GRACE_MS]);
    expect(db.counts().closes).toBe(0);
    expect(row.endedAt).toBeNull();

    // 4. Real end (stays off through 20 s grace) -> closes.
    waits.length = 0;
    onWait = null;
    studio = { live: false, startedAt: null };
    db.setClock(T0 + 20 * MIN);
    expect(await run()).toBe("ended");
    expect(waits).toEqual([STAGE_DROP_GRACE_MS]);
    expect(row.endedAt).not.toBeNull();

    // 5. Comes back 4 minutes later -> resumes same broadcast row.
    studio = { live: true, startedAt: T0 + 24 * MIN };
    db.setClock(T0 + 24 * MIN + 1_000);
    expect(await run()).toBe("resumed");
    expect(db.rows.size).toBe(1);
    expect(row.endedAt).toBeNull();
  });

  it("overlap start time: when both StreamYard and Studio are live, uses earliest startedAt so overlap never produces a 'new' broadcast", async () => {
    process.env[STUDIO_MEMBER_ROOMS_ENV] = "main";

    // Direction A: StreamYard started at T0; 2 hours later (lastLiveAt 30 min old) Studio also starts.
    const dbA = fakeStore();
    let ingressesA: StageIngress[] = [{ id: "IN_1", url: "u", streamKey: "k", publishing: true, startedAt: T0 }];
    let studioA: StudioLiveState = { live: false, startedAt: null };
    const runA = () =>
      syncStageNoticeNow("main", { ingresses: async () => ingressesA } as unknown as StageVideoApi, null, {
        store: dbA.store,
        now: dbA.getClock,
        wait: async () => undefined,
        origin: ORIGIN,
        readStudioLive: async () => studioA,
      });

    expect(await runA()).toBe("announced");
    dbA.setClock(T0 + 90 * MIN);
    expect(await runA()).toBe("already"); // lastLiveAt = T0 + 90 min
    // 30 minutes later (> STAGE_RECONNECT_MS), Studio also starts with startedAt = T0 + 120 min!
    dbA.setClock(T0 + 2 * HOUR);
    studioA = { live: true, startedAt: T0 + 2 * HOUR };
    expect(await runA()).toBe("already");
    expect(dbA.rows.size).toBe(1); // MUST remain 1 row (no bogus "new" broadcast!)

    // Direction B: Studio started at T0; 2 hours later StreamYard also starts with startedAt = T0 + 120 min.
    const dbB = fakeStore();
    let ingressesB: StageIngress[] = [];
    let studioB: StudioLiveState = { live: true, startedAt: T0 };
    const runB = () =>
      syncStageNoticeNow("main", { ingresses: async () => ingressesB } as unknown as StageVideoApi, null, {
        store: dbB.store,
        now: dbB.getClock,
        wait: async () => undefined,
        origin: ORIGIN,
        readStudioLive: async () => studioB,
      });

    expect(await runB()).toBe("announced");
    dbB.setClock(T0 + 90 * MIN);
    expect(await runB()).toBe("already");
    dbB.setClock(T0 + 2 * HOUR);
    ingressesB = [{ id: "IN_2", url: "u", streamKey: "k", publishing: true, startedAt: T0 + 2 * HOUR }];
    expect(await runB()).toBe("already");
    expect(dbB.rows.size).toBe(1); // MUST remain 1 row!
  });

  it("when readStudioLive throws a LiveKit error, syncStageNoticeNow does nothing (never closes an open broadcast)", async () => {
    process.env[STUDIO_MEMBER_ROOMS_ENV] = "club";
    const db = fakeStore();
    const api = { ingresses: async () => [] } as unknown as StageVideoApi;

    expect(
      await syncStageNoticeNow("club", api, null, {
        store: db.store,
        now: db.getClock,
        wait: async () => undefined,
        origin: ORIGIN,
        readStudioLive: async () => ({ live: true, startedAt: T0 }),
      }),
    ).toBe("announced");

    // LiveKit throws on the next check -> returns null and leaves the broadcast OPEN!
    db.setClock(T0 + 5 * MIN);
    expect(
      await syncStageNoticeNow("club", api, null, {
        store: db.store,
        now: db.getClock,
        wait: async () => undefined,
        origin: ORIGIN,
        readStudioLive: async () => {
          throw new Error("LiveKit 503");
        },
      }),
    ).toBeNull();

    const [row] = db.rows.values();
    expect(row.endedAt).toBeNull();
    expect(db.counts().closes).toBe(0);
  });
});
