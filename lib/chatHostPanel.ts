// #573 The pop-out host panel (/chat/host-panel?room=<slug>): two columns (host tools + room chat),
// no video, for chat admins running a live webinar from StreamYard or similar.
// Access is decided on the server (app/chat/host-panel/page.tsx); a non-admin is sent to the
// ordinary pop-out chat (or sign-in) and downloads none of the host panel's code.
import { bookerTitle } from "./bookerTitle";
import { parseChatRoom, type ChatRoom } from "./publicChat";
import { isStageRoom } from "./chatStageLive";
import type { ChatOnlyDecision, ChatOnlyViewer } from "./chatOnlyPopout";

/** The page: /chat/host-panel?room=<slug>. */
export const HOST_PANEL_PATH = "/chat/host-panel";

export function hostPanelPath(room: string): string {
  return `${HOST_PANEL_PATH}?${new URLSearchParams({ room }).toString()}`;
}

/** One host panel window per room, so a second press brings the first forward without reloading. */
export function hostPanelWindowName(room: string): string {
  return `rb-host-panel-${room.replace(/[^A-Za-z0-9_-]/g, "_")}`;
}

export function hostPanelWindowTitle(roomLabel: string): string {
  return bookerTitle(`${roomLabel} host panel`);
}

/** Sensible two-column default size (tools ~330px + room chat ~570px). */
export const HOST_PANEL_WINDOW = { width: 900, height: 800 } as const;

/**
 * What /chat/host-panel?room=<requested> does on the server:
 *  - signed out: chat sign-in (returning to the room);
 *  - non-admin (or account could not be checked): ordinary pop-out chat (/chat?popout=1&room=<slug>),
 *    which applies the normal room access rules;
 *  - admin asking for a room they can open that has stage/live video: show the host panel;
 *  - admin asking for a non-stage room they can open: send to /chat/popout?room=<slug>;
 *  - unknown/missing/disallowed room: /chat.
 */
export function hostPanelDecision(requested: unknown, viewer: ChatOnlyViewer): ChatOnlyDecision {
  const room = typeof requested === "string" ? parseChatRoom(requested) : null;
  if (viewer.state === "signed-out") return { redirect: room ? `/chat/login?room=${room}` : "/chat/login" };
  if (viewer.state === "unavailable" || !viewer.admin)
    return { redirect: room ? `/chat?popout=1&room=${room}` : "/chat?popout=1" };
  if (!room || !viewer.rooms.includes(room)) return { redirect: "/chat" };
  if (!isStageRoom(room)) return { redirect: `/chat/popout?room=${room}` };
  return { show: room };
}

/** Open host panel windows keyed by window name, so pressing again focuses the existing window. */
const opened = new Map<string, Window>();

const showsHostPanel = (view: Window, room: string) =>
  view.location.pathname === HOST_PANEL_PATH && new URLSearchParams(view.location.search).get("room") === room;

/**
 * Opens the room's host panel window synchronously from a user click.
 * Reuses the same window/tab/blocked mechanics as openChatOnlyPopout.
 */
export function openHostPanelPopout(room: string): "window" | "tab" | "blocked" {
  const name = hostPanelWindowName(room);
  const existing = opened.get(name);
  if (existing && !existing.closed) {
    existing.focus();
    return "window";
  }
  opened.delete(name);
  const width = Math.min(HOST_PANEL_WINDOW.width, Math.max(480, window.screen.availWidth - 32));
  const height = Math.min(HOST_PANEL_WINDOW.height, Math.max(540, window.screen.availHeight - 48));
  const left = Math.max(0, window.screenX + window.outerWidth - width - 24);
  const top = Math.max(0, window.screenY + 36);
  let view: Window | null = null;
  let kind: "window" | "tab" = "window";
  try {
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
    showing = showsHostPanel(view, room);
  } catch {
    // Another site is in that window now: replace with host panel.
  }
  if (!showing) view.location.replace(new URL(hostPanelPath(room), window.location.origin).toString());
  try {
    view.opener = null;
  } catch {}
  if (kind === "window") opened.set(name, view);
  view.focus();
  return kind;
}
