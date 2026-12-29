import { describe, expect, it, vi } from "vitest";
import { emptyChatActivity, type ChatActivity } from "@/lib/chatActivity";
import { composeStageEndedNotice, composeStageLiveNotice, STAGE_NOTICE_STORED_AUTHOR } from "@/lib/chatStageNotice";
import { readFileSync } from "node:fs";
import {
  CLUB_ALERT_TOAST_DEFAULT,
  CLUB_ALERT_TOAST_SEEN_STORAGE_KEY,
  DEFAULT_TOAST_PREFERENCES,
  MAX_VISIBLE_TOASTS,
  SUPERSTAR_TOAST_SEEN_STORAGE_KEY,
  TOAST_KINDS,
  canSeeClubAlertToasts,
  clubAlertToastText,
  diffChatToasts,
  diffClubAlertToasts,
  diffSuperstarToasts,
  enqueueToasts,
  exampleToast,
  noteOwnClubAlert,
  readOwnClubAlerts,
  showExampleToast,
  initialSuperstarToastSeenState,
  initialToastSeenState,
  mergeSuperstarToastSeen,
  readSuperstarToastSeen,
  resolveToastPreferences,
  saveToastPreference,
  superstarAlertId,
  validToastPreferencePatch,
  writeSuperstarToastSeen,
  type SuperstarToastStorageLike,
  type ToastPreferences,
} from "@/lib/chatToasts";
import type { SuperstarCard } from "@/lib/superstarShorts";

const ORIGIN = "https://chat.example.test";
const ALL_ON: ToastPreferences = { mentions: true, webinar: true, superstar: true, club: true };

function mention(overrides: Partial<ChatActivity["mentions"][number]> = {}): ChatActivity["mentions"][number] {
  return {
    id: "m-1",
    seq: 1,
    messageId: "msg-1",
    room: "social",
    author: "Bob",
    preview: "@Alice check this out",
    createdAt: "2026-12-14T12:00:00Z",
    category: "mention",
    ...overrides,
  };
}

function dm(overrides: Partial<ChatActivity["dms"][number]> = {}): ChatActivity["dms"][number] {
  return {
    id: "dm-1",
    name: "Bob",
    unread: 1,
    throughSeq: 1,
    pending: false,
    preview: "Hey Alice",
    createdAt: "2026-12-14T12:00:00Z",
    ...overrides,
  };
}

describe("toast preferences and validation", () => {
  it("exposes expected kinds and defaults", () => {
    expect(TOAST_KINDS).toEqual(["mentions", "webinar", "superstar", "club"]);
    // Booker Stock Club alerts start off: one constant decides it.
    expect(CLUB_ALERT_TOAST_DEFAULT).toBe(false);
    expect(DEFAULT_TOAST_PREFERENCES).toEqual({ mentions: false, webinar: true, superstar: true, club: CLUB_ALERT_TOAST_DEFAULT });
    expect(resolveToastPreferences(undefined)).toEqual({ mentions: false, webinar: true, superstar: true, club: false });
    expect(resolveToastPreferences({ mentions: true })).toEqual({
      mentions: true,
      webinar: true,
      superstar: true,
      club: false,
    });
    expect(resolveToastPreferences({ superstar: false, club: true })).toEqual({
      mentions: false,
      webinar: true,
      superstar: false,
      club: true,
    });
    expect(validToastPreferencePatch({ club: true })).toEqual({ club: true });
    expect(validToastPreferencePatch({ club: "yes" })).toBeNull();
  });

  it("accepts valid single-key and multi-key boolean patches", () => {
    expect(validToastPreferencePatch({ mentions: true })).toEqual({ mentions: true });
    expect(validToastPreferencePatch({ webinar: false })).toEqual({ webinar: false });
    expect(validToastPreferencePatch({ superstar: false })).toEqual({ superstar: false });
    expect(validToastPreferencePatch({ mentions: true, webinar: false, superstar: true })).toEqual({
      mentions: true,
      webinar: false,
      superstar: true,
    });
  });

  it("rejects empty, non-object, unknown keys, and non-boolean values", () => {
    for (const invalid of [
      null,
      undefined,
      [],
      "mentions",
      42,
      true,
      {},
      { unknown: true },
      { mentions: true, extra: false },
      { kind: "toastPreferences", mentions: true },
      { mentions: "true" },
      { mentions: 1 },
      { mentions: null },
      { webinar: undefined },
      { webinar: 0 },
    ]) {
      expect(validToastPreferencePatch(invalid), JSON.stringify(invalid)).toBeNull();
    }
  });
});

