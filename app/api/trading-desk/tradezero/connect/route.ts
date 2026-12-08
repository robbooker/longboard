// #612 Starts TradeZero OAuth authorization code flow (Paper or Live).
// Gate: canConnectTradeZero(auth) — returns the same 404 as the Trading Desk for everyone else.
import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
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
