import { unstable_cache } from "next/cache";
import { NextResponse, type NextRequest } from "next/server";
import { requireChatUser } from "@/lib/chatAuth";
import { isChatAdmin } from "@/lib/chatRole";
import { polygonFetch } from "@/lib/polygon-api";
import { isUsMarketEarlyClose, isUsMarketHoliday } from "@/lib/marketCalendar";
import { pack } from "@/lib/pairs/payload";
import { favorites } from "@/lib/pairs/favorites";
import { analyze, type Price } from "@/lib/pairs/stats";

export const dynamic = "force-dynamic";
const prices = unstable_cache(
  async (ticker: string, from: string, to: string) => {
    const { results } = await polygonFetch<{ results?: { t: number; c: number }[] }>(
      `/v2/aggs/ticker/${encodeURIComponent(ticker)}/range/1/day/${from}/${to}?adjusted=true&sort=asc&limit=50000`,
    );
    const end = Date.parse(to) + 86400000;
    const bars = results?.filter((p) => Number.isFinite(p.t) && Number.isFinite(p.c) && p.c > 0 && p.t < end);
    if (!bars?.length) throw Error("Prices unavailable");
    return bars.map(({ t, c }) => ({ date: new Date(t).toISOString().slice(0, 10), close: c }));
  },
  ["pairs-daily-closed"],
  { revalidate: 3600 },
);

const previousDay = (day: string) => new Date(Date.parse(day) - 86400000).toISOString().slice(0, 10);

function stockThrough(now: Date) {
  const local = new Intl.DateTimeFormat("sv-SE", {
    timeZone: "America/New_York",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    hourCycle: "h23",
  }).formatToParts(now);
  const part = (name: string) => local.find((p) => p.type === name)!.value;
  const day = [part("year"), part("month"), part("day")].join("-");
  const close = isUsMarketEarlyClose(day) ? 13 : 16;
  return Number(part("hour")) < close || isUsMarketHoliday(day) || [0, 6].includes(new Date(day).getUTCDay())
    ? previousDay(day)
    : day;
}

function safeMessage(error: unknown) {
  if (!(error instanceof Error)) return "Prices unavailable";
  // The service can echo request credentials in an arbitrary response body.
  const message = error.message
    .replace(/(returned \d{3}):[\s\S]*/, "$1")
    .replace(/\?[\s\S]*?(?= returned | timed out |$)/g, "");
  const key = process.env.POLYGON_API_KEY;
  if (!key) return message;
  return message.replaceAll(key, "[redacted]").replaceAll(encodeURIComponent(key), "[redacted]");
}

export async function GET(req: NextRequest) {
  const auth = await requireChatUser(req, undefined, { fresh: true });
  const headers = { "Cache-Control": "no-store" };
  if (!auth.ok) return NextResponse.json({ error: auth.error }, { status: auth.status, headers });
  if (auth.apiToken || auth.agent || !isChatAdmin(auth))
    return NextResponse.json({ error: "not_found" }, { status: 404, headers });
  const date = new Date();
  const to = date.toISOString().slice(0, 10);
  const stocks = stockThrough(date);
  const utc = previousDay(to);
  date.setUTCFullYear(date.getUTCFullYear() - 3);
  const from = date.toISOString().slice(0, 10);
  const data = new Map<string, Price[]>();
  const symbols = new Set(favorites.flatMap((p) => [p.a, p.b]));
  await Promise.all(
    Array.from(symbols, async (symbol) => {
      try {
        const through = /^(C|X):/.test(symbol) ? utc : stocks;
        data.set(symbol, await prices(symbol, from, through));
      } catch (error) {
        console.warn("Pairs prices", symbol, safeMessage(error));
      }
    }),
  );
  const rows = favorites.map((pair) => ({
    ...pair,
    stats: analyze(data.get(pair.a), data.get(pair.b), pair),
  }));
  return new NextResponse(pack(rows), { headers: { ...headers, "Content-Type": "application/json" } });
}
