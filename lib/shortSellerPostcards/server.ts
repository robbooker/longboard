import type { SupabaseClient } from "@supabase/supabase-js";
import { easternDay, gainersRowLeftOff, type GainersTableDbRow } from "@/lib/chatGainersFacts";
import { isUsMarketHoliday, usMarketCalendarCovers } from "@/lib/marketCalendar";
import { gainersSnapshots } from "@/lib/marketQuotes";
import { nyClockToUtcMs, polygonGet } from "@/lib/polygon/client";
import { closingTime } from "@/lib/postcards/calendar";
import { postcardBody } from "@/lib/postcards/card";
import { nextPostcard, postcardWindow, type Sent } from "@/lib/postcards/schedule";
import { buildCard, menu, type Kind, type Stock } from "./cards";

import { marketBudget, highSince, minuteReader, readCompany, regularClose } from "@/lib/postcards/market";
import type { Company, Split } from "@/lib/postcards/stockFacts";
import type { Row } from "@/lib/postcards/card";

type Column =
  | "inst_own_pct"
  | "ticker"
  | "alerts"
  | "country"
  | "cash_months_left"
  | "float_shares"
  | "after_hours_high"
  | "any_not_after_hours";
type Source = Pick<GainersTableDbRow, Column> & {
  first_at: string;
  joined_at: string;
  price: number | string | null;
  float_seen_at: string | null;
};
const numeric = (value: unknown) => (value == null ? null : Number(value));

export function session(day: string) {
  const [y, m, d] = day.split("-").map(Number);
  return {
    marketDay: usMarketCalendarCovers(day) && new Date(day).getUTCDay() % 6 !== 0 && !isUsMarketHoliday(day),
    firstAt: nyClockToUtcMs(y, m, d, 8, 0),
    close: closingTime(day),
  };
}

// Only splits since the oldest observation can invalidate these counts.
// An incomplete result never establishes that a stock had no splits.
async function loadSplits(
  stocks: (Stock & { yearSplits?: Split[] })[],
  day: string,
  allow: () => boolean,
  yearly = false,
) {
  const candidates = yearly ? stocks : stocks.filter((s) => s.float && s.checked && s.checked <= day);
  if (!candidates.length) return;
  const oldest = yearly
    ? String(Number(day.slice(0, 4)) - 1) + day.slice(4)
    : candidates.map((s) => s.checked!).sort()[0];
  type MarketSplit = Split & { ticker: string };
  const splits: MarketSplit[] = [];
  let path = `/v3/reference/splits?execution_date.gte=${oldest}&execution_date.lte=${day}&limit=1000`;
  // Bound the total wait within the cron budget. Never forward arbitrary next URLs.
  for (let page = 0; page < 4; page++) {
    if (!allow()) return;
    const result = await polygonGet<{ results?: MarketSplit[]; next_url?: string; count?: number }>(
      path,
    ).catch(() => null);
    if (!result || (!result.results && result.count !== 0)) return;
    splits.push(...(result.results ?? []));
    if (!result.next_url) break;
    const cursor = new URL(result.next_url, "https://api.polygon.io").searchParams.get("cursor");
    if (!cursor || page === 3) return;
    path = "/v3/reference/splits?cursor=" + encodeURIComponent(cursor);
  }
  if (splits.some((x) => !x.ticker || !x.execution_date)) return;
  for (const s of candidates) {
    const events = splits.filter((x) => x.ticker === s.ticker);
    if (yearly) s.yearSplits = events;
    else s.splits = events;
  }
}

async function closingPrices(
  stocks: Stock[],
  day: string,
  now: number,
  minutes: ReturnType<typeof minuteReader>,
) {
  const result = await polygonGet<{ results?: { T: string; c: number; t: number }[] }>(
    `/v2/aggs/grouped/locale/us/market/stocks/${day}?adjusted=false`,
  ).catch(() => null);
  const wanted = new Set(stocks.filter((s) => s.price && s.price > 0).map((s) => s.ticker));
  const prices = new Map(
    result?.results
      ?.filter((x) => wanted.has(x.T) && Number.isFinite(x.t) && easternDay(x.t) === day)
      .map((x) => [x.T, x.c]),
  );
  await Promise.all(
    stocks.map(async (s) => {
      if (!wanted.has(s.ticker)) return;
      s.close = await regularClose(day, now, prices.get(s.ticker), () => minutes(s.ticker, day));
    }),
  );
}

// Many foreign companies have no full record. Remember each answer for the day, so the
// same incomplete ones don't use up every run, and look up only a few new ones at a time.
const companies = new Map<string, Company>();
function companyReader(day: string, allow: () => boolean) {
  for (const key of companies.keys()) if (!key.startsWith(day)) companies.delete(key);
  let reads = 10;
  return async (ticker: string) => {
    const known = companies.get(day + ticker);
    if (known || reads === 0 || !allow()) return known;
    reads--;
    const found = await readCompany(ticker);
    if (found) companies.set(day + ticker, found);
    return found;
  };
}

// Compare the printed figures, independent of JSON key order and unrounded bar widths.
function sameRows(a: Row[], b?: Row[]) {
  return (
    a.length === b?.length &&
    a.every((x, i) => x.label === b[i].label && x.value === b[i].value && x.detail === b[i].detail)
  );
}

