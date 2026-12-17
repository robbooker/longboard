import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { isTvHost, tvHref } from "@/lib/tv/host";
import { confirmTvSubscription, supabaseTvSubscriberStore } from "@/lib/tv/subscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };

/**
 * The confirm link in the sign-up email. Confirms the address (when the link is good and less than
 * 7 days old), then goes to the TV home with ?subscribe=confirmed | expired | invalid | error, which
 * the page shows as a short note.
 */
export async function GET(req: NextRequest) {
  const db = createChatAdminClient();
  const result = await confirmTvSubscription(req.nextUrl.searchParams.get("t"), { store: db ? supabaseTvSubscriberStore(db) : null });
  const onTvHost = isTvHost(req.headers.get("host") ?? req.nextUrl.hostname);
  const target = new URL(tvHref(onTvHost), req.url);
  target.searchParams.set("subscribe", result === "unavailable" ? "error" : result);
  return NextResponse.redirect(target, { status: 303, headers: NO_STORE });
}
