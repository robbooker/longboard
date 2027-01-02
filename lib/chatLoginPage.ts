// A signed-out visitor to /chat?page=<name> comes back to that page after signing in.
// Only the names below ride through the sign-in: the chat's own built-in pages and the apps with a
// /chat?page=<id> link of their own (lib/chatApps.ts). Anything else (a web address, a made-up name,
// a repeated value) is dropped and the visitor lands in the room, as before. Because the value is
// one of a fixed list of plain words, it can never send anyone to another site.
// No database or browser here, so it is safe in pages, routes and client components.
import { CHAT_APPS, isPageApp } from "@/lib/chatApps";
import { RESEARCH_PAGES } from "@/lib/club/reports";
import { linkedChart } from "@/lib/liveChart/link";

/** Built-in pages every signed-in member's chat knows by name (components/chat/hooks/useChatPages.ts). */
const BUILT_IN_LOGIN_PAGES: readonly string[] = ["faq", "gainers-table", "news-feed", "grok-bot", "rockwell-journal", "security-checks", ...RESEARCH_PAGES];

/**
 * The games library is a page of its own (/chat/games), not a page inside the chat. Its name still
 * rides through the sign-in, so a signed-out visitor comes back to it: /chat?page=games sends a
 * signed-in member on to /chat/games (app/chat/page.tsx).
 */
export const GAMES_LOGIN_PAGE = "games";
export const GAMES_PATH = "/chat/games";

/** Every ?page= name the sign-in may carry. */
export const CHAT_LOGIN_PAGES: readonly string[] = [
  ...BUILT_IN_LOGIN_PAGES,
  GAMES_LOGIN_PAGE,
  ...CHAT_APPS.filter((app) => !isPageApp(app)).map((app) => app.id),
];

/** The page name when it is exactly one known name, or the link to one live chart (lib/liveChart/link.ts), else null. */
export function parseChatLoginPage(value: unknown): string | null {
  return typeof value === "string" && (CHAT_LOGIN_PAGES.includes(value) || linkedChart(value)) ? value : null;
}

/** The same, read from an address's query: one `page` value only. */
export function chatLoginPageParam(params: URLSearchParams): string | null {
  const values = params.getAll("page");
  return values.length === 1 ? parseChatLoginPage(values[0]) : null;
}

/** "&page=<name>" for a known page, else "". The name is a plain word, so it needs no encoding. */
export function chatLoginPageQuery(value: unknown): string {
  const page = parseChatLoginPage(value);
  return page ? `&page=${page}` : "";
}

/** The /chat address that opens a known page: where the club's email sign-in returns to (parseJoinNext). */
export function chatPageReturnPath(value: unknown): string | null {
  const page = parseChatLoginPage(value);
  return page ? `/chat?page=${page}` : null;
}

/** The BSC Inner Circle room's own link. A club member's email sign-in may return to it, with or without live video. */
export const INNER_CIRCLE_ROOM_PATH = "/chat?room=bsc-inner-circle";
export function innerCircleReturnPath(room: string, stage: unknown): string | null {
  if (room !== "bsc-inner-circle") return null;
  return parseJoinStage(stage) ? `${INNER_CIRCLE_ROOM_PATH}&stage=1` : INNER_CIRCLE_ROOM_PATH;
}

/** Strict allow-list for the webinar stage flag: only the single literal string "1" counts. */
export function parseJoinStage(value: unknown): boolean {
  return value === "1";
}
