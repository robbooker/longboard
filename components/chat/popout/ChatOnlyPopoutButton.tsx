"use client";
// #542: the admin's control that opens a room's chat-only window (lib/chatOnlyPopout.ts). Rendered
// only for chat admins (the room header and the stage's top bar decide that from the server's
// answer); the page it opens checks again on the server. It takes its look from the bar it sits in.
import { useState } from "react";
import ChatIcon from "../ChatIcon";
import { chatOnlyPopoutPath, openChatOnlyPopout } from "@/lib/chatOnlyPopout";
import styles from "./ChatOnlyPopoutButton.module.css";

const TITLE = "Pop out chat only: this room's messages and message box in a small window";

export default function ChatOnlyPopoutButton({
  room,
  className,
  label = "Chat only",
  icon = true,
  wideOnly = false,
}: {
  room: string;
  className?: string;
  label?: string;
  /** The arrow before the label (a bar of text-only buttons leaves it out). */
  icon?: boolean;
  /** Shown only where the bar has room for one more control (the room header on a wide window). */
  wideOnly?: boolean;
}) {
  const classes = [className, wideOnly && styles.wideOnly].filter(Boolean).join(" ") || undefined;
  // The room whose window the browser refused to open (as a window and as a tab).
  const [blockedRoom, setBlockedRoom] = useState<string | null>(null);
  const contents = (
    <>
      {icon && <ChatIcon name="external" size={18} />}
      <span>{label}</span>
    </>
  );
  // The browser opened nothing from script: a plain link, which a browser always follows.
  if (blockedRoom === room)
    return (
      <a
        className={classes}
        href={chatOnlyPopoutPath(room)}
        target="_blank"
        rel="noopener noreferrer"
        data-chat-only-popout={room}
        data-chat-only-blocked
        style={{ textDecoration: "none" }}
        aria-label="Open chat only in a new tab"
        title="Your browser blocked the window. Open this room's chat by itself in a new tab"
      >
        {contents}
      </a>
    );
  return (
    <button
      type="button"
      className={classes}
      data-chat-only-popout={room}
      aria-label="Pop out chat only"
      title={TITLE}
      onClick={() => {
        if (openChatOnlyPopout(room) === "blocked") setBlockedRoom(room);
      }}
    >
      {contents}
    </button>
  );
}
