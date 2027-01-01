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
    expect(fn!("www.longboardai.com", "members", "production")).toBe("https://chat.robbooker.com/chat/your-bot");
    expect(fn!("www.longboardai.com", "admins", "production")).toBe("https://chat.robbooker.com/chat/your-bot");
    expect(fn!("chat.robbooker.com", "members", "production")).toBeNull();
    expect(fn!("app.robbooker.com", "members", "production")).toBeNull();
    expect(fn!("app.robbooker.com.evil.test", "members", "production")).toBe("https://chat.robbooker.com/chat/your-bot");
    expect(fn!("tv.robbooker.com", "members", "production")).toBe("https://chat.robbooker.com/chat/your-bot");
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
    // Signed in while the page was away: the Connected screen, unless something is off
    expect(resolve(baseStatus({ name: "Robin", connected: true }), null, true)).toBe("connected");
    for (const off of [{ paused: true }, { adminPaused: true }, { lapsed: true }])
      expect(resolve(baseStatus({ name: "Robin", connected: true, ...off }), null, true)).toBe("settings");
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

// Point 10 & Second review point 5: unnamed app formatting + cleanAppName
describe("Review C point 10 & Second review point 5: formatConnectedApp and cleanAppName", () => {
  it("formats unnamed ai_... (host) as 'an app at <host>', blocks nested parens spoofing, and cleans control/bidi chars", () => {
    const fn = (stateMod as Record<string, unknown>).formatConnectedApp as
      | ((raw: string | null | undefined) => string | null)
      | undefined;
    const clean = (stateMod as Record<string, unknown>).cleanAppName as
      | ((raw: string | null | undefined) => string)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(typeof clean).toBe("function");
    expect(fn!("Grok Bot")).toBe("Grok Bot");
    // What the server sends for a real Grok Bot: the name it gave itself and the addresses it registered.
    for (const raw of ["Cursor", "Cursor (www.cursor.com)", "Cursor (localhost:8787, www.cursor.com)"])
      expect(fn!(raw)).toBe("Grok Bot (Cursor)");
    for (const raw of ["Cursor (evil.test)", "Cursor (evil.test, www.cursor.com)", "Cursor (www.cursor.com.evil.test)"])
      expect(fn!(raw)).toBe(raw);
    expect(fn!("Cursor Pro")).toBe("Cursor Pro");
    // Muse: only Muse's own address becomes "Muse"; any other address stays next to its name.
    expect(stateMod.MUSE_CALLBACK).toBe("https://agent.meta.ai/api/hatch/oauth/callback");
    for (const raw of ["Muse", "Muse (agent.meta.ai)"]) expect(fn!(raw)).toBe("Muse");
    for (const raw of [
      "Muse (evil.test)",
      "Muse (evil.test, agent.meta.ai)",
      "Muse (agent.meta.ai, evil.test)",
      "Muse (agent.meta.ai.evil.test)",
      "Muse (localhost:8787, agent.meta.ai)",
      "Muse Pro",
    ])
      expect(fn!(raw)).toBe(raw);
    expect(stateMod.isMuseConnectedApp("Muse (agent.meta.ai)")).toBe(true);
    expect(stateMod.isMuseConnectedApp("Muse")).toBe(true);
    expect(stateMod.isMuseConnectedApp("Muse (evil.test)")).toBe(false);
    expect(stateMod.isMuseConnectedApp("Cursor (www.cursor.com)")).toBe(false);
    expect(stateMod.isMuseConnectedApp(null)).toBe(false);
    expect(stateMod.noWakeWaitingLine("Robin", "Muse (agent.meta.ai)")).toBe("Muse checks every 15 minutes or so.");
    expect(stateMod.noWakeWaitingLine("Robin", "Muse")).toBe("Muse checks every 15 minutes or so.");
    // Twenty minutes of waiting without a check: say so. Only for Muse, which has a schedule.
    const asked = "2026-12-28T15:20:00Z";
    const at = (minutes: number) => Date.parse(asked) + minutes * 60_000;
    expect(stateMod.isMuseCheckLate("Muse", asked, null, at(19))).toBe(false);
    expect(stateMod.isMuseCheckLate("Muse", asked, null, at(20))).toBe(true);
    expect(stateMod.isMuseCheckLate("Muse", asked, "2026-12-28T15:19:00Z", at(20))).toBe(true);
    expect(stateMod.isMuseCheckLate("Muse", asked, new Date(at(190)).toISOString(), at(200))).toBe(false);
    // It checked once after the member wrote, then stopped
    expect(stateMod.isMuseCheckLate("Muse", asked, new Date(at(11)).toISOString(), at(200))).toBe(true);
    expect(stateMod.isMuseCheckLate("Muse", "", null, at(200))).toBe(false);
    expect(stateMod.isMuseCheckLate("Grok Bot", asked, null, at(200))).toBe(false);
    expect(stateMod.noWakeWaitingLine("Robin", "Muse", { lastSeen: null })).toBe(
      "Muse has not checked the Booker App yet. Send Muse the message that starts its checks.",
    );
    expect(stateMod.noWakeWaitingLine("Robin", "Muse", { lastSeen: new Date(Date.now() - 3 * 3_600_000).toISOString() })).toBe(
      "Muse last checked the Booker App 3 hours ago. Send Muse the message that starts its checks.",
    );
    expect(stateMod.noWakeWaitingLine("Robin", "Muse (evil.test)")).toBe(
      "Robin will see this the next time it checks the Booker App.",
    );
    expect(stateMod.noWakeWaitingLine("Robin", "Grok Bot")).toBe(
      "Robin will see this the next time it checks the Booker App.",
    );
    expect(fn!("ai_FvXp1234567890 (example.test)")).toBe("an app at example.test");
    expect(fn!("ai_FvXp1234567890")).toBeNull();
    expect(fn!(null)).toBeNull();
    expect(fn!("ai_x (claude.ai) (evil.test)")).not.toBe("an app at claude.ai");
    expect(fn!("ai_x (claude.ai (evil.test)")).not.toBe("an app at claude.ai");
    expect(fn!("https://grok.com/client.json")).toBe("grok.com");
    expect(clean!("  Evil\u202e\x07  Reader\n\tApp  ")).toBe("Evil Reader App");
    const longEmoji = "😀".repeat(70);
    expect(Array.from(clean!(longEmoji))).toHaveLength(60);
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

describe("createRoomSwitchQueue (Part B4 & Second review points 1, 2, 3)", () => {
  it("Second review point 1: set(slug, on) sends exact wanted room changes, stays busy during recovery, and never flips opposite", async () => {
    let resolveTruth!: (v: { ok: true; disabledRooms: string[] }) => void;
    const fetchStatus = vi.fn(
      () =>
        new Promise<{ ok: true; disabledRooms: string[] }>((resolve) => {
          resolveTruth = resolve;
        }),
    );
    const sent: Array<Record<string, boolean>> = [];
    let failFirst = true;
    const send = vi.fn(async (rooms: Record<string, boolean>) => {
      sent.push({ ...rooms });
      if (failFirst) {
        failFirst = false;
        return { ok: false as const, error: "Save failed." };
      }
      return { ok: true as const, disabledRooms: Object.entries(rooms).filter(([, on]) => !on).map(([k]) => k) };
    });
    const updates: RoomSwitchUpdate[] = [];
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: { fetchStatus: typeof fetchStatus; send: typeof send },
      onUpdate: (u: RoomSwitchUpdate) => void,
    ) => { set?: (slug: string, on: boolean) => void; isBusy: () => boolean; current: () => string[] })(
      [],
      { fetchStatus, send },
      (u) => updates.push(u),
    );

    expect(typeof queue.set).toBe("function");
    queue.set!("social", false);
    await vi.waitFor(() => expect(fetchStatus).toHaveBeenCalledTimes(1));
    expect(queue.isBusy()).toBe(true);
    queue.set!("social", false);
    resolveTruth({ ok: true, disabledRooms: [] });
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(sent).toEqual([{ social: false }, { social: false }]);
    expect(queue.current()).toEqual(["social"]);
  });

  it("Second review point 2: flushOnUnload sends only this page's room change, never an old full list", async () => {
    let resolveSend!: (v: { ok: true; disabledRooms: string[] }) => void;
    const fetchStatus = vi.fn(async () => ({ ok: true as const, disabledRooms: ["social"] }));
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
    ) => { set?: (slug: string, on: boolean) => void; flushOnUnload: (fn: (rooms: Record<string, boolean>) => void) => void })(
      [],
      { fetchStatus, send },
      () => {},
    );

    expect(typeof queue.set).toBe("function");
    queue.set!("gainers", false);
    await vi.waitFor(() => expect(send).toHaveBeenCalledTimes(1));
    queue.flushOnUnload(keepalive);
    expect(keepalive).toHaveBeenCalledWith({ gainers: false });
    resolveSend({ ok: true, disabledRooms: ["social", "gainers"] });
  });

  it("Second review point 3: a recovered failure does not leave an old error after a later good save", async () => {
    let failFirst = true;
    const fetchStatus = vi.fn(async () => ({ ok: true as const, disabledRooms: [] }));
    const send = vi.fn(async (rooms: Record<string, boolean>) => {
      if (failFirst) {
        failFirst = false;
        return { ok: false as const, error: "Temporary error." };
      }
      return { ok: true as const, disabledRooms: Object.entries(rooms).filter(([, on]) => !on).map(([k]) => k) };
    });
    const updates: RoomSwitchUpdate[] = [];
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: { fetchStatus: typeof fetchStatus; send: typeof send },
      onUpdate: (u: RoomSwitchUpdate) => void,
    ) => { set?: (slug: string, on: boolean) => void; isBusy: () => boolean })(
      [],
      { fetchStatus, send },
      (u) => updates.push(u),
    );

    expect(typeof queue.set).toBe("function");
    queue.set!("social", false);
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)?.error).toBe("Temporary error.");

    queue.set!("gainers", false);
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)?.error).toBeNull();
  });

  it("tells about a failed change even when the next tap is saved right after it", async () => {
    const updates: Array<{ disabledRooms: string[]; error: string | null }> = [];
    let server: string[] = [];
    let first = true;
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: {
        fetchStatus: () => Promise<{ ok: true; disabledRooms: string[] }>;
        send: (rooms: Record<string, boolean>) => Promise<{ ok: true; disabledRooms: string[] } | { ok: false; error: string }>;
      },
      onUpdate: (u: RoomSwitchUpdate) => void,
    ) => { set?: (slug: string, on: boolean) => void; isBusy: () => boolean })(
      [],
      {
        fetchStatus: async () => ({ ok: true, disabledRooms: server }),
        send: async (rooms) => {
          if (first) {
            first = false;
            return { ok: false, error: "Could not save room setting. Try again." };
          }
          const next = new Set(server);
          for (const [slug, on] of Object.entries(rooms)) {
            if (on) next.delete(slug);
            else next.add(slug);
          }
          server = [...next];
          return { ok: true, disabledRooms: server };
        },
      },
      (u) => updates.push(u),
    );
    expect(typeof queue.set).toBe("function");
    queue.set!("social", false);
    queue.set!("gainers", false);
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)).toMatchObject({
      disabledRooms: ["gainers"],
      error: "Could not save room setting. Try again.",
    });
    queue.set!("social", false);
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)).toMatchObject({ disabledRooms: ["gainers", "social"], error: null });
  });

  it("Point 2: if truth fetch also fails after a failed save, marks uncertain with 'Could not check. Try again.'", async () => {
    const fetchStatus = vi.fn(async () => ({ ok: false as const, error: "offline" }));
    const send = vi.fn(async () => ({ ok: false as const, error: "Could not save right now." }));
    const updates: RoomSwitchUpdate[] = [];
    const queue = (createRoomSwitchQueue as unknown as (
      initial: string[],
      ops: { fetchStatus: typeof fetchStatus; send: typeof send },
      onUpdate: (u: RoomSwitchUpdate) => void,
    ) => { set?: (slug: string, on: boolean) => void; isBusy: () => boolean })(
      [],
      { fetchStatus, send },
      (u) => updates.push(u),
    );

    expect(typeof queue.set).toBe("function");
    queue.set!("social", false);
    await vi.waitFor(() => expect(queue.isBusy()).toBe(false));
    expect(updates.at(-1)?.uncertain).toBe(true);
    expect(updates.at(-1)?.error).toBe("Could not check. Try again.");
  });
});

