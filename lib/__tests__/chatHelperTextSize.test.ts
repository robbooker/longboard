import { describe, expect, it, vi } from "vitest";
import {
  buildHelperTools,
  CHAT_HELPER_ACTION_IDS,
  CHAT_HELPER_CATALOG,
  formatHelperActionLabel,
  formatHelperDoneMessage,
  runHelperAction,
  validateHelperAction,
  validateHelperChoices,
  type HelperActionContext,
} from "@/lib/chatHelperActions";
import { multiViewHelperContext, type MultiViewHelperBrowser, type MultiViewHelperHost } from "@/lib/chatHelperMultiView";
import { CHAT_HELPER_SYSTEM_PROMPT } from "@/lib/chatHelperServer";
import type { ChatTextSize } from "@/lib/chatTextSize";

const SIZES = ["s", "m", "l", "xl", "xxl"] as const;
const WHERE = "You can change it any time in Profile settings.";

/** A chat whose text size is `now`; setTextSize changes it, as the real one does. */
function chat(now: ChatTextSize = "m") {
  let size = now;
  const setTextSize = vi.fn((next: ChatTextSize) => {
    size = next;
  });
  const ctx: HelperActionContext = {
    allowedRooms: ["main"],
    openView: vi.fn(),
    setTheme: vi.fn(),
    getTextSize: () => size,
    setTextSize,
    setPopupAlert: vi.fn(async () => true),
    openRoom: vi.fn(),
    openSettings: vi.fn(() => true),
    openSearch: vi.fn(() => true),
    openPopout: vi.fn((): "opened" => "opened"),
    openQuickSwitcher: vi.fn(() => true),
    openPage: vi.fn(() => true),
    jumpToLatest: vi.fn(() => true),
  };
  return { ctx, setTextSize, size: () => size };
}

