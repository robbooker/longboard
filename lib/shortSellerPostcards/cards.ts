import { priceLabel } from "@/lib/chatGainersFacts";
import { usableFloat, type Postcard, type Row } from "@/lib/postcards/card";

import { stockFacts, time, type Company, type Split } from "@/lib/postcards/stockFacts";
const rotation = [
  "score",
  "top",
  "average",
  "fade",
  "most-alerts",
  "small-floats",
  "float-traded",
  "country",
  "cash",
  "below-yesterday",
  "newest",
  "volume",
  "movers",
  "off-high",
  "under-dollar",
  "inst-own",
  "gave-back",
] as const;
export const menu = [
  ...rotation.map((kind) => ({ kind, slow: ["country", "cash", "small-floats", "inst-own"].includes(kind) })),
  ...(["stock-move", "stock-company", "stock-high", "stock-splits"] as const).map((kind) => ({
    kind,
    perStock: true,
  })),
  { kind: "close", afterClose: true } as const,
];
export type Kind = (typeof menu)[number]["kind"];
export type Stock = {
  ticker: string;
  price: number | null;
  now?: number | null;
  previous?: number | null;
  close?: number;
  alerts: number;
  country?: string | null;
  months?: number | null;
  float?: number | null;
  checked?: string;
  splits?: Split[];
  company?: Company;
  at?: number;
  joined?: number;
  high?: { price: number; at: number };
  ago?: number;
  own?: number | null;
  volume?: number | null;
};
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const percent = (n: number) => {
  const magnitude = Math.abs(n);
  if (magnitude < 1e-10) return "0.0%";
  return (n > 0 ? "+" : "−") + (magnitude < 0.05 ? "<0.1" : magnitude.toFixed(1)) + "%";
};
const decimal = (n: number) =>
  n < 0.05 ? "under 0.1" : n.toLocaleString("en-US", { maximumFractionDigits: 1 });
const dollars = (price: number) => priceLabel({ price, changePct: null, volume: null });
// Trades can include part of a share.
const whole = (n: number) => Math.round(n).toLocaleString("en-US");
// A long list keeps its first five rows and says how many more there are.
const five = (rows: Row[]) =>
  [rows.slice(0, 5), rows.length > 5 ? "And " + (rows.length - 5) + " more." : undefined] as const;
const row = (label: string, value: string | number): Row => ({ label, value: String(value) });

