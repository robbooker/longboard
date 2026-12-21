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
import { CHAT_ROOMS, type ChatRoom } from "./publicChat";
import type { ChatLook } from "./chatTheme";
import type { ToastKind } from "./chatToasts";

/** One card or pane, as the helper sees it. */
export type HelperPane = {
  /** What it shows (a room's or a person's name, an app); null when it is empty. */
  label: string | null;
  /** The room, when it shows a room's chat. */
  room: ChatRoom | null;
  /** Scrolls its chat to the newest message; null when it has no chat to scroll. */
  jumpToLatest: (() => void) | null;
};

/** What the view tells the helper about itself, read fresh each time the view draws. */
export type MultiViewHelperHost = {
  /** Six calls them cards; Dual and Quad call them panes. */
  unit: "card" | "pane";
  allowedRooms: readonly ChatRoom[];
  hasMember: boolean;
  canAccessSuperstar: boolean;
  panes: readonly HelperPane[];
  /** The one the member last touched (the first, until they touch another). */
  active: number;
  /** False while a message is sending or a dialog is open; the view shows its own notice. */
  guard: () => boolean;
  /** Brings a card or pane to the front (on a phone: shows it). */
  focus: (index: number) => void;
  /** Puts a room on a card or pane. False when the view would not change it. */
  place: (index: number, room: ChatRoom) => boolean;
};

/** The browser, passed in so this file can be tested without one. */
export type MultiViewHelperBrowser = {
  path: () => string;
  go: (path: string) => void;
  isSmallScreen: () => boolean;
  chooseDualView: (on: boolean) => void;
  openPopout: (room: ChatRoom) => boolean;
  dispatch: (event: Event) => void;
  setTheme: (look: ChatLook) => void;
  setPopupAlert: (alert: ToastKind, on: boolean) => Promise<boolean>;
};

const ok = (message: string): HelperActionResult => ({ ok: true, message });
const no = (message: string): HelperActionResult => ({ ok: false, message });

export const MULTI_VIEW_BUSY = "Finish sending your message or close the open dialog first, then ask again.";
const SINGLE_CHAT_HINT = "Use the Single chat link at the top left to get there.";

function roomName(room: ChatRoom): string {
  return CHAT_ROOMS.find((known) => known.slug === room)?.label ?? room;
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

    openView: (view: ChatHelperViewId, path: string) => {
      const label = CHAT_HELPER_VIEWS.find((known) => known.id === view)?.label ?? view;
      if (browser.path() === path) return ok(`You are already in ${label}.`);
      if (!host.guard()) return no(MULTI_VIEW_BUSY);
      if (view === "single") browser.chooseDualView(false);
      else if (view === "dual") browser.chooseDualView(true);
      browser.go(path);
      return ok(`Done. Opening ${label}.`);
    },

    // The theme is one setting for the whole app on this device: every card and pane follows it.
    setTheme: browser.setTheme,
    // Pop-up alerts are saved on the account, not on a room.
    setPopupAlert: browser.setPopupAlert,

    openRoom: (room: ChatRoom) => {
      const name = roomName(room);
      const shown = host.panes.findIndex((pane) => pane.room === room);
      if (shown >= 0) {
        host.focus(shown);
        return ok(`Done. ${name} is on ${place(shown)}.`);
      }
      const empty = host.panes.findIndex((pane) => pane.label === null);
      const target = empty >= 0 ? empty : host.active;
      const before = host.panes[target]?.label ?? null;
      if (!host.place(target, room)) return no(MULTI_VIEW_BUSY);
      host.focus(target);
      return ok(
        before === null
          ? `Done. ${name} is now on ${place(target)}.`
          : `Done. ${name} is now on ${place(target)}, in place of ${before}.`,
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
      no(`The quick switcher is part of Single chat. Here, choose what each ${unit} shows at the top of that ${unit}.`),

    openPage: (page: ChatHelperPageId) => {
      const label = CHAT_HELPER_PAGES.find((known) => known.id === page)?.label ?? page;
      if (!host.guard()) return no(MULTI_VIEW_BUSY);
      // The FAQ is a page of the single chat; the calendar has an address of its own.
      browser.go(page === "faq" ? "/chat?page=faq" : "/chat/calendar");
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
