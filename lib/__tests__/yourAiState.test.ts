import { describe, expect, it, vi } from "vitest";
import { canOpenYourAiPage } from "@/lib/bringAi/access";
import {
  createRoomSwitchQueue,
  displayRooms,
  formatLastSeen,
  resolveYourAiScreen,
  type RoomSwitchUpdate,
  type YourAiStatus,
} from "@/lib/bringAi/yourAiState";

const baseStatus = (overrides: Partial<YourAiStatus> = {}): YourAiStatus => ({
  name: null,
  owner: "Dana",
  rooms: ["social", "main", "gainers", "club"],
  disabledRooms: [],
  paused: false,
  adminPaused: false,
  connected: false,
  lastSeen: null,
  ...overrides,
});

describe("canOpenYourAiPage", () => {
  const access = (extra: Partial<{ longboard: boolean; shortscout: boolean; admin: boolean; member: string[]; botRooms: string[] }> = {}) => ({
    longboard: true,
    shortscout: false,
    admin: false,
    ...extra,
  });

  it("stays off when BRING_AI_AUDIENCE is unset or unknown", () => {
    expect(canOpenYourAiPage({ access: access({ admin: true }) }, undefined)).toBe(false);
    expect(canOpenYourAiPage({ access: access({ admin: true }) }, "off")).toBe(false);
  });

  it("limits admins audience to admins only", () => {
    expect(canOpenYourAiPage({ access: access({ admin: true }) }, "admins")).toBe(true);
    expect(canOpenYourAiPage({ access: access({ admin: false }) }, "admins")).toBe(false);
  });

  it("opens for signed-in members when audience is members, excluding bots and api tokens", () => {
    expect(canOpenYourAiPage({ access: access() }, "members")).toBe(true);
    expect(canOpenYourAiPage({ access: access({ longboard: false, member: ["club-room"] }) }, "members")).toBe(true);
    expect(canOpenYourAiPage({ access: access({ botRooms: ["social"] }) }, "members")).toBe(false);
    expect(canOpenYourAiPage({ access: access(), apiToken: true }, "members")).toBe(false);
    expect(canOpenYourAiPage({ access: access(), agent: { id: "a1" } }, "members")).toBe(false);
  });
});

describe("resolveYourAiScreen", () => {
  it("lands on the right screen when opening the page", () => {
    expect(resolveYourAiScreen(baseStatus(), null)).toBe("intro");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: false }), null)).toBe("waiting");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: true }), null)).toBe("settings");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: false, lapsed: true, connectedApp: "Grok Bot" }), null)).toBe("settings");
  });

  it("shows a paused AI its Resume button even when nothing is connected", () => {
    for (const pause of [{ paused: true }, { adminPaused: true }])
      expect(resolveYourAiScreen(baseStatus({ name: "Robin", ...pause }), null)).toBe("settings");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin" }), "settings")).toBe("intro");
  });

  it("does not wait for a sign-in after a disconnect", () => {
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", lastSeen: "2026-12-27T10:00:00Z" }), null)).toBe("intro");
  });

  it("advances waiting to connected when connected turns true", () => {
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: false }), "waiting")).toBe("waiting");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: true }), "waiting")).toBe("connected");
  });

  it("returns to intro if disconnected remotely from settings or connected", () => {
    expect(resolveYourAiScreen(baseStatus({ connected: false }), "settings")).toBe("intro");
    expect(resolveYourAiScreen(baseStatus({ connected: false }), "connected")).toBe("intro");
  });
});

describe("displayRooms and formatLastSeen", () => {
  it("maps known slugs to room display names and skips unknown slugs", () => {
    expect(displayRooms(["social", "main", "club", "not-a-room"])).toEqual([
      { slug: "social", label: "Social" },
      { slug: "main", label: "LB" },
      { slug: "club", label: "Booker Stock Club" },
    ]);
  });

  it("formats lastSeen cleanly", () => {
    const now = Date.parse("2026-12-27T12:00:00Z");
    expect(formatLastSeen(null, now)).toBe("Not seen yet");
    expect(formatLastSeen("2026-12-27T11:59:40Z", now)).toBe("Last seen just now");
    expect(formatLastSeen("2026-12-27T11:56:00Z", now)).toBe("Last seen 4 minutes ago");
    expect(formatLastSeen("2026-12-27T10:00:00Z", now)).toBe("Last seen 2 hours ago");
  });
});

describe("createRoomSwitchQueue", () => {
  it("applies two quick taps optimistically and sends full lists one request at a time", async () => {
    const sent: string[][] = [];
    const resolvers: Array<(v: { ok: true; disabledRooms: string[] }) => void> = [];
    const send = vi.fn(
      (disabled: string[]) =>
        new Promise<{ ok: true; disabledRooms: string[] }>((resolve) => {
          sent.push([...disabled]);
          resolvers.push(resolve);
        }),
    );
    const updates: RoomSwitchUpdate[] = [];
    const queue = createRoomSwitchQueue([], send, (u) => updates.push(u));

    queue.toggle("social");
    queue.toggle("main");

    // Optimistic state reflects both taps right away, while only one request is in flight.
    expect(queue.current()).toEqual(["social", "main"]);
    expect(sent).toEqual([["social"]]);

    // Finish first request: queue immediately sends the coalesced full list.
    resolvers[0]({ ok: true, disabledRooms: ["social"] });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(["social", "main"]);

    // Finish second request: settled with both rooms disabled.
    resolvers[1]({ ok: true, disabledRooms: ["social", "main"] });
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(queue.current()).toEqual(["social", "main"]);
    expect(updates.at(-1)).toEqual({ disabledRooms: ["social", "main"], error: null, saving: false });
  });

  it("restores the last confirmed list with an error sentence when saving fails", async () => {
    const updates: RoomSwitchUpdate[] = [];
    const queue = createRoomSwitchQueue(
      ["shortscout"],
      async () => ({ ok: false, error: "Could not save right now." }),
      (u) => updates.push(u),
    );

    queue.toggle("social");
    expect(updates[0]).toEqual({ disabledRooms: ["shortscout", "social"], error: null, saving: true });

    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(queue.current()).toEqual(["shortscout"]);
    expect(updates.at(-1)).toEqual({
      disabledRooms: ["shortscout"],
      error: "Could not save right now.",
      saving: false,
    });
  });

  it("does not revert a newer tap if an earlier in-flight request fails", async () => {
    const sent: string[][] = [];
    const resolvers: Array<(v: { ok: true; disabledRooms: string[] } | { ok: false; error: string }) => void> = [];
    const send = vi.fn(
      (disabled: string[]) =>
        new Promise<{ ok: true; disabledRooms: string[] } | { ok: false; error: string }>((resolve) => {
          sent.push([...disabled]);
          resolvers.push(resolve);
        }),
    );
    const updates: RoomSwitchUpdate[] = [];
    const queue = createRoomSwitchQueue([], send, (u) => updates.push(u));

    queue.toggle("social");
    queue.toggle("gainers");
    expect(sent).toEqual([["social"]]);

    // First request fails, second request still flushes with both rooms.
    resolvers[0]({ ok: false, error: "Temporary failure" });
    await vi.waitFor(() => expect(sent).toHaveLength(2));
    expect(sent[1]).toEqual(["social", "gainers"]);

    resolvers[1]({ ok: true, disabledRooms: ["social", "gainers"] });
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(queue.current()).toEqual(["social", "gainers"]);
    expect(updates.at(-1)?.error).toBeNull();
  });
});
