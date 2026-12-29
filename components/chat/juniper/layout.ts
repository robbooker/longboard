import type { ChatRoom } from "@/lib/publicChat";
export function pieces(width: number, phone: boolean, conversation: boolean, gainers: boolean, live?: ChatRoom, navWidth = 240, theme?: string) {
  const desktop = !phone && width >= 1100;
  // Two chat gutters and the outer rail gutter match PublicChat.module.css.
  const gutter = theme === "rowan" ? 8 : theme === "alder" ? 16 : Math.min(46, width * 0.028);
  const railWidth = theme === "rowan" ? 300 : theme === "alder" ? 320 : 420;
  const rail = desktop && conversation && width - navWidth - 3 * gutter - railWidth >= 640;
  return { desktop, table: rail && gainers, studio: rail && !!live, phoneWatch: phone && conversation && !!live };
}
export function liveRoom(
  allowed: readonly ChatRoom[],
  current: ChatRoom,
  here: boolean,
  elsewhere: (room: ChatRoom) => boolean,
) {
  return here && allowed.includes(current) ? current : allowed.find(elsewhere);
}

export function chatLayoutOf(theme: string) {
  return theme === "juniper" || theme === "rowan" || theme === "alder" ? theme : null;
}

export function showChatLayout(theme: string, pane: boolean, popout: boolean, stage: boolean) {
  return !!chatLayoutOf(theme) && !pane && !popout && !stage;
}
export function studioLink(host: boolean, rooms: readonly ChatRoom[] | undefined, allowed: readonly ChatRoom[]) {
  return host ? rooms?.find((room) => allowed.includes(room)) : undefined;
}
