import type { SupabaseClient } from "@supabase/supabase-js";
import { BOOKER_STOCK_CLUB_PRODUCT_KEY, PAID_PURCHASE_STATUSES } from "@/lib/webinar/adminStats";
import { buildSalesTimeline, type ChartSale, type SalesTimeline } from "@/lib/webinar/charts";

export const INNER_CIRCLE_PRODUCT_KEY = "bsc-inner-circle";

const PAGE_SIZE = 1000;

/** The member_purchases columns the Sales box reads. Amounts are in cents. */
export interface WebinarSalePurchase {
  id?: string | null;
  product_key: string;
  amount: number | string | null;
  parent_purchase_id: string | null;
  created_at: string;
  livemode?: boolean | null;
  refunded?: boolean | null;
  status?: string | null;
  /** Where an Inner Circle purchase came from: 'checkout', 'app' (in-app upgrade link) or 'email' (welcome email P.S.). */
  source?: string | null;
}

export interface WebinarSales {
  /** Purchases are counted from this time on (the premiere start). */
  sinceIso: string;
  club: { count: number; cents: number };
  innerCircle: {
    count: number;
    cents: number;
    /** Added to the club purchase in the same checkout. */
    withClub: number;
    /** Bought separately, after the club. */
    later: number;
    /** The later purchases by where they came from; other is any other or missing source. */
    laterFrom: { email: number; app: number; other: number };
  };
  totalCents: number;
  /** Purchases per time bucket and running revenue since the premiere, for the sales chart. */
  timeline?: SalesTimeline;
}

function cents(value: number | string | null | undefined): number {
  const n = typeof value === "number" ? value : Number(value);
  return Number.isFinite(n) && n > 0 ? Math.round(n) : 0;
}

/**
 * Count and add up club and Inner Circle purchases made at or after the premiere start.
 * Test-mode, refunded and never-paid rows are left out, as are other products.
 */
export function summarizeWebinarSales(
  purchases: readonly WebinarSalePurchase[],
  sinceIso: string,
): WebinarSales {
  const sinceMs = Date.parse(sinceIso);
  const paid: readonly string[] = PAID_PURCHASE_STATUSES;
  const sales: WebinarSales = {
    sinceIso,
    club: { count: 0, cents: 0 },
    innerCircle: { count: 0, cents: 0, withClub: 0, later: 0, laterFrom: { email: 0, app: 0, other: 0 } },
    totalCents: 0,
  };
  const seen = new Set<string>();

  for (const row of purchases) {
    if (row.livemode === false || row.refunded === true) continue;
    if (typeof row.status === "string" && !paid.includes(row.status)) continue;
    const ms = Date.parse(row.created_at);
    if (!Number.isFinite(ms) || !Number.isFinite(sinceMs) || ms < sinceMs) continue;
    if (row.id) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
    }
    const amount = cents(row.amount);
    if (row.product_key === BOOKER_STOCK_CLUB_PRODUCT_KEY) {
      sales.club.count += 1;
      sales.club.cents += amount;
    } else if (row.product_key === INNER_CIRCLE_PRODUCT_KEY) {
      sales.innerCircle.count += 1;
      sales.innerCircle.cents += amount;
      if (row.parent_purchase_id) sales.innerCircle.withClub += 1;
      else {
        sales.innerCircle.later += 1;
        const from = sales.innerCircle.laterFrom;
        if (row.source === "email") from.email += 1;
        else if (row.source === "app") from.app += 1;
        else from.other += 1;
      }
    }
  }

  sales.totalCents = sales.club.cents + sales.innerCircle.cents;
  return sales;
}

/** The purchases the Sales box counts, in the shape the sales chart buckets (same rules as summarizeWebinarSales). */
export function chartSalesFromPurchases(purchases: readonly WebinarSalePurchase[], sinceIso: string): ChartSale[] {
  const sinceMs = Date.parse(sinceIso);
  const paid: readonly string[] = PAID_PURCHASE_STATUSES;
  const seen = new Set<string>();
  const out: ChartSale[] = [];
  for (const row of purchases) {
    if (row.livemode === false || row.refunded === true) continue;
    if (typeof row.status === "string" && !paid.includes(row.status)) continue;
    const ms = Date.parse(row.created_at);
    if (!Number.isFinite(ms) || !Number.isFinite(sinceMs) || ms < sinceMs) continue;
    if (row.id) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
    }
    const product = row.product_key === BOOKER_STOCK_CLUB_PRODUCT_KEY ? "club" : row.product_key === INNER_CIRCLE_PRODUCT_KEY ? "innerCircle" : null;
    if (product) out.push({ createdAt: row.created_at, product, cents: cents(row.amount) });
  }
  return out;
}

