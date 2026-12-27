// Booker Bot (the "?" helper) in the Dual, Quad and Six views. The single chat has one room on
// screen, so "the current room" is plain there. These views show several at once, so every action
// that works on one room either names the card (Six) or pane (Dual, Quad) it acted on, or says why
// it did not act. Nothing here ever acts on a room without saying which.
import {
  CHAT_HELPER_PAGES,
  CHAT_HELPER_VIEWS,
  type ChatHelperPageId,
  type ChatHelperSettingsPanel,
  type ChatHelperViewId,
  type HelperActionContext,
  type HelperActionResult,
} from "./chatHelperActions";
import { GOAL_GRID_ROW } from "./chatApps";
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import type { ChatTextSize } from "./chatTextSize";
import type { ChatLook } from "./chatTheme";
import type { ToastKind } from "./chatToastsSwitches";

/** One card or pane, as the helper sees it. */
export type HelperPane = {
  /** What it shows (a room's or a person's name, an app); null when it is empty. */
  label: string | null;
  /** The room, when it shows a room's chat. */
  room: ChatRoom | null;
  /** Scrolls its chat to the newest message; null when it has no chat to scroll. */
  jumpToLatest: (() => void) | null;
  /**
   * Card stacks: each card or pane holds a stack of cards and shows one. These are the rooms further
   * back in its stack (not the one on screen).
   */
  stacked?: readonly ChatRoom[];
  /** Card stacks: its stack holds as many cards as it may, so a new room takes the place of one of them. */
  full?: boolean;
  /**
   * Card stacks, a full stack only: the card a new room would take the place of. That is the one
   * showing, or, while the stack's "full" page is showing (no card, so `label` is null), its last card.
   */
  replaces?: string | null;
};

/** What the view tells the helper about itself, read fresh each time the view draws. */
export type MultiViewHelperHost = {
  /** Six calls them cards; Dual and Quad call them panes. */
  unit: "card" | "pane";
  view: "dual" | "quad" | "six";
  /** The member's rooms: known, still being read, or the read failed. */
  rooms: "ready" | "loading" | "failed";
  allowedRooms: readonly ChatRoom[];
  hasMember: boolean;
  canAccessSuperstar: boolean;
  panes: readonly HelperPane[];
  /** The one the member last clicked, tapped or typed in (the first, until then). Scrolling does not count. */
  active: number;
  /** False while a message is sending or a dialog is open; the view shows its own notice. */
  guard: () => boolean;
  /** Brings a card or pane to the front (on a phone: shows it). */
  focus: (index: number) => void;
  /**
   * Puts a room on a card or pane: the room's card is shown if the stack there has it, else it is
   * added to the stack, else (a full stack) it takes the place of the card showing. False when the
   * view would not change it.
   */
  place: (index: number, room: ChatRoom) => boolean;
};

/** The browser, passed in so this file can be tested without one. */
export type MultiViewHelperBrowser = {
  go: (path: string) => void;
  isSmallScreen: () => boolean;
  chooseDualView: (on: boolean) => void;
  openPopout: (room: ChatRoom) => boolean;
  dispatch: (event: Event) => void;
  setTheme: (look: ChatLook) => void;
  /** The text size on screen now; "bigger" and "smaller" step from it. */
  getTextSize: () => ChatTextSize;
  setTextSize: (size: ChatTextSize) => void;
  setPopupAlert: (alert: ToastKind, on: boolean) => Promise<boolean>;
};

const ok = (message: string): HelperActionResult => ({ ok: true, message });
const no = (message: string): HelperActionResult => ({ ok: false, message });

export const MULTI_VIEW_BUSY = "Finish sending your message or close the open dialog first, then ask again.";
const SINGLE_CHAT_HINT = "Use the Single chat link at the top left to get there.";

function roomName(room: ChatRoom): string {
  return CHAT_ROOMS.find((known) => known.slug === room)?.label ?? room;
}

export const MULTI_VIEW_ROOMS_LOADING = "Your room list is still loading. Try again in a moment.";
export const MULTI_VIEW_ROOMS_FAILED = "Your room list could not be loaded. Try again in a moment.";

/**
 * Where a room would go: the card already showing it; else the one that has it further back in its
 * stack; else an empty one; else the one last touched, where it is added to the stack (or, when
 * that stack is full, takes the place of the card showing).
 */
function roomTarget(host: MultiViewHelperHost, room: ChatRoom): { index: number; how: "shown" | "stacked" | "empty" | "add" | "replace"; before: string | null } {
  const shown = host.panes.findIndex((pane) => pane.room === room);
  if (shown >= 0) return { index: shown, how: "shown", before: null };
  const has = (index: number) => !!host.panes[index]?.stacked?.includes(room);
  const stacked = has(host.active) ? host.active : host.panes.findIndex((_, index) => has(index));
  if (stacked >= 0) return { index: stacked, how: "stacked", before: null };
  // A full stack showing its "full" page has no card on screen, but it is not an empty one.
  const empty = host.panes.findIndex((pane) => pane.label === null && !pane.full);
  if (empty >= 0) return { index: empty, how: "empty", before: null };
  const pane = host.panes[host.active];
  if (pane?.full) return { index: host.active, how: "replace", before: pane.replaces ?? pane.label ?? null };
  return { index: host.active, how: "add", before: pane?.label ?? null };
}

