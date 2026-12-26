import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

const routeMocks = vi.hoisted(() => ({
  auth: vi.fn(),
  model: vi.fn(),
  rpc: vi.fn(),
}));

vi.mock("@/lib/chatAuth", () => ({ requireChatUser: routeMocks.auth }));
vi.mock("@/lib/chatAdmin", async (original) => {
  const actual = await original<typeof import("@/lib/chatAdmin")>();
  return {
    ...actual,
    createChatAdminClient: () => ({ rpc: routeMocks.rpc }),
  };
});
vi.mock("@anthropic-ai/sdk", () => ({
  default: class {
    constructor() {
      throw new Error("never call the real Anthropic API in tests");
    }
  },
}));
vi.mock("@/lib/chatHelperModel", async (original) => {
  const actual = await original<typeof import("@/lib/chatHelperModel")>();
  return {
    ...actual,
    claudeChatHelperModel: routeMocks.model,
  };
});

import {
  buildHelperTools,
  CHAT_HELPER_ACTION_IDS,
  CHAT_HELPER_CATALOG,
  CHAT_HELPER_ROOMS,
  CHAT_HELPER_THEMES,
  formatHelperActionLabel,
  formatHelperDoneMessage,
  OFFER_CHOICES_TOOL_NAME,
  runHelperAction,
  validateHelperAction,
  validateHelperChoices,
  type HelperActionContext,
} from "@/lib/chatHelperActions";
import type { ChatTextSize } from "@/lib/chatTextSize";
import { TOAST_KINDS } from "@/lib/chatToasts";
import {
  CHAT_HELPER_MODEL,
  ChatHelperModelError,
  type ChatHelperModel,
  type ChatHelperModelRequest,
} from "@/lib/chatHelperModel";
import {
  CHAT_HELPER_DAILY_TOTAL_DEFAULT,
  CHAT_HELPER_PER_DAY,
  CHAT_HELPER_PER_MINUTE,
  chatHelperDailyTotal,
  createChatHelperRateLimiter,
  createDbChatHelperRateLimiter,
  defaultChatHelperRateLimiter,
} from "@/lib/chatHelperRateLimit";
import {
  CHAT_HELPER_MAX_MESSAGE_LENGTH,
  CHAT_HELPER_MAX_MESSAGES,
  CHAT_HELPER_SYSTEM_PROMPT,
  handleChatHelperRequest,
  mapHelperModelOutput,
  validateHelperMessages,
} from "@/lib/chatHelperServer";
import { POST as helperRoutePost } from "@/app/api/chat/helper/route";
import type { ChatAuthResult } from "@/lib/chatAuth";

const ADMIN_ID = "00000000-0000-4000-8000-00000000aaaa";
const ADMIN_EMAIL = "canary-admin-secret@example.test";
const MEMBER_ID = "00000000-0000-4000-8000-00000000cccc";

function makeAdminAuth(overrides: Partial<Extract<ChatAuthResult, { ok: true }>> = {}): ChatAuthResult {
  return {
    ok: true,
    user: { id: ADMIN_ID, email: ADMIN_EMAIL, role: "admin" },
    access: {
      longboard: true,
      boardroom: true,
      shortscout: true,
      shortscoutMember: true,
      admin: true,
    },
    serverSession: false,
    ...overrides,
  };
}

function makeMemberAuth(overrides: Partial<Extract<ChatAuthResult, { ok: true }>> = {}): ChatAuthResult {
  return {
    ok: true,
    user: { id: MEMBER_ID, email: "member@example.test", role: "user" },
    access: {
      longboard: false,
      boardroom: false,
      shortscout: false,
      shortscoutMember: false,
      admin: false,
      member: ["gainers"],
    },
    serverSession: true,
    ...overrides,
  };
}

function makePublicGuestAuth(overrides: Partial<Extract<ChatAuthResult, { ok: true }>> = {}): ChatAuthResult {
  return {
    ok: true,
    user: { id: "00000000-0000-4000-8000-00000000dddd", email: "guest@example.test", role: "user" },
    access: {
      longboard: false,
      boardroom: false,
      shortscout: false,
      shortscoutMember: false,
      admin: false,
      member: ["public-webinar"],
    },
    serverSession: true,
    ...overrides,
  };
}

function makeRequest(body: unknown, headers: Record<string, string> = {}) {
  return new NextRequest("https://chat.example.test/api/chat/helper", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      host: "chat.example.test",
      origin: "https://chat.example.test",
      ...headers,
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  });
}

