export const CHAT_SESSION_COOKIE = "lb-chat-session";
export const CHAT_SESSION_MAX_AGE = 30 * 24 * 60 * 60;
export const CHAT_LOGIN_COOKIE = "lb-chat-login";
export const CHAT_LOGIN_STAGE_COOKIE = "lb-chat-login-stage";
/** The known page (lib/chatLoginPage.ts) a ShortScout sign-in returns to; five minutes, like the others. */
export const CHAT_LOGIN_PAGE_COOKIE = "lb-chat-login-page";
export const SHORTSCOUT_SITE = "https://shortscout.ai";
export const CHAT_SITE = "https://www.longboardai.com";
export const chatCookieOptions = {
  httpOnly: true,
  secure: process.env.NODE_ENV !== "development",
  sameSite: "lax" as const,
  path: "/",
};
