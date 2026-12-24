import { readFileSync } from "node:fs";
import { join } from "node:path";
import { beforeEach, describe, expect, it } from "vitest";
import type { SupabaseClient } from "@supabase/supabase-js";
import { emptyChatActivity, type ChatActivity } from "../chatActivity";
import {
  GO_LIVE_DISMISSED_STORAGE_KEY,
  GO_LIVE_SEEN_WITHIN_MS,
  goLiveAlerts,
  noteGoLiveDismissed,
  parseLiveBroadcasts,
  readGoLiveDismissed,
  type GoLiveContext,
  type LiveBroadcast,
} from "../chatGoLiveAlerts";
import { LIVE_SIGNAL_SHARE_MS, LIVE_TIMER_SHARE_MS, forgetLiveBroadcastsForTests, readLiveBroadcasts } from "../chatGoLiveAlertsServer";
import { STAGE_NOTICE_STORED_AUTHOR, composeStageLiveNotice } from "../chatStageNotice";
import { diffChatToasts, initialToastSeenState, type ToastPreferences } from "../chatToasts";

const A = "10000000-0000-4000-8000-00000000000a";
const B = "10000000-0000-4000-8000-00000000000b";
const C = "10000000-0000-4000-8000-00000000000c";
const mastermind: LiveBroadcast = { id: A, room: "shortscout" };
const club: LiveBroadcast = { id: B, room: "club" };
const context = (patch: Partial<GoLiveContext> = {}): GoLiveContext => ({
  enabled: true,
  viewingRooms: ["main"],
  allowedRooms: ["main", "social", "shortscout", "club"],
  dismissed: [],
  ...patch,
});
const rooms = (live: readonly LiveBroadcast[], patch?: Partial<GoLiveContext>) => goLiveAlerts(live, context(patch)).alerts.map((alert) => alert.room);

describe("goLiveAlerts: who gets an alert", () => {
  it("shows one for a webinar in another room the member can open, naming the room", () => {
    const { alerts, seen } = goLiveAlerts([mastermind], context());
    expect(alerts).toEqual([{ id: A, room: "shortscout", roomName: "SS", title: "SS is live now", text: "Watch live" }]);
    expect(seen).toEqual([]);
  });

  it("names the host when the server knows who started it, and the room alone when it does not", () => {
    const hosted = goLiveAlerts([{ ...mastermind, host: "Rob Booker" }, club], context()).alerts;
    expect(hosted.map((alert) => alert.title)).toEqual(["Rob Booker is live in SS", "Booker Stock Club is live now"]);
    expect(hosted[0]).toEqual({ id: A, room: "shortscout", roomName: "SS", title: "Rob Booker is live in SS", text: "Watch live" });
    // Nothing else about the alert depends on the host: same id, so one alert whose words change.
    expect(goLiveAlerts([{ ...mastermind, host: "Rob Booker" }], context({ dismissed: [A] })).alerts).toEqual([]);
  });

  it("shows none for a room the account cannot open, even if the list names it", () => {
    expect(rooms([mastermind, club], { allowedRooms: ["main", "social", "club"] })).toEqual(["club"]);
    expect(rooms([mastermind], { allowedRooms: [] })).toEqual([]);
  });

  it("shows none for the room on screen, and reports that broadcast as seen", () => {
    const single = goLiveAlerts([mastermind, club], context({ viewingRooms: ["shortscout"] }));
    expect(single.alerts.map((alert) => alert.room)).toEqual(["club"]);
    expect(single.seen).toEqual([A]);
    // A multi-view screen: every room on a card counts as on screen.
    const six = goLiveAlerts([mastermind, club], context({ viewingRooms: ["main", "club", "shortscout"] }));
    expect(six.alerts).toEqual([]);
    expect(six.seen).toEqual([A, B]);
    // In a DM or on a page no room is on screen: every webinar alerts.
    expect(rooms([mastermind, club], { viewingRooms: [] })).toEqual(["shortscout", "club"]);
  });

  it("shows nothing, and remembers nothing, with the switch off", () => {
    expect(goLiveAlerts([mastermind, club], context({ enabled: false, viewingRooms: ["club"] }))).toEqual({ alerts: [], seen: [] });
  });
});

