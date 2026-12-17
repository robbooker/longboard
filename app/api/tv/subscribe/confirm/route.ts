import { NextResponse, type NextRequest } from "next/server";
import { createChatAdminClient, requestOriginAllowed } from "@/lib/chatAdmin";
import { isTvHost, tvHref } from "@/lib/tv/host";
import { confirmTvSubscription, supabaseTvSubscriberStore, tvConfirmPagePath } from "@/lib/tv/subscribe";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const NO_STORE = { "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "X-Robots-Tag": "noindex" };
const MAX_BODY_CHARS = 2000;

const onTvHost = (req: NextRequest) => isTvHost(req.headers.get("host") ?? req.nextUrl.hostname);

/**
 * POST (the confirm page's button; form field t, or JSON {"t"}): confirms the address when the link
 * is good and less than 7 days old, then goes to the TV home with ?subscribe=confirmed | expired |
 * invalid | error (no token in that address), which the page shows as a short note.
 */
export async function POST(req: NextRequest) {
  const home = new URL(tvHref(onTvHost(req)), req.url);
  if (!requestOriginAllowed(req)) {
    home.searchParams.set("subscribe", "error");
    return NextResponse.redirect(home, { status: 303, headers: NO_STORE });
  }
  const raw = (await req.text().catch(() => "")).slice(0, MAX_BODY_CHARS);
  let token: unknown = null;
  if ((req.headers.get("content-type") ?? "").includes("application/json")) {
    try {
      const parsed = JSON.parse(raw) as { t?: unknown };
      token = parsed && typeof parsed === "object" ? parsed.t : null;
    } catch {
      token = null;
    }
  } else {
    token = new URLSearchParams(raw).get("t");
  }
  const db = createChatAdminClient();
  const result = await confirmTvSubscription(token, { store: db ? supabaseTvSubscriberStore(db) : null });
  home.searchParams.set("subscribe", result === "unavailable" ? "error" : result);
  return NextResponse.redirect(home, { status: 303, headers: NO_STORE });
}

/** GET only goes to the confirm page, so a mail scanner that opens the link confirms nobody. */
export async function GET(req: NextRequest) {
  const target = new URL(tvConfirmPagePath(onTvHost(req)), req.url);
  const token = req.nextUrl.searchParams.get("t");
  if (token) target.searchParams.set("t", token);
  return NextResponse.redirect(target, { status: 303, headers: NO_STORE });
}
