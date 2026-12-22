import type { ChatRoom } from "./publicChat";
import { CHAT_ROOMS } from "./publicChat";
import type { DirectConversation } from "./chatDirectMessages";
import { chatAppsIn, type ChatAppId } from "./chatApps";
export type QuadChoice = {
  key: string;
  label: string;
  room?: ChatRoom;
  /** #406: an app from the sidebar's Apps section (the Reader), keyed "app:<id>". */
  app?: ChatAppId;
  conversationId?: string;
  otherId?: string;
  /** #506: just this room's live video (the webinar), keyed "video:<room>". No chat. */
  video?: ChatRoom;
  /** #660: the member's whole Direct messages list, keyed "dms". More than one pane may show it. */
  dms?: true;
};
/** #660: the Direct messages list on a pane or card. */
export const DMS_QUAD_KEY = "dms";
export const DMS_CARD_LABEL = "Direct messages";
/**
 * A conversation the Direct messages card lists and can open: not blocked, gone or declined. The
 * room summaries thread is one of them (it carries unread of its own, counted by the Unread DMs button).
 */
export const dmOpensInCard = (c: DirectConversation) => !c.unavailable && !c.blockedByMe && c.status !== "declined";
/** A conversation a pane or card of its own can show: those, without the summaries thread. */
export const dmOpensInPane = (c: DirectConversation) => !c.system && dmOpensInCard(c);
/** #506: the name of a room's live video choice, in the pickers and on the card. */
export const liveVideoLabel = (roomLabel: string) => `${roomLabel} live video`;
export function quadChoices(
  rooms: ChatRoom[],
  conversations: DirectConversation[],
  apps: readonly string[] = [],
  /** #506: live video is set up on the server: each room the member can read also offers its video. */
  liveVideo = false,
  /** #660: the member can use direct messages, so a pane may show the whole DM list. */
  dms = false,
): QuadChoice[] {
  return [
    ...CHAT_ROOMS.filter((r) => rooms.includes(r.slug)).map((r) => ({
      key: `room:${r.slug}`,
      label: r.label,
      room: r.slug,
    })),
    ...(dms ? [{ key: DMS_QUAD_KEY, label: DMS_CARD_LABEL, dms: true as const }] : []),
    ...conversations
      .filter(dmOpensInPane)
      .map((c) => ({ key: `dm:${c.id}`, label: c.otherName, conversationId: c.id, otherId: c.otherId })),
    ...chatAppsIn(apps).map((app) => ({ key: `app:${app.id}`, label: app.label, app: app.id })),
    ...(liveVideo ? CHAT_ROOMS.filter((r) => rooms.includes(r.slug)) : []).map((r) => ({
      key: `video:${r.slug}`,
      label: liveVideoLabel(r.label),
      video: r.slug,
    })),
  ];
}
/** #492: Dual view uses the same layout with two panes. #660: only the Direct messages list may repeat. */
export function validateQuadLayout(value: unknown, choices: QuadChoice[], panes = 4): string[] {
  const allowed = new Set(choices.map((c) => c.key)),
    seen = new Set<string>();
  return Array.from({ length: panes }, (_, i) => {
    const key = Array.isArray(value) ? value[i] : null;
    if (typeof key !== "string" || !allowed.has(key) || seen.has(key)) return "";
    if (key !== DMS_QUAD_KEY) seen.add(key);
    return key;
  });
}
