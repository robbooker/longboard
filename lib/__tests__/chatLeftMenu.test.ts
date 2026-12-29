import { expect, it } from "vitest";
import { CHAT_THEME_VALUES } from "@/lib/chatTheme";
import { chatLayoutOf, pieces, showChatLayout } from "@/components/chat/juniper/layout";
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
