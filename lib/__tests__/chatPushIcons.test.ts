import { existsSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";
import { CHAT_PUSH_ICONS, DEFAULT_CHAT_PUSH_ICON, pushIconKeyForRoom } from "../chatPushIcons";

describe("chat push icons", () => {
  it("maps the Booker Stock Club room slug to the club icon key and path", () => {
    expect(pushIconKeyForRoom("club")).toBe("club");
    expect(CHAT_PUSH_ICONS.club).toBe("/chat-rb-icon-club-v1-192.png");
    expect(DEFAULT_CHAT_PUSH_ICON).toBe("/chat-rb-icon-v1-192.png");
  });

  it("returns null for other rooms, empty/missing values, URLs, and Object prototype keys", () => {
    for (const room of [
      null,
      undefined,
      "",
      "main",
      "social",
      "shortscout",
      "gainers",
      "club-recordings",
      "webinars",
      "options-alerts",
      "sol-alerts",
      "CLUB",
      " club",
      "/chat-rb-icon-club-v1-192.png",
      "https://evil.example/icon.png",
      "toString",
      "constructor",
      "__proto__",
      "valueOf",
    ]) {
      expect(pushIconKeyForRoom(room)).toBeNull();
    }
  });

  it("references existing icon files in public/", () => {
    for (const iconPath of [DEFAULT_CHAT_PUSH_ICON, ...Object.values(CHAT_PUSH_ICONS)]) {
      expect(iconPath.startsWith("/")).toBe(true);
      expect(existsSync(path.join("public", iconPath.slice(1)))).toBe(true);
    }
  });
});
