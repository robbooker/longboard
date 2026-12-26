// #669 Tag Notifications: the count at the start of the browser tab's title, "(3) BOOKER · LB", and
// the red dot on the tab's icon, while something is waiting for the member. The rules only; no
// React and no page code (the one owner of both is components/chat/ChatTabCount.tsx).
//
// The count adds three things, each from what the page already has (no read of its own):
//  - unread direct messages: the number on the "Unread DMs" button (lib/chatUnreadDms.ts), so the
//    two always agree: unread messages plus new message requests;
//  - Go Live alerts on screen: the red alerts of #668 that have not been clicked or closed
//    (lib/chatGoLiveAlerts.ts publishes how many are showing);
//  - posts that tag the member by name and are not read yet, from the bell's own list.
// A hidden tab has the bell's numbers only (lib/chatHiddenBell.ts): unread DMs are then the bell's
// own DM number, and new room alerts count as tagsSinceList says.
// Left out: ordinary unread room messages, replies, reactions, the "live now" bell entry (the Go
// Live alert already counts that webinar), and the bell entries an announcement room writes for
// everyone (the app's posts "for everyone": nobody is tagged by name in them).
import type { ChatActivity } from "./chatActivity";
import { isStageNoticeStoredAuthor } from "./chatStageNotice";
import { isAnnouncementRoom } from "./publicChat";
import { splitMemberMentions } from "./publicChatMentions";

/** The largest number the tab shows; past it the title says "(99+)". */
export const TAB_COUNT_MAX = 99;

const whole = (value: unknown): number => (typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0);

type BellMention = ChatActivity["mentions"][number];

/**
 * Whether one bell entry is a post that tags this member by name.
 *  - a reply is not a tag;
 *  - the "live now" notice is not a tag (it is written for the whole room);
 *  - in an announcement, recording or news room every post writes an entry for everyone, so an
 *    entry there counts only when its text names the member ("@Alice").
 */
export function isPersonalTag(mention: Pick<BellMention, "category" | "author" | "room" | "preview">, memberName?: string | null): boolean {
  if (mention.category === "reply" || isStageNoticeStoredAuthor(mention.author)) return false;
  if (!isAnnouncementRoom(mention.room)) return true;
  const name = memberName?.trim();
  return !!name && splitMemberMentions(mention.preview ?? "", [name]).some((part) => part.mention);
}

/**
 * Posts that tag the member by name and are still unread: one per post, however many entries name
 * it. The bell's list can be a few minutes old (a numbers-only read keeps the last list), while
 * its per-room numbers are always current, so a room never counts more tags than it has unread
 * alerts: reading the post lowers the count at once, without waiting for a fresh list.
 */
export function unseenPersonalTags(activity: Pick<ChatActivity, "mentions" | "roomCounts">, memberName?: string | null): number {
  const posts = new Map<string, Set<string>>();
  for (const mention of activity.mentions ?? []) {
    if (mention.read === true || !isPersonalTag(mention, memberName)) continue;
    const room = posts.get(mention.room) ?? new Set<string>();
    room.add(mention.messageId);
    posts.set(mention.room, room);
  }
  let total = 0;
  for (const [room, ids] of posts) total += Math.min(ids.size, whole((activity.roomCounts as Record<string, number> | undefined)?.[room]));
  return total;
}

/**
 * A hidden tab reads the bell's numbers only, never its list, so it cannot see who a new alert is
 * from or whether it names the member. What the numbers do say: how many unread alerts each room
 * has. So in a hidden tab a room alert that came after the list was last read counts as one,
 * when it is in a room where it can only be a tag or a reply to the member:
 *  - never in an announcement, recording or news room (those entries are for everyone);
 *  - not the "live now" notice: a webinar open in that room that the list does not have yet is
 *    taken off (the Go Live alert already counts it).
 * It can count a reply to the member as well as a tag (the numbers cannot tell them apart), and
 * never an announcement. The list read when the tab is shown again puts the exact number back.
 * `listedCounts` is each room's unread alerts when the list was last read.
 */
export function tagsSinceList(activity: Pick<ChatActivity, "mentions" | "roomCounts" | "live">, listedCounts: Readonly<Record<string, number>>): number {
  const listed = new Set((activity.mentions ?? []).map((mention) => mention.messageId.toLowerCase()));
  const notices: Record<string, number> = {};
  for (const broadcast of activity.live ?? []) {
    if (broadcast && typeof broadcast.id === "string" && !listed.has(broadcast.id.toLowerCase())) notices[broadcast.room] = (notices[broadcast.room] ?? 0) + 1;
  }
  let total = 0;
  for (const [room, count] of Object.entries(activity.roomCounts ?? {})) {
    if (isAnnouncementRoom(room as BellMention["room"])) continue;
    total += Math.max(0, whole(count) - whole(listedCounts[room]) - (notices[room] ?? 0));
  }
  return total;
}