/** Load the Sales box numbers with the service-role client. Null when there is no premiere time. */
export async function loadWebinarSales(
  db: SupabaseClient,
  premiereIso: string | null | undefined,
  nowIso: string = new Date().toISOString(),
): Promise<WebinarSales | null> {
  if (!premiereIso || !Number.isFinite(Date.parse(premiereIso))) return null;
  const rows: WebinarSalePurchase[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await db
      .from("member_purchases")
      .select("id,product_key,amount,parent_purchase_id,created_at,livemode,refunded,status,source")
      .in("product_key", [BOOKER_STOCK_CLUB_PRODUCT_KEY, INNER_CIRCLE_PRODUCT_KEY])
      .eq("refunded", false)
      .eq("livemode", true)
      .in("status", [...PAID_PURCHASE_STATUSES])
      .gte("created_at", premiereIso)
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw new Error(`load_webinar_sales: ${error.message ?? "failed"}`);
    const batch = (data ?? []) as unknown as WebinarSalePurchase[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return {
    ...summarizeWebinarSales(rows, premiereIso),
    timeline: buildSalesTimeline(chartSalesFromPurchases(rows, premiereIso), premiereIso, nowIso),
  };
}

/** "$1", "$1,287", "$12.50": whole dollars without cents. */
export function formatSalesDollars(amountCents: number): string {
  const whole = amountCents % 100 === 0;
  return (amountCents / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: whole ? 0 : 2,
    maximumFractionDigits: whole ? 0 : 2,
  });
}

/** The funnel counts the page already shows, plus the briefing emails sent so far. */
export interface WebinarSalesRatesInput {
  registered: number;
  watched: number;
  /** Null when the offer point is not set. */
  reachedOffer: number | null;
  clickedOffer: number;
  /** Registrants who bought the club (the page's "Bought" rule). */
  bought: number;
  /** Reminders plus follow-ups sent; null when the email numbers could not be loaded. */
  emailsSent: number | null;
}

/** Shares are 0 to 1, money is in cents; null wherever there is nothing to divide by. */
export interface WebinarSalesRates {
  watchedOfRegistered: number | null;
  reachedOfWatched: number | null;
  clickedOfReached: number | null;
  boughtOfClicked: number | null;
  boughtOfRegistered: number | null;
  boughtOfWatched: number | null;
  /** Inner Circle purchases as a share of club purchases. */
  innerCircleOfClub: number | null;
  centsPerRegistrant: number | null;
  centsPerViewer: number | null;
  centsPerReachedOffer: number | null;
  /** Total sales over club purchases (every buyer, registered or not). */
  centsPerBuyer: number | null;
  centsPerEmailSent: number | null;
  /** Club purchases in the Sales box that are not matched to a registrant. */
  buyersNotRegistered: number;
}

function share(part: number, whole: number | null): number | null {
  if (whole === null || !Number.isFinite(whole) || whole <= 0 || !Number.isFinite(part)) return null;
  return Math.min(1, Math.max(0, part / whole));
}

function per(totalCents: number, count: number | null): number | null {
  if (count === null || !Number.isFinite(count) || count <= 0 || !Number.isFinite(totalCents)) return null;
  return totalCents / count;
}

/** Conversion shares and revenue-per figures for the Sales box. Every division by zero gives null. */
export function computeWebinarSalesRates(sales: WebinarSales, funnel: WebinarSalesRatesInput): WebinarSalesRates {
  const total = sales.totalCents;
  return {
    watchedOfRegistered: share(funnel.watched, funnel.registered),
    reachedOfWatched: funnel.reachedOffer === null ? null : share(funnel.reachedOffer, funnel.watched),
    clickedOfReached: share(funnel.clickedOffer, funnel.reachedOffer),
    boughtOfClicked: share(funnel.bought, funnel.clickedOffer),
    boughtOfRegistered: share(funnel.bought, funnel.registered),
    boughtOfWatched: share(funnel.bought, funnel.watched),
    innerCircleOfClub: share(sales.innerCircle.count, sales.club.count),
    centsPerRegistrant: per(total, funnel.registered),
    centsPerViewer: per(total, funnel.watched),
    centsPerReachedOffer: per(total, funnel.reachedOffer),
    centsPerBuyer: per(total, sales.club.count),
    centsPerEmailSent: per(total, funnel.emailsSent),
    buyersNotRegistered: Math.max(0, sales.club.count - funnel.bought),
  };
}

/** "33.3%" (one decimal), or "-" when there is nothing to divide by. */
export function formatSalesPercent(rate: number | null): string {
  if (rate === null || !Number.isFinite(rate)) return "-";
  return `${(rate * 100).toFixed(1)}%`;
}

/** "$0.43" with cents under $10, "$29" in whole dollars from there up, "-" when there is no figure. */
export function formatSalesPerDollars(amountCents: number | null): string {
  if (amountCents === null || !Number.isFinite(amountCents)) return "-";
  const rounded = Math.round(amountCents);
  const digits = rounded < 1000 ? 2 : 0;
  return (rounded / 100).toLocaleString("en-US", {
    style: "currency",
    currency: "USD",
    minimumFractionDigits: digits,
    maximumFractionDigits: digits,
  });
}