export async function runPostcards(db: SupabaseClient, at?: Date) {
  const started = Date.now();
  const now = at?.getTime() ?? started,
    day = easternDay(now);
  const times = session(day);
  if (!postcardWindow({ ...times, now, sent: [] })) return false;
  const cards = await db
    .from("chat_short_seller_postcards")
    .select("kind,ticker,created_at,roster,rows:data->rows")
    .eq("day", day);
  if (cards.error) throw new Error("postcards_unavailable");
  const sent = cards.data
    .map((c) => ({
      kind: c.kind,
      at: Date.parse(c.created_at),
      ticker: c.ticker ?? null,
      roster: c.roster,
      rows: c.rows as Row[],
    }))
    .sort((a, b) => b.at - a.at);
  if (!postcardWindow({ ...times, now, sent })) return false;
  const rows = await db.rpc("short_seller_postcard_stocks", {
    p_day: day,
    p_until: new Date(Math.min(now, times.close)).toISOString(),
  });
  if (rows.error) throw new Error("gainers_unavailable");
  const source: Source[] = rows.data ?? [];
  const allow = marketBudget(started);
  // The snapshot reader batches up to 100 tickers per request.
  if (!source.length || !allow(Math.ceil(source.length / 100))) return false;
  const minutes = minuteReader(allow);
  const company = companyReader(day, allow);
  const snapshots = await gainersSnapshots(source.map((r) => r.ticker));
  const stocks: (Stock & { yearSplits?: Split[] })[] = source
    .flatMap((r) => {
      const q = snapshots.get(r.ticker);
      if (gainersRowLeftOff(r, q?.prevClose)) return [];
      const seen = Date.parse(r.float_seen_at ?? "");
      return [
        {
          ticker: r.ticker,
          at: Date.parse(r.first_at),
          joined: Date.parse(r.joined_at),
          price: numeric(r.price),
          alerts: r.alerts,
          now: q?.quote?.price,
          previous: q?.prevClose,
          volume: q?.quote?.volume,
          country: r.country,
          months: numeric(r.cash_months_left),
          own: numeric(r.inst_own_pct),
          float: numeric(r.float_shares),
          checked: Number.isFinite(seen) ? easternDay(seen) : undefined,
        },
      ];
    })
    .sort((a, b) => b.joined! - a.joined!);
  if (!stocks.length) return false;
  const roster = stocks.map((s) => s.ticker).sort();
  const byTicker = new Map(stocks.map((s) => [s.ticker, s]));
  const alerts = stocks.map((s) => ({ ticker: s.ticker, at: s.joined! }));
  const skipped: Pick<Sent, "kind" | "ticker">[] = [];
  const schedule = { ...times, now, alerts, sent, skipped, kinds: menu };
  let checked = false,
    yearChecked = false;
  const histories = new Set<string>();
  async function history(s: Stock) {
    if (histories.has(s.ticker) || !s.now) return;
    histories.add(s.ticker);
    const bars = await minutes(s.ticker, day);
    s.high = highSince(bars, s.at!, now);
    // The close of the minute ending at the start of the 30-minute window.
    s.ago = bars.find((b) => b.t === Math.floor(now / 60000) * 60000 - 31 * 60000)?.c;
  }
  for (;;) {
    const next = nextPostcard<Kind>(schedule);
    if (!next) return false;
    const { kind, ticker } = next;
    if (ticker && !/^[A-Z][A-Z. ]{0,11}$/.test(ticker)) {
      skipped.push(next);
      continue;
    }
    const subjects = ticker ? [byTicker.get(ticker)!] : stocks;
    const s = subjects[0];
    if (kind === "close" && allow()) await closingPrices(stocks, day, now, minutes);
    if (!checked && ["small-floats", "float-traded", "stock-move"].includes(kind)) {
      checked = true;
      await loadSplits(stocks, day, allow);
    }
    if (kind === "stock-company") s.company = await company(s.ticker);
    if (kind === "stock-splits" && !yearChecked) {
      yearChecked = true;
      await loadSplits(stocks, day, allow, true);
    }
    if (kind === "stock-high") await history(s);
    if (["movers", "gave-back", "off-high"].includes(kind) && stocks.length >= 3) {
      await Promise.all(stocks.filter((x) => x.now && (kind !== "gave-back" || x.price)).map(history));
    }
    const data = buildCard(
      kind,
      kind === "stock-splits" ? [{ ...s, splits: s.yearSplits }] : subjects,
      times.close,
    );
    const body = data && postcardBody(data);
    if (
      data &&
      body &&
      body.length <= 2000 &&
      !/[@!—]/.test(body) &&
      !sameRows(data.rows, sent.find((c) => c.kind === kind)?.rows)
    ) {
      if (!at && !postcardWindow({ ...schedule, now: Date.now() })) return false;
      if (!at && kind !== "close" && Date.now() >= times.close) return false;
      const result = await db.rpc("post_chat_short_seller_postcard", {
        p_day: day,
        p_kind: kind,
        p_ticker: ticker,
        p_body: body,
        p_data: data,
        p_roster: menu.some((k) => k.kind === kind && "slow" in k && k.slow) ? roster : null,
      });
      if (result.error) throw new Error("postcards_unavailable");
      return result.data?.posted === true;
    }
    skipped.push(next);
  }
}
