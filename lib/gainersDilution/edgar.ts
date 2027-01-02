import { flagLabels, secUrl, type DilutionView } from "../chatGainersDilution";

type Recent = Record<string, string[]>;
export type Filing = {
  form: string;
  filed: string;
  accepted: string;
  file: string;
  description: string;
  items: string;
  url: string;
};
export type Document = Filing & { text: string };

let directory: { until: number; ids: Map<string, number> } | undefined;
let nextRequest = 0;

export class SecBlocked extends Error {}

export async function secRead(url: string) {
  const agent = process.env.SEC_USER_AGENT?.trim();
  if (!agent) throw new Error("SEC disabled");
  const start = Math.max(Date.now(), nextRequest);
  nextRequest = start + 250;
  await new Promise((resolve) => setTimeout(resolve, Math.max(0, start - Date.now())));
  const response = await fetch(url, {
    headers: { "User-Agent": agent },
    redirect: "error",
    cache: "no-store",
    signal: AbortSignal.timeout(12000),
  });
  if (response.status === 403 || response.status === 429) throw new SecBlocked();
  if (!response.ok) throw new Error("SEC unavailable");
  if (!url.includes("/Archives/")) return response.text();
  const reader = response.body?.getReader();
  if (!reader) throw new Error("Missing filing");
  const decoder = new TextDecoder();
  let remaining = 4 * 1024 * 1024;
  let text = "";
  while (remaining > 0) {
    const { done, value } = await reader.read();
    if (done) return text + decoder.decode();
    text += decoder.decode(value.subarray(0, remaining), { stream: true });
    remaining -= value.length;
  }
  await reader.cancel();
  console.info("gainers-dilution filing reached 4 MB limit");
  return text + decoder.decode();
}

export type Read = typeof secRead;
export async function submissions(ticker: string, read: Read) {
  if (!directory || directory.until <= Date.now()) {
    const rows: Record<string, { ticker: string; cik_str: number }> = JSON.parse(
      await read("https://www.sec.gov/files/company_tickers.json"),
    );
    directory = { until: Date.now() + 86400000, ids: new Map(Object.values(rows).map((r) => [r.ticker, r.cik_str])) };
  }
  const cik = directory.ids.get(ticker.replace(".", "-"));
  if (!cik) return [];
  const data = JSON.parse(await read("https://data.sec.gov/submissions/CIK" + String(cik).padStart(10, "0") + ".json"));
  const recent: Recent = data.filings.recent;
  return recent.form
    .flatMap((form, i): Filing[] => {
      const accession = recent.accessionNumber[i].replaceAll("-", "");
      const name = recent.primaryDocument[i];
      if (!/^\d+$/.test(accession) || !name || !/^[\w./-]+$/.test(name) || name.includes("..")) return [];
      const url = "https://www.sec.gov/Archives/edgar/data/" + cik + "/" + accession + "/" + name;
      const filed = recent.filingDate[i];
      return secUrl(url)
        ? [
            {
              form: form.replace(/\/A$/, ""),
              filed,
              accepted: recent.acceptanceDateTime?.[i] || filed,
              file: recent.fileNumber?.[i] || "",
              description: recent.primaryDocumentDescription?.[i] || recent.primaryDocDescription?.[i] || "",
              items: recent.items?.[i] || "",
              url,
            },
          ]
        : [];
    })
    .sort((a, b) => Date.parse(b.accepted) - Date.parse(a.accepted));
}

export function cutoff(today: string, months: number) {
  const d = new Date(today);
  d.setUTCMonth(d.getUTCMonth() - months);
  if (d.getUTCDate() !== Number(today.slice(-2))) d.setUTCDate(0);
  return d.toISOString().slice(0, 10);
}
const proxy = /^(DEF|PRE) 14A$/;
const registration = /^[SF]-[13](ASR)?$/;
const report = /^(8-K|6-K)$/;
const offer = /\b(public offering|registered direct|private placement|offering (of|price)|priced? (its|an?) .*?offering)\b/i;
const sellers = /selling (stock|share|security)\s*holders?\b/i;

export function selectDocuments(list: Filing[], today: string) {
  const year = cutoff(today, 12);
  const recent = list.filter((f) => f.filed >= year);
  const main = [
    list.find((f) => /^424B/.test(f.form)),
    list.find((f) => registration.test(f.form)),
    list.find((f) => /^(10-Q|10-K|20-F)$/.test(f.form)),
  ];
  const votes = recent.filter((f) => proxy.test(f.form) && f.filed >= cutoff(today, 6));
  const financing = recent.filter(
    (f) =>
      report.test(f.form) &&
      (/1\.01|2\.03|3\.02/.test(f.items) || /financ|warrant|offering|placement|agreement|issuance/i.test(f.description)),
  );
  // Generic foreign reports and item 8.01 often have no useful description.
  const possible = recent.filter((f) => report.test(f.form) && (f.form === "6-K" || f.items.includes("8.01") || !f.items));
  const reports = Array.from(new Set([...financing, ...possible])).slice(0, 3);
  return Array.from(new Set([...main, votes[0], ...reports, ...votes.slice(1)].filter((f): f is Filing => !!f))).slice(0, 6);
}

