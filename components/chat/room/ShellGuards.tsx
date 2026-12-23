"use client";
// Crash containment for the chat's frame (#659): the room list and the top bar each sit in their
// own PanelErrorBoundary, so a failure in one leaves the messages and the composer working.
// Nothing here uses the code it stands in for: the room links are plain addresses built from the
// room names, and following one loads the page afresh.
import type { ReactNode, RefObject } from "react";
import { CHAT_ROOMS, type ChatRoom } from "@/lib/publicChat";
import PanelErrorBoundary from "../PanelErrorBoundary";
import styles from "../PublicChat.module.css";

export type RoomNavGuardProps = {
  children: ReactNode;
  navRef: RefObject<HTMLElement | null>;
  room: ChatRoom;
  allowedRooms: readonly ChatRoom[];
  popout: boolean;
  /** As the room list itself: out of reach while a sheet or (on a small screen) the room covers it. */
  inert: boolean;
  /** The DM list keeps its place under the links (it has its own boundary). */
  setDmSidebarHost: (node: HTMLDivElement | null) => void;
  /** Closes the list where it lies over the chat (a narrow window), as its own "Back to chat" does. */
  onClose: () => void;
  /** The list is open over the chat in a narrow window (not a phone): Escape closes it too. */
  overlayOpen: boolean;
};

/** The room list. Its fallback: Try again, Reload the page, and a bare link to each room. */
export function RoomNavGuard({ children, navRef, room, allowedRooms, popout, inert, setDmSidebarHost, onClose, overlayOpen }: RoomNavGuardProps) {
  return (
    <PanelErrorBoundary
      name="Room list"
      label="The room list"
      variant="inline"
      offerReload
      resetKey={room}
      fallbackFrame={(fallback) => (
        <nav ref={navRef} id="chat-room-navigation" className={styles.roomTabs} aria-label="Chat rooms" inert={inert} data-room-list-fallback
          onKeyDown={(event) => {
            if (!overlayOpen || event.key !== "Escape") return;
            event.preventDefault();
            onClose();
          }}
        >
          {/* Shown by the same rules as the real list's button: a narrow window only, never a phone. */}
          <button type="button" className={styles.mobileNavBack} onClick={onClose}>
            Back to chat →
          </button>
          {fallback}
          {CHAT_ROOMS.filter((known) => allowedRooms.includes(known.slug)).map((known) => (
            // A plain link on purpose: it loads the page afresh, which also clears the failure.
            <a key={known.slug} href={`/chat?room=${known.slug}${popout ? "&popout=1" : ""}`} aria-current={known.slug === room ? "page" : undefined}>
              {known.label}
            </a>
          ))}
          <div ref={setDmSidebarHost} className={styles.dmSidebarHost} />
        </nav>
      )}
    >
      {children}
    </PanelErrorBoundary>
  );
}

export type ChatHeaderGuardProps = {
  children: ReactNode;
  room: ChatRoom;
  /** On a phone or a narrow window the top bar is the way back to the room list: keep one. */
  onShowRooms?: () => void;
};

/** The top bar (title, bell, search, menu). Its fallback: Try again, Reload the page, All chats. */
export function ChatHeaderGuard({ children, room, onShowRooms }: ChatHeaderGuardProps) {
  return (
    <PanelErrorBoundary
      name="Chat header"
      label="The top bar"
      variant="inline"
      offerReload
      resetKey={room}
      fallbackActions={
        onShowRooms ? (
          <button type="button" onClick={onShowRooms} data-panel-error-rooms>
            All chats
          </button>
        ) : null
      }
      fallbackFrame={(fallback) => (
        <header className={styles.header} data-header-fallback>
          {fallback}
        </header>
      )}
    >
      {children}
    </PanelErrorBoundary>
  );
}