export function multiViewHelperContext(host: MultiViewHelperHost, browser: MultiViewHelperBrowser): HelperActionContext {
  const { unit } = host;
  const place = (index: number) => `${unit} ${index + 1}`;
  const pickFirst = `Click the ${unit} you mean, then ask again.`;

  return {
    allowedRooms: host.allowedRooms,
    // These pages are whole windows, not pop-outs, so the helper may switch views and pop a room out.
    isPopout: false,
    isSmallScreen: browser.isSmallScreen,
    hasAccount: true,
    hasMember: host.hasMember,
    showFaq: host.hasMember && host.allowedRooms.includes("social"),
    canAccessSuperstar: host.canAccessSuperstar,
    currentView: host.view,
    roomsNotReady: host.rooms === "ready" ? undefined : host.rooms === "failed" ? MULTI_VIEW_ROOMS_FAILED : MULTI_VIEW_ROOMS_LOADING,

    // Which card a room would join, or what it would replace there (a full stack), is said in the
    // offer itself, before the member agrees. The offer is
    // worked out the same way as the action, so it follows the card the member touches meanwhile.
    describeAction: (actionId, params) => {
      if (actionId !== "open_room" || host.rooms !== "ready") return null;
      const room = (params as { room?: ChatRoom } | null)?.room;
      if (!room || !host.allowedRooms.includes(room)) return null;
      const target = roomTarget(host, room);
      if (target.before === null) return null;
      if (target.how === "add") return `Open ${roomName(room)} as a new card on ${place(target.index)}`;
      if (target.how !== "replace") return null;
      return `Open ${roomName(room)} on ${place(target.index)}, in place of ${target.before}`;
    },

    openView: (view: ChatHelperViewId, path: string) => {
      const label = CHAT_HELPER_VIEWS.find((known) => known.id === view)?.label ?? view;
      if (!host.guard()) return no(MULTI_VIEW_BUSY);
      if (view === "single") browser.chooseDualView(false);
      else if (view === "dual") browser.chooseDualView(true);
      browser.go(path);
      return ok(`Done. Opening ${label}.`);
    },

    // The theme is one setting for the whole app on this device: every card and pane follows it.
    setTheme: browser.setTheme,
    // So is the text size.
    getTextSize: browser.getTextSize,
    setTextSize: browser.setTextSize,
    // Pop-up alerts are saved on the account, not on a room.
    setPopupAlert: browser.setPopupAlert,

    openRoom: (room: ChatRoom) => {
      const name = roomName(room);
      const { index, how, before } = roomTarget(host, room);
      if (how === "shown") {
        host.focus(index);
        return ok(`Done. ${name} is on ${place(index)}.`);
      }
      if (!host.place(index, room)) return no(MULTI_VIEW_BUSY);
      host.focus(index);
      if (how === "add" && before !== null)
        return ok(`Done. ${name} is now on ${place(index)}. ${before} is still there: swipe the top of the ${unit}, or use its arrows, to go back to it.`);
      return ok(
        how !== "replace" || before === null
          ? `Done. ${name} is now on ${place(index)}.`
          : `Done. ${name} is now on ${place(index)}, in place of ${before}.`,
      );
    },

    openSettings: (panel: ChatHelperSettingsPanel) => {
      if (panel === "dm") return no(`DM settings are part of Single chat. ${SINGLE_CHAT_HINT}`);
      if (panel === "profile") browser.dispatch(new Event("chat-open-profile-settings"));
      else if (panel === "themes") browser.dispatch(new CustomEvent("chat-open-profile-settings", { detail: "look" }));
      else if (panel === "location") browser.dispatch(new CustomEvent("chat-open-profile-settings", { detail: "location" }));
      else if (panel === "notifications") browser.dispatch(new Event("chat-open-push-settings"));
      else if (panel === "install") browser.dispatch(new Event("chat-open-install-guide"));
      else return false;
      return true;
    },

    openSearch: () => no(`Search is part of Single chat. ${SINGLE_CHAT_HINT}`),

    openPopout: () => {
      const pane = host.panes[host.active];
      if (!pane?.room) {
        return no(`Pop-out here works on a room. ${pickFirst}`);
      }
      if (!browser.openPopout(pane.room)) {
        return no("Your browser blocked the pop-out window. Allow popups and try again.");
      }
      return ok(`Done. Opened ${roomName(pane.room)} (${place(host.active)}) in a pop-out window.`);
    },

    openQuickSwitcher: () =>
      no(
        `The quick switcher is part of Single chat. Here, choose what each ${unit} shows at the top of that ${unit}. Each ${unit} can hold several cards: swipe its top bar, or use the arrows under it, to move between them, and go one past the last to add a card.`,
      ),

    openPage: (page: ChatHelperPageId) => {
      const label = CHAT_HELPER_PAGES.find((known) => known.id === page)?.label ?? page;
      if (!host.guard()) return no(MULTI_VIEW_BUSY);
      // The FAQ is a page of the single chat; the calendar and the Goal Grid have addresses of their
      // own (the Goal Grid page asks its own rule, so an account without it lands back in the chat).
      browser.go(page === "faq" ? "/chat?page=faq" : page === "goal-grid" ? GOAL_GRID_ROW.href : "/chat/calendar");
      return ok(page === "faq" ? `Done. Opening the ${label} in Single chat.` : `Done. Opening the ${label}.`);
    },

    jumpToLatest: () => {
      const pane = host.panes[host.active];
      if (!pane?.jumpToLatest || pane.label === null) {
        return no(`There is no chat on ${place(host.active)} to jump in. ${pickFirst}`);
      }
      pane.jumpToLatest();
      return ok(`Done. Jumped to the latest messages in ${pane.label} (${place(host.active)}).`);
    },
  };
}
