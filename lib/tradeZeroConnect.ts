// #612 TradeZero OAuth connect gate, settings, authorize URL, and signed state cookie.
// Server-only helpers; never exposes secrets, tokens, or codes.
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import { isPublicOnlyAccount, type ChatEntitlements } from "@/lib/chatAccess";
import { ENTITLEMENTS, accessHasEntitlement } from "@/lib/memberAccess";
import { INNER_CIRCLE_ENTITLEMENT } from "@/lib/members/upgrade";
import { isChatAdminBrowser, isChatOwner, type OwnerCheckAuth } from "@/lib/chatOwner";

export type TradeZeroEnv = "paper" | "live";

export const TRADEZERO_AUTHORIZE_URL = "https://partner.tradezero.com/robbooker";
export const DEFAULT_TRADEZERO_REDIRECT_URI = "https://chat.robbooker.com/api/trading-desk/tradezero/callback";

export const TRADEZERO_CLIENT_IDS: Record<TradeZeroEnv, string> = {
  paper: "RBProdTZProdClientDemo",
  live: "RBProdTZProdClientLive",
};

export const TRADEZERO_RELAY_URL_ENV = "TRADEZERO_RELAY_URL";
export const TRADEZERO_RELAY_SHARED_KEY_ENV = "TRADEZERO_RELAY_SHARED_KEY";
export const TRADEZERO_REDIRECT_URI_ENV = "TRADEZERO_REDIRECT_URI";

export const TRADEZERO_STATE_COOKIE = "lb-tz-oauth-state";
export const TRADEZERO_STATE_TTL_MS = 10 * 60_000;
export const TRADEZERO_STATE_COOKIE_PATH = "/api/trading-desk/tradezero";
export const TRADEZERO_ACCOUNT_ID_RE = /^[A-Za-z0-9-]{1,40}$/;

const STATE_HMAC_LABEL = "longboard-tradezero-oauth-state-v1";

export const TRADING_DESK_AUDIENCE_ENV = "TRADING_DESK_AUDIENCE";

export type TradingDeskAudience = "admins" | "members";

/**
 * Who the Trading Desk is open to, from the TRADING_DESK_AUDIENCE setting:
 * - "members" (any letter case, spaces or a trailing newline around it ignored) -> real members
 *   who hold one of the Trading Desk memberships (holdsTradingDeskMembership), plus the owner
 *   and admins
 * - anything else, including unset -> "admins" (the owner and admins only)
 */
export function tradingDeskAudience(env: Record<string, string | undefined> = process.env): TradingDeskAudience {
  return env[TRADING_DESK_AUDIENCE_ENV]?.trim().toLowerCase() === "members" ? "members" : "admins";
}

/**
 * A real member on their own signed-in browser: the same member rule as the Reader and the
 * Crossword (never a bot account, never a public-webinar-only guest), and never a personal API
 * token or an agent's token.
 */
export function isTradingDeskMemberBrowser(auth: OwnerCheckAuth): boolean {
  if (auth.apiToken || auth.agent) return false;
  if (!auth.access || auth.access.botRooms) return false;
  return !isPublicOnlyAccount(auth.access);
}

/**
 * Rob 12-21: the memberships that open the Trading Desk when the audience is "members". Holding
 * any one is enough:
 *  - Booker Stock Club Inner Circle: an active "bsc-inner-circle" entitlement (the $99 add-on).
 *  - IC Short Sellers: an active "ic" entitlement (the Inner Circle list given on /admin/members).
 *  - Short Selling Mastermind / ShortScout: access.shortscout, the SS chat's rule (the verified
 *    mastermind level, or an "ss-mastermind" entitlement given by hand).
 *  - Longboard: access.longboard, every Longboard member, in the Boardroom or not.
 * Not enough on their own: the $1 Booker Stock Club ("gainers" / "club-room"), another paid
 * ShortScout tier (shortscoutMember), Rockwell, and anything else. A bot account never holds one.
 * To drop a group, delete its line below.
 */
export function holdsTradingDeskMembership(access: ChatEntitlements | null | undefined): boolean {
  if (!access || access.botRooms) return false;
  return (
    accessHasEntitlement(access, INNER_CIRCLE_ENTITLEMENT) ||
    accessHasEntitlement(access, ENTITLEMENTS.ic) ||
    access.shortscout === true ||
    access.longboard === true
  );
}

