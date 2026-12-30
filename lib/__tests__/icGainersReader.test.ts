// #597 IC Short Sellers also get Gainers (room, Table, Balloons) and the Reader.
import { describe, expect, it } from "vitest";
import {
  allowedChatRooms,
  allowedChatSearchRooms,
  canAccessChatRoom,
  canUseDirectMessages,
  canWriteChatRoom,
  clubRoomAccess,
  icRoomAccess,
  webinarsRoomAccess,
  type ChatEntitlements,
} from "@/lib/chatAccess";
import { chatAppsFor } from "@/lib/chatApps.server";
import { buildChatEntitlements } from "@/lib/chatAuth";
import { availableCardTypes, CARD_DEFINITIONS, type CardOptions } from "@/lib/chatCards";
import { quadChoices } from "@/lib/chatQuad";
import { sidebarGroupsFor } from "@/lib/chatSidebarGroups";
import { roomsBySidebarGroup } from "@/lib/members/labels";
import { canUseReader } from "@/lib/readerAccess";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const icOnly: ChatEntitlements = { ...none, member: ["ic"] };
const icPlusClub: ChatEntitlements = { ...none, member: ["club-room", "gainers", "ic", "reader"] };
const icPlusClubRoomOnly: ChatEntitlements = { ...none, member: ["club-room", "ic"] };
const longboardBoardroom: ChatEntitlements = { ...none, longboard: true, boardroom: true };
const longboardBasic: ChatEntitlements = { ...none, longboard: true, boardroom: false };
const shortscoutMastermind: ChatEntitlements = { ...none, shortscout: true };
const shortscoutOther: ChatEntitlements = { ...none, shortscoutMember: true };
const revokedOrExpiredIc: ChatEntitlements = { ...none, member: [] };
const publicOnly: ChatEntitlements = { ...none, member: ["public-webinar"] };
const botWithIc: ChatEntitlements = { ...none, member: ["ic"], botRooms: ["short-selling-news"] };
const botWithGainers: ChatEntitlements = { ...none, member: ["ic"], botRooms: ["gainers"] };
const browser = {};

async function cardOptionsFor(userId: string, access: ChatEntitlements): Promise<CardOptions> {
  return {
    rooms: allowedChatRooms(access),
    conversations: [],
    gainersTable: canAccessChatRoom(access, "gainers"),
    apps: await chatAppsFor({ user: { id: userId }, access }),
    stageVideo: false,
  };
}

