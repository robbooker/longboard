import { NextRequest, NextResponse } from "next/server";
import { requireUser } from "@/lib/auth";
import { fetchResearchBrief } from "@/lib/research-brief";

const TICKER_PATTERN = /^[A-Z][A-Z0-9.-]{0,9}$/;

// Signed-in members only: each call spends paid research and market-data lookups.
export async function GET(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const ticker = request.nextUrl.searchParams.get("ticker")?.trim().toUpperCase();

  if (!ticker) {
    return NextResponse.json(
      { error: "Missing ticker parameter" },
      { status: 400 }
    );
  }
  if (!TICKER_PATTERN.test(ticker)) {
    return NextResponse.json({ error: "Invalid ticker parameter" }, { status: 400 });
  }

  const brief = await fetchResearchBrief(ticker);
  return NextResponse.json(brief);
}
