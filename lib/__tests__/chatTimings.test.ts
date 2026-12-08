import { describe, expect, it } from "vitest";
import {
  CHAT_DELIVERY_VIAS,
  CHAT_TIMING_DELIVERY_PATHS,
  CHAT_TIMING_MAX,
  CHAT_TIMING_MAX_ROWS,
  CHAT_TIMING_METRICS,
  CHAT_TIMING_OPEN_STREAM_WAIT_MS,
  CHAT_TIMING_RETURN_SETTLE_MS,
  CHAT_TIMING_PER_METRIC,
  CHAT_TIMING_SAMPLE_KEY,
  ChatTimingBuffer,
  ChatTimingRateLimit,
  ChatTimingTagWait,
  chatArrivalShouldTime,
  chatClockOffset,
  chatDeliveryLag,
  chatDeliveryPathMetric,
  chatDeliverySample,
  chatLandingDistance,
  chatLandingWhen,
  chatLastHiddenAt,
  chatOpenPhases,
  chatPageOpenStart,
  chatTimingBack,
  chatTimingStalled,
  chatTimingTagIsWindow,
  chatTimingTagWaits,
  chatTimingWaitedTag,
  decideChatTimingSample,
  encodeChatTimingBatch,
  parseChatTimingBatch,
} from "@/lib/chatTimings";

describe("chatDeliverySample (HEALTH-2026-11-02-2)", () => {
  const written = Date.UTC(2026, 10, 2, 12, 0, 0);
  const at = new Date(written).toISOString();
  const clock = { offset: 0, error: 20 };
  it("keeps a message written while the reader was here as a plain lag, however late", () => {
    expect(chatDeliverySample(at, written + 85_000, clock, written - 1000)).toEqual({ lag: 85_000, waited: null });
  });
  it("never records a plain lag for a caught-up row, but keeps the return-from-background wait (#558)", () => {
    expect(chatDeliverySample(at, written + 1_200, clock, written - 1000, true)).toBeNull();
    expect(chatDeliverySample(at, written + 1_200, clock, written - 1000, false)).toEqual({ lag: 1_200, waited: null });
    expect(chatDeliverySample(at, written + 85_000, clock, written + 84_600, true)).toEqual({ lag: 85_000, waited: 400 });
  });
  it("splits a message written before the reader came back into its age and the wait after", () => {
    expect(chatDeliverySample(at, written + 85_000, clock, written + 84_600)).toEqual({ lag: 85_000, waited: 400 });
  });
  it("compares on the device's clock", () => {
    const fast = { offset: -5000, error: 20 }; // this device runs 5 s ahead of the server
    expect(chatDeliverySample(at, written + 5300, fast, written + 4900)?.waited).toBeNull();
    expect(chatDeliverySample(at, written + 5300, fast, written + 5000)?.waited).toBeNull();
    expect(chatDeliverySample(at, written + 5300, fast, written + 5001)?.waited).toBe(299);
  });
  it("records nothing without a usable clock", () => {
    expect(chatDeliverySample(at, written + 100, null, written)).toBeNull();
    expect(chatDeliverySample("nonsense", written + 100, clock, written)).toBeNull();
  });
  it("tags only room switches by the window", () => {
    expect(chatTimingTagIsWindow("room_switch")).toBe(true);
    expect(chatTimingTagIsWindow("delivery_lag")).toBe(false);
  });
});

