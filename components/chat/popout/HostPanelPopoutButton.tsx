"use client";
// #573: admin-only button that opens a stage room's two-column host panel (lib/chatHostPanel.ts).
// Rendered only for admins in stage rooms. Imported plainly (not lazily), like ChatOnlyPopoutButton.
import { useState } from "react";
import { hostPanelPath, openHostPanelPopout } from "@/lib/chatHostPanel";
import ChatIcon from "../ChatIcon";
import styles from "./ChatOnlyPopoutButton.module.css";

const TITLE = "Pop out host panel: Watching, Hands up, Polls, Stock on screen, and room chat";

export default function HostPanelPopoutButton({
  room,
  className,
  label = "Host panel",
  icon = true,
  wideOnly = false,
}: {
  room: string;
  className?: string;
  label?: string;
  icon?: boolean;
  wideOnly?: boolean;
}) {
  const classes = [className, wideOnly && styles.wideOnly].filter(Boolean).join(" ") || undefined;
  const [blockedRoom, setBlockedRoom] = useState<string | null>(null);
  const contents = (
    <>
      {icon && <ChatIcon name="external" size={18} />}
      <span>{label}</span>
    </>
  );
  if (blockedRoom === room) {
    return (
      <a
        className={classes}
        href={hostPanelPath(room)}
        target="_blank"
        rel="noopener noreferrer"
        data-host-panel-popout={room}
        data-host-panel-blocked
        style={{ textDecoration: "none" }}
        aria-label="Open host panel in a new tab"
        title="Your browser blocked the window. Open this room's host panel in a new tab"
      >
        {contents}
      </a>
    );
  }
  return (
    <button
      type="button"
      className={classes}
      data-host-panel-popout={room}
      aria-label="Pop out host panel"
      title={TITLE}
      onClick={() => {
        if (openHostPanelPopout(room) === "blocked") setBlockedRoom(room);
      }}
    >
      {contents}
    </button>
  );
}
