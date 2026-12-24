type PageRow = { id: string; removed?: boolean | null };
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
 * The browser's use of the rule on a room switch. `newestPage` is the newest-page answer read
 * during this opening (null: none yet, so the page around the message is read as before) and
 * `shown` is the list on screen, which live events keep current: a landing message the list has
 * since seen removed is not opened at from the page (the read around it then answers as before).
 */
export function openingLandsOnHeldPage(
  newestPage: readonly PageRow[] | null | undefined,
  shown: readonly PageRow[],
  messageId: string | null | undefined,
): boolean {
  return (
    openingPageHolds(newestPage, messageId) &&
    !shown.some((message) => message.id === messageId && message.removed)
  );
}
