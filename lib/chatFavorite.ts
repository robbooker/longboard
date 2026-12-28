import { appSite, CHAT_APPS, isChatAppId, isGamesApp, isPageApp, type ChatAppId } from "./chatApps";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
export type FavoriteTarget = { kind: "room"; room: ChatRoom } | { kind: "dm"; conversationId: string };
export type ChatFavorite = FavoriteTarget & { label: string };
/** The one pinnable page that is not an app. Its saved pins are older than the apps' and stay as they are. */
const GAINERS_TABLE_PIN = { slug: "gainers-table", label: "Gainers Table" } as const;
/**
 * The pages a member can pin to the sidebar: the Gainers Table and every app with a row in the
 * sidebar's Apps section, taken from the one apps registry (lib/chatApps.ts). A new app there is
 * pinnable with nothing added here. A pin never grants access: see pinAllowed.
 */
export const PINNABLE_CHAT_PAGES: readonly { slug: PinnableChatPage; label: string }[] = [
  GAINERS_TABLE_PIN,
  ...CHAT_APPS.filter((app) => !isPageApp(app) && !isGamesApp(app)).map((app) => ({ slug: app.id, label: app.label })),
];
export type PinnableChatPage = typeof GAINERS_TABLE_PIN.slug | ChatAppId;
export type PinTarget = FavoriteTarget | { kind: "page"; page: PinnableChatPage };
export type ChatPin = PinTarget & { label: string };
/** The first chat page's own copy of the member's pins (lib/chatPinsServer.ts); used only for that member. */
export type SidebarPins = { memberId: string; pins: ChatPin[] };
export function parsePinnableChatPage(value: unknown): PinnableChatPage | null {
  return PINNABLE_CHAT_PAGES.find((page) => page.slug === value)?.slug ?? null;
}
/** The app a pinned page opens, or null for a page that is not an app (the Gainers Table). */
export function pinnedAppId(target: PinTarget): ChatAppId | null {
  return target.kind === "page" && isChatAppId(target.page) ? target.page : null;
}
/**
 * A pin never grants access. A pinned app is saved and shown only for a member who may open that
 * app right now: `apps` is the server's list for this member (chatAppsFor, the Apps section's own
 * rule). Rooms, DMs and the Gainers Table are checked by the database, as before.
 */
export function pinAllowed(target: PinTarget, apps: readonly string[]): boolean {
  const app = pinnedAppId(target);
  return !app || apps.includes(app);
}
export function sameFavorite(a: FavoriteTarget | null, b: FavoriteTarget | null) {
  return (
    !!a &&
    !!b &&
    a.kind === b.kind &&
    (a.kind === "room" && b.kind === "room"
      ? a.room === b.room
      : a.kind === "dm" && b.kind === "dm" && a.conversationId === b.conversationId)
  );
}
export function samePin(a: PinTarget | null, b: PinTarget | null) {
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "page" && b.kind === "page") return a.page === b.page;
  return a.kind !== "page" && b.kind !== "page" && sameFavorite(a, b);
}
export function favoriteLabel(target: FavoriteTarget) {
  return target.kind === "room"
    ? (CHAT_ROOMS.find((room) => room.slug === target.room)?.label ?? "Room")
    : "Conversation";
}
export function pinLabel(target: PinTarget) {
  if (target.kind === "page") {
    return PINNABLE_CHAT_PAGES.find((page) => page.slug === target.page)?.label ?? "Page";
  }
  return favoriteLabel(target);
}
/** The pinnable apps this member cannot open now (`apps` as in pinAllowed): their saved pins are hidden. */
export function hiddenPinPages(apps: readonly string[]): PinnableChatPage[] {
  return PINNABLE_CHAT_PAGES.map((page) => page.slug).filter((slug) => !pinAllowed({ kind: "page", page: slug }, apps));
}
/** For a pinned app that is a site of its own (appSite): the address its pin opens in a new tab, as its Apps row does. */
export function pinSiteHref(target: PinTarget): string | null {
  return appSite(pinnedAppId(target))?.href ?? null;
}
export function favoriteHref(target: FavoriteTarget, popout: boolean) {
  return `/chat?room=${target.kind === "room" ? target.room : "social"}${target.kind === "dm" ? `&dm=${encodeURIComponent(target.conversationId)}` : ""}${popout ? "&popout=1" : ""}`;
}
