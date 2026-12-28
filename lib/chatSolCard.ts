import type { ChatRoom } from "./publicChat";

export function solCardData(room: ChatRoom, bot: string | null | undefined, body: string) {
  if (bot !== "options" || !["sol-alerts", "shortscout", "ic-chat"].includes(room)) return null;
  const match =
    /^SOL Alert: ([A-Z]{1,6}(?:\.[A-Z]{1,2})?), (NEW|OPEN) signal at ((?:[1-9]|1[012]):[0-5]\d:[0-5]\d [AP]M ET)$/.exec(
      body,
    );
  return match ? { ticker: match[1], kind: match[2], time: match[3] } : null;
}
