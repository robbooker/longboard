// Rob Booker TV: who may watch, and the viewer behind a request. Server only.
import { randomUUID } from "node:crypto";
import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser, type ChatAuthResult } from "@/lib/chatAuth";
import { CHAT_SESSION_COOKIE } from "@/lib/chatLoginConfig";
import { canUseCrossword } from "@/lib/crosswordAccess";
import { createWebinarRateLimiter } from "@/lib/webinar/rateLimit";
import {
  isTvViewerId,
  TV_VIEWER_COOKIE,
  TV_VIEWER_COOKIE_MAX_AGE,
  TV_VIEWER_COOKIE_PATH,
} from "@/lib/tv/engagement";

export type TvAudience = "public" | "members";

/** TV_AUDIENCE=members: signed-in chat members only. Anything else (or unset): everyone. */
export function tvAudience(env: Readonly<Record<string, string | undefined>> = process.env): TvAudience {
  return String(env.TV_AUDIENCE ?? "").trim().toLowerCase() === "members" ? "members" : "public";
}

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

/** The viewer id for a write: the cookie's, or a new random one the response must set. */
export function tvViewerForWrite(req: NextRequest): { id: string; isNew: boolean } {
  const existing = tvViewerFromRequest(req);
  return existing ? { id: existing, isNew: false } : { id: randomUUID(), isNew: true };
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
