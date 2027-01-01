import type { SupabaseClient } from "@supabase/supabase-js";
import { easternDay } from "@/lib/chatGainersFacts";
import { closingTime } from "@/lib/postcards/calendar";
export { closingTime } from "@/lib/postcards/calendar";
import { gainersQuotes } from "@/lib/marketQuotes";
import { polygonGet } from "@/lib/polygon/client";
import { nextPostcard, type Sent } from "@/lib/postcards/schedule";
import { isClubDay, readFacts } from "@/lib/stockClubServer";
import { buildCard, menu, postcardBody, type Kind, type Split, type Stock } from "./cards";

import { marketBudget, highSince, minuteReader, readCompany, regularClose } from "@/lib/postcards/market";
export { highSince } from "@/lib/postcards/market";
const pickFields = "day,ticker,created_at,price:data->price";
type PickRow = { day: string; ticker: string; created_at: string; price: unknown };
const stock = (r: PickRow): Stock => ({
  ticker: r.ticker,
  at: Date.parse(r.created_at),
  price: typeof r.price === "number" ? r.price : null,
});
const numberOrNull = (v: unknown) => (v == null || String(v).trim() === "" ? null : Number(v));
// Official, unadjusted regular close, including when a split occurred later in the week.
async function closingPrice(ticker: string, day: string) {
  const result = await polygonGet<{ close?: number; from?: string }>(
    `/v1/open-close/${encodeURIComponent(ticker)}/${day}?adjusted=false`,
  ).catch(() => null);
  return result?.from === day ? result.close : undefined;
}
async function readSplits(ticker: string, day: string) {
  const result = await polygonGet<{ results?: Split[]; next_url?: string; count?: number }>(
    `/v3/reference/splits?ticker=${encodeURIComponent(ticker)}&execution_date.lte=${day}&limit=1000`,
  ).catch(() => null);
  return result && !result.next_url ? (result.results ?? (result.count === 0 ? [] : undefined)) : undefined;
}