describe("chatArrivalShouldTime (#558)", () => {
  const humanRow = {
    id: "00000000-0000-4000-8000-000000000001",
    room_slug: "main",
    created_at: "2026-11-30T12:00:00.000Z",
    member_id: "bob",
    guest_id: null,
    bot_slug: null,
    reply_to_id: null,
    removed: false,
    deleted_at: null,
  };
  const base = {
    eventType: "INSERT",
    row: humanRow,
    room: "main" as const,
    ownMemberId: "alice",
    alreadyPainted: false,
    alreadyCounted: false,
  };

  it("times a live human arrival not yet painted on screen (stream on and off)", () => {
    expect(chatArrivalShouldTime(base)).toBe(true);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, bot_slug: undefined } })).toBe(true);
  });

  it("skips rows with a bot_slug (bot and cron posts)", () => {
    for (const bot_slug of ["gainers", "buddy", "club", "whats-new", "longboard"]) {
      expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, bot_slug } })).toBe(false);
    }
  });

  it("skips rows already painted on screen when the event fires", () => {
    expect(chatArrivalShouldTime({ ...base, alreadyPainted: true })).toBe(false);
  });

  it("keeps existing skips (already counted, own post, reply, removed, deleted, other room, non-insert)", () => {
    expect(chatArrivalShouldTime({ ...base, alreadyCounted: true })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, member_id: "alice" } })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, guest_id: "alice" } })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, reply_to_id: "parent" } })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, removed: true } })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, deleted_at: "2026-11-30T12:00:01Z" } })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, row: { ...humanRow, room_slug: "social" } })).toBe(false);
    expect(chatArrivalShouldTime({ ...base, eventType: "UPDATE" })).toBe(false);
  });
});

describe("page open stream tag (HEALTH-2026-11-16-1, #460)", () => {
  it("waits only for the page open and its breakdown (#495)", () => {
    expect(chatTimingTagWaits("open_first_message")).toBe(true);
    expect(chatTimingTagWaits("open_ably_connect")).toBe(true);
    expect(chatTimingTagWaits("open_catchup")).toBe(true);
    for (const metric of ["room_switch", "send_visible", "delivery_lag", "tap_response", "wrong_landing"] as const)
      expect(chatTimingTagWaits(metric)).toBe(false);
  });
  it("is on as soon as the stream is, off once the wait is over or the batch goes, else waits", () => {
    expect(chatTimingWaitedTag(true, 0)).toBe("on");
    expect(chatTimingWaitedTag(true, CHAT_TIMING_OPEN_STREAM_WAIT_MS + 1)).toBe("on");
    expect(chatTimingWaitedTag(false, 0)).toBeNull();
    expect(chatTimingWaitedTag(false, CHAT_TIMING_OPEN_STREAM_WAIT_MS - 1)).toBeNull();
    expect(chatTimingWaitedTag(false, CHAT_TIMING_OPEN_STREAM_WAIT_MS)).toBe("off");
    expect(chatTimingWaitedTag(false, 10, true)).toBe("off");
    expect(chatTimingWaitedTag(true, 10, true)).toBe("on");
  });
  it("tags an open painted before the stream came on as on, keeping its value and return mark", () => {
    const wait = new ChatTimingTagWait();
    const buffer = new ChatTimingBuffer();
    const add = buffer.add.bind(buffer);
    let streamOn = false;
    // The first message is painted at 1,200 ms; the stream is not in step yet.
    wait.hold("open_first_message", 1200, "main", false, 1200);
    wait.settle(1200, () => streamOn, add);
    expect(wait.size).toBe(1);
    expect(buffer.size).toBe(0);
    wait.settle(2400, () => streamOn, add);
    expect(buffer.size).toBe(0);
    // The token, the connection and the first catch-up answer: the room is in step.
    streamOn = true;
    wait.settle(3100, () => streamOn, add);
    expect(wait.size).toBe(0);
    expect(buffer.take()).toEqual([{ m: "open_first_message", v: 1200, r: "main", s: "on" }]);
  });
  it("tags it off when the stream never comes on, or when the tab hides first", () => {
    const wait = new ChatTimingTagWait();
    const buffer = new ChatTimingBuffer();
    const add = buffer.add.bind(buffer);
    wait.hold("open_first_message", 900, "social", false, 900);
    wait.hold("open_first_message", 4500, "gainers", true, 4500);
    wait.settle(900 + CHAT_TIMING_OPEN_STREAM_WAIT_MS, () => false, add);
    expect(buffer.take()).toEqual([{ m: "open_first_message", v: 900, r: "social", s: "off" }]);
    expect(wait.size).toBe(1);
    wait.settle(5000, () => false, add, true);
    expect(wait.size).toBe(0);
    expect(buffer.take()).toEqual([{ m: "open_first_message", v: 4500, r: "gainers", s: "off", a: "back" }]);
  });
  it("asks about each timing's own room, and a probe that throws is off", () => {
    const wait = new ChatTimingTagWait();
    const buffer = new ChatTimingBuffer();
    wait.hold("open_first_message", 1000, "main", false, 0);
    wait.hold("open_first_message", 1100, "social", false, 0);
    wait.settle(
      100,
      (room) => {
        if (room === "social") throw new Error("gone");
        return room === "main";
      },
      buffer.add.bind(buffer),
      true,
    );
    expect(buffer.take()).toEqual([
      { m: "open_first_message", v: 1000, r: "main", s: "on" },
      { m: "open_first_message", v: 1100, r: "social", s: "off" },
    ]);
  });
});

