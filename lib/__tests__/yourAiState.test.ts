import { readFile } from "node:fs/promises";
import { describe, expect, it, vi } from "vitest";
import * as accessMod from "@/lib/bringAi/access";
import * as stateMod from "@/lib/bringAi/yourAiState";
import type { RoomSwitchUpdate, YourAiStatus } from "@/lib/bringAi/yourAiState";

const { canOpenYourAiPage } = accessMod;
const { createRoomSwitchQueue, displayRooms, formatLastSeen, resolveYourAiScreen } = stateMod;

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

// Point 5: wrong host redirect in production only when audience is on
describe("Review C point 5: yourAiCanonicalRedirect", () => {
  it("redirects wrong host in production when audience is on, and stays null when off or non-prod", () => {
    const fn = (accessMod as Record<string, unknown>).yourAiCanonicalRedirect as
      | ((host: string | null, audience: string | undefined, vercelEnv: string | undefined) => string | null)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(fn!("www.longboardai.com", "members", "production")).toBe("https://chat.robbooker.com/chat/your-ai");
    expect(fn!("www.longboardai.com", "admins", "production")).toBe("https://chat.robbooker.com/chat/your-ai");
    expect(fn!("chat.robbooker.com", "members", "production")).toBeNull();
    expect(fn!("www.longboardai.com", undefined, "production")).toBeNull();
    expect(fn!("www.longboardai.com", "members", "preview")).toBeNull();
  });
});

describe("resolveYourAiScreen", () => {
  it("lands on the right screen when opening the page (Point 8: sessionStorage waiting only)", () => {
    const resolve = resolveYourAiScreen as (
      status: YourAiStatus,
      current: stateMod.YourAiScreen | null,
      waitingActive?: boolean,
    ) => stateMod.YourAiScreen;
    expect(resolve(baseStatus(), null, false)).toBe("intro");
    // Point 8: named but no waiting note in sessionStorage -> intro (not waiting!)
    expect(resolve(baseStatus({ name: "Robin", connected: false }), null, false)).toBe("intro");
    // With active waiting note in sessionStorage -> waiting
    expect(resolve(baseStatus({ name: "Robin", connected: false }), null, true)).toBe("waiting");
    expect(resolve(baseStatus({ name: "Robin", connected: true }), null, false)).toBe("settings");
    expect(
      resolve(baseStatus({ name: "Robin", connected: false, lapsed: true, connectedApp: "Grok Bot" }), null, false),
    ).toBe("settings");
  });

  it("shows a paused AI its Resume button even when nothing is connected", () => {
    for (const pause of [{ paused: true }, { adminPaused: true }])
      expect(resolveYourAiScreen(baseStatus({ name: "Robin", ...pause }), null)).toBe("settings");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin" }), "settings")).toBe("intro");
  });

  it("Point 8: isWaitingActive expires after one hour", () => {
    const isWaitingActive = (stateMod as Record<string, unknown>).isWaitingActive as
      | ((raw: string | null, now?: number) => boolean)
      | undefined;
    expect(typeof isWaitingActive).toBe("function");
    const now = 1_700_000_000_000;
    expect(isWaitingActive!(String(now - 30 * 60 * 1000), now)).toBe(true);
    expect(isWaitingActive!(String(now - 61 * 60 * 1000), now)).toBe(false);
    expect(isWaitingActive!(null, now)).toBe(false);
  });

  it("Point 7: waiting advances to connected, or to settings when paused, adminPaused, or lapsed", () => {
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: false }), "waiting")).toBe("waiting");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", connected: true }), "waiting")).toBe("connected");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", paused: true }), "waiting")).toBe("settings");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", adminPaused: true }), "waiting")).toBe("settings");
    expect(resolveYourAiScreen(baseStatus({ name: "Robin", lapsed: true }), "waiting")).toBe("settings");
  });

  it("returns to intro if disconnected remotely from settings or connected", () => {
    expect(resolveYourAiScreen(baseStatus({ connected: false }), "settings")).toBe("intro");
    expect(resolveYourAiScreen(baseStatus({ connected: false }), "connected")).toBe("intro");
  });
});

// Point 4: limited sign-in detection
describe("Review C point 4: isLimitedSignIn", () => {
  it("detects connected, non-lapsed status with no rooms", () => {
    const fn = (stateMod as Record<string, unknown>).isLimitedSignIn as
      | ((status: YourAiStatus) => boolean)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(fn!(baseStatus({ connected: true, rooms: [] }))).toBe(true);
    expect(fn!(baseStatus({ connected: true, lapsed: true, rooms: [] }))).toBe(false);
    expect(fn!(baseStatus({ connected: true, rooms: ["social"] }))).toBe(false);
    expect(fn!(baseStatus({ connected: false, rooms: [] }))).toBe(false);
  });
});

// Point 10: unnamed app formatting
describe("Review C point 10: formatConnectedApp", () => {
  it("formats unnamed ai_... (host) as 'an app at <host>' and hides raw ai_ ids", () => {
    const fn = (stateMod as Record<string, unknown>).formatConnectedApp as
      | ((raw: string | null | undefined) => string | null)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(fn!("Grok Bot")).toBe("Grok Bot");
    expect(fn!("ai_FvXp1234567890 (example.test)")).toBe("an app at example.test");
    expect(fn!("ai_FvXp1234567890")).toBeNull();
    expect(fn!(null)).toBeNull();
  });
});