describe("saveToastPreference", () => {
  it("POSTs the expected request to /api/chat/activity and returns true on 200", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response(JSON.stringify({ ok: true }), { status: 200 }));

    const okMentions = await saveToastPreference("mentions", true, fetchMock);
    expect(okMentions).toBe(true);
    expect(fetchMock).toHaveBeenCalledWith("/api/chat/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "toastPreferences", mentions: true }),
    });

    const okWebinar = await saveToastPreference("webinar", false, fetchMock);
    expect(okWebinar).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/chat/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "toastPreferences", webinar: false }),
    });

    const okSuperstar = await saveToastPreference("superstar", false, fetchMock);
    expect(okSuperstar).toBe(true);
    expect(fetchMock).toHaveBeenLastCalledWith("/api/chat/activity", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ kind: "toastPreferences", superstar: false }),
    });
  });

  it("returns false on non-2xx responses such as 500", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => new Response("server error", { status: 500 }));
    await expect(saveToastPreference("mentions", true, fetchMock)).resolves.toBe(false);
  });

  it("returns false when fetch rejects", async () => {
    const fetchMock = vi.fn<typeof fetch>(async () => {
      throw new Error("network down");
    });
    await expect(saveToastPreference("webinar", false, fetchMock)).resolves.toBe(false);
  });
});

