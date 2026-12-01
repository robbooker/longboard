// #572: decides which brand a shared sign-in/onboarding page shows.
// Visitors on chat.robbooker.com (or heading to /chat... or /join...) see Rob Booker wording;
// visitors on longboardai.com for the trading site keep Longboard wording.

export type SignInBrand = "robbooker" | "longboard";

/** Member-facing support inbox across Rob Booker Chat and shared sign-in/legal pages. */
export const CHAT_SUPPORT_EMAIL = "support@robbooker.com";

function normalizedHostname(host: string | null | undefined): string {
  if (typeof host !== "string") return "";
  const first = host.split(",")[0]?.trim().toLowerCase() ?? "";
  if (!first) return "";
  // Strip optional port (e.g. "chat.robbooker.com:443").
  return first.replace(/:\d+$/, "");
}

/** True when the HTTP Host / X-Forwarded-Host is the Rob Booker chat domain. */
export function isChatBrandHost(host: string | null | undefined): boolean {
  const name = normalizedHostname(host);
  return name === "chat.robbooker.com" || name === "robbooker.com" || name.endsWith(".robbooker.com");
}

/** True when a safe local `next` destination sends the visitor into chat or a sign-in door. */
export function isChatBrandNext(next: string | null | undefined): boolean {
  if (typeof next !== "string" || !next.startsWith("/") || next.startsWith("//") || next.includes("\\")) {
    return false;
  }
  try {
    const pathname = new URL(next, "https://chat.robbooker.com").pathname;
    return (
      pathname === "/chat" ||
      pathname.startsWith("/chat/") ||
      pathname === "/join" ||
      pathname.startsWith("/join/") ||
      pathname === "/gainers" ||
      pathname.startsWith("/gainers/") ||
      pathname === "/runner-watch" ||
      pathname.startsWith("/runner-watch/") ||
      pathname === "/reader" ||
      pathname.startsWith("/reader/")
    );
  } catch {
    return false;
  }
}

/**
 * Picks the brand for shared sign-in/onboarding pages (`/login`, `/login/forgot`,
 * `/invite/[token]`, `/onboarding`).
 */
export function signInBrand(input: { host?: string | null; next?: string | null }): SignInBrand {
  return isChatBrandHost(input.host) || isChatBrandNext(input.next) ? "robbooker" : "longboard";
}

/** Reads Host from Next.js request headers (preferring x-forwarded-host behind a proxy). */
export function requestHostFromHeaders(headersList: Pick<Headers, "get">): string | null {
  return headersList.get("x-forwarded-host") || headersList.get("host");
}