describe("goLiveAlerts: one per broadcast, stacking and removal", () => {
  it("stacks two webinars as two alerts, the one that started first on top", () => {
    expect(rooms([mastermind, club])).toEqual(["shortscout", "club"]);
    expect(rooms([club, mastermind])).toEqual(["club", "shortscout"]);
  });

  it("never shows one broadcast twice, however often it is listed or read", () => {
    expect(rooms([mastermind, { ...mastermind }, mastermind])).toEqual(["shortscout"]);
    expect(goLiveAlerts([mastermind], context())).toEqual(goLiveAlerts([mastermind], context()));
  });

  it("closing one removes only that one; the other stays until it is closed too", () => {
    expect(rooms([mastermind, club], { dismissed: [A] })).toEqual(["club"]);
    expect(rooms([mastermind, club], { dismissed: [A, B] })).toEqual([]);
  });

  it("an alert goes by itself when its webinar ends, and the others stay", () => {
    expect(rooms([mastermind, club])).toEqual(["shortscout", "club"]);
    expect(rooms([club])).toEqual(["club"]);
    expect(rooms([])).toEqual([]);
  });

  it("a webinar ends and the room goes live again: a new broadcast alerts again, the same one back after a drop stays closed", () => {
    // Closed while live, then it ends.
    expect(rooms([], { dismissed: [A] })).toEqual([]);
    // Back after a short drop: the same broadcast (the same id) stays closed.
    expect(rooms([mastermind], { dismissed: [A] })).toEqual([]);
    // Never closed, dropped and back: the same alert again, still one.
    expect(rooms([mastermind])).toEqual(["shortscout"]);
    // A new broadcast in that room (a new id) alerts, whatever was closed before.
    expect(rooms([{ id: C, room: "shortscout" }], { dismissed: [A] })).toEqual(["shortscout"]);
  });

  it("a muted room alerts like any other: the rules take no room notification setting at all", () => {
    // Muting a busy room is not asking to miss its webinars. GoLiveContext has no muted or level
    // field, and one passed anyway changes nothing.
    const muted = { ...context(), mutedRooms: ["shortscout"], roomLevels: { shortscout: "muted", club: "mentions" } } as GoLiveContext;
    expect(goLiveAlerts([mastermind, club], muted).alerts.map((alert) => alert.room)).toEqual(["shortscout", "club"]);
    expect(readFileSync(join(__dirname, "../../components/chat/GoLiveAlerts.tsx"), "utf8")).not.toMatch(/roomLevels|roomNotifyLevel|muted/i);
  });

  it("a closed broadcast stays closed, but the room's next broadcast alerts again", () => {
    expect(rooms([mastermind], { dismissed: [A] })).toEqual([]);
    expect(rooms([{ id: C, room: "shortscout" }], { dismissed: [A] })).toEqual(["shortscout"]);
  });
});

describe("parseLiveBroadcasts", () => {
  it("is null when the server said nothing, so the alerts on screen are left alone", () => {
    for (const value of [undefined, null, "live", 3, {}]) expect(parseLiveBroadcasts(value)).toBeNull();
    expect(parseLiveBroadcasts([])).toEqual([]);
  });

  it("keeps well-formed entries for rooms the app knows, once each", () => {
    expect(
      parseLiveBroadcasts([
        mastermind,
        { id: A.toUpperCase(), room: "shortscout" },
        { id: "not-an-id", room: "club" },
        { id: B, room: "no-such-room" },
        { id: B },
        null,
        "club",
        { id: C, room: "club", extra: "ignored" },
      ]),
    ).toEqual([mastermind, { id: C, room: "club" }]);
  });

  it("keeps a host that is a display name, and keeps the broadcast without one otherwise", () => {
    expect(parseLiveBroadcasts([{ id: A, room: "shortscout", host: "  Rob Booker " }])).toEqual([{ id: A, room: "shortscout", host: "Rob Booker" }]);
    for (const host of ["", " ", "R", "x".repeat(29), 7, null, { name: "Rob" }, ["Rob"]])
      expect(parseLiveBroadcasts([{ id: A, room: "shortscout", host }])).toEqual([mastermind]);
  });
});