describe("diffChatToasts", () => {
  it("produces nothing on the first load and records existing items as seen", () => {
    const firstData: ChatActivity = {
      ...emptyChatActivity,
      mentionThrough: 10,
      mentions: [
        mention({ id: "m-10", seq: 10, room: "social" }),
        mention({
          id: "w-9",
          seq: 9,
          room: "webinars",
          author: STAGE_NOTICE_STORED_AUTHOR,
          preview: composeStageLiveNotice("Webinars", ORIGIN, "webinars"),
        }),
      ],
      dms: [dm({ id: "dm-1", unread: 2, throughSeq: 5 })],
    };

    const first = diffChatToasts(initialToastSeenState(), firstData, {
      preferences: ALL_ON,
      currentRoom: "main",
      currentDmId: null,
      allowedRooms: ["main", "social", "webinars"],
    });
    expect(first.toasts).toEqual([]);
    expect(first.nextSeen.initialized).toBe(true);
    expect(first.nextSeen.maxSeq).toEqual({ mentions: 10, webinar: 10 });
    expect(first.nextSeen.dmThroughSeq).toEqual({ "dm-1": 5 });

    // Repeating the same data still produces nothing.
    const repeat = diffChatToasts(first.nextSeen, firstData, {
      preferences: ALL_ON,
      currentRoom: "main",
      currentDmId: null,
      allowedRooms: ["main", "social", "webinars"],
    });
    expect(repeat.toasts).toEqual([]);
  });

  it("produces a toast for a new mention in another room and none for the open room", () => {
    const baseline = diffChatToasts(initialToastSeenState(), emptyChatActivity, {
      preferences: ALL_ON,
      currentRoom: "main",
      currentDmId: null,
    }).nextSeen;

    const otherRoom = diffChatToasts(
      baseline,
      {
        ...emptyChatActivity,
        mentionThrough: 2,
        mentions: [
          mention({ id: "m-1", seq: 1, room: "main", messageId: "msg-main", preview: "In open room" }),
          mention({ id: "m-2", seq: 2, room: "social", messageId: "msg-social", author: "Bob", preview: "@Alice hi" }),
        ],
      },
      {
        preferences: ALL_ON,
        currentRoom: "main",
        currentDmId: null,
      },
    );

    expect(otherRoom.toasts).toEqual([
      {
        id: "mention:m-2",
        kind: "mentions",
        title: "Bob in Social",
        text: "@Alice hi",
        target: { type: "mention", id: "m-2", seq: 2, room: "social", messageId: "msg-social" },
      },
    ]);

    // Switching rooms later does not retroactively toast the earlier open-room mention.
    const afterSwitch = diffChatToasts(
      otherRoom.nextSeen,
      {
        ...emptyChatActivity,
        mentionThrough: 2,
        mentions: [
          mention({ id: "m-1", seq: 1, room: "main", messageId: "msg-main", preview: "In open room" }),
          mention({ id: "m-2", seq: 2, room: "social", messageId: "msg-social", author: "Bob", preview: "@Alice hi" }),
        ],
      },
      {
        preferences: ALL_ON,
        currentRoom: "social",
        currentDmId: null,
      },
    );
    expect(afterSwitch.toasts).toEqual([]);
  });

  it("produces a toast on DM unread increase, and none for the open DM", () => {
    const first = diffChatToasts(
      initialToastSeenState(),
      {
        ...emptyChatActivity,
        dms: [dm({ id: "dm-open", name: "Alice", unread: 1, throughSeq: 1 })],
      },
      {
        preferences: ALL_ON,
        currentRoom: null,
        currentDmId: "dm-open",
      },
    );
    expect(first.toasts).toEqual([]);

    const second = diffChatToasts(
      first.nextSeen,
      {
        ...emptyChatActivity,
        dms: [
          dm({ id: "dm-open", name: "Alice", unread: 2, throughSeq: 2, preview: "Still here" }),
          dm({ id: "dm-other", name: "Mallory", unread: 1, throughSeq: 3, preview: "Got a minute?" }),
        ],
      },
      {
        preferences: ALL_ON,
        currentRoom: null,
        currentDmId: "dm-open",
      },
    );

    expect(second.toasts).toEqual([
      {
        id: "dm:dm-other:3",
        kind: "mentions",
        title: "Mallory",
        text: "Got a minute?",
        target: { type: "dm", id: "dm-other", throughSeq: 3 },
      },
    ]);
  });

  it("toasts a new DM after reading previous unread messages (2 -> read -> 1 new) and does not duplicate on repeat polls", () => {
    const first = diffChatToasts(
      initialToastSeenState(),
      {
        ...emptyChatActivity,
        dms: [dm({ id: "dm-a", name: "Bob", unread: 2, throughSeq: 10, preview: "Earlier" })],
      },
      {
        preferences: ALL_ON,
        currentRoom: "main",
        currentDmId: null,
      },
    );
    expect(first.toasts).toEqual([]);

    // Member reads conversation A (2 -> 0) and one new DM arrives before the next poll (unread: 1, throughSeq: 11).
    const afterReadAndNew = diffChatToasts(
      first.nextSeen,
      {
        ...emptyChatActivity,
        dms: [dm({ id: "dm-a", name: "Bob", unread: 1, throughSeq: 11, preview: "New message" })],
      },
      {
        preferences: ALL_ON,
        currentRoom: "main",
        currentDmId: null,
      },
    );
    expect(afterReadAndNew.toasts).toEqual([
      {
        id: "dm:dm-a:11",
        kind: "mentions",
        title: "Bob",
        text: "New message",
        target: { type: "dm", id: "dm-a", throughSeq: 11 },
      },
    ]);

    // Repeat poll with the same state produces no duplicate toast.
    const repeat = diffChatToasts(
      afterReadAndNew.nextSeen,
      {
        ...emptyChatActivity,
        dms: [dm({ id: "dm-a", name: "Bob", unread: 1, throughSeq: 11, preview: "New message" })],
      },
      {
        preferences: ALL_ON,
        currentRoom: "main",
        currentDmId: null,
      },
    );
    expect(repeat.toasts).toEqual([]);
  });

  it("treats stage live notices as webinar toasts and never as mentions toasts", () => {
    const baseline = diffChatToasts(initialToastSeenState(), emptyChatActivity, {
      preferences: ALL_ON,
      currentRoom: "main",
      currentDmId: null,
      allowedRooms: ["main", "webinars"],
    }).nextSeen;

    const liveNotice = mention({
      id: "stage-1",
      seq: 5,
      room: "webinars",
      messageId: "msg-stage-1",
      author: STAGE_NOTICE_STORED_AUTHOR,
      preview: composeStageLiveNotice("Webinars", ORIGIN, "webinars"),
      category: "mention",
    });

    // Mentions ON, webinar OFF -> produces NO toast (never a mentions toast).
    const webinarOff = diffChatToasts(
      baseline,
      { ...emptyChatActivity, mentionThrough: 5, mentions: [liveNotice] },
      {
        preferences: { mentions: true, webinar: false, superstar: true, club: false },
        currentRoom: "main",
        currentDmId: null,
        allowedRooms: ["main", "webinars"],
      },
    );
    expect(webinarOff.toasts).toEqual([]);

    // Mentions OFF, webinar ON -> produces a webinar toast.
    const webinarOn = diffChatToasts(
      baseline,
      { ...emptyChatActivity, mentionThrough: 5, mentions: [liveNotice] },
      {
        preferences: { mentions: false, webinar: true, superstar: true, club: false },
        currentRoom: "main",
        currentDmId: null,
        allowedRooms: ["main", "webinars"],
      },
    );
    expect(webinarOn.toasts).toEqual([
      {
        id: "webinar:stage-1",
        kind: "webinar",
        title: "Live now",
        text: "Webinars webinar has started",
        target: { type: "webinar", id: "stage-1", seq: 5, room: "webinars", messageId: "msg-stage-1" },
      },
    ]);

    // Legacy bot author name also counts as a stage live notice.
    const legacyAuthor = diffChatToasts(
      baseline,
      {
        ...emptyChatActivity,
        mentionThrough: 6,
        mentions: [{ ...liveNotice, id: "stage-2", seq: 6, author: "Longboard Bot" }],
      },
      {
        preferences: { mentions: false, webinar: true, superstar: true, club: false },
        currentRoom: "main",
        currentDmId: null,
        allowedRooms: ["main", "webinars"],
      },
    );
    expect(legacyAuthor.toasts).toHaveLength(1);
    expect(legacyAuthor.toasts[0].kind).toBe("webinar");

    // Skips when the webinar's room is currently open.
    const inSameRoom = diffChatToasts(
      baseline,
      { ...emptyChatActivity, mentionThrough: 5, mentions: [liveNotice] },
      {
        preferences: { mentions: false, webinar: true, superstar: true, club: false },
        currentRoom: "webinars",
        currentDmId: null,
        allowedRooms: ["main", "webinars"],
      },
    );
    expect(inSameRoom.toasts).toEqual([]);

    // Skips when the room is not in allowedRooms.
    const disallowed = diffChatToasts(
      baseline,
      { ...emptyChatActivity, mentionThrough: 5, mentions: [liveNotice] },
      {
        preferences: { mentions: false, webinar: true, superstar: true, club: false },
        currentRoom: "main",
        currentDmId: null,
        allowedRooms: ["main", "social"],
      },
    );
    expect(disallowed.toasts).toEqual([]);
  });

  it("never turns an ended stage bot notice into a mentions or webinar toast", () => {
    const baseline = diffChatToasts(initialToastSeenState(), emptyChatActivity, {
      preferences: ALL_ON,
      currentRoom: "main",
      currentDmId: null,
      allowedRooms: ["main", "webinars"],
    }).nextSeen;

    const endedNotices = [
      mention({
        id: "ended-1",
        seq: 7,
        room: "webinars",
        messageId: "msg-ended-1",
        author: STAGE_NOTICE_STORED_AUTHOR,
        preview: composeStageEndedNotice("Webinars"),
        category: "mention",
      }),
      mention({
        id: "ended-2",
        seq: 8,
        room: "webinars",
        messageId: "msg-ended-2",
        author: "Longboard Bot",
        preview: composeStageEndedNotice("Webinars", "https://youtu.be/abc123"),
        category: "mention",
      }),
    ];

    const result = diffChatToasts(
      baseline,
      { ...emptyChatActivity, mentionThrough: 8, mentions: endedNotices },
      {
        preferences: { mentions: true, webinar: true, superstar: true, club: false },
        currentRoom: "main",
        currentDmId: null,
        allowedRooms: ["main", "webinars"],
      },
    );
    expect(result.toasts).toEqual([]);
  });

  it("produces no toast when the matching preference is off and does not replay when enabled later", () => {
    const baseline = diffChatToasts(initialToastSeenState(), emptyChatActivity, {
      preferences: { mentions: false, webinar: false, superstar: false, club: false },
      currentRoom: "main",
      currentDmId: null,
    }).nextSeen;

    const whileOff = diffChatToasts(
      baseline,
      {
        ...emptyChatActivity,
        mentionThrough: 3,
        mentions: [mention({ id: "m-3", seq: 3, room: "social" })],
        dms: [dm({ id: "dm-2", unread: 1, throughSeq: 2 })],
      },
      {
        preferences: { mentions: false, webinar: false, superstar: false, club: false },
        currentRoom: "main",
        currentDmId: null,
      },
    );
    expect(whileOff.toasts).toEqual([]);

    const afterEnabled = diffChatToasts(
      whileOff.nextSeen,
      {
        ...emptyChatActivity,
        mentionThrough: 3,
        mentions: [mention({ id: "m-3", seq: 3, room: "social" })],
        dms: [dm({ id: "dm-2", unread: 1, throughSeq: 2 })],
      },
      {
        preferences: ALL_ON,
        currentRoom: "main",
        currentDmId: null,
      },
    );
    expect(afterEnabled.toasts).toEqual([]);
  });

  it("caps visible toasts to 3, dropping older ones and deduplicating by id", () => {
    const mk = (n: number) => ({
      id: `mention:${n}`,
      kind: "mentions" as const,
      title: `Author ${n} in Social`,
      text: `Message ${n}`,
      target: { type: "mention" as const, id: `${n}`, seq: n, room: "social" as const, messageId: `msg-${n}` },
    });
    const stacked = enqueueToasts([mk(1), mk(2)], [mk(2), mk(3), mk(4)]);
    expect(stacked.map((t) => t.id)).toEqual(["mention:2", "mention:3", "mention:4"]);
  });
});

