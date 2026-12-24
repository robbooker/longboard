// The room a member came to Games from, so "Back to Chat" can take them back to it. The room rides
// along as ?from=<room> on the Games links. It is only ever one of the chat's own room names
// (parseChatRoom's fixed list), never an address, so it cannot send anyone to another site; and
// /chat itself still decides whether the member may open that room.
// No database or browser here, so it is safe in pages and client components.

import { parseChatRoom, type ChatRoom } from "@/lib/publicChat";

/** The room named by a ?from= value, when it is exactly one known room name; else null. */
export function gamesReturnRoom(value: unknown): ChatRoom | null {
  return typeof value === "string" ? parseChatRoom(value) : null;
}

/** A Games or chat link with the room to come back to added (unchanged when there is none). */
export function withReturnRoom(href: string, room: ChatRoom | null, param: "from" | "room" = "from"): string {
  if (!room) return href;
  return `${href}${href.includes("?") ? "&" : "?"}${param}=${room}`;
}

/** Where a game's card goes: a game inside the chat opens in the member's room; the others carry the room along. */
export function gameLink(href: string, room: ChatRoom | null): string {
  return withReturnRoom(href, room, href.startsWith("/chat?") ? "room" : "from");
}

/** Where "Back to Chat" goes. */
export function chatReturnPath(room: ChatRoom | null): string {
  return withReturnRoom("/chat", room, "room");
}