describe("remembering closed alerts on the device", () => {
  const memory = () => {
    const map = new Map<string, string>();
    return { map, getItem: (key: string) => map.get(key) ?? null, setItem: (key: string, value: string) => void map.set(key, value) };
  };

  it("saves per account and reads back after a reload", () => {
    const storage = memory();
    expect(noteGoLiveDismissed(storage, [], [A], "acct-1")).toEqual([A]);
    expect(noteGoLiveDismissed(storage, [A], [B], "acct-1")).toEqual([A, B]);
    expect(readGoLiveDismissed(storage, "acct-1")).toEqual([A, B]);
    expect(readGoLiveDismissed(storage, "acct-2")).toEqual([]);
    expect([...storage.map.keys()]).toEqual([`${GO_LIVE_DISMISSED_STORAGE_KEY}:acct-1`]);
  });

  it("keeps what another tab saved, and only the newest 50", () => {
    const storage = memory();
    noteGoLiveDismissed(storage, [], [A], "acct");
    expect(noteGoLiveDismissed(storage, [], [B], "acct")).toEqual([A, B]);
    const many = Array.from({ length: 60 }, (_, i) => `20000000-0000-4000-8000-${String(i).padStart(12, "0")}`);
    const kept = noteGoLiveDismissed(storage, [], many, "acct");
    expect(kept).toHaveLength(50);
    expect(kept.at(-1)).toBe(many.at(-1));
    expect(kept).not.toContain(A);
  });

  it("never throws without storage, with broken storage or with junk in it", () => {
    expect(readGoLiveDismissed(null)).toEqual([]);
    expect(noteGoLiveDismissed(null, [A], [B])).toEqual([A, B]);
    const broken = { getItem: () => { throw new Error("denied"); }, setItem: () => { throw new Error("full"); } };
    expect(readGoLiveDismissed(broken)).toEqual([]);
    expect(noteGoLiveDismissed(broken, [], [A])).toEqual([A]);
    const junk = memory();
    junk.map.set(GO_LIVE_DISMISSED_STORAGE_KEY, '{"not":"a list"}');
    expect(readGoLiveDismissed(junk)).toEqual([]);
    junk.map.set(GO_LIVE_DISMISSED_STORAGE_KEY, JSON.stringify([A, 7, "x", B]));
    expect(readGoLiveDismissed(junk)).toEqual([A, B]);
  });
});

