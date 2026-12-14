import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
export type FavoriteTarget = { kind: "room"; room: ChatRoom } | { kind: "dm"; conversationId: string };
export type ChatFavorite = FavoriteTarget & { label: string };
export const PINNABLE_CHAT_PAGES = [{ slug: "gainers-table", label: "Gainers Table" }] as const;
export type PinnableChatPage = (typeof PINNABLE_CHAT_PAGES)[number]["slug"];
export type PinTarget = FavoriteTarget | { kind: "page"; page: PinnableChatPage };
export type ChatPin = PinTarget & { label: string };
export function parsePinnableChatPage(value: unknown): PinnableChatPage | null {
  return value === "gainers-table" ? value : null;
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
export function favoriteHref(target: FavoriteTarget, popout: boolean) {
  return `/chat?room=${target.kind === "room" ? target.room : "social"}${target.kind === "dm" ? `&dm=${encodeURIComponent(target.conversationId)}` : ""}${popout ? "&popout=1" : ""}`;
}