describe("return tag (HEALTH-2026-11-09-2, #392)", () => {
  it("marks timings taken within the settle window after a return, and none before any return", () => {
    const back = 1_000_000;
    expect(chatTimingBack(back + 5, -Infinity)).toBe(false);
    expect(chatTimingBack(back, back)).toBe(true);
    expect(chatTimingBack(back + CHAT_TIMING_RETURN_SETTLE_MS - 1, back)).toBe(true);
    expect(chatTimingBack(back + CHAT_TIMING_RETURN_SETTLE_MS, back)).toBe(false);
    expect(chatTimingBack(back - 1, back)).toBe(false);
  });
  it("always marks the wait for a message written while away", () => {
    expect(chatTimingBack(5_000_000, -Infinity, true)).toBe(true);
    expect(chatTimingBack(5_000_000, 0, true)).toBe(true);
  });
  it("treats a stalled timer on a visible page as a wake", () => {
    expect(chatTimingStalled(20_000, 10_000)).toBe(false);
    expect(chatTimingStalled(25_000, 10_000)).toBe(true);
  });
  it("buffers the mark only when set, next to the stream tag", () => {
    const buffer = new ChatTimingBuffer();
    buffer.add("delivery_lag", 420, "main", "off", true);
    buffer.add("delivery_lag", 300, "main", "on", false);
    expect(buffer.take()).toEqual([
      { m: "delivery_lag", v: 420, r: "main", s: "off", a: "back" },
      { m: "delivery_lag", v: 300, r: "main", s: "on" },
    ]);
  });
  it("accepts only the one mark on the server", () => {
    const row = { m: "delivery_lag", v: 420, r: "main", s: "off", a: "back" };
    expect(parseChatTimingBatch(JSON.stringify({ device: "phone", rows: [row] }))).toEqual({ device: "phone", rows: [row] });
    for (const a of ["away", "true", 1, true, "bob@example.test"])
      expect(parseChatTimingBatch(JSON.stringify({ device: "phone", rows: [{ ...row, a }] }))).toBeNull();
  });
});

function memoryStore() {
  const map = new Map<string, string>();
  return { getItem: (k: string) => map.get(k) ?? null, setItem: (k: string, v: string) => void map.set(k, v), map };
}

describe("sampling", () => {
  it("samples about 1 in 5 sessions", () => {
    let sampled = 0;
    for (let i = 0; i < 1000; i++) if (decideChatTimingSample(memoryStore(), () => i / 1000)) sampled++;
    expect(sampled).toBe(200);
  });
  it("decides once per session and keeps the choice", () => {
    const store = memoryStore();
    expect(decideChatTimingSample(store, () => 0.1)).toBe(true);
    expect(store.map.get(CHAT_TIMING_SAMPLE_KEY)).toBe("1");
    expect(decideChatTimingSample(store, () => 0.9)).toBe(true);
    const other = memoryStore();
    expect(decideChatTimingSample(other, () => 0.9)).toBe(false);
    expect(decideChatTimingSample(other, () => 0.1)).toBe(false);
  });
  it("still decides when storage throws", () => {
    const broken = { getItem: () => { throw new Error("blocked"); }, setItem: () => { throw new Error("blocked"); } };
    expect(decideChatTimingSample(broken, () => 0.5)).toBe(false);
    expect(decideChatTimingSample(null, () => 0)).toBe(true);
  });
});

