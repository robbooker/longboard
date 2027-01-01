import type { SupabaseClient } from "@supabase/supabase-js";
import { easternDay, gainersRowLeftOff, type GainersTableDbRow } from "@/lib/chatGainersFacts";
import { isUsMarketHoliday, usMarketCalendarCovers } from "@/lib/marketCalendar";
import { gainersSnapshots } from "@/lib/marketQuotes";
import { nyClockToUtcMs, polygonGet } from "@/lib/polygon/client";
import { closingTime } from "@/lib/postcards/calendar";
import { postcardBody } from "@/lib/postcards/card";
import { nextPostcard, type Sent } from "@/lib/postcards/schedule";
import { buildCard, menu, type Kind, type Stock } from "./cards";

type Column =
  | "ticker"
  | "alerts"
  | "country"
  | "cash_months_left"
  | "float_shares"
  | "after_hours_high"
  | "any_not_after_hours";
type Source = Pick<GainersTableDbRow, Column> & { price: number | string | null; float_seen_at: string | null };
const numeric = (value: unknown) => (value == null ? null : Number(value));

export function session(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return {
    marketDay: usMarketCalendarCovers(day) && new Date(day).getUTCDay() % 6 !== 0 && !isUsMarketHoliday(day),
    firstAt: nyClockToUtcMs(y, m, d, 9, 45),
    close: closingTime(day),
  };
}

// Only splits since the oldest observation can invalidate these counts.
// An incomplete result never establishes that a stock had no splits.
async function checkFloats(stocks: Stock[], day: string) {
  const candidates = stocks.filter((s) => s.float && s.checked && s.checked <= day);
  if (candidates.length < 3) return;
  const oldest = candidates.map((s) => s.checked!).sort()[0];
  type Split = { ticker: string; execution_date: string };
  const splits: Split[] = [];
  let path = `/v3/reference/splits?execution_date.gte=${oldest}&execution_date.lte=${day}&limit=1000`;
  // Bound the total wait within the cron budget. Never forward arbitrary next URLs.
  for (let page = 0; page < 4; page++) {
    const result = await polygonGet<{ results?: Split[]; next_url?: string; count?: number }>(path).catch(
      () => null,
    );
    if (!result || (!result.results && result.count !== 0)) return;
    splits.push(...(result.results ?? []));
    if (!result.next_url) break;
    const cursor = new URL(result.next_url, "https://api.polygon.io").searchParams.get("cursor");
    if (!cursor || page === 3) return;
    path = "/v3/reference/splits?cursor=" + encodeURIComponent(cursor);
  }
  if (splits.some((x) => !x.ticker || !x.execution_date)) return;
  for (const s of candidates) s.splits = splits.filter((x) => x.ticker === s.ticker);
}

async function closingPrices(stocks: Stock[], day: string) {
  // Grouped daily bars contain regular closes, unlike the live after-hours snapshot.
  const result = await polygonGet<{ results?: { T: string; c: number; t: number }[] }>(
    `/v2/aggs/grouped/locale/us/market/stocks/${day}?adjusted=false`,
  );
  const prices = new Map(
    result.results?.filter((x) => Number.isFinite(x.t) && easternDay(x.t) === day).map((x) => [x.T, x.c]),
  );
  for (const s of stocks) s.close = prices.get(s.ticker);
}

export async function runPostcards(db: SupabaseClient, at?: Date) {
  const now = at?.getTime() ?? Date.now(),
    day = easternDay(now);
  const times = session(day);
  const skipped: Pick<Sent, "kind" | "ticker">[] = [];
  const due = (sent: Sent[]) => nextPostcard<Kind>({ ...times, now, sent, skipped, kinds: menu });
  if (!due([])) return false;
  const cards = await db.from("chat_short_seller_postcards").select("kind,created_at").eq("day", day);
  if (cards.error) throw new Error("postcards_unavailable");
  const sent = cards.data.map((c) => ({ kind: c.kind, at: Date.parse(c.created_at), ticker: null }));
  let next = due(sent);
  if (!next) return false;
  const rows = await db.rpc("short_seller_postcard_stocks", {
    p_day: day,
    p_until: new Date(Math.min(now, times.close)).toISOString(),
  });
  if (rows.error) throw new Error("gainers_unavailable");
  const source: Source[] = rows.data ?? [];
  if (source.length < 3) return false;
  const snapshots = await gainersSnapshots(source.map((r) => r.ticker));
  const stocks: Stock[] = source.flatMap((r) => {
    const q = snapshots.get(r.ticker);
    if (gainersRowLeftOff(r, q?.prevClose)) return [];
    const seen = Date.parse(r.float_seen_at ?? "");
    return [
      {
        ticker: r.ticker,
        price: numeric(r.price),
        alerts: r.alerts,
        now: q?.quote?.price,
        previous: q?.prevClose,
        volume: q?.quote?.volume,
        country: r.country,
        months: numeric(r.cash_months_left),
        float: numeric(r.float_shares),
        checked: Number.isFinite(seen) ? easternDay(seen) : undefined,
      },
    ];
  });
  if (stocks.length < 3) return false;
  let checked = false;
  while (next) {
    const { kind } = next;
    if (kind === "close") await closingPrices(stocks, day);
    if (!checked && (kind === "small-floats" || kind === "float-traded")) {
      checked = true;
      await checkFloats(stocks, day);
    }
    const data = buildCard(kind, stocks, times.close);
    const body = data && postcardBody(data);
    if (body && body.length <= 2000) {
      // A slow read may have crossed the window reserved for the closing card.
      if (!at && nextPostcard<Kind>({ ...times, now: Date.now(), sent, skipped, kinds: menu })?.kind !== kind)
        return false;
      const result = await db.rpc("post_chat_short_seller_postcard", {
        p_day: day,
        p_kind: kind,
        p_body: body,
        p_data: data,
      });
      if (result.error) throw new Error("postcards_unavailable");
      return result.data?.posted === true;
    }
    skipped.push(next);
    next = due(sent);
  }
  return false;
}