describe("Booker Bot: set_text_size", () => {
  it("is in the catalog beside set_theme, asks before acting, and takes a size or one step", () => {
    expect(CHAT_HELPER_ACTION_IDS.indexOf("set_text_size")).toBe(CHAT_HELPER_ACTION_IDS.indexOf("set_theme") + 1);
    const spec = CHAT_HELPER_CATALOG.find((action) => action.id === "set_text_size")!;
    expect(spec.title).toBe("Change text size");
    expect(spec.confirm).toBe(true);
    expect(spec.params.size).toMatchObject({ type: "enum", values: [...SIZES, "bigger", "smaller"] });
  });

  it("is described to the model so everyday requests map to it", () => {
    const tool = buildHelperTools(["main"], []).find((candidate) => candidate.name === "set_text_size")!;
    expect(tool.input_schema).toMatchObject({
      type: "object",
      properties: { size: { type: "string", enum: [...SIZES, "bigger", "smaller"] } },
      required: ["size"],
      additionalProperties: false,
    });
    const description = tool.description!;
    // Every size by id and name, the two steps, "too small", "normal", "largest", and where the setting is.
    for (const words of ["s (Small)", "m (Default)", "l (Large)", "xl (Larger)", "xxl (Largest)", "bigger or smaller", "too small", "normal", "largest", "Profile settings"]) {
      expect(description).toContain(words);
    }
    expect(description).not.toContain("\u2014");
    // The standing instructions name it too, and it can be one of the option buttons.
    expect(CHAT_HELPER_SYSTEM_PROMPT).toContain("set_text_size");
    expect(CHAT_HELPER_SYSTEM_PROMPT).toContain("Profile settings");
    const offer = buildHelperTools(["main"], []).find((candidate) => candidate.name === "offer_choices")!;
    expect(JSON.stringify(offer.input_schema)).toContain("set_text_size");
  });

  it("accepts the five sizes and the two steps, and nothing else", () => {
    for (const size of [...SIZES, "bigger", "smaller"]) expect(validateHelperAction("set_text_size", { size }).ok).toBe(true);
    for (const size of ["huge", "XL", "1.4", "", "biggest"]) expect(validateHelperAction("set_text_size", { size }).ok).toBe(false);
    expect(validateHelperAction("set_text_size", {}).ok).toBe(false);
    expect(validateHelperAction("set_text_size", { size: 2 }).ok).toBe(false);
    expect(validateHelperAction("set_text_size", { size: "l", force: true }).ok).toBe(false);
  });

  it("words the offer in plain English", () => {
    expect(validateHelperAction("set_text_size", { size: "bigger" })).toEqual({
      ok: true,
      proposal: { actionId: "set_text_size", params: { size: "bigger" }, label: "Make the text bigger" },
    });
    expect(formatHelperActionLabel("set_text_size", { size: "smaller" })).toBe("Make the text smaller");
    expect(formatHelperActionLabel("set_text_size", { size: "m" })).toBe("Set text size to Default");
    expect(formatHelperActionLabel("set_text_size", { size: "xxl" })).toBe("Set text size to Largest");
    expect(formatHelperDoneMessage("set_text_size", { size: "l" })).toBe(`Done. Your text size is now Large. ${WHERE}`);
  });

  it("can be offered as option buttons, with labels the server writes", () => {
    expect(
      validateHelperChoices({
        choices: [
          { actionId: "set_text_size", params: { size: "l" }, label: "model wording" },
          { actionId: "set_text_size", params: { size: "xl" } },
          { actionId: "set_text_size", params: { size: "enormous" } },
        ],
      }),
    ).toEqual([
      { label: "Set text size to Large", actionId: "set_text_size", params: { size: "l" } },
      { label: "Set text size to Larger", actionId: "set_text_size", params: { size: "xl" } },
    ]);
  });

  it("sets a named size, says what it changed and where the setting lives", async () => {
    const { ctx, setTextSize } = chat("m");
    expect(await runHelperAction("set_text_size", { size: "xxl" }, ctx)).toEqual({ ok: true, message: `Done. Your text size is now Largest. ${WHERE}` });
    expect(setTextSize).toHaveBeenCalledWith("xxl");
    expect(await runHelperAction("set_text_size", { size: "m" }, ctx)).toEqual({ ok: true, message: `Done. Your text size is now Default. ${WHERE}` });
    expect(setTextSize).toHaveBeenLastCalledWith("m");
  });

  it("bigger and smaller move one step from the size on screen, and name the new size", async () => {
    const { ctx, setTextSize, size } = chat("m");
    expect(await runHelperAction("set_text_size", { size: "bigger" }, ctx)).toEqual({ ok: true, message: `Done. Your text size is now Large. ${WHERE}` });
    expect(await runHelperAction("set_text_size", { size: "bigger" }, ctx)).toEqual({ ok: true, message: `Done. Your text size is now Larger. ${WHERE}` });
    expect(size()).toBe("xl");
    expect(await runHelperAction("set_text_size", { size: "smaller" }, ctx)).toEqual({ ok: true, message: `Done. Your text size is now Large. ${WHERE}` });
    expect(setTextSize.mock.calls).toEqual([["l"], ["xl"], ["l"]]);
  });

  it("at either end it changes nothing and says the text is already at the limit", async () => {
    const top = chat("xxl");
    expect(await runHelperAction("set_text_size", { size: "bigger" }, top.ctx)).toEqual({ ok: true, message: `Your text is already at the largest size. ${WHERE}` });
    expect(top.setTextSize).not.toHaveBeenCalled();
    const bottom = chat("s");
    expect(await runHelperAction("set_text_size", { size: "smaller" }, bottom.ctx)).toEqual({ ok: true, message: `Your text is already at the smallest size. ${WHERE}` });
    expect(bottom.setTextSize).not.toHaveBeenCalled();
    // One step back from the end still works.
    expect((await runHelperAction("set_text_size", { size: "smaller" }, top.ctx)).message).toBe(`Done. Your text size is now Larger. ${WHERE}`);
  });

  it("asking for the size already on screen says so and saves nothing", async () => {
    const { ctx, setTextSize } = chat("l");
    expect(await runHelperAction("set_text_size", { size: "l" }, ctx)).toEqual({ ok: true, message: `Your text size is already Large. ${WHERE}` });
    expect(setTextSize).not.toHaveBeenCalled();
  });

  it("refuses a size that does not exist before touching the chat", async () => {
    const { ctx, setTextSize } = chat();
    expect(await runHelperAction("set_text_size", { size: "huge" }, ctx)).toEqual({ ok: false, message: "That action is not available." });
    expect(setTextSize).not.toHaveBeenCalled();
  });

  it("no line it can say has an em dash", async () => {
    for (const now of SIZES) {
      for (const size of [...SIZES, "bigger", "smaller"]) {
        const { message } = await runHelperAction("set_text_size", { size }, chat(now).ctx);
        expect(message).not.toContain("\u2014");
        expect(message.endsWith(WHERE)).toBe(true);
      }
    }
  });

  it("in the Dual, Quad and Six views it is one setting for every card, with no card involved", async () => {
    const host: MultiViewHelperHost = { view: "six", unit: "card", allowedRooms: ["main"], rooms: "ready", hasMember: true, canAccessSuperstar: false, panes: [{ room: "main", label: "LB", jumpToLatest: vi.fn(() => true) }], active: 0, guard: vi.fn(() => false), focus: vi.fn(), place: vi.fn(() => true) };
    const browser: MultiViewHelperBrowser = { go: vi.fn(), isSmallScreen: () => false, chooseDualView: vi.fn(), openPopout: vi.fn(() => true), dispatch: vi.fn(), setTheme: vi.fn(), getTextSize: vi.fn((): ChatTextSize => "xl"), setTextSize: vi.fn(), setPopupAlert: vi.fn(async () => true) };
    const ctx = multiViewHelperContext(host, browser);
    // Even while a message is being sent (the guard), as with the theme.
    expect(await runHelperAction("set_text_size", { size: "bigger" }, ctx)).toEqual({ ok: true, message: `Done. Your text size is now Largest. ${WHERE}` });
    expect(browser.setTextSize).toHaveBeenCalledWith("xxl");
    expect(host.focus).not.toHaveBeenCalled();
    expect(ctx.describeAction!("set_text_size", { size: "bigger" })).toBeNull();
  });
});
