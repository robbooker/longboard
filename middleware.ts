import { NextRequest, NextResponse } from "next/server";
import { updateSession } from "@/lib/supabase/middleware";
import { isTvHost, tvAudience, tvHostRoute, TV_ROBOTS_TXT } from "@/lib/tv/host";

/** Rob Booker TV's own domain: only the TV (see lib/tv/host.ts). */
function tvHostResponse(request: NextRequest): NextResponse {
  const { pathname, search } = request.nextUrl;
  // TV_AUDIENCE=members: the pages are only at chat.robbooker.com/tv (the sign-in lives there).
  const route = tvHostRoute(pathname, search, tvAudience());
  switch (route.kind) {
    case "pass":
      return NextResponse.next();
    case "rewrite": {
      const url = request.nextUrl.clone();
      url.pathname = route.pathname;
      return NextResponse.rewrite(url);
    }
    case "redirect":
      return NextResponse.redirect(new URL(route.location, request.url), 307);
    case "robots":
      return new NextResponse(TV_ROBOTS_TXT, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
    case "not_found":
      return NextResponse.json({ error: "not_found" }, { status: 404 });
  }
}

const SIGN_IN_TROUBLE = "This is a problem on our side. Your account is fine. Please try again in a few minutes.";

/** 503 for a request whose sign-in could not be checked. Never lets the request through. */
function signInTroubleResponse(isApi: boolean): NextResponse {
  const headers = { "Cache-Control": "no-store", "Retry-After": "60" };
  if (isApi)
    return new NextResponse(JSON.stringify({ error: "sign_in_unavailable", message: `Sign-in is having trouble. ${SIGN_IN_TROUBLE}` }), {
      status: 503,
      headers: { ...headers, "Content-Type": "application/json" },
    });
  return new NextResponse(
    `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>Sign-in is having trouble</title></head>` +
      `<body style="font-family: system-ui, sans-serif; padding: 32px; max-width: 520px;"><h1>Sign-in is having trouble</h1><p>${SIGN_IN_TROUBLE}</p></body></html>`,
    { status: 503, headers: { ...headers, "Content-Type": "text/html; charset=utf-8" } },
  );
}

export async function middleware(request: NextRequest) {
  if (isTvHost(request.headers.get("host") ?? request.nextUrl.hostname)) return tvHostResponse(request);

  const { user, hasProfile, supabaseResponse, unavailable } = await updateSession(request);

  const isApi = request.nextUrl.pathname.startsWith("/api/");
  // We could not check the sign-in (the service did not answer in time, or failed). Nobody is let
  // through; the answer says the trouble is ours, where it used to say "signed out".
  if (unavailable) return signInTroubleResponse(isApi);
  const unauthorized = !user || !hasProfile;

  if (unauthorized) {
    if (isApi) {
      return new NextResponse(
        JSON.stringify({ error: "unauthorized" }),
        { status: 401, headers: { "Content-Type": "application/json" } }
      );
    }
    const url = request.nextUrl.clone();
    url.pathname = "/login";
    return NextResponse.redirect(url);
  }

  return supabaseResponse;
}

export const config = {
  matcher: [
    "/command/:path*",
    "/alpaca/:path*",
    "/tradezero/:path*",
    "/workspace",
    "/workspace/:path*",
    "/surf",
    "/surf/:path*",
    "/settings",
    "/settings/:path*",
    "/codex",
    "/codex/:path*",
    "/admin/:path*",
    "/api/alpaca/:path*",
    "/api/tradezero/:path*",
    // Everything under /api/polygon except /api/polygon/bars, which checks for any signed-in
    // member itself (lib/marketMember.ts) so chat members can load older candles on the lab charts.
    "/api/polygon/((?!bars$)[\\s\\S]*)",
    "/api/settings/:path*",
    "/api/codex/:path*",
    "/api/admin/:path*",
    // Rob Booker TV: every request on tv.robbooker.com except Next's built files (lib/tv/host.ts).
    { source: "/((?!_next/static|_next/image).*)", has: [{ type: "host", value: "tv\\.robbooker\\.com" }] },
  ],
};
