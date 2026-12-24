import { chatUrl } from "@/lib/mail/mailer";

/**
 * The parts of a member sign-in link that touch nothing: the token's format, where a buyer lands,
 * and the two link addresses. No database, no network. Shared: it belongs to no area
 * (docs/chat-area-walls.md). Moved here unchanged from lib/members/welcome.ts (#659), which still
 * re-exports these and keeps everything that makes, stores or redeems a token.
 */

export const WELCOME_TOKEN_RE = /^[A-Za-z0-9_-]{43}$/;
/** Where club buyers land after signing in: the Booker Stock Club room (Liz, 12-17). */
export const CLUB_PATH = "/chat?room=club";

export const validWelcomeToken = (token: unknown): token is string => typeof token === "string" && WELCOME_TOKEN_RE.test(token);

export const welcomeLink = (token: string) => `${chatUrl()}/join/club/welcome?t=${encodeURIComponent(token)}`;
export const longboardSignInLink = () => `${chatUrl()}/login?next=${encodeURIComponent(CLUB_PATH)}`;
