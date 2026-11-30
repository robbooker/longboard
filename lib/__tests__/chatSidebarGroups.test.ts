import { describe, expect, it } from "vitest";
import { allowedChatRooms, type ChatEntitlements } from "@/lib/chatAccess";
import { CHAT_ROOMS } from "@/lib/publicChat";
import { foldedRoomTotals } from "@/lib/chatSidebarFold";
import {
  SIDEBAR_PRODUCT_GROUPS,
  SIDEBAR_RETIRED_ROOMS,
  SIDEBAR_TOP_ROOM,
  quickSwitcherRooms,
  sidebarGroupsFor,
} from "@/lib/chatSidebarGroups";

const none: ChatEntitlements = { longboard: false, shortscout: false, admin: false };
const lbOnly: ChatEntitlements = { ...none, longboard: true, boardroom: true };
const ssOnly: ChatEntitlements = { ...none, shortscout: true };
const ssLapsed: ChatEntitlements = { ...none, shortscoutMember: true };
const icOnly: ChatEntitlements = { ...none, member: ["ic"] };
const clubOnly: ChatEntitlements = { ...none, member: ["gainers", "club-room", "reader"] };
const rockwellOnly: ChatEntitlements = { ...none, member: ["rockwell"] };
const publicGuest: ChatEntitlements = { ...none, member: ["public-webinar"] };
const admin: ChatEntitlements = { ...none, longboard: true, boardroom: true, shortscout: true, admin: true };

