import { stockFacts, time, date, type Company, type Split } from "@/lib/postcards/stockFacts";
export { companyName, firstSentence, type Company, type Split } from "@/lib/postcards/stockFacts";
import { usableFloat, type Postcard as SavedCard, type Row } from "@/lib/postcards/card";
export { postcardBody, usableFloat } from "@/lib/postcards/card";
import { levelPrice } from "@/lib/stockClub";
import type { Candidate } from "@/lib/postcards/schedule";

export const menu = [
  { kind: "update", perStock: true },
  { kind: "today", repeat: true },
  { kind: "company", perStock: true },
  { kind: "float" },
  { kind: "splits" },
  { kind: "float-traded", repeat: true },
  { kind: "inst-own" },
  { kind: "cash" },
  { kind: "country" },
  { kind: "seen-before", perStock: true },
  { kind: "high", perStock: true },
  { kind: "close", afterClose: true },
  { kind: "week", afterClose: true },
] as const satisfies readonly Candidate<string>[];
export type Kind = (typeof menu)[number]["kind"];
export type Postcard = SavedCard<Kind>;
export type Stock = {
  ticker: string;
  at: number;
  price: number | null;
  now?: number | null;
  volume?: number | null;
  country?: string | null;
  months?: number | null;
  own?: number | null;
  float?: number | null;
  checked?: string;
  splits?: Split[];
  company?: Company;
  previous?: string;
  high?: { price: number; at: number };
  close?: number;
};

const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const short = (n: number) => n.toLocaleString("en-US", { notation: "compact", maximumFractionDigits: 1 });
const decimal = (n: number) => (n > 0 && n < 0.05 ? "under 0.1" : String(Number(n.toFixed(1))));
const change = (a: number, b: number) =>
  (b > a ? "+" : b < a ? "−" : "") + Math.abs(((b - a) * 100) / a).toFixed(1) + "%";
export function buildCard(kind: Kind, stocks: Stock[], day: string, closeAt: number): Postcard | null {
  const s = stocks[0];
  if (!s) return null;
  const stockKind = menu.some((k) => k.kind === kind && "perStock" in k);
  const card = (title: string, sub: string, rows: Row[], note?: string): Postcard => ({
    kind,
    stamp: stockKind ? s.ticker : "BSC",
    title,
    sub,
    rows,
    note,
  });
  const coverage = (n: number) => (n < stocks.length ? ` · ${n} of ${stocks.length} stocks` : "");
  switch (kind) {
    case "update": {
      if (!positive(s.price) || !positive(s.now) || !positive(s.volume)) return null;
      const f = usableFloat(s);
      return card(
        `${s.ticker} since the alert`,
        `Alert price ${levelPrice(s.price)} at ${time(s.at)}`,
        [
          { label: "Price now", value: levelPrice(s.now) },
          { label: "Since the alert", value: change(s.price, s.now) },
          { label: "Shares traded today", value: short(s.volume) },
        ],
        f
          ? `That is ${s.volume / f < 0.05 ? "" : "about "}${decimal(s.volume / f)} times the float.`
          : undefined,
      );
    }
    case "today":
    case "close": {
      const closing = kind === "close";
      const rows: Row[] = [];
      let best: { ratio: number; note: string } | undefined;
      for (const x of stocks) {
        const end = closing ? x.close : x.now;
        // An alert after the close has no regular-session move to report.
        if (closing && x.at >= closeAt) continue;
        if (!positive(x.price) || !positive(end)) return null;
        rows.push({
          label: x.ticker,
          detail: levelPrice(x.price) + " to " + levelPrice(end),
          value: change(x.price, end),
        });
        if (closing && positive(x.high?.price)) {
          const ratio = x.high.price / x.price;
          if (!best || ratio > best.ratio)
            best = {
              ratio,
              note: `Best move to a high: ${x.ticker} reached ${levelPrice(x.high.price)} (${change(x.price, x.high.price)} since the alert).`,
            };
        }
      }
      if (!rows.length) return null;
      return closing
        ? card("How the day ended", `Alert price to the ${time(closeAt)} close`, rows, best?.note)
        : card("Today’s alerts so far", "Alert price to now", rows);
    }
    case "company":
    case "high":
    case "splits":
      return stockFacts(kind, stocks, day, card, levelPrice);
    case "float":
    case "float-traded":
    case "inst-own":
    case "cash": {
      const [title, sub, format] = {
        float: ["Shares free to trade", "The float for today’s stocks", short],
        "float-traded": [
          "How often has the float traded?",
          "Shares traded today divided by the float",
          (v: number) => decimal(v) + " times",
        ],
        "inst-own": [
          "How much do big funds own?",
          "Share of each stock held by institutions",
          (v: number) => decimal(v) + "%",
        ],
        cash: [
          "How long could cash last?",
          "At the current rate of spending",
          (v: number) => decimal(v) + (v === 1 ? " month" : " months"),
        ],
      }[kind] as [string, string, (v: number) => string];
      const rows = stocks.flatMap((x) => {
        const f = usableFloat(x);
        const n =
          kind === "cash"
            ? x.months
            : kind === "inst-own"
              ? x.own
              : kind === "float"
                ? f
                : f && positive(x.volume)
                  ? x.volume / f
                  : null;
        return (kind === "inst-own" && n === 0) || positive(n)
          ? [{ label: x.ticker, bar: n, value: format(n) }]
          : [];
      });
      // With one stock the alert itself already shows its ownership.
      if (
        !rows.length ||
        (rows.length < 2 && (kind === "inst-own" || (kind === "float" && stocks.length > 1)))
      )
        return null;
      const avg = rows.reduce((sum, r) => sum + r.bar, 0) / rows.length;
      return card(
        title,
        sub + coverage(rows.length),
        rows,
        (kind === "float" || kind === "inst-own") && rows.length > 1
          ? "Average: " + format(avg) + (kind === "float" ? " shares" : "")
          : undefined,
      );
    }
    case "country": {
      const rows = stocks.flatMap((x) => (x.country?.trim() ? [{ label: x.ticker, value: x.country }] : []));
      return rows.length > 1
        ? card("Where are they based?", "Today’s stocks by country" + coverage(rows.length), rows)
        : null;
    }
    case "seen-before":
      return s.previous && s.previous < day
        ? card(s.ticker + " appeared before", "Earlier club alert", [
            { label: s.ticker, value: date(s.previous) },
          ])
        : null;
    case "week": {
      if (stocks.some((x) => !positive(x.price) || !positive(x.close))) return null;
      const above = stocks.filter((x) => x.close! > x.price!).length;
      const below = stocks.filter((x) => x.close! < x.price!).length;
      return card("The week in alerts", "Closing price compared with each alert", [
        { label: "Above", value: String(above) },
        { label: "Below", value: String(below) },
        { label: "Unchanged", value: String(stocks.length - above - below) },
      ]);
    }
  }
}