function superstarCard(overrides: Partial<SuperstarCard> = {}): SuperstarCard {
  return {
    id: "pick-1",
    ticker: "SUPA",
    name: "Superstar Corp",
    alertAt: "2026-12-15T14:15:00.000Z",
    alertPrice: 5.0,
    upAtAlertPct: 212.4,
    tier: "superstar",
    priceNow: 5.4,
    priceAt: "2026-12-15T14:20:00.000Z",
    changeFromAlertPct: 8.0,
    stopPrice: 10.0,
    firstMissedPivotAbove: null,
    borrow: null,
    country: "US",
    ...overrides,
  };
}

function makeMemoryStorage(): SuperstarToastStorageLike {
  const map = new Map<string, string>();
  return {
    getItem: (key) => map.get(key) ?? null,
    setItem: (key, value) => {
      map.set(key, value);
    },
  };
}

describe("diffSuperstarToasts and seen-id persistence", () => {
  it("baselines existing alerts on first load without firing a toast", () => {
    const first = diffSuperstarToasts(
      initialSuperstarToastSeenState(),
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-1", ticker: "SUPA", upAtAlertPct: 245 })],
      },
      { enabled: true },
    );

    expect(first.toasts).toEqual([]);
    expect(first.nextSeen).toEqual({
      initialized: true,
      day: "2026-12-15",
      seenIds: ["pick-1"],
    });

    const repeat = diffSuperstarToasts(
      first.nextSeen,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-1", ticker: "SUPA", upAtAlertPct: 245 })],
      },
      { enabled: true },
    );
    expect(repeat.toasts).toEqual([]);
  });

  it("fires once for a new 200%+ superstar alert with whole-number percent and never repeats", () => {
    const baseline = diffSuperstarToasts(
      initialSuperstarToastSeenState(),
      { day: "2026-12-15", isToday: true, cards: [] },
      { enabled: true },
    ).nextSeen;

    const second = diffSuperstarToasts(
      baseline,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [
          superstarCard({ id: "pick-2", ticker: "MEGA", upAtAlertPct: 212.4, alertAt: "2026-12-15T14:30:00.000Z" }),
          superstarCard({ id: "pick-3", ticker: "EDGE", upAtAlertPct: 200, alertAt: "2026-12-15T14:35:00.000Z" }),
        ],
      },
      { enabled: true },
    );

    expect(second.toasts).toEqual([
      {
        id: "superstar:pick-2",
        kind: "superstar",
        title: "Superstar Short: MEGA",
        text: "Up 212% at the alert",
        target: { type: "superstar", id: "pick-2", ticker: "MEGA" },
      },
      {
        id: "superstar:pick-3",
        kind: "superstar",
        title: "Superstar Short: EDGE",
        text: "Up 200% at the alert",
        target: { type: "superstar", id: "pick-3", ticker: "EDGE" },
      },
    ]);

    for (const toast of second.toasts) {
      expect(toast.title).not.toContain("\u2014");
      expect(toast.text).not.toContain("\u2014");
    }

    const third = diffSuperstarToasts(
      second.nextSeen,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [
          superstarCard({ id: "pick-2", ticker: "MEGA", upAtAlertPct: 212.4 }),
          superstarCard({ id: "pick-3", ticker: "EDGE", upAtAlertPct: 200 }),
        ],
      },
      { enabled: true },
    );
    expect(third.toasts).toEqual([]);
  });

  it("never fires for watch tier (100% to 199.9%) or other tier alerts", () => {
    const baseline = diffSuperstarToasts(
      initialSuperstarToastSeenState(),
      { day: "2026-12-15", isToday: true, cards: [] },
      { enabled: true },
    ).nextSeen;

    const result = diffSuperstarToasts(
      baseline,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [
          superstarCard({ id: "w-1", ticker: "WATC", upAtAlertPct: 150, tier: "watch" }),
          superstarCard({ id: "w-2", ticker: "NEAR", upAtAlertPct: 199.9, tier: "watch" }),
          superstarCard({ id: "o-1", ticker: "LOW", upAtAlertPct: 80, tier: "other" }),
          // Even a mismatched payload with < 200% cannot fire.
          superstarCard({ id: "bad-1", ticker: "MISM", upAtAlertPct: 199.96, tier: "superstar" }),
        ],
      },
      { enabled: true },
    );

    expect(result.toasts).toEqual([]);
  });

  it("never fires for prior-day fallback responses, and fires when today's first alert arrives or day rolls over", () => {
    // First load when today has no alerts yet -> API falls back to yesterday with isToday: false.
    const priorBaseline = diffSuperstarToasts(
      initialSuperstarToastSeenState(),
      {
        day: "2026-12-14",
        isToday: false,
        cards: [superstarCard({ id: "old-1", ticker: "YEST", upAtAlertPct: 260 })],
      },
      { enabled: true },
    );
    expect(priorBaseline.toasts).toEqual([]);
    expect(priorBaseline.nextSeen.initialized).toBe(true);

    // First alert of today arrives -> fires!
    const firstToday = diffSuperstarToasts(
      priorBaseline.nextSeen,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "today-1", ticker: "NEWD", upAtAlertPct: 230.6 })],
      },
      { enabled: true },
    );
    expect(firstToday.toasts).toEqual([
      {
        id: "superstar:today-1",
        kind: "superstar",
        title: "Superstar Short: NEWD",
        text: "Up 231% at the alert",
        target: { type: "superstar", id: "today-1", ticker: "NEWD" },
      },
    ]);
    expect(firstToday.nextSeen).toEqual({
      initialized: true,
      day: "2026-12-15",
      seenIds: ["today-1"],
    });

    // Next day rollover while app stays open -> resets seenIds and fires for new day's alert.
    const nextDay = diffSuperstarToasts(
      firstToday.nextSeen,
      {
        day: "2026-12-16",
        isToday: true,
        cards: [superstarCard({ id: "day2-1", ticker: "NEXT", upAtAlertPct: 305 })],
      },
      { enabled: true },
    );
    expect(nextDay.toasts).toHaveLength(1);
    expect(nextDay.toasts[0].title).toBe("Superstar Short: NEXT");
    expect(nextDay.nextSeen).toEqual({
      initialized: true,
      day: "2026-12-16",
      seenIds: ["day2-1"],
    });
  });

  it("remembers seen ids across reloads within the same day via storage and drops stale days", () => {
    const storage = makeMemoryStorage();

    const baseline = diffSuperstarToasts(
      readSuperstarToastSeen(storage, "acct-1"),
      { day: "2026-12-15", isToday: true, cards: [] },
      { enabled: true },
    );
    writeSuperstarToastSeen(storage, baseline.nextSeen, "acct-1");

    const fired = diffSuperstarToasts(
      baseline.nextSeen,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-a", ticker: "SUPA", upAtAlertPct: 250 })],
      },
      { enabled: true },
    );
    expect(fired.toasts).toHaveLength(1);
    writeSuperstarToastSeen(storage, fired.nextSeen, "acct-1");

    // Simulate reload on the same day: restored state has pick-a, never repeats it.
    const restored = readSuperstarToastSeen(storage, "acct-1");
    expect(restored).toEqual({ initialized: false, day: "2026-12-15", seenIds: ["pick-a"] });
    const afterReload = diffSuperstarToasts(
      restored,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-a", ticker: "SUPA", upAtAlertPct: 250 })],
      },
      { enabled: true },
    );
    expect(afterReload.toasts).toEqual([]);

    // Even if pick-a momentarily disappears and returns later the same day, it does not repeat.
    const absent = diffSuperstarToasts(
      afterReload.nextSeen,
      { day: "2026-12-15", isToday: true, cards: [] },
      { enabled: true },
    );
    const returned = diffSuperstarToasts(
      absent.nextSeen,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-a", ticker: "SUPA", upAtAlertPct: 250 })],
      },
      { enabled: true },
    );
    expect(returned.toasts).toEqual([]);

    // Cross-tab merge shares seen ids for the same day.
    const merged = mergeSuperstarToastSeen(
      { initialized: true, day: "2026-12-15", seenIds: ["pick-local"] },
      readSuperstarToastSeen(storage, "acct-1"),
    );
    expect(merged.seenIds).toEqual(["pick-local", "pick-a"]);

    // Fallback id uses ticker + alertAt when card.id is absent.
    expect(superstarAlertId({ ticker: "NOID", alertAt: "2026-12-15T14:00:00.000Z" })).toBe(
      "NOID:2026-12-15T14:00:00.000Z",
    );
  });

  it("suppresses toasts when enabled is false and does not replay when enabled later", () => {
    const baseline = diffSuperstarToasts(
      initialSuperstarToastSeenState(),
      { day: "2026-12-15", isToday: true, cards: [] },
      { enabled: false },
    ).nextSeen;

    const whileOff = diffSuperstarToasts(
      baseline,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-off", ticker: "QUIE", upAtAlertPct: 280 })],
      },
      { enabled: false },
    );
    expect(whileOff.toasts).toEqual([]);

    const afterOn = diffSuperstarToasts(
      whileOff.nextSeen,
      {
        day: "2026-12-15",
        isToday: true,
        cards: [superstarCard({ id: "pick-off", ticker: "QUIE", upAtAlertPct: 280 })],
      },
      { enabled: true },
    );
    expect(afterOn.toasts).toEqual([]);
  });
});

