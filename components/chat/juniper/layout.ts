import type { ChatRoom } from "@/lib/publicChat";
export function fitRooms(widths: number[], available: number) {
  let used = 0;
  const firstHidden = widths.findIndex((width) => (used += width) > available);
  return firstHidden < 0 ? widths.length : firstHidden;
}
export function pieces(width: number, phone: boolean, conversation: boolean, gainers: boolean, live?: ChatRoom) {
  const desktop = !phone && width >= 1100;
  const rail = desktop && width >= 1360 && conversation;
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
