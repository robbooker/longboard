import { CHAT_ROOMS, isAnnouncementRoom, roomHiddenWhenLocked, type ChatRoom } from "./publicChat";
import type { SidebarFoldGroup } from "./chatSidebarFold";

/**
 * #546: rooms retired from navigation menus (sidebar and quick switcher). The rooms stay in
 * CHAT_ROOMS and in the database so direct links still open them, but they have no menu row.
 */
export const SIDEBAR_RETIRED_ROOMS: readonly ChatRoom[] = ["webinars"];

/** Unheaded room row that sits above the product groups (below pins, above FAQ). */
export const SIDEBAR_TOP_ROOM: ChatRoom = "whats-new";

export type SidebarProductFold = Extract<
  SidebarFoldGroup,
  "lb" | "ss" | "ic" | "club" | "rockwell" | "options" | "gainers" | "community" | "free" | "admin"
>;

/**
 * #546 round 3: the six sold products. When a signed-in viewer cannot open any row under one of
 * these groups, the group still renders as a locked product (its first/main row
 * locked, linking to /chat/access?product=<fold>), except the round-2 ShortScout recovery case.
 */
export const SIDEBAR_SOLD_PRODUCT_FOLDS = [
  "lb",
  "ss",
  "ic",
  "club",
  "rockwell",
  "options",
] as const satisfies readonly SidebarProductFold[];

export type SidebarSoldProductFold = (typeof SIDEBAR_SOLD_PRODUCT_FOLDS)[number];

export function isSoldProductFold(value: unknown): value is SidebarSoldProductFold {
  return typeof value === "string" && (SIDEBAR_SOLD_PRODUCT_FOLDS as readonly string[]).includes(value);
}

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
    slugs: ["ic-chat", "ic-webinar", "ic-announcements", "short-selling-news"],
    names: {
      "ic-chat": "Chat",
      "ic-webinar": "Webinar",
      "ic-announcements": "Announcements",
    },
  },
  {
    label: "Booker Stock Club",
    fold: "club",
    slugs: ["club", "bsc-inner-circle", "club-recordings"],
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
    slugs: ["gainers", "sol-alerts"],
    names: {
      gainers: "Alerts",
      "sol-alerts": "SOL Alerts",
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
    // "mgmt" is the private Mgmt chat room: a row here only for the people it was given to.
    slugs: ["admins", "mgmt"],
  },
] as const;

const ROOM_LABELS = new Map<ChatRoom, string>(CHAT_ROOMS.map((room) => [room.slug, room.label]));

export type SidebarLockedTarget = "access" | "shortscout-recovery" | "login";

export type SidebarProductRow = {
  slug: ChatRoom;
  label: string;
  short?: string;
  locked: boolean;
  /** Where a locked row links (undefined when open). */
  lockedTarget?: SidebarLockedTarget;
};

export type ResolvedSidebarGroup = {
  label: string;
  fold: SidebarProductFold;
  /** True when the viewer cannot open any row in this sold product (listed in More memberships). */
  lockedProduct: boolean;
  /** Room slugs belonging to this group for this viewer (used for folded unread totals). */
  slugs: ChatRoom[];
  /** Visible rows in exact sidebar order (open rows + non-hidden locked rows, or single locked main row). */
  rows: SidebarProductRow[];
};