describe("batching", () => {
  it("caps each metric and the whole batch, and empties on take", () => {
    const buffer = new ChatTimingBuffer(() => 0.99);
    for (let i = 0; i < 500; i++) {
      buffer.add("tap_response", i, "main");
      buffer.add("delivery_lag", i, "social");
    }
    expect(buffer.size).toBe(2 * CHAT_TIMING_PER_METRIC);
    const rows = buffer.take();
    expect(rows).toHaveLength(2 * CHAT_TIMING_PER_METRIC);
    expect(buffer.size).toBe(0);
    expect(buffer.take()).toEqual([]);
  });
  it("reservoir-samples later timings in", () => {
    const buffer = new ChatTimingBuffer(() => 0);
    for (let i = 0; i < 50; i++) buffer.add("room_switch", i, "main");
    expect(buffer.take().map((row) => row.v)).toContain(49);
  });
  it("drops bad values, rooms and metrics", () => {
    const buffer = new ChatTimingBuffer();
    expect(buffer.add("tap_response", -1, "main")).toBe(false);
    expect(buffer.add("tap_response", Number.NaN, "main")).toBe(false);
    expect(buffer.add("tap_response", 10_001, "main")).toBe(false);
    expect(buffer.add("tap_response", 12.6, "dm-1234" as never)).toBe(false);
    expect(buffer.add("bogus" as never, 1, "main")).toBe(false);
    expect(buffer.add("tap_response", 12.6, "main")).toBe(true);
    expect(buffer.take()).toEqual([{ m: "tap_response", v: 13, r: "main" }]);
  });
  it("encodes a small batch and nothing for an empty buffer", () => {
    expect(encodeChatTimingBatch("phone", [])).toBeNull();
    const buffer = new ChatTimingBuffer();
    for (const metric of ["open_first_message", "room_switch", "send_visible", "delivery_lag", "tap_response", "wrong_landing"] as const)
      for (let i = 0; i < 40; i++) buffer.add(metric, 9_999, "lb-announcements", "off");
    const body = encodeChatTimingBatch("desktop", buffer.take())!;
    expect(body.length).toBeLessThan(4_096);
    expect(parseChatTimingBatch(body)?.rows).toHaveLength(CHAT_TIMING_MAX_ROWS);
  });
  it("#605: a full batch drops per-path delivery rows before any other timing", () => {
    const buffer = new ChatTimingBuffer();
    for (const metric of ["delivery_lag_ably", "delivery_lag_catchup", "delivery_lag_postgres", "delivery_lag_poll_create"] as const)
      for (let i = 0; i < 40; i++) buffer.add(metric, 100, "main", "on");
    const others = ["open_first_message", "room_switch", "send_visible", "delivery_lag", "tap_response", "wrong_landing", "open_ably_connect", "open_catchup"] as const;
    for (const metric of others) for (let i = 0; i < 40; i++) buffer.add(metric, 100, "main", "on");
    const taken = buffer.take();
    const kept = parseChatTimingBatch(encodeChatTimingBatch("desktop", taken)!)!.rows;
    expect(kept).toHaveLength(CHAT_TIMING_MAX_ROWS);
    const wanted = Math.min(CHAT_TIMING_MAX_ROWS, taken.filter((r) => (others as readonly string[]).includes(r.m)).length);
    expect(kept.filter((r) => (others as readonly string[]).includes(r.m))).toHaveLength(wanted);
  });
  it("#605: per-path rows kept at the cap are a shuffled sample, not the earliest ones", () => {
    const rows = [
      // 55 other rows, at most 7 per metric (the server allows 10 per metric).
      ...Array.from({ length: 55 }, (_, i) => ({ m: (["open_first_message", "room_switch", "send_visible", "delivery_lag", "tap_response", "wrong_landing", "open_ably_connect", "open_catchup"] as const)[i % 8], v: 1, r: "main" as const })),
      ...Array.from({ length: 10 }, (_, i) => ({ m: "delivery_lag_ably" as const, v: i, r: "main" as const })),
    ];
    // A random() that always picks the first slot moves the last rows to the front.
    const kept = parseChatTimingBatch(encodeChatTimingBatch("desktop", rows, () => 0)!)!.rows;
    const ably = kept.filter((r) => r.m === "delivery_lag_ably").map((r) => r.v);
    expect(ably).toHaveLength(5);
    expect(ably).not.toEqual([0, 1, 2, 3, 4]);
    expect(kept.filter((r) => r.m !== "delivery_lag_ably")).toHaveLength(55);
  });
});

