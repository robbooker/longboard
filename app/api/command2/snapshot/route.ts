import { NextResponse } from "next/server";
import { requireMarketMember } from "@/lib/marketMember";
import { getLatestMorningArchive } from "@/lib/morningArchive";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";

// Latest morning_email_archive row for signed-in members, like /command2
// itself. Service role inside getLatestMorningArchive() is required
// because the table has RLS on with no policies.
export async function GET() {
  const auth = await requireMarketMember();
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers: { "Cache-Control": "no-store" } });

  try {
    const snapshot = await getLatestMorningArchive();
    return NextResponse.json(snapshot, {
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