describe("Private chat helpers: parseAiMessageText, mergeChatMessages, shouldScheduleKnock", () => {
  it("turns only exact Booker App room message links into in-app links and keeps scripts, images, javascript:, and look-alike hosts as plain text", () => {
    const parse = (stateMod as Record<string, unknown>).parseAiMessageText as
      | ((text: string) => Array<{ kind: "text"; text: string } | { kind: "link"; href: string; label: string }>)
      | undefined;
    expect(typeof parse).toBe("function");
    const id = "11111111-2222-4333-8444-555555555555";
    const good = `https://chat.robbooker.com/chat?room=social#chat-message-${id}`;
    const parts = parse!(`Bob noted 138 (${good}) and <script>alert(1)</script>`);
    expect(parts.filter((p) => p.kind === "link")).toEqual([
      { kind: "link", href: `/chat?room=social#chat-message-${id}`, label: "Open in Social" },
    ]);
    expect(parts.map((p) => (p.kind === "text" ? p.text : p.label)).join("")).toContain("<script>alert(1)</script>");

    expect(parse!(good.replace("chat.robbooker", "app.robbooker")).filter((p) => p.kind === "link")).toHaveLength(1);

    // Hostile / external / look-alike / javascript: all stay plain text (zero links!)
    const hostile = [
      "<script>alert(1)</script>",
      "![img](https://evil.test/track.png)",
      "javascript:alert(1)",
      `https://chat.robbooker.com.evil.test/chat?room=social#chat-message-${id}`,
      `https://evil.test/chat?room=social#chat-message-${id}`,
      `https://app.robbooker.com.evil.test/chat?room=social#chat-message-${id}`,
      `https://tv.robbooker.com/chat?room=social#chat-message-${id}`,
      `http://chat.robbooker.com/chat?room=social#chat-message-${id}`,
      `https://chat.robbooker.com/chat?room=not-a-room#chat-message-${id}`,
      "https://chat.robbooker.com/chat?room=social#chat-message-not-a-uuid",
    ].join("\n");
    const hostileParts = parse!(hostile);
    expect(hostileParts.filter((p) => p.kind === "link")).toEqual([]);
    expect(hostileParts.map((p) => (p.kind === "text" ? p.text : "")).join("")).toBe(hostile);
  });

  it("merges and deduplicates chat messages in ascending seq order", () => {
    const merge = (stateMod as Record<string, unknown>).mergeChatMessages as
      | ((a: Array<{ id: string; seq: number }>, b: Array<{ id: string; seq: number }>) => Array<{ id: string; seq: number }>)
      | undefined;
    expect(typeof merge).toBe("function");
    const merged = merge!(
      [{ id: "a", seq: 2 }, { id: "b", seq: 1 }],
      [{ id: "a", seq: 2 }, { id: "c", seq: 3 }],
    );
    expect(merged.map((m) => m.seq)).toEqual([1, 2, 3]);
  });

  it("schedules knock for knockIn including 0, and ignores null/undefined/negative", () => {
    const should = (stateMod as Record<string, unknown>).shouldScheduleKnock as
      | ((knockIn: unknown) => boolean)
      | undefined;
    expect(typeof should).toBe("function");
    expect(should!(0)).toBe(true);
    expect(should!(1800)).toBe(true);
    expect(should!(undefined)).toBe(false);
    expect(should!(null)).toBe(false);
    expect(should!(-1)).toBe(false);
  });
});

