import { NextResponse } from "next/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * #582: the address TradeZero sends a member back to after they sign in on TradeZero's side.
 *
 * Connecting a TradeZero account is not switched on yet, so this page only says so. It is here now
 * because TradeZero needs the exact return address before they can set the connection up.
 *
 * Whatever TradeZero puts in the address (a sign-in code, a state value, an error) is a secret or
 * may become one. Until the real connection is built, this route does not read it, store it, log
 * it or show it. The page is never cached, sends no referrer, and loads nothing from anywhere else,
 * so the address cannot leak to another site.
 */
const PAGE = `<!doctype html>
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
<h1>You're back from TradeZero</h1>
<p>Connecting a TradeZero account to Rob Booker Chat isn't switched on yet. Nothing was saved, and nothing has changed in your TradeZero account.</p>
<a href="/chat">Back to Rob Booker Chat</a>
</main>
</body>
</html>`;

export function GET() {
  return new NextResponse(PAGE, {
    status: 200,
    headers: {
      "Content-Type": "text/html; charset=utf-8",
      "Cache-Control": "no-store",
      "Referrer-Policy": "no-referrer",
      "X-Robots-Tag": "noindex, nofollow",
      "X-Content-Type-Options": "nosniff",
      "Content-Security-Policy": "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
    },
  });
}
