/**
 * #663: each person can put the sections of the chat's left column in their own order. Nothing
 * moves unless they move it: with no saved order the list is the standard one below. The order is
 * each person's own and lives on this device (localStorage), keyed by their chat member id, the
 * same way their folded groups are (lib/chatSidebarFold.ts).
 *
 * Only whole sections move. The rows inside a section keep their own order, and a section a person
 * cannot see is never drawn, wherever it sits in their saved order.
 */
export const SIDEBAR_SECTIONS = [
  "golive",
  "pinned",
  // The rows without a heading at the top: What's New, Calendar of Events, FAQ.
  "top",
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
export type SidebarSection = (typeof SIDEBAR_SECTIONS)[number];

export const SIDEBAR_ZONES = {
  golive: "top",
  pinned: "top",
  top: "top",
  lb: "membership",
  ss: "membership",
  ic: "membership",
  club: "membership",
  rockwell: "membership",
  options: "membership",
  gainers: "general",
  community: "general",
  free: "general",
  admin: "general",
  apps: "general",
  pages: "general",
  more: "more",
  dms: "dms",
} as const satisfies Record<SidebarSection, "top" | "membership" | "general" | "more" | "dms">;

/** Only transitions between visible sections get a divider, including after a custom move. */
export function sidebarZoneStarts(shown: readonly SidebarSection[]) {
  return shown.filter((id, index) => index > 0 && SIDEBAR_ZONES[id] !== SIDEBAR_ZONES[shown[index - 1]]);
}

export const SIDEBAR_ORDER_PREFIX = "longboard-chat-sidebar-order:v1:";

export function sidebarOrderKey(memberId: string | null | undefined) {
  return SIDEBAR_ORDER_PREFIX + (memberId || "guest");
}

/** The saved order: known sections, each once. Anything unreadable is no saved order. */
export function parseSidebarOrder(raw: string | null | undefined): SidebarSection[] {
  if (!raw) return [];
  let value: unknown;
  try {
    value = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(value)) return [];
  const seen = new Set<SidebarSection>();
  for (const item of value) {
    if ((SIDEBAR_SECTIONS as readonly unknown[]).includes(item)) seen.add(item as SidebarSection);
  }
  return [...seen];
}

/**
 * `present` (in the standard order) put in the person's order. A section missing from the saved
 * order (one added after they arranged their list) goes to its standard place: right after the
 * section that comes before it in the standard order, or first when there is none.
 */
export function orderSidebarSections(
  saved: readonly SidebarSection[],
  present: readonly SidebarSection[] = SIDEBAR_SECTIONS,
): SidebarSection[] {
  const standard = SIDEBAR_SECTIONS.filter((section) => present.includes(section));
  const result = saved.filter(
    (section, index) => standard.includes(section) && saved.indexOf(section) === index,
  );
  for (const section of standard) {
    if (result.includes(section)) continue;
    let at = 0;
    for (let i = standard.indexOf(section) - 1; i >= 0; i--) {
      const before = result.indexOf(standard[i]);
      if (before >= 0) {
        at = before + 1;
        break;
      }
    }
    result.splice(at, 0, section);
  }
  return result;
}

/**
 * The value to store after moving `section` one place up (-1) or down (1) among the sections on
 * screen (`present`). The whole list is stored, so sections this person cannot see right now keep
 * their place. Returns "" when the result is the standard order (nothing needs storing), and null
 * when the section cannot move that way.
 */
export function moveSidebarSection(
  saved: readonly SidebarSection[],
  present: readonly SidebarSection[],
  section: SidebarSection,
  by: -1 | 1,
): string | null {
  const shown = orderSidebarSections(saved, present);
  const from = shown.indexOf(section);
  const neighbour = shown[from + by];
  if (from < 0 || !neighbour) return null;
  const all = orderSidebarSections(saved).filter((item) => item !== section);
  all.splice(all.indexOf(neighbour) + (by === 1 ? 1 : 0), 0, section);
  return all.every((item, index) => item === SIDEBAR_SECTIONS[index]) ? "" : JSON.stringify(all);
}