describe("Review D: chat cursor, clientId pairing, waiting mode, poll delay, and shared request", () => {
  it("Point 1: list cursor advances only from list messages, never from local sends", () => {
    const fn = (stateMod as Record<string, unknown>).nextListCursor as
      | ((current: number, listMessages: Array<{ seq: number }>) => number)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(fn!(0, [{ seq: 1 }])).toBe(1);
    expect(fn!(1, [{ seq: 2 }, { seq: 3 }])).toBe(3);
    expect(fn!(3, [])).toBe(3);
  });

  it("Point 2: nextSendClientId reuses id for identical text and mints a new id for different text", () => {
    const fn = (stateMod as Record<string, unknown>).nextSendClientId as
      | ((pending: { text: string; id: string } | null, text: string, makeId: () => string) => { text: string; id: string })
      | undefined;
    expect(typeof fn).toBe("function");
    let n = 0;
    const makeId = () => `id-${++n}`;
    const first = fn!(null, "Catch me up", makeId);
    expect(first).toEqual({ text: "Catch me up", id: "id-1" });
    // Same text reuses id
    expect(fn!(first, "Catch me up", makeId)).toEqual({ text: "Catch me up", id: "id-1" });
    // Different text gets a new id
    expect(fn!(first, "Which stocks made the Gainers list today", makeId)).toEqual({
      text: "Which stocks made the Gainers list today",
      id: "id-2",
    });
  });

  it("Point 4: chatWaitingMode distinguishes reading, no_wake, wake_failed, timeout, and none", () => {
    const fn = (stateMod as Record<string, unknown>).chatWaitingMode as
      | ((input: { waiting: boolean; timedOut: boolean; hasWake: boolean; lastDelivery: string | null }) => string)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(fn!({ waiting: false, timedOut: false, hasWake: true, lastDelivery: null })).toBe("none");
    expect(fn!({ waiting: true, timedOut: true, hasWake: true, lastDelivery: "accepted" })).toBe("timeout");
    expect(fn!({ waiting: true, timedOut: false, hasWake: false, lastDelivery: "waiting" })).toBe("no_wake");
    // Nothing to wake, so nothing to try again: no ten-minute notice, however long the wait.
    expect(fn!({ waiting: true, timedOut: true, hasWake: false, lastDelivery: "waiting" })).toBe("no_wake");
    expect(fn!({ waiting: true, timedOut: false, hasWake: true, lastDelivery: "failed" })).toBe("wake_failed");
    expect(fn!({ waiting: true, timedOut: false, hasWake: true, lastDelivery: "accepted" })).toBe("reading");
  });

  it("Point 6: chatPollDelayMs uses 4s normally and 30s after timeout", () => {
    const fn = (stateMod as Record<string, unknown>).chatPollDelayMs as
      | ((timedOut: boolean) => number)
      | undefined;
    expect(typeof fn).toBe("function");
    expect(fn!(false)).toBe(4_000);
    expect(fn!(true)).toBe(30_000);
  });

  it("Points 9, 10, 11: shared request module, handleChatKeyDown, no self-made UUID fallback, no IIFE in Profile settings", async () => {
    const chatSrc = await readFile("components/chat/DirectAiChat.tsx", "utf8");
    const settingsSrc = await readFile("components/chat/yourAi/YourAiClient.tsx", "utf8");
    const profileSrc = await readFile("components/chat/ChatProfileSettings.tsx", "utf8");
    expect(chatSrc).toContain("handleChatKeyDown");
    expect(chatSrc).not.toContain("Math.random()");
    expect(chatSrc).toContain("./yourAi/request");
    expect(settingsSrc).toContain("./request");
    expect(profileSrc).not.toContain("{showYourAi && (() =>");
  });
});