describe("server validation", () => {
  const ok = { device: "phone", rows: [{ m: "send_visible", v: 420, r: "main" }] };
  it("accepts a well-formed batch", () => {
    expect(parseChatTimingBatch(JSON.stringify(ok))).toEqual({ device: "phone", rows: [{ m: "send_visible", v: 420, r: "main" }] });
  });
  it("keeps the stream tag (EVENT-STREAM step 3) and rows without one", () => {
    const rows = [
      { m: "send_visible", v: 420, r: "main", s: "on" },
      { m: "delivery_lag", v: 80, r: "main", s: "off" },
      { m: "tap_response", v: 20, r: "main" },
    ];
    expect(parseChatTimingBatch(JSON.stringify({ device: "desktop", rows }))).toEqual({ device: "desktop", rows });
    const buffer = new ChatTimingBuffer();
    buffer.add("tap_response", 12, "main", "on");
    buffer.add("room_switch", 200, "social");
    expect(buffer.take()).toEqual([
      { m: "tap_response", v: 12, r: "main", s: "on" },
      { m: "room_switch", v: 200, r: "social" },
    ]);
  });
  it("accepts the open breakdown (#495)", () => {
    const rows = [
      { m: "open_first_message", v: 2400, r: "main", s: "on" },
      { m: "open_ably_connect", v: 1900, r: "main", s: "on" },
      { m: "open_catchup", v: 2300, r: "main", s: "on" },
    ];
    expect(parseChatTimingBatch(JSON.stringify({ device: "phone", rows }))).toEqual({ device: "phone", rows });
    expect(parseChatTimingBatch(JSON.stringify({ device: "phone", rows: [{ m: "open_catchup", v: 120_001, r: "main" }] }))).toBeNull();
  });
  it("drops rows with a metric name it does not know and keeps the rest (#495)", () => {
    const rows = [
      { m: "send_visible", v: 420, r: "main", s: "on" },
      // A newer page's timing: dropped whatever else it carries, never the whole batch.
      { m: "open_paint_ms", v: 12, r: "main", s: "on" },
      { m: "open_future", v: 999_999, r: "elsewhere", extra: 1 },
      { m: "tap_response", v: 20, r: "main" },
    ];
    expect(parseChatTimingBatch(JSON.stringify({ device: "desktop", rows }))).toEqual({
      device: "desktop",
      rows: [{ m: "send_visible", v: 420, r: "main", s: "on" }, { m: "tap_response", v: 20, r: "main" }],
    });
    // A metric that is not a name at all still rejects the batch.
    expect(parseChatTimingBatch(JSON.stringify({ device: "phone", rows: [{ m: 3, v: 1, r: "main" }, rows[0]] }))).toBeNull();
    // Dropped rows still count toward the row cap.
    const many = Array.from({ length: CHAT_TIMING_MAX_ROWS + 1 }, () => ({ m: "typing", v: 1, r: "main" }));
    expect(parseChatTimingBatch(JSON.stringify({ device: "phone", rows: [rows[0], ...many.slice(1)] }))).toBeNull();
  });
  it.each([
    ["not json", "{"],
    ["array", "[]"],
    ["unknown device", JSON.stringify({ ...ok, device: "tablet" })],
    ["extra top-level field", JSON.stringify({ ...ok, member: "abc" })],
    ["extra row field (text)", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: 1, r: "main", body: "hello" }] })],
    ["unknown stream tag", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: 1, r: "main", s: "yes" }] })],
    ["stream tag carrying text", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: 1, r: "main", s: "alice@example.test" }] })],
    ["only unknown metrics", JSON.stringify({ device: "phone", rows: [{ m: "typing", v: 1, r: "main" }] })],
    ["unknown room", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: 1, r: "Rob's DM" }] })],
    ["fractional value", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: 1.5, r: "main" }] })],
    ["negative value", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: -3, r: "main" }] })],
    ["too large value", JSON.stringify({ device: "phone", rows: [{ m: "tap_response", v: 10_001, r: "main" }] })],
    ["string value", JSON.stringify({ device: "phone", rows: [{ m: "send_visible", v: "5", r: "main" }] })],
    ["no rows", JSON.stringify({ device: "phone", rows: [] })],
    ["too many of one metric", JSON.stringify({ device: "phone", rows: Array.from({ length: CHAT_TIMING_PER_METRIC + 1 }, () => ({ m: "tap_response", v: 1, r: "main" })) })],
    ["too many rows", JSON.stringify({ device: "phone", rows: Array.from({ length: CHAT_TIMING_MAX_ROWS + 1 }, () => ({ m: "tap_response", v: 1, r: "main" })) })],
    ["oversized body", JSON.stringify({ ...ok, pad: "x".repeat(9_000) })],
  ])("rejects %s", (_name, text) => expect(parseChatTimingBatch(text)).toBeNull());
});

