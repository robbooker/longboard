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

export async function middleware(request: NextRequest) {
  if (isTvHost(request.headers.get("host") ?? request.nextUrl.hostname)) return tvHostResponse(request);

  const { user, hasProfile, supabaseResponse } = await updateSession(request);

  const isApi = request.nextUrl.pathname.startsWith("/api/");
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