describe("Part C: replies under your posts helpers and developer-agent invariance", () => {
  it("normalizes reply mode and labels cleanly", () => {
    expect(stateMod.normalizeReplyMode("ask")).toBe("ask");
    expect(stateMod.normalizeReplyMode("post")).toBe("post");
    expect(stateMod.normalizeReplyMode("off")).toBe("off");
    expect(stateMod.normalizeReplyMode("unknown")).toBe("off");
    expect(stateMod.normalizeReplyMode(undefined)).toBe("off");
    expect(stateMod.replyModeLabel("off")).toBe("Off");
    expect(stateMod.replyModeLabel("ask")).toBe("Show me first");
    expect(stateMod.replyModeLabel("post")).toBe("Post right away");
  });

  it("converts only canonical Booker App room/message URLs via safeRoomHref", () => {
    const id = "22222222-2222-4222-8222-222222222222";
    expect(stateMod.safeRoomHref(`https://chat.robbooker.com/chat?room=social#chat-message-${id}`)).toBe(
      `/chat?room=social#chat-message-${id}`,
    );
    expect(stateMod.safeRoomHref("https://chat.robbooker.com/chat?room=social")).toBe("/chat?room=social");
    expect(stateMod.safeRoomHref(`https://chat.robbooker.com.evil.test/chat?room=social#chat-message-${id}`)).toBeNull();
    expect(stateMod.safeRoomHref("javascript:alert(1)")).toBeNull();
    expect(stateMod.safeRoomHref("https://chat.robbooker.com/chat?room=unknown-room")).toBeNull();
  });

  it("replaces a draft in place by private message ID and computes oldestWaitingDraftAfter", () => {
    const d1: stateMod.YourAiChatDraft = {
      root: "22222222-2222-4222-8222-222222222222",
      room: "social",
      link: "https://chat.robbooker.com/chat?room=social#chat-message-22222222-2222-4222-8222-222222222222",
      state: "waiting",
    };
    const msgs = [
      { id: "m1", seq: 10, draft: null },
      { id: "m2", seq: 13, draft: d1 },
      { id: "m3", seq: 14, draft: { ...d1, state: "discarded" as const } },
    ];
    expect(stateMod.oldestWaitingDraftAfter(msgs)).toBe(12);
    const posted: stateMod.YourAiChatDraft = {
      ...d1,
      state: "posted",
      message: "33333333-3333-4333-8333-333333333333",
      replyLink: "https://chat.robbooker.com/chat?room=social#chat-message-33333333-3333-4333-8333-333333333333",
    };
    const updated = stateMod.replaceMessageDraft(msgs, "m2", posted);
    expect(updated.map((m) => m.id)).toEqual(["m1", "m2", "m3"]);
    expect(updated[1].draft?.state).toBe("posted");
    expect(updated[1].draft?.replyLink).toBe(posted.replyLink);
    expect(stateMod.oldestWaitingDraftAfter(updated)).toBeNull();
  });

  it("keeps developer AgentByline output unchanged when kind is omitted, and handles empty owner + icon on personal AI", async () => {
    const bylineSrc = await readFile("components/chat/AgentByline.tsx", "utf8");
    expect(bylineSrc).toContain('data-membership="agent"');
    expect(bylineSrc).toContain("run by {owner}");
    expect(bylineSrc).toContain('agent.kind === "personal"');
    expect(bylineSrc).toContain('const owner = agent.owner?.trim() ?? ""');
    expect(bylineSrc).toContain('{owner && <span className={styles.runBy}>· {owner}&apos;s bot</span>}');
    expect(bylineSrc).toContain('<ChatIcon name="bellOff" />');
  });

  it("suppresses @name member tags for member bots while keeping links clickable", async () => {
    const bodySrc = await readFile("components/chat/ChatMessageBody.tsx", "utf8");
    const rowSrc = await readFile("components/chat/RoomMessageRow.tsx", "utf8");
    const panelSrc = await readFile("components/chat/ChatReplyPanel.tsx", "utf8");
    expect(bodySrc).toContain("noMentions = false");
    expect(bodySrc).toContain("noMentions ? part.value : renderMentions(part.value, members, highlight)");
    expect(rowSrc).toContain('noMentions={agent?.kind === "personal"}');
    expect(panelSrc).toContain('noMentions={reply.agent?.kind === "personal"}');
  });

  it("preserves personal AI agent metadata in pinned messages and thread reply links", async () => {
    const { projectRoomMessagePins } = await import("@/lib/chatRoomMessagePins");
    const { parseReplyThreads, replyThreadSummary } = await import("@/lib/chatReplyCounts");
    const msgId = "33333333-3333-4333-8333-333333333333";
    const rootId = "22222222-2222-4222-8222-222222222222";
    const agentId = "44444444-4444-4444-8444-444444444444";
    const pinned = projectRoomMessagePins(
      {
        canManagePins: false,
        pins: [
          {
            messageId: msgId,
            replyToId: rootId,
            memberId: null,
            authorLabel: "Robin",
            preview: "NVDA held 138 twice.",
            pinnedAt: "2026-12-27T15:00:00Z",
            createdAt: "2026-12-27T15:00:00Z",
            agent: { id: agentId, name: "Robin", owner: "", kind: "personal" },
          },
        ],
      },
      false,
    );
    expect(pinned.pins).toHaveLength(1);
    expect(pinned.pins[0].agent).toEqual({ id: agentId, name: "Robin", owner: "", kind: "personal" });

    const summary = replyThreadSummary("2026-12-27T15:00:00Z", [
      { name: "Robin", agent: agentId },
      { name: "Scout", agent: msgId },
    ], new Set([agentId]));
    expect(summary?.people[0]).toEqual({ key: `agent:${agentId}`, name: "Robin", agent: agentId, kind: "personal" });

    const parsed = parseReplyThreads([rootId], {
      counts: { [rootId]: 1 },
      threads: { [rootId]: summary },
    });
    expect(parsed.threads[rootId]?.people.map((person) => person.kind)).toEqual(["personal", undefined]);
  });
});

