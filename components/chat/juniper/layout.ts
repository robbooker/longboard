import type { ChatRoom } from "@/lib/publicChat";
export function pieces(width: number, phone: boolean, conversation: boolean, gainers: boolean, live?: ChatRoom, navWidth = 240) {
  const desktop = !phone && width >= 1100;
  // Two chat gutters and the outer rail gutter match PublicChat.module.css.
  const gutter = Math.min(46, width * 0.028);
  const rail = desktop && conversation && width - navWidth - 3 * gutter - 420 >= 640;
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

export function showJuniper(theme: string, pane: boolean, popout: boolean, stage: boolean) {
  return theme === "juniper" && !pane && !popout && !stage;
}
export function studioLink(host: boolean, rooms: readonly ChatRoom[] | undefined, allowed: readonly ChatRoom[]) {
  return host ? rooms?.find((room) => allowed.includes(room)) : undefined;
}
