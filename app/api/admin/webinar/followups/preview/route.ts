import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { WEBINAR_FOLLOWUPS } from "@/lib/webinar/followups";
import { buildWebinarFollowupEmail, getFollowupDefinition } from "@/lib/webinar/followupEngine";
import { SECOND_PAYCHECK_WEBINAR, safeHttpsUrl } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAMPLE_PREVIEW_FIRST_NAME = "Alex";
const SAMPLE_PREVIEW_TOKEN = "0".repeat(64);
/** Looks like a real unsubscribe token but is made for nobody, so it never works. */
const SAMPLE_UNSUBSCRIBE_TOKEN = `00000000-0000-4000-8000-000000000000.${"A".repeat(43)}`;

const SAFE_HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

const noStore = { "Cache-Control": "no-store" };

/**
 * Admin preview of one follow-up for a made-up person (Alex): ?email=<key> renders the HTML,
 * &format=text shows the subject, inbox preview line and plain-text version.
 */
export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json({ error: auth.error }, { status: auth.status, headers: noStore });
  }

  const key = request.nextUrl.searchParams.get("email") ?? "";
  const definition = getFollowupDefinition(key);
  if (!definition) {
    return NextResponse.json(
      { error: "invalid_email", allowed: WEBINAR_FOLLOWUPS.map((d) => d.key) },
      { status: 400, headers: noStore },
    );
  }

  const offerUrl = safeHttpsUrl(SECOND_PAYCHECK_MEDIA.offerUrl);
  if (definition.buttonTarget === "offer" && !offerUrl) {
    return NextResponse.json({ error: "offer_url_missing" }, { status: 409, headers: noStore });
  }

  const mail = buildWebinarFollowupEmail(definition, {
    firstName: SAMPLE_PREVIEW_FIRST_NAME,
    watchToken: SAMPLE_PREVIEW_TOKEN,
    unsubscribeToken: SAMPLE_UNSUBSCRIBE_TOKEN,
    config: SECOND_PAYCHECK_WEBINAR,
    offerUrl,
  });

  if (request.nextUrl.searchParams.get("format") === "text") {
    const body = `Subject: ${mail.subject}\nPreview: ${definition.preview}\n\n${mail.text}\n`;
    return new NextResponse(body, {
      status: 200,
      headers: { ...SAFE_HTML_HEADERS, "Content-Type": "text/plain; charset=utf-8" },
    });
  }

  return new NextResponse(mail.html, { status: 200, headers: SAFE_HTML_HEADERS });
}
