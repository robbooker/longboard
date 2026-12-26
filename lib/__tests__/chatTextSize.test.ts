import { describe, it, expect, vi } from "vitest";
import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import postcss from "postcss";
import ChatTextSizeScope from "@/components/chat/ChatTextSizeScope";
import {
  CHAT_TEXT_SIZES,
  CHAT_TEXT_SIZE_COOKIE,
  CHAT_TEXT_SIZE_DEFAULT,
  CHAT_TEXT_SIZE_IDS,
  CHAT_TEXT_SIZE_SAVE_DELAY_MS,
  chatTextSizeCookie,
  chatTextSizeFromCookieHeader,
  chatTextSizeFromCookies,
  chatTextSizeLabel,
  chatTextSizeScale,
  createChatTextSizeStore,
  parseChatTextSize,
  stepChatTextSize,
  type ChatTextSize,
} from "@/lib/chatTextSize";

const root = path.resolve(__dirname, "../..");
const read = (file: string) => readFileSync(path.join(root, file), "utf8");
const jar = (cookies: Record<string, string>) => ({ get: (name: string) => (name in cookies ? { value: cookies[name] } : undefined) });

describe("chat text size: the setting", () => {
  it("has five steps, Small to Largest, and Default is today's size", () => {
    expect(CHAT_TEXT_SIZES.map((size) => [size.id, size.label, size.scale])).toEqual([
      ["s", "Small", 0.9],
      ["m", "Default", 1],
      ["l", "Large", 1.12],
      ["xl", "Larger", 1.25],
      ["xxl", "Largest", 1.4],
    ]);
    expect(CHAT_TEXT_SIZE_DEFAULT).toBe("m");
    expect(chatTextSizeScale("m")).toBe(1);
    expect(chatTextSizeLabel("xl")).toBe("Larger");
  });

  it("reads only the five ids", () => {
    for (const id of CHAT_TEXT_SIZE_IDS) expect(parseChatTextSize(id)).toBe(id);
    for (const bad of ["", "M", "xs", "xxxl", "bigger", "1.4", 1, null, undefined, {}, ["m"]]) expect(parseChatTextSize(bad)).toBeNull();
  });

  it("steps one size at a time and stops at each end", () => {
    expect(stepChatTextSize("m", "bigger")).toBe("l");
    expect(stepChatTextSize("l", "bigger")).toBe("xl");
    expect(stepChatTextSize("xl", "bigger")).toBe("xxl");
    expect(stepChatTextSize("xxl", "bigger")).toBeNull();
    expect(stepChatTextSize("m", "smaller")).toBe("s");
    expect(stepChatTextSize("xxl", "smaller")).toBe("xl");
    expect(stepChatTextSize("s", "smaller")).toBeNull();
  });
});

describe("chat text size: the cookie and the first paint", () => {
  it("writes a year-long cookie for the chat pages only", () => {
    expect(chatTextSizeCookie("xl")).toBe("longboard-chat-text-size=xl; Path=/chat; Max-Age=31536000; SameSite=Lax");
  });

  it("reads the saved size from the request's cookies, and nothing from a bad or missing one", () => {
    expect(chatTextSizeFromCookies(jar({ [CHAT_TEXT_SIZE_COOKIE]: "xxl" }))).toBe("xxl");
    expect(chatTextSizeFromCookies(jar({ [CHAT_TEXT_SIZE_COOKIE]: "huge" }))).toBeNull();
    expect(chatTextSizeFromCookies(jar({ "longboard-chat-theme": "xl" }))).toBeNull();
  });

  it("reads the same cookie in the browser", () => {
    expect(chatTextSizeFromCookieHeader("longboard-chat-theme=dark; longboard-chat-text-size=l; other=1")).toBe("l");
    expect(chatTextSizeFromCookieHeader("longboard-chat-text-size=nope")).toBeNull();
    expect(chatTextSizeFromCookieHeader("x-longboard-chat-text-size=l")).toBeNull();
    expect(chatTextSizeFromCookieHeader("")).toBeNull();
  });

  it("the server draws the saved size on the chat's root, and Default when nothing is saved", () => {
    const html = (initial: ChatTextSize | null) => renderToString(createElement(ChatTextSizeScope, { initial }, createElement("main", null, "chat")));
    expect(html("xxl")).toBe('<div data-chat-text-size="xxl" style="display:contents"><main>chat</main></div>');
    expect(html(null)).toContain('data-chat-text-size="m"');
  });

  it("every chat page is wrapped: the layout reads the cookie and hands it to the root", () => {
    const layout = read("app/chat/layout.tsx");
    expect(layout).toContain("chatTextSizeFromCookies(await cookies())");
    expect(layout).toMatch(/<ChatTextSizeScope initial=\{[^}]+\}>\{children\}<\/ChatTextSizeScope>/);
  });
});

