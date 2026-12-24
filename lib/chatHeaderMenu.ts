import {
  parsePinnableChatPage,
  pinLabel,
  type FavoriteTarget,
  type PinTarget,
} from "./chatFavorite";
import type { ChatRoom } from "./publicChat";

export type HeaderMenuContext = {
  inlineDm: boolean;
  openPageId?: string | null;
  room: ChatRoom;
  roomLabel: string;
};

export type HeaderMenuSurface = {
  sectionLabel: "This conversation" | "This page" | "This room";
  pinTarget: PinTarget | null;
  pinLabel: string;
  favoriteTarget: FavoriteTarget | null;
};

/**
 * #628: what the desktop header ••• menu's top section targets for Pin and Favorite.
 * Scoped to pinnable pages only (PINNABLE_CHAT_PAGES: the Gainers Table and every app with an Apps
 * row): when one is open, the section is labelled "This page" and the room's Pin/Favorite items are
 * replaced by Pin/Unpin with the page's name (favorites stay room/DM only). On any other sidebar
 * page, the menu keeps its exact room surface.
 */
export function headerMenuSurface({
  inlineDm,
  openPageId = null,
  room,
  roomLabel,
}: HeaderMenuContext): HeaderMenuSurface {
  if (inlineDm) {
    return {
      sectionLabel: "This conversation",
      pinTarget: null,
      pinLabel: roomLabel,
      favoriteTarget: null,
    };
  }
  const pinnablePage = parsePinnableChatPage(openPageId);
  if (pinnablePage) {
    const pinTarget: PinTarget = { kind: "page", page: pinnablePage };
    return {
      sectionLabel: "This page",
      pinTarget,
      pinLabel: pinLabel(pinTarget),
      favoriteTarget: null,
    };
  }
  const roomTarget: FavoriteTarget = { kind: "room", room };
  return {
    sectionLabel: "This room",
    pinTarget: roomTarget,
    pinLabel: roomLabel,
    favoriteTarget: roomTarget,
  };
}