// Point 11: valid CSS in ChatProfileSettings.module.css
describe("Review C point 11: valid CSS font declaration", () => {
  it("does not use invalid font shorthand ending in inherit", async () => {
    const css = await readFile("components/chat/ChatProfileSettings.module.css", "utf8");
    expect(css).not.toMatch(/font\s*:[^;]+\s+inherit\b/);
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

describe("createRoomSwitchQueue (Review C points 1 and 2)", () => {
  it("Point 1: merges pending room changes onto fresh status before saving so another device's change is not overwritten", async () => {
    const sent: string[][] = [];
    const fetchStatus = vi.fn(async () => ({ ok: true as const, disabledRooms: ["social"] }));
    const send = vi.fn(async (disabled: string[]) => {
      sent.push([...disabled]);
      return { ok: true as const, disabledRooms: [...disabled] };
    });
    const updates: RoomSwitchUpdate[] = [];
    // This tab still thinks disabledRooms is [], while another tab already disabled "social".
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: { fetchStatus: typeof fetchStatus; send: typeof send },
      onUpdate: (u: RoomSwitchUpdate) => void,
    ) => ReturnType<typeof createRoomSwitchQueue>)([], { fetchStatus, send }, (u) => updates.push(u));

    queue.toggle("gainers");
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(fetchStatus).toHaveBeenCalledTimes(1);
    expect(sent).toEqual([["social", "gainers"]]);
    expect(queue.current()).toEqual(["social", "gainers"]);
  });

  it("Point 2: after a failed save, fetches fresh status and shows truth; if that fails too, disables switches with 'Could not check. Try again.'", async () => {
    let statusCalls = 0;
    const fetchStatus = vi.fn(async () => {
      statusCalls += 1;
      if (statusCalls === 1) return { ok: true as const, disabledRooms: [] };
      if (statusCalls === 2) return { ok: true as const, disabledRooms: ["main"] };
      return { ok: false as const, error: "offline" };
    });
    const send = vi.fn(async () => ({ ok: false as const, error: "Could not save right now." }));
    const updates: Array<RoomSwitchUpdate & { uncertain?: boolean }> = [];
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: { fetchStatus: typeof fetchStatus; send: typeof send },
      onUpdate: (u: RoomSwitchUpdate & { uncertain?: boolean }) => void,
    ) => ReturnType<typeof createRoomSwitchQueue>)([], { fetchStatus, send }, (u) => updates.push(u));

    // First failure: re-fetches truth (["main"]) and shows error, not uncertain.
    queue.toggle("social");
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(queue.current()).toEqual(["main"]);
    expect(updates.at(-1)).toEqual({
      disabledRooms: ["main"],
      error: "Could not save right now.",
      saving: false,
      uncertain: false,
    });

    // Second failure where fetchStatus also fails: uncertain = true, "Could not check. Try again."
    queue.toggle("gainers");
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)?.uncertain).toBe(true);
    expect(updates.at(-1)?.error).toBe("Could not check. Try again.");
  });

  it("tells about a failed change even when the next tap is saved right after it", async () => {
    const updates: Array<{ disabledRooms: string[]; error: string | null }> = [];
    let server: string[] = [];
    let first = true;
    const queue = createRoomSwitchQueue(
      [],
      {
        fetchStatus: async () => ({ ok: true, disabledRooms: server }),
        send: async (rooms) => {
          if (first) {
            first = false;
            return { ok: false, error: "Could not save room setting. Try again." };
          }
          server = rooms;
          return { ok: true, disabledRooms: rooms };
        },
      },
      (u) => updates.push(u),
    );
    queue.toggle("social");
    queue.toggle("gainers");
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)).toMatchObject({
      disabledRooms: ["gainers"],
      error: "Could not save room setting. Try again.",
    });
    queue.toggle("social");
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)).toMatchObject({ disabledRooms: ["gainers", "social"], error: null });
  });

  it("Point 2: flushOnUnload sends once with keepalive when changes are pending or in flight", async () => {
    let resolveSend!: (v: { ok: true; disabledRooms: string[] }) => void;
    const fetchStatus = vi.fn(async () => ({ ok: true as const, disabledRooms: [] }));
    const send = vi.fn(
      () =>
        new Promise<{ ok: true; disabledRooms: string[] }>((resolve) => {
          resolveSend = resolve;
        }),
    );
    const keepalive = vi.fn();
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: { fetchStatus: typeof fetchStatus; send: typeof send },
      onUpdate: (u: RoomSwitchUpdate) => void,
    ) => ReturnType<typeof createRoomSwitchQueue> & { flushOnUnload?: (fn: (rooms: string[]) => void) => void })(
      [],
      { fetchStatus, send },
      () => {},
    );

    queue.toggle("social");
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    expect(typeof queue.flushOnUnload).toBe("function");
    queue.flushOnUnload!(keepalive);
    expect(keepalive).toHaveBeenCalledWith(["social"]);
    resolveSend({ ok: true, disabledRooms: ["social"] });
  });
});