describe("chat text size: the store", () => {
  function setup(device: ChatTextSize | null = null) {
    const timers: Array<{ run: () => void; cancelled: boolean }> = [];
    const io = {
      read: vi.fn(() => device),
      write: vi.fn(),
      saveAccount: vi.fn(),
      schedule: vi.fn((run: () => void, ms: number) => {
        expect(ms).toBe(CHAT_TEXT_SIZE_SAVE_DELAY_MS);
        const timer = { run, cancelled: false };
        timers.push(timer);
        return () => {
          timer.cancelled = true;
        };
      }),
    };
    const store = createChatTextSizeStore(io);
    const seen = vi.fn();
    store.subscribe(seen);
    const elapse = () => timers.splice(0).forEach((timer) => !timer.cancelled && timer.run());
    return { store, io, seen, elapse };
  }

  it("shows Default until a size is chosen, and writes nothing on its own", () => {
    const { store, io } = setup();
    expect(store.get()).toBe("m");
    expect(io.write).not.toHaveBeenCalled();
    expect(io.saveAccount).not.toHaveBeenCalled();
    expect(setup("xl").store.get()).toBe("xl");
  });

  it("a pick shows at once, is kept on the device, and is saved to the account once after quick clicks", () => {
    const { store, io, seen, elapse } = setup();
    store.set("l");
    store.set("xl");
    store.set("xxl");
    expect(store.get()).toBe("xxl");
    expect(seen).toHaveBeenCalledTimes(3);
    expect(io.write.mock.calls).toEqual([["l"], ["xl"], ["xxl"]]);
    expect(io.saveAccount).not.toHaveBeenCalled();
    elapse();
    expect(io.saveAccount.mock.calls).toEqual([["xxl"]]);
  });

  it("picking Default again is saved too, so other devices go back to it", () => {
    const { store, io, elapse } = setup("xl");
    store.set("m");
    elapse();
    expect(io.write).toHaveBeenCalledWith("m");
    expect(io.saveAccount).toHaveBeenCalledWith("m");
  });

  it("ignores a size that does not exist", () => {
    const { store, io, seen } = setup();
    store.set("huge" as ChatTextSize);
    expect(store.get()).toBe("m");
    expect(seen).not.toHaveBeenCalled();
    expect(io.write).not.toHaveBeenCalled();
  });

  it("the account's size wins over the device's copy, unless one was picked on this page", () => {
    const fresh = setup("m");
    fresh.store.adoptAccount("xl");
    expect(fresh.store.get()).toBe("xl");
    expect(fresh.io.write).toHaveBeenCalledWith("xl");
    expect(fresh.seen).toHaveBeenCalledTimes(1);
    // Following the account is not a change to save back to it.
    fresh.elapse();
    expect(fresh.io.saveAccount).not.toHaveBeenCalled();

    const picked = setup("m");
    picked.store.set("s");
    picked.store.adoptAccount("xxl");
    expect(picked.store.get()).toBe("s");

    // Never chosen on any device, or a value from a newer version: the device's size stays.
    const none = setup("l");
    none.store.adoptAccount(null);
    none.store.adoptAccount("huge");
    expect(none.store.get()).toBe("l");
    expect(none.io.write).not.toHaveBeenCalled();
  });

  it("a change from another tab shows here and is not saved a second time", () => {
    const { store, io, seen, elapse } = setup();
    store.set("l");
    store.sync("xxl");
    expect(store.get()).toBe("xxl");
    expect(seen).toHaveBeenCalledTimes(2);
    elapse();
    expect(io.saveAccount).not.toHaveBeenCalled();
    store.sync(null);
    expect(store.get()).toBe("xxl");
  });

  it("a change still waiting is saved when the page goes away, once", () => {
    const { store, io, elapse } = setup();
    store.saveWaiting();
    expect(io.saveAccount).not.toHaveBeenCalled();
    store.set("xl");
    store.saveWaiting();
    expect(io.saveAccount.mock.calls).toEqual([["xl"]]);
    elapse();
    store.saveWaiting();
    expect(io.saveAccount).toHaveBeenCalledTimes(1);
  });
});

