import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { publishRoomEventAfterResponse } from "@/lib/chatRealtimePublish";
import { runPostcards } from "@/lib/shortSellerPostcards/server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 120;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret) return NextResponse.json({ error: "cron_secret_not_configured" }, { status: 500 });
  if (req.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  if (process.env.SHORT_SELLER_POSTCARDS !== "on") return NextResponse.json({ status: "skipped" });
  const db = createChatAdminClient();
  if (!db) return NextResponse.json({ error: "postcards_unavailable" }, { status: 503 });
  try {
    const posted = await runPostcards(db);
    if (posted) publishRoomEventAfterResponse("shortscout", { kind: "changed", topics: ["history"] });
    return NextResponse.json({ status: posted ? "posted" : "skipped" });
  } catch {
    return NextResponse.json({ error: "postcards_unavailable" }, { status: 503 });
  }
}
