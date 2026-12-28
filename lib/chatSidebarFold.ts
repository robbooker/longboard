import { isAnnouncementRoom, type ChatRoom } from "./publicChat";

/**
 * D-324: each group in the chat's left column can be folded to just its heading. The choice is
 * each person's own and lives on this device only (localStorage), keyed by their chat member id.
 * #663: a group nobody has opened or closed starts folded, except the one holding the room, page
 * or app on screen. A choice the person made (before or after #663) always wins over that.
 */
export const SIDEBAR_FOLD_GROUPS = [
  // #563: admin-only "Go live" webinar list at the very top of the sidebar.
  "golive",
  "pinned",
  // #546: rooms grouped by product (old "rooms", "announcements", "recordings" fold keys retired).
  "lb",
  "ss",
  "ic",
  "club",
  "rockwell",
  "options",
  "gainers",
  "community",
  "free",
  "admin",
  "apps",
  "pages",
  "more",
  "dms",
] as const;
export type SidebarFoldGroup = (typeof SIDEBAR_FOLD_GROUPS)[number];

export const SIDEBAR_FOLD_PREFIX = "longboard-chat-sidebar-folds:v1:";

/** The storage key for one person's folds ("guest" before anyone is signed in). */
export function sidebarFoldKey(memberId: string | null | undefined) {
  return SIDEBAR_FOLD_PREFIX + (memberId || "guest");
}

export function isSidebarFoldGroup(value: unknown): value is SidebarFoldGroup {
  return typeof value === "string" && (SIDEBAR_FOLD_GROUPS as readonly string[]).includes(value);
}

/** The folded groups in a stored value. Anything unreadable or unknown is dropped (nothing folded). */
export function parseSidebarFolds(raw: string | null | undefined): SidebarFoldGroup[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  return SIDEBAR_FOLD_GROUPS.filter((group) => value.includes(group));
}

/** The stored value with `group` folded or unfolded; groups keep a fixed order, so equal states store equal text. */
export function toggleSidebarFold(raw: string | null | undefined, group: SidebarFoldGroup, folded: boolean) {
  const current = new Set(parseSidebarFolds(raw));
  if (folded) current.add(group);
  else current.delete(group);
  return JSON.stringify(SIDEBAR_FOLD_GROUPS.filter((name) => current.has(name)));
}

/**
 * What a folded heading shows: the unread total across the rooms in its group, and whether any of
 * them holds an unread @mention or reply to you. `badges` is the sidebar's per-room badge
 * (roomBadgeCounts: muted rooms are already 0, mentions-only rooms count only mentions) and
 * `mentions` the bell's unread mention count per room (muted rooms are already left out).
 *
 * A mention counts only while its room still has unread messages: reading a room does not clear
 * the bell's entry, so without this the mark would stay after the room was read. Posts in the
 * Announcements, Recordings and What's New rooms reach the bell for everyone; they are not a
 * personal mention, so they never show the mark (their unread count still adds up).
 * Rooms the person can't open are skipped, as their rows show a lock and no count.
 */
export function foldedRoomTotals(
  rooms: readonly ChatRoom[],
  badges: Partial<Record<ChatRoom, number>> | undefined,
  mentions: Partial<Record<ChatRoom, number>> | undefined,
  allowed?: readonly ChatRoom[],
): { unread: number; mention: boolean } {
  let unread = 0,
    mention = false;
  for (const room of rooms) {
    if (allowed && !allowed.includes(room)) continue;
    unread += countOf(badges?.[room]);
    if (roomHasMention(room, badges, mentions)) mention = true;
  }
  return { unread, mention };
}

/** An unread personal @mention or reply in a room that still has unread messages (see above). */
export function roomHasMention(
  room: ChatRoom,
  badges: Partial<Record<ChatRoom, number>> | undefined,
  mentions: Partial<Record<ChatRoom, number>> | undefined,
) {
  return !isAnnouncementRoom(room) && countOf(mentions?.[room]) > 0 && countOf(badges?.[room]) > 0;
}

/** A safe count: anything that isn't a whole, non-negative number reads as 0. */
export function countOf(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : 0;
}