describe("superstarToastPollMs: how the Superstar Shorts pop-up hears of a new alert", () => {
  it("never polls for a member who can open the Stock Club room: a new message there is the signal", async () => {
    const { superstarToastPollMs } = await import("@/lib/chatToasts");
    expect(superstarToastPollMs(["social", "club", "gainers"])).toBeNull();
  });

  it("polls every 30 seconds for an account with the page but not the Stock Club room", async () => {
    const { superstarToastPollMs, SUPERSTAR_TOAST_POLL_MS, SUPERSTAR_TOAST_FOLLOW_UP_MS } = await import("@/lib/chatToasts");
    expect(SUPERSTAR_TOAST_POLL_MS).toBe(30_000);
    expect(superstarToastPollMs(["ic-chat", "gainers"])).toBe(30_000);
    expect(superstarToastPollMs([])).toBe(30_000);
    expect(superstarToastPollMs(undefined)).toBe(30_000);
    // The second look after a Stock Club message comes after the server's 15-second answer has expired.
    expect(SUPERSTAR_TOAST_FOLLOW_UP_MS).toBeGreaterThan(15_000);
  });
});

describe("Booker Stock Club alerts pop-up (kind club)", () => {
  const DAY = "2026-12-15";
  const feed = (cards: SuperstarCard[], isToday = true) => ({ day: DAY, isToday, cards });
  const pick = (overrides: Partial<SuperstarCard> = {}) =>
    superstarCard({ id: "club-1", ticker: "PICK", upAtAlertPct: 85.24, alertPrice: 3.2, tier: "other", messageId: "msg-club-1", ...overrides });
  const ON = { enabled: true, superstarShown: false };
  const ready = (cards: SuperstarCard[] = []) => diffClubAlertToasts(initialSuperstarToastSeenState(), feed(cards), ON).nextSeen;

  it("is offered only to accounts whose rooms include the Stock Club room", () => {
    expect(canSeeClubAlertToasts(["social", "club", "gainers"])).toBe(true);
    expect(canSeeClubAlertToasts(["social", "gainers", "club-recordings"])).toBe(false);
    expect(canSeeClubAlertToasts([])).toBe(false);
    expect(canSeeClubAlertToasts(undefined)).toBe(false);
    expect(canSeeClubAlertToasts(null)).toBe(false);
  });

  it("the migration's column default matches the one constant", () => {
    const sql = readFileSync("supabase/migrations/20270130120000_chat_toast_club.sql", "utf8");
    expect(sql).toContain(`add column if not exists club boolean not null default ${CLUB_ALERT_TOAST_DEFAULT}`);
  });

  it("raises none for alerts posted before the page was opened, then one for each new alert of any size", () => {
    const first = diffClubAlertToasts(initialSuperstarToastSeenState(), feed([pick({ id: "old-1", ticker: "OLDA" })]), ON);
    expect(first.toasts).toEqual([]);
    expect(first.nextSeen).toEqual({ initialized: true, day: DAY, seenIds: ["old-1"] });

    const second = diffClubAlertToasts(
      first.nextSeen,
      feed([
        pick({ id: "old-1", ticker: "OLDA" }),
        pick({ id: "new-2", ticker: "LATE", upAtAlertPct: 150, tier: "watch", messageId: "msg-2", alertAt: "2026-12-15T14:40:00.000Z" }),
        pick({ id: "new-1", ticker: "PICK", messageId: "msg-1", alertAt: "2026-12-15T14:30:00.000Z" }),
      ]),
      ON,
    );
    expect(second.toasts).toEqual([
      {
        id: "club:new-1",
        kind: "club",
        title: "Booker Stock Club: PICK",
        text: "$3.20 · +85.2% today",
        target: { type: "club", id: "new-1", ticker: "PICK", messageId: "msg-1" },
      },
      {
        id: "club:new-2",
        kind: "club",
        title: "Booker Stock Club: LATE",
        text: "$3.20 · +150.0% today",
        target: { type: "club", id: "new-2", ticker: "LATE", messageId: "msg-2" },
      },
    ]);
  });

  it("never raises a second pop-up for the same alert, in this tab or (through storage) another", () => {
    const storage = makeMemoryStorage();
    const seen = ready();
    const cards = [pick()];
    const once = diffClubAlertToasts(seen, feed(cards), ON);
    expect(once.toasts).toHaveLength(1);
    expect(diffClubAlertToasts(once.nextSeen, feed(cards), ON).toasts).toEqual([]);

    // Its own list in storage, apart from the Superstar one.
    writeSuperstarToastSeen(storage, once.nextSeen, "acct-1", CLUB_ALERT_TOAST_SEEN_STORAGE_KEY);
    expect(storage.getItem(`${CLUB_ALERT_TOAST_SEEN_STORAGE_KEY}:acct-1`)).toContain("club-1");
    expect(storage.getItem(`${SUPERSTAR_TOAST_SEEN_STORAGE_KEY}:acct-1`)).toBeNull();
    const otherTab = mergeSuperstarToastSeen(seen, readSuperstarToastSeen(storage, "acct-1", CLUB_ALERT_TOAST_SEEN_STORAGE_KEY));
    expect(diffClubAlertToasts(otherTab, feed(cards), ON).toasts).toEqual([]);
    // Another account on the same browser has its own list.
    expect(readSuperstarToastSeen(storage, "acct-2", CLUB_ALERT_TOAST_SEEN_STORAGE_KEY).seenIds).toEqual([]);
  });

  it("leaves a 200%+ alert to the Superstar pop-up when that one is on: one pop-up per alert", () => {
    const big = pick({ id: "big-1", ticker: "MEGA", upAtAlertPct: 240, tier: "superstar" });
    const small = pick({ id: "small-1", ticker: "PICK" });
    const cards = [big, small];

    // Both switches on: the Superstar pop-up has the 200%+ alert, the club pop-up has the other.
    const superstar = diffSuperstarToasts({ initialized: true, day: DAY, seenIds: [] }, feed(cards), { enabled: true });
    const club = diffClubAlertToasts(ready(), feed(cards), { enabled: true, superstarShown: true });
    expect(superstar.toasts.map((t) => t.id)).toEqual(["superstar:big-1"]);
    expect(club.toasts.map((t) => t.id)).toEqual(["club:small-1"]);
    // The 200%+ alert is still remembered, so it cannot come back as a club pop-up later.
    expect(club.nextSeen.seenIds).toContain("big-1");
    expect(diffClubAlertToasts(club.nextSeen, feed(cards), { enabled: true, superstarShown: false }).toasts).toEqual([]);

    // Superstar switch off: the club pop-up shows the 200%+ alert itself.
    const alone = diffClubAlertToasts(ready(), feed(cards), { enabled: true, superstarShown: false });
    expect(alone.toasts.map((t) => t.id).sort()).toEqual(["club:big-1", "club:small-1"]);
  });

  it("raises none for the member's own pick, by ticker while posting and by message id afterwards", () => {
    const storage = makeMemoryStorage();
    noteOwnClubAlert(storage, "msg-own", "acct-1");
    noteOwnClubAlert(storage, "msg-own", "acct-1");
    expect(readOwnClubAlerts(storage, "acct-1")).toEqual(["msg-own"]);
    expect(readOwnClubAlerts(storage, "acct-2")).toEqual([]);
    expect(readOwnClubAlerts(null)).toEqual([]);

    const own = new Set(readOwnClubAlerts(storage, "acct-1"));
    const cards = [pick({ id: "own-1", ticker: "MINE", messageId: "msg-own" }), pick({ id: "other-1", ticker: "THEM", messageId: "msg-them" })];
    const result = diffClubAlertToasts(ready(), feed(cards), { ...ON, isOwn: (card) => !!card.messageId && own.has(card.messageId) });
    expect(result.toasts.map((t) => t.id)).toEqual(["club:other-1"]);
    // Remembered all the same: it never pops up later either.
    expect(result.nextSeen.seenIds).toContain("own-1");
    expect(diffClubAlertToasts(result.nextSeen, feed(cards), ON).toasts).toEqual([]);

    const byTicker = diffClubAlertToasts(ready(), feed([pick({ id: "own-2", ticker: "MINE", messageId: undefined })]), { ...ON, isOwn: (card) => card.ticker === "MINE" });
    expect(byTicker.toasts).toEqual([]);
  });

  it("stays quiet while the switch is off, for a prior day's alerts, and resets on a new day", () => {
    const off = diffClubAlertToasts(ready(), feed([pick()]), { enabled: false, superstarShown: false });
    expect(off.toasts).toEqual([]);
    // Turning it on later does not bring back what arrived while it was off.
    expect(diffClubAlertToasts(off.nextSeen, feed([pick()]), ON).toasts).toEqual([]);

    const prior = diffClubAlertToasts(ready(), feed([pick({ id: "yest-1" })], false), ON);
    expect(prior.toasts).toEqual([]);
    expect(prior.nextSeen.seenIds).toEqual([]);

    const nextDay = diffClubAlertToasts({ initialized: true, day: "2026-12-14", seenIds: ["club-1"] }, feed([pick()]), ON);
    expect(nextDay.toasts.map((t) => t.id)).toEqual(["club:club-1"]);
    expect(nextDay.nextSeen).toEqual({ initialized: true, day: DAY, seenIds: ["club-1"] });
  });

  it("shows the card's headline facts when it has them, and opens the room alone without a message id", () => {
    expect(clubAlertToastText({ alertPrice: 0.4512, upAtAlertPct: 312.46 })).toBe("$0.4512 · +312.5% today");
    expect(clubAlertToastText({ alertPrice: null, upAtAlertPct: 40 })).toBe("+40.0% today");
    expect(clubAlertToastText({ alertPrice: 2, upAtAlertPct: null })).toBe("$2.00");
    expect(clubAlertToastText({ alertPrice: null, upAtAlertPct: null })).toBe("New stock pick");
    const noMessage = diffClubAlertToasts(ready(), feed([pick({ messageId: undefined })]), ON);
    expect(noMessage.toasts[0].target).toEqual({ type: "club", id: "club-1", ticker: "PICK", messageId: null });
    // No em dash in anything a member reads.
    expect(JSON.stringify(noMessage.toasts)).not.toContain("\u2014");
  });
});