export function normalize(s: string) {
  return s.replace(/\s+/g, " ").trim();
}
export function plainText(html: string) {
  return normalize(
    html
      .replace(/<(script|style|ix:header|ix:hidden)\b[^>]*>[\s\S]*?<\/\1>/gi, " ")
      .replace(/<[^>]*>/g, " ")
      .replace(/&(?:nbsp|#160|#xa0);/gi, " ")
      .replace(/&amp;/g, "&")
      .replace(/&quot;/g, '"')
      .replace(/&#(x[\da-f]+|\d+);/gi, (_, n: string) =>
        String.fromCodePoint(Math.min(0x10ffff, Number(n.replace(/^x/i, "0x")))),
      ),
  );
}

export function deterministic(list: Filing[], docs: Document[], today: string): DilutionView {
  const view: DilutionView = { asOf: list[0]?.filed ?? "", flags: [], warrants: [], deals: [] };
  const year = cutoff(today, 12),
    shelfStart = cutoff(today, 36),
    voteStart = cutoff(today, 6),
    week = new Date(Date.parse(today) - 6 * 86400000).toISOString().slice(0, 10);
  function add(key: keyof typeof flagLabels, { filed, url }: Filing) {
    if (!view.flags.some((f) => f.key === key)) view.flags.push({ key, label: flagLabels[key], filed, url });
  }
  const effects = new Map(
    list
      .filter((f) => f.form === "EFFECT" && f.file)
      .reverse()
      .map((f) => [f.file, f.filed]),
  );
  for (const f of list) {
    if (f.filed > today) continue;
    const text = docs.find((d) => d.url === f.url)?.text ?? "";
    if (f.filed >= week && /^(424B[123457]|FWP)$/.test(f.form)) add("newOffering", f);
    const effective = f.form.endsWith("ASR") ? f.filed : effects.get(f.file);
    if (effective && effective >= f.filed && effective <= today) {
      if (effective >= shelfStart && /^(S-3|S-3ASR|F-3|F-10)$/.test(f.form)) add("shelf", f);
      if (effective >= year && registration.test(f.form) && sellers.test(f.description + " " + text.slice(0, 6000)))
        add("resale", f);
    }
    if (
      f.filed >= voteStart &&
      proxy.test(f.form) &&
      /reverse (?:stock |share )?split|increase.{0,160}authori[sz]ed.{0,90}shares|authori[sz]ed shares.{0,60}increase/i.test(
        f.description + " " + text,
      )
    )
      add("shareIncreaseVote", f);
    if (
      f.filed >= year &&
      (/^424B/.test(f.form) || report.test(f.form)) &&
      (offer.test(f.description) ||
        /\b(?:announc(?:ed|es)|priced|closing of|entered into|completed|commenced|we are offering)\b.{0,220}\b(?:offering|private placement|shares of|warrants to purchase)\b/i.test(
          text,
        ))
    )
      view.deals.push({ date: f.filed, kind: "Offering", url: f.url, price: null, shares: null });
  }
  return view;
}

const terms =
  /at[ -]the[ -]market|sales agreement|equity distribution|purchase agreement|committed equity|warrant|pre[ -]?funded|exercise price|conversion price|going concern|substantial doubt|selling (?:stock|share|security)holder|nasdaq.{0,250}?(?:deficien|minim(?:um)? bid)|(?:deficien\w*|minimum bid).{0,250}?nasdaq|authori[sz]ed shares/gi;
export function windows(docs: Document[]) {
  const chunks = docs
    .map(({ url, form, filed, text }) => {
      const spans: [number, number][] = [];
      for (const m of text.matchAll(terms)) {
        const left = Math.max(0, m.index - 2500),
          right = m.index + m[0].length + 2500;
        const last = spans.at(-1);
        if (last && last[1] >= left) last[1] = right;
        else spans.push([left, right]);
      }
      return { url, form, filed, text: spans.map(([l, r]) => text.slice(l, r)).join("\n…\n") };
    })
    .filter((d) => d.text);
  let remaining = 24000;
  return chunks.map((d, i) => {
    const text = d.text.slice(0, Math.floor(remaining / (chunks.length - i)));
    remaining -= text.length;
    return { ...d, text };
  });
}
