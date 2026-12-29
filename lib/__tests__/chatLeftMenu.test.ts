import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import MultiNav from "@/components/chat/multiNav/MultiNav";
import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";
import { expect, it, vi } from "vitest";
import { CHAT_THEME_VALUES } from "@/lib/chatTheme";
import { chatLayoutOf, pieces, recentOnline, showChatLayout } from "@/components/chat/juniper/layout";
import { destination, menuShape } from "@/components/chat/multiNav/menu";

it("isolates the shared layout from ordinary rooms, stages and popouts", () => {
  expect(CHAT_THEME_VALUES.map(chatLayoutOf).filter(Boolean)).toEqual(["juniper", "rowan", "alder"]);
  for (const theme of CHAT_THEME_VALUES) {
    expect(showChatLayout(theme, true, false, false)).toBe(false);
    expect(showChatLayout(theme, false, true, false)).toBe(false);
    expect(showChatLayout(theme, false, false, true)).toBe(false);
  }
});

it.each(["dual", "quad", "six"] as const)("reserves room only on the four desktop looks in %s", view => {
  for (const theme of CHAT_THEME_VALUES) {
    expect(menuShape(theme, view, 1099)).toBeNull();
    const supported = ["juniper", "linden", "rowan", "alder"].includes(theme);
    expect(menuShape(theme, view, 1100)).toBe(supported ? "narrow" : null);
    for (const width of [1120, 1440, 1920])
      expect(menuShape(theme, view, width)).toBe(!supported ? null : theme === "rowan" && view === "dual" ? "full" : "narrow");
  }
});

it("targets the last touched pane, focusing an existing room without placing a duplicate", () => {
  const shown = ["main", "social", "main", undefined];
  expect(destination(shown, 0, "club")).toEqual({ index: 0, place: true });
  expect(destination(shown, 3, "club")).toEqual({ index: 3, place: true });
  expect(destination(shown, 3, "social")).toEqual({ index: 1, place: false });
  expect(destination(shown, 2, "main")).toEqual({ index: 2, place: false });
});

it("keeps 640 pixels for the conversation beside either new rail", () => {
  for (const [id, threshold] of [["rowan", 1204], ["alder", 1248]] as const) {
    expect(pieces(threshold - 1, false, true, true, undefined, 240, id).table).toBe(false);
    expect(pieces(threshold, false, true, true, undefined, 240, id).table).toBe(true);
  }
});

vi.mock("@/components/chat/SidebarFold", () => ({ useSidebarOrder: () => ({ saved: ["community", "lb"] }) }));
vi.mock("@/components/chat/ChatActivityContext", () => ({
  useSharedChatActivity: () => ({ data: {
    roomMessageCounts: { social: 3, main: 5 }, roomCounts: {}, roomLevels: { main: "muted" },
  } }),
}));

it("renders allowed rooms in saved order with activity, pane and host information", () => {
  const render = (studioHost: boolean) => renderToStaticMarkup(createElement(MultiNav, {
    shape: "full", rooms: ["main", "social"], studioHost, studioMemberRooms: ["main"],
    gainers: false, live: new Set<ChatRoom>(["main"]), shown: ["main", "social"], active: 1,
    place: () => true, focus: () => {}, guard: () => true,
  }));
  const html = render(true);
  expect(html.match(/data-menu-room="[^"]+"/g)).toEqual(['data-menu-room="social"', 'data-menu-room="main"']);
  expect(html).toContain('aria-label="Rooms. Open in pane 2"');
  expect(html).toMatch(/data-menu-room="social"[^>]*data-unread="3"[^>]*aria-current="true"/);
  expect(html).not.toContain('data-unread="5"');
  expect(html).toContain("On air");
  expect(html).toContain("/chat/studio?room=main");
  // Two groups can use the same short name: a screen reader hears the whole one.
  expect(html).toMatch(/Chat \+ Webinars<span class="[^"]*"> \([^)]+\)<\/span>/);
  expect(render(false)).not.toContain("/chat/studio");
});

it("identifies online members by their most recent human message", () => {
  const messages = [
    { member_id: "a" }, { member_id: "b" }, { member_id: "a", author_label: "New" },
    { member_id: "c", bot_slug: "helper" }, { member_id: "d" },
  ] as PublicChatMessage[];
  const ids = new Set(["a", "b", "c", "unknown"]);
  expect(recentOnline(ids, messages, 8)).toEqual([["a", messages[2]], ["b", messages[1]]]);
  expect(recentOnline(ids, messages, 1)).toEqual([["a", messages[2]]]);
});
