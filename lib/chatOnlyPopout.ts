// #542 The chat-only window: one room's messages and message box in a small window of its own, for
// an admin presenting a live webinar (no sidebar, no video, no other rooms). Admins only, decided on
// the server (app/chat/popout/page.tsx). Works for any room by its slug: the only room list read
// here is the app's own (parseChatRoom) and the rooms the signed-in account may open.
// Not the member pop-out of #438 (lib/chatPopout.ts), which is the whole chat in a small window.
import { bookerTitle } from "./bookerTitle";
import { parseChatRoom, type ChatRoom } from "./publicChat";

/** The page: /chat/popout?room=<slug>. */
export const CHAT_ONLY_PATH = "/chat/popout";

export function chatOnlyPopoutPath(room: string): string {
  return `${CHAT_ONLY_PATH}?${new URLSearchParams({ room }).toString()}`;
}

/** The window name: one chat-only window per room, so a second press brings the first forward. */
export function chatOnlyWindowName(room: string): string {
  return `rb-chat-only-${room.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

/** The window title: short BOOKER prefix plus the room's chat label. */
export function chatOnlyWindowTitle(roomLabel: string): string {
  return bookerTitle(`${roomLabel} chat`);
}

/** Who is asking, as the server knows them. `rooms`: the rooms this account may open. */
export type ChatOnlyViewer =
  | { state: "signed-out" }
  | { state: "unavailable" }
  | { state: "signed-in"; admin: boolean; rooms: readonly string[] };

export type ChatOnlyDecision = { show: ChatRoom } | { redirect: string };

/**
 * What /chat/popout?room=<requested> does. Only a chat admin asking for a room they can open is
 * shown the chat-only window. Everyone else is sent on, and never shown it:
 *  - signed out: the chat sign-in (which goes on to the normal room);
 *  - a member (or an account that could not be checked): the normal room, /chat?room=<slug>, which
 *    applies its own access rules;
 *  - an admin asking for a room that does not exist or that they cannot open: the normal chat.
 * A missing room, or anything that is not one slug, counts as a room that does not exist.
 */
export function chatOnlyPopoutDecision(requested: unknown, viewer: ChatOnlyViewer): ChatOnlyDecision {
  const room = typeof requested === "string" ? parseChatRoom(requested) : null;
  if (viewer.state === "signed-out") return { redirect: room ? `/chat/login?room=${room}` : "/chat/login" };
  if (viewer.state === "unavailable" || !viewer.admin)
    return { redirect: room ? `/chat?room=${room}` : "/chat" };
  if (!room || !viewer.rooms.includes(room)) return { redirect: "/chat" };
  return { show: room };
}

/** The window's size: narrow and tall, to sit beside the broadcast software. */
export const CHAT_ONLY_WINDOW = { width: 420, height: 800 } as const;

/** The windows this page opened, so pressing again only brings that room's window forward. */
const opened = new Map<string, Window>();

const showsChatOnly = (view: Window, room: string) =>
  view.location.pathname === CHAT_ONLY_PATH && new URLSearchParams(view.location.search).get("room") === room;

/**
 * Opens the room's chat-only window. Call it from the click itself, so the browser sees the
 * admin's own action.
 *  - "window": a small window of its own (or the one already open, brought forward, not reloaded);
 *  - "tab": the browser would not open a window, so the same page opened in a new tab;
 *  - "blocked": the browser opened neither (the caller then offers a plain link).
 * The new window is not left with a handle on this one (its `opener` is cleared). Asking for
 * "noopener" in window.open would do that too, but the browser then says nothing about whether the
 * window opened and cannot find it again by name.
 */
export function openChatOnlyPopout(room: string): "window" | "tab" | "blocked" {
  const name = chatOnlyWindowName(room);
  const existing = opened.get(name);
  if (existing && !existing.closed) {
    existing.focus();
    return "window";
  }
  opened.delete(name);
  const width = Math.min(CHAT_ONLY_WINDOW.width, Math.max(320, window.screen.availWidth - 32));
  const height = Math.min(CHAT_ONLY_WINDOW.height, Math.max(480, window.screen.availHeight - 48));
  const left = Math.max(0, window.screenX + window.outerWidth - width - 24);
  const top = Math.max(0, window.screenY + 36);
  let view: Window | null = null;
  let kind: "window" | "tab" = "window";
  try {
    // An empty address first: a window of this name that is already open is found, not reloaded.
    view = window.open(
      "",
      name,
      `popup=yes,width=${width},height=${height},left=${left},top=${top},menubar=no,toolbar=no,location=no,status=no,resizable=yes,scrollbars=yes`,
    );
  } catch {}
  if (!view) {
    kind = "tab";
    try {
      view = window.open("", "_blank");
    } catch {}
  }
  if (!view) return "blocked";
  let showing = false;
  try {
    showing = showsChatOnly(view, room);
  } catch {
    // Another site is in that window now: put the chat back in it.
  }
  if (!showing) view.location.replace(new URL(chatOnlyPopoutPath(room), window.location.origin).toString());
  try {
    view.opener = null;
  } catch {}
  if (kind === "window") opened.set(name, view);
  view.focus();
  return kind;
}
