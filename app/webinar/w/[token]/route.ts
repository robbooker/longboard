import { NextRequest, NextResponse } from "next/server";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import {
  isValidEmailKey,
  isValidWatchToken,
  WATCH_COOKIE_NAME,
  WATCH_EMAIL_COOKIE_MAX_AGE_SECONDS,
  WATCH_EMAIL_COOKIE_NAME,
  watchCookieOptions,
} from "@/lib/webinar/watch";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * Email-link landing route: exchanges a 64-hex watch token in the path for an httpOnly cookie
 * and redirects to /webinar/watch so page URLs and client scripts never see the token.
 * Deliberately does not touch the database so email link scanners cause no side effects.
 * A follow-up's link also says which email it came from (?e=<key>): that goes into a short-lived
 * cookie, and the watch page's own "opened" call (after it loads) records the click.
 */
export async function GET(
  request: NextRequest,
  context: { params: Promise<{ token: string }> },
) {
  const { token } = await context.params;
  const target = new URL(SECOND_PAYCHECK_WEBINAR.watchPath, request.url);
  const response = NextResponse.redirect(target, 303);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  response.headers.set("X-Robots-Tag", "noindex");

  if (isValidWatchToken(token)) {
    response.cookies.set(WATCH_COOKIE_NAME, token, watchCookieOptions());
    const emailKey = request.nextUrl.searchParams.get("e");
    if (isValidEmailKey(emailKey)) {
      response.cookies.set(WATCH_EMAIL_COOKIE_NAME, emailKey, { ...watchCookieOptions(), maxAge: WATCH_EMAIL_COOKIE_MAX_AGE_SECONDS });
    }
  }

  return response;
}