describe("the example pop-up", () => {
  it("is plainly a sample, goes nowhere, and each click puts a fresh one in place of the last", () => {
    const first = exampleToast(1);
    expect(first).toEqual({
      id: "example:1",
      kind: "example",
      title: "Example",
      text: "Example: this is what a pop-up looks like",
      target: { type: "example" },
    });
    const real = { id: "mention:1", kind: "mentions" as const, title: "Bob in Social", text: "hi", target: { type: "dm" as const, id: "d", throughSeq: 1 } };
    const shown = showExampleToast([real], first);
    expect(shown.map((t) => t.id)).toEqual(["mention:1", "example:1"]);
    const again = showExampleToast(shown, exampleToast(2));
    expect(again.map((t) => t.id)).toEqual(["mention:1", "example:2"]);
    expect(showExampleToast([real, real, real, real].map((t, i) => ({ ...t, id: `mention:${i}` })), first)).toHaveLength(MAX_VISIBLE_TOASTS);
  });
});

it("keeps a short literal opener in a toast and cleans actual styles", () => {
  const context = { preferences: ALL_ON, currentRoom: "main" as const, currentDmId: null };
  const baseline = diffChatToasts(initialToastSeenState(), emptyChatActivity, context).nextSeen;
  const { toasts } = diffChatToasts(baseline, {
    ...emptyChatActivity, mentionThrough: 2,
    mentions: [mention({ seq: 2, room: "social", preview: "**Not advice *today*" })],
  }, context);
  expect(toasts[0].text).toBe("**Not advice today");
});
