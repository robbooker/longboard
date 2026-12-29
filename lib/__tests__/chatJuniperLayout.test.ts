import { describe, expect, it } from "vitest";
import { liveRoom, pieces, showChatLayout, studioLink } from "@/components/chat/juniper/layout";
import { CHAT_THEME_VALUES } from "@/lib/chatTheme";

describe("Juniper navigation", () => {
  it("fits the rail beside the resizable navbar with 640px left for messages", () => {
    for (const [nav, width] of [[160, 1332], [240, 1420], [420, 1616]]) {
      expect(pieces(width - 1, false, true, true, "main", nav)).toMatchObject({ table: false, studio: false });
      expect(pieces(width, false, true, true, "main", nav)).toMatchObject({ table: true, studio: true });
    }
  });
  it("reserves the studio shortcut for an authorized host", () => {
    expect(studioLink(false, ["main"], ["main"])).toBeUndefined();
    expect(studioLink(true, ["club"], ["main"])).toBeUndefined();
    expect(studioLink(true, ["club", "main"], ["main"])).toBe("main");
  });
  it("shows only accessible live rooms and prefers the current broadcast", () => {
    expect(liveRoom(["main"], "club", true, (r) => r === "club")).toBeUndefined();
    expect(liveRoom(["main", "club"], "club", true, () => true)).toBe("club");
    expect(liveRoom(["main", "club"], "club", false, (r) => r === "main")).toBe("main");
  });
  it("shows the rail only for eligible room content, and Watch only when live", () => {
    expect(pieces(1099, false, true, true).desktop).toBe(false);
    expect(pieces(1100, false, true, true)).toMatchObject({ desktop: true, table: false });
    expect(pieces(1419, false, true, true, "club").studio).toBe(false);
    expect(pieces(1420, false, true, true)).toMatchObject({ table: true, studio: false });
    expect(pieces(1440, false, true, false, "club")).toMatchObject({ table: false, studio: true });
    expect(pieces(1440, false, false, true, "club")).toMatchObject({ table: false, studio: false });
    expect(pieces(390, true, true, true, "main")).toMatchObject({
      phoneWatch: true,
      desktop: false,
      table: false,
    });
    expect(pieces(390, true, true, true).phoneWatch).toBe(false);
  });
  it("mounts no single-room layout in the other eight looks, popouts, stages or cards", () => {
    expect(CHAT_THEME_VALUES.filter((theme) => showChatLayout(theme, false, false, false))).toEqual(["juniper", "rowan", "alder"]);
    expect(showChatLayout("juniper", true, false, false)).toBe(false);
    expect(showChatLayout("juniper", false, true, false)).toBe(false);
    expect(showChatLayout("juniper", false, false, true)).toBe(false);
  });
});