describe("Review E: nine independent review fixes", () => {
  it("Point 1: chatWaitingMode treats wake.ok === false as wake_failed until a newer delivery is accepted", () => {
    const fn = (stateMod as Record<string, unknown>).chatWaitingMode as (input: {
      waiting: boolean;
      timedOut: boolean;
      hasWake: boolean;
      wakeOk?: boolean | null;
      lastDelivery: string | null;
      open?: boolean;
      expired?: boolean;
    }) => string;
    expect(fn({ waiting: true, timedOut: false, hasWake: true, wakeOk: false, lastDelivery: null })).toBe("wake_failed");
    expect(fn({ waiting: true, timedOut: false, hasWake: true, wakeOk: false, lastDelivery: "waiting" })).toBe("wake_failed");
    expect(fn({ waiting: true, timedOut: false, hasWake: true, wakeOk: false, lastDelivery: "accepted" })).toBe("reading");
    expect(fn({ waiting: true, timedOut: false, hasWake: true, wakeOk: true, lastDelivery: "failed" })).toBe("wake_failed");
  });

  it("Point 2: open:false hides waiting mode; no answer for 24h is expired until a new message is sent", () => {
    const modeFn = (stateMod as Record<string, unknown>).chatWaitingMode as (input: {
      waiting: boolean;
      timedOut: boolean;
      hasWake: boolean;
      wakeOk?: boolean | null;
      lastDelivery: string | null;
      open?: boolean;
      expired?: boolean;
    }) => string;
    expect(modeFn({ open: false, waiting: true, timedOut: true, hasWake: true, lastDelivery: null })).toBe("none");
    expect(modeFn({ open: true, waiting: true, timedOut: true, expired: true, hasWake: true, lastDelivery: null })).toBe(
      "expired",
    );

    const expiredFn = (stateMod as Record<string, unknown>).isOpenMessageExpired as
      | ((messages: Array<{ author: "owner" | "ai"; createdAt: string }>, waiting: boolean, now?: number) => boolean)
      | undefined;
    expect(typeof expiredFn).toBe("function");
    const now = Date.parse("2026-12-27T18:00:00Z");
    const old25h = "2026-12-26T16:59:00Z";
    const fresh1h = "2026-12-27T17:00:00Z";
    // Unanswered for 25h
    expect(expiredFn!([{ author: "owner", createdAt: old25h }], true, now)).toBe(true);
    // A late answer to the message before it does not hide that the newest one is old
    expect(
      expiredFn!(
        [
          { author: "owner", createdAt: "2026-12-26T16:00:00Z" },
          { author: "owner", createdAt: old25h },
          { author: "ai", createdAt: "2026-12-26T17:05:00Z" },
        ],
        true,
        now,
      ),
    ).toBe(true);
    // A new message starts the wait again, exactly as the server decides it
    expect(
      expiredFn!(
        [
          { author: "owner", createdAt: old25h },
          { author: "owner", createdAt: fresh1h },
        ],
        true,
        now,
      ),
    ).toBe(false);
    // Answered before the fresh message -> oldest open is only 1h old
    expect(
      expiredFn!(
        [
          { author: "owner", createdAt: old25h },
          { author: "ai", createdAt: "2026-12-26T17:05:00Z" },
          { author: "owner", createdAt: fresh1h },
        ],
        true,
        now,
      ),
    ).toBe(false);
    // Not waiting -> false
    expect(expiredFn!([{ author: "owner", createdAt: old25h }], false, now)).toBe(false);
  });

  it("Point 4: draftAfterSend clears only matching text and draftStorageKey scopes per account", () => {
    const afterSend = (stateMod as Record<string, unknown>).draftAfterSend as
      | ((currentDraft: string, sentText: string) => string)
      | undefined;
    const keyFn = (stateMod as Record<string, unknown>).draftStorageKey as
      | ((accountId: string) => string)
      | undefined;
    expect(typeof afterSend).toBe("function");
    expect(typeof keyFn).toBe("function");
    expect(afterSend!("Catch me up", "Catch me up")).toBe("");
    expect(afterSend!("  Catch me up  ", "Catch me up")).toBe("");
    expect(afterSend!("My typed question about NVDA", "Catch me up")).toBe("My typed question about NVDA");
    expect(keyFn!("acct-1")).not.toBe(keyFn!("acct-2"));
  });

  it("Point 4: a page left while sending keeps the clientId and knows when the message arrived", () => {
    const pending = { text: "Catch me up", id: "c-1", after: 7 };
    const { storedDraftValue, parseStoredDraft, storedDraftArrived } = stateMod;
    expect(storedDraftValue("", pending)).toBe("");
    expect(parseStoredDraft(storedDraftValue(" Catch me up ", pending))).toEqual({ text: " Catch me up ", id: "c-1", after: 7 });
    // Edited since: a new text, so never the old id
    expect(parseStoredDraft(storedDraftValue("Catch me up on AAPL", pending))).toEqual({ text: "Catch me up on AAPL" });
    for (const bad of [null, "", "plain text", "null", "[]", '{"text":5}', '{"id":"c-1"}']) expect(parseStoredDraft(bad)).toBeNull();

    const saved = { text: "Catch me up", id: "c-1", after: 7 };
    const mine = (seq: number, text = "Catch me up") => ({ author: "owner" as const, seq, text });
    expect(storedDraftArrived(saved, [mine(8)])).toBe(true);
    // The same words sent earlier are another message
    expect(storedDraftArrived(saved, [mine(7)])).toBe(false);
    expect(storedDraftArrived(saved, [mine(8, "Something else")])).toBe(false);
    expect(storedDraftArrived(saved, [{ ...mine(8), author: "ai" as const }])).toBe(false);
    // Never sent, only typed
    expect(storedDraftArrived({ text: "Catch me up" }, [mine(8)])).toBe(false);
  });

  it("Point 5: postYourAi ends after timeoutMs and returns an error instead of hanging", async () => {
    const { postYourAi } = await import("@/components/chat/yourAi/request");
    const origFetch = globalThis.fetch;
    globalThis.fetch = vi.fn((_url, init?: RequestInit) => {
      return new Promise<Response>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => {
          reject(new DOMException("Aborted", "AbortError"));
        });
      });
    }) as typeof fetch;
    try {
      const res = await (postYourAi as (
        p: "/api/ai/chat",
        b: Record<string, unknown>,
        s?: AbortSignal,
        f?: string,
        t?: number,
      ) => Promise<{ kind: string; message?: string }>)("/api/ai/chat", { list: { after: 0 } }, undefined, undefined, 40);
      expect(res.kind).toBe("error");
      expect(res.message).toBeTruthy();
    } finally {
      globalThis.fetch = origFetch;
    }
  });

  it("Point 7: failed recovery forgets waiting changes and sends nothing on unload", async () => {
    let resolveFirst!: (v: { ok: false; error: string }) => void;
    let resolveTruth!: (v: { ok: false; error: string }) => void;
    const send = vi.fn(
      () =>
        new Promise<{ ok: false; error: string }>((r) => {
          resolveFirst = r;
        }),
    );
    const fetchStatus = vi.fn(
      () =>
        new Promise<{ ok: false; error: string }>((r) => {
          resolveTruth = r;
        }),
    );
    const updates: Array<{ uncertain?: boolean }> = [];
    const queue = createRoomSwitchQueue([], { fetchStatus, send }, (u) => updates.push(u));

    // First tap starts saving; second tap arrives while recovery is in flight
    queue.set("social", false);
    resolveFirst({ ok: false, error: "Please try again in a moment." });
    await Promise.resolve();
    await Promise.resolve();
    // Tap another room while truth check is in flight
    queue.set("gainers", false);
    resolveTruth({ ok: false, error: "network" });
    await new Promise((r) => setTimeout(r, 10));

    expect(queue.isUncertain()).toBe(true);
    expect(queue.isBusy()).toBe(false);
    // Nothing sent on unload
    const keepalive = vi.fn();
    queue.flushOnUnload(keepalive);
    expect(keepalive).not.toHaveBeenCalled();
    // Still only 1 send call (the failed first one); queued gainers tap was forgotten
    expect(send).toHaveBeenCalledTimes(1);
  });
});

