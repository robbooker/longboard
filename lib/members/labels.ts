import { allowedChatRooms, type ChatEntitlements } from "@/lib/chatAccess";
import { SIDEBAR_TOP_ROOM, sidebarGroupsFor } from "@/lib/chatSidebarGroups";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";

/** Boardroom cohort tags recognized by Rob Booker Chat. */
export const BOARDROOM_COHORT_TAGS = ["boardroom-cohort-1", "boardroom-cohort-2"] as const;

/** Baseline known tags always offered in the Add tag list, merged with distinct tags in use. */
export const KNOWN_MEMBER_TAGS = ["boardroom-cohort-1", "boardroom-cohort-2"] as const;

/** Ordered list of access keys Liz can grant by hand. */
export const KNOWN_ACCESS_KEYS = [
  "club-room",
  "gainers",
  "reader",
  "rockwell",
  "ic",
  "ss-mastermind",
  "public-webinar",
  "mgmt-team",
] as const;

export type SignInMethod = "longboard" | "shortscout" | "email_link";
export type ShortScoutDisplayStatus = "mastermind" | "paid" | "none" | "not_linked" | "unknown";
export type MemberLogAction = "tag_add" | "tag_remove" | "access_grant" | "access_remove";

const ACCESS_LABELS: Record<string, string> = {
  "club-room": "Booker Stock Club room",
  gainers: "Gainers",
  reader: "Reader",
  rockwell: "Rockwell Team",
  ic: "IC Short Sellers",
  "ss-mastermind": "SS Mastermind rooms",
  "public-webinar": "Public Webinar",
  "bsc-inner-circle": "BSC Inner Circle",
  "mgmt-team": "Mgmt chat room",
};

const PRODUCT_LABELS: Record<string, string> = {
  "booker-stock-club": "Booker Stock Club",
  rockwell: "Rockwell Team",
  ic: "IC Short Sellers",
  "public-webinar": "Public Webinar",
  "bsc-inner-circle": "BSC Inner Circle",
};

const ROOM_FULL_LABELS = new Map<ChatRoom, string>(CHAT_ROOMS.map((r) => [r.slug, r.label]));

function titleCaseKey(key: string): string {
  return key
    .split(/[-_\s]+/)
    .filter(Boolean)
    .map((word) => word[0].toUpperCase() + word.slice(1))
    .join(" ");
}

/** Plain-words label for an access key (never raw developer keys in the UI). */
export function accessLabel(key: string): string {
  return ACCESS_LABELS[key] ?? titleCaseKey(key);
}

/** Plain-words source for an access row (never "Stripe" or table terms). */
export function accessSourceLabel(grantedBy: string | null | undefined): string {
  switch (grantedBy) {
    case "stripe":
      return "Bought";
    case "admin":
      return "Given by hand";
    case "public-door":
      return "Signed up at the webinar door";
    default:
      return "Other";
  }
}

/** Plain-words state for an access row (never "revoked" or "Stripe"). */
export function accessStateLabel(row: {
  active: boolean;
  revoked_at: string | null;
  revoked_reason?: string | null;
  revoked_by?: string | null;
}): string {
  if (row.revoked_at) {
    switch (row.revoked_reason) {
      case "subscription_canceled":
        return "Removed (subscription canceled)";
      case "refunded":
        return "Removed (refunded)";
      case "payment_failed":
        return "Removed (payment failed)";
      case "disputed":
        return "Removed (disputed)";
      case "dispute_lost":
        return "Removed (chargeback lost)";
      case "admin":
      case null:
      case undefined:
      case "":
        return row.revoked_by === "admin" ? "Removed by support" : "Removed";
      default:
        return "Removed";
    }
  }
  return row.active ? "Active" : "Ended";
}

/** Plain-words product name for the Purchases disclosure. */
export function productLabel(productKey: string | null | undefined): string {
  if (!productKey) return "Other purchase";
  return PRODUCT_LABELS[productKey] ?? titleCaseKey(productKey);
}

/** Plain-words ShortScout membership status. */
export function shortScoutStatusLabel(status: ShortScoutDisplayStatus): string {
  switch (status) {
    case "mastermind":
      return "Mastermind, connected";
    case "paid":
      return "Other paid membership, connected";
    case "none":
    case "not_linked":
      return "Not connected. The member can connect it from the chat menu, or you can give SS Mastermind rooms by hand above.";
    case "unknown":
      return "Can’t tell right now";
  }
}

/** Plain-words ShortScout level for a member who signs in directly with ShortScout. */
export function shortScoutSignInLevelLabel(status: ShortScoutDisplayStatus): string {
  switch (status) {
    case "mastermind":
      return "Mastermind";
    case "paid":
      return "Other paid membership";
    case "unknown":
      return "Can't tell right now";
    case "none":
    case "not_linked":
      return "No active membership";
  }
}

/** Plain-words sign-in method label. */
export function signInMethodLabel(method: SignInMethod): string {
  switch (method) {
    case "longboard":
      return "Rob Booker account";
    case "shortscout":
      return "ShortScout";
    case "email_link":
      return "Email link";
  }
}

/** Plain-words history line for a change recorded in chat_member_manager_log. */
export function historyActionLabel(action: MemberLogAction, subject: string): string {
  switch (action) {
    case "tag_add":
      return `Added tag ${subject}`;
    case "tag_remove":
      return `Removed tag ${subject}`;
    case "access_grant":
      return `Gave ${accessLabel(subject)} access`;
    case "access_remove":
      return `Removed ${accessLabel(subject)} access`;
  }
}

export type MemberRoomGroup = {
  label: string;
  rooms: { slug: ChatRoom; name: string }[];
};

/**
 * Computes the rooms this account can open right now using the exact same allowedChatRooms
 * and sidebarGroupsFor rules that Rob Booker Chat uses.
 */
export function roomsBySidebarGroup(access: ChatEntitlements): MemberRoomGroup[] {
  const allowed = allowedChatRooms(access);
  const groups: MemberRoomGroup[] = [];
  if (allowed.includes(SIDEBAR_TOP_ROOM)) {
    groups.push({
      label: "Updates",
      rooms: [{ slug: SIDEBAR_TOP_ROOM, name: ROOM_FULL_LABELS.get(SIDEBAR_TOP_ROOM) ?? "What's New?" }],
    });
  }
  for (const group of sidebarGroupsFor(allowed)) {
    if (group.lockedProduct) continue;
    const openRooms = group.rows
      .filter((row) => !row.locked)
      .map((row) => ({ slug: row.slug, name: row.short ?? row.label }));
    if (openRooms.length > 0) {
      groups.push({ label: group.label, rooms: openRooms });
    }
  }
  return groups;
}
