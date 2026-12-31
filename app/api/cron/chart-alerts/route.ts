import { NextResponse } from "next/server";
import { watchAlerts } from "@/lib/liveChart/alerts.server";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 90;

export async function GET(req: Request) {
  const secret = process.env.CRON_SECRET;
  if (!secret || req.headers.get("authorization") !== `Bearer ${secret}`)
    return NextResponse.json({ error: "unauthorized" }, { status: 401 });
  await watchAlerts();
  return NextResponse.json({ ok: true }, { headers: { "Cache-Control": "no-store" } });
}