describe("Review G: ten independent review fixes", () => {
  it("Point 1: RoomMessagePins shows AgentByline only for member bots and notes AI in aria-label", async () => {
    const src = await readFile("components/chat/RoomMessagePins.tsx", "utf8");
    expect(src).toContain('pin.agent?.kind === "personal"');
    expect(src).toContain("Go to pinned message by ${author}, AI:");
  });

  it("Point 2: Off stays tappable while paused or disconnected unless Off is already selected", () => {
    const fn = (stateMod as Record<string, unknown>).isReplyModeDisabled as
      | ((mode: "off" | "ask" | "post", current: "off" | "ask" | "post", cardDisabled: boolean, busy: boolean) => boolean)
      | undefined;
    expect(typeof fn).toBe("function");
    // Paused while currently on "ask": ask and post disabled, Off tappable
    expect(fn!("off", "ask", true, false)).toBe(false);
    expect(fn!("ask", "ask", true, false)).toBe(true);
    expect(fn!("post", "ask", true, false)).toBe(true);
    // Paused while already on "off": Off disabled too
    expect(fn!("off", "off", true, false)).toBe(true);
    // Busy: all disabled
    expect(fn!("off", "ask", false, true)).toBe(true);
    // Active & connected: none disabled
    expect(fn!("ask", "off", false, false)).toBe(false);
    expect(fn!("post", "ask", false, false)).toBe(false);
  });

  it("Point 3: mutedPersonalAisInReplies lists unique muted member bots only, and mute failures show error copy", async () => {
    const fn = (stateMod as Record<string, unknown>).mutedPersonalAisInReplies as
      | ((
          replies: Array<{ removed?: boolean; bot_slug?: string | null; agent?: { id: string; name: string; kind?: "personal" } }>,
          mutedIds: ReadonlySet<string>,
        ) => Array<{ id: string; name: string }>)
      | undefined;
    expect(typeof fn).toBe("function");
    const muted = new Set(["p1", "dev1", "p2"]);
    const list = fn!(
      [
        { removed: false, agent: { id: "p1", name: "Robin", kind: "personal" } },
        { removed: false, agent: { id: "p1", name: "Robin", kind: "personal" } },
        { removed: false, agent: { id: "dev1", name: "Desk Helper" } },
        { removed: true, agent: { id: "p2", name: "Removed AI", kind: "personal" } },
      ],
      muted,
    );
    expect(list).toEqual([{ id: "p1", name: "Robin" }]);

    const bylineSrc = await readFile("components/chat/AgentByline.tsx", "utf8");
    expect(bylineSrc).toContain("Could not save. Try again.");
  });

  it("Point 4: YourAiDraftCard distinguishes Posting... vs Discarding... and uses Expired. Not posted.", async () => {
    const src = await readFile("components/chat/yourAi/YourAiDraftCard.tsx", "utf8");
    expect(src).toContain("Discarding...");
    expect(src).toContain("Expired. Not posted.");
    expect(src).not.toContain("Expired after a day. Not posted.");
  });

  it("Point 5: fetchChatPagesFrom pages up to 10 full pages, merges all messages with last page state, and stops on error", async () => {
    const fn = (stateMod as Record<string, unknown>).fetchChatPagesFrom as
      | ((
          startAfter: number,
          fetchPage: (after: number) => Promise<{ kind: string; data?: stateMod.YourAiChatList; message?: string }>,
          maxPages?: number,
        ) => Promise<{ kind: string; data?: stateMod.YourAiChatList; message?: string }>)
      | undefined;
    expect(typeof fn).toBe("function");

    const makePage = (startSeq: number, count: number, waiting: boolean): stateMod.YourAiChatList => ({
      messages: Array.from({ length: count }, (_, i) => ({
        id: `m-${startSeq + i}`,
        seq: startSeq + i,
        author: "ai" as const,
        text: `msg ${startSeq + i}`,
        replyTo: null,
        createdAt: "2026-12-27T15:00:00Z",
      })),
      unread: 0,
      wake: null,
      open: true,
      waiting,
      timedOut: false,
    });

    const cursors: number[] = [];
    const complete = (r: unknown) => (r as { complete?: boolean }).complete;
    const res = await fn!(10, async (after) => {
      cursors.push(after);
      if (after === 10) return { kind: "ok", data: makePage(11, 50, true) };
      return { kind: "ok", data: makePage(61, 5, false) };
    });
    expect(cursors).toEqual([10, 60]);
    expect(res.kind).toBe("ok");
    expect(res.data?.messages).toHaveLength(55);
    // 55 messages came, and still nothing is missing: the last page was not full
    expect(complete(res)).toBe(true);
    expect(res.data?.waiting).toBe(false);

    // Caps at maxPages (10)
    let pageCalls = 0;
    const capped = await fn!(0, async (after) => {
      pageCalls += 1;
      return { kind: "ok", data: makePage(after + 1, 50, true) };
    });
    expect(pageCalls).toBe(10);
    expect(capped.kind).toBe("ok");
    expect(capped.data?.messages).toHaveLength(500);
    expect(complete(capped)).toBe(false);

    // Stops on error
    const errRes = await fn!(0, async (after) => {
      if (after === 0) return { kind: "ok", data: makePage(1, 50, true) };
      return { kind: "error", message: "Please try again in a moment." };
    });
    expect(errRes.kind).toBe("error");
  });

  it("Points 6, 7, 8, 9, 10: stale retry, search agent byline, pinned parent actions, admin pause fallback, draft SR announcements", async () => {
    const fallbackFn = (stateMod as Record<string, unknown>).applyAdminPauseFallback as
      | ((agents: stateMod.YourAiAdminAgent[], agentId: string, adminPaused: boolean) => stateMod.YourAiAdminAgent[])
      | undefined;
    expect(typeof fallbackFn).toBe("function");
    const sample: stateMod.YourAiAdminAgent[] = [
      {
        id: "a1",
        owner: "Dana",
        name: "Robin",
        connectedApp: "Claude",
        replies: "ask",
        replies7d: 4,
        lastSeen: null,
        paused: false,
        adminPaused: false,
      },
    ];
    const paused = fallbackFn!(sample, "a1", true);
    expect(paused[0].adminPaused).toBe(true);
    expect(paused[0].paused).toBe(true);
    const resumed = fallbackFn!(paused, "a1", false);
    expect(resumed[0].adminPaused).toBe(false);

    const searchSrc = await readFile("components/chat/ChatSearch.tsx", "utf8");
    expect(searchSrc).toContain("agentPerson");
    expect(searchSrc).toContain("AgentByline");

    const chatSrc = await readFile("components/chat/DirectAiChat.tsx", "utf8");
    expect(chatSrc).toContain("fetchChatPagesFrom");
    expect(chatSrc).not.toContain("let again = false");
    expect(chatSrc).toContain('setAnnouncement("Posted under your post.")');
    expect(chatSrc).toContain('setAnnouncement("Discarded.")');

    const panelSrc = await readFile("components/chat/ChatReplyPanel.tsx", "utf8");
    expect(panelSrc).toContain("mutedPersonalAisInReplies");
    expect(panelSrc).toContain("data-muted-personal-ai");
  });
});

