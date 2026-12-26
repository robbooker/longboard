// #652: the chat's realtime (Ably) token, kept so a new tab or a reload can connect at once.
//
// Opening chat used to wait for three things one after another: the token request to this app,
// the Ably library, and Ably's own token exchange, and only then the socket. Now:
//  - The /chat page starts its token request from an inline script while the page is still
//    loading (chatRealtimeEarlyScript), in parallel with the scripts and the history on the page.
//  - Once connected, the Ably token itself (not the one-time signed request) is stored in
//    localStorage for this account. Another tab or a reload within its life connects with it
//    straight away: no token request and no exchange.
//
// What keeps that safe:
//  - A stored token is used only on a page whose server says, for this view, exactly which
//    rights a token for this account would carry now (ChatRealtimeExpectation). Its clientId and
//    every room and room-typing right must match those exactly, so a member who lost a room since
//    (or gained one) never connects with the old token: the page asks for a new one instead.
//    Only DM typing rights may differ (a DM that began later asks for a fresh token, as before).
//  - Only while at least CHAT_REALTIME_TOKEN_MIN_LIFE_MS of its own life is left. Its life is
//    measured on this device's clock from when it was received, so a wrong device clock cannot
//    stretch it, and nothing ever lives past the expiry Ably gave it.
//  - Every later token (renewal, re-authorization, a rejected token) is fetched fresh from the
//    server, never taken from storage. A token Ably rejects is removed.
//  - Sign-out (clearChatDeviceStore) and a revoked or expired session remove it, and mark the
//    store cleared: no window that was open before then stores a token again. A token labelled
//    with another account than the one a window mounts for is deleted.
//  - The page's early state counts only for the account the window mounted for.
// Token capabilities are unchanged: the server signs exactly what it did before.
import type { ChatCapability } from "./chatTyping";

export const CHAT_REALTIME_TOKEN_KEY = "longboard-chat-realtime-token-v1";
/**
 * How long a token the server signs lasts. An open window renews it by itself shortly before it
 * ends (Ably asks the window's authCallback, which is always a fresh request to the token route),
 * and the route signs only what the account may read at that moment. So this is also the longest
 * that live updates can go on reaching a window after its access was taken away.
 */
export const CHAT_REALTIME_TOKEN_TTL_MS = 15 * 60_000;
/**
 * A personal API token (a member's own program) keeps the hour it always had: such a program may
 * renew on its own timer, and its access is ended by revoking the API token itself.
 */
export const CHAT_REALTIME_API_TOKEN_TTL_MS = 60 * 60_000;
/** A stored token is used only while at least this much of its life is left. */
export const CHAT_REALTIME_TOKEN_MIN_LIFE_MS = 5 * 60_000;
/** Twice the life the server asks for; a stored token that claims a longer life is not trusted. */
export const CHAT_REALTIME_TOKEN_MAX_LIFE_MS = 2 * CHAT_REALTIME_TOKEN_TTL_MS;
export const CHAT_REALTIME_TOKEN_URL = "/api/chat/realtime-token";

/** The parts of an Ably token this keeps (Ably's TokenDetails). */
export type ChatRealtimeTokenDetails = {
  token: string;
  expires: number;
  issued: number;
  capability: string;
  clientId?: string;
};
export type StoredChatRealtimeToken = {
  v: 1;
  /** The signed-in account it was issued for. */
  account: string;
  /** Device time (ms) at or before the token was issued (conservative: never later). */
  receivedAt: number;
  details: ChatRealtimeTokenDetails;
};
/**
 * What a token for this account would carry if the server signed one now, as the page's server
 * knows it: the clientId and every capability entry except DM typing.
 */
export type ChatRealtimeExpectation = { account: string; clientId: string; capability: ChatCapability };

const isDmTyping = (channel: string) => channel.startsWith("private:chat:room:dm.");