/** The total of several unread counts (the DM list, the pinned rows). */
export function sumCounts(values: Iterable<unknown>) {
  let total = 0;
  for (const value of values) total += countOf(value);
  return total;
}

/**
 * #663: what the person chose for each group, both ways. A group in neither list has no choice yet
 * and follows the default (folded, unless it holds what is on screen).
 */
export const SIDEBAR_FOLD_CHOICE_PREFIX = "longboard-chat-sidebar-folds:v2:";
export type SidebarFoldChoices = { open: SidebarFoldGroup[]; closed: SidebarFoldGroup[] };

export function sidebarFoldChoiceKey(memberId: string | null | undefined) {
  return SIDEBAR_FOLD_CHOICE_PREFIX + (memberId || "guest");
}

/**
 * The saved choices. `raw` is the #663 value; `legacyRaw` the older list of folded groups (D-324).
 * When only the older value exists, it is that person's whole choice from before: the groups in it
 * stay folded and every other original group stays open. More memberships did not exist then.
 */
export function parseSidebarFoldChoices(raw: string | null | undefined, legacyRaw?: string | null): SidebarFoldChoices {
  if (raw) {
    try {
      const value = JSON.parse(raw) as { open?: unknown; closed?: unknown } | null;
      if (value && typeof value === "object" && !Array.isArray(value)) {
        const closed = SIDEBAR_FOLD_GROUPS.filter((group) => Array.isArray(value.closed) && value.closed.includes(group));
        const open = SIDEBAR_FOLD_GROUPS.filter(
          (group) => !closed.includes(group) && Array.isArray(value.open) && value.open.includes(group),
        );
        return { open, closed };
      }
    } catch {
      /* Unreadable: fall through to the older value, then to no choices. */
    }
  }
  if (legacyRaw) {
    const closed = parseSidebarFolds(legacyRaw);
    return { open: SIDEBAR_FOLD_GROUPS.filter((group) => group !== "more" && !closed.includes(group)), closed };
  }
  return { open: [], closed: [] };
}

/** The stored value after the person opens or folds `group`; the other choices are kept. */
export function setSidebarFoldChoice(choices: SidebarFoldChoices, group: SidebarFoldGroup, folded: boolean) {
  return setSidebarFoldChoices(choices, [group], folded);
}

/** Apply one choice to the listed headings without changing absent groups' preferences. */
function setSidebarFoldChoices(choices: SidebarFoldChoices, groups: readonly SidebarFoldGroup[], folded: boolean) {
  const closed = new Set(choices.closed),
    open = new Set(choices.open);
  for (const group of groups) {
    (folded ? closed : open).add(group);
    (folded ? open : closed).delete(group);
  }
  return JSON.stringify({
    open: SIDEBAR_FOLD_GROUPS.filter((name) => open.has(name)),
    closed: SIDEBAR_FOLD_GROUPS.filter((name) => closed.has(name)),
  });
}

export function foldAllSidebarGroups(choices: SidebarFoldChoices, groups: readonly SidebarFoldGroup[]) {
  return setSidebarFoldChoices(choices, groups, true);
}

export function openAllSidebarGroups(choices: SidebarFoldChoices, groups: readonly SidebarFoldGroup[]) {
  return setSidebarFoldChoices(choices, groups, false);
}

/**
 * The groups that show folded. A saved choice wins. Without one, a group is folded unless it is in
 * `keepOpen` (it holds what is on screen now, or did earlier in this visit). `startOpen` is the
 * pre-#663 default (nothing folded without a choice), kept for the browser tests written for it.
 */
export function foldedSidebarGroups(
  choices: SidebarFoldChoices,
  keepOpen: Iterable<SidebarFoldGroup> = [],
  startOpen = false,
): Set<SidebarFoldGroup> {
  const folded = new Set<SidebarFoldGroup>(choices.closed);
  if (startOpen) return folded;
  const stay = new Set<SidebarFoldGroup>([...choices.open, ...keepOpen]);
  for (const group of SIDEBAR_FOLD_GROUPS) if (!stay.has(group)) folded.add(group);
  return folded;
}