describe("readLiveBroadcasts (the server's list for one account)", () => {
  const NOW = Date.parse("2026-12-24T15:00:00Z");
  type Row = { notice_id: unknown; room_slug: unknown; started_at?: string };
  const database = (rows: Row[] | null, error: unknown = null, gate?: Promise<unknown>) => {
    const calls: Array<[string, ...unknown[]]> = [];
    const query = {
      select: (...args: unknown[]) => (calls.push(["select", ...args]), query),
      is: (...args: unknown[]) => (calls.push(["is", ...args]), query),
      gt: (...args: unknown[]) => (calls.push(["gt", ...args]), query),
      order: (...args: unknown[]) => (calls.push(["order", ...args]), query),
      limit: (...args: unknown[]) => (calls.push(["limit", ...args]), query),
      abortSignal: (signal: unknown) => {
        calls.push(["abortSignal", signal instanceof AbortSignal]);
        return gate ? gate.then(() => ({ data: rows, error })) : Promise.resolve({ data: rows, error });
      },
    };
    const db = { from: (table: string) => (calls.push(["from", table]), query) } as unknown as SupabaseClient;
    return { db, calls, reads: () => calls.filter(([name]) => name === "from").length };
  };
  const open: Row[] = [
    { notice_id: A, room_slug: "shortscout" },
    { notice_id: B, room_slug: "club" },
  ];
  beforeEach(() => forgetLiveBroadcastsForTests());

  it("reads only broadcasts that are open and were seen live in the last 15 minutes, oldest first", async () => {
    const { db, calls } = database(open);
    await readLiveBroadcasts(db, ["club"], false, NOW);
    expect(calls).toEqual([
      ["from", "chat_stage_broadcasts"],
      ["select", "notice_id,room_slug,started_at,host_user_id"],
      ["is", "ended_at", null],
      ["gt", "last_live_at", new Date(NOW - GO_LIVE_SEEN_WITHIN_MS).toISOString()],
      ["order", "started_at", { ascending: true }],
      ["limit", 50],
      ["abortSignal", true],
    ]);
  });

  it("sends an account only the broadcasts in rooms it may open, with the id and room alone", async () => {
    const { db } = database(open);
    expect(await readLiveBroadcasts(db, ["main", "shortscout", "club"], false, NOW)).toEqual([mastermind, club]);
    expect(await readLiveBroadcasts(db, ["main", "club"], false, NOW)).toEqual([club]);
    expect(await readLiveBroadcasts(db, ["main", "social"], false, NOW)).toEqual([]);
    expect(await readLiveBroadcasts(db, [], false, NOW)).toEqual([]);
  });

  it("drops rows that are malformed or for a room without live video", async () => {
    const { db } = database([...open, { notice_id: C, room_slug: "gainers" }, { notice_id: 5, room_slug: "main" }, { notice_id: C, room_slug: null }]);
    expect(await readLiveBroadcasts(db, ["main", "gainers", "shortscout", "club"], false, NOW)).toEqual([mastermind, club]);
  });

  it("joins reads wanted at the same moment into one query, each account still getting only its own rooms", async () => {
    let release = () => {};
    const { db, reads } = database(open, null, new Promise((resolve) => (release = () => resolve(null))));
    const wanted = [
      ...Array.from({ length: 200 }, () => readLiveBroadcasts(db, ["main", "club"], false, NOW)),
      readLiveBroadcasts(db, ["shortscout"], false, NOW),
      readLiveBroadcasts(db, ["main"], true, NOW),
    ];
    release();
    const answers = await Promise.all(wanted);
    expect(reads()).toBe(1);
    expect(answers[0]).toEqual([club]);
    expect(answers[200]).toEqual([mastermind]);
    expect(answers[201]).toEqual([]);
  });

  it("a read prompted by a change shares an answer for a second or two, then asks again", async () => {
    const { db, reads } = database(open);
    await readLiveBroadcasts(db, ["club"], false, NOW);
    expect(await readLiveBroadcasts(db, ["shortscout"], false, NOW + LIVE_SIGNAL_SHARE_MS - 1)).toEqual([mastermind]);
    expect(reads()).toBe(1);
    await readLiveBroadcasts(db, ["club"], false, NOW + LIVE_SIGNAL_SHARE_MS);
    expect(reads()).toBe(2);
  });

  it("a timer read shares an answer for ten seconds", async () => {
    const { db, reads } = database(open);
    await readLiveBroadcasts(db, ["club"], true, NOW);
    await readLiveBroadcasts(db, ["shortscout"], true, NOW + LIVE_TIMER_SHARE_MS - 1);
    expect(reads()).toBe(1);
    // Another account's timer read shares the rows, never the other account's rooms.
    expect(await readLiveBroadcasts(db, ["main"], true, NOW + 6_000)).toEqual([]);
    await readLiveBroadcasts(db, ["club"], true, NOW + LIVE_TIMER_SHARE_MS);
    expect(reads()).toBe(2);
  });

  it("a failed read is unknown for everyone who joined it, is not remembered, and the next read asks again", async () => {
    const failing = database(null, { message: "timeout" });
    const answers = await Promise.all([1, 2, 3].map(() => readLiveBroadcasts(failing.db, ["club"], false, NOW)));
    expect(answers).toEqual([undefined, undefined, undefined]);
    expect(failing.reads()).toBe(1);
    const working = database(open);
    expect(await readLiveBroadcasts(working.db, ["club"], false, NOW + 1)).toEqual([club]);
    // Unknown is not "nothing is live": the page keeps its alerts (parseLiveBroadcasts(undefined) is null).
    expect(parseLiveBroadcasts(answers[0])).toBeNull();
  });

  it("says nothing (undefined) when the read fails, and never throws", async () => {
    expect(await readLiveBroadcasts(database(null, { message: "down" }).db, ["club"], false, NOW)).toBeUndefined();
    expect(await readLiveBroadcasts({} as SupabaseClient, ["club"], false, NOW)).toBeUndefined();
    const throwing = { from: () => { throw new Error("boom"); } } as unknown as SupabaseClient;
    expect(await readLiveBroadcasts(throwing, ["club"], false, NOW)).toBeUndefined();
  });
});

