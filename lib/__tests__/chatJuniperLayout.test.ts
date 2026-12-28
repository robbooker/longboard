import { describe, expect, it } from "vitest";
import { fitRooms, liveRoom, pieces, showJuniper, studioLink } from "@/components/chat/juniper/layout";
import { CHAT_THEME_VALUES } from "@/lib/chatTheme";

describe("Juniper navigation", () => {
  it("fits a prefix in sidebar order without skipping a long room", () => {
    expect(fitRooms([62, 120, 50], 182)).toBe(2);
    expect(fitRooms([62, 120, 50], 181)).toBe(1);
    expect(fitRooms([62, 120, 50], 232)).toBe(3);
    expect(fitRooms(Array(25).fill(90), 899)).toBe(9);
    expect(fitRooms([62], 0)).toBe(0);
    expect(fitRooms([], 450)).toBe(0);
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
    expect(pieces(1359, false, true, true, "club").studio).toBe(false);
    expect(pieces(1360, false, true, true)).toMatchObject({ table: true, studio: false });
    expect(pieces(1440, false, true, false, "club")).toMatchObject({ table: false, studio: true });
    expect(pieces(1440, false, false, true, "club")).toMatchObject({ table: false, studio: false });
    expect(pieces(390, true, true, true, "main")).toMatchObject({
      phoneWatch: true,
      desktop: false,
      table: false,
    });
    expect(pieces(390, true, true, true).phoneWatch).toBe(false);
  });
  it("mounts no single-room Juniper UI in the other eight looks, popouts, stages or cards", () => {
    expect(CHAT_THEME_VALUES.filter((theme) => showJuniper(theme, false, false, false))).toEqual(["juniper"]);
    expect(showJuniper("juniper", true, false, false)).toBe(false);
    expect(showJuniper("juniper", false, true, false)).toBe(false);
    expect(showJuniper("juniper", false, false, true)).toBe(false);
  });
});
