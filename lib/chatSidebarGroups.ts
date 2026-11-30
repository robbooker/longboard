import { CHAT_ROOMS, isAnnouncementRoom, roomHiddenWhenLocked, type ChatRoom } from "./publicChat";
import type { SidebarFoldGroup } from "./chatSidebarFold";

/**
 * #546: rooms retired from navigation menus (sidebar and quick switcher). The rooms stay in
 * CHAT_ROOMS and in the database so direct links still open them, but they have no menu row.
 */
export const SIDEBAR_RETIRED_ROOMS: readonly ChatRoom[] = ["ic-webinar", "webinars"];

/** Unheaded room row that sits above the product groups (below pins, above FAQ). */
export const SIDEBAR_TOP_ROOM: ChatRoom = "whats-new";

export type SidebarProductFold = Extract<
  SidebarFoldGroup,
  "lb" | "ss" | "ic" | "club" | "rockwell" | "options" | "gainers" | "community" | "free" | "admin"
>;

export type SidebarProductGroupDef = {
  label: string;
  fold: SidebarProductFold;
  slugs: readonly ChatRoom[];
  names?: Partial<Record<ChatRoom, string>>;
};

/**
 * #546: sidebar product groups in exact top-to-bottom order.
 *
 * `short-selling-news` appears in both `ss` and `ic` here so the static order in each group is
 * declared once; `sidebarGroupsFor` / `quickSwitcherRooms` include it under SS Mastermind when
 * the viewer can open `shortscout` and under IC Short Sellers otherwise, so it appears at most
 * once for any viewer.
 */
export const SIDEBAR_PRODUCT_GROUPS: readonly SidebarProductGroupDef[] = [
  {
    label: "LB Boardroom",
    fold: "lb",
    slugs: ["main", "lb-announcements", "lb-recordings", "lb-review", "runner-watch"],
    names: {
      main: "Chat + Webinars",
      "lb-announcements": "Announcements",
      "lb-recordings": "Recordings",
    },
  },
  {
    label: "SS Mastermind",
    fold: "ss",
    slugs: ["shortscout", "ai-insights", "short-selling-news", "ss-announcements", "ss-recordings"],
    names: {
      shortscout: "Chat + Webinars",
      "ss-announcements": "Announcements",
      "ss-recordings": "Recordings",
    },
  },
  {
    label: "IC Short Sellers",
    fold: "ic",
    slugs: ["ic-chat", "ic-announcements", "short-selling-news"],
    names: {
      "ic-chat": "Chat + Webinars",
      "ic-announcements": "Announcements",
    },
  },
  {
    label: "Booker Stock Club",
    fold: "club",
    slugs: ["club", "club-recordings"],
    names: {
      club: "Alerts + Webinars",
      "club-recordings": "Recordings",
    },
  },
  {
    label: "Rockwell Team",
    fold: "rockwell",
    slugs: ["rockwell", "rockwell-announcements"],
    names: {
      rockwell: "Chat + Webinars",
      "rockwell-announcements": "Announcements",
    },
  },
  {
    label: "The Options Guy",
    fold: "options",
    slugs: ["options-alerts"],
    names: {
      "options-alerts": "Alerts",
    },
  },
  {
    label: "Gainers",
    fold: "gainers",
    slugs: ["gainers"],
    names: {
      gainers: "Alerts",
    },
  },
  {
    label: "Community",
    fold: "community",
    slugs: ["social", "developers"],
  },
  {
    label: "Free Area",
    fold: "free",
    slugs: ["public-webinar"],
  },
  {
    label: "Admin",
    fold: "admin",
    slugs: ["admins"],
  },
] as const;

const ROOM_LABELS = new Map<ChatRoom, string>(CHAT_ROOMS.map((room) => [room.slug, room.label]));

export type SidebarProductRow = {
  slug: ChatRoom;
  label: string;
  short?: string;
  locked: boolean;
};