describe("readLiveBroadcasts: the host's name", () => {
  const NOW = Date.parse("2026-12-24T15:00:00Z");
  const ROB = "77a2d10f-0000-4000-8000-0000000000aa";
  const LIZ = "6ad10d99-0000-4000-8000-0000000000bb";
  type Answer = { data: unknown; error: unknown };
  /** Two tables: the open broadcasts (answered in turn from `lists`) and the members' names. */
  const database = (lists: Answer[], members: Answer | (() => Promise<Answer>) = { data: [], error: null }) => {
    const calls: Array<[string, ...unknown[]]> = [];
    let asked = 0;
    const table = (name: string) => {
      const query = {
        select: (...args: unknown[]) => (calls.push([`${name}.select`, ...args]), query),
        is: () => query,
        gt: () => query,
        order: () => query,
        in: (...args: unknown[]) => (calls.push([`${name}.in`, ...args]), query),
        limit: () => query,
        abortSignal: (signal: unknown) => {
          calls.push([`${name}.abortSignal`, signal]);
          if (name === "chat_stage_broadcasts") return Promise.resolve(lists[Math.min(asked++, lists.length - 1)]);
          return typeof members === "function" ? members() : Promise.resolve(members);
        },
      };
      return query;
    };
    const db = { from: (name: string) => (calls.push(["from", name]), table(name)) } as unknown as SupabaseClient;
    const reads = (name: string) => calls.filter(([what, table]) => what === "from" && table === name).length;
    return { db, calls, reads };
  };
  const hosted = { data: [{ notice_id: A, room_slug: "shortscout", host_user_id: ROB.toUpperCase() }, { notice_id: B, room_slug: "club", host_user_id: null }], error: null };
  const names = { data: [{ user_id: ROB, display_name: "Rob Booker", email: "rob@example.test", id: "member-row" }], error: null };
  beforeEach(() => forgetLiveBroadcastsForTests());

  it("carries the host's chat display name and nothing else of the account; a broadcast without a host is as before", async () => {
    const { db, calls } = database([hosted], names);
    const live = await readLiveBroadcasts(db, ["shortscout", "club"], false, NOW);
    expect(live).toEqual([{ id: A, room: "shortscout", host: "Rob Booker" }, club]);
    expect(JSON.stringify(live)).not.toMatch(/example\.test|77a2d10f|member-row/i);
    // Only the display name is asked for, by account, for the hosts on record.
    expect(calls).toContainEqual(["longboard_chat_members.select", "user_id,display_name"]);
    expect(calls).toContainEqual(["longboard_chat_members.in", "user_id", [ROB]]);
  });

  it("asks for names once per shared read, however many members read, and under the list's own time limit", async () => {
    const { db, calls, reads } = database([hosted], names);
    const answers = await Promise.all([
      ...Array.from({ length: 200 }, () => readLiveBroadcasts(db, ["shortscout"], false, NOW)),
      readLiveBroadcasts(db, ["club"], false, NOW),
      readLiveBroadcasts(db, ["shortscout"], true, NOW + 1_000),
    ]);
    expect(reads("chat_stage_broadcasts")).toBe(1);
    expect(reads("longboard_chat_members")).toBe(1);
    expect(answers[0]).toEqual([{ id: A, room: "shortscout", host: "Rob Booker" }]);
    expect(answers[200]).toEqual([club]);
    expect(answers[201]).toEqual(answers[0]);
    const signals = calls.filter(([what]) => what.endsWith(".abortSignal")).map(([, signal]) => signal);
    expect(signals).toHaveLength(2);
    expect(signals[0]).toBeInstanceOf(AbortSignal);
    expect(signals[1]).toBe(signals[0]);
  });

  it("makes no name read when no open broadcast has a host", async () => {
    const { db, reads } = database([{ data: [{ notice_id: A, room_slug: "shortscout", host_user_id: null }, { notice_id: B, room_slug: "club" }, { notice_id: C, room_slug: "main", host_user_id: "not-an-account" }], error: null }]);
    expect(await readLiveBroadcasts(db, ["main", "shortscout", "club"], false, NOW)).toEqual([mastermind, club, { id: C, room: "main" }]);
    expect(reads("longboard_chat_members")).toBe(0);
  });

  it("two rooms hosted by one person ask for that name once", async () => {
    const { db, calls } = database([{ data: [{ notice_id: A, room_slug: "shortscout", host_user_id: ROB }, { notice_id: B, room_slug: "club", host_user_id: ROB }], error: null }], names);
    expect(await readLiveBroadcasts(db, ["shortscout", "club"], false, NOW)).toEqual([{ ...mastermind, host: "Rob Booker" }, { ...club, host: "Rob Booker" }]);
    expect(calls).toContainEqual(["longboard_chat_members.in", "user_id", [ROB]]);
  });

  it("falls back to the room alone when the name cannot be read, is missing or is not a display name", async () => {
    const plain = [mastermind, club];
    const fallbacks: Array<Answer | (() => Promise<Answer>)> = [
      { data: null, error: { message: "timeout" } },
      { data: [], error: null },
      { data: [{ user_id: LIZ, display_name: "Liz" }], error: null },
      { data: [{ user_id: ROB, display_name: "" }], error: null },
      { data: [{ user_id: ROB, display_name: null }], error: null },
      { data: [{ user_id: ROB, display_name: "x".repeat(60) }], error: null },
      () => Promise.reject(new Error("boom")),
    ];
    for (const members of fallbacks) {
      forgetLiveBroadcastsForTests();
      expect(await readLiveBroadcasts(database([hosted], members).db, ["shortscout", "club"], false, NOW)).toEqual(plain);
    }
  });

  it("a database without the host column yet still lists what is live, and is not asked for the column again for a while", async () => {
    const missing = { data: null, error: { code: "42703", message: "column chat_stage_broadcasts.host_user_id does not exist" } };
    const { db, calls, reads } = database([missing, { data: [{ notice_id: A, room_slug: "shortscout" }], error: null }]);
    expect(await readLiveBroadcasts(db, ["shortscout"], false, NOW)).toEqual([mastermind]);
    const selects = () => calls.filter(([what]) => what === "chat_stage_broadcasts.select").map(([, columns]) => columns);
    expect(selects()).toEqual(["notice_id,room_slug,started_at,host_user_id", "notice_id,room_slug,started_at"]);
    expect(await readLiveBroadcasts(db, ["shortscout"], false, NOW + LIVE_TIMER_SHARE_MS)).toEqual([mastermind]);
    expect(selects()[2]).toBe("notice_id,room_slug,started_at");
    expect(reads("longboard_chat_members")).toBe(0);
  });
});