describe("rate limit", () => {
  it("allows a burst per key per window", () => {
    const limit = new ChatTimingRateLimit(3, 1000);
    expect([1, 2, 3, 4].map(() => limit.allow("a", 0))).toEqual([true, true, true, false]);
    expect(limit.allow("b", 0)).toBe(true);
    expect(limit.allow("a", 1000)).toBe(true);
  });
  it("stays bounded in memory", () => {
    const limit = new ChatTimingRateLimit(1, 1000, 10);
    for (let i = 0; i < 100; i++) limit.allow(`k${i}`, 0);
    expect((limit as unknown as { hits: Map<string, unknown> }).hits.size).toBeLessThanOrEqual(10);
  });
});

describe("clock and delivery lag", () => {
  it("corrects for a device clock that runs 5 minutes fast", () => {
    const clock = chatClockOffset(1_000_300_000, 1_000_300_200, 1_000_000_100)!;
    expect(clock).toEqual({ offset: -300_000, error: 100 });
    const created = new Date(1_000_000_500).toISOString();
    expect(chatDeliveryLag(created, 1_000_300_800, clock)).toBe(300);
  });
  it("refuses slow round trips and implausible lags", () => {
    expect(chatClockOffset(0, 2_000, 1_000)).toBeNull();
    const clock = { offset: 0, error: 50 };
    expect(chatDeliveryLag(new Date(10_000).toISOString(), 9_000, clock)).toBeNull();
    expect(chatDeliveryLag(new Date(10_000).toISOString(), 9_960, clock)).toBe(0);
    expect(chatDeliveryLag("nope", 9_960, clock)).toBeNull();
    expect(chatDeliveryLag(new Date(10_000).toISOString(), 10_500, null)).toBeNull();
  });
});

describe("wrong landing", () => {
  const pane = { top: 100, bottom: 600, scrollHeight: 3000, scrollTop: 2500, clientHeight: 500 };
  it("is 0 when the unread anchor row is on screen", () => {
    expect(chatLandingDistance(pane, { top: 120, bottom: 160 }, true)).toBe(0);
    expect(chatLandingDistance(pane, { top: 580, bottom: 640 }, true)).toBe(0);
  });
  it("is the gap when the anchor row is off screen or missing", () => {
    expect(chatLandingDistance(pane, { top: 20, bottom: 60 }, true)).toBe(41);
    expect(chatLandingDistance(pane, { top: 900, bottom: 940 }, true)).toBe(301);
    expect(chatLandingDistance(pane, null, true)).toBe(500);
  });
  it("without an anchor, measures the distance from the newest message", () => {
    expect(chatLandingDistance(pane, null, false)).toBe(0);
    expect(chatLandingDistance({ ...pane, scrollTop: 2498 }, null, false)).toBe(0);
    expect(chatLandingDistance({ ...pane, scrollTop: 2000 }, null, false)).toBe(500);
  });
});

