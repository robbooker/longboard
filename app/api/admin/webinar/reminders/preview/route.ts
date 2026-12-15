import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import {
  WEBINAR_REMINDER_KEYS,
  buildWebinarReminderEmail,
  isWebinarReminderKey,
} from "@/lib/webinar/reminders";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const SAMPLE_PREVIEW_FIRST_NAME = "Alex";
const SAMPLE_PREVIEW_TOKEN = "0".repeat(64);

const SAFE_HTML_HEADERS = {
  "Content-Type": "text/html; charset=utf-8",
  "Cache-Control": "no-store",
  "Referrer-Policy": "no-referrer",
  "X-Robots-Tag": "noindex, nofollow",
  "X-Content-Type-Options": "nosniff",
  "Content-Security-Policy":
    "default-src 'none'; style-src 'unsafe-inline'; base-uri 'none'; form-action 'none'; frame-ancestors 'none'",
};

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) {
    return NextResponse.json(
      { error: auth.error },
      { status: auth.status, headers: { "Cache-Control": "no-store" } },
    );
  }

  const reminder = request.nextUrl.searchParams.get("reminder");
  if (!isWebinarReminderKey(reminder)) {
    return NextResponse.json(
      { error: "invalid_reminder", allowed: WEBINAR_REMINDER_KEYS },
      { status: 400, headers: { "Cache-Control": "no-store" } },
    );
  }

  const mail = buildWebinarReminderEmail(
    reminder,
    SAMPLE_PREVIEW_FIRST_NAME,
    SECOND_PAYCHECK_WEBINAR,
    SAMPLE_PREVIEW_TOKEN,
  );

  return new NextResponse(mail.html, {
    status: 200,
    headers: SAFE_HTML_HEADERS,
  });
}
