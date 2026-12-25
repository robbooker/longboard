import type { ResearchBrief } from "@/types/research";

/** Formats a ResearchBrief into a compact multi-line string suitable for
 *  feeding into an LLM prompt. Same shape used by /api/analyze's Claude
 *  signal call and /api/research/run-daily's Claude ranking call — keeping
 *  them on one helper means both endpoints reason over identical inputs. */
export function briefToSummary(b: ResearchBrief): string {
  const lines: string[] = [`TICKER: ${b.ticker}`];

  if (b.market) {
    lines.push(`Company: ${b.market.companyName || "Unknown"}`);
    lines.push(`HQ: ${b.market.hqLocation || "Unknown"}`);
    lines.push(`Industry: ${b.market.sicDescription || "Unknown"}`);
    lines.push(`Price: $${b.market.price?.toFixed(2) ?? "?"} | Change today: ${b.market.todayChangePct?.toFixed(2) ?? "?"}%`);
    lines.push(`Market Cap: $${b.market.marketCap ? (b.market.marketCap / 1e6).toFixed(2) + "M" : "?"}`);
    lines.push(`Float: ${b.market.float ? (b.market.float / 1e6).toFixed(2) + "M shares" : "?"}`);
    lines.push(`Volume: ${b.market.volume ? (b.market.volume / 1e6).toFixed(2) + "M" : "?"}`);
    lines.push(`Prev Close: $${b.market.prevClose?.toFixed(2) ?? "?"}`);
  }

  if (b.fundamentals) {
    lines.push(`Filing: ${b.fundamentals.form || "?"} filed ${b.fundamentals.filingDate || "?"}`);
    lines.push(`Cash on hand: $${b.fundamentals.cashOnHand ? (b.fundamentals.cashOnHand / 1e6).toFixed(2) + "M" : "?"}`);
    lines.push(`Revenue: $${b.fundamentals.revenue ? (b.fundamentals.revenue / 1e6).toFixed(2) + "M" : "?"}`);
    lines.push(`Net Income: $${b.fundamentals.netIncome ? (b.fundamentals.netIncome / 1e6).toFixed(2) + "M" : "?"}`);
    lines.push(`Going Concern: ${b.fundamentals.goingConcern === null ? "Unknown" : b.fundamentals.goingConcern ? "YES" : "No"}`);
    lines.push(`Shelf Registration (S-3): ${b.fundamentals.hasShelfRegistration ? `Yes, filed ${b.fundamentals.shelfFilingDate}` : "None"}`);
  }

  if (b.news?.perplexitySummary) {
    lines.push(`News summary: ${b.news.perplexitySummary.slice(0, 500)}`);
  }

  return lines.join("\n");
}

/** The most briefs one analysis takes. The panel trims to this before sending and
 *  /api/analyze refuses anything larger, so the two always agree. */
export const MAX_ANALYZE_BRIEFS = 25;

/** Picks the briefs to send for analysis: the most recently researched ones, up to
 *  the limit, kept in the order the panel shows them. `leftOut` is how many older
 *  briefs were not sent, so the panel can say so. */
export function briefsForAnalysis(briefs: ResearchBrief[], limit: number = MAX_ANALYZE_BRIEFS): { send: ResearchBrief[]; leftOut: number } {
  if (briefs.length <= limit) return { send: briefs, leftOut: 0 };
  const time = (b: ResearchBrief) => {
    const ms = Date.parse(b.researchedAt);
    return Number.isNaN(ms) ? 0 : ms;
  };
  const newest = briefs
    .map((brief, index) => ({ brief, index }))
    .sort((a, b) => time(b.brief) - time(a.brief) || a.index - b.index)
    .slice(0, limit)
    .sort((a, b) => a.index - b.index)
    .map((entry) => entry.brief);
  return { send: newest, leftOut: briefs.length - newest.length };
}