function makeFakeContext(overrides: Partial<HelperActionContext> = {}): HelperActionContext {
  return {
    allowedRooms: ["main", "social", "gainers"],
    isPopout: false,
    hasAccount: true,
    hasMember: true,
    showFaq: true,
    canAccessSuperstar: true,
    openView: vi.fn(),
    setTheme: vi.fn(),
    getTextSize: vi.fn((): ChatTextSize => "m"),
    setTextSize: vi.fn(),
    setPopupAlert: vi.fn(async () => true),
    openRoom: vi.fn(),
    openSettings: vi.fn(() => true),
    openSearch: vi.fn(() => true),
    openPopout: vi.fn((): "opened" | "already_popout" | "blocked" | "unavailable" => "opened"),
    openQuickSwitcher: vi.fn(() => true),
    openPage: vi.fn(() => true),
    jumpToLatest: vi.fn(() => true),
    ...overrides,
  };
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.stubEnv("CHAT_HELPER", "on");
  vi.stubEnv("CHAT_HELPER_AUDIENCE", "admins");
  defaultChatHelperRateLimiter.reset();
  routeMocks.auth.mockResolvedValue(makeAdminAuth());
  routeMocks.rpc.mockResolvedValue({ data: "ok", error: null });
  routeMocks.model.mockResolvedValue({
    text: "Would you like me to open Six view for you?",
    toolCalls: [{ name: "open_view", input: { view: "six" } }],
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("chatHelperActions catalog validation", () => {
  it("accepts valid actions and params across the catalog", () => {
    expect(validateHelperAction("open_view", { view: "six" })).toEqual({
      ok: true,
      proposal: { actionId: "open_view", params: { view: "six" }, label: "Open Six view" },
    });
    expect(validateHelperAction("set_theme", { theme: "pink-light" })).toEqual({
      ok: true,
      proposal: { actionId: "set_theme", params: { theme: "pink-light" }, label: "Switch theme to Pink light" },
    });
    expect(validateHelperAction("set_theme", { theme: "paper-terminal" })).toEqual({
      ok: true,
      proposal: {
        actionId: "set_theme",
        params: { theme: "paper-terminal" },
        label: "Switch theme to Paper Terminal",
      },
    });
    expect(validateHelperAction("set_theme", { theme: "paper-mono" })).toEqual({
      ok: true,
      proposal: { actionId: "set_theme", params: { theme: "paper-mono" }, label: "Switch theme to Paper Mono" },
    });
    expect(validateHelperAction("set_theme", { theme: "clean" })).toEqual({
      ok: true,
      proposal: { actionId: "set_theme", params: { theme: "clean" }, label: "Switch theme to Clean" },
    });
    expect(validateHelperAction("set_theme", { theme: "juniper" })).toEqual({
      ok: true,
      proposal: { actionId: "set_theme", params: { theme: "juniper" }, label: "Switch theme to Juniper" },
    });
    expect(validateHelperAction("set_theme", { theme: "linden" })).toEqual({
      ok: true,
      proposal: { actionId: "set_theme", params: { theme: "linden" }, label: "Switch theme to Linden" },
    });
    expect(validateHelperAction("set_popup_alert", { alert: "mentions", on: "on" })).toEqual({
      ok: true,
      proposal: {
        actionId: "set_popup_alert",
        params: { alert: "mentions", on: "on" },
        label: "Turn on pop-up alerts for mentions and DMs from other rooms",
      },
    });
    expect(validateHelperAction("set_popup_alert", { alert: "webinar", on: "off" })).toEqual({
      ok: true,
      proposal: {
        actionId: "set_popup_alert",
        params: { alert: "webinar", on: "off" },
        label: "Turn off the pop-up alert for a webinar going live",
      },
    });
    expect(validateHelperAction("set_popup_alert", { alert: "superstar", on: "on" })).toEqual({
      ok: true,
      proposal: {
        actionId: "set_popup_alert",
        params: { alert: "superstar", on: "on" },
        label: "Turn on pop-up alerts for Superstar Shorts",
      },
    });
    expect(
      validateHelperAction("set_popup_alert", { alert: "superstar", on: "on" }, {
        allowedPopupAlerts: ["mentions", "webinar"],
      }),
    ).toEqual({ ok: false, reason: "popup_alert_not_allowed" });
    expect(validateHelperAction("set_popup_alert", { alert: "club", on: "on" })).toEqual({
      ok: true,
      proposal: {
        actionId: "set_popup_alert",
        params: { alert: "club", on: "on" },
        label: "Turn on pop-up alerts for Booker Stock Club alerts",
      },
    });
    expect(
      validateHelperAction("set_popup_alert", { alert: "club", on: "on" }, {
        allowedPopupAlerts: ["mentions", "webinar", "superstar"],
      }),
    ).toEqual({ ok: false, reason: "popup_alert_not_allowed" });
    expect(validateHelperAction("open_room", { room: "gainers" })).toEqual({
      ok: true,
      proposal: { actionId: "open_room", params: { room: "gainers" }, label: "Open Gainers" },
    });
    expect(validateHelperAction("open_settings", { panel: "notifications" })).toEqual({
      ok: true,
      proposal: {
        actionId: "open_settings",
        params: { panel: "notifications" },
        label: "Open Phone notifications",
      },
    });
    expect(validateHelperAction("open_search", {})).toEqual({
      ok: true,
      proposal: { actionId: "open_search", params: {}, label: "Open chat search" },
    });
    expect(validateHelperAction("open_popout", {})).toEqual({
      ok: true,
      proposal: { actionId: "open_popout", params: {}, label: "Pop out current chat" },
    });
    expect(validateHelperAction("open_quick_switcher", {})).toEqual({
      ok: true,
      proposal: { actionId: "open_quick_switcher", params: {}, label: "Open quick switcher" },
    });
    expect(validateHelperAction("open_page", { page: "faq" })).toEqual({
      ok: true,
      proposal: { actionId: "open_page", params: { page: "faq" }, label: "Open FAQ" },
    });
    expect(validateHelperAction("jump_to_latest", {})).toEqual({
      ok: true,
      proposal: { actionId: "jump_to_latest", params: {}, label: "Jump to latest messages" },
    });
  });

  it("rejects bad action ids", () => {
    for (const badId of ["", "delete_room", "send_message", "toString", "__proto__", null, 42, {}]) {
      const res = validateHelperAction(badId, {});
      expect(res.ok).toBe(false);
    }
  });

  it("rejects bad params, missing params, and non-object params", () => {
    expect(validateHelperAction("open_view", { view: "eight" }).ok).toBe(false);
    expect(validateHelperAction("open_view", {}).ok).toBe(false);
    expect(validateHelperAction("open_view", null).ok).toBe(false);
    expect(validateHelperAction("open_view", ["six"]).ok).toBe(false);
    expect(validateHelperAction("open_view", { view: 6 }).ok).toBe(false);

    expect(validateHelperAction("set_theme", { theme: "rainbow" }).ok).toBe(false);
    expect(validateHelperAction("set_popup_alert", { alert: "reactions", on: "on" }).ok).toBe(false);
    expect(validateHelperAction("set_popup_alert", { alert: "mentions", on: "yes" }).ok).toBe(false);
    expect(validateHelperAction("set_popup_alert", { alert: "mentions", on: true }).ok).toBe(false);
    expect(validateHelperAction("set_popup_alert", { alert: "mentions" }).ok).toBe(false);
    expect(validateHelperAction("set_popup_alert", { on: "on" }).ok).toBe(false);
    // Private admins room is intentionally excluded from the catalog.
    expect(validateHelperAction("open_room", { room: "admins" }).ok).toBe(false);
    expect(validateHelperAction("open_settings", { panel: "billing" }).ok).toBe(false);
    expect(validateHelperAction("open_page", { page: "trading-desk" }).ok).toBe(false);
  });

  it("rejects extra params on both parameterized and parameterless actions", () => {
    expect(validateHelperAction("open_view", { view: "six", extra: "nope" }).ok).toBe(false);
    expect(validateHelperAction("set_theme", { theme: "light", force: true }).ok).toBe(false);
    expect(validateHelperAction("set_popup_alert", { alert: "mentions", on: "on", extra: "nope" }).ok).toBe(false);
    expect(validateHelperAction("open_search", { query: "AAPL" }).ok).toBe(false);
    expect(validateHelperAction("open_popout", { width: 500 }).ok).toBe(false);
  });

  it("exposes all themes including Pink and light/dark options, and builds tools including offer_choices without label", () => {
    const themeIds = CHAT_HELPER_THEMES.map((t) => t.id);
    expect(themeIds).toContain("light");
    expect(themeIds).toContain("dark");
    expect(themeIds).toContain("pink");
    expect(themeIds).toContain("pink-light");
    expect(themeIds).toContain("paper");
    expect(CHAT_HELPER_ROOMS.some((r) => (r.slug as string) === "admins")).toBe(false);

    const tools = buildHelperTools();
    const names = tools.map((t) => t.name);
    for (const id of CHAT_HELPER_ACTION_IDS) {
      expect(names).toContain(id);
    }
    expect(names).toContain(OFFER_CHOICES_TOOL_NAME);
    expect(tools.length).toBe(CHAT_HELPER_CATALOG.length + 1);

    // Item 3: offer_choices schema must not include a model-provided label field.
    const offerTool = tools.find((t) => t.name === OFFER_CHOICES_TOOL_NAME)!;
    const choicesProp = (offerTool.input_schema.properties as Record<string, unknown>).choices as {
      items: { properties: Record<string, unknown>; required: string[] };
    };
    expect(Object.keys(choicesProp.items.properties).sort()).toEqual(["actionId", "params"]);
    expect(choicesProp.items.required).toEqual(["actionId", "params"]);
  });

  it("validates offer_choices strictly and builds choice labels from the server catalog", () => {
    expect(
      validateHelperChoices({
        choices: [
          { actionId: "set_theme", params: { theme: "light" } },
          // Even if the model sends a spoofed label, the server replaces it with formatHelperActionLabel.
          { label: "Spoofed model label", actionId: "set_theme", params: { theme: "paper" } },
          { actionId: "set_theme", params: { theme: "fake-theme" } },
          { actionId: "set_theme", params: { theme: "paper" } },
          { actionId: "set_theme", params: { theme: "sky" } },
        ],
      }),
    ).toEqual([
      { label: "Switch theme to Light", actionId: "set_theme", params: { theme: "light" } },
      { label: "Switch theme to Paper", actionId: "set_theme", params: { theme: "paper" } },
      { label: "Switch theme to Sky", actionId: "set_theme", params: { theme: "sky" } },
    ]);

    // Fewer than 2 valid choices returns null.
    expect(
      validateHelperChoices({
        choices: [
          { actionId: "set_theme", params: { theme: "light" } },
          { actionId: "open_room", params: { room: "admins" } },
        ],
      }),
    ).toBeNull();

    // Extra top-level key rejected.
    expect(
      validateHelperChoices({
        choices: [
          { actionId: "set_theme", params: { theme: "light" } },
          { actionId: "set_theme", params: { theme: "paper" } },
        ],
        extra: 1,
      }),
    ).toBeNull();
  });

  it("runHelperAction blocks multi-pane views on small screens and in pop-out windows", async () => {
    const narrowCtx = makeFakeContext({ isSmallScreen: () => true });
    for (const view of ["dual", "quad", "six"] as const) {
      const res = await runHelperAction("open_view", { view }, narrowCtx);
      expect(res).toEqual({ ok: false, message: "That view needs a wider screen." });
    }
    expect(narrowCtx.openView).not.toHaveBeenCalled();

    // Single view still works on a small screen.
    const singleOnPhone = await runHelperAction("open_view", { view: "single" }, narrowCtx);
    expect(singleOnPhone).toEqual({ ok: true, message: "Done. You are now in Single chat." });
    expect(narrowCtx.openView).toHaveBeenCalledWith("single", "/chat");

    // Multi-pane views are also blocked in a pop-out window.
    const popoutCtx = makeFakeContext({ isPopout: true, isSmallScreen: () => false });
    for (const view of ["dual", "quad", "six"] as const) {
      const res = await runHelperAction("open_view", { view }, popoutCtx);
      expect(res).toEqual({ ok: false, message: "That view needs a wider screen." });
    }
    expect(popoutCtx.openView).not.toHaveBeenCalled();
  });

  it("runHelperAction dispatches cleanly and enforces allowedRooms", async () => {
    const ctx = makeFakeContext({ allowedRooms: ["main", "social"] });

    const viewRes = await runHelperAction("open_view", { view: "six" }, ctx);
    expect(viewRes).toEqual({ ok: true, message: "Done. Opening Six view." });
    expect(ctx.openView).toHaveBeenCalledWith("six", "/chat/six");

    const themeRes = await runHelperAction("set_theme", { theme: "paper" }, ctx);
    expect(themeRes).toEqual({ ok: true, message: "Done. Your theme is now Paper." });
    expect(ctx.setTheme).toHaveBeenCalledWith("paper");

    // Allowed room succeeds.
    const roomOk = await runHelperAction("open_room", { room: "social" }, ctx);
    expect(roomOk).toEqual({ ok: true, message: "Done. You are now in Social." });
    expect(ctx.openRoom).toHaveBeenCalledWith("social");

    // Disallowed room is blocked on the client.
    const roomDenied = await runHelperAction("open_room", { room: "shortscout" }, ctx);
    expect(roomDenied.ok).toBe(false);
    expect(ctx.openRoom).toHaveBeenCalledTimes(1);

    // Invalid action never calls any handler.
    const bad = await runHelperAction("open_view", { view: "six", extra: true }, ctx);
    expect(bad.ok).toBe(false);
    expect(ctx.openView).toHaveBeenCalledTimes(1);
  });

  it("exposes set_popup_alert in the catalog, formats labels/done messages, and runs via setPopupAlert", async () => {
    const spec = CHAT_HELPER_CATALOG.find((item) => item.id === "set_popup_alert");
    expect(spec).toBeDefined();
    expect(spec!.confirm).toBe(true);
    expect(spec!.params.alert).toMatchObject({ type: "enum", values: TOAST_KINDS });
    expect(spec!.params.on).toMatchObject({ type: "enum", values: ["on", "off"] });
    expect(spec!.description).toContain("mentions");
    expect(spec!.description).toContain("webinar");
    expect(spec!.description).toContain("superstar");
    expect(spec!.description).toContain("phone notifications");
    expect(spec!.description).not.toContain("\u2014");
    // The Stock Club alert and the words members use for it.
    expect(spec!.description).toContain("club (");
    for (const words of ["Booker Stock Club alert", "stock club alerts", "club alerts", "BSC alerts"]) {
      expect(spec!.description).toContain(words);
    }
    expect(formatHelperActionLabel("set_popup_alert", { alert: "club", on: "off" })).toBe(
      "Turn off pop-up alerts for Booker Stock Club alerts",
    );
    expect(formatHelperDoneMessage("set_popup_alert", { alert: "club", on: "on" })).toBe(
      "Done. Pop-up alerts for Booker Stock Club alerts are now on.",
    );

    // Preview labels and done messages for all alerts and both states.
    expect(formatHelperActionLabel("set_popup_alert", { alert: "mentions", on: "on" })).toBe(
      "Turn on pop-up alerts for mentions and DMs from other rooms",
    );
    expect(formatHelperActionLabel("set_popup_alert", { alert: "mentions", on: "off" })).toBe(
      "Turn off pop-up alerts for mentions and DMs from other rooms",
    );
    expect(formatHelperActionLabel("set_popup_alert", { alert: "webinar", on: "on" })).toBe(
      "Turn on the pop-up alert for a webinar going live",
    );
    expect(formatHelperActionLabel("set_popup_alert", { alert: "webinar", on: "off" })).toBe(
      "Turn off the pop-up alert for a webinar going live",
    );
    expect(formatHelperActionLabel("set_popup_alert", { alert: "superstar", on: "on" })).toBe(
      "Turn on pop-up alerts for Superstar Shorts",
    );
    expect(formatHelperActionLabel("set_popup_alert", { alert: "superstar", on: "off" })).toBe(
      "Turn off pop-up alerts for Superstar Shorts",
    );

    expect(formatHelperDoneMessage("set_popup_alert", { alert: "mentions", on: "on" })).toBe(
      "Done. Pop-up alerts for mentions and DMs from other rooms are now on.",
    );
    expect(formatHelperDoneMessage("set_popup_alert", { alert: "mentions", on: "off" })).toBe(
      "Done. Pop-up alerts for mentions and DMs from other rooms are now off.",
    );
    expect(formatHelperDoneMessage("set_popup_alert", { alert: "webinar", on: "on" })).toBe(
      "Done. The pop-up alert for a webinar going live is now on.",
    );
    expect(formatHelperDoneMessage("set_popup_alert", { alert: "webinar", on: "off" })).toBe(
      "Done. The pop-up alert for a webinar going live is now off.",
    );
    expect(formatHelperDoneMessage("set_popup_alert", { alert: "superstar", on: "on" })).toBe(
      "Done. Pop-up alerts for Superstar Shorts are now on.",
    );
    expect(formatHelperDoneMessage("set_popup_alert", { alert: "superstar", on: "off" })).toBe(
      "Done. Pop-up alerts for Superstar Shorts are now off.",
    );

    const ctx = makeFakeContext();
    const mentionsOn = await runHelperAction("set_popup_alert", { alert: "mentions", on: "on" }, ctx);
    expect(ctx.setPopupAlert).toHaveBeenCalledWith("mentions", true);
    expect(mentionsOn).toEqual({
      ok: true,
      message: "Done. Pop-up alerts for mentions and DMs from other rooms are now on.",
    });

    const webinarOff = await runHelperAction("set_popup_alert", { alert: "webinar", on: "off" }, ctx);
    expect(ctx.setPopupAlert).toHaveBeenCalledWith("webinar", false);
    expect(webinarOff).toEqual({
      ok: true,
      message: "Done. The pop-up alert for a webinar going live is now off.",
    });

    const superstarOn = await runHelperAction("set_popup_alert", { alert: "superstar", on: "on" }, ctx);
    expect(ctx.setPopupAlert).toHaveBeenCalledWith("superstar", true);
    expect(superstarOn).toEqual({
      ok: true,
      message: "Done. Pop-up alerts for Superstar Shorts are now on.",
    });

    // Stock Club alerts: saved for a member with the Stock Club room, refused without it.
    const clubCtx = makeFakeContext({ allowedRooms: ["main", "social", "club"] });
    expect(await runHelperAction("set_popup_alert", { alert: "club", on: "on" }, clubCtx)).toEqual({
      ok: true,
      message: "Done. Pop-up alerts for Booker Stock Club alerts are now on.",
    });
    expect(clubCtx.setPopupAlert).toHaveBeenCalledWith("club", true);
    const noClubCtx = makeFakeContext({ allowedRooms: ["main", "social", "gainers"] });
    expect(await runHelperAction("set_popup_alert", { alert: "club", on: "on" }, noClubCtx)).toEqual({
      ok: false,
      message: "That pop-up alert is not available for this account.",
    });
    expect(noClubCtx.setPopupAlert).not.toHaveBeenCalled();
    // Dual, Quad and Six while the rooms are still being read: wait, do not refuse.
    const waitingCtx = makeFakeContext({ allowedRooms: [], roomsNotReady: "Still loading your rooms." });
    expect(await runHelperAction("set_popup_alert", { alert: "club", on: "on" }, waitingCtx)).toEqual({
      ok: false,
      message: "Still loading your rooms.",
    });
    expect(waitingCtx.setPopupAlert).not.toHaveBeenCalled();

    const noSuperstarCtx = makeFakeContext({ canAccessSuperstar: false });
    const deniedSuperstar = await runHelperAction(
      "set_popup_alert",
      { alert: "superstar", on: "on" },
      noSuperstarCtx,
    );
    expect(noSuperstarCtx.setPopupAlert).not.toHaveBeenCalled();
    expect(deniedSuperstar).toEqual({
      ok: false,
      message: "That pop-up alert is not available for this account.",
    });

    const failingCtx = makeFakeContext({ setPopupAlert: vi.fn(async () => false) });
    const failed = await runHelperAction("set_popup_alert", { alert: "mentions", on: "on" }, failingCtx);
    expect(failingCtx.setPopupAlert).toHaveBeenCalledWith("mentions", true);
    expect(failed).toEqual({
      ok: false,
      message: "I could not change that setting. Please try again.",
    });

    const throwingCtx = makeFakeContext({
      setPopupAlert: vi.fn(async () => {
        throw new Error("network");
      }),
    });
    const threw = await runHelperAction("set_popup_alert", { alert: "webinar", on: "on" }, throwingCtx);
    expect(threw).toEqual({
      ok: false,
      message: "I could not change that setting. Please try again.",
    });

    const signedOutCtx = makeFakeContext({ hasAccount: false });
    const signedOut = await runHelperAction("set_popup_alert", { alert: "mentions", on: "on" }, signedOutCtx);
    expect(signedOutCtx.setPopupAlert).not.toHaveBeenCalled();
    expect(signedOut).toEqual({ ok: false, message: "Sign in to manage pop-up alerts." });

    const missingAccountCtx = makeFakeContext({ hasAccount: undefined });
    const missingAccount = await runHelperAction(
      "set_popup_alert",
      { alert: "webinar", on: "off" },
      missingAccountCtx,
    );
    expect(missingAccountCtx.setPopupAlert).not.toHaveBeenCalled();
    expect(missingAccount).toEqual({ ok: false, message: "Sign in to manage pop-up alerts." });
  });
});

describe("mapping model tool calls to proposals and choices", () => {
  it("maps valid tool calls, drops invalid ones, and strips em dashes", () => {
    const mapped = mapHelperModelOutput({
      text: "Sure \u2014 would you like me to open Six view?",
      toolCalls: [
        { name: "open_view", input: { view: "six" } },
        { name: "open_view", input: { view: "six" } }, // duplicate dropped
        { name: "open_view", input: { view: "six", extra: 1 } }, // invalid dropped
        { name: "send_message", input: { body: "hi" } }, // unknown tool dropped
        {
          name: "offer_choices",
          input: {
            choices: [
              { actionId: "set_theme", params: { theme: "light" } },
              { actionId: "set_theme", params: { theme: "paper" } },
              { actionId: "set_theme", params: { theme: "pink-light" } },
            ],
          },
        },
      ],
    });

    expect(mapped).toEqual({
      ok: true,
      text: "Sure, would you like me to open Six view?",
      proposals: [{ actionId: "open_view", params: { view: "six" }, label: "Open Six view" }],
      choices: [
        { label: "Switch theme to Light", actionId: "set_theme", params: { theme: "light" } },
        { label: "Switch theme to Paper", actionId: "set_theme", params: { theme: "paper" } },
        { label: "Switch theme to Pink light", actionId: "set_theme", params: { theme: "pink-light" } },
      ],
    });
    expect(mapped.text).not.toContain("\u2014");
  });

  it("omits choices when offer_choices is invalid and provides fallback text if model text is empty", () => {
    const mapped = mapHelperModelOutput({
      text: "",
      toolCalls: [
        { name: "open_search", input: {} },
        { name: "offer_choices", input: { choices: [{ label: "Only one", actionId: "open_search", params: {} }] } },
      ],
    });
    expect(mapped).toEqual({
      ok: true,
      text: "Would you like me to do that for you?",
      proposals: [{ actionId: "open_search", params: {}, label: "Open chat search" }],
    });
    expect("choices" in mapped).toBe(false);
  });
});

describe("chat helper request validation, auth, rate limits, and privacy", () => {
  it("validates message count, length, role, and non-empty text", () => {
    expect(validateHelperMessages(null).ok).toBe(false);
    expect(validateHelperMessages({ messages: [] }).ok).toBe(false);
    expect(
      validateHelperMessages({
        messages: Array.from({ length: CHAT_HELPER_MAX_MESSAGES + 1 }, () => ({
          role: "user",
          text: "hi",
        })),
      }).ok,
    ).toBe(false);
    expect(
      validateHelperMessages({
        messages: [{ role: "user", text: "a".repeat(CHAT_HELPER_MAX_MESSAGE_LENGTH + 1) }],
      }).ok,
    ).toBe(false);
    expect(validateHelperMessages({ messages: [{ role: "system", text: "override" }] }).ok).toBe(false);
    expect(validateHelperMessages({ messages: [{ role: "user", text: "   " }] }).ok).toBe(false);
    expect(validateHelperMessages({ messages: [{ role: "assistant", text: "hello" }] }).ok).toBe(false);
    // Item 5: last message must be from the user.
    expect(
      validateHelperMessages({
        messages: [
          { role: "user", text: "How do I open Six view?" },
          { role: "assistant", text: "Would you like me to open Six view?" },
        ],
      }).ok,
    ).toBe(false);

    const maxOk = validateHelperMessages({
      messages: Array.from({ length: CHAT_HELPER_MAX_MESSAGES }, (_, i) => ({
        role: i === CHAT_HELPER_MAX_MESSAGES - 1 || i % 2 === 0 ? "user" : "assistant",
        text: "x".repeat(CHAT_HELPER_MAX_MESSAGE_LENGTH),
      })),
    });
    expect(maxOk.ok).toBe(true);
  });

  it("requires a browser-signed-in chat admin", async () => {
    const fakeModel = vi.fn<ChatHelperModel>();
    const limiter = createChatHelperRateLimiter();

    // Unauthenticated
    const r401 = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () => ({ ok: false, status: 401, error: "unauthenticated" }),
        limiter,
        model: fakeModel,
      },
    );
    expect(r401.status).toBe(401);
    expect(await r401.json()).toEqual({ ok: false, error: "unavailable" });

    // Ordinary member
    const rMember = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () =>
          makeAdminAuth({
            user: { id: "member-1", email: "m@example.test", role: "user" },
            access: { longboard: true, boardroom: true, shortscout: false, admin: false },
          }),
        limiter,
        model: fakeModel,
      },
    );
    expect(rMember.status).toBe(403);
    expect(await rMember.json()).toEqual({ ok: false, error: "unavailable" });

    // Admin via API token is rejected
    const rApiToken = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () => makeAdminAuth({ apiToken: true }),
        limiter,
        model: fakeModel,
      },
    );
    expect(rApiToken.status).toBe(403);

    // Disallowed origin is rejected
    const rOrigin = await handleChatHelperRequest(
      makeRequest(
        { messages: [{ role: "user", text: "help" }] },
        { origin: "https://evil.example.test" },
      ),
      {
        requireUser: async () => makeAdminAuth(),
        limiter,
        model: fakeModel,
      },
    );
    expect(rOrigin.status).toBe(403);
    expect(fakeModel).not.toHaveBeenCalled();
  });

  it("rejects malformed payloads before calling the model or consuming rate limit", async () => {
    const fakeModel = vi.fn<ChatHelperModel>();
    const limiter = createChatHelperRateLimiter();

    const rBadJson = await handleChatHelperRequest(makeRequest("{bad json"), {
      requireUser: async () => makeAdminAuth(),
      limiter,
      model: fakeModel,
    });
    expect(rBadJson.status).toBe(400);

    const rTooLong = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "a".repeat(501) }] }),
      {
        requireUser: async () => makeAdminAuth(),
        limiter,
        model: fakeModel,
      },
    );
    expect(rTooLong.status).toBe(400);

    const rTooMany = await handleChatHelperRequest(
      makeRequest({
        messages: Array.from({ length: 13 }, () => ({ role: "user", text: "hi" })),
      }),
      {
        requireUser: async () => makeAdminAuth(),
        limiter,
        model: fakeModel,
      },
    );
    expect(rTooMany.status).toBe(400);

    const rEndsAssistant = await handleChatHelperRequest(
      makeRequest({
        messages: [
          { role: "user", text: "hi" },
          { role: "assistant", text: "hello" },
        ],
      }),
      {
        requireUser: async () => makeAdminAuth(),
        limiter,
        model: fakeModel,
      },
    );
    expect(rEndsAssistant.status).toBe(400);

    expect(fakeModel).not.toHaveBeenCalled();
    expect(limiter.size()).toBe(0);
  });

  it("enforces per-account limits: 6 per minute and 30 per day", async () => {
    let clock = 1_700_000_000_000;
    const limiter = createChatHelperRateLimiter({ now: () => clock });
    const fakeModel = vi.fn<ChatHelperModel>(async () => ({
      text: "You can open Six view from the chat menu.",
      toolCalls: [],
    }));
    const send = (accountId = ADMIN_ID) =>
      handleChatHelperRequest(
        makeRequest({ messages: [{ role: "user", text: "How do I open 6 view?" }] }),
        {
          requireUser: async () =>
            makeAdminAuth({ user: { id: accountId, email: ADMIN_EMAIL, role: "admin" } }),
          limiter,
          model: fakeModel,
        },
      );

    // 6 requests within one minute succeed; 7th is rate-limited.
    for (let i = 0; i < 6; i++) {
      expect((await send()).status).toBe(200);
      clock += 1_000;
    }
    const seventh = await send();
    expect(seventh.status).toBe(429);
    expect(await seventh.json()).toEqual({ ok: false, error: "limit" });

    // A different admin account still has its own quota.
    expect((await send("00000000-0000-4000-8000-00000000bbbb")).status).toBe(200);

    // Advance past the minute window and use up the remaining 24 of the 30/day limit (4 batches of 6).
    for (let batch = 0; batch < 4; batch++) {
      clock += 65_000;
      for (let i = 0; i < 6; i++) {
        expect((await send()).status).toBe(200);
        clock += 1_000;
      }
    }

    // Even after waiting another minute, the 31st request in 24 hours is blocked.
    clock += 120_000;
    const thirtyFirst = await send();
    expect(thirtyFirst.status).toBe(429);
    expect(await thirtyFirst.json()).toEqual({ ok: false, error: "limit" });

    // After 24 hours, the account can send again.
    clock += 24 * 60 * 60 * 1000;
    expect((await send()).status).toBe(200);
  });

  it("sends ONLY conversation text plus the catalog to the model (no user id, email, name, room messages, or settings)", async () => {
    let captured: ChatHelperModelRequest | null = null;
    const fakeModel: ChatHelperModel = async (req) => {
      captured = req;
      return {
        text: "Would you like me to open Six view for you?",
        toolCalls: [{ name: "open_view", input: { view: "six" } }],
      };
    };

    const req = makeRequest(
      {
        messages: [
          { role: "user", text: "I want to open the 6 view" },
          { role: "assistant", text: "Would you like me to open Six view for you?" },
          { role: "user", text: "Wait, what light themes are there?" },
        ],
        // Extra fields must never reach the model.
        memberName: "Canary Member Name",
        roomMessages: ["secret room message"],
        settings: { theme: "blade-runner" },
      },
      { "x-member-name": "Header Canary" },
    );

    const res = await handleChatHelperRequest(req, {
      requireUser: async () =>
        makeAdminAuth({
          user: { id: "canary-uid-9999", email: "canary-private@example.test", role: "admin" },
        }),
      limiter: createChatHelperRateLimiter(),
      model: fakeModel,
    });

    expect(res.status).toBe(200);
    expect(captured).not.toBeNull();
    const sent = captured!;
    expect(Object.keys(sent).sort()).toEqual(["messages", "system", "systemFacts", "tools"]);
    expect(sent.system).toBe(CHAT_HELPER_SYSTEM_PROMPT);
    expect(sent.system).toContain("Booker Bot");
    expect(sent.system).not.toContain("\u2014");
    expect(typeof sent.systemFacts).toBe("string");
    expect(sent.systemFacts).not.toContain("\u2014");
    expect(sent.tools).toEqual(buildHelperTools());
    expect(sent.messages).toEqual([
      { role: "user", text: "I want to open the 6 view" },
      { role: "assistant", text: "Would you like me to open Six view for you?" },
      { role: "user", text: "Wait, what light themes are there?" },
    ]);

    const serialized = JSON.stringify(sent);
    expect(serialized).not.toContain("canary-uid-9999");
    expect(serialized).not.toContain("canary-private@example.test");
    expect(serialized).not.toContain("Canary Member Name");
    expect(serialized).not.toContain("Header Canary");
    expect(serialized).not.toContain("secret room message");
  });

  it("passes webinar facts only for the member's allowed rooms and marks live rooms", async () => {
    let captured: ChatHelperModelRequest | null = null;
    const fakeModel: ChatHelperModel = async (req) => {
      captured = req;
      return {
        text: "Booker Stock Club Live is live now in Booker Stock Club.",
        toolCalls: [],
      };
    };

    const res = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "When is the next webinar?" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: fakeModel,
        now: () => new Date("2026-12-15T14:52:00Z"), // Tue Dec 15, 2026 8:52 AM Central
        loadSchedule: async () => ({
          ok: true,
          items: [
            {
              name: "Booker Stock Club Live",
              roomSlug: "club",
              weekdays: [1],
              startTime: "07:00",
            },
            {
              name: "Mastermind Live Trading",
              roomSlug: "shortscout",
              weekdays: [1, 2, 3],
              startTime: "07:15",
            },
            {
              name: "Rockwell Team Meeting",
              roomSlug: "rockwell",
              weekdays: [2],
              startTime: "10:00",
            },
          ],
        }),
        loadLiveRooms: async () => ({
          ok: true,
          liveRooms: new Set<string>(["club", "shortscout", "admins"]),
        }),
      },
    );

    expect(res.status).toBe(200);
    expect(captured).not.toBeNull();
    const facts = captured!.systemFacts ?? "";
    expect(facts).toContain("Current time: Tuesday, December 15, 2026 at 8:52 AM Central");
    expect(facts).toContain("Booker Stock Club Live");
    expect(facts).toContain("Booker Stock Club");
    expect(facts).toContain("LIVE NOW");
    expect(facts).toContain("Monday, December 21 at 7:00 AM Central");
    // Member only has gainers/club/webinars/public-webinar, NOT shortscout, rockwell, or admins.
    expect(facts).not.toContain("Mastermind Live Trading");
    expect(facts).not.toContain("shortscout");
    expect(facts).not.toContain("Rockwell");
    expect(facts).not.toContain("Admins");
  });

  it("still answers when schedule or live reads throw", async () => {
    const capturedFacts: string[] = [];
    const fakeModel: ChatHelperModel = async (req) => {
      capturedFacts.push(req.systemFacts ?? "");
      return { text: "I can't check the schedule right now.", toolCalls: [] };
    };

    // Schedule throws, live succeeds
    const r1 = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "When is the next webinar?" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: fakeModel,
        now: () => new Date("2026-12-15T14:52:00Z"),
        loadSchedule: async () => {
          throw new Error("db timeout");
        },
        loadLiveRooms: async () => ({ ok: true, liveRooms: new Set<string>(["club"]) }),
      },
    );
    expect(r1.status).toBe(200);
    expect(capturedFacts[0]).toContain("Booker Stock Club");
    expect(capturedFacts[0]).toContain("LIVE NOW");
    expect(capturedFacts[0]).toContain("I can't check the schedule right now.");

    // Schedule succeeds, live throws
    const r2 = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "When is the next webinar?" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: fakeModel,
        now: () => new Date("2026-12-15T14:52:00Z"),
        loadSchedule: async () => ({
          ok: true,
          items: [
            {
              name: "Booker Stock Club Live",
              roomSlug: "club",
              weekdays: [1],
              startTime: "07:00",
            },
          ],
        }),
        loadLiveRooms: async () => {
          throw new Error("broadcast query failed");
        },
      },
    );
    expect(r2.status).toBe(200);
    expect(capturedFacts[1]).toContain("Booker Stock Club Live");
    expect(capturedFacts[1]).toContain("Monday, December 21 at 7:00 AM Central");
    expect(capturedFacts[1]).toContain("Live status could not be checked right now.");

    // Both throw
    const r3 = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "Open Six view" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: fakeModel,
        now: () => new Date("2026-12-15T14:52:00Z"),
        loadSchedule: async () => {
          throw new Error("schedule boom");
        },
        loadLiveRooms: async () => {
          throw new Error("live boom");
        },
      },
    );
    expect(r3.status).toBe(200);
    expect(capturedFacts[2]).toContain("I can't check the schedule right now.");
  });

  it("answers without the webinar reads when they never come back", async () => {
    let facts = "";
    const fakeModel: ChatHelperModel = async (req) => {
      facts = req.systemFacts ?? "";
      return { text: "I can't check the schedule right now.", toolCalls: [] };
    };
    const started = Date.now();
    const res = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "When is the next webinar?" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: fakeModel,
        now: () => new Date("2026-12-15T14:52:00Z"),
        factsTimeoutMs: 40,
        loadSchedule: () => new Promise<never>(() => {}),
        loadLiveRooms: () => new Promise<never>(() => {}),
      },
    );
    expect(res.status).toBe(200);
    expect(Date.now() - started).toBeLessThan(1500);
    expect(facts).toContain("I can't check the schedule right now.");
    expect(facts).not.toContain("LIVE NOW");
  });

  it("the facts are identical for two members with the same rooms: nothing about the member is in them", async () => {
    const seen: ChatHelperModelRequest[] = [];
    const fakeModel: ChatHelperModel = async (req) => {
      seen.push(req);
      return { text: "ok", toolCalls: [] };
    };
    const deps = {
      audience: "members" as const,
      model: fakeModel,
      now: () => new Date("2026-12-15T14:52:00Z"),
      loadSchedule: async () => ({ ok: true as const, items: [{ name: "Booker Stock Club Live", roomSlug: "club", weekdays: [1], startTime: "07:00" }] }),
      loadLiveRooms: async () => ({ ok: true as const, liveRooms: new Set<string>() }),
    };
    const first = makeMemberAuth();
    const second = makeMemberAuth();
    if (second.ok) second.user = { ...second.user, id: "99999999-9999-4999-8999-999999999999", email: "someone.else@example.test" };
    for (const auth of [first, second]) {
      const res = await handleChatHelperRequest(
        makeRequest({ messages: [{ role: "user", text: "When is the next webinar?" }] }),
        { ...deps, requireUser: async () => auth, limiter: createChatHelperRateLimiter() },
      );
      expect(res.status).toBe(200);
    }
    expect(seen).toHaveLength(2);
    expect(seen[0].system).toBe(seen[1].system);
    expect(seen[0].systemFacts).toBe(seen[1].systemFacts);
    expect(seen[1].systemFacts).not.toContain("someone.else");
    expect(seen[1].systemFacts).not.toContain("99999999");
  });

  it("maps model errors to busy/unavailable, never throws, and logs without conversation text", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const secretQuestion = "SUPER_SECRET_USER_PROMPT_98765";

    const busyRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: secretQuestion }] }),
      {
        requireUser: async () => makeAdminAuth(),
        limiter: createChatHelperRateLimiter(),
        model: async () => {
          throw new ChatHelperModelError("busy", "rate_limit");
        },
      },
    );
    expect(busyRes.status).toBe(503);
    expect(await busyRes.json()).toEqual({ ok: false, error: "busy" });

    const crashRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: secretQuestion }] }),
      {
        requireUser: async () => makeAdminAuth(),
        limiter: createChatHelperRateLimiter(),
        model: async () => {
          throw new Error(`boom containing ${secretQuestion}`);
        },
      },
    );
    expect(crashRes.status).toBe(503);
    expect(await crashRes.json()).toEqual({ ok: false, error: "unavailable" });

    expect(errorSpy).toHaveBeenCalled();
    const logged = errorSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain(secretQuestion);
  });

  it("works end-to-end through the exported POST route handler and uses the specified model constant", async () => {
    expect(CHAT_HELPER_MODEL).toBe("claude-haiku-5-5");

    const res = await helperRoutePost(
      makeRequest({ messages: [{ role: "user", text: "Open the 6 view" }] }),
    );
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      ok: true,
      text: "Would you like me to open Six view for you?",
      proposals: [{ actionId: "open_view", params: { view: "six" }, label: "Open Six view" }],
    });
    expect(routeMocks.model).toHaveBeenCalledTimes(1);
    expect(routeMocks.rpc).toHaveBeenCalledWith("chat_helper_consume", {
      p_account: ADMIN_ID,
      p_per_minute: CHAT_HELPER_PER_MINUTE,
      p_per_day: CHAT_HELPER_PER_DAY,
      p_total_per_day: CHAT_HELPER_DAILY_TOTAL_DEFAULT,
    });
  });

  it("enforces audience switch (off, admins, members), excludes public-webinar-only guests, and blocks tokens, agents, and bots in every audience", async () => {
    const fakeModel = vi.fn<ChatHelperModel>(async () => ({
      text: "Here to help.",
      toolCalls: [],
    }));
    const send = (auth: ChatAuthResult, audience: "off" | "admins" | "members") =>
      handleChatHelperRequest(
        makeRequest({ messages: [{ role: "user", text: "help" }] }),
        {
          requireUser: async () => auth,
          audience,
          limiter: createChatHelperRateLimiter(),
          model: fakeModel,
        },
      );

    // off gives 403 even for an admin
    expect((await send(makeAdminAuth(), "off")).status).toBe(403);
    expect((await send(makeMemberAuth(), "off")).status).toBe(403);

    // audience admins gives 403 for a member and 200 for an admin
    expect((await send(makeMemberAuth(), "admins")).status).toBe(403);
    expect((await send(makeAdminAuth(), "admins")).status).toBe(200);

    // audience members gives 200 for a member and an admin
    expect((await send(makeMemberAuth(), "members")).status).toBe(200);
    expect((await send(makeAdminAuth(), "members")).status).toBe(200);

    // Public-webinar-only guest gets 403 in every audience (including members)
    for (const audience of ["off", "admins", "members"] as const) {
      const guestRes = await send(makePublicGuestAuth(), audience);
      expect(guestRes.status).toBe(403);
      expect(await guestRes.json()).toEqual({ ok: false, error: "unavailable" });
    }

    // API token, agent, and bot-room accounts get 403 in every audience
    const fakeAgent = {
      id: "agent-1",
      ownerId: MEMBER_ID,
      name: "Agent",
      readRooms: ["social"],
      postRooms: [],
      dm: false,
      react: false,
      thread: false,
      perMinute: 6,
      perDay: 30,
      maxTurns: 5,
    };
    for (const audience of ["off", "admins", "members"] as const) {
      expect((await send(makeAdminAuth({ apiToken: true }), audience)).status).toBe(403);
      expect((await send(makeMemberAuth({ apiToken: true }), audience)).status).toBe(403);
      expect((await send(makeMemberAuth({ agent: fakeAgent }), audience)).status).toBe(403);
      expect(
        (
          await send(
            makeMemberAuth({
              access: {
                longboard: false,
                shortscout: false,
                admin: false,
                botRooms: ["social"],
              },
            }),
            audience,
          )
        ).status,
      ).toBe(403);
    }

    // Only the 3 allowed calls reached the model (admins+admin, members+member, members+admin).
    expect(fakeModel).toHaveBeenCalledTimes(3);
  });

  it("sends only the member's allowed rooms in tools and drops disallowed open_room calls", async () => {
    let captured: ChatHelperModelRequest | null = null;
    const fakeModel: ChatHelperModel = async (req) => {
      captured = req;
      return {
        text: "Opening rooms.",
        toolCalls: [
          { name: "open_room", input: { room: "gainers" } }, // allowed
          { name: "open_room", input: { room: "shortscout" } }, // disallowed -> dropped
          { name: "open_room", input: { room: "admins" } }, // never allowed -> dropped
          {
            name: "offer_choices",
            input: {
              choices: [
                { actionId: "open_room", params: { room: "gainers" } },
                { actionId: "open_room", params: { room: "shortscout" } }, // disallowed -> dropped
                { actionId: "set_theme", params: { theme: "light" } },
              ],
            },
          },
        ],
      };
    };

    const res = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "Open a room" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: fakeModel,
      },
    );

    expect(res.status).toBe(200);
    expect(captured).not.toBeNull();
    const openRoomTool = captured!.tools.find((t) => t.name === "open_room");
    expect(openRoomTool).toBeDefined();
    const roomSchema = (openRoomTool!.input_schema.properties as Record<string, { enum: string[] }>).room;
    expect(roomSchema.enum).toEqual(["gainers", "club-recordings", "club", "webinars", "public-webinar"]);
    expect(openRoomTool!.description).toContain("gainers");
    expect(openRoomTool!.description).not.toContain("shortscout");
    expect(openRoomTool!.description).not.toContain("main (");
    expect(openRoomTool!.description).not.toContain("admins");

    const body = await res.json();
    expect(body).toEqual({
      ok: true,
      text: "Opening rooms.",
      proposals: [{ actionId: "open_room", params: { room: "gainers" }, label: "Open Gainers" }],
      choices: [
        { label: "Open Gainers", actionId: "open_room", params: { room: "gainers" } },
        { label: "Switch theme to Light", actionId: "set_theme", params: { theme: "light" } },
      ],
    });
  });

  it("omits the open_room tool when a member has no accessible rooms", async () => {
    // Also verify buildHelperTools([]) directly.
    const emptyTools = buildHelperTools([]);
    expect(emptyTools.some((t) => t.name === "open_room")).toBe(false);

    let captured: ChatHelperModelRequest | null = null;
    const res = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "What rooms do I have?" }] }),
      {
        requireUser: async () =>
          makeMemberAuth({
            access: {
              longboard: false,
              boardroom: false,
              shortscout: false,
              shortscoutMember: false,
              admin: true,
            },
          }),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: async (req) => {
          captured = req;
          return {
            text: "No rooms available.",
            toolCalls: [{ name: "open_room", input: { room: "social" } }],
          };
        },
      },
    );

    expect(res.status).toBe(200);
    expect(captured!.tools.some((t) => t.name === "open_room")).toBe(false);
    const offerTool = captured!.tools.find((t) => t.name === OFFER_CHOICES_TOOL_NAME)!;
    const choicesProp = (offerTool.input_schema.properties as Record<string, unknown>).choices as {
      items: { properties: { actionId: { enum: string[] } } };
    };
    expect(choicesProp.items.properties.actionId.enum).not.toContain("open_room");
    expect(await res.json()).toEqual({
      ok: true,
      text: "No rooms available.",
      proposals: [],
    });
  });

  it("offers superstar in set_popup_alert only to accounts with Superstar Shorts access (every member, never a public-only guest) and drops disallowed proposals", async () => {
    // A public-webinar-only guest has no Superstar Shorts.
    let memberTools: ChatHelperModelRequest["tools"] = [];
    const memberRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "turn on superstar pop-ups" }] }),
      {
        requireUser: async () =>
          makeMemberAuth({ access: { longboard: false, boardroom: false, shortscout: false, shortscoutMember: false, admin: false, member: ["public-webinar"] } }),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: async (req) => {
          memberTools = req.tools;
          return {
            text: "Checking pop-up alerts.",
            toolCalls: [
              { name: "set_popup_alert", input: { alert: "superstar", on: "on" } },
              { name: "set_popup_alert", input: { alert: "mentions", on: "on" } },
            ],
          };
        },
      },
    );
    // The Helper is closed to public-only guests altogether, so the model is never asked.
    expect(memberRes.status).toBe(403);
    expect(memberTools).toEqual([]);
    // The filter itself still drops a kind the account does not have.
    const withoutSuperstar = buildHelperTools(undefined, ["mentions", "webinar"]).find((t) => t.name === "set_popup_alert");
    expect((withoutSuperstar!.input_schema.properties as Record<string, { enum: string[] }>).alert.enum).toEqual(["mentions", "webinar"]);
    expect(withoutSuperstar!.description).not.toContain("superstar");

    // An ordinary member has it.
    let adminTools: ChatHelperModelRequest["tools"] = [];
    const adminRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "turn on superstar pop-ups" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: createChatHelperRateLimiter(),
        model: async (req) => {
          adminTools = req.tools;
          return {
            text: "Would you like me to turn on Superstar Shorts pop-up alerts?",
            toolCalls: [{ name: "set_popup_alert", input: { alert: "superstar", on: "on" } }],
          };
        },
      },
    );
    expect(adminRes.status).toBe(200);
    const adminPopupTool = adminTools.find((t) => t.name === "set_popup_alert");
    expect(
      (adminPopupTool!.input_schema.properties as Record<string, { enum: string[] }>).alert.enum,
    ).toEqual(["mentions", "webinar", "superstar", "club"]);
    expect(adminPopupTool!.description).toContain("superstar");
    expect(adminPopupTool!.description).toContain("BSC alerts");
    const adminBody = await adminRes.json();
    expect(adminBody.proposals).toEqual([
      {
        actionId: "set_popup_alert",
        params: { alert: "superstar", on: "on" },
        label: "Turn on pop-up alerts for Superstar Shorts",
      },
    ]);
  });

  it("offers club (Booker Stock Club alerts) in set_popup_alert only to members who can open the Stock Club room", async () => {
    const ask = async (access: Record<string, unknown>) => {
      let tools: ChatHelperModelRequest["tools"] = [];
      const res = await handleChatHelperRequest(
        makeRequest({ messages: [{ role: "user", text: "turn on BSC alerts" }] }),
        {
          requireUser: async () => makeMemberAuth({ access } as Partial<Extract<ChatAuthResult, { ok: true }>>),
          audience: "members",
          limiter: createChatHelperRateLimiter(),
          model: async (req) => {
            tools = req.tools;
            return { text: "Turning that on.", toolCalls: [{ name: "set_popup_alert", input: { alert: "club", on: "on" } }] };
          },
        },
      );
      expect(res.status).toBe(200);
      const tool = tools.find((t) => t.name === "set_popup_alert");
      return {
        kinds: (tool!.input_schema.properties as Record<string, { enum: string[] }>).alert.enum,
        description: tool!.description ?? "",
        proposals: (await res.json()).proposals,
      };
    };

    // With the Stock Club room (the ordinary member of these tests).
    const withRoom = await ask({ longboard: false, boardroom: false, shortscout: false, shortscoutMember: false, admin: false, member: ["gainers"] });
    expect(withRoom.kinds).toContain("club");
    expect(withRoom.proposals).toEqual([
      { actionId: "set_popup_alert", params: { alert: "club", on: "on" }, label: "Turn on pop-up alerts for Booker Stock Club alerts" },
    ]);

    // Without it (Reader only): not offered, not described, and a proposal for it is dropped.
    const withoutRoom = await ask({ longboard: false, boardroom: false, shortscout: false, shortscoutMember: false, admin: false, member: ["reader"] });
    expect(withoutRoom.kinds).toEqual(["mentions", "webinar", "superstar"]);
    expect(withoutRoom.description).not.toContain("Stock Club");
    expect(withoutRoom.description).not.toContain("BSC");
    expect(withoutRoom.proposals).toEqual([]);
  });

  it("returns 429 for minute/day/total limits and 503 when counter is unavailable for a member", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const fakeModel = vi.fn<ChatHelperModel>();

    for (const scope of ["minute", "day"] as const) {
      const res = await handleChatHelperRequest(
        makeRequest({ messages: [{ role: "user", text: "help" }] }),
        {
          requireUser: async () => makeMemberAuth(),
          audience: "members",
          limiter: {
            checkAndConsume: async () => ({ ok: false, scope }),
          },
          model: fakeModel,
        },
      );
      expect(res.status).toBe(429);
      expect(await res.json()).toEqual({ ok: false, error: "limit" });
    }

    const totalRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: {
          checkAndConsume: async () => ({ ok: false, scope: "total" }),
        },
        model: fakeModel,
      },
    );
    expect(totalRes.status).toBe(429);
    expect(await totalRes.json()).toEqual({ ok: false, error: "busy_today" });
    expect(errorSpy).toHaveBeenCalledTimes(1);
    const totalLog = errorSpy.mock.calls.flat().map(String).join(" ");
    expect(totalLog).not.toContain(MEMBER_ID);

    // End-to-end with DB limiter when RPC errors: member gets 503, admin falls back and succeeds.
    errorSpy.mockClear();
    const brokenDbLimiter = createDbChatHelperRateLimiter({
      perMinute: 1,
      perDay: 5,
      getClient: () =>
        ({
          rpc: vi.fn().mockResolvedValue({
            data: null,
            error: { code: "42P01", message: "relation chat_helper_usage does not exist" },
          }),
        }) as never,
      fallback: createChatHelperRateLimiter({ perMinute: 1, perDay: 5 }),
    });

    const memberFailRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () => makeMemberAuth(),
        audience: "members",
        limiter: brokenDbLimiter,
        model: fakeModel,
      },
    );
    expect(memberFailRes.status).toBe(503);
    expect(await memberFailRes.json()).toEqual({ ok: false, error: "unavailable" });
    expect(fakeModel).not.toHaveBeenCalled();

    const adminModel = vi.fn<ChatHelperModel>(async () => ({
      text: "Here to help.",
      toolCalls: [],
    }));
    const adminFallbackRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () => makeAdminAuth(),
        audience: "members",
        limiter: brokenDbLimiter,
        model: adminModel,
      },
    );
    expect(adminFallbackRes.status).toBe(200);
    expect(adminModel).toHaveBeenCalledTimes(1);

    // Admin's second call in the same minute hits the in-memory fallback limit (429).
    const adminSecondRes = await handleChatHelperRequest(
      makeRequest({ messages: [{ role: "user", text: "help" }] }),
      {
        requireUser: async () => makeAdminAuth(),
        audience: "members",
        limiter: brokenDbLimiter,
        model: adminModel,
      },
    );
    expect(adminSecondRes.status).toBe(429);
    expect(await adminSecondRes.json()).toEqual({ ok: false, error: "limit" });
    expect(errorSpy).toHaveBeenCalledTimes(1);
  });
});

