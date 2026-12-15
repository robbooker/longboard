// #612 TradeZero OAuth callback: verifies the signed state cookie, clears it, exchanges the
// 30-second authorization code through the fixed-IP relay immediately, stores the sealed token,
// and redirects back to the chat with the Trading Desk open.
// Never logs, stores, or renders the authorization code, state, or any token.
import { NextRequest, NextResponse } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import {
  TRADEZERO_STATE_COOKIE,
  TRADEZERO_STATE_COOKIE_PATH,
  canConnectTradeZero,
  readTradeZeroRelayConfig,
  verifyTradeZeroStateCookie,
} from "@/lib/tradeZeroConnect";
import { invalidateTradeZeroDeskCache } from "@/lib/tradeZeroDesk";
import { tradingDeskSlowDown } from "@/lib/tradeZeroRateGuard";
import { exchangeTradeZeroCode } from "@/lib/tradeZeroRelay";
import { upsertTradeZeroConnection } from "@/lib/tradeZeroStore";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const DESK_RETURN_PATH = "/chat?page=trading-desk";

const SAFE_HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

function clearStateCookie(response: NextResponse) {
  response.cookies.set(TRADEZERO_STATE_COOKIE, "", {
    httpOnly: true,
    secure: process.env.NODE_ENV !== "development",
    sameSite: "lax",
    path: TRADEZERO_STATE_COOKIE_PATH,
    maxAge: 0,
  });
  return response;
}

function renderStatusPage(heading: string, message: string, status = 400): NextResponse {
  const html = `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<meta name="robots" content="noindex, nofollow">
<meta name="referrer" content="no-referrer">
<title>TradeZero · Rob Booker Chat</title>
<style>
body{margin:0;min-height:100vh;display:grid;place-items:center;background:#0d1914;color:#e8f1ec;font:16px/1.5 system-ui,-apple-system,"Segoe UI",sans-serif}
main{max-width:30rem;padding:2rem 1.25rem;text-align:center}
h1{margin:0 0 .75rem;font-size:1.5rem;line-height:1.25}
p{margin:0 0 1.5rem;color:#b6c7bd}
a{display:inline-block;padding:.8rem 1.4rem;min-height:44px;box-sizing:border-box;border-radius:10px;background:#6fd89a;color:#0d1914;font-weight:700;text-decoration:none}
a:hover{background:#8ae3ae}
</style>
</head>
<body>
<main>
<h1>${heading}</h1>
<p>${message}</p>
<a href="${DESK_RETURN_PATH}">Back to Trading Desk</a>
</main>
</body>
</html>`;
  return clearStateCookie(new NextResponse(html, { status, headers: SAFE_HTML_HEADERS }));
}

export async function GET(request: NextRequest) {
  const config = readTradeZeroRelayConfig();
  if (!config) {
    return renderStatusPage(
      "TradeZero isn't connected",
      "Connecting a TradeZero account isn't configured right now. Nothing was saved.",
      503,
    );
  }

  const auth = await requireChatUser(request);
  if (!auth.ok || !canConnectTradeZero(auth)) {
    return renderStatusPage(
      "TradeZero isn't connected",
      "Please sign in to Rob Booker Chat before connecting a TradeZero account. Nothing was saved.",
      403,
    );
  }

  // Flood protection (lib/tradeZeroRateGuard.ts): the code exchange below is a relay call.
  if (tradingDeskSlowDown(auth.user.id)) {
    return renderStatusPage("Too many requests at once", "Try again in a moment. Nothing was saved.", 429);
  }

  const params = request.nextUrl.searchParams;
  if (params.has("error")) {
    return renderStatusPage(
      "TradeZero sign-in cancelled",
      "TradeZero didn't complete the sign-in. Nothing was saved, and nothing has changed in your TradeZero account.",
      400,
    );
  }

  const code = params.get("code")?.trim() ?? "";
  const state = params.get("state")?.trim() ?? "";
  const cookieValue = request.cookies.get(TRADEZERO_STATE_COOKIE)?.value;

  const stateCheck = verifyTradeZeroStateCookie({
    cookieValue,
    expectedState: state,
    expectedUserId: auth.user.id,
    secret: config.sharedKey,
  });

  if (!stateCheck.ok || !code || code.length > 2048) {
    const expired = !stateCheck.ok && stateCheck.reason === "expired";
    return renderStatusPage(
      expired ? "Sign-in link expired" : "Couldn't verify TradeZero sign-in",
      expired
        ? "That sign-in took too long and expired. Head back to the Trading Desk and try connecting again."
        : "Your sign-in session couldn't be verified. Nothing was saved. Please start again from the Trading Desk.",
      400,
    );
  }

  // Code is valid for 30 seconds: exchange it immediately server-side through the relay.
  const exchanged = await exchangeTradeZeroCode(
    {
      code,
      env: stateCheck.payload.env,
      redirectUri: config.redirectUri,
    },
    { config },
  );

  if (!exchanged.ok) {
    return renderStatusPage(
      "Couldn't finish connecting",
      "We couldn't complete the sign-in with TradeZero. Nothing was saved — please try connecting again.",
      502,
    );
  }

  const saved = await upsertTradeZeroConnection({
    userId: auth.user.id,
    env: stateCheck.payload.env,
    sealed: exchanged.sealed,
    accessExpiresAtMs: exchanged.accessExpiresAt,
    accountId: null,
    status: "connected",
  });

  if (saved !== "saved") {
    return renderStatusPage(
      "Couldn't save your connection",
      "Your TradeZero sign-in worked, but the chat server couldn't save it right now. Please try again shortly.",
      503,
    );
  }

  invalidateTradeZeroDeskCache(auth.user.id);

  const redirect = new NextResponse(null, {
    status: 302,
    headers: {
      Location: DESK_RETURN_PATH,
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
    },
  });
  return clearStateCookie(redirect);
}
