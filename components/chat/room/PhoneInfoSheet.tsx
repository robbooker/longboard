"use client";
import type { ChatMember } from "@/lib/chatDirectMessages";
import { parsePinnableChatPage, pinLabel } from "@/lib/chatFavorite";
import type { RoomMessagePin } from "@/lib/chatRoomMessagePins";
import type { ChatRoom } from "@/lib/publicChat";
import { useEffect, useRef, type Dispatch, type SetStateAction } from "react";
import ChatFavorite from "../ChatFavorite";
import ChatIcon from "../ChatIcon";
import ChatPins from "../ChatPins";
import RoomMemberList from "../RoomMemberList";
import RoomMessagePins, { type MessagePinControls } from "../RoomMessagePins";
import RoomNotifyChoice from "../RoomNotifyChoice";
import styles from "../PublicChat.module.css";

export type PhoneInfoSheetProps = {
  /** A phone gets a bottom sheet; a computer the same contents in a side panel (SIDEBAR-REST). */
  phone: boolean;
  /** true: conversation info; "settings": DM settings for all conversations; false: room info. */
  dm: boolean | "settings";
  title: string;
  subtitle: string;
  member: ChatMember | null;
  room: ChatRoom;
  roomLabel: string;
  openPageId?: string | null;
  pins: RoomMessagePin[];
  pinControls: MessagePinControls;
  pinError: string;
  onlineIds: Set<string>;
  presenceReady: boolean;
  isOwner: boolean;
  /** #410: a chat admin, who can remove members' pictures from the Member List. */
  isAdmin?: boolean;
  adminOpen: boolean;
  setAdminOpen: Dispatch<SetStateAction<boolean>>;
  onClose: () => void;
  onOpenPin: (pin: RoomMessagePin) => void;
  onSelectMember: (target: { id: string; name: string }) => void;
  onSearch: () => void;
  onLatest: () => void;
  /** #477: the newest message is on screen, so Latest messages is grayed out and does nothing. */
  latestShown?: boolean;
  setDmSettingsHost: Dispatch<SetStateAction<HTMLDivElement | null>>;
  setDmGlobalHost: Dispatch<SetStateAction<HTMLDivElement | null>>;
};

/** UI-PHONE-NAV: a conversation's one info sheet, with what used to sit in its header. On a
 * computer it opens from the header's info button and holds what used to sit in the sidebar. */
export default function PhoneInfoSheet({
  phone,
  dm,
  title,
  subtitle,
  member,
  room,
  roomLabel,
  openPageId = null,
  pins,
  pinControls,
  pinError,
  onlineIds,
  presenceReady,
  isOwner,
  isAdmin = false,
  adminOpen,
  setAdminOpen,
  onClose,
  onOpenPin,
  onSelectMember,
  onSearch,
  onLatest,
  latestShown = false,
  setDmSettingsHost,
  setDmGlobalHost,
}: PhoneInfoSheetProps) {
  const sheet = useRef<HTMLElement>(null);
  useEffect(() => {
    sheet.current?.querySelector<HTMLElement>("button:not(:disabled)")?.focus({ preventScroll: true });
  }, []);
  const pinnablePage = !dm ? parsePinnableChatPage(openPageId) : null;
  const label = dm === "settings" ? "DM settings" : dm ? "Conversation info" : "Room info";
  return (
    <>
      <div className={styles.phoneScrim} aria-hidden="true" onClick={onClose} />
      <section
        ref={sheet}
        className={styles.phoneSheet}
        data-desktop={!phone || undefined}
        role="dialog"
        aria-modal="true"
        aria-label={label}
        onKeyDown={(event) => {
          // The member list is its own dialog; its Escape closes only that.
          if (event.key !== "Escape" || (event.target as Element).closest("dialog")) return;
          event.preventDefault();
          onClose();
        }}
      >
        <div className={styles.phoneSheetGrab} aria-hidden="true" />
        <header className={styles.phoneSheetHead}>
          <h2>{title}</h2>
          <p>{subtitle}</p>
          <button
            type="button"
            className={styles.phoneSheetClose}
            aria-label={`Close ${label.toLowerCase()}`}
            onClick={onClose}
          >
            <ChatIcon name="close" />
          </button>
        </header>
        {dm === "settings" ? (
          // Sounds and message requests for every DM render here (SIDEBAR-REST).
          <div ref={setDmGlobalHost} className={styles.phoneSheetDm} />
        ) : dm ? (
          <>
            <div className={styles.phoneSheetActions}>
              <button
                type="button"
                aria-disabled={latestShown || undefined}
                data-at-latest={latestShown || undefined}
                title={latestShown ? "You're at the latest message" : undefined}
                onClick={() => {
                  if (latestShown) return;
                  onClose();
                  onLatest();
                }}
              >
                <span aria-hidden="true">↓</span> Latest messages
              </button>
            </div>
            {/* The open DM's settings (favorite, pin, sound or mute, block, report) render here. */}
            <div ref={setDmSettingsHost} className={styles.phoneSheetDm} />
            <section className={styles.phoneSheetSection} aria-label="All direct messages">
              <h3>All direct messages</h3>
              <div ref={setDmGlobalHost} className={styles.phoneSheetDm} data-flush="true" />
            </section>
          </>
        ) : (
          <>
            {member && (
              <div className={styles.phoneSheetActions}>
                {!pinnablePage && (
                  <ChatFavorite
                    key={`favorite:${member.id}:${room}`}
                    memberId={member.id}
                    target={{ kind: "room", room }}
                    label={roomLabel}
                  />
                )}
                <ChatPins
                  key={`pin:${member.id}:${pinnablePage ? `page:${pinnablePage}` : room}`}
                  memberId={member.id}
                  target={pinnablePage ? { kind: "page", page: pinnablePage } : { kind: "room", room }}
                  label={pinnablePage ? pinLabel({ kind: "page", page: pinnablePage }) : roomLabel}
                />
                <button
                  type="button"
                  onClick={() => {
                    onClose();
                    onSearch();
                  }}
                >
                  <ChatIcon name="search" /> Search in {roomLabel}
                </button>
                {isOwner && (
                  <button
                    type="button"
                    aria-expanded={adminOpen}
                    aria-controls="longboard-chat-admin-panel"
                    onClick={() => {
                      setAdminOpen((open) => !open);
                      onClose();
                    }}
                  >
                    <ChatIcon name="shield" /> Admin controls
                  </button>
                )}
              </div>
            )}
            {member && <RoomNotifyChoice room={room} variant="sheet" />}
            <section className={styles.phoneSheetSection} aria-label="Pinned">
              <h3>Pinned</h3>
              {pins.length || pinError ? (
                <RoomMessagePins
                  pins={pins}
                  controls={pinControls}
                  error={pinError}
                  onOpen={(pin) => {
                    onClose();
                    onOpenPin(pin);
                  }}
                />
              ) : (
                <p>Nothing pinned yet. Pin a message from its ••• menu.</p>
              )}
            </section>
            {member && (
              <section className={styles.phoneSheetSection} aria-label="Members">
                <h3>Members</h3>
                <p>{presenceReady ? `${onlineIds.size} online now` : "Checking who’s online…"}</p>
                <RoomMemberList
                  key={`${member.id}:${room}`}
                  room={room}
                  roomLabel={roomLabel}
                  memberId={member.id}
                  onlineIds={onlineIds}
                  presenceReady={presenceReady}
                  canRemovePictures={isAdmin}
                  onSelect={(target) => {
                    onClose();
                    onSelectMember(target);
                  }}
                />
              </section>
            )}
          </>
        )}
      </section>
    </>
  );
}
