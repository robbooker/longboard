import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { PROMO_UNSUBSCRIBE_PAGE_PATH, supabasePromoUnsubscribeStore, unsubscribeFromPromos } from "@/lib/members/promoUnsubscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
const MAX_BODY_CHARS = 2000;

/**
 * POST: opt a member out of promotional emails (Liz, 12-18). Used three ways, all with the signed
 * token (lib/members/promoUnsubscribe.ts), the same as the webinar unsubscribe:
 *  - mail apps' one-click unsubscribe (RFC 8058 List-Unsubscribe-Post, token in ?t=, body
 *    "List-Unsubscribe=One-Click");
 *  - the /members/unsubscribe page (JSON body {"t": "..."});
 *  - the page's no-script button (form field t, plus from=page: answered with a redirect back).
 * GET only redirects to the page, so a link checker that opens the address changes nothing.
 */
export async function POST(request: NextRequest) {
  const raw = (await request.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
  const contentType = request.headers.get("content-type") ?? "";
  let token: unknown = request.nextUrl.searchParams.get("t");
  let fromPage = false;
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(raw) as { t?: unknown };
      if (parsed && typeof parsed === "object" && parsed.t !== undefined) token = parsed.t;
    } catch {
      // Not JSON: fall back to the token in the address.
    }
  } else if (raw) {
    const form = new URLSearchParams(raw);
    if (form.get("t")) token = form.get("t");
    fromPage = form.get("from") === "page";
  }

  const db = createChatAdminClient();
  const reply = await unsubscribeFromPromos(token, { store: db ? supabasePromoUnsubscribeStore(db) : null });

  if (fromPage) {
    const target = new URL(PROMO_UNSUBSCRIBE_PAGE_PATH, request.url);
    if (reply.body.ok) target.searchParams.set("done", "1");
    else {
      if (typeof token === "string") target.searchParams.set("t", token);
      target.searchParams.set("failed", reply.body.error);
    }
    return NextResponse.redirect(target, { status: 303, headers: NO_STORE });
  }
  return NextResponse.json(reply.body, { status: reply.status, headers: NO_STORE });
}

export async function GET(request: NextRequest) {
  const target = new URL(PROMO_UNSUBSCRIBE_PAGE_PATH, request.url);
  const token = request.nextUrl.searchParams.get("t");
  if (token) target.searchParams.set("t", token);
  return NextResponse.redirect(target, { status: 303, headers: NO_STORE });
}