describe("when the landing is judged", () => {
  it("judges a room on screen right away", () => {
    expect(chatLandingWhen({ shown: true, covered: false, behindList: false })).toBe("now");
  });
  it("waits for a room under the phone's list to be opened from it", () => {
    expect(chatLandingWhen({ shown: false, covered: false, behindList: true })).toBe("later");
  });
  it("never judges a list covered by a phone's reply panel or search, or a room behind a DM", () => {
    expect(chatLandingWhen({ shown: true, covered: true, behindList: false })).toBe("never");
    expect(chatLandingWhen({ shown: false, covered: false, behindList: false })).toBe("never");
  });
  it("a list never laid out reads as the whole room off (why a covered list must not be judged)", () => {
    // 80 rows at scrollTop 0, the unread thread's parent near the bottom.
    const unlaid = { top: 57, bottom: 784, scrollHeight: 8438, scrollTop: 0, clientHeight: 727 };
    expect(chatLandingDistance(unlaid, { top: 6900, bottom: 7000 }, true)).toBeGreaterThan(6000);
    expect(chatLandingDistance(unlaid, null, false)).toBe(7711);
  });
});

describe("page open start and hidden spells (#490)", () => {
  it("starts a prerendered page when it was shown, any other page at its start", () => {
    expect(chatPageOpenStart(4200.5)).toBe(4200.5);
    expect(chatPageOpenStart(0)).toBe(0);
    expect(chatPageOpenStart(undefined)).toBe(0);
    expect(chatPageOpenStart(Number.NaN)).toBe(0);
    expect(chatPageOpenStart("12")).toBe(0);
  });
  it("finds the last time the browser recorded the page hidden, -1 when never", () => {
    expect(chatLastHiddenAt([])).toBe(-1);
    expect(chatLastHiddenAt([{ name: "visible", startTime: 0 }])).toBe(-1);
    // Loaded in a background tab: the first entry says hidden at the page's start.
    expect(chatLastHiddenAt([{ name: "hidden", startTime: 0 }, { name: "visible", startTime: 41000 }])).toBe(0);
    expect(
      chatLastHiddenAt([
        { name: "visible", startTime: 0 },
        { name: "hidden", startTime: 300 },
        { name: "visible", startTime: 40000 },
        { name: "hidden", startTime: 39000 },
      ]),
    ).toBe(39000);
  });
});

describe("page open breakdown (#495)", () => {
  const open = { start: 1000, room: "main" as const };
  const none = new Set<never>();
  it("times each step from the open's start, for the opened room", () => {
    expect(chatOpenPhases(open, { ably: 2900.4, catchUp: { main: 3400, social: 1500 } }, -1, none)).toEqual([
      { metric: "open_ably_connect", value: 1900.4 },
      { metric: "open_catchup", value: 2400 },
    ]);
  });
  it("sends no row for a step that has not happened (no zero placeholder)", () => {
    expect(chatOpenPhases(open, { catchUp: {} }, -1, none)).toEqual([]);
    expect(chatOpenPhases(open, { ably: 1800, catchUp: { social: 1500 } }, -1, none)).toEqual([
      { metric: "open_ably_connect", value: 800 },
    ]);
  });
  it("sends each step once", () => {
    const marks = { ably: 1800, catchUp: { main: 2000 } };
    expect(chatOpenPhases(open, marks, -1, new Set(["open_ably_connect"] as const))).toEqual([
      { metric: "open_catchup", value: 1000 },
    ]);
    expect(chatOpenPhases(open, marks, -1, new Set(["open_ably_connect", "open_catchup"] as const))).toEqual([]);
  });
  it("skips everything once the page has been hidden since it was shown (#490)", () => {
    const marks = { ably: 1800, catchUp: { main: 2000 } };
    expect(chatOpenPhases(open, marks, 1000, none)).toEqual([]);
    expect(chatOpenPhases(open, marks, 1500, none)).toEqual([]);
    // Hidden only before it was shown (a prerendered page): still timed.
    expect(chatOpenPhases(open, marks, 999, none)).toHaveLength(2);
  });
  it("skips a step from before the page was shown or past the longest open kept", () => {
    expect(chatOpenPhases(open, { ably: 400, catchUp: { main: 1000 } }, -1, none)).toEqual([
      { metric: "open_catchup", value: 0 },
    ]);
    expect(chatOpenPhases(open, { ably: 121_001, catchUp: { main: Number.NaN } }, -1, none)).toEqual([]);
  });
  it("fits a full page batch with the breakdown under the database's 60-row cap", () => {
    const buffer = new ChatTimingBuffer();
    for (const metric of ["room_switch", "send_visible", "delivery_lag", "tap_response", "wrong_landing"] as const)
      for (let i = 0; i < 40; i++) buffer.add(metric, 1, "main", "on");
    for (const metric of ["open_first_message", "open_ably_connect", "open_catchup"] as const)
      expect(buffer.add(metric, 2_000, "main", "on")).toBe(true);
    const body = encodeChatTimingBatch("phone", buffer.take())!;
    expect(CHAT_TIMING_MAX_ROWS).toBe(60);
    expect(parseChatTimingBatch(body)?.rows).toHaveLength(53);
  });
});