describe("#546 chat sidebar grouped by product", () => {
  it("places every room in CHAT_ROOMS except retired ic-webinar and webinars in exactly one sidebar slot for an admin", () => {
    const allowed = allowedChatRooms(admin);
    const groups = sidebarGroupsFor(allowed, { isAdmin: true });
    const seen: string[] = [];
    if (allowed.includes(SIDEBAR_TOP_ROOM)) seen.push(SIDEBAR_TOP_ROOM);
    for (const group of groups) {
      expect(group.rows.length, `${group.label} must not be empty`).toBeGreaterThan(0);
      for (const row of group.rows) seen.push(row.slug);
    }

    // No duplicates anywhere (Short Selling News appears once).
    expect(seen.length).toBe(new Set(seen).size);
    expect(seen.filter((slug) => slug === "short-selling-news")).toHaveLength(1);
    expect(seen).not.toContain("ic-webinar");
    expect(seen).not.toContain("webinars");
    expect(SIDEBAR_RETIRED_ROOMS).toEqual(["ic-webinar", "webinars"]);

    // Exact coverage of CHAT_ROOMS minus retired rooms.
    const expected = CHAT_ROOMS.map((r) => r.slug)
      .filter((slug) => !SIDEBAR_RETIRED_ROOMS.includes(slug))
      .sort();
    expect([...seen].sort()).toEqual(expected);

    // Exact heading and row order for an admin.
    expect(groups.map((g) => ({ fold: g.fold, label: g.label, rows: g.rows.map((r) => [r.slug, r.short ?? r.label, r.locked]) }))).toEqual([
      {
        fold: "lb",
        label: "LB Boardroom",
        rows: [
          ["main", "Chat + Webinars", false],
          ["lb-announcements", "Announcements", false],
          ["lb-recordings", "Recordings", false],
          ["lb-review", "LB Review", false],
          ["runner-watch", "Runner Watch", false],
        ],
      },
      {
        fold: "ss",
        label: "SS Mastermind",
        rows: [
          ["shortscout", "Chat + Webinars", false],
          ["ai-insights", "AI Insights", false],
          ["short-selling-news", "Short Selling News", false],
          ["ss-announcements", "Announcements", false],
          ["ss-recordings", "Recordings", false],
        ],
      },
      {
        fold: "ic",
        label: "IC Short Sellers",
        rows: [
          ["ic-chat", "Chat + Webinars", false],
          ["ic-announcements", "Announcements", false],
        ],
      },
      {
        fold: "club",
        label: "Booker Stock Club",
        rows: [
          ["club", "Alerts + Webinars", false],
          ["club-recordings", "Recordings", false],
        ],
      },
      {
        fold: "rockwell",
        label: "Rockwell Team",
        rows: [
          ["rockwell", "Chat + Webinars", false],
          ["rockwell-announcements", "Announcements", false],
        ],
      },
      {
        fold: "options",
        label: "The Options Guy",
        rows: [["options-alerts", "Alerts", false]],
      },
      {
        fold: "gainers",
        label: "Gainers",
        rows: [["gainers", "Alerts", false]],
      },
      {
        fold: "community",
        label: "Community",
        rows: [
          ["social", "Social", false],
          ["developers", "Developers", false],
        ],
      },
      {
        fold: "free",
        label: "Free Area",
        rows: [["public-webinar", "Public Webinar", false]],
      },
      {
        fold: "admin",
        label: "Admin",
        rows: [["admins", "Admins", false]],
      },
    ]);
  });

  it("shows each member type only headings with at least one openable row (plus SS Mastermind recovery for lapsed ShortScout sign-ins), no empty headings, and Short Selling News at most once", () => {
    const view = (access: ChatEntitlements, hasShortScoutSignIn = !!access.shortscoutMember) => {
      const allowed = allowedChatRooms(access);
      const groups = sidebarGroupsFor(allowed, { isAdmin: access.admin, hasShortScoutSignIn });
      // Invariants across every member type:
      for (const group of groups) {
        expect(group.rows.length, `${group.label}: non-empty`).toBeGreaterThan(0);
        expect(
          group.rows.some((r) => !r.locked) ||
            (group.fold === "community" && access.admin) ||
            (group.fold === "ss" && hasShortScoutSignIn),
          `${group.label}: at least one openable row (or lapsed SS recovery)`,
        ).toBe(true);
      }
      const allSlugs = groups.flatMap((g) => g.rows.map((r) => r.slug));
      expect(allSlugs).not.toContain("ic-webinar");
      expect(allSlugs).not.toContain("webinars");
      expect(allSlugs.length).toBe(new Set(allSlugs).size);
      const newsCount = allSlugs.filter((s) => s === "short-selling-news").length;
      expect(newsCount).toBe(allowed.includes("short-selling-news") ? 1 : 0);
      return groups.map((g) => ({
        fold: g.fold,
        label: g.label,
        rows: g.rows.map((r) => (r.locked ? `${r.slug}:locked` : r.slug)),
      }));
    };

    // 1. LB only: no SS Mastermind, no IC Short Sellers, no Admin.
    expect(view(lbOnly)).toEqual([
      { fold: "lb", label: "LB Boardroom", rows: ["main", "lb-announcements", "lb-recordings", "lb-review", "runner-watch"] },
      { fold: "club", label: "Booker Stock Club", rows: ["club", "club-recordings"] },
      { fold: "rockwell", label: "Rockwell Team", rows: ["rockwell", "rockwell-announcements"] },
      { fold: "options", label: "The Options Guy", rows: ["options-alerts"] },
      { fold: "gainers", label: "Gainers", rows: ["gainers"] },
      { fold: "community", label: "Community", rows: ["social", "developers"] },
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);

    // 2. SS only: Short Selling News sits under SS Mastermind (NOT IC Short Sellers); LB Boardroom
    // shows because LB Review + Runner Watch are open (with main locked, lb-announcements/recordings hidden).
    expect(view(ssOnly)).toEqual([
      { fold: "lb", label: "LB Boardroom", rows: ["main:locked", "lb-review", "runner-watch"] },
      { fold: "ss", label: "SS Mastermind", rows: ["shortscout", "ai-insights", "short-selling-news", "ss-announcements", "ss-recordings"] },
      { fold: "ic", label: "IC Short Sellers", rows: ["ic-chat", "ic-announcements"] },
      { fold: "club", label: "Booker Stock Club", rows: ["club", "club-recordings"] },
      { fold: "rockwell", label: "Rockwell Team", rows: ["rockwell", "rockwell-announcements"] },
      { fold: "options", label: "The Options Guy", rows: ["options-alerts"] },
      { fold: "gainers", label: "Gainers", rows: ["gainers"] },
      { fold: "community", label: "Community", rows: ["social", "developers"] },
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);

    // 3. IC-list only: Short Selling News sits under IC Short Sellers (viewer cannot open shortscout).
    expect(view(icOnly)).toEqual([
      { fold: "ic", label: "IC Short Sellers", rows: ["ic-chat", "ic-announcements", "short-selling-news"] },
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);

    // 4. Club buyer only: only Booker Stock Club, Gainers, Free Area.
    expect(view(clubOnly)).toEqual([
      { fold: "club", label: "Booker Stock Club", rows: ["club", "club-recordings"] },
      { fold: "gainers", label: "Gainers", rows: ["gainers"] },
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);

    // 5. Rockwell-list only: Rockwell Team, The Options Guy (same access rule), Free Area.
    expect(view(rockwellOnly)).toEqual([
      { fold: "rockwell", label: "Rockwell Team", rows: ["rockwell", "rockwell-announcements"] },
      { fold: "options", label: "The Options Guy", rows: ["options-alerts"] },
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);

    // 6. Public guest: only Free Area -> Public Webinar.
    expect(view(publicGuest)).toEqual([
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);

    // 7. Admin: all 10 groups, Short Selling News under SS Mastermind only.
    expect(view(admin).map((g) => g.fold)).toEqual(SIDEBAR_PRODUCT_GROUPS.map((g) => g.fold));

    // 8. Lapsed / non-mastermind ShortScout sign-in (shortscoutMember: true, shortscout: false):
    // keeps SS Mastermind with locked Chat + Webinars (and locked AI Insights) for recovery;
    // hidden-when-locked SS rows (short-selling-news, ss-announcements, ss-recordings) stay hidden.
    expect(view(ssLapsed)).toEqual([
      { fold: "lb", label: "LB Boardroom", rows: ["main:locked", "lb-review", "runner-watch"] },
      { fold: "ss", label: "SS Mastermind", rows: ["shortscout:locked", "ai-insights:locked"] },
      { fold: "club", label: "Booker Stock Club", rows: ["club", "club-recordings"] },
      { fold: "gainers", label: "Gainers", rows: ["gainers"] },
      { fold: "community", label: "Community", rows: ["social", "developers"] },
      { fold: "free", label: "Free Area", rows: ["public-webinar"] },
    ]);
  });

  it("counts Short Selling News unread totals only in the product group where it is displayed", () => {
    const ssAllowed = allowedChatRooms(ssOnly);
    const ssGroups = Object.fromEntries(sidebarGroupsFor(ssAllowed).map((g) => [g.fold, g]));
    const counts = { "short-selling-news": 4, "ic-chat": 2 };
    expect(foldedRoomTotals(ssGroups.ss.slugs, counts, {}, ssAllowed)).toEqual({ unread: 4, mention: false });
    expect(foldedRoomTotals(ssGroups.ic.slugs, counts, {}, ssAllowed)).toEqual({ unread: 2, mention: false });

    const icAllowed = allowedChatRooms(icOnly);
    const icGroups = Object.fromEntries(sidebarGroupsFor(icAllowed).map((g) => [g.fold, g]));
    expect(icGroups.ss).toBeUndefined();
    expect(foldedRoomTotals(icGroups.ic.slugs, counts, {}, icAllowed)).toEqual({ unread: 6, mention: false });
  });

  it("lists rooms in quickSwitcherRooms in exact product order with full room names and product hints, omitting ic-webinar and webinars", () => {
    const adminItems = quickSwitcherRooms(allowedChatRooms(admin));
    expect(adminItems.map((i) => i.slug)).not.toContain("ic-webinar");
    expect(adminItems.map((i) => i.slug)).not.toContain("webinars");
    expect(adminItems.filter((i) => i.slug === "short-selling-news")).toEqual([
      { slug: "short-selling-news", label: "Short Selling News", hint: "SS Mastermind" },
    ]);
    expect(adminItems[0]).toEqual({ slug: "whats-new", label: "What's New?", hint: "Updates" });
    expect(adminItems.slice(1, 6)).toEqual([
      { slug: "main", label: "LB", hint: "LB Boardroom" },
      { slug: "lb-announcements", label: "LB Announcements", hint: "LB Boardroom" },
      { slug: "lb-recordings", label: "LB Recordings", hint: "LB Boardroom" },
      { slug: "lb-review", label: "LB Review", hint: "LB Boardroom" },
      { slug: "runner-watch", label: "Runner Watch", hint: "LB Boardroom" },
    ]);
    expect(adminItems.find((i) => i.slug === "club")).toEqual({
      slug: "club",
      label: "Booker Stock Club",
      hint: "Booker Stock Club",
    });
    expect(adminItems.find((i) => i.slug === "club-recordings")).toEqual({
      slug: "club-recordings",
      label: "Booker Stock Club Recordings",
      hint: "Booker Stock Club",
    });
    expect(adminItems.find((i) => i.slug === "ic-chat")).toEqual({
      slug: "ic-chat",
      label: "IC Short Sellers Chat",
      hint: "IC Short Sellers",
    });

    const icItems = quickSwitcherRooms(allowedChatRooms(icOnly));
    expect(icItems).toEqual([
      { slug: "ic-chat", label: "IC Short Sellers Chat", hint: "IC Short Sellers" },
      { slug: "ic-announcements", label: "IC Short Sellers Announcements", hint: "IC Short Sellers" },
      { slug: "short-selling-news", label: "Short Selling News", hint: "IC Short Sellers" },
      { slug: "public-webinar", label: "Public Webinar", hint: "Free Area" },
    ]);
  });
});
