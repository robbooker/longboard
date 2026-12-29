"use client";
import { useEffect, useRef, useSyncExternalStore } from "react";
import type { ChatRoom } from "@/lib/publicChat";
import { roomBadgeCounts } from "@/lib/chatRoomNotify";
import { readUnreadDms, subscribeUnreadDms } from "@/lib/chatUnreadDms";
import { sidebarGroupsFor, SIDEBAR_TOP_ROOM } from "@/lib/chatSidebarGroups";
import { orderSidebarSections } from "@/lib/chatSidebarOrder";
import { useSidebarOrder } from "../SidebarFold";
import { useSharedChatActivity } from "../ChatActivityContext";
import { studioLink } from "../juniper/layout";
import ChatIcon from "../ChatIcon";
import { destination, menuShape, supportsMenu } from "./menu";
import s from "./MultiNav.module.css";

function subscribe(update: () => void) {
  window.addEventListener("resize", update);
  return () => window.removeEventListener("resize", update);
}
const inactive = () => () => {};
export function useMenuShape(theme: string, view: Parameters<typeof menuShape>[1]) {
  return useSyncExternalStore(supportsMenu(theme) ? subscribe : inactive,
    () => menuShape(theme, view, window.innerWidth), () => null);
}

type Props = {
  shape: NonNullable<ReturnType<typeof menuShape>>;
  rooms: ChatRoom[];
  memberId?: string;
  isAdmin?: boolean;
  gainers: boolean;
  studioHost?: boolean;
  studioMemberRooms?: readonly ChatRoom[];
  live: ReadonlySet<ChatRoom>;
  shown: (string | undefined)[];
  active: number;
  place: (index: number, room: ChatRoom | "gainers-table") => boolean;
  focus: (index: number) => void;
  dms?: () => void;
  guard: () => boolean;
};

export default function MultiNav(p: Props) {
  const order = useSidebarOrder(p.memberId);
  const counts = roomBadgeCounts(useSharedChatActivity().data);
  const unread = useSyncExternalStore(subscribeUnreadDms, readUnreadDms, () => 0);
  const trigger = useRef<HTMLButtonElement>(null);
  const list = useRef<HTMLDivElement>(null);
  const narrow = p.shape === "narrow";
  const studio = studioLink(!!p.studioHost, p.studioMemberRooms, p.rooms);
  const groups = sidebarGroupsFor(p.rooms, { isAdmin: p.isAdmin });
  const close = () => {
    if (list.current?.matches(":popover-open")) list.current.hidePopover();
  };
  useEffect(() => {
    const panel = list.current;
    if (!panel || !narrow) return;
    const toggle = () => {
      if (panel.matches(":popover-open")) panel.querySelector("button")?.focus();
    };
    panel.addEventListener("toggle", toggle);
    return () => panel.removeEventListener("toggle", toggle);
  }, [narrow]);

  function pick(key: ChatRoom | "gainers-table") {
    close();
    const { index, place } = destination(p.shown, p.active, key);
    if (!place || p.place(index, key)) p.focus(index);
    else trigger.current?.focus();
  }
  function room(slug: ChatRoom, label: string, full?: string) {
    const count = counts[slug] ?? 0;
    const target = destination(p.shown, p.active, slug);
    return (
      <button key={slug} data-menu-room={slug} data-unread={count || undefined}
        aria-current={p.shown[p.active] === slug || undefined}
        data-shown={!target.place || undefined} onClick={() => pick(slug)}>
        <span>{label}{full && <span className={s.srOnly}> ({full})</span>}</span>
        {p.live.has(slug) && <strong>On air</strong>}
        {!!count && <b aria-label={count + " unread"}>{count}</b>}
        {!target.place && <small aria-label={"Pane " + (target.index + 1)}>{target.index + 1}</small>}
      </button>
    );
  }
  const links = (compact: boolean) => <>
    {p.gainers && <button aria-label="Gainers Table" onClick={() => pick("gainers-table")}>
      <ChatIcon name="grid" />{compact ? "Gainers" : "Gainers Table"}
    </button>}
    {p.dms && <button aria-label={"Direct messages, " + unread + " unread"} onClick={() => { close(); p.dms?.(); }}>
      <ChatIcon name="mail" />{compact ? "DMs" : "Direct messages"}{!!unread && <b>{unread}</b>}
    </button>}
    {studio && <a href={"/chat/studio?room=" + studio} onClick={e => { close(); if (!p.guard()) e.preventDefault(); }}>
      <ChatIcon name="video" />{compact ? "Studio" : "The Studio"}
    </a>}
  </>;
  const instruction = "Open in pane " + (p.active + 1);
  return (
    <nav className={s.menu} aria-label={"Rooms. " + instruction} data-multi-nav={p.shape}>
      {narrow && <div className={s.strip}>
        <button ref={trigger} popoverTarget="multi-room-list"><ChatIcon name="columns" />Rooms</button>
        {links(true)}
      </div>}
      <div key={p.shape} className={s.list} ref={list} id="multi-room-list" popover={narrow ? "auto" : undefined}>
        <h2>{instruction}</h2>
        {orderSidebarSections(order.saved).map(id => {
          if (id === "top" && p.rooms.includes(SIDEBAR_TOP_ROOM)) return room(SIDEBAR_TOP_ROOM, "What's New?");
          const group = groups.find(g => g.fold === id);
          const rows = group?.rows.filter(r => !r.locked && p.rooms.includes(r.slug));
          return group && rows?.length ? <div key={id}>
            <h3>{group.label}</h3>
            {rows.map(r => room(r.slug, r.short ?? r.label, r.short ? r.label : undefined))}
          </div> : null;
        })}
        {links(false)}
      </div>
    </nav>
  );
}
