import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { createChatAdminClient } from "@/lib/chatAdmin";
import {
  loadWebinarAdminData,
  toClientPayload,
  toCsv,
  toEasternDateKey,
} from "@/lib/webinar/adminStats";
import { SECOND_PAYCHECK_WEBINAR } from "@/lib/webinar/secondPaycheck";
import { SECOND_PAYCHECK_MEDIA } from "@/lib/webinar/secondPaycheckMedia";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

const json = (body: unknown, status = 200) =>
  NextResponse.json(body, { status, headers: { "Cache-Control": "no-store" } });

export async function GET(request: NextRequest) {
  const auth = await requireAdmin(request);
  if (!auth.ok) return json({ error: auth.error }, auth.status);

  const db = createChatAdminClient();
  if (!db) return json({ error: "unavailable" }, 503);

  const nowIso = new Date().toISOString();

  let data;
  try {
    data = await loadWebinarAdminData(db, SECOND_PAYCHECK_WEBINAR, {
      offerAtSeconds: SECOND_PAYCHECK_MEDIA.offerAtSeconds,
      nowIso,
    });
  } catch (err) {
    console.error(
      "[api/admin/webinar-registrations] load failed:",
      err instanceof Error ? err.message : "unknown_error",
    );
    return json({ error: "unavailable" }, 503);
  }

  const format = request.nextUrl.searchParams.get("format");
  if (format === "csv") {
    const safeSlug = data.webinar.slug.replace(/[^a-z0-9-]/gi, "") || "webinar";
    const dateStamp = toEasternDateKey(nowIso) ?? nowIso.slice(0, 10);
    const filename = `webinar-registrations-${safeSlug}-${dateStamp}.csv`;
    const csv = toCsv(data.rows);
    return new NextResponse(csv, {
      status: 200,
      headers: {
        "Content-Type": "text/csv; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  }

  return json(toClientPayload(data));
}