export function buildCard(kind: Kind, stocks: Stock[], closeAt: number): Postcard<Kind> | null {
  function card(n: number, title: string, sub: string, rows: Row[], note?: string) {
    if (n < 3 || !rows.length) return null;
    const coverage = n === stocks.length ? n : n + " of " + stocks.length;
    return { kind, stamp: "SS", title, sub: sub + " · " + coverage + " stocks", rows, note };
  }
  const s = stocks[0];
  if (!s) return null;
  const single = (title: string, sub: string, rows: Row[], note?: string) => ({
    kind,
    stamp: s.ticker,
    title,
    sub,
    rows,
    note,
  });
  if (kind === "stock-move") {
    if (!positive(s.price) || !positive(s.now) || !positive(s.volume)) return null;
    const f = usableFloat(s);
    return single(
      s.ticker + " since the first alert",
      "First alert at " + dollars(s.price),
      [
        row("Price now", dollars(s.now)),
        row("Move", percent((100 * (s.now - s.price)) / s.price)),
        row("Shares traded", whole(s.volume)),
      ],
      f && s.volume / f >= 0.1 ? decimal(s.volume / f) + " times the shares free to trade." : undefined,
    );
  }
  if (kind === "stock-company" || kind === "stock-splits" || kind === "stock-high") {
    const fact = kind === "stock-company" ? "company" : kind === "stock-splits" ? "splits" : "high";
    return stockFacts(fact, [s], new Date(closeAt).toISOString().slice(0, 10), single, dollars, true);
  }
  if (kind === "newest") {
    const recent = stocks
      .filter((x) => positive(x.joined))
      .sort((a, b) => b.joined! - a.joined!)
      .slice(0, 3);
    if (recent.length < 3 || recent.some((x) => !positive(x.price))) return null;
    return card(
      stocks.length,
      "Newest on the list",
      "Time added and first alert price",
      recent.map((x) => ({ ...row(x.ticker, dollars(x.price!)), detail: time(x.joined!) })),
    );
  }
  if (kind === "volume" || kind === "inst-own" || kind === "under-dollar") {
    const values = stocks
      .flatMap((x) => {
        const n = kind === "volume" ? x.volume : kind === "inst-own" ? x.own : x.now;
        return (kind === "inst-own" && n === 0) || positive(n) ? [{ ticker: x.ticker, n }] : [];
      })
      .sort((a, b) => a.n - b.n);
    const n = values.length;
    if (n < 3) return null;
    if (kind === "volume")
      return card(
        n,
        "Most traded today",
        "Shares traded",
        values
          .reverse()
          .slice(0, 3)
          .map((x) => row(x.ticker, whole(x.n))),
      );
    if (kind === "under-dollar")
      return card(
        n,
        "Under $1",
        "Price now",
        ...five(values.filter((x) => x.n < 1).map((x) => row(x.ticker, dollars(x.n)))),
      );
    const share = (v: number) => (v === 0 ? "0" : decimal(v)) + "%";
    return card(n, "How much do big funds own?", "Average and three lowest shares", [
      row("Average", share(values.reduce((sum, x) => sum + x.n, 0) / n)),
      ...values.slice(0, 3).map((x) => row(x.ticker, share(x.n))),
    ]);
  }
  if (kind === "country") {
    const counts = new Map<string, number>();
    let n = 0;
    for (const s of stocks) {
      const country = s.country?.trim();
      if (!country || /[@!—]/.test(country)) continue;
      counts.set(country, (counts.get(country) ?? 0) + 1);
      n++;
    }
    return card(
      n,
      "Where are they based?",
      "Today’s gainers by country",
      [...counts].sort((a, b) => b[1] - a[1]).map(([name, count]) => row(name, count)),
    );
  }
  if (kind === "most-alerts" || kind === "small-floats" || kind === "float-traded" || kind === "cash") {
    const values = stocks
      .flatMap((s) => {
        const f = usableFloat(s);
        const n =
          kind === "most-alerts"
            ? s.alerts
            : kind === "cash"
              ? s.months
              : kind === "small-floats"
                ? f
                : f && positive(s.volume)
                  ? s.volume / f
                  : null;
        return positive(n) ? [{ ticker: s.ticker, n }] : [];
      })
      .sort((a, b) => a.n - b.n);
    const n = values.length;
    switch (kind) {
      case "most-alerts":
        return card(
          n,
          "Most alerts",
          "Number of alerts today",
          values
            .reverse()
            .slice(0, 3)
            .map((x) => row(x.ticker, x.n)),
        );
      case "small-floats":
        return card(
          n,
          "Fewest shares free to trade",
          "Shares available to the public",
          values.slice(0, 5).map((x) => ({ ...row(x.ticker, x.n.toLocaleString("en-US")), bar: x.n })),
        );
      case "float-traded":
        return card(
          n,
          "How often did shares trade?",
          "Shares traded today divided by shares free to trade",
          values
            .reverse()
            .slice(0, 3)
            .map((x) => ({ ...row(x.ticker, decimal(x.n) + " times"), bar: x.n })),
        );
      case "cash":
        return card(
          n,
          "Under three months of cash",
          "At the current rate of spending",
          values
            .filter((x) => x.n < 3)
            .map((x) =>
              row(
                x.ticker,
                x.n >= 2.95 ? "under 3 months" : decimal(x.n) + (decimal(x.n) === "1" ? " month" : " months"),
              ),
            ),
        );
    }
  }
  const closing = kind === "close";
  const moves = stocks
    .flatMap((s) => {
      const start =
        kind === "below-yesterday"
          ? s.previous
          : kind === "movers"
            ? s.ago
            : kind === "off-high"
              ? s.high?.price
              : s.price;
      if (kind === "gave-back" && !positive(s.high?.price)) return [];
      if (kind === "off-high" && positive(s.now) && positive(start) && s.now > start) return [];
      const end = closing ? s.close : s.now;
      return positive(start) && positive(end)
        ? [
            {
              ticker: s.ticker,
              wasUp: positive(s.high?.price) && s.high.price > start,
              move: (100 * (end - start)) / start,
              prices: dollars(start) + " to " + dollars(end),
            },
          ]
        : [];
    })
    .sort((a, b) => a.move - b.move);
  const n = moves.length;
  if (n < 3) return null;
  const higher = moves.filter((x) => x.move > 0),
    lower = moves.filter((x) => x.move < 0);
  const score = [
    row("Higher", higher.length),
    row("Lower", lower.length),
    row("Unchanged", n - higher.length - lower.length),
  ];
  const average = row("Average", percent(moves.reduce((sum, x) => sum + x.move, 0) / n));
  const sub = "Since the first alert for each stock";
  if (kind === "score") return card(n, "Today’s gainers", sub, score);
  if (kind === "average") {
    const middle = (moves[Math.floor((n - 1) / 2)].move + moves[Math.floor(n / 2)].move) / 2;
    return card(
      n,
      "How much have prices moved?",
      sub,
      [average, row("Middle", percent(middle))],
      "The average counts every move equally. The middle is halfway down the list sorted by move.",
    );
  }
  if (closing) {
    const clock = new Date(closeAt).toLocaleTimeString("en-US", {
      timeZone: "America/New_York",
      hour: "numeric",
      minute: "2-digit",
    });
    const extreme = (label: string, x?: (typeof moves)[number]) =>
      row(label + (x ? " · " + x.ticker : ""), x ? percent(x.move) : "None");
    return card(n, "At the " + clock + " ET close", sub, [
      ...score,
      average,
      extreme("Biggest rise", higher.at(-1)),
      extreme("Biggest fall", lower[0]),
    ]);
  }
  const lines = (list: typeof moves) =>
    list.map((x) => ({ ...row(x.ticker, percent(x.move)), detail: x.prices }));
  if (kind === "below-yesterday")
    return card(n, "Below yesterday’s close", "From yesterday’s close to now", lines(lower));
  if (kind === "movers")
    return card(
      n,
      "Biggest moves",
      "In the last 30 minutes",
      lines(moves.sort((a, b) => Math.abs(b.move) - Math.abs(a.move)).slice(0, 3)),
    );
  if (kind === "off-high")
    return lower.length < 3
      ? null
      : card(
          n,
          "Furthest below the high",
          "From the high since the first alert to now",
          lines(lower.slice(0, 3)),
        );
  if (kind === "gave-back")
    return card(
      n,
      "Above the first alert, then below",
      "First alert price to now",
      ...five(lines(lower.filter((x) => x.wasUp))),
    );
  const rising = kind === "top";
  const ranked = rising ? higher.reverse() : lower;
  return ranked.length < 3
    ? null
    : card(n, rising ? "Three biggest rises" : "Three biggest falls", sub, lines(ranked.slice(0, 3)));
}