export type ResolvedSidebarGroup = {
  label: string;
  fold: SidebarProductFold;
  /** Room slugs belonging to this group for this viewer (used for folded unread totals). */
  slugs: ChatRoom[];
  /** Visible rows in exact sidebar order (open rows + non-hidden locked rows). */
  rows: SidebarProductRow[];
};

function resolvedSlugsFor(group: SidebarProductGroupDef, hasShortScout: boolean): ChatRoom[] {
  if (group.fold === "ss" && !hasShortScout) {
    return group.slugs.filter((slug) => slug !== "short-selling-news");
  }
  if (group.fold === "ic" && hasShortScout) {
    return group.slugs.filter((slug) => slug !== "short-selling-news");
  }
  return [...group.slugs];
}

/**
 * Resolve the product groups visible in the sidebar for a viewer with `allowedRooms`.
 *
 * Rules (#546):
 *  - A heading shows only when the viewer can open at least one row under it (for Community, the
 *    admin-only Features link also counts; for SS Mastermind, an account with a ShortScout sign-in
 *    or linked ShortScout profile whose tier cannot currently open `shortscout` still sees the
 *    heading so its locked recovery row stays reachable).
 *  - Inside a shown group, rows the viewer cannot open follow the existing rule: hidden when
 *    `isAnnouncementRoom` or `roomHiddenWhenLocked`, otherwise shown with the lock.
 *  - `short-selling-news` belongs to SS Mastermind when the viewer can open `shortscout`, and to
 *    IC Short Sellers otherwise, so it appears at most once for any viewer.
 */
export function sidebarGroupsFor(
  allowedRooms: readonly ChatRoom[],
  options?: { isAdmin?: boolean; hasShortScoutSignIn?: boolean },
): ResolvedSidebarGroup[] {
  const hasShortScout = allowedRooms.includes("shortscout");
  const groups: ResolvedSidebarGroup[] = [];
  for (const group of SIDEBAR_PRODUCT_GROUPS) {
    const slugs = resolvedSlugsFor(group, hasShortScout);
    const canOpenAny =
      slugs.some((slug) => allowedRooms.includes(slug)) ||
      (group.fold === "community" && !!options?.isAdmin) ||
      (group.fold === "ss" && !!options?.hasShortScoutSignIn);
    if (!canOpenAny) continue;
    const rows: SidebarProductRow[] = [];
    for (const slug of slugs) {
      const open = allowedRooms.includes(slug);
      if (!open && (isAnnouncementRoom(slug) || roomHiddenWhenLocked(slug))) continue;
      rows.push({
        slug,
        label: ROOM_LABELS.get(slug) ?? slug,
        short: group.names?.[slug],
        locked: !open,
      });
    }
    groups.push({ label: group.label, fold: group.fold, slugs, rows });
  }
  return groups;
}

export type QuickSwitcherRoomItem = {
  slug: ChatRoom;
  /** Full room label (unchanged everywhere outside the sidebar). */
  label: string;
  /** Product heading name (or "Updates" for What's New?). */
  hint: string;
};

/**
 * #546: rooms listed in RoomQuickSwitcher, in exact sidebar product order, omitting retired rooms
 * (`ic-webinar`), with the product name as the hint and each room's full label preserved.
 */
export function quickSwitcherRooms(allowedRooms: readonly ChatRoom[]): QuickSwitcherRoomItem[] {
  const items: QuickSwitcherRoomItem[] = [];
  if (allowedRooms.includes(SIDEBAR_TOP_ROOM)) {
    items.push({
      slug: SIDEBAR_TOP_ROOM,
      label: ROOM_LABELS.get(SIDEBAR_TOP_ROOM) ?? SIDEBAR_TOP_ROOM,
      hint: "Updates",
    });
  }
  const hasShortScout = allowedRooms.includes("shortscout");
  for (const group of SIDEBAR_PRODUCT_GROUPS) {
    for (const slug of resolvedSlugsFor(group, hasShortScout)) {
      if (!allowedRooms.includes(slug)) continue;
      items.push({
        slug,
        label: ROOM_LABELS.get(slug) ?? slug,
        hint: group.label,
      });
    }
  }
  return items;
}