export async function runPostcards(db: SupabaseClient, at?: Date) {
  const started = Date.now();
  const now = at ?? new Date();
  const ms = now.getTime(),
    day = easternDay(ms),
    marketDay = isClubDay(now);
  if (!marketDay) return false;
  const close = closingTime(day);
  const [picks, cards] = await Promise.all([
    db.from("chat_club_picks").select(pickFields).eq("day", day).order("created_at"),
    db.from("chat_club_postcards").select("kind,ticker,created_at").eq("day", day),
  ]);
  if (picks.error || cards.error) throw new Error("club_unavailable");
  const alerts = (picks.data as PickRow[]).map(stock);
  const sent: Sent[] = cards.data.map((r) => ({ ...r, at: Date.parse(r.created_at) }));
  const friday = new Date(day).getUTCDay() === 5;
  // With one alert, "today so far" would only repeat that stock's update for the first hour.
  const soon = alerts.length === 1 && ms - alerts[0].at < 3600000;
  const kinds = menu.filter((k) => (k.kind !== "week" || friday) && (k.kind !== "today" || !soon));
  const tickers = [...new Set(alerts.map((x) => x.ticker))];
  // Repeated admin picks count separately in price comparisons, once in stock averages.
  const unique = [...new Map(alerts.map((x) => [x.ticker, x])).values()];
  let facts: Promise<Awaited<ReturnType<typeof readFacts>> | null> | undefined;
  let quotes: ReturnType<typeof gainersQuotes> | undefined;
  const splits = new Map<string, ReturnType<typeof readSplits>>();
  // The week card needs one closing price for each stock and day.
  const allow = marketBudget(started, friday ? 90 : 30);
  const minutes = minuteReader(allow);
  const closes = new Map<string, ReturnType<typeof closingPrice>>();
  function getClose(ticker: string, date: string) {
    const key = date + ticker;
    if (!closes.has(key) && !allow()) return undefined;
    if (!closes.has(key))
      closes.set(
        key,
        closingPrice(ticker, date).then((price) =>
          date === day ? regularClose(date, ms, price, () => minutes(ticker, date)) : price,
        ),
      );
    return closes.get(key)!;
  }
  async function load(kind: Kind, ticker: string | null) {
    const stocks = ticker
      ? unique.filter((x) => x.ticker === ticker)
      : kind === "today" || kind === "close"
        ? alerts
        : unique;
    if (kind === "week") {
      const monday = new Date(Date.parse(day) - 4 * 86400000).toISOString().slice(0, 10);
      const week = await db.from("chat_club_picks").select(pickFields).gte("day", monday).lte("day", day);
      if (week.error) return [];
      return Promise.all(
        (week.data as PickRow[])
          // Alerts after that day's close are left out: the close came before them.
          .filter((r) => Date.parse(r.created_at) < closingTime(r.day))
          .map(async (r) => ({ ...stock(r), close: await getClose(r.ticker, r.day) })),
      );
    }
    await Promise.all(
      stocks.map(async (s) => {
        const symbol = encodeURIComponent(s.ticker);
        if (["update", "today", "float-traded"].includes(kind)) {
          if (!quotes && allow(Math.ceil(tickers.length / 100))) quotes = gainersQuotes(tickers);
          const q = (await quotes)?.get(s.ticker);
          s.now = q?.price;
          s.volume = q?.volume;
        }
        if (["update", "float", "float-traded", "inst-own", "cash", "country"].includes(kind)) {
          const f = (await (facts ??= readFacts(db, tickers).catch(() => null)))?.get(s.ticker);
          s.float = numberOrNull(f?.float_shares);
          const checked = Date.parse(f?.float_seen_at ?? "");
          s.checked = Number.isFinite(checked) ? easternDay(checked) : undefined;
          s.own = numberOrNull(f?.inst_own_pct);
          s.months = numberOrNull(f?.cash_months_left);
          s.country = f?.country;
        }
        if (kind === "splits" || (s.float && ["update", "float", "float-traded"].includes(kind))) {
          if (!splits.has(symbol) && allow()) splits.set(symbol, readSplits(s.ticker, day));
          s.splits = await splits.get(symbol);
        }
        if (kind === "company" && allow()) s.company = await readCompany(s.ticker);
        if (kind === "seen-before") {
          const prev = await db
            .from("chat_club_picks")
            .select("day")
            .eq("ticker", s.ticker)
            .lt("day", day)
            .order("day", { ascending: false })
            .limit(1)
            .maybeSingle();
          s.previous = prev.data?.day;
        }
        if (kind === "high" || kind === "close") {
          const [bars, end] = await Promise.all([
            minutes(s.ticker, day),
            kind === "close" ? getClose(s.ticker, day) : undefined,
          ]);
          s.high = highSince(bars, s.at, Math.min(close, ms));
          s.close = end;
        }
      }),
    );
    return stocks;
  }
  // A missing figure excludes only that candidate for this run.
  const skipped: Pick<Sent, "kind" | "ticker">[] = [];
  for (;;) {
    if (Date.now() - started >= 80000) return false;
    const next = nextPostcard<Kind>({ now: ms, marketDay, close, alerts, sent, skipped, kinds });
    if (!next) return false;
    const { kind, ticker, gapSeconds } = next;
    const data = buildCard(kind, await load(kind, ticker), day, close);
    // A slow reference read near the bell may cross the session boundary.
    if (ms < close && (at?.getTime() ?? Date.now()) >= close) return false;
    const body = data && postcardBody(data);
    if (body && body.length <= 2000) {
      const result = await db.rpc("post_chat_club_postcard", {
        p_day: day,
        p_kind: kind,
        p_ticker: ticker,
        p_gap_seconds: gapSeconds,
        p_body: body,
        p_data: data,
      });
      if (result.error) throw new Error("club_unavailable");
      return result.data?.posted === true;
    }
    skipped.push({ kind, ticker });
  }
}