/**
 * The chat's style sheets whose type follows the setting: every sheet at the top of
 * components/chat/, and the cards. (The apps that live in folders of their own, such as the
 * Trading Desk, the Studio and the games, keep their sizes.)
 */
const SCALED_SHEETS = [
  ...readdirSync(path.join(root, "components/chat")).filter((file) => file.endsWith(".module.css")).map((file) => `components/chat/${file}`),
  ...readdirSync(path.join(root, "components/chat/cards")).filter((file) => file.endsWith(".css")).map((file) => `components/chat/cards/${file}`),
];
/** Sizes in those sheets that stay put on purpose, each with its reason. */
const FIXED_ON_PURPOSE: Record<string, string> = {
  "components/chat/ChatLookPicker.module.css|.sizeName": "the five Text size buttons keep one size, so the row never reflows as a step is pressed",
  "components/chat/ChatImagePreview.module.css|.step": "a drawn glyph in a fixed box (an icon, not reading text), so it stays the size of its button",
  "components/chat/ChatInstallGuide.module.css|.header button": "a drawn glyph in a fixed box (an icon, not reading text), so it stays the size of its button",
  "components/chat/GoLiveAlerts.module.css|.close": "a drawn glyph in a fixed box (an icon, not reading text), so it stays the size of its button",
  "components/chat/ChatToasts.module.css|.close": "a drawn glyph in a fixed box (an icon, not reading text), so it stays the size of its button",
  "components/chat/ChatFaqPage.module.css|.sign": "a drawn glyph in a fixed box (an icon, not reading text), so it stays the size of its button",
  "components/chat/ChatLookPicker.module.css|.name": "the theme and colour names under their swatches keep one size, so a long name is never broken mid-word in its narrow column",
};
const ABSOLUTE_SIZE = /(^|[\s(,])-?(\d+\.?\d*|\.\d+)(px|rem)\b|var\(--ui-text-/;

describe("chat text size: the style sheets", () => {
  it("chatTextSize.css holds each step's number, and no rule at all for Default", () => {
    const rules: Record<string, string> = {};
    postcss.parse(read("components/chat/chatTextSize.css")).walkRules((rule) => {
      const id = rule.selector.match(/^\[data-chat-text-size="([a-z]+)"\]$/)?.[1];
      expect(id, rule.selector).toBeTruthy();
      rule.walkDecls((decl) => {
        expect(decl.prop).toBe("--chat-text-scale");
        rules[id!] = decl.value;
      });
    });
    const expected = Object.fromEntries(CHAT_TEXT_SIZES.filter((size) => size.id !== "m").map((size) => [size.id, String(size.scale)]));
    expect(rules).toEqual(expected);
  });

  it("every type size in the chat's own sheets is multiplied by the setting", () => {
    const missed: string[] = [];
    let scaled = 0;
    for (const file of SCALED_SHEETS) {
      postcss.parse(read(file)).walkDecls((decl) => {
        if (decl.prop !== "font-size" && decl.prop !== "font") return;
        // For `font`, only the size counts: drop the line height and the family.
        const size = decl.prop === "font" ? decl.value.replace(/\/\s*[\d.]+(px|rem)?/, "").replace(/\s(var\(--chat-font|[A-Za-z"'-]+,|system-ui|Helvetica|ui-monospace|monospace|sans-serif).*$/, "") : decl.value;
        if (size.includes("--chat-text-scale")) return void scaled++;
        // Relative sizes (inherit, em, %, container units) follow their surroundings already.
        if (!ABSOLUTE_SIZE.test(size) || /cq[a-z]/.test(size)) return;
        const selector = (decl.parent as postcss.Rule).selector ?? "";
        if (FIXED_ON_PURPOSE[`${file}|${selector}`]) return;
        missed.push(`${file}: ${selector} { ${decl.prop}: ${decl.value} }`);
      });
    }
    // To fix a line listed here: write the size as calc(13px * var(--chat-text-scale, 1)).
    expect(missed).toEqual([]);
    expect(scaled).toBeGreaterThan(500);
  });

  it("at Default the number is 1: every scaled size is its old size times the setting, nothing else", () => {
    for (const file of SCALED_SHEETS) {
      postcss.parse(read(file)).walkDecls((decl) => {
        if (!decl.value.includes("--chat-text-scale")) return;
        // Type sizes and line heights, and the few fixed boxes that hold one line of scaled text (count badges, a two-line label).
        expect(["font-size", "font", "line-height", "height", "min-width", "border-radius"], `${file}: ${decl.prop}`).toContain(decl.prop);
        const uses = decl.value.match(/var\(--chat-text-scale[^)]*\)/g) ?? [];
        // Always with the fallback 1, so a page outside the chat's root draws the old size.
        expect(uses.length, `${file}: ${decl.value}`).toBeGreaterThan(0);
        for (const use of uses) expect(use, `${file}: ${decl.value}`).toBe("var(--chat-text-scale, 1)");
      });
    }
  });

  it("a line height in px grows with its text, so bigger text is never clipped or overlapped", () => {
    const fixed: string[] = [];
    for (const file of SCALED_SHEETS) {
      postcss.parse(read(file)).walkDecls((decl) => {
        const scaledFont = decl.prop === "font" && decl.value.includes("--chat-text-scale") && /\)\/\d[\d.]*px/.test(decl.value);
        const lineHeight = decl.prop === "line-height" && /^[\d.]+px$/.test(decl.value.trim());
        if (scaledFont || lineHeight) fixed.push(`${file}: ${(decl.parent as postcss.Rule).selector} { ${decl.prop}: ${decl.value} }`);
      });
    }
    expect(fixed).toEqual([]);
  });

  it("a message box on a phone never goes under 16px, so an iPhone does not zoom the page when it is tapped", () => {
    const composer = read("components/chat/ChatComposer.module.css");
    expect(composer).toContain("@media (pointer: coarse) { .input { font-size: calc(16px * max(1, var(--chat-text-scale, 1))); } }");
  });
});

describe("chat text size: the migration", () => {
  const up = read("supabase/migrations/20270211120000_chat_text_size.sql"),
    down = read("supabase/rollbacks/20270211120000_chat_text_size.down.sql");

  it("adds one nullable column that takes only the five ids", () => {
    expect(up).toMatch(/alter table public\.chat_activity_preferences\s+add column if not exists text_size text;/);
    const sql = up.replace(/^--.*$/gm, "");
    expect(sql).not.toMatch(/not null|default/i);
    const list = up.match(/text_size in \(([^)]+)\)/)?.[1].split(",").map((id) => id.trim().replace(/'/g, ""));
    expect(list).toEqual([...CHAT_TEXT_SIZE_IDS]);
  });

  it("can be rolled back", () => {
    expect(down).toMatch(/drop constraint if exists chat_activity_preferences_text_size_check;/);
    expect(down).toMatch(/drop column if exists text_size;/);
  });
});
