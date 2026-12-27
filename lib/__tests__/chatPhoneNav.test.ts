import { readFileSync } from "node:fs";
import path from "node:path";
import postcss from "postcss";
import { describe, expect, it } from "vitest";
import { CHAT_PHONE_QUERY, chatPhoneDeepLink, chatPhoneScreen, withChatPhoneScreen } from "../chatPhoneNav";

describe("chat phone navigation", () => {
  it("opens the list for plain /chat and a conversation for room, DM, thread and message links", () => {
    expect(chatPhoneDeepLink("/chat")).toBe(false);
    expect(chatPhoneDeepLink("/chat?popout=1")).toBe(false);
    expect(chatPhoneDeepLink("http://localhost:3204/chat?room=social")).toBe(true);
    expect(chatPhoneDeepLink("/chat?room=main&dm=abc")).toBe(true);
    expect(chatPhoneDeepLink("/chat?dm=abc")).toBe(true);
    expect(chatPhoneDeepLink("/chat?room=main&thread=abc")).toBe(true);
    expect(chatPhoneDeepLink("/chat#chat-message-123")).toBe(true);
    expect(chatPhoneDeepLink("/chat#top")).toBe(false);
  });
  it("keeps other history fields when marking the screen", () => {
    const state = { __NA: true, chatReply: { target: "x", depth: 1 } };
    const next = withChatPhoneScreen(state, "conversation");
    expect(next).toEqual({ ...state, chatPhone: "conversation" });
    expect(chatPhoneScreen(next)).toBe("conversation");
    expect(chatPhoneScreen(withChatPhoneScreen(next, "list"))).toBe("list");
    expect(chatPhoneScreen(null)).toBe(null);
    expect(chatPhoneScreen({ chatPhone: "other" })).toBe(null);
    expect(withChatPhoneScreen(null, "list")).toEqual({ chatPhone: "list" });
  });
});

// The server cannot know the screen, so plain /chat is first drawn in a start state
// (data-phone-start) and the stylesheet shows a phone its list at once, with the rules the page's
// script then keeps (data-phone). A rule for the phone's list that leaves the start state out moves
// every row a moment after the page appears: these checks keep the two together
// (scripts/tests/chat-phone-list-steady-browser.mjs measures the rows in a browser).
describe("the phone's list is the same before and after the page's script", () => {
  const PHONE = '[data-phone="true"]';
  const START = '[data-phone-start="list"]';
  const OFF_PHONE = `not all and ${CHAT_PHONE_QUERY}`;
  const rules: Array<{ selector: string; media: string[]; body: string }> = [];
  postcss.parse(readFileSync(path.join(process.cwd(), "components/chat/PublicChat.module.css"), "utf8")).walkRules((rule) => {
    const media: string[] = [];
    for (let at = rule.parent; at && at.type !== "root"; at = at.parent) if (at.type === "atrule" && (at as postcss.AtRule).name === "media") media.push((at as postcss.AtRule).params);
    const body = rule.nodes.map((node) => node.toString().replace(/\s+/g, " ")).join("; ");
    for (const selector of rule.selectors) rules.push({ selector: selector.replace(/\s+/g, " "), media, body });
  });

  it("every rule for the phone's list and the conversation over it covers the start state too, on a phone's screen", () => {
    const list = rules.filter((rule) => rule.selector.startsWith(".shell") && rule.selector.includes(PHONE) && /> \.roomTabs|> \.chat|\.roomMark/.test(rule.selector) && !rule.media.some((query) => query.includes("prefers-reduced-motion")));
    expect(list.length).toBeGreaterThanOrEqual(20);
    for (const rule of list) {
      expect(rule.selector, rule.selector).toContain(START);
      expect(rule.media, rule.selector).toEqual([CHAT_PHONE_QUERY]);
    }
  });

  it("the start state is styled only by the phone's own screen rule, or by its opposite", () => {
    const start = rules.filter((rule) => rule.selector.includes("[data-phone-start"));
    expect(start.length).toBeGreaterThan(30);
    for (const rule of start) {
      if (rule.selector.includes(":not(")) continue; // left out of a rule for other screens: the next test
      expect([CHAT_PHONE_QUERY, OFF_PHONE], rule.selector).toContain(rule.media.join(" | "));
    }
  });

  it("a mark kept off the phone's list is kept off the start state on a phone's screen, and given on every other", () => {
    const marks = rules.filter((rule) => rule.selector.includes(`:not(${PHONE}`));
    expect(marks.length).toBeGreaterThan(10);
    for (const mark of marks) {
      // Wide screens only: never a phone's screen, so the start state needs no word.
      if (mark.media.some((query) => query.includes("min-width"))) continue;
      expect(mark.media, mark.selector).toEqual([]);
      expect(mark.selector, mark.selector).toContain(`:not(${PHONE}, ${START})`);
      // The DM list is not in the server's drawing: it has no start state.
      if (mark.selector.includes("[data-dm-list]")) continue;
      const twin = mark.selector.replace(`:not(${PHONE}, ${START})`, START);
      expect(rules.filter((rule) => rule.selector === twin && rule.media.join() === OFF_PHONE).map((rule) => rule.body), twin).toEqual([mark.body]);
    }
  });
});