describe("delivery path breakdown (#605)", () => {
  it("maps every known chat-room-event via value to its per-path metric and ignores missing/unknown values", () => {
    expect(chatDeliveryPathMetric("ably")).toBe("delivery_lag_ably");
    expect(chatDeliveryPathMetric("catchup")).toBe("delivery_lag_catchup");
    expect(chatDeliveryPathMetric("postgres")).toBe("delivery_lag_postgres");
    expect(chatDeliveryPathMetric("poll_create")).toBe("delivery_lag_poll_create");
    for (const via of CHAT_DELIVERY_VIAS) {
      const metric = chatDeliveryPathMetric(via);
      expect(metric).not.toBeNull();
      expect(CHAT_TIMING_DELIVERY_PATHS).toContain(metric);
      expect(CHAT_TIMING_METRICS).toContain(metric);
      expect(CHAT_TIMING_MAX[metric!]).toBe(CHAT_TIMING_MAX.delivery_lag);
      expect(chatTimingTagIsWindow(metric!)).toBe(false);
      expect(chatTimingTagWaits(metric!)).toBe(false);
    }
    for (const missing of [undefined, null, "", "stream", "updates", "poll", "unknown", 42, {}, "toString", "__proto__"])
      expect(chatDeliveryPathMetric(missing)).toBeNull();
  });

  it("buffers and validates the delivery path metrics with the same max and tags as delivery_lag", () => {
    const buffer = new ChatTimingBuffer();
    buffer.add("delivery_lag", 310, "main", "on", false);
    buffer.add("delivery_lag_ably", 310, "main", "on", false);
    buffer.add("delivery_lag_catchup", 450, "main", "on", true);
    buffer.add("delivery_lag_postgres", 280, "social", "off", false);
    buffer.add("delivery_lag_poll_create", 120, "social", "off", false);
    const rows = buffer.take();
    expect(rows).toEqual([
      { m: "delivery_lag", v: 310, r: "main", s: "on" },
      { m: "delivery_lag_ably", v: 310, r: "main", s: "on" },
      { m: "delivery_lag_catchup", v: 450, r: "main", s: "on", a: "back" },
      { m: "delivery_lag_postgres", v: 280, r: "social", s: "off" },
      { m: "delivery_lag_poll_create", v: 120, r: "social", s: "off" },
    ]);
    expect(parseChatTimingBatch(JSON.stringify({ device: "desktop", rows }))).toEqual({ device: "desktop", rows });
    for (const metric of CHAT_TIMING_DELIVERY_PATHS) {
      expect(buffer.add(metric, CHAT_TIMING_MAX.delivery_lag + 1, "main", "on")).toBe(false);
      expect(
        parseChatTimingBatch(JSON.stringify({ device: "phone", rows: [{ m: metric, v: CHAT_TIMING_MAX.delivery_lag + 1, r: "main" }] })),
      ).toBeNull();
    }
  });
});