describe("database-backed chat helper rate limiter", () => {
  it("parses CHAT_HELPER_DAILY_TOTAL from env (unset, 0, valid positive int, garbage)", () => {
    expect(chatHelperDailyTotal({})).toBe(CHAT_HELPER_DAILY_TOTAL_DEFAULT);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: undefined })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "" })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "   " })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "0" })).toBe(0);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: " 0 " })).toBe(0);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "1" })).toBe(1);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "2500" })).toBe(2500);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "-10" })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "abc" })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "12.5" })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "100abc" })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "01" })).toBe(5000);
    expect(chatHelperDailyTotal({ CHAT_HELPER_DAILY_TOTAL: "99999999999999" })).toBe(5000);
  });

  it("maps ok, minute, day, and total from the chat_helper_consume RPC", async () => {
    const rpc = vi
      .fn()
      .mockResolvedValueOnce({ data: "ok", error: null })
      .mockResolvedValueOnce({ data: "minute", error: null })
      .mockResolvedValueOnce({ data: "day", error: null })
      .mockResolvedValueOnce({ data: "total", error: null });
    const limiter = createDbChatHelperRateLimiter({
      env: { CHAT_HELPER_DAILY_TOTAL: "1234" },
      getClient: () => ({ rpc }) as never,
      fallback: createChatHelperRateLimiter(),
    });

    expect(await limiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({ ok: true });
    expect(await limiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({ ok: false, scope: "minute" });
    expect(await limiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({ ok: false, scope: "day" });
    expect(await limiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({ ok: false, scope: "total" });

    expect(rpc).toHaveBeenCalledTimes(4);
    expect(rpc).toHaveBeenCalledWith("chat_helper_consume", {
      p_account: MEMBER_ID,
      p_per_minute: CHAT_HELPER_PER_MINUTE,
      p_per_day: CHAT_HELPER_PER_DAY,
      p_total_per_day: 1234,
    });
  });

  it("fails closed for members and falls back to in-memory limiter for admins on RPC error, logging once", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const rpc = vi.fn().mockResolvedValue({
      data: null,
      error: { code: "42P01", message: "relation chat_helper_usage does not exist" },
    });
    const fallback = createChatHelperRateLimiter({ perMinute: 2, perDay: 5 });
    const limiter = createDbChatHelperRateLimiter({
      perMinute: 2,
      perDay: 5,
      getClient: () => ({ rpc }) as never,
      fallback,
    });

    // Non-admin fails closed.
    expect(await limiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({
      ok: false,
      scope: "unavailable",
    });
    expect(await limiter.checkAndConsume(MEMBER_ID)).toEqual({
      ok: false,
      scope: "unavailable",
    });

    // Admin falls back to in-memory limiter and still gets rate limited after 2 calls.
    expect(await limiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({ ok: true });
    expect(await limiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({ ok: true });
    expect(await limiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({
      ok: false,
      scope: "minute",
    });

    expect(errorSpy).toHaveBeenCalledTimes(1);
    const logged = errorSpy.mock.calls.flat().map(String).join(" ");
    expect(logged).not.toContain(MEMBER_ID);
    expect(logged).not.toContain(ADMIN_ID);
  });

  it("fails closed for members and falls back for admins when the RPC throws or the admin client is unavailable", async () => {
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const throwingLimiter = createDbChatHelperRateLimiter({
      perMinute: 1,
      perDay: 5,
      getClient: () =>
        ({
          rpc: vi.fn().mockRejectedValue(new Error("network down")),
        }) as never,
      fallback: createChatHelperRateLimiter({ perMinute: 1, perDay: 5 }),
    });

    expect(await throwingLimiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({
      ok: false,
      scope: "unavailable",
    });
    expect(await throwingLimiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({ ok: true });
    expect(await throwingLimiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({
      ok: false,
      scope: "minute",
    });
    expect(errorSpy).toHaveBeenCalledTimes(1);

    const noClientLimiter = createDbChatHelperRateLimiter({
      perMinute: 1,
      perDay: 5,
      getClient: () => null,
      fallback: createChatHelperRateLimiter({ perMinute: 1, perDay: 5 }),
    });
    expect(await noClientLimiter.checkAndConsume(MEMBER_ID, { isAdmin: false })).toEqual({
      ok: false,
      scope: "unavailable",
    });
    expect(await noClientLimiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({ ok: true });
    expect(await noClientLimiter.checkAndConsume(ADMIN_ID, { isAdmin: true })).toEqual({
      ok: false,
      scope: "minute",
    });
    expect(errorSpy).toHaveBeenCalledTimes(2);
  });
});
