import { NextResponse } from "next/server";
import { requireMarketMember } from "@/lib/marketMember";
import { getLatestMorningArchiveWeekSummary } from "@/lib/morningArchive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Members-only aggregate of the same reports shown on /command2. The
// service selects the latest saved version for each weekday, so price-refresh
// archive rows do not inflate the weekend totals.
export async function GET() {
  const auth = await requireMarketMember();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "Cache-Control": "no-store" } });

  try {
    const summary = await getLatestMorningArchiveWeekSummary();
    return NextResponse.json(summary, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (e) {
    const msg = e instanceof Error ? e.message : "unknown";
    return NextResponse.json({ error: msg }, {
      status: 500,
      headers: { "Cache-Control": "no-store" },
    });
  }
}