/** The capability without DM typing entries, ops sorted, or null if it is not a capability. */
function roomRights(capability: unknown): Map<string, string> | null {
  let parsed: unknown = capability;
  if (typeof capability === "string") {
    try {
      parsed = JSON.parse(capability);
    } catch {
      return null;
    }
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const rights = new Map<string, string>();
  for (const [channel, ops] of Object.entries(parsed as Record<string, unknown>)) {
    if (!Array.isArray(ops) || !ops.every((op) => typeof op === "string")) return null;
    if (!isDmTyping(channel)) rights.set(channel, [...new Set(ops as string[])].sort().join(","));
  }
  return rights;
}

/** The token carries exactly the rights the server would give this account now (DM typing aside). */
export function chatRealtimeTokenMatches(details: ChatRealtimeTokenDetails, expect: ChatRealtimeExpectation) {
  if ((details.clientId ?? "") !== expect.clientId) return false;
  const have = roomRights(details.capability),
    want = roomRights(expect.capability);
  if (!have || !want || have.size !== want.size || want.size === 0) return false;
  for (const [channel, ops] of want) if (have.get(channel) !== ops) return false;
  return true;
}

function validDetails(value: unknown): value is ChatRealtimeTokenDetails {
  const d = value as Partial<ChatRealtimeTokenDetails> | null;
  return (
    !!d &&
    typeof d.token === "string" &&
    d.token.length > 0 &&
    typeof d.capability === "string" &&
    Number.isFinite(d.expires) &&
    Number.isFinite(d.issued) &&
    (d.clientId === undefined || typeof d.clientId === "string")
  );
}

/** Device time (ms) the token stops being usable, or -Infinity for a token that cannot be trusted. */
export function chatRealtimeTokenEnds(stored: Pick<StoredChatRealtimeToken, "receivedAt" | "details">) {
  const life = stored.details.expires - stored.details.issued;
  if (!Number.isFinite(stored.receivedAt) || !(life > 0) || life > CHAT_REALTIME_TOKEN_MAX_LIFE_MS) return -Infinity;
  return stored.receivedAt + life;
}

/** A stored token that may be used for this page's first connection now, or null. */
export function reusableChatRealtimeToken(
  raw: string | null | undefined,
  expect: ChatRealtimeExpectation | null | undefined,
  now: number,
): ChatRealtimeTokenDetails | null {
  if (!raw || !expect) return null;
  let stored: Partial<StoredChatRealtimeToken>;
  try {
    stored = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!stored || stored.v !== 1 || stored.account !== expect.account || !validDetails(stored.details)) return null;
  if (typeof stored.receivedAt !== "number") return null;
  // Received in the future: the device clock moved back since. Its life can't be judged.
  if (stored.receivedAt > now) return null;
  const ends = chatRealtimeTokenEnds({ receivedAt: stored.receivedAt, details: stored.details });
  if (ends - now < CHAT_REALTIME_TOKEN_MIN_LIFE_MS) return null;
  return chatRealtimeTokenMatches(stored.details, expect) ? stored.details : null;
}

/** The stored form of a token received at `receivedAt`, or null if it is not one worth keeping. */
export function storedChatRealtimeToken(
  details: unknown,
  account: string,
  receivedAt: number,
): StoredChatRealtimeToken | null {
  if (!account || !validDetails(details) || !Number.isFinite(receivedAt)) return null;
  const kept: ChatRealtimeTokenDetails = {
    token: details.token,
    expires: details.expires,
    issued: details.issued,
    capability: details.capability,
    ...(typeof details.clientId === "string" ? { clientId: details.clientId } : {}),
  };
  const stored: StoredChatRealtimeToken = { v: 1, account, receivedAt, details: kept };
  return chatRealtimeTokenEnds(stored) > receivedAt ? stored : null;
}

type TokenStore = Pick<Storage, "getItem" | "setItem" | "removeItem">;
const browserStore = (): TokenStore | null => {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
};

export function readChatRealtimeToken(expect: ChatRealtimeExpectation | null | undefined, now = Date.now(), store = browserStore()) {
  if (!expect || !store) return null;
  try {
    return reusableChatRealtimeToken(store.getItem(CHAT_REALTIME_TOKEN_KEY), expect, now);
  } catch {
    return null;
  }
}

/**
 * Device time (ms) this account's stored token was last cleared (sign-out, a revoked or expired
 * session, another account signing in), or -Infinity. A window that started before it never
 * stores a token again, in this tab or any other (the marker is in localStorage).
 */
export const CHAT_REALTIME_TOKEN_CLEARED_KEY = "longboard-chat-realtime-token-cleared-v1";
function clearedAt(store: TokenStore): number {
  try {
    const value = Number(store.getItem(CHAT_REALTIME_TOKEN_CLEARED_KEY));
    return Number.isFinite(value) && value > 0 ? value : -Infinity;
  } catch {
    return Infinity;
  }
}

export function keepChatRealtimeToken(details: unknown, account: string | undefined, receivedAt: number, store = browserStore()) {
  if (!account || !store) return false;
  const stored = storedChatRealtimeToken(details, account, receivedAt);
  if (!stored) return false;
  try {
    store.setItem(CHAT_REALTIME_TOKEN_KEY, JSON.stringify(stored));
    return true;
  } catch {
    return false;
  }
}

/**
 * One window's writer of the stored token. It stores a token only once (a later "connected" with
 * the same token writes nothing), and never again once the account's store was cleared at or
 * after `since` (the window's start): a window still connected after sign-out in another tab, or
 * after its own session was revoked, cannot put the token back.
 */
export function chatRealtimeTokenKeeper(account: string | null | undefined, since: number, store = browserStore()) {
  let last: string | null = null;
  let stopped = !account || !store;
  return {
    keep(details: unknown, receivedAt: number) {
      if (stopped || !store) return false;
      if (clearedAt(store) >= since) {
        stopped = true;
        return false;
      }
      const token = (details as { token?: unknown } | null)?.token;
      if (typeof token !== "string" || token === last) return false;
      if (!keepChatRealtimeToken(details, account ?? undefined, receivedAt, store)) return false;
      last = token;
      return true;
    },
    /** The token this window connected with came from storage: it is not stored again. */
    seen(token: string) {
      last = token;
    },
    get stopped() {
      return stopped;
    },
  };
}

/**
 * Removes the stored token. With `token`: only if it is still that one (one Ably rejected).
 * Without: all of it, and marks the store cleared so no window that started before now stores
 * one again (sign-out, a revoked or expired session).
 */
export function forgetChatRealtimeToken(token?: string, store = browserStore(), now = Date.now()) {
  if (!store) return;
  try {
    if (token !== undefined) {
      const raw = store.getItem(CHAT_REALTIME_TOKEN_KEY);
      if (!raw) return;
      let held: string | undefined;
      try {
        held = (JSON.parse(raw) as Partial<StoredChatRealtimeToken>)?.details?.token;
      } catch {}
      if (held !== undefined && held !== token) return;
    } else store.setItem(CHAT_REALTIME_TOKEN_CLEARED_KEY, String(now));
    store.removeItem(CHAT_REALTIME_TOKEN_KEY);
  } catch {}
}

/**
 * A chat view's session ended (revoked, expired, or another account answered): the stored token
 * is cleared (and marked cleared) before the view leaves, in every chat view (#652).
 */
export function chatSessionEnded(leave: () => void, store = browserStore()) {
  forgetChatRealtimeToken(undefined, store);
  leave();
}

/** A stored token labelled with another account than `account` is deleted, not just ignored. */
export function forgetOtherAccountsChatRealtimeToken(account: string | null | undefined, store = browserStore()) {
  if (!account || !store) return;
  try {
    const raw = store.getItem(CHAT_REALTIME_TOKEN_KEY);
    if (!raw) return;
    let owner: unknown;
    try {
      owner = (JSON.parse(raw) as Partial<StoredChatRealtimeToken>)?.account;
    } catch {}
    if (owner !== account) store.removeItem(CHAT_REALTIME_TOKEN_KEY);
  } catch {}
}

/** What the /chat page's early script leaves on window (see chatRealtimeEarlyScript). */
export type ChatRealtimeEarly = {
  expect: ChatRealtimeExpectation;
  /** The page (path) and device time the server's expectation came with. */
  path: string;
  at: number;
  /** Page ms the token request went out; absent when a stored token was found instead. */
  sentAt?: number;
  /** Page ms the token request answered (set when it does). */
  answeredAt?: number;
  /** The token request's answer: a signed token request, or null when refused or failed. */
  token?: Promise<unknown>;
};
export const CHAT_REALTIME_EARLY_GLOBAL = "__chatRealtimeEarly";
/**
 * The server's expectation is trusted for a stored token only on the page it came with and for
 * this long: a window opened later (or a page reached without a reload) asks for a fresh token.
 */
export const CHAT_REALTIME_EXPECT_MAX_AGE_MS = 10 * 60_000;

/**
 * An inline script for the /chat page: unless a stored token for this account still has enough
 * life left, it starts the token request at once, while the page is still loading. The full check
 * (rights included) is done again before a stored token is used; if that check fails the page
 * simply asks for a token itself.
 */
export function chatRealtimeEarlyScript(expect: ChatRealtimeExpectation) {
  // JSON in a script: "<" is escaped so no value can close the tag.
  const data = JSON.stringify(expect).replace(/</g, "\\u003c");
  return `(function(){try{var w=window,now=Date.now(),e={expect:${data},path:location.pathname,at:now},s=null;w.${CHAT_REALTIME_EARLY_GLOBAL}=e;try{s=JSON.parse(localStorage.getItem(${JSON.stringify(CHAT_REALTIME_TOKEN_KEY)})||"null")}catch(x){}if(s&&s.v===1&&s.account===e.expect.account&&s.details&&s.receivedAt<=now){var l=s.details.expires-s.details.issued;if(l>0&&l<=${CHAT_REALTIME_TOKEN_MAX_LIFE_MS}&&s.receivedAt+l-now>=${CHAT_REALTIME_TOKEN_MIN_LIFE_MS})return}var p=w.performance;e.sentAt=p.now();e.token=fetch(${JSON.stringify(CHAT_REALTIME_TOKEN_URL)},{cache:"no-store",credentials:"same-origin"}).then(function(r){e.answeredAt=p.now();return r.ok?r.json():null},function(){e.answeredAt=p.now();return null})}catch(x){}})()`;
}

/**
 * The early script's state, if this document had it and it was for `accountId` (the account the
 * window mounted for: a page left from another sign-in is never trusted). The token request it
 * started is handed out once.
 */
export function takeChatRealtimeEarly(
  accountId: string | null | undefined,
  view: { path: string; now: number } | null = typeof window === "undefined" ? null : { path: window.location.pathname, now: Date.now() },
): { expect: ChatRealtimeExpectation | null; early: ChatRealtimeEarly | null } {
  if (!view || !accountId) return { expect: null, early: null };
  const early = (window as unknown as Record<string, ChatRealtimeEarly | undefined>)[CHAT_REALTIME_EARLY_GLOBAL];
  if (!early || !early.expect || early.expect.account !== accountId) return { expect: null, early: null };
  const handed = { ...early };
  delete early.token;
  const current = early.path === view.path && view.now >= early.at && view.now - early.at <= CHAT_REALTIME_EXPECT_MAX_AGE_MS;
  return { expect: current ? early.expect : null, early: handed };
}

/** The account tokens are kept for in this window: `accountId`, if the page's server named it too, or null. */
export function chatRealtimeAccount(accountId: string | null | undefined): string | null {
  if (typeof window === "undefined" || !accountId) return null;
  const early = (window as unknown as Record<string, ChatRealtimeEarly | undefined>)[CHAT_REALTIME_EARLY_GLOBAL];
  return early?.expect?.account === accountId ? accountId : null;
}
