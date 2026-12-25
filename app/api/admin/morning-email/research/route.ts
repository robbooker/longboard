import { NextRequest, NextResponse } from "next/server";
import { requireAdmin } from "@/lib/auth";
import { enrichStocks } from "@/lib/morning-email/research";
import { researchStockWithClaude } from "@/lib/morning-email/claude-research";
import { plainErrorBody } from "@/lib/plainError";
import type { MorningEmailStock, QaMessage } from "@/lib/morning-email/types";

export const runtime = "nodejs";
export const dynamic = "force-dynamic";
export const maxDuration = 300;

function selectedEngine(): "claude" | "legacy" {
  return process.env.RESEARCH_ENGINE === "legacy" ? "legacy" : "claude";
}

export async function POST(req: NextRequest) {
  const auth = await requireAdmin(req);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  let body: { stocks?: MorningEmailStock[] } = {};
  try {
    body = await req.json();
  } catch {
    return NextResponse.json({ error: "invalid_json" }, { status: 400 });
  }

  const stocks = Array.isArray(body.stocks) ? body.stocks : [];
  if (stocks.length === 0) {
    return NextResponse.json(
      { stocks: [], qa: [{ level: "error", message: "No stocks provided. Run Scan Polygon first." }] },
      { status: 400 },
    );
  }

  const engine = selectedEngine();

  if (engine === "legacy") {
    try {
      const result = await enrichStocks(stocks);
      result.qa.unshift({ level: "ok", message: "RESEARCH_ENGINE=legacy — using OpenAI synthesis path." });
      return NextResponse.json(result);
    } catch (e) {
      return NextResponse.json(
        { stocks, qa: [{ level: "error", message: `Research failed. ${plainErrorBody("admin/morning-email/research", "legacy_research_failed", e).message}` }] },
        { status: 500 },
      );
    }
  }

  try {
    const outcomes = await Promise.all(stocks.map((s) => researchStockWithClaude(s)));
    const enriched = outcomes.map((o) => o.stock);
    const qa: QaMessage[] = [
      { level: "ok", message: `Researched ${enriched.length} ticker${enriched.length === 1 ? "" : "s"} via Claude Opus 4.7 web search.` },
    ];
    for (const o of outcomes) qa.push(...o.qa);
    return NextResponse.json({ stocks: enriched, qa });
  } catch (e) {
    plainErrorBody("admin/morning-email/research", "claude_research_failed", e);
    try {
      const result = await enrichStocks(stocks);
      result.qa.unshift({ level: "warning", message: "Claude research path failed (the reason is in the server log); fell back to legacy pipeline." });
      return NextResponse.json(result);
    } catch (e2) {
      return NextResponse.json(
        { stocks, qa: [{ level: "error", message: `Both research paths failed. ${plainErrorBody("admin/morning-email/research", "legacy_research_failed", e2).message}` }] },
        { status: 500 },
      );
    }
  }
}
