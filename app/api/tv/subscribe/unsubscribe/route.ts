import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { isTvHost } from "@/lib/tv/host";
import { supabaseTvSubscriberStore, tvUnsubscribePagePath, unsubscribeFromTv } from "@/lib/tv/subscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
const MAX_BODY_CHARS = 2000;

const pagePath = (req: NextRequest) => tvUnsubscribePagePath(isTvHost(req.headers.get("host") ?? req.nextUrl.hostname));

/**
 * POST: stop the TV's emails. Used three ways, all with the subscriber's token:
 *  - mail apps' one-click unsubscribe (List-Unsubscribe-Post; token in ?t=, body
 *    "List-Unsubscribe=One-Click");
 *  - the unsubscribe page's button (form fields t and from=page: answered with a redirect back);
 *  - a JSON body {"t": "..."}.
 * GET only goes to the page, so a link checker that opens the address changes nothing.
 */
export async function POST(req: NextRequest) {
  const raw = (await req.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
  const contentType = req.headers.get("content-type") ?? "";
  let token: unknown = req.nextUrl.searchParams.get("t");
  let fromPage = false;
  if (contentType.includes("application/json")) {
    try {
      const parsed = JSON.parse(raw) as { t?: unknown };
      if (parsed && typeof parsed === "object" && parsed.t !== undefined) token = parsed.t;
    } catch {
      // Not JSON: the token in the address.
    }
  } else if (raw) {
    const form = new URLSearchParams(raw);
    if (form.get("t")) token = form.get("t");
    fromPage = form.get("from") === "page";
  }
  const db = createChatAdminClient();
  const reply = await unsubscribeFromTv(token, { store: db ? supabaseTvSubscriberStore(db) : null });
  if (fromPage) {
    const target = new URL(pagePath(req), req.url);
    if (reply.body.ok) target.searchParams.set("done", "1");
    else {
      if (typeof token === "string") target.searchParams.set("t", token);
      target.searchParams.set("failed", reply.body.error);
    }
    return NextResponse.redirect(target, { status: 303, headers: NO_STORE });
  }
  return NextResponse.json(reply.body, { status: reply.status, headers: NO_STORE });
}

export async function GET(req: NextRequest) {
  const target = new URL(pagePath(req), req.url);
  const token = req.nextUrl.searchParams.get("t");
  if (token) target.searchParams.set("t", token);
  return NextResponse.redirect(target, { status: 303, headers: NO_STORE });
}
