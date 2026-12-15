import { beforeEach, describe, expect, it, vi } from "vitest";

type Reply = { data: unknown; error: unknown };
type Call = { table: string; filters: string[] };

const state: { calls: Call[]; reply: (table: string) => Reply | Promise<Reply>; configured: boolean } = {
  calls: [],
  reply: () => ({ data: [], error: null }),
  configured: true,
};

function fakeDb() {
  return {
    from(table: string) {
      const call: Call = { table, filters: [] };
      state.calls.push(call);
      const builder: Record<string, unknown> = {};
      for (const method of ["select", "eq", "is", "in", "gte", "gt", "order", "limit", "abortSignal"]) {
        builder[method] = (...args: unknown[]) => {
          if (method !== "abortSignal") call.filters.push(`${method}:${args.map(String).join(",")}`);
          return builder;
        };
      }
      builder.then = (resolve: (value: Reply) => unknown, reject: (reason: unknown) => unknown) =>
        Promise.resolve(state.reply(table)).then(resolve, reject);
      return builder;
    },
  };
}

vi.mock("@/lib/chatAdmin", () => ({
  createChatAdminClient: () => (state.configured ? fakeDb() : null),
}));

import {
  buildWebinarFacts,
  loadMemberHelperSchedule,
  loadMemberLiveRooms,
  resetHelperWebinarCaches,
} from "@/lib/chatHelperWebinars";

const SERIES = [
  { id: "s-club", room_slug: "club", title: "Booker Stock Club Live", weekdays: [1], start_time: "07:00:00", duration_minutes: 60, timezone: "America/Chicago", starts_on: "2026-01-01", ends_on: null, active: true },
  { id: "s-ss", room_slug: "shortscout", title: "Mastermind Live Trading", weekdays: [1, 2, 3], start_time: "07:15:00", duration_minutes: 60, timezone: "America/Chicago", starts_on: "2026-01-01", ends_on: null, active: true },
  { id: "s-admins", room_slug: "admins", title: "Admin Sync", weekdays: [2], start_time: "09:00:00", duration_minutes: 30, timezone: "America/Chicago", starts_on: "2026-01-01", ends_on: null, active: true },
];
const DATES = [
  { id: "d1", series_id: "s-club", room_slug: "club", kind: "cancelled", on_date: "2026-12-21", start_time: null, duration_minutes: null, title: null },
  { id: "d2", series_id: null, room_slug: "shortscout", kind: "extra", on_date: "2026-12-17", start_time: "18:00:00", duration_minutes: 45, title: "Mastermind Year-End Special" },
];
const NOW = new Date("2026-12-15T14:00:00Z");

function tables(table: string): Reply {
  if (table === "chat_webinar_series") return { data: SERIES, error: null };
  if (table === "chat_webinar_dates") return { data: DATES, error: null };
  if (table === "chat_stage_broadcasts") return { data: [{ room_slug: "club" }, { room_slug: "shortscout" }, { room_slug: "admins" }], error: null };
  return { data: [], error: null };
}

beforeEach(() => {
  resetHelperWebinarCaches();
  state.calls = [];
  state.reply = tables;
  state.configured = true;
});

describe("Booker Bot webinar reads", () => {
  it("reads the schedule once for everyone and gives each member only their own rooms", async () => {
    const clubMember = await loadMemberHelperSchedule(["gainers", "club"], NOW);
    const ssMember = await loadMemberHelperSchedule(["shortscout", "social"], NOW);
    const admin = await loadMemberHelperSchedule(["club", "shortscout", "admins"], NOW);

    // One read of each table, however many members ask within the cache time.
    expect(state.calls.map((c) => c.table).sort()).toEqual(["chat_webinar_dates", "chat_webinar_series"]);
    // No member's rooms are part of the shared read.
    expect(state.calls.flatMap((c) => c.filters).some((f) => f.startsWith("in:"))).toBe(false);
    expect(state.calls.find((c) => c.table === "chat_webinar_dates")?.filters).toContain("gte:on_date,2026-12-13");

    expect(clubMember.ok && clubMember.items.map((i) => i.name)).toEqual(["Booker Stock Club Live"]);
    expect(ssMember.ok && ssMember.items.map((i) => i.name)).toEqual(["Mastermind Live Trading", "Mastermind Year-End Special"]);
    expect(admin.ok && admin.items.map((i) => i.name).sort()).toEqual(["Booker Stock Club Live", "Mastermind Live Trading", "Mastermind Year-End Special"]);

    const clubFacts = buildWebinarFacts(clubMember.ok ? clubMember.items : [], ["gainers", "club"], NOW, new Set<string>());
    expect(clubFacts).toContain("Next: Monday, December 28 at 7:00 AM Central.");
    expect(clubFacts).not.toContain("Mastermind");
    expect(clubFacts).not.toContain("Admin Sync");
  });

  it("a member with no webinar rooms costs no read at all", async () => {
    expect(await loadMemberHelperSchedule(["gainers", "admins"], NOW)).toEqual({ ok: true, items: [] });
    expect(await loadMemberLiveRooms(["gainers", "admins"])).toEqual({ ok: true, liveRooms: new Set<string>() });
    expect(state.calls).toHaveLength(0);
  });

  it("reads the live rooms once and never hands a member a room they cannot open", async () => {
    const clubMember = await loadMemberLiveRooms(["gainers", "club"]);
    const admin = await loadMemberLiveRooms(["club", "shortscout", "admins"]);
    expect(state.calls.map((c) => c.table)).toEqual(["chat_stage_broadcasts"]);
    expect(state.calls[0].filters).toContain("is:ended_at,null");
    expect(clubMember).toEqual({ ok: true, liveRooms: new Set<string>(["club"]) });
    expect(admin).toEqual({ ok: true, liveRooms: new Set<string>(["club", "shortscout"]) });
  });

  it("a failed read is ok:false, never a throw, and is not remembered", async () => {
    state.reply = () => ({ data: null, error: { message: "boom" } });
    expect(await loadMemberHelperSchedule(["club"], NOW)).toEqual({ ok: false });
    expect(await loadMemberLiveRooms(["club"])).toEqual({ ok: false });
    state.reply = () => Promise.reject(new Error("network"));
    expect(await loadMemberHelperSchedule(["club"], NOW)).toEqual({ ok: false });
    expect(await loadMemberLiveRooms(["club"])).toEqual({ ok: false });
    state.configured = false;
    expect(await loadMemberHelperSchedule(["club"], NOW)).toEqual({ ok: false });
    state.configured = true;
    state.reply = tables;
    const again = await loadMemberHelperSchedule(["club"], NOW);
    expect(again.ok && again.items).toHaveLength(1);
  });

  it("falls back to the last good schedule when a later read fails", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-12-15T14:00:00Z"));
      const first = await loadMemberHelperSchedule(["club"], NOW);
      expect(first.ok).toBe(true);
      vi.setSystemTime(new Date("2026-12-15T14:02:00Z"));
      state.reply = () => ({ data: null, error: { message: "boom" } });
      const stale = await loadMemberHelperSchedule(["club"], NOW);
      expect(stale.ok && stale.items.map((i) => i.name)).toEqual(["Booker Stock Club Live"]);
      vi.setSystemTime(new Date("2026-12-15T14:30:00Z"));
      expect(await loadMemberHelperSchedule(["club"], NOW)).toEqual({ ok: false });
    } finally {
      vi.useRealTimers();
    }
  });
});
