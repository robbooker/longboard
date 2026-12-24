import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { CLICK_ID_RE } from "@/lib/club/mondayReminders";
import { supabaseMondayStore } from "@/lib/club/mondayReminderStore";
import { chatUrl } from "@/lib/mail/mailer";
import { longboardSignInLink, validWelcomeToken, welcomeLink } from "@/lib/signInLinks";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

/**
 * The Monday reminders' button: /api/club/monday-reminders/click?c=<click id>[&t=<one-tap token>].
 * Records the first click on that member's email, then opens the Booker Stock Club room: through
 * the one-tap welcome page when the link carries a token (a signed-in member is sent straight on
 * to the room; the token is only used by the page's button, so a mail scanner can't spend it),
 * else through the Rob Booker sign-in. A bad or unknown click id still opens the room.
 */
export async function GET(request: NextRequest) {
  const clickId = request.nextUrl.searchParams.get("c") ?? "";
  const token = request.nextUrl.searchParams.get("t");
  if (CLICK_ID_RE.test(clickId)) {
    const db = createChatAdminClient();
    if (db) await supabaseMondayStore(db).recordClick(clickId.toLowerCase(), new Date().toISOString()).catch(() => false);
  }
  const target = validWelcomeToken(token) ? welcomeLink(token) : token === null ? longboardSignInLink() : `${chatUrl()}/chat?room=club`;
  const response = NextResponse.redirect(target, 302);
  response.headers.set("Cache-Control", "no-store");
  response.headers.set("Referrer-Policy", "no-referrer");
  return response;
}
