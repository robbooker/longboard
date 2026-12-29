import type { ChatRoom, PublicChatMessage } from "@/lib/publicChat";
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

/** Only name someone when a loaded message identifies an online member. */
export function recentOnline(ids: Set<string>, messages: readonly PublicChatMessage[], limit: number) {
  const people = new Map<string, PublicChatMessage>();
  for (let i = messages.length - 1; i >= 0 && people.size < limit; i--) {
    const m = messages[i];
    if (m.member_id && ids.has(m.member_id) && !m.bot_slug && !m.agent && !people.has(m.member_id))
      people.set(m.member_id, m);
  }
  return [...people];
}
