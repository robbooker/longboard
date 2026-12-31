// #502 Stage mode's live video: the few pieces every room view needs (the state, who may open the
// stage, the window event). Kept apart from lib/chatStageMode.ts so the room's first load does not
// carry the stage's stock panel code. No imports on purpose.

/**
 * #502: a room's live video, as LiveKit has it. "live": the broadcast is playing. "waiting": the
 * room has its stream address and key and nothing is being broadcast (#512: where a room rests
 * between broadcasts, for good once an admin has opened its "Live video" card). "off": the room has
 * never been set up. A member is shown the same for "waiting" and "off": nothing.
 */
export type StageState = "off" | "waiting" | "live";
export const parseStageState = (value: unknown): StageState => (value === "live" || value === "waiting" ? value : "off");

/**
 * #502: who may open the stage for a room. An admin (stageModeAllowed) always. A member only when
 * live video is set up on this server AND that room is live right now; the server checks the same
 * thing again, with the room's membership check, before it hands out a viewer token.
 */
export function stageReachable(viewer: { admin: boolean; video: boolean }, state: StageState) {
  return viewer.admin || (viewer.video && state === "live");
}

/** #502: the red LIVE button in the room header: anyone who can read the room, only while it is live. */
export function stageLiveBadge(video: boolean, state: StageState) {
  return video && state === "live";
}

/**
 * #509: a phone, held either way up (a touch screen that is narrow, or short and on its side). The
 * stage there is the viewing room: only the video, with the room's chat on a button.
 */
export const STAGE_PHONE_QUERY =
  "(pointer: coarse) and (max-width: 40rem), (pointer: coarse) and (orientation: landscape) and (max-height: 31.25rem)";

/**
 * #509: who may open the phone's viewing room. It only ever shows the real video, so there is no
 * admin preview: a member while the room is live (as on a computer), an admin once the room has
 * its stream key (#512: there the admin waits with no connection until the broadcast is live).
 */
export function stagePhoneReachable(viewer: { admin: boolean; video: boolean }, state: StageState) {
  return viewer.video && (state === "live" || (viewer.admin && state === "waiting"));
}

/** #502: window event after the broadcast starts or stops, or an admin sets up or resets a room's stream key. */
export const CHAT_STAGE_EVENT = "chat-stage-event";
/** #507: `onScreen` rides along when the signal is the host setting or clearing the stock on screen. #570: `attendees` nudges admins' watching list; #573: `hands` nudges the pop-out host panel's hands list. */
export type ChatStageEventDetail = { room: string; onScreen?: StageOnScreen; attendees?: true; hands?: true };

/**
 * #507: the stock the host put on screen for everyone watching a room's stage. `symbol` null: the
 * host cleared it. `at` is when it was set (ms): the newest one wins, so a slower, older answer can
 * never put back a stock the host has already replaced.
 */
export type StageOnScreen = { symbol: string | null; at: number };

/**
 * #507: a ticker as the host types it: 1 to 5 letters, with an optional share-class suffix of 1 or 2
 * letters after a dot or a dash ("BRK.B", "brk-b"). Upper-cased, and the dash becomes a dot, which is
 * how the Gainers Table and Polygon write a class. Anything else is null.
 */
export function parseStageTicker(value: unknown): string | null {
  if (typeof value !== "string") return null;
  const ticker = value.trim().toUpperCase().replace("-", ".");
  return /^[A-Z]{1,5}(\.[A-Z]{1,2})?$/.test(ticker) ? ticker : null;
}

/** #507: what the server or a signal says is on screen, or null when it says nothing usable. */
export function parseStageOnScreen(value: unknown): StageOnScreen | null {
  if (!value || typeof value !== "object") return null;
  const { symbol, at } = value as { symbol?: unknown; at?: unknown };
  if (typeof at !== "number" || !Number.isFinite(at) || at <= 0) return null;
  if (symbol === null) return { symbol: null, at };
  const ticker = parseStageTicker(symbol);
  return ticker && ticker === symbol ? { symbol: ticker, at } : null;
}

/** #507: the newer of what is known and what just arrived (the same age: what just arrived). */
export const newerStageOnScreen = (known: StageOnScreen | null, next: StageOnScreen | null) =>
  next && (!known || next.at >= known.at) ? next : known;

/**
 * #524: the rooms that offer live video, and the only list of them. They are the conversation rooms
 * (people talk there, replies and bell alerts work, and the room's notice can be posted and
 * rewritten) plus Booker Stock Club, where webinars are held, (#537) Webinars, the open room for all-member webinars, and (#541) Rockwell Webinar, the Rockwell team's webinar room. Not offered: Gainers (every post there
 * is read as a stock alert), What's New, and the announcement and recording rooms (post-only rooms).
 * The stage routes refuse any other room, the room menu has no "Go live" there, and no status is asked.
 * Also offered: the private Mgmt chat room ("mgmt"), for test broadcasts nobody else can see. Being on
 * this list opens nothing by itself: every stage and Studio route also checks that the caller can open
 * the room (canAccessChatRoom), and for "mgmt" that is the "mgmt-team" grant alone, never the admin
 * role. Its notices stay in the room (it has no copies), and it has no webinar schedule (see below).
 */
export const STAGE_ROOMS: readonly string[] = ["main", "shortscout", "social", "developers", "lb-review", "runner-watch", "admins", "ai-insights", "club", "public-webinar", "rockwell", "ic-chat", "ic-webinar", "bsc-inner-circle", "mgmt"];
export const isStageRoom = (room: unknown): boolean => typeof room === "string" && STAGE_ROOMS.includes(room);

/**
 * Stage rooms that never have a webinar schedule: the private Mgmt chat room. A schedule is read by
 * people who cannot open the room (the public calendar file at /calendar/<room>.ics, every admin's
 * "Go live" list and schedule page, the Helper's facts), so such a room can be gone live in but never
 * scheduled, and a schedule row naming it is ignored wherever schedules are read.
 */
export const UNSCHEDULED_STAGE_ROOMS: readonly string[] = ["mgmt"];
/** The rooms a webinar can be scheduled in: the stage rooms, except the ones above. */
export const isWebinarScheduleRoom = (room: unknown): boolean => isStageRoom(room) && !UNSCHEDULED_STAGE_ROOMS.includes(room as string);
