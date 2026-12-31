// The Booker App's own addresses. Both open the same app; each keeps its own sign-in cookie.
// chat.robbooker.com stays the address in emails, calendars and connected bots until the move is done.
export const CHAT_ORIGIN = "https://chat.robbooker.com";
export const APP_ORIGIN = "https://app.robbooker.com";
const ORIGINS: readonly string[] = [CHAT_ORIGIN, APP_ORIGIN];

/** The origin itself when it is exactly one of the app's addresses, otherwise null. */
export function appOrigin(origin: string | null | undefined): string | null {
  return typeof origin === "string" && ORIGINS.includes(origin) ? origin : null;
}
