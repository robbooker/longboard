import { describe, expect, it } from "vitest";
import { allowedChatRooms, type ChatEntitlements } from "@/lib/chatAccess";
import { CHAT_ROOMS } from "@/lib/publicChat";
import { foldedRoomTotals } from "@/lib/chatSidebarFold";
import {
  SIDEBAR_PRODUCT_GROUPS,
  SIDEBAR_RETIRED_ROOMS,
  SIDEBAR_SOLD_PRODUCT_FOLDS,
  SIDEBAR_TOP_ROOM,
  isSoldProductFold,
  quickSwitcherRooms,
  sidebarGroupsFor,
  sidebarSectionsFor,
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
  it("places every room in CHAT_ROOMS except retired webinars in exactly one sidebar slot for an admin", () => {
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
    expect(seen).toContain("ic-webinar");
    expect(seen).not.toContain("webinars");
    expect(SIDEBAR_RETIRED_ROOMS).toEqual(["webinars"]);

    // Exact coverage of CHAT_ROOMS minus retired rooms.
    const expected = CHAT_ROOMS.map((r) => r.slug)
      // The private Mgmt chat room is not an admin's without the "mgmt-team" grant: no row, not even locked.
      .filter((slug) => !SIDEBAR_RETIRED_ROOMS.includes(slug) && slug !== "mgmt")
      .sort();
    expect([...seen].sort()).toEqual(expected);
    // With the grant it is a second row under Admin.
    const granted = sidebarGroupsFor(allowedChatRooms({ ...admin, member: ["mgmt-team"] }), { isAdmin: true });
    expect(granted.find((g) => g.fold === "admin")?.rows.map((r) => [r.slug, r.label, r.locked])).toEqual([
      ["admins", "Admins", false],
      ["mgmt", "Mgmt chat", false],
    ]);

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
          ["ic-chat", "Chat", false],
          ["ic-webinar", "Webinar", false],
          ["ic-announcements", "Announcements", false],
        ],
      },
      {
        fold: "club",
        label: "Booker Stock Club",
        rows: [
          ["club", "Alerts + Webinars", false],
          ["bsc-inner-circle", "BSC Inner Circle", false],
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
        rows: [["gainers", "Alerts", false], ["sol-alerts", "SOL Alerts", false]],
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

  it("shows each member type their owned groups plus locked sold products (and SS recovery for lapsed ShortScout sign-ins), hiding empty non-sold groups and never duplicating Short Selling News", () => {
    const view = (access: ChatEntitlements, hasShortScoutSignIn = !!access.shortscoutMember) => {
      const allowed = allowedChatRooms(access);
      const groups = sidebarGroupsFor(allowed, { isAdmin: access.admin, hasShortScoutSignIn });
      // Invariants across every member type:
      for (const group of groups) {
        expect(group.rows.length, `${group.label}: non-empty`).toBeGreaterThan(0);
        if (group.lockedProduct) {
          expect(isSoldProductFold(group.fold), `${group.label}: only sold products show as locked`).toBe(true);
          expect(group.rows.every((r) => r.locked), `${group.label}: all rows locked`).toBe(true);
          if (!(group.fold === "ss" && hasShortScoutSignIn)) {
            expect(group.rows, `${group.label}: locked sold product shows exactly one main row`).toHaveLength(1);
            expect(group.rows[0].lockedTarget).toBe("access");
          }
        } else {
          expect(
            group.rows.some((r) => !r.locked) || (group.fold === "community" && access.admin),
            `${group.label}: unlocked heading has at least one openable row`,
          ).toBe(true);
        }
      }
      // Every sold product is present in order for every viewer.
      expect(groups.filter((g) => isSoldProductFold(g.fold)).map((g) => g.fold)).toEqual([
        ...SIDEBAR_SOLD_PRODUCT_FOLDS,
      ]);

      const allSlugs = groups.flatMap((g) => g.rows.map((r) => r.slug));
      expect(allSlugs.includes("ic-webinar")).toBe(allowed.includes("ic-webinar"));
      expect(allSlugs).not.toContain("webinars");
      expect(allSlugs.length).toBe(new Set(allSlugs).size);
      const newsCount = allSlugs.filter((s) => s === "short-selling-news").length;
      expect(newsCount).toBe(allowed.includes("short-selling-news") ? 1 : 0);
      return groups.map((g) => ({
        fold: g.fold,
        label: g.label,
        lockedProduct: g.lockedProduct,
        rows: g.rows.map((r) => (r.locked ? `${r.slug}:locked:${r.lockedTarget}` : r.slug)),
      }));
    };

    // 1. LB only: SS Mastermind shows as locked product; IC Short Sellers opens with ic-webinar only; no Admin.
    expect(view(lbOnly)).toEqual([
      {
        fold: "lb",
        label: "LB Boardroom",
        lockedProduct: false,
        rows: ["main", "lb-announcements", "lb-recordings", "lb-review", "runner-watch"],
      },
      { fold: "ss", label: "SS Mastermind", lockedProduct: true, rows: ["shortscout:locked:access"] },
      { fold: "ic", label: "IC Short Sellers", lockedProduct: false, rows: ["ic-webinar"] },
      { fold: "club", label: "Booker Stock Club", lockedProduct: false, rows: ["club", "club-recordings"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: false, rows: ["rockwell", "rockwell-announcements"] },
      { fold: "options", label: "The Options Guy", lockedProduct: false, rows: ["options-alerts"] },
      { fold: "gainers", label: "Gainers", lockedProduct: false, rows: ["gainers"] },
      { fold: "community", label: "Community", lockedProduct: false, rows: ["social", "developers"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
    ]);

    // 2. SS only: LB Boardroom is partly owned (unlocked heading; main locked -> /chat/access);
    // Short Selling News sits under SS Mastermind (NOT IC Short Sellers).
    expect(view(ssOnly)).toEqual([
      {
        fold: "lb",
        label: "LB Boardroom",
        lockedProduct: false,
        rows: ["main:locked:access", "lb-review", "runner-watch"],
      },
      {
        fold: "ss",
        label: "SS Mastermind",
        lockedProduct: false,
        rows: ["shortscout", "ai-insights", "short-selling-news", "ss-announcements", "ss-recordings"],
      },
      { fold: "ic", label: "IC Short Sellers", lockedProduct: false, rows: ["ic-chat", "ic-webinar", "ic-announcements"] },
      { fold: "club", label: "Booker Stock Club", lockedProduct: false, rows: ["club", "club-recordings"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: false, rows: ["rockwell", "rockwell-announcements"] },
      { fold: "options", label: "The Options Guy", lockedProduct: false, rows: ["options-alerts"] },
      { fold: "gainers", label: "Gainers", lockedProduct: false, rows: ["gainers", "sol-alerts"] },
      { fold: "community", label: "Community", lockedProduct: false, rows: ["social", "developers"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
    ]);

    // 3. IC-list only: IC Short Sellers and Gainers (#597) open (with Short Selling News under IC);
    // other 5 sold products locked; Community, Admin hidden.
    expect(view(icOnly)).toEqual([
      { fold: "lb", label: "LB Boardroom", lockedProduct: true, rows: ["main:locked:access"] },
      { fold: "ss", label: "SS Mastermind", lockedProduct: true, rows: ["shortscout:locked:access"] },
      {
        fold: "ic",
        label: "IC Short Sellers",
        lockedProduct: false,
        rows: ["ic-chat", "ic-webinar", "ic-announcements", "short-selling-news"],
      },
      { fold: "club", label: "Booker Stock Club", lockedProduct: true, rows: ["club:locked:access"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: true, rows: ["rockwell:locked:access"] },
      { fold: "options", label: "The Options Guy", lockedProduct: true, rows: ["options-alerts:locked:access"] },
      { fold: "gainers", label: "Gainers", lockedProduct: false, rows: ["gainers", "sol-alerts"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
    ]);

    // 4. Club buyer only: Booker Stock Club, Gainers, Free Area open; the other 5 sold products locked.
    expect(view(clubOnly)).toEqual([
      { fold: "lb", label: "LB Boardroom", lockedProduct: true, rows: ["main:locked:access"] },
      { fold: "ss", label: "SS Mastermind", lockedProduct: true, rows: ["shortscout:locked:access"] },
      { fold: "ic", label: "IC Short Sellers", lockedProduct: true, rows: ["ic-chat:locked:access"] },
      { fold: "club", label: "Booker Stock Club", lockedProduct: false, rows: ["club", "club-recordings"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: true, rows: ["rockwell:locked:access"] },
      { fold: "options", label: "The Options Guy", lockedProduct: true, rows: ["options-alerts:locked:access"] },
      { fold: "gainers", label: "Gainers", lockedProduct: false, rows: ["gainers"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
    ]);

    // 5. Rockwell-list only: Rockwell Team, The Options Guy, Free Area open; other 4 sold products locked.
    expect(view(rockwellOnly)).toEqual([
      { fold: "lb", label: "LB Boardroom", lockedProduct: true, rows: ["main:locked:access"] },
      { fold: "ss", label: "SS Mastermind", lockedProduct: true, rows: ["shortscout:locked:access"] },
      { fold: "ic", label: "IC Short Sellers", lockedProduct: true, rows: ["ic-chat:locked:access"] },
      { fold: "club", label: "Booker Stock Club", lockedProduct: true, rows: ["club:locked:access"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: false, rows: ["rockwell", "rockwell-announcements"] },
      { fold: "options", label: "The Options Guy", lockedProduct: false, rows: ["options-alerts"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
    ]);

    // 6. Public guest: all six sold products locked (1 main row each -> /chat/access) + Free Area open.
    expect(view(publicGuest)).toEqual([
      { fold: "lb", label: "LB Boardroom", lockedProduct: true, rows: ["main:locked:access"] },
      { fold: "ss", label: "SS Mastermind", lockedProduct: true, rows: ["shortscout:locked:access"] },
      { fold: "ic", label: "IC Short Sellers", lockedProduct: true, rows: ["ic-chat:locked:access"] },
      { fold: "club", label: "Booker Stock Club", lockedProduct: true, rows: ["club:locked:access"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: true, rows: ["rockwell:locked:access"] },
      { fold: "options", label: "The Options Guy", lockedProduct: true, rows: ["options-alerts:locked:access"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
    ]);

    // 7. Admin: all 10 groups, none locked, Short Selling News under SS Mastermind only.
    const adminView = view(admin);
    expect(adminView.map((g) => g.fold)).toEqual(SIDEBAR_PRODUCT_GROUPS.map((g) => g.fold));
    expect(adminView.every((g) => !g.lockedProduct)).toBe(true);

    // 8. Lapsed / non-mastermind ShortScout sign-in (shortscoutMember: true, shortscout: false):
    // Round-2 exception keeps SS Mastermind with locked shortscout + ai-insights -> shortscout-recovery;
    // IC, Rockwell, Options show as locked products -> /chat/access; LB Boardroom is partly owned with main -> /chat/access.
    expect(view(ssLapsed)).toEqual([
      {
        fold: "lb",
        label: "LB Boardroom",
        lockedProduct: false,
        rows: ["main:locked:access", "lb-review", "runner-watch"],
      },
      {
        fold: "ss",
        label: "SS Mastermind",
        lockedProduct: true,
        rows: ["shortscout:locked:shortscout-recovery", "ai-insights:locked:shortscout-recovery"],
      },
      { fold: "ic", label: "IC Short Sellers", lockedProduct: true, rows: ["ic-chat:locked:access"] },
      { fold: "club", label: "Booker Stock Club", lockedProduct: false, rows: ["club", "club-recordings"] },
      { fold: "rockwell", label: "Rockwell Team", lockedProduct: true, rows: ["rockwell:locked:access"] },
      { fold: "options", label: "The Options Guy", lockedProduct: true, rows: ["options-alerts:locked:access"] },
      { fold: "gainers", label: "Gainers", lockedProduct: false, rows: ["gainers"] },
      { fold: "community", label: "Community", lockedProduct: false, rows: ["social", "developers"] },
      { fold: "free", label: "Free Area", lockedProduct: false, rows: ["public-webinar"] },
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
    expect(icGroups.ss.lockedProduct).toBe(true);
    expect(foldedRoomTotals(icGroups.ss.slugs, counts, {}, icAllowed)).toEqual({ unread: 0, mention: false });
    expect(foldedRoomTotals(icGroups.ic.slugs, counts, {}, icAllowed)).toEqual({ unread: 6, mention: false });
  });

  it("lists rooms in quickSwitcherRooms in exact product order with full room names and product hints, omitting webinars", () => {
    const adminItems = quickSwitcherRooms(allowedChatRooms(admin));
    expect(adminItems.map((i) => i.slug)).toContain("ic-webinar");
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
      { slug: "ic-webinar", label: "IC Short Sellers Webinar", hint: "IC Short Sellers" },
      { slug: "ic-announcements", label: "IC Short Sellers Announcements", hint: "IC Short Sellers" },
      { slug: "short-selling-news", label: "Short Selling News", hint: "IC Short Sellers" },
      { slug: "gainers", label: "Gainers", hint: "Gainers" },
      { slug: "sol-alerts", label: "SOL Alerts", hint: "Gainers" },
      { slug: "public-webinar", label: "Public Webinar", hint: "Free Area" },
    ]);
  });
});

describe("More memberships", () => {
  it("keeps Club first and lists the other five products once in product order", () => {
    const { visibleGroups, more } = sidebarSectionsFor(sidebarGroupsFor(allowedChatRooms(clubOnly)));
    expect(visibleGroups.map((g) => g.fold)).toEqual(["club", "gainers", "free"]);
    expect(more.map(({ fold, row }) => [fold, row.label, row.locked, row.lockedTarget])).toEqual([
      ["lb", "LB Boardroom", true, "access"],
      ["ss", "SS Mastermind", true, "access"],
      ["ic", "IC Short Sellers", true, "access"],
      ["rockwell", "Rockwell Team", true, "access"],
      ["options", "The Options Guy", true, "access"],
    ]);
  });

  it("has no More rows when all products are open", () => {
    expect(sidebarSectionsFor(sidebarGroupsFor(allowedChatRooms(ssOnly))).more).toEqual([]);
  });

  it("keeps the first ShortScout recovery target and leaves partially owned LB in place", () => {
    const groups = sidebarGroupsFor(allowedChatRooms(ssLapsed), { hasShortScoutSignIn: true });
    const { visibleGroups, more } = sidebarSectionsFor(groups);
    expect(visibleGroups[0].fold).toBe("lb");
    expect(more.map(({ fold }) => fold)).toEqual(["ss", "ic", "rockwell", "options"]);
    expect(more[0].row).toMatchObject({
      label: "SS Mastermind", slug: "shortscout", locked: true, lockedTarget: "shortscout-recovery",
    });
  });
});
