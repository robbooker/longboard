import type { SupabaseClient } from "@supabase/supabase-js";
import { BOOKER_STOCK_CLUB_PRODUCT_KEY, PAID_PURCHASE_STATUSES } from "@/lib/webinar/adminStats";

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
  };
  totalCents: number;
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
    innerCircle: { count: 0, cents: 0, withClub: 0, later: 0 },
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
      else sales.innerCircle.later += 1;
    }
  }

  sales.totalCents = sales.club.cents + sales.innerCircle.cents;
  return sales;
}

/** Load the Sales box numbers with the service-role client. Null when there is no premiere time. */
export async function loadWebinarSales(
  db: SupabaseClient,
  premiereIso: string | null | undefined,
): Promise<WebinarSales | null> {
  if (!premiereIso || !Number.isFinite(Date.parse(premiereIso))) return null;
  const rows: WebinarSalePurchase[] = [];
  let offset = 0;

  while (true) {
    const { data, error } = await db
      .from("member_purchases")
      .select("id,product_key,amount,parent_purchase_id,created_at,livemode,refunded,status")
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

  return summarizeWebinarSales(rows, premiereIso);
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