/** The one rule the three gates below share today (and, through canConnectTradeZero, the Apps list). */
function tradingDeskAllowed(auth: OwnerCheckAuth, env: Record<string, string | undefined>): boolean {
  if (isChatOwner(auth, env) || isChatAdminBrowser(auth)) return true;
  if (tradingDeskAudience(env) !== "members") return false;
  return isTradingDeskMemberBrowser(auth) && holdsTradingDeskMembership(auth.access);
}

/**
 * Gate for the Trading Desk and for connecting a TradeZero account.
 * #617 (Rob 12-09): the owner and any admin, each on their own signed-in browser and each with their
 * own connection. Rob 12-15 and 12-21: with TRADING_DESK_AUDIENCE=members, also real members who
 * hold a Trading Desk membership (holdsTradingDeskMembership: BSC Inner Circle, IC Short Sellers,
 * SS Mastermind or Longboard), each with their own connection. Never bots, personal API tokens, agents or public-webinar-only guests.
 */
export function canConnectTradeZero(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return tradingDeskAllowed(auth, env);
}

/**
 * Gate for placing or canceling TradeZero orders from the Trading Desk.
 * Follows the same TRADING_DESK_AUDIENCE switch as canConnectTradeZero today; kept separate so it
 * can be narrowed or widened on its own later.
 */
export function canTradeTradeZero(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return tradingDeskAllowed(auth, env);
}

/**
 * Gate for short locates on the Trading Desk.
 * Follows the same TRADING_DESK_AUDIENCE switch as canTradeTradeZero today; kept separate so it can
 * be narrowed or widened on its own later. Never bots, personal API tokens, or agents.
 */
export function canUseTradeZeroLocates(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  return tradingDeskAllowed(auth, env);
}

/**
 * Gate for winding down: disconnecting your own TradeZero connection and canceling your own open
 * orders (one order, or all of them). Everyone the desk is open to, plus, when the audience is
 * "members", any real member on their own signed-in browser whatever their membership. So a member
 * who connected and no longer holds a Trading Desk membership (the $1 club on its own) can still
 * cancel a working order and remove their stored connection. It opens nothing else: no connect, no
 * placing or changing orders, no locates, no account choice, no desk page and no Apps row.
 * Never bots, personal API tokens, agents or public-webinar-only guests. With the audience on
 * "admins" it is the owner and admins only, as before.
 */
export function canWindDownTradeZero(
  auth: OwnerCheckAuth,
  env: Record<string, string | undefined> = process.env,
): boolean {
  if (tradingDeskAllowed(auth, env)) return true;
  return tradingDeskAudience(env) === "members" && isTradingDeskMemberBrowser(auth);
}

export function parseTradeZeroEnv(value: string | null | undefined): TradeZeroEnv | null {
  if (value === "paper" || value === "live") return value;
  return null;
}

export function tradeZeroRedirectUri(env: Record<string, string | undefined> = process.env): string {
  const configured = env[TRADEZERO_REDIRECT_URI_ENV]?.trim();
  if (!configured) return DEFAULT_TRADEZERO_REDIRECT_URI;
  try {
    const u = new URL(configured);
    if (u.protocol === "https:" || u.protocol === "http:") return u.toString();
  } catch {
    // Fall through to default
  }
  return DEFAULT_TRADEZERO_REDIRECT_URI;
}

export type TradeZeroRelayConfig = {
  relayUrl: string;
  sharedKey: string;
  redirectUri: string;
};

/** Returns relay settings when configured, or null if either relay URL or shared key is missing. */
export function readTradeZeroRelayConfig(
  env: Record<string, string | undefined> = process.env,
): TradeZeroRelayConfig | null {
  const rawUrl = env[TRADEZERO_RELAY_URL_ENV]?.trim();
  const sharedKey = env[TRADEZERO_RELAY_SHARED_KEY_ENV]?.trim();
  if (!rawUrl || !sharedKey) return null;
  try {
    const u = new URL(rawUrl);
    if (u.protocol !== "https:" && u.protocol !== "http:") return null;
    if (u.search || u.hash || u.username || u.password) return null;
    const relayUrl = u.toString().replace(/\/+$/, "");
    return { relayUrl, sharedKey, redirectUri: tradeZeroRedirectUri(env) };
  } catch {
    return null;
  }
}

export function isTradeZeroConnectConfigured(env: Record<string, string | undefined> = process.env): boolean {
  return readTradeZeroRelayConfig(env) !== null;
}

