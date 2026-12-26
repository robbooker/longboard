"use client";
import type { ChatRoom } from "@/lib/publicChat";
import { GOAL_GRID_ROW } from "@/lib/chatApps";
import { quickSwitcherRooms } from "@/lib/chatSidebarGroups";
import { useEffect, useState } from "react";
import QuickSwitcher, { type QuickSwitchItem } from "../QuickSwitcher";

// The DM list (owned by DirectInbox in the outer component) for the quick switcher.
type DmListRow = { id: string; name: string; unread: number };
let latestDmList: DmListRow[] = [];
export function publishDmList(rows: DmListRow[]) {
  latestDmList = rows;
  window.dispatchEvent(new CustomEvent("chat-dm-list", { detail: rows }));
}

/** The Goal Grid in the quick switcher: one item, only for whom the server said yes. */
export function quickSwitcherGoalGrid(show: boolean, go: (href: string) => void): QuickSwitchItem[] {
  if (!show) return [];
  return [{ key: `page:${GOAL_GRID_ROW.id}`, label: GOAL_GRID_ROW.label, hint: "App", onSelect: () => go(GOAL_GRID_ROW.href) }];
}

/** Ctrl/⌘K quick switcher over the rooms this member can open, their DMs and the Goal Grid (QUICK-SWITCH). */
export default function RoomQuickSwitcher({
  allowedRooms,
  showGoalGrid = false,
  roomCounts,
  onClose,
  onSelectRoom,
  onSelectDm,
}: {
  allowedRooms: ChatRoom[];
  /** The Goal Grid item (the server decided: canUseGoalGrid). */
  showGoalGrid?: boolean;
  roomCounts: Partial<Record<ChatRoom, number>> | undefined;
  onClose: () => void;
  onSelectRoom: (room: ChatRoom) => void;
  onSelectDm: (conversationId: string) => void;
}) {
  const [dmList, setDmList] = useState<DmListRow[]>(() => latestDmList);
  useEffect(() => {
    const onList = (event: Event) => setDmList((event as CustomEvent<DmListRow[]>).detail);
    window.addEventListener("chat-dm-list", onList);
    return () => window.removeEventListener("chat-dm-list", onList);
  }, []);
  return (
    <QuickSwitcher
      onClose={onClose}
      items={[
        ...quickSwitcherRooms(allowedRooms).map(
          (option): QuickSwitchItem => ({
            key: `room:${option.slug}`,
            label: option.label,
            hint: option.hint,
            unread: roomCounts?.[option.slug] ?? 0,
            onSelect: () => onSelectRoom(option.slug),
          }),
        ),
        ...dmList.map((dm): QuickSwitchItem => ({
          key: `dm:${dm.id}`,
          label: dm.name,
          hint: "Direct message",
          unread: dm.unread,
          onSelect: () => onSelectDm(dm.id),
        })),
        ...quickSwitcherGoalGrid(showGoalGrid, (href) => window.location.assign(href)),
      ]}
    />
  );
}
