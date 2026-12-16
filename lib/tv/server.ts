// Rob Booker TV: who may watch, and the viewer behind a request. Server only.
import { createHmac, randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { CHAT_SESSION_COOKIE } from "@/lib/chatLoginConfig";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { clientIpFromHeaders } from "@/lib/members/join";
import { tvAudience, type TvAudience } from "@/lib/tv/host";
import { createWebinarRateLimiter } from "@/lib/webinar/rateLimit";
import {
  isTvViewerId,
  TV_VIEWER_COOKIE,
  TV_VIEWER_COOKIE_MAX_AGE,
  TV_VIEWER_COOKIE_PATH,
} from "@/lib/tv/engagement";

export { tvAudience, type TvAudience };

/** The members rule: the Crossword's and the Reader's (signed-in real members, never bots or public-only guests). */
export function canWatchTv(auth: ChatAuthResult): auth is Extract<ChatAuthResult, { ok: true }> {
  return auth.ok && !auth.apiToken && !auth.agent && canUseCrossword(auth);
}

export const tvJson = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

/** True when the request carries a sign-in the chat could recognise (saves a lookup on most TV requests). */
function maySignedIn(req: NextRequest): boolean {
  if (req.cookies.get(CHAT_SESSION_COOKIE)?.value) return true;
  return req.cookies.getAll().some((cookie) => cookie.name.startsWith("sb-"));
}

export type TvAccess = { ok: true; memberId: string | null } | { ok: false; response: NextResponse };

/**
 * May this request use the TV's API, and which chat account (if any) is behind it. In public mode a
 * signed-out visitor is fine and the member id is only noted when there is one; in members mode a
 * real member is required.
 */
export async function tvAccess(req: NextRequest, audience: TvAudience = tvAudience()): Promise<TvAccess> {
  if (audience === "members") {
    const auth = await requireChatUser(req);
    if (!auth.ok) return { ok: false, response: tvJson({ error: auth.error }, auth.status) };
    if (!canWatchTv(auth)) return { ok: false, response: tvJson({ error: "members_only" }, 403) };
    return { ok: true, memberId: auth.user.id };
  }
  if (!maySignedIn(req)) return { ok: true, memberId: null };
  try {
    const auth = await requireChatUser(req);
    return { ok: true, memberId: auth.ok && !auth.apiToken && !auth.agent ? auth.user.id : null };
  } catch {
    return { ok: true, memberId: null };
  }
}

/** The viewer id from this request's cookie, or null. */
export function tvViewerFromRequest(req: NextRequest): string | null {
  const value = req.cookies.get(TV_VIEWER_COOKIE)?.value;
  return isTvViewerId(value) ? value.toLowerCase() : null;
}

/** A new viewer id for tv_stats to create (the response then sets it as the cookie). */
export const newTvViewerId = (): string => randomUUID();

const TV_IP_HMAC_LABEL = "longboard-tv-ip-v1";

/**
 * Keyed HMAC-SHA256 of the client address (the same pattern as lib/members/join.ts openDoorIpHash,
 * with the TV's own label), so the database can cap views and reactions per address without ever
 * storing an address. Null when the server secret is missing (the routes then refuse to write).
 */
export function tvIpHash(
  headers: Pick<Headers, "get">,
  secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY,
): string | null {
  if (!secret) return null;
  const key = createHmac("sha256", secret).update(TV_IP_HMAC_LABEL).digest();
  return createHmac("sha256", key).update(clientIpFromHeaders(headers)).digest("hex");
}

export function setTvViewerCookie(res: NextResponse, id: string): NextResponse {
  res.cookies.set(TV_VIEWER_COOKIE, id, {
    httpOnly: true,
    secure: process.env.NODE_ENV !== "development",
    sameSite: "lax",
    path: TV_VIEWER_COOKIE_PATH,
    maxAge: TV_VIEWER_COOKIE_MAX_AGE,
  });
  return res;
}

/** Writes (views, reactions): 60 a minute per address, 30 a minute per viewer. In memory, per server. */
export const tvWriteLimiter = createWebinarRateLimiter({ windowMs: 60_000, ipLimit: 60, emailLimit: 30 });

/** New viewers (made by GET /api/tv/stats): 20 a minute per address. In memory, per server. */
export const tvNewViewerLimiter = createWebinarRateLimiter({ windowMs: 60_000, ipLimit: 20, emailLimit: 20 });
export function tvMayCreateViewer(headers: Pick<Headers, "get">): boolean {
  const ip = clientIpFromHeaders(headers);
  return tvNewViewerLimiter.checkAndConsume(ip, `tv-viewer:${ip}`).ok;
}