/** In the member's display order, including the rows inside folded groups. */
export function firstWebinarRow(groups: readonly ResolvedSidebarGroup[], denied?: ChatRoom) {
  for (const group of groups) {
    for (const row of group.rows) {
      const label = row.short ?? row.label;
      if (!row.locked && row.slug !== denied && label.includes("Webinar")) return { fold: group.fold, slug: row.slug, label };
    }
  }
  return null;
}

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
 * Rules (#546 rounds 1–3):
 *  - Owned or partly owned groups (viewer can open at least one row under the heading, or Community
 *    for an admin with Features): render unlocked heading (`lockedProduct: false`), open rows, and
 *    any remaining non-hidden locked rows (`!isAnnouncementRoom && !roomHiddenWhenLocked`). Locked
 *    rows inside sold products link to `/chat/access?product=<fold>` (except ShortScout recovery).
 *  - Round-2 exception: an account with a ShortScout sign-in or bridged ShortScout profile whose
 *    mastermind tier lapsed (`hasShortScoutSignIn: true`) still sees SS Mastermind with its locked
 *    rows (`shortscout`, `ai-insights`) linking to ShortScout sign-in/recovery (not `/chat/access`).
 *  - Unowned sold products (`lb`, `ss`, `ic`, `club`, `rockwell`, `options`): show as a locked
 *    product (`lockedProduct: true`) with ONLY the group's first (main) row locked, linking to
 *    `/chat/access?product=<fold>`.
 *  - Non-sold groups (`gainers`, `community`, `free`, `admin`): stay hidden when the viewer cannot
 *    open any row under them.
 *  - `short-selling-news` belongs to SS Mastermind when the viewer can open `shortscout`, and to
 *    IC Short Sellers otherwise, so it appears at most once for any viewer.
 */
export function sidebarGroupsFor(
  allowedRooms: readonly ChatRoom[],
  options?: { isAdmin?: boolean; hasShortScoutSignIn?: boolean },
): ResolvedSidebarGroup[] {
  const hasShortScout = allowedRooms.includes("shortscout");
  const hasShortScoutSignIn = !!options?.hasShortScoutSignIn;
  const groups: ResolvedSidebarGroup[] = [];
  for (const group of SIDEBAR_PRODUCT_GROUPS) {
    const slugs = resolvedSlugsFor(group, hasShortScout);
    const sold = isSoldProductFold(group.fold);
    const canOpenAny =
      slugs.some((slug) => allowedRooms.includes(slug)) ||
      (group.fold === "community" && !!options?.isAdmin);

    if (canOpenAny) {
      const rows: SidebarProductRow[] = [];
      for (const slug of slugs) {
        const open = allowedRooms.includes(slug);
        if (!open && (isAnnouncementRoom(slug) || roomHiddenWhenLocked(slug))) continue;
        const lockedTarget: SidebarLockedTarget | undefined = open
          ? undefined
          : group.fold === "ss" && hasShortScoutSignIn && (slug === "shortscout" || slug === "ai-insights")
            ? "shortscout-recovery"
            : sold
              ? "access"
              : "login";
        rows.push({
          slug,
          label: ROOM_LABELS.get(slug) ?? slug,
          short: group.names?.[slug],
          locked: !open,
          ...(lockedTarget ? { lockedTarget } : {}),
        });
      }
      groups.push({ label: group.label, fold: group.fold, lockedProduct: false, slugs, rows });
      continue;
    }

    // Round-2 exception: lapsed ShortScout sign-in keeps SS Mastermind recovery rows.
    if (group.fold === "ss" && hasShortScoutSignIn) {
      const rows: SidebarProductRow[] = [];
      for (const slug of slugs) {
        if (isAnnouncementRoom(slug) || roomHiddenWhenLocked(slug)) continue;
        rows.push({
          slug,
          label: ROOM_LABELS.get(slug) ?? slug,
          short: group.names?.[slug],
          locked: true,
          lockedTarget: "shortscout-recovery",
        });
      }
      groups.push({ label: group.label, fold: group.fold, lockedProduct: true, slugs, rows });
      continue;
    }

    // Round-3 rule: unowned sold product supplies a single locked main row -> /chat/access.
    if (sold) {
      const mainSlug = group.slugs[0];
      groups.push({
        label: group.label,
        fold: group.fold,
        lockedProduct: true,
        slugs: [mainSlug],
        rows: [
          {
            slug: mainSlug,
            label: ROOM_LABELS.get(mainSlug) ?? mainSlug,
            short: group.names?.[mainSlug],
            locked: true,
            lockedTarget: "access",
          },
        ],
      });
    }
  }
  return groups;
}

/** Keep access resolution separate from presentation. Only the first recovery link is needed here. */
export function sidebarSectionsFor(groups: readonly ResolvedSidebarGroup[]) {
  const visibleGroups = groups.filter((group) => !group.lockedProduct);
  const more = groups.filter((group) => group.lockedProduct).map(({ fold, label, rows }) => ({
    fold,
    row: { ...rows[0], label, short: undefined },
  }));
  return { visibleGroups, more };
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
 * (`webinars`), with the product name as the hint and each room's full label preserved.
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
