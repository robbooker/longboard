export const flagLabels = {
  atm: "Share issuance program filed",
  shelf: "More shares registered",
  equityLine: "Investor funding agreement filed",
  resale: "Existing shares registered",
  floatingConvert: "Notes convert at a discount",
  goingConcern: "Reported cash concerns",
  listingNotice: "Listing may be at risk",
  shareIncreaseVote: "Share increase or split vote",
  newOffering: "New offering filed",
} as const;

type Filing = { filed: string; url: string };
type Warrant = Filing & { unadjusted?: boolean; strike: number; shares: number | null; expires: string | null; prefunded?: boolean };
type Deal = { unadjusted?: boolean; date: string; kind: string; price: number | null; shares: number | null; url: string };

export type DilutionView = {
  asOf: string;
  flags: (Filing & { key: keyof typeof flagLabels; label: string; detail?: string })[];
  warrants: Warrant[];
  deals: Deal[];
};

const quantity = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
const price = new Intl.NumberFormat("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 6, useGrouping: false });
const day = new Intl.DateTimeFormat("en-US", { month: "short", day: "numeric", timeZone: "UTC" });

export function warrantLabel({ strike, shares, unadjusted }: Warrant) {
  return `Warrants ${price.format(strike)}${shares === null ? "" : " · " + quantity.format(shares)}${unadjusted ? " · split history not checked" : ""}`;
}

export function dealLabel(deal: Deal) {
  return `${deal.kind} · ${day.format(Date.parse(deal.date))}${deal.price === null ? "" : " · $" + price.format(deal.price)}${deal.unadjusted ? " · split history not checked" : ""}`;
}

// Use the chart's price transform so these never widen the scale.
export function visibleStrikes(warrants: Warrant[], current: number, toY: (price: number) => number | null, top: number, bottom: number) {
  return warrants.flatMap((warrant) => {
    if (warrant.unadjusted) return [];
    const y = toY(warrant.strike);
    return y !== null && y >= top && y <= bottom ? [{ warrant, y }] : [];
  }).sort((a, b) => Math.abs(a.warrant.strike - current) - Math.abs(b.warrant.strike - current)).slice(0, 4);
}

// Keys use the same day number as easternDay. A gap between sessions has no marker.
export function dealPositions(deals: Deal[], visibleDays: Map<number, number>) {
  return deals.map(({ date, unadjusted }) => unadjusted ? undefined : visibleDays.get(Date.parse(date) / 86400000));
}

export function secUrl(url: unknown): url is string {
  if (typeof url !== "string" || !url.startsWith("https://www.sec.gov/") || /[\s\\]/.test(url)) return false;
  try { return new URL(url).origin === "https://www.sec.gov"; } catch { return false; }
}
