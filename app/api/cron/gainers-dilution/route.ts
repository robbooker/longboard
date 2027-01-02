import { NextRequest, NextResponse } from "next/server";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { easternDay } from "@/lib/chatGainersFacts";
import { enabled } from "@/lib/gainersDilution/config";
import { readTicker, type Candidate } from "@/lib/gainersDilution/reader";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

export async function GET(req: NextRequest) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  const headers = { "Cache-Control": "no-store" };
  if (!enabled()) return NextResponse.json({ ran: false, why: "off" }, { headers });
  const db = createChatAdminClient();
  if (!db) return NextResponse.json({ ran: false, why: "unavailable" }, { headers });
  const today = easternDay();
  const { data, error } = await db.rpc("gainers_dilution_queue", { p_day: today });
  if (error) return NextResponse.json({ ran: false }, { status: 503, headers });
  const results = [];
  const start = Date.now();
  for (const row of (data as Candidate[]).slice(0, 3)) {
    if (Date.now() - start > 140000) break;
    const result = await readTicker(db, row, today);
    results.push(result);
    if (result === "blocked") break;
  }
  return NextResponse.json({ ran: true, results }, { headers });
}
