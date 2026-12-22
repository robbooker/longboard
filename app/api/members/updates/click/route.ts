import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { CLICK_ID_RE, memberUpdateClickTarget, supabaseMemberUpdateStore } from "@/lib/members/memberUpdates";
import { validWelcomeToken } from "@/lib/members/welcome";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * A member update email's button: /api/members/updates/click?u=<update key>&c=<click id>[&t=<one-tap token>].
 * Records the first click on that member's email, then opens the update's page (for the first
 * update, the Free Willy page): through the one-tap welcome page when the link carries a token (a
 * signed-in member is sent straight on to the page; the token is only used by that page's button,
 * so a mail scanner can't spend it), else through the Rob Booker sign-in. A bad or unknown click id
 * still opens the page; an unknown update opens the club room.
 */
export async function GET(request: NextRequest) {
  const clickId = request.nextUrl.searchParams.get("c") ?? "";
  const token = request.nextUrl.searchParams.get("t");
  if (CLICK_ID_RE.test(clickId)) {
    const db = createChatAdminClient();
    if (db) await supabaseMemberUpdateStore(db).recordClick(clickId.toLowerCase(), new Date().toISOString()).catch(() => false);
  }
  const response = NextResponse.redirect(memberUpdateClickTarget(request.nextUrl.searchParams.get("u"), token, validWelcomeToken), 302);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
