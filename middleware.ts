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

// The members-only market pages (charts, scanners, the command center and the lab charts): a
// signed-out visitor comes back to the page they asked for after signing in. Keep in step with
// the matcher below. The older pages in the matcher keep their plain sign-in redirect.
const RETURN_AFTER_SIGN_IN = ["/charts", "/scanner", "/scanner2", "/scanner3", "/command2", "/lab/chart", "/lab/chart2"];
function returnsAfterSignIn(pathname: string): boolean {
  return RETURN_AFTER_SIGN_IN.some((base) => pathname === base || pathname.startsWith(`${base}/`));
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
    if (returnsAfterSignIn(request.nextUrl.pathname)) {
      // Back to the page they asked for once they have signed in (components/login/LoginForm.tsx reads `next`).
      url.search = "";
      url.searchParams.set("next", `${request.nextUrl.pathname}${request.nextUrl.search}`);
    }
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
    // Members-only market pages (charts, scanners, the command center and the lab charts).
    // /command2/chat is left out: it only forwards old links to /chat, which has its own sign-in.
    "/charts",
    "/charts/:path*",
    "/scanner",
    "/scanner/:path*",
    "/scanner2",
    "/scanner2/:path*",
    "/scanner3",
    "/scanner3/:path*",
    "/command2",
    "/command2/briefing/:path*",
    "/command2/scanner",
    "/command2/scanner2",
    "/command2/scanner3",
    "/lab/chart",
    "/lab/chart/:path*",
    "/lab/chart2",
    "/lab/chart2/:path*",
    "/api/alpaca/:path*",
    "/api/tradezero/:path*",
    "/api/polygon/:path*",
    "/api/settings/:path*",
    "/api/codex/:path*",
    "/api/admin/:path*",
    // Rob Booker TV: every request on tv.robbooker.com except Next's built files (lib/tv/host.ts).
    { source: "/((?!_next/static|_next/image).*)", has: [{ type: "host", value: "tv\\.robbooker\\.com" }] },
  ],
};
