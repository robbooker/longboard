import type { Postcard, Row } from "./card";
export type Split = { execution_date: string; split_from: number; split_to: number };
export type Company = {
  name?: string;
  description?: string;
  address?: { city?: string; state?: string };
  total_employees?: number;
  list_date?: string;
};
const positive = (n: unknown): n is number => typeof n === "number" && Number.isFinite(n) && n > 0;
const change = (a: number, b: number) =>
  (b > a ? "+" : b < a ? "−" : "") + Math.abs(((b - a) * 100) / a).toFixed(1) + "%";
export const date = (day: string) =>
  new Date(day + "T12:00Z").toLocaleDateString("en-US", {
    timeZone: "UTC",
    month: "short",
    day: "numeric",
    year: "numeric",
  });
export const time = (at: number) =>
  new Date(at).toLocaleTimeString("en-US", {
    timeZone: "America/New_York",
    hour: "numeric",
    minute: "2-digit",
  }) + " ET";
/** The company's name without the share class the exchange adds to it. */
export const companyName = (name: string) =>
  name
    .replace(
      /[,\s]+(Class [A-Z]\b.*|Common (Stock|Shares?)\b.*|Ordinary Shares?\b.*|American Depositary\b.*)$/i,
      "",
    )
    .trim() || name;
const titleCase = (city?: string) =>
  city && city === city.toUpperCase()
    ? city.toLowerCase().replace(/(^|[\s-])\p{L}/gu, (x) => x.toUpperCase())
    : city;
export function firstSentence(description: string) {
  // The splitter also stops after "Inc." or "U.S.", so pieces are joined until a real sentence ends.
  let joined = "";
  for (const { segment } of new Intl.Segmenter("en", { granularity: "sentence" }).segment(
    description.trim(),
  )) {
    joined += segment;
    if (
      !/(^|[\s(.,])(Inc|Corp|Ltd|Co|Cos|LLC|L\.L\.C|S\.A|N\.V|plc|Dr|Mr|Ms|Mrs|St|No|vs|[A-Z]|([A-Z]\.)+[A-Z])\.\s*$/i.test(
        joined,
      )
    )
      break;
  }
  const sentence = joined.trim().replace(/!/g, ".");
  if (!sentence || sentence.length <= 220) return sentence;
  const cut = sentence.slice(0, 220).search(/\s+\S*$/);
  return cut > 0 ? sentence.slice(0, cut) + "…" : undefined;
}

type Subject = {
  ticker: string;
  company?: Company;
  splits?: Split[];
  high?: { at: number; price: number };
  price: number | null;
  now?: number | null;
};
export function stockFacts<K extends string>(
  kind: "company" | "splits" | "high",
  stocks: Subject[],
  day: string,
  card: (title: string, sub: string, rows: Row[]) => Postcard<K>,
  levelPrice: (price: number) => string,
  fromHigh = false,
): Postcard<K> | null {
  const s = stocks[0];
  if (!s) return null;
  switch (kind) {
    case "company": {
      const c = s.company;
      const description = firstSentence(c?.description ?? "");
      if (!description || !c?.name) return null;
      // Many foreign companies have no address or head count on file: the card leaves those out.
      // Filings give places abroad a code such as "L3" where a state would be: those are left out too.
      const state = c.address?.state?.match(/^[A-Z]{2}$/)?.[0];
      const place = [titleCase(c.address?.city?.replace(/[\s,]+$/, "")), state].filter(Boolean).join(", ");
      return {
        ...card("Meet " + companyName(c.name), [s.ticker, place].filter(Boolean).join(" · "), [
          ...(positive(c.total_employees)
            ? [{ label: "Employees", value: c.total_employees.toLocaleString("en-US") }]
            : []),
          ...(c.list_date?.match(/^\d{4}-/)
            ? [{ label: "Trading since", value: c.list_date.slice(0, 4) }]
            : []),
        ]),
        description,
      };
    }
    case "splits": {
      // A failed read is not "no splits": the card waits for the next try.
      if (stocks.some((x) => !x.splits)) return null;
      const start = String(Number(day.slice(0, 4)) - 1) + day.slice(4);
      // One line for each stock: its latest split, and how many there were.
      const rows = stocks.flatMap((x) => {
        const found = (x.splits ?? [])
          .filter(
            (r) =>
              r.execution_date > start &&
              r.execution_date <= day &&
              positive(r.split_to) &&
              positive(r.split_from) &&
              r.split_from > r.split_to,
          )
          .sort((p, q) => q.execution_date.localeCompare(p.execution_date));
        if (!found.length) return [];
        const r = found[0];
        return [
          {
            label: x.ticker,
            detail: (found.length > 1 ? `${found.length} splits, latest ` : "") + date(r.execution_date),
            value: `${r.split_to}-for-${r.split_from}`,
          },
        ];
      });
      return rows.length ? card("Reverse splits", "In the last 12 months", rows) : null;
    }
    case "high":
      if (fromHigh) {
        if (!positive(s.high?.price) || !positive(s.now) || s.high.price < s.now) return null;
        return card(s.ticker + " since the first alert", "Highest price at " + time(s.high.at), [
          { label: "High", value: levelPrice(s.high.price) },
          { label: "Price now", value: levelPrice(s.now) },
          { label: "From the high", value: change(s.high.price, s.now) },
        ]);
      }
      return positive(s.high?.price) && positive(s.price)
        ? card(s.ticker + " since the alert", "Highest price at " + time(s.high.at), [
            { label: "High", value: levelPrice(s.high.price) },
            { label: "Since the alert", value: change(s.price, s.high.price) },
          ])
        : null;
  }
}