/** Builds TradeZero's browser sign-in URL with the exact registered redirect_uri and env client_id. */
export function buildTradeZeroAuthorizeUrl(params: {
  env: TradeZeroEnv;
  state: string;
  redirectUri: string;
}): string {
  const url = new URL(TRADEZERO_AUTHORIZE_URL);
  url.searchParams.set("redirect_uri", params.redirectUri);
  url.searchParams.set("client_id", TRADEZERO_CLIENT_IDS[params.env]);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("state", params.state);
  return url.toString();
}

export function generateOAuthState(): string {
  return randomBytes(32).toString("base64url");
}

function stateSigningKey(secret: string): Buffer {
  return createHmac("sha256", secret).update(STATE_HMAC_LABEL, "utf8").digest();
}

function constantTimeEqualStr(a: string, b: string): boolean {
  const bufA = Buffer.from(a, "utf8");
  const bufB = Buffer.from(b, "utf8");
  return bufA.length === bufB.length && timingSafeEqual(bufA, bufB);
}

export type SignedStatePayload = {
  state: string;
  env: TradeZeroEnv;
  userId: string;
  expiresAt: number;
};

/** Signs `{ state, env, userId, expiresAt }` into a compact cookie value. */
export function signTradeZeroStateCookie(
  payload: SignedStatePayload,
  secret: string,
): string {
  const compact = JSON.stringify({
    s: payload.state,
    e: payload.env,
    u: payload.userId,
    x: payload.expiresAt,
  });
  const encoded = Buffer.from(compact, "utf8").toString("base64url");
  const sig = createHmac("sha256", stateSigningKey(secret)).update(encoded, "utf8").digest("base64url");
  return `${encoded}.${sig}`;
}

export type VerifyStateResult =
  | { ok: true; payload: SignedStatePayload }
  | { ok: false; reason: "missing" | "malformed" | "bad_signature" | "expired" | "state_mismatch" | "user_mismatch" };

/**
 * Verifies the signed OAuth state cookie in constant time against the callback `state` and signed-in `userId`.
 */
export function verifyTradeZeroStateCookie(params: {
  cookieValue: string | undefined | null;
  expectedState: string | undefined | null;
  expectedUserId: string;
  secret: string;
  nowMs?: number;
}): VerifyStateResult {
  const { cookieValue, expectedState, expectedUserId, secret, nowMs = Date.now() } = params;
  if (!cookieValue || !expectedState) return { ok: false, reason: "missing" };
  const dot = cookieValue.indexOf(".");
  if (dot <= 0 || dot !== cookieValue.lastIndexOf(".")) return { ok: false, reason: "malformed" };

  const encoded = cookieValue.slice(0, dot);
  const sig = cookieValue.slice(dot + 1);
  if (!encoded || !sig) return { ok: false, reason: "malformed" };

  const expectedSig = createHmac("sha256", stateSigningKey(secret)).update(encoded, "utf8").digest("base64url");
  if (!constantTimeEqualStr(sig, expectedSig)) return { ok: false, reason: "bad_signature" };

  let parsed: unknown;
  try {
    parsed = JSON.parse(Buffer.from(encoded, "base64url").toString("utf8"));
  } catch {
    return { ok: false, reason: "malformed" };
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return { ok: false, reason: "malformed" };

  const obj = parsed as Record<string, unknown>;
  const state = typeof obj.s === "string" ? obj.s : "";
  const env = parseTradeZeroEnv(typeof obj.e === "string" ? obj.e : null);
  const userId = typeof obj.u === "string" ? obj.u : "";
  const expiresAt = typeof obj.x === "number" ? obj.x : NaN;
  if (!state || !env || !userId || !Number.isFinite(expiresAt)) return { ok: false, reason: "malformed" };

  if (nowMs >= expiresAt) return { ok: false, reason: "expired" };
  if (!constantTimeEqualStr(state, expectedState)) return { ok: false, reason: "state_mismatch" };
  if (!constantTimeEqualStr(userId.toLowerCase(), expectedUserId.toLowerCase())) {
    return { ok: false, reason: "user_mismatch" };
  }

  return { ok: true, payload: { state, env, userId, expiresAt } };
}

export function tradeZeroStateCookieOptions(redirectUri: string) {
  return {
    httpOnly: true,
    secure: redirectUri.startsWith("https://") || process.env.NODE_ENV !== "development",
    sameSite: "lax" as const,
    path: TRADEZERO_STATE_COOKIE_PATH,
    maxAge: Math.floor(TRADEZERO_STATE_TTL_MS / 1000),
  };
}