export type TabCountSources = {
  /** The number on the Unread DMs button. */
  unreadDms: number;
  /** Go Live alerts showing now (not clicked, not closed, webinar still live). */
  goLiveAlerts: number;
  /** Unread posts that tag the member by name (unseenPersonalTags). */
  personalTags: number;
};

/** The tab's number: the three added up. Anything that is not a positive number counts as none. */
export function tabWaitingCount(sources: TabCountSources): number {
  return whole(sources.unreadDms) + whole(sources.goLiveAlerts) + whole(sources.personalTags);
}

/** "(3) ", "(99+) " past 99, and nothing at zero. */
export function tabCountPrefix(count: number): string {
  const n = whole(count);
  if (n === 0) return "";
  return n > TAB_COUNT_MAX ? `(${TAB_COUNT_MAX}+) ` : `(${n}) `;
}

/**
 * The one keeper of the tab's title. It remembers the exact title it last wrote and the page's
 * own title under it, so "the title without the count" is never guessed from how a title looks:
 * a page whose own title starts with "(12) " keeps it, and nothing can take turns rewriting it.
 *  - `next(current, count)`: the title to show. A `current` that is not what was last written is
 *    the page's new title, taken whole.
 *  - `base(current)`: the page's own title. Anything else that sets or compares a title uses this.
 *  - `release(current)`: the owner lets go; returns the page's own title to put back.
 */
export class TabTitleOwner {
  private written: string | null = null;
  private own = "";
  base(current: string): string {
    return this.written !== null && current === this.written ? this.own : current;
  }
  next(current: string, count: number): string {
    const own = this.base(current);
    this.own = own;
    this.written = tabCountPrefix(count) + own;
    return this.written;
  }
  release(current: string): string {
    const own = this.base(current);
    this.written = null;
    this.own = "";
    return own;
  }
}
/** The page's one title owner (components/chat/ChatTabCount.tsx drives it). */
export const tabTitle = new TabTitleOwner();
/** The page's own title, without the tab's count: for code that sets or compares document.title. */
export const tabBaseTitle = (current: string): string => tabTitle.base(current);

/**
 * Unread DMs in a hidden tab, from the bell's DM number. The two numbers are built to agree: the
 * Unread DMs button leaves out an "unavailable" conversation (one side has blocked the other), and
 * the bell's number leaves blocked members out too. Should the bell ever have more than the button
 * when the tab is hidden (a counter out of step), that extra is taken off, so the hidden count
 * never shows more than the button would.
 */
export function hiddenUnreadDms(bellNow: number, atHide: { button: number; bell: number } | null): number {
  const extra = atHide ? Math.max(0, whole(atHide.bell) - whole(atHide.button)) : 0;
  return Math.max(0, whole(bellNow) - extra);
}

/**
 * Whether a numbers-only bell read shows a room alert the kept list does not have yet, in a room
 * where it could be a personal tag: the list is then worth one fresh read (the read the bell makes
 * when it opens), so a new tag reaches the tab. Announcement rooms are left out: their entries are
 * for everyone and never raise the count without the member's name, so they are not worth a read.
 */
export function tagListIsBehind(activity: Pick<ChatActivity, "lists" | "roomThrough">, listedThrough: Readonly<Record<string, number>>): boolean {
  if (activity.lists !== false) return false;
  for (const [room, through] of Object.entries(activity.roomThrough ?? {})) {
    if (isAnnouncementRoom(room as BellMention["room"])) continue;
    if (whole(through) > whole(listedThrough[room])) return true;
  }
  return false;
}

/** The dot on the tab's icon: the app's red, with a light ring so it stands off a dark icon. */
export const TAB_DOT = { fill: "#d92d20", ring: "#ffffff" } as const;

/**
 * An SVG icon with the red dot at its top right, as a data: address for <link rel="icon">. The
 * original picture is carried inside, untouched, so no canvas is needed (Firefox will not draw an
 * SVG that has no width and height of its own onto one).
 */
export function dottedSvgIcon(svg: string): string {
  const inner = `data:image/svg+xml,${encodeURIComponent(svg)}`;
  const dotted =
    `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 32 32">` +
    `<image href="${inner}" width="32" height="32"/>` +
    `<circle cx="23.5" cy="8.5" r="7" fill="${TAB_DOT.fill}" stroke="${TAB_DOT.ring}" stroke-width="2"/>` +
    `</svg>`;
  return `data:image/svg+xml,${encodeURIComponent(dotted)}`;
}