describe("#597 IC Short Sellers get Gainers (room, Table, Balloons) and Reader — nothing more", () => {
  it("IC-only opens Gainers (read-only), Gainers Table, Gainer Balloons, and Reader, and nothing else", async () => {
    const rooms = allowedChatRooms(icOnly);
    expect(rooms).toEqual([
      "ic-chat",
      "ic-webinar",
      "ic-announcements",
      "short-selling-news",
      "gainers",
      "sol-alerts",
      "public-webinar",
    ]);
    // Default landing room remains ic-chat.
    expect(rooms[0]).toBe("ic-chat");

    // Gainers is open and strictly read-only.
    expect(canAccessChatRoom(icOnly, "gainers")).toBe(true);
    expect(canWriteChatRoom(icOnly, "gainers", browser)).toBe(false);
    expect(allowedChatSearchRooms(icOnly)).toEqual(["ic-chat", "ic-webinar", "public-webinar"]);

    // Booker Stock Club, Webinars, LB, SS, Rockwell, Options, Community, Admins remain closed.
    expect(clubRoomAccess(icOnly)).toBe(false);
    expect(webinarsRoomAccess(icOnly)).toBe(false);
    for (const forbidden of [
      "club",
      "club-recordings",
      "webinars",
      "main",
      "lb-announcements",
      "lb-recordings",
      "lb-review",
      "runner-watch",
      "shortscout",
      "ss-announcements",
      "ss-recordings",
      "ai-insights",
      "rockwell",
      "rockwell-announcements",
      "options-alerts",
      "social",
      "developers",
      "whats-new",
      "admins",
    ] as const) {
      expect(canAccessChatRoom(icOnly, forbidden), `IC-only must NOT open ${forbidden}`).toBe(false);
      expect(canWriteChatRoom(icOnly, forbidden, browser), `IC-only must NOT write ${forbidden}`).toBe(false);
    }

    // DMs unchanged (already allowed for non-public IC accounts).
    expect(canUseDirectMessages(icOnly)).toBe(true);

    // Reader & Gainer Balloons apps open; Gainers Table card & Dual/Quad/Six choices open.
    expect(await canUseReader("acct-ic", icOnly)).toBe(true);
    const apps = await chatAppsFor({ user: { id: "acct-ic" }, access: icOnly });
    expect(apps).toEqual(["reader", "live-chart", "balloons", "superstar", "crossword"]);

    const options = await cardOptionsFor("acct-ic", icOnly);
    expect(options.gainersTable).toBe(true);
    expect(CARD_DEFINITIONS["gainers-table"].sources(options)).toEqual([{ source: "", label: "Gainers Table" }]);
    expect(CARD_DEFINITIONS.app.sources(options)).toEqual([
      { source: "reader", label: "Reader" },
      { source: "live-chart", label: "Live Chart" },
      { source: "balloons", label: "Gainer Balloons" },
      { source: "superstar", label: "Superstar Shorts" },
      { source: "crossword", label: "Crossword" },
    ]);
    expect(availableCardTypes(options).map((t) => t.type)).toEqual(["room", "gainers-table", "news", "app"]);

    const quadKeys = quadChoices(options.rooms, [], options.apps).map((c) => c.key);
    expect(quadKeys).toContain("room:gainers");
    expect(quadKeys).toContain("app:reader");
    expect(quadKeys).toContain("app:balloons");
    expect(quadKeys).not.toContain("room:club");
    expect(quadKeys).not.toContain("room:main");
    expect(quadKeys).not.toContain("room:shortscout");

    // Sidebar grouping & Member Management preview show Gainers unlocked and Club/LB/SS locked.
    const groups = sidebarGroupsFor(rooms);
    expect(groups.find((g) => g.fold === "gainers")).toEqual({
      label: "Gainers",
      fold: "gainers",
      lockedProduct: false,
      slugs: ["gainers", "sol-alerts"],
      rows: [{ slug: "gainers", label: "Gainers", short: "Alerts", locked: false }, { slug: "sol-alerts", label: "SOL Alerts", short: "SOL Alerts", locked: false }],
    });
    expect(groups.find((g) => g.fold === "club")?.lockedProduct).toBe(true);
    expect(groups.find((g) => g.fold === "lb")?.lockedProduct).toBe(true);
    expect(groups.find((g) => g.fold === "ss")?.lockedProduct).toBe(true);

    expect(
      roomsBySidebarGroup(buildChatEntitlements({ longboard: false, boardroom: false, member: ["ic"] })).map((g) => ({
        label: g.label,
        rooms: g.rooms.map((r) => r.slug),
      })),
    ).toEqual([
      { label: "IC Short Sellers", rooms: ["ic-chat", "ic-webinar", "ic-announcements", "short-selling-news"] },
      { label: "Gainers", rooms: ["gainers", "sol-alerts"] },
      { label: "Free Area", rooms: ["public-webinar"] },
    ]);
  });

  it("IC + club keeps club rooms AND Gainers/Table/Balloons/Reader", async () => {
    for (const access of [icPlusClub, icPlusClubRoomOnly]) {
      expect(canAccessChatRoom(access, "gainers")).toBe(true);
      expect(canAccessChatRoom(access, "club")).toBe(true);
      expect(canAccessChatRoom(access, "club-recordings")).toBe(true);
      expect(canAccessChatRoom(access, "webinars")).toBe(true);
      expect(canAccessChatRoom(access, "ic-chat")).toBe(true);
      expect(canWriteChatRoom(access, "gainers", browser)).toBe(false);
      expect(await canUseReader("acct-ic-club", access)).toBe(true);
      expect(await chatAppsFor({ user: { id: "acct-ic-club" }, access })).toEqual(["reader", "live-chart", "balloons", "superstar", "crossword", "free-willy", "project-5k"]);
    }
    expect(allowedChatRooms(icPlusClub)[0]).toBe("gainers");
    expect(allowedChatRooms(icPlusClubRoomOnly)).toEqual([
      "club",
      "webinars",
      "club-recordings",
      "ic-chat",
      "ic-webinar",
      "ic-announcements",
      "short-selling-news",
      "gainers",
      "sol-alerts",
      "public-webinar",
    ]);
  });

  it("Longboard and ShortScout retain all existing access unchanged", async () => {
    for (const access of [longboardBoardroom, longboardBasic, shortscoutMastermind, shortscoutOther]) {
      expect(canAccessChatRoom(access, "gainers")).toBe(true);
      expect(canAccessChatRoom(access, "club")).toBe(true);
      expect(canWriteChatRoom(access, "gainers", browser)).toBe(false);
      expect(await canUseReader("acct-member", access)).toBe(true);
      // Plus the Calendar of Events (Longboard and ShortScout members have Pages) the Live Chart and the Booker Stock Club apps (which skip the lower ShortScout tier: its apps are exactly as before them).
      expect(await chatAppsFor({ user: { id: "acct-member" }, access })).toEqual(
        ["reader", "live-chart", "balloons", "superstar", "crossword", "calendar", "free-willy", "project-5k", "big-trades"].filter((id) => !["live-chart", "free-willy", "project-5k", "big-trades"].includes(id) || access !== shortscoutOther),
      );
    }
    expect(icRoomAccess(longboardBoardroom)).toBe(false);
    expect(icRoomAccess(shortscoutMastermind)).toBe(true);
    expect(icRoomAccess(shortscoutOther)).toBe(false);
  });

  it("nobody, revoked/expired IC, and public-webinar-only cannot open Gainers, Table, Balloons, or Reader", async () => {
    for (const [label, access] of [
      ["nobody", none],
      ["revoked/expired IC", revokedOrExpiredIc],
      ["public-webinar-only", publicOnly],
    ] as const) {
      expect(canAccessChatRoom(access, "gainers"), `${label}: gainers room`).toBe(false);
      expect(canAccessChatRoom(access, "ic-chat"), `${label}: ic-chat`).toBe(false);
      expect(clubRoomAccess(access), `${label}: club`).toBe(false);
      expect(await canUseReader("acct-none", access), `${label}: reader`).toBe(false);
      expect(await chatAppsFor({ user: { id: "acct-none" }, access }), `${label}: apps`).toEqual([]);
      const options = await cardOptionsFor("acct-none", access);
      expect(options.gainersTable, `${label}: gainersTable`).toBe(false);
      expect(CARD_DEFINITIONS["gainers-table"].sources(options), `${label}: table card`).toEqual([]);
      expect(CARD_DEFINITIONS.app.sources(options), `${label}: app card`).toEqual([]);
    }
  });

  it("bots NEVER get Gainers from an 'ic' entitlement and NEVER get Reader", async () => {
    expect(allowedChatRooms(botWithIc)).toEqual(["short-selling-news"]);
    expect(canAccessChatRoom(botWithIc, "gainers")).toBe(false);
    expect(clubRoomAccess(botWithIc)).toBe(false);
    expect(icRoomAccess(botWithIc)).toBe(false);
    expect(await canUseReader("acct-bot", botWithIc)).toBe(false);
    expect(await chatAppsFor({ user: { id: "acct-bot" }, access: botWithIc })).toEqual([]);

    // Even a bot explicitly listing gainers in botRooms never gets Reader or club, and cannot write to gainers.
    expect(allowedChatRooms(botWithGainers)).toEqual(["gainers"]);
    expect(canWriteChatRoom(botWithGainers, "gainers", browser)).toBe(false);
    expect(clubRoomAccess(botWithGainers)).toBe(false);
    expect(await canUseReader("acct-bot2", botWithGainers)).toBe(false);
    expect(await chatAppsFor({ user: { id: "acct-bot2" }, access: botWithGainers })).toEqual(["balloons"]);
  });
});
