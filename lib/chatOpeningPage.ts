import { aroundNewerRows, ROOM_PAGE } from "./chatRoomPages";

type PageRow = { id: string; removed?: boolean | null; unread_seq?: number | null };
/**
 * Whether a room's newest page already holds the message the room opens at (the first unread
 * one, or the conversation holding it). Then no page "around" that message is read: the room
 * opens on the page it has. One rule for the server's first page (lib/chatBootstrap.ts) and for a
 * room switch in the browser (components/chat/PublicChat.tsx), so the two can never differ.
 *
 * `page` is one answer of the newest-page read (/api/chat/history with no window), as the server
 * sent it; null when no such answer is held. A removed row is only deletion evidence, never a
 * message to open at.
 */
export function openingPageHolds(
  page: readonly PageRow[] | null | undefined,
  messageId: string | null | undefined,
): boolean {
  return !!messageId && !!page && page.some((message) => message.id === messageId && !message.removed);
}
/**
 * The browser's use of the rule on a room switch, narrower than the server's so that everything
 * from the landing message down is what the read around it would have brought.
 *
 * `newestPage` is the newest-page answer read during this opening (null: none yet, so the page
 * around the message is read as before) and `shown` is the list on screen, which live events keep
 * current. No page around the message is read only when:
 *  - the newest page holds the message (the server's rule), with its place in the room;
 *  - the list has not since seen it removed (the read around it then answers as before);
 *  - no more messages follow it, in the page and the list together, than a page around it always
 *    has room for (`newerRows`). The read around it would then return every one of them and report
 *    nothing newer, so the rows below the landing message are the same either way. With more, that
 *    read stops short and offers "Newer messages": it is made, as before.
 */
export function openingLandsOnHeldPage(
  newestPage: readonly PageRow[] | null | undefined,
  shown: readonly PageRow[],
  messageId: string | null | undefined,
  newerRows = aroundNewerRows(ROOM_PAGE),
): boolean {
  if (!newestPage || !openingPageHolds(newestPage, messageId)) return false;
  if (shown.some((message) => message.id === messageId && message.removed)) return false;
  const at = newestPage.find((message) => message.id === messageId && !message.removed)?.unread_seq;
  if (typeof at !== "number") return false;
  const newer = new Set<string>();
  for (const message of [...newestPage, ...shown])
    if (!message.removed && typeof message.unread_seq === "number" && message.unread_seq > at)
      newer.add(message.id);
  return newer.size <= newerRows;
}
