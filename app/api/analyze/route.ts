import { NextRequest, NextResponse } from "next/server";
import type { ResearchBrief, StockAnalysis, AnalysisResult } from "@/types/research";
import { briefToSummary, MAX_ANALYZE_BRIEFS } from "@/lib/research-format";
import { requireUser } from "@/lib/auth";

// Backstop only. The research panel keeps every brief from the last 4 hours but sends
// just the most recent MAX_ANALYZE_BRIEFS (briefsForAnalysis), so a member never reaches this.
const MAX_BRIEFS = MAX_ANALYZE_BRIEFS;
const MAX_PROMPT_CHARS = 60_000;

export async function POST(request: NextRequest) {
  const auth = await requireUser(request);
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status });

  const apiKey = process.env.ANTHROPIC_API_KEY;
  if (!apiKey) {
    return NextResponse.json(
      { error: "ANTHROPIC_API_KEY not configured" },
      { status: 500 }
    );
  }

  const body = (await request.json().catch(() => null)) as { briefs?: ResearchBrief[] } | null;
  const briefs = body?.briefs;

  if (!Array.isArray(briefs) || briefs.length === 0) {
    return NextResponse.json(
      { error: "No research briefs provided" },
      { status: 400 }
    );
  }
  if (briefs.length > MAX_BRIEFS) {
    return NextResponse.json({ error: "Too many research briefs" }, { status: 413 });
  }

  let stockSummaries: string;
  try {
    stockSummaries = briefs.map(briefToSummary).join("\n\n---\n\n");
  } catch {
    return NextResponse.json({ error: "Invalid research briefs" }, { status: 400 });
  }
  if (stockSummaries.length > MAX_PROMPT_CHARS) {
    return NextResponse.json({ error: "Research briefs too large" }, { status: 413 });
  }

  const prompt = `You are a stock trading analyst assistant. You are analyzing today's top gaining stocks for a day trader who focuses on momentum plays.

Here are the research briefs for ${briefs.length} stocks:

${stockSummaries}

Based on this data, analyze each stock and provide:
1. A signal: "buy" (good momentum play with favorable risk/reward), "hold" (watch but don't enter), or "avoid" (too risky, red flags)
2. A realistic target price for today/tomorrow based on the current momentum, support/resistance, and float
3. A stop loss price (where to cut losses)
4. Brief reasoning (1-2 sentences max)

Then pick the single best stock (the "top pick") — the one with the best risk/reward for a momentum trade today.

IMPORTANT FACTORS TO CONSIDER:
- Low float + high volume = potential squeeze, good for momentum
- Going concern = major red flag, company may go bankrupt
- Shelf registration (S-3) = company can dilute at any time, be cautious
- Cash on hand vs burn rate — if cash is very low, offering risk is high
- News catalyst strength — earnings beat, FDA approval, contract win are strong; no catalyst = risky
- Current % gain — stocks up 100%+ may be extended, look for ones with room to run

Respond with ONLY valid JSON in this exact format:
{
  "topPick": "TICKER",
  "summary": "One sentence overall summary of the analysis",
  "analyses": [
    {
      "ticker": "TICKER",
      "signal": "buy",
      "targetPrice": 5.50,
      "stopPrice": 3.80,
      "reasoning": "Brief reasoning here"
    }
  ]
}`;

  try {
    const res = await fetch("https://api.anthropic.com/v1/messages", {
      method: "POST",
      headers: {
        "x-api-key": apiKey,
        "anthropic-version": "2023-06-01",
        "Content-Type": "application/json",
      },
      body: JSON.stringify({
        model: "claude-sonnet-4-6",
        max_tokens: 4096,
        messages: [
          { role: "user", content: prompt },
        ],
      }),
    });

    if (!res.ok) {
      const errBody = await res.text();
      throw new Error(`Anthropic API returned ${res.status}: ${errBody}`);
    }

    const data = await res.json();
    const text = data.content?.[0]?.text;

    if (!text) throw new Error("No response text from Claude");

    // Parse JSON from Claude's response
    const jsonMatch = text.match(/\{[\s\S]*\}/);
    if (!jsonMatch) throw new Error("Could not parse JSON from Claude response");

    const parsed = JSON.parse(jsonMatch[0]);

    const result: AnalysisResult = {
      topPick: parsed.topPick || null,
      analyses: (parsed.analyses || []).map((a: any) => ({
        ticker: a.ticker,
        signal: a.signal,
        targetPrice: a.targetPrice ?? null,
        stopPrice: a.stopPrice ?? null,
        reasoning: a.reasoning || "",
      })),
      summary: parsed.summary || "",
      analyzedAt: new Date().toISOString(),
    };

    return NextResponse.json(result);
  } catch (err) {
    const message = err instanceof Error ? err.message : "Analysis failed";
    console.error("Claude analysis error:", message);
    return NextResponse.json({ error: message }, { status: 500 });
  }
}