describe("The member's bot in the direct messages list", () => {
  it("opens inside the chat screen, under the name the chat screen knows", async () => {
    expect(stateMod.YOUR_AI_CHAT_HREF).toBe("/chat?page=your-bot");
    const chat = await readFile("components/chat/PublicChat.tsx", "utf8");
    expect(chat).toContain("isBotPage(id) || id === GROK_BOT_GUIDE_PAGE ? yourAiAllowed");
  });
});

describe("the wake-up key", () => {
  it("keeps only the key when the whole header is pasted", () => {
    for (const pasted of ["k-48f9", " k-48f9\n", "Bearer k-48f9", "bearer  k-48f9", "Authorization: Bearer k-48f9", "authorization:Bearer k-48f9"]) {
      expect(stateMod.cleanWakeKey(pasted)).toBe("k-48f9");
    }
    expect(stateMod.cleanWakeKey("bearer48f9")).toBe("bearer48f9");
    expect(stateMod.cleanWakeKey("Authorization: Bearer ")).toBe("");
  });
});

describe("Two personal bots", () => {
  const sam = baseStatus({ botId: "00000000-0000-4000-8000-000000000001", connected: true, name: "Sam", unread: 1 });
  const luna = baseStatus({ botId: "00000000-0000-4000-8000-000000000002", connected: true, name: "Luna", unread: 9, picture: "🌙" });
  it("keeps the first slot first across unread changes, and omits disconnected bots", () => {
    const rows = stateMod.botRows(baseStatus({ bots: [sam, luna] }));
    expect(rows.map((row) => [row.name, row.unread])).toEqual([["Sam", 1], ["Luna", 9]]);
    expect(rows[1].picture).toBe("🌙");
    expect(stateMod.botRows(baseStatus({ bots: [{ ...sam, connected: false }, luna] }))).toEqual([rows[1]]);
    expect(stateMod.botRows(sam)).toEqual([rows[0]]);
  });
  it("keeps both old addresses and scopes settings and history to the selected bot", () => {
    for (const page of ["your-ai", "your-bot"]) expect(stateMod.isBotPage(page)).toBe(true);
    expect(stateMod.isBotPage("your-bot-invalid")).toBe(false);
    expect(stateMod.pageBotId(stateMod.botPage(luna.botId))).toBe(luna.botId);
    expect(stateMod.botSettingsHref(luna.botId, true)).toBe("/chat/your-bot?bot=" + luna.botId + "&wake=1");
  });
  it("offers new first when there is room and only renewals at capacity", () => {
    const choices = (...bots: YourAiStatus[]) => stateMod.allowChoices(baseStatus({ bots }));
    expect(choices()).toEqual([]);
    expect(choices(sam).map((c) => c.label)).toEqual(["A new bot", "Sam again"]);
    expect(choices(sam, luna).map((c) => c.value)).toEqual([sam.botId, luna.botId]);
    expect(choices({ ...sam, paused: true }, luna)[0].disabled).toBe(true);
  });
  it("notices the bot that connected while a setup page waited", () => {
    const status = baseStatus({ bots: [sam, luna] });
    expect(stateMod.arrivedBot(status, new Set([sam.botId!]))?.name).toBe("Luna");
    expect(stateMod.arrivedBot(status, new Set([sam.botId!, luna.botId!]))).toBeUndefined();
    expect(stateMod.arrivedBot(baseStatus({ bots: [{ ...luna, connected: false }] }), new Set())).toBeUndefined();
  });
  it("selects by host and never defaults to losing a chat or cutting off an app", () => {
    const a = { ...sam, lastHost: "a.test" };
    const b = { ...luna, lastHost: "b.test", connected: false };
    const selected = (status: YourAiStatus, host: string) => stateMod.allowChoices(status, host).filter(c => c.selected).map(c => c.label);
    const pair = baseStatus({ bots: [a], disconnected: [b], replacementId: b.botId });
    expect(selected(pair, "A.test")).toEqual(["Luna, reconnect"]);
    expect(selected(pair, "b.test")).toEqual(["Luna, reconnect"]);
    expect(selected(pair, "other.test")).toEqual(["Luna, reconnect"]);
    expect(stateMod.botRows(pair).map(b => b.name)).toEqual(["Sam"]);
    expect(selected(baseStatus({ bots: [a] }), "other.test")).toEqual(["A new bot"]);
    expect(selected(baseStatus({ bots: [a, luna] }), "other.test")).toEqual([]);
    // The same app again: renewing Sam cuts off the app he uses now, so the member chooses.
    expect(selected(baseStatus({ bots: [a] }), "a.test")).toEqual([]);
    // The only bot is disconnected: another app picks it up again, with its chat.
    expect(selected(baseStatus({ bots: [], disconnected: [{ ...b, wasConnected: true }] }), "other.test")).toEqual(["Luna, reconnect"]);
    // A paused bot is never passed over for a new one.
    expect(selected(baseStatus({ bots: [{ ...a, paused: true }] }), "other.test")).toEqual([]);
    const labels = (status: YourAiStatus, host: string) => stateMod.allowChoices(status, host).map(c => c.label);
    expect(labels(pair, "b.test")).toEqual(["Luna, reconnect", "Sam again", "A new bot. It replaces Luna and its chat."]);
    expect(labels(pair, "A.test")).toEqual(["Luna, reconnect", "Sam again", "A new bot. It replaces Luna and its chat."]);
    expect(labels(baseStatus({ bots: [a] }), "a.test")).toEqual(["A new bot", "Sam again"]);
    expect(stateMod.allowChoices({ ...pair, adminHold: true }).some(c => c.value === "new")).toBe(false);
    expect(stateMod.allowChoices(baseStatus({ bots: [], disconnected: [{ ...b, wasConnected: false }] }))).toEqual([]);
  });
});
