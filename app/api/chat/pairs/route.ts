import { unstable_cache } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { polygonFetch } from "@/lib/polygon-api";
import { favorites } from "@/lib/pairs/favorites";
import { analyze, type Price } from "@/lib/pairs/stats";

export const dynamic = "force-dynamic";
const prices = unstable_cache(
  async (ticker: string, from: string, to: string) => {
    const { results } = await polygonFetch<{ results?: { t: number; c: number }[] }>(
      `/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=50000`,
    );
    const bars = results?.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.c) && p.c > 0);
    if (!bars?.length) throw Error("Prices unavailable");
    return bars.map(({ t, c }) => ({ date: new Date(t).toISOString().slice(0, 10), close: c }));
  },
  ["pairs-daily"],
  { revalidate: 3600 },
);

export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  const headers = { "Cache-Control": "no-store" };
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
  if (auth.apiToken || auth.agent || !isChatAdmin(auth))
    return NextResponse.json({ error: "not_found" }, { status: 404, headers });
  const date = new Date();
  const to = date.toISOString().slice(0, 10);
  date.setUTCFullYear(date.getUTCFullYear() - 3);
  const from = date.toISOString().slice(0, 10);
  const data = new Map<string, Price[]>();
  const symbols = new Set(favorites.flatMap((p) => [p.a, p.b]));
  await Promise.all(
    Array.from(symbols, async (symbol) => {
      try {
        data.set(symbol, await prices(symbol, from, to));
      } catch {
        /* Leave missing tickers out so the other pairs still load. */
      }
    }),
  );
  return NextResponse.json(
    favorites.map((pair) => ({ ...pair, stats: analyze(data.get(pair.a), data.get(pair.b)) })),
    { headers },
  );
}
