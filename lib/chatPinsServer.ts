import type { ChatAuthResult } from "@/lib/chatAuth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { chatAppsFor } from "@/lib/chatApps.server";
import { CHAT_UUID } from "@/lib/chatMembers";
import { chatMemberForRequest } from "@/lib/chatMemberRequest";
import { parsePinnableChatPage, pinAllowed, pinLabel, pinnedAppId, type ChatPin, type PinTarget, type SidebarPins } from "@/lib/chatFavorite";
import { parseChatRoom } from "@/lib/publicChat";

/** What a pin points at, from a request or a saved row; null for anything that cannot be pinned. */
export function parsePinTarget(value: unknown): PinTarget | null {
  if (!value || typeof value !== "object") return null;
  const target = value as Record<string, unknown>;
  if (target.kind === "room" && typeof target.room === "string") {
    const room = parseChatRoom(target.room);
    return room ? { kind: "room", room } : null;
  }
  if (target.kind === "page" && typeof target.page === "string") {
    const page = parsePinnableChatPage(target.page);
    return page ? { kind: "page", page } : null;
  }
  return target.kind === "dm" && typeof target.conversationId === "string" && CHAT_UUID.test(target.conversationId)
    ? { kind: "dm", conversationId: target.conversationId }
    : null;
}

/**
 * The database's answer as the member may see it. A pin never grants access: a saved pin for an app
 * the member cannot open now is left out (and is back if access returns). `apps` is asked for only
 * when a pinned app is in play.
 */
export async function visiblePins(data: unknown, apps: () => Promise<string[]>): Promise<ChatPin[]> {
  const rows = Array.isArray(data) ? data : [];
  const saved = rows.map(parsePinTarget);
  const open = saved.some((identity) => identity && pinnedAppId(identity)) ? await apps() : [];
  return rows.flatMap<ChatPin>((value, i) => {
    const identity = saved[i];
    if (!identity || !pinAllowed(identity, open)) return [];
    if (identity.kind === "room" || identity.kind === "page") return [{ ...identity, label: pinLabel(identity) }];
    return typeof value.label === "string" ? [{ ...identity, label: value.label }] : [];
  });
}

/**
 * The signed-in member's own pins for the first chat page, so the Pinned section is in the page as it
 * is first drawn. It used to arrive a moment later, from the browser's own read, and pushed every row
 * below it down under a member's finger. Null for anyone the route would refuse and on any failure:
 * the browser's read then decides, as before. Never rejects.
 */
export async function loadSidebarPins(auth: ChatAuthResult): Promise<SidebarPins | null> {
  try {
    if (!auth.ok) return null;
    const admin = createChatAdminClient();
    if (!admin) return null;
    // The bootstrap asks for the same member at the same moment: one lookup serves both.
    const member = await chatMemberForRequest(admin, auth.user.id);
    if (!member) return null;
    const { data, error } = await admin.rpc("chat_pins", { p_user_id: auth.user.id, p_action: "get", p_room: null, p_conversation: null });
    if (error) return null;
    return { memberId: member.id, pins: await visiblePins(data, () => chatAppsFor(auth)) };
  } catch {
    return null;
  }
}

/** How long the first chat page waits for the pins before drawing without them. */
export const SIDEBAR_PINS_WAIT_MS = 1500;

/** loadSidebarPins with a limit, as the page list has: a read that hangs must not hold the page. Never rejects. */
export function loadSidebarPinsWithin(auth: ChatAuthResult, ms = SIDEBAR_PINS_WAIT_MS, load: (auth: ChatAuthResult) => Promise<SidebarPins | null> = loadSidebarPins): Promise<SidebarPins | null> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<null>((resolve) => {
    timer = setTimeout(() => resolve(null), ms);
  });
  return Promise.race([load(auth).catch(() => null), late]).finally(() => clearTimeout(timer));
}
