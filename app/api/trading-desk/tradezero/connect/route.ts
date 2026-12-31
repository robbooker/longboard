// #612 Starts TradeZero OAuth authorization code flow (Paper or Live).
// Gate: canConnectTradeZero(auth) — returns the same 404 as the Trading Desk for everyone else.
import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { appOrigin } from "@/lib/chatOrigins";
import {
  TRADEZERO_STATE_COOKIE,
  TRADEZERO_STATE_TTL_MS,
  buildTradeZeroAuthorizeUrl,
  canConnectTradeZero,
  generateOAuthState,
  parseTradeZeroEnv,
  readTradeZeroRelayConfig,
  signTradeZeroStateCookie,
  tradeZeroStateCookieOptions,
} from "@/lib/tradeZeroConnect";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "private, no-store" } });

export async function GET(request: NextRequest) {
  const config = readTradeZeroRelayConfig();
  if (!config) return json({ error: "not_found" }, 404);

  const auth = await requireChatUser(request);
  if (!auth.ok || !canConnectTradeZero(auth)) return json({ error: "not_found" }, 404);

  // This GET starts a sign-in, so another site must not be able to send someone into it. The
  // browser's own Sec-Fetch-Site (a page cannot set it) is "same-origin" for the desk's Connect and
  // Reconnect links and "none" for a typed address or bookmark; anything else (a link, form, frame
  // or script on another site) goes back to the desk, where the button is. Browsers that send no
  // such header (Safari before 16.4) are let through as before.
  const fetchSite = request.headers.get("sec-fetch-site");
  if (fetchSite && fetchSite !== "same-origin" && fetchSite !== "none") {
    return new NextResponse(null, {
      status: 303,
      headers: { Location: "/chat?page=trading-desk", "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }

  // TradeZero sends people back to the one address registered with it, and the state cookie below
  // must be there. On the app's other address, open the desk at the registered one instead.
  const registered = appOrigin(new URL(config.redirectUri).origin);
  if (registered && appOrigin(request.nextUrl.origin) && request.nextUrl.origin !== registered) {
    return new NextResponse(null, {
      status: 303,
      headers: { Location: `${registered}/chat?page=trading-desk`, "Cache-Control": "no-store", "Referrer-Policy": "no-referrer" },
    });
  }

  const env = parseTradeZeroEnv(request.nextUrl.searchParams.get("env"));
  if (!env) return json({ error: "invalid_env" }, 400);

  const state = generateOAuthState();
  const expiresAt = Date.now() + TRADEZERO_STATE_TTL_MS;
  const cookieValue = signTradeZeroStateCookie(
    { state, env, userId: auth.user.id, expiresAt },
    config.sharedKey,
  );
  const authorizeUrl = buildTradeZeroAuthorizeUrl({
    env,
    state,
    redirectUri: config.redirectUri,
  });

  const response = new NextResponse(null, {
    status: 302,
    headers: {
      Location: authorizeUrl,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
  response.cookies.set(TRADEZERO_STATE_COOKIE, cookieValue, tradeZeroStateCookieOptions(config.redirectUri));
  return response;
}