describe("the short 'Live now' pop-up next to the Go Live alert", () => {
  const ALL_ON: ToastPreferences = { mentions: true, webinar: true, superstar: true, club: true };
  const notice: ChatActivity = {
    ...emptyChatActivity,
    mentionThrough: 5,
    mentions: [
      {
        id: "w-5",
        seq: 5,
        messageId: A,
        room: "shortscout",
        author: STAGE_NOTICE_STORED_AUTHOR,
        preview: composeStageLiveNotice("SS", "https://chat.example.test", "shortscout"),
        createdAt: "2026-12-24T15:00:00Z",
      },
    ],
  };
  const fresh = (goLive: boolean) => {
    const base = { preferences: ALL_ON, currentRoom: "main" as const, currentDmId: null, goLiveAlerts: goLive };
    const seen = diffChatToasts(initialToastSeenState(), emptyChatActivity, base).nextSeen;
    return diffChatToasts(seen, notice, base);
  };

  it("is left out where the Go Live alert is shown (a computer), so a webinar raises one alert", () => {
    const { toasts, nextSeen } = fresh(true);
    expect(toasts).toEqual([]);
    expect(nextSeen.maxSeq.webinar).toBe(5);
  });

  it("is unchanged where the Go Live alert is not shown (a phone)", () => {
    expect(fresh(false).toasts.map((toast) => toast.kind)).toEqual(["webinar"]);
  });
});
