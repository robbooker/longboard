import type { SupabaseClient } from "@supabase/supabase-js";
import { BOOKER_STOCK_CLUB_PRODUCT_KEY, PAID_PURCHASE_STATUSES } from "@/lib/webinar/adminStats";
import { buildSalesTimeline, type ChartSale, type SalesTimeline } from "@/lib/webinar/charts";

export const INNER_CIRCLE_PRODUCT_KEY = "bsc-inner-circle";

const PAGE_SIZE = 1000;

/** The member_purchases columns the Sales box reads. Amounts are in cents. */
export interface WebinarSalePurchase {
  id?: string | null;
  /** Who paid. Two payments with the same person_id are one buyer. */
  person_id?: string | null;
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

/** Where an Inner Circle purchase came from, as the Sales box groups it. */
export type InnerCircleSource = "checkout" | "email" | "app" | "other";

export interface SalesCountCents { count: number; cents: number }

export interface WebinarClubSales {
  /** Every club payment since the premiere. */
  count: number;
  cents: number;
  /** Different people who paid: a person who paid twice is one buyer. */
  buyers: number;
  /** Payments beyond each buyer's first (count minus buyers). */
  repeatPayments: number;
  /** Buyers who already had a paid club purchase before the premiere. */
  alreadyMembers: number;
  /** Buyers who were not members before the premiere (buyers minus alreadyMembers). */
  newMembers: number;
}

export interface WebinarSales {
  /** Purchases are counted from this time on (the premiere start). */
  sinceIso: string;
  club: WebinarClubSales;
  innerCircle: {
    count: number;
    cents: number;
    /** Count and revenue by where the purchase came from (innerCircleSource). */
    bySource: Record<InnerCircleSource, SalesCountCents>;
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
 * The one rule for where an Inner Circle purchase came from. A purchase with a parent club
 * purchase was added in the club's checkout, whatever its source says (the first hour's rows have
 * no source at all). Without a parent it was bought on its own later: from the welcome email or
 * from inside the app, and anything else (no source, or one we do not know) is "other".
 */
export function innerCircleSource(row: Pick<WebinarSalePurchase, "parent_purchase_id" | "source">): InnerCircleSource {
  if (row.parent_purchase_id) return "checkout";
  if (row.source === "email" || row.source === "app") return row.source;
  return "other";
}

function emptyBySource(): Record<InnerCircleSource, SalesCountCents> {
  return { checkout: { count: 0, cents: 0 }, email: { count: 0, cents: 0 }, app: { count: 0, cents: 0 }, other: { count: 0, cents: 0 } };
}

/**
 * Count and add up club and Inner Circle purchases made at or after the premiere start.
 * Test-mode, refunded and never-paid rows are left out, as are other products.
 * Club purchases from before the premiere are not sales; they only tell which buyers were
 * already members (pass them in the same list).
 */
export function summarizeWebinarSales(
  purchases: readonly WebinarSalePurchase[],
  sinceIso: string,
): WebinarSales {
  const sinceMs = Date.parse(sinceIso);
  const paid: readonly string[] = PAID_PURCHASE_STATUSES;
  const sales: WebinarSales = {
    sinceIso,
    club: { count: 0, cents: 0, buyers: 0, repeatPayments: 0, alreadyMembers: 0, newMembers: 0 },
    innerCircle: { count: 0, cents: 0, bySource: emptyBySource() },
    totalCents: 0,
  };
  const seen = new Set<string>();
  const buyers = new Set<string>();
  const membersBefore = new Set<string>();
  let unnamed = 0;

  for (const row of purchases) {
    if (row.livemode === false || row.refunded === true) continue;
    if (typeof row.status === "string" && !paid.includes(row.status)) continue;
    const ms = Date.parse(row.created_at);
    if (!Number.isFinite(ms) || !Number.isFinite(sinceMs)) continue;
    if (row.id) {
      if (seen.has(row.id)) continue;
      seen.add(row.id);
    }
    if (ms < sinceMs) {
      if (row.product_key === BOOKER_STOCK_CLUB_PRODUCT_KEY && row.person_id) membersBefore.add(row.person_id);
      continue;
    }
    const amount = cents(row.amount);
    if (row.product_key === BOOKER_STOCK_CLUB_PRODUCT_KEY) {
      sales.club.count += 1;
      sales.club.cents += amount;
      // A payment with no person on it cannot be matched to another, so it is its own buyer.
      buyers.add(row.person_id ? `person:${row.person_id}` : `payment:${row.id ?? (unnamed += 1)}`);
    } else if (row.product_key === INNER_CIRCLE_PRODUCT_KEY) {
      sales.innerCircle.count += 1;
      sales.innerCircle.cents += amount;
      const source = innerCircleSource(row);
      sales.innerCircle.bySource[source].count += 1;
      sales.innerCircle.bySource[source].cents += amount;
    }
  }

  sales.club.buyers = buyers.size;
  sales.club.repeatPayments = sales.club.count - buyers.size;
  for (const id of membersBefore) if (buyers.has(`person:${id}`)) sales.club.alreadyMembers += 1;
  sales.club.newMembers = sales.club.buyers - sales.club.alreadyMembers;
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

const PURCHASE_COLUMNS = "id,person_id,product_key,amount,parent_purchase_id,created_at,livemode,refunded,status,source";

/** Paid, real, unrefunded purchases of these products on one side of the premiere, every page of them. */
async function loadPaidPurchases(db: SupabaseClient, productKeys: readonly string[], premiereIso: string, when: "since" | "before"): Promise<WebinarSalePurchase[]> {
  const rows: WebinarSalePurchase[] = [];
  let offset = 0;

  while (true) {
    const filtered = db
      .from("member_purchases")
      .select(PURCHASE_COLUMNS)
      .in("product_key", [...productKeys])
      .eq("refunded", false)
      .eq("livemode", true)
      .in("status", [...PAID_PURCHASE_STATUSES]);
    const { data, error } = await (when === "since" ? filtered.gte("created_at", premiereIso) : filtered.lt("created_at", premiereIso))
      .order("created_at", { ascending: true })
      .order("id", { ascending: true })
      .range(offset, offset + PAGE_SIZE - 1);

    if (error) throw new Error(`load_webinar_sales: ${error.message ?? "failed"}`);
    const batch = (data ?? []) as unknown as WebinarSalePurchase[];
    rows.push(...batch);
    if (batch.length < PAGE_SIZE) break;
    offset += PAGE_SIZE;
  }

  return rows;
}

/**
 * Load the Sales box numbers with the service-role client. Null when there is no premiere time.
 * Two reads: the sales since the premiere, and the club purchases before it (to tell new members
 * from people who were members already).
 */
export async function loadWebinarSales(
  db: SupabaseClient,
  premiereIso: string | null | undefined,
  nowIso: string = new Date().toISOString(),
): Promise<WebinarSales | null> {
  if (!premiereIso || !Number.isFinite(Date.parse(premiereIso))) return null;
  const since = await loadPaidPurchases(db, [BOOKER_STOCK_CLUB_PRODUCT_KEY, INNER_CIRCLE_PRODUCT_KEY], premiereIso, "since");
  const clubBefore = await loadPaidPurchases(db, [BOOKER_STOCK_CLUB_PRODUCT_KEY], premiereIso, "before");

  return {
    ...summarizeWebinarSales([...since, ...clubBefore], premiereIso),
    timeline: buildSalesTimeline(chartSalesFromPurchases(since, premiereIso), premiereIso, nowIso),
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
  /** Inner Circle purchases as a share of unique club buyers (people, not payments). */
  innerCircleOfClub: number | null;
  centsPerRegistrant: number | null;
  centsPerViewer: number | null;
  centsPerReachedOffer: number | null;
  /** Total sales over unique club buyers (people, not payments; registered or not). */
  centsPerBuyer: number | null;
  centsPerEmailSent: number | null;
  /** Unique club buyers beyond the registrants counted as bought (never below zero). */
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
    innerCircleOfClub: share(sales.innerCircle.count, sales.club.buyers),
    centsPerRegistrant: per(total, funnel.registered),
    centsPerViewer: per(total, funnel.watched),
    centsPerReachedOffer: per(total, funnel.reachedOffer),
    centsPerBuyer: per(total, sales.club.buyers),
    centsPerEmailSent: per(total, funnel.emailsSent),
    buyersNotRegistered: Math.max(0, sales.club.buyers - funnel.bought),
  };
}

/**
 * The plain-words note under the Sales box: why payments, buyers and new members differ.
 * One sentence group per fact, and nothing at all when the three numbers are the same.
 */
export function clubBuyersNote(club: WebinarClubSales, buyersNotRegistered = 0): string[] {
  const n = (value: number) => value.toLocaleString("en-US");
  const lines: string[] = [];
  if (club.repeatPayments > 0) {
    const repeats = club.repeatPayments === 1 ? "1 was a repeat payment" : `${n(club.repeatPayments)} were repeat payments`;
    lines.push(`${n(club.count)} club payments came from ${n(club.buyers)} ${club.buyers === 1 ? "person" : "people"}. ${repeats} by a person who had already paid.`);
  }
  if (club.alreadyMembers > 0) {
    const already = club.alreadyMembers === 1 ? "was already a club member" : "were already club members";
    lines.push(`${n(club.alreadyMembers)} of the ${n(club.buyers)} ${club.buyers === 1 ? "buyer" : "buyers"} ${already} before the launch, so the launch brought in ${n(club.newMembers)} new ${club.newMembers === 1 ? "member" : "members"}.`);
  }
  if (buyersNotRegistered > 0) {
    const unmatched = buyersNotRegistered === 1 ? "1 buyer is" : `${n(buyersNotRegistered)} buyers are`;
    lines.push(`${unmatched} not matched to a briefing registration. Sales and revenue include them; the bought percentages count registrants only.`);
  }
  return lines;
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
