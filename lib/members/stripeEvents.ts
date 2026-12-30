import { isEntitlementKey, normalizeEmail } from "@/lib/memberAccess";
import type { MemberDispute, MemberPerson, MemberProduct, MemberPurchase, MemberStore, StripeEventRecord } from "@/lib/members/types";
import { parseUpgradeRef } from "@/lib/members/upgrade";
import { DISPUTE_FINAL, disputeNoticeKind, governingDispute, isInquiry, purchaseDisputeHold, type DisputeNotice, type RefundNotice } from "@/lib/members/disputes";

/**
 * #384: what each Stripe event does to the members tables. Pure logic over a MemberStore and a
 * small StripeApi, so the tests run it on memory with Stripe's own signed test events.
 *
 * Events (enable exactly these on the webhook endpoint):
 *   checkout.session.completed, checkout.session.async_payment_succeeded
 *     -> the buyer (by email) and the purchase; entitlements when paid. A client_reference_id
 *        that is a webinar registration's id links the purchase to it (never affects access).
 *        A checkout with an add-on ticked (BSC Inner Circle on the club's Payment Link)
 *        also gets one add-on purchase per other mapped product, under the main one.
 *   customer.subscription.created / updated / deleted
 *     -> choose the club first in either item order. Mirror status and billing periods on
 *        subscription add-ons. Remove or restore access as items leave or return.
 *        A checkout that names another member moves the grants with the purchase.
 *   invoice.paid            -> a renewal: the period moves on, access is extended.
 *   invoice.payment_failed  -> past_due: after a failed renewal access stays until the end of the
 *                              last paid period + grace, while Stripe retries; a first payment
 *                              that fails opens nothing. subscription.deleted ends it.
 *   charge.refunded         -> a full refund ends the purchase's access (and its add-ons'); a
 *                              partial one ends each add-on it fully covers (e.g. the $99 only)
 *                              and records the rest on the main purchase. A full item refund on a
 *                              running subscription alerts the team to stop future charges.
 *   charge.dispute.created / updated / closed / funds_withdrawn / funds_reinstated
 *                           -> a chargeback: recorded on the purchase the charge paid for (and its
 *                              same-checkout add-ons, paid by the same charge); their access is off
 *                              while it is open or once lost, and follows the usual rules again
 *                              when won. Never touches the customer's other purchases. The team is
 *                              emailed when it opens and when it ends (lib/members/disputes.ts).
 * Anything else is recorded and ignored.
 *
 * Access rules (syncEntitlements):
 *   subscription: active, trialing or past_due -> granted until current_period_end + 3 days
 *     (just current_period_end once it's set to cancel then). Anything else -> revoked.
 *   one-time: paid -> granted with no end (or access_days from the product).
 *   refunded in full -> revoked.
 *   a chargeback open or lost (dispute_hold) -> revoked, whatever the rest says; none holding -> the rules above.
 * An entitlement an admin revoked by hand stays revoked whatever Stripe says later.
 */

export const GRACE_MS = 3 * 24 * 60 * 60 * 1000;
const ACTIVE_SUBSCRIPTION = new Set(["active", "trialing", "past_due"]);

export type StripeLike = { id: string; type: string; livemode?: boolean; created: number; data: { object: unknown } };

/** The few Stripe reads the handler may need; null in the app when STRIPE_SECRET_KEY is unset. */
export interface StripeApi {
  /** Price and product ids of a Checkout Session's line items, with each item's amount_total when known. */
  lineItems(sessionId: string): Promise<LineItem[]>;
  subscription(id: string): Promise<Record<string, unknown> | null>;
  customerEmail(id: string): Promise<{ email: string | null; name: string | null } | null>;
  /** The subscription an invoice payment (by payment intent) belongs to. */
  subscriptionForPaymentIntent(paymentIntentId: string): Promise<string | null>;
}

export type LineItem = { priceId: string | null; productId: string | null; amount?: number | null };

/**
 * Products sold as an add-on to another checkout (the $99 BSC Inner Circle box on the $1 club
 * Payment Link). Never a checkout's main purchase while anything else is in the cart, whatever
 * order Stripe lists the line items in. Bought on its own, it is the main purchase.
 */
export const ADDON_PRODUCT_KEYS: ReadonlySet<string> = new Set(["bsc-inner-circle"]);

/** The club's room entitlement: who counts as already in the Booker Stock Club. */
export const CLUB_ENTITLEMENT_KEY = "club-room";

/**
 * A checkout above this (cents) may carry an add-on: if Stripe's line items can't be read
 * for it, the webhook fails (Stripe retries) rather than record the club alone. The $1 club alone
 * stays tolerant, as before.
 */
export const ADDON_CHECK_ABOVE_CENTS = 100;

export type HandleResult = { status: "processed" | "duplicate" | "ignored"; outcome: string };

type Obj = Record<string, unknown>;
const obj = (v: unknown): Obj => (v && typeof v === "object" && !Array.isArray(v) ? (v as Obj) : {});
const str = (v: unknown): string | null => (typeof v === "string" && v ? v : null);
const num = (v: unknown): number | null => (typeof v === "number" && Number.isFinite(v) ? v : null);
/** An expandable field: an id string or an object with an id. */
const idOf = (v: unknown): string | null => str(v) ?? str(obj(v).id);
const time = (seconds: unknown): string | null => {
  const n = num(seconds);
  return n === null ? null : new Date(n * 1000).toISOString();
};
const sameTime = (a: string | null, b: string | null) => (a === null || b === null ? a === b : Date.parse(a) === Date.parse(b));
const later = (a: string | null, b: string | null) => (!a ? b : !b ? a : Date.parse(a) >= Date.parse(b) ? a : b);

type Deps = {
  store: MemberStore;
  api: StripeApi | null;
  now?: () => Date;
  productMap?: Map<string, string>;
  /** #390: filled with the people this event gave access for the first time (new entitlement rows), to welcome. */
  granted?: Set<string>;
  /**
   * Filled with the purchases (id -> buyer's person id) whose welcome email (Email 01 or 02) is
   * asked for: the main purchase of a paid checkout, or one that just got its first entitlement
   * rows. Each is sent once per purchase (claimed on the purchase row), whether or not the buyer
   * has a chat account.
   */
  welcomes?: Map<string, string>;
  /** Filled with the purchase ids of Inner Circle upgrades (icup_ reference), to send Email 03 (once per purchase). */
  upgrades?: Set<string>;
  /** Filled with the chargeback alerts this event asks for, sent to the team after the database work. */
  disputes?: DisputeNotice[];
  refunds?: RefundNotice[];
};

/** STRIPE_PRODUCT_MAP="price_123:booker-stock-club,prod_456:booker-stock-club" (table rows work too). */
export function parseProductMap(value: string | undefined): Map<string, string> {
  const map = new Map<string, string>();
  for (const pair of (value ?? "").split(/[\s,]+/)) {
    const [id, key] = pair.split(/[:=]/);
    if (id && key && /^(price|prod|plink)_[A-Za-z0-9]+$/.test(id) && isEntitlementKey(key)) map.set(id, key);
  }
  return map;
}

export async function handleStripeEvent(event: StripeLike, deps: Deps): Promise<HandleResult> {
  const { store } = deps;
  const object = obj(event.data?.object);
  const record: StripeEventRecord = {
    id: event.id,
    type: event.type,
    livemode: event.livemode === true,
    created: new Date(event.created * 1000),
    objectId: str(object.id),
  };
  if ((await store.claimEvent(record)) === "duplicate") return { status: "duplicate", outcome: "already_processed" };
  try {
    const outcome = await routeAgainAfterRace(event, object, deps);
    await store.finishEvent(event.id, { outcome });
    return { status: outcome === "ignored" ? "ignored" : "processed", outcome };
  } catch (error) {
    await store.finishEvent(event.id, { error: error instanceof Error ? error.message.slice(0, 500) : "failed" }).catch(() => {});
    throw error;
  }
}

/**
 * One checkout sends several events at once, handled side by side: the one that loses a race to
 * create a row finds it when it looks again. Every write is safe to repeat; each pass can lose at
 * most one more race (the purchase, the add-on, then their access rows).
 */
async function routeAgainAfterRace(event: StripeLike, object: Obj, deps: Deps): Promise<string> {
  for (let pass = 1; ; pass += 1) {
    try {
      return await route(event, object, deps);
    } catch (error) {
      if (pass > 5 || !/duplicate key/i.test(error instanceof Error ? error.message : "")) throw error;
    }
  }
}

async function route(event: StripeLike, object: Obj, deps: Deps): Promise<string> {
  switch (event.type) {
    case "checkout.session.completed":
    case "checkout.session.async_payment_succeeded":
      return checkoutCompleted(event, object, deps);
    case "customer.subscription.created":
    case "customer.subscription.updated":
    case "customer.subscription.deleted":
      return subscriptionChanged(event, object, deps);
    case "invoice.paid":
    case "invoice.payment_succeeded":
      return invoiceChanged(event, object, deps, true);
    case "invoice.payment_failed":
      return invoiceChanged(event, object, deps, false);
    case "charge.refunded":
      return chargeRefunded(event, object, deps);
    case "charge.dispute.created":
    case "charge.dispute.updated":
    case "charge.dispute.closed":
    case "charge.dispute.funds_withdrawn":
    case "charge.dispute.funds_reinstated":
      return chargeDispute(event, object, deps);
    default:
      return "ignored";
  }
}

const addEvent = (purchase: MemberPurchase | null, id: string) =>
  [...(purchase?.event_ids ?? []).filter((e) => e !== id), id].slice(-50);

async function resolveProduct(deps: Deps, metadata: unknown, ids: (string | null)[]): Promise<string | null> {
  const wanted = str(obj(metadata).lb_product);
  if (wanted && isEntitlementKey(wanted) && (await deps.store.product(wanted))) return wanted;
  const list = ids.filter((id): id is string => !!id);
  for (const id of list) {
    const key = deps.productMap?.get(id);
    if (key) return key;
  }
  return list.length ? deps.store.productForStripeIds(list) : null;
}

/** Our product for one line item (env map first, then the table), or null. */
async function itemProduct(deps: Deps, item: LineItem): Promise<string | null> {
  const ids = [item.priceId, item.productId].filter((id): id is string => !!id);
  for (const id of ids) {
    const key = deps.productMap?.get(id);
    if (key) return key;
  }
  return ids.length ? deps.store.productForStripeIds(ids) : null;
}

type Addon = { key: string; priceId: string | null; productId: string | null; amount: number | null };

/** The checkout's add-ons: each other mapped product than the main one, with its own line amount. */
function addonsOf(keyed: { item: LineItem; key: string | null }[], mainKey: string | null): Addon[] {
  const byKey = new Map<string, Addon>();
  for (const { item, key } of keyed) {
    if (!key || key === mainKey) continue;
    const amount = num(item.amount);
    const seen = byKey.get(key);
    if (!seen) byKey.set(key, { key, priceId: item.priceId, productId: item.productId, amount });
    else seen.amount = seen.amount === null || amount === null ? null : seen.amount + amount;
  }
  return [...byKey.values()];
}

/** A missing or partial list is not evidence that Stripe removed an item. */
function subscriptionItems(sub: Obj) {
  const list = obj(sub.items);
  if (!Array.isArray(list.data) || list.has_more) return [];
  const items = list.data.map((value: unknown) => {
    const raw = obj(value);
    const price = obj(raw.price);
    const unit = num(price.unit_amount);
    return { raw, priceId: idOf(raw.price), productId: idOf(price.product), amount: unit === null ? null : unit * (num(raw.quantity) ?? 1) };
  });
  return items.every((item) => item.priceId || item.productId) ? items : [];
}

async function splitItems<T extends LineItem>(deps: Deps, items: T[]) {
  const keyed = await Promise.all(items.map(async (item) => ({ item, key: await itemProduct(deps, item) })));
  const main = keyed.filter(({ key }) => !key || !ADDON_PRODUCT_KEYS.has(key));
  return { keyed, candidates: main.length ? main : keyed };
}

/** Newer Stripe versions schedule a cancellation with a date instead of the period-end flag. */
function endsWithPeriod(sub: Obj, item: Obj) {
  const at = num(sub.cancel_at);
  const end = num(item.current_period_end) ?? num(sub.current_period_end);
  return at !== null && end !== null && at <= end;
}

/** Subscription fields across API versions (the period moved onto the items in 2025). */
function subscriptionFields(sub: Obj, item: Obj, deleted = false) {
  const price = obj(item.price);
  const status = deleted ? "canceled" : (str(sub.status) ?? "incomplete");
  return {
    status,
    current_period_start: time(sub.current_period_start ?? item.current_period_start),
    current_period_end: time(sub.current_period_end ?? item.current_period_end),
    cancel_at_period_end: sub.cancel_at_period_end === true || endsWithPeriod(sub, item),
    canceled: status === "canceled",
    canceled_at: time(sub.canceled_at ?? sub.ended_at),
    stripe_price_id: idOf(item.price),
    stripe_product_id: idOf(price.product),
    amount: num(price.unit_amount),
    currency: str(price.currency) ?? str(sub.currency),
  };
}

function blankPurchase(personId: string, kind: MemberPurchase["kind"], livemode: boolean): Omit<MemberPurchase, "id" | "created_at" | "updated_at"> {
  return {
    person_id: personId,
    product_key: null,
    kind,
    status: kind === "subscription" ? "incomplete" : "unpaid",
    stripe_customer_id: null,
    stripe_checkout_session_id: null,
    stripe_subscription_id: null,
    stripe_payment_intent_id: null,
    stripe_invoice_id: null,
    stripe_price_id: null,
    stripe_product_id: null,
    amount: null,
    currency: null,
    livemode,
    current_period_start: null,
    current_period_end: null,
    cancel_at_period_end: false,
    canceled: false,
    canceled_at: null,
    refunded: false,
    refunded_amount: 0,
    last_event_at: null,
    event_ids: [],
  };
}

/**
 * welcomeDue: a new main purchase of a membership (not an add-on). Only the insert that first
 * records it marks its welcome 'due'; a refresh of an existing row never touches the welcome.
 */
async function save(deps: Deps, existing: MemberPurchase | null, fields: Partial<MemberPurchase>, personId: string, kind: MemberPurchase["kind"], livemode: boolean, welcomeDue = false) {
  return existing
    ? deps.store.updatePurchase(existing.id, fields)
    : deps.store.insertPurchase({ ...blankPurchase(personId, kind, livemode), ...fields, ...(welcomeDue ? { welcome_email_status: "due" as const } : {}) } as Omit<MemberPurchase, "id" | "created_at" | "updated_at">);
}

/** A membership whose purchase gets a welcome: a mapped product that is not an add-on. */
const welcomeProduct = (productKey: string | null) => !!productKey && !ADDON_PRODUCT_KEYS.has(productKey);

async function checkoutCompleted(event: StripeLike, s: Obj, deps: Deps): Promise<string> {
  const paid = s.payment_status === "paid" || s.payment_status === "no_payment_required";
  if (!paid) return "awaiting_payment";
  const details = obj(s.customer_details);
  const customer = idOf(s.customer);
  let email = normalizeEmail(details.email) ?? normalizeEmail(s.customer_email);
  let name = str(details.name);
  if (!email && customer && deps.api) {
    const found = await deps.api.customerEmail(customer);
    email = normalizeEmail(found?.email);
    name ??= found?.name ?? null;
  }
  if (!email) return "no_email";
  // An upgrade from the app or the welcome email names the member it is for: attach it to them,
  // whatever email they typed at checkout (kept on the purchase as checkout_email).
  const upgrade = parseUpgradeRef(s.client_reference_id);
  let person: MemberPerson | null = upgrade ? await deps.store.personById(upgrade.personId) : null;
  if (upgrade && !person) console.warn(`stripe webhook ${event.id}: upgrade reference names no member, recorded on the checkout email`);
  person ??= await deps.store.upsertPerson(email, { name, stripe_customer_id: customer });
  const kind: MemberPurchase["kind"] = s.mode === "subscription" ? "subscription" : "one_time";
  const sessionId = str(s.id)!;
  const subscriptionId = idOf(s.subscription);
  const existing =
    (await deps.store.purchaseBy("stripe_checkout_session_id", sessionId)) ??
    (subscriptionId ? await deps.store.purchaseBy("stripe_subscription_id", subscriptionId) : null);
  let items: LineItem[] = [];
  if (deps.api) {
    try {
      items = await deps.api.lineItems(sessionId);
    } catch (error) {
      const total = num(s.amount_total);
      if (kind === "one_time" && total !== null && total > ADDON_CHECK_ABOVE_CENTS) {
        console.error(`stripe webhook ${event.id}: line items unreadable for a ${total} cent checkout (may include an add-on); failing so Stripe retries`);
        throw new Error(`line_items_unavailable: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
      }
    }
  }
  const total = num(s.amount_total);
  const recurring = kind === "subscription";
  // A line list that exceeds the checkout total cannot reliably identify what was bought.
  const unreadable = !items.length || items.some((item) => !item.priceId && !item.productId) ||
    (total !== null && items.reduce((sum, item) => sum + (item.amount ?? 0), 0) > total);
  const stale = recurring && existing && isStale(existing, event);
  const needsState = !existing || (!stale && existing.status === "incomplete");
  let sub: Obj | null = null;
  if (recurring && (needsState || unreadable)) {
    sub = obj(s.subscription).items ? obj(s.subscription) : subscriptionId && deps.api ? await deps.api.subscription(subscriptionId).catch(() => null) : null;
    if (unreadable) {
      items = subscriptionItems(sub ?? {});
      if (!items.length && total !== null && total > ADDON_CHECK_ABOVE_CENTS) throw new Error("line_items_unavailable");
    }
  }
  const raw = sub ? subscriptionItems(sub) : [];
  const matchingItem = (item: LineItem) => raw.find((i) => (i.priceId && i.priceId === item.priceId) || (i.productId && i.productId === item.productId));
  if (recurring && items.length > 1) {
    items = items.map((item) => ({ ...item, amount: item.amount ?? matchingItem(item)?.amount }));
  }
  const { keyed, candidates } = recurring || items.length > 1
    ? await splitItems(deps, items)
    : { keyed: [], candidates: items.map((item) => ({ item, key: null })) };
  const first = candidates[0]?.item ?? { priceId: null, productId: null };
  const productKey =
    existing?.product_key ?? (recurring ? candidates[0]?.key : null) ??
    (await resolveProduct(deps, s.metadata, [first.priceId, first.productId, idOf(s.payment_link), ...candidates.flatMap(({ item }) => [item.priceId, item.productId])]));
  const addons = addonsOf(keyed, productKey);
  if (recurring && total !== null) {
    let left = total;
    for (const addon of addons) {
      addon.amount = Math.min(left, addon.amount ?? Math.max(0, left - (first.amount ?? left)));
      left -= addon.amount;
    }
  }
  const addonTotal = addons.reduce<number | null>((sum, a) => (sum === null || a.amount === null ? null : sum + a.amount), 0);
  const mainAmount = total !== null && addons.length && addonTotal !== null ? Math.max(0, total - addonTotal) : total;
  const fields: Partial<MemberPurchase> = {
    person_id: person.id,
    product_key: productKey,
    stripe_customer_id: customer ?? existing?.stripe_customer_id ?? null,
    stripe_checkout_session_id: sessionId,
    stripe_subscription_id: subscriptionId ?? existing?.stripe_subscription_id ?? null,
    stripe_payment_intent_id: idOf(s.payment_intent) ?? existing?.stripe_payment_intent_id ?? null,
    stripe_invoice_id: idOf(s.invoice) ?? existing?.stripe_invoice_id ?? null,
    stripe_price_id: first.priceId ?? existing?.stripe_price_id ?? null,
    stripe_product_id: first.productId ?? existing?.stripe_product_id ?? null,
    amount: mainAmount ?? existing?.amount ?? null,
    currency: str(s.currency) ?? existing?.currency ?? null,
    event_ids: addEvent(existing, event.id),
  };
  if (upgrade) {
    fields.source = upgrade.source;
    fields.checkout_email = person.email !== email ? email : null;
  }
  if (kind === "one_time") {
    if (!existing?.refunded) fields.status = "paid";
  } else if (needsState) {
    // The subscription's own events carry its status and period; until one arrives, read it.
    if (sub) {
      const item = matchingItem(first) ?? raw[0];
      const { stripe_price_id, stripe_product_id, amount, currency, ...state } = subscriptionFields(sub, item?.raw ?? {});
      Object.assign(fields, state, {
        last_event_at: new Date(event.created * 1000).toISOString(),
        stripe_price_id: fields.stripe_price_id ?? stripe_price_id,
        stripe_product_id: fields.stripe_product_id ?? stripe_product_id,
        amount: fields.amount ?? amount,
        currency: fields.currency ?? currency,
      });
    } else fields.status = "active"; // paid checkout; the subscription events will correct it
  }
  if (stale) {
    fields.stripe_price_id = existing.stripe_price_id;
    fields.stripe_product_id = existing.stripe_product_id;
    fields.amount = existing.amount;
    fields.stripe_invoice_id = existing.stripe_invoice_id ?? fields.stripe_invoice_id;
    fields.stripe_payment_intent_id = existing.stripe_payment_intent_id ?? fields.stripe_payment_intent_id;
  }
  const purchase = await save(deps, existing, fields, person.id, kind, event.livemode === true, welcomeProduct(productKey));
  if (recurring) {
    const children = await deps.store.addonPurchases(purchase.id);
    for (const child of children) {
      if (child.person_id !== person.id) await syncEntitlements(deps, await deps.store.updatePurchase(child.id, { person_id: person.id }));
    }
    if (!stale) for (const addon of addons) await saveAddon(event, deps, purchase, addon, children);
  }
  const outcome = await syncEntitlements(deps, purchase);
  // A paid one-time checkout always asks for the welcome, even on existing rows:
  // if an add-on fails and Stripe retries, the retry still welcomes the buyer. The welcome is
  // claimed once on the purchase row, so a resend never sends twice.
  // An add-on bought on its own never asks for the welcome (see noteStandaloneAddon).
  if (!recurring && outcome.startsWith("granted") && !(productKey && ADDON_PRODUCT_KEYS.has(productKey))) {
    deps.granted?.add(person.id);
    deps.welcomes?.set(purchase.id, purchase.person_id);
  }
  await linkWebinarRegistration(event, purchase, s.client_reference_id, deps);
  if (productKey && ADDON_PRODUCT_KEYS.has(productKey)) {
    // An upgrade gets Email 03 (sent after the database work; the purchase row allows it once);
    // bought on its own without the reference, nothing is sent and a non-member is logged.
    if (upgrade && outcome.startsWith("granted")) deps.upgrades?.add(purchase.id);
    else if (!upgrade && !existing) await noteStandaloneAddon(event, deps, person.id, productKey);
  }
  if (recurring || !addons.length) return outcome;
  const done: string[] = [];
  for (const addon of addons) done.push(`${addon.key}=${await saveAddon(event, deps, purchase, addon)}`);
  return `${outcome} addons:${done.join(",")}`;
}

/**
 * An add-on bought on its own (Liz's Inner Circle-only Payment Link for existing club members): a
 * normal purchase with the add-on's product, granted as usual, but no welcome (syncEntitlements
 * leaves add-on products out of `granted`; an upgrade email comes later). A buyer without club
 * access (often a different email than their club one) is logged for a hand follow-up. No email
 * address in the log, only the person's id.
 */
async function noteStandaloneAddon(event: StripeLike, deps: Deps, personId: string, productKey: string): Promise<void> {
  const keys = await deps.store.personEntitlementKeys(personId).catch(() => null);
  if (keys?.includes(CLUB_ENTITLEMENT_KEY)) return;
  console.warn(
    `stripe webhook ${event.id}: ${productKey} bought on its own by member_people ${personId}, who has ${keys ? "no club access" : "unknown access (read failed)"}; recorded and granted, no welcome sent, follow up by hand`,
  );
}

/**
 * An add-on bought in the same checkout: its own purchase row for the same person, under
 * the main one (parent_purchase_id; no checkout session id of its own, so the session stays the
 * main row's), with the line's amount and the same payment intent. A resend or a second event
 * for the same session finds the row by (parent, product) and only refreshes it. Its entitlements
 * go through the same sync, so the person lands in `granted` once whatever the number of rows.
 */
async function saveAddon(event: StripeLike, deps: Deps, main: MemberPurchase, addon: Addon, children?: MemberPurchase[]): Promise<string> {
  const existing = (children ?? await deps.store.addonPurchases(main.id)).find((p) => p.product_key === addon.key) ?? null;
  const fields: Partial<MemberPurchase> = {
    person_id: main.person_id,
    product_key: addon.key,
    parent_purchase_id: main.id,
    stripe_customer_id: main.stripe_customer_id ?? existing?.stripe_customer_id ?? null,
    stripe_payment_intent_id: main.stripe_payment_intent_id ?? existing?.stripe_payment_intent_id ?? null,
    stripe_price_id: addon.priceId ?? existing?.stripe_price_id ?? null,
    stripe_product_id: addon.productId ?? existing?.stripe_product_id ?? null,
    amount: addon.amount ?? existing?.amount ?? null,
    currency: main.currency ?? existing?.currency ?? null,
    source: "checkout",
    event_ids: addEvent(existing, event.id),
  };
  if (main.kind === "subscription") {
    Object.assign(fields, {
      status: existing?.refunded ? existing.status : main.status,
      current_period_start: main.current_period_start,
      current_period_end: main.current_period_end,
      cancel_at_period_end: main.cancel_at_period_end,
      canceled: main.canceled,
      canceled_at: main.canceled_at,
      last_event_at: main.last_event_at,
    });
    return syncEntitlements(deps, await save(deps, existing, fields, main.person_id, main.kind, main.livemode));
  }
  // A refund of the payment ends the add-on with the main purchase.
  if (main.refunded) Object.assign(fields, { refunded: true, status: "refunded" });
  else if (!existing?.refunded) fields.status = "paid";
  const purchase = await save(deps, existing, fields, main.person_id, "one_time", main.livemode);
  return syncEntitlements(deps, purchase);
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/;

/**
 * The webinar registration a checkout came from: the briefing's offer link carries the
 * registration's id as client_reference_id. Recorded on the purchase so a buyer who paid with
 * another email still counts as bought (lib/webinar/adminStats.ts). Runs after access is granted
 * and never throws: a missing, malformed or unknown id is ignored (logged without the value), and
 * a failure here changes neither the grant nor the webhook's answer. A retry finds the link made.
 */
async function linkWebinarRegistration(event: StripeLike, purchase: MemberPurchase, value: unknown, deps: Deps): Promise<void> {
  const ref = typeof value === "string" ? value.trim().toLowerCase() : "";
  if (!ref || parseUpgradeRef(ref)) return; // an Inner Circle upgrade reference, not a registration
  if (!UUID_RE.test(ref)) {
    console.warn(`stripe webhook ${event.id}: client_reference_id is not a registration id, ignored`);
    return;
  }
  if (purchase.webinar_registration_id === ref) return;
  if (purchase.webinar_registration_id) {
    console.warn(`stripe webhook ${event.id}: purchase already linked to another registration, kept`);
    return;
  }
  if (!deps.store.linkWebinarRegistration) return;
  try {
    if ((await deps.store.linkWebinarRegistration(purchase.id, ref)) === "unknown_registration")
      console.warn(`stripe webhook ${event.id}: client_reference_id matches no webinar registration, ignored`);
  } catch (error) {
    console.error(`stripe webhook ${event.id}: webinar registration link failed: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
  }
}

/** The purchase row for a subscription, made from Stripe when its checkout hasn't arrived yet. */
async function subscriptionPurchase(deps: Deps, subscriptionId: string, customer: string | null, livemode: boolean) {
  const existing = await deps.store.purchaseBy("stripe_subscription_id", subscriptionId);
  if (existing) return { existing, personId: existing.person_id };
  let person = customer ? await deps.store.personByCustomer(customer) : null;
  if (!person && customer && deps.api) {
    const found = await deps.api.customerEmail(customer);
    const email = normalizeEmail(found?.email);
    if (email) person = await deps.store.upsertPerson(email, { name: found?.name ?? null, stripe_customer_id: customer });
  }
  return person ? { existing: null, personId: person.id, livemode } : null;
}

const isStale = (row: MemberPurchase, event: StripeLike) => !!row.last_event_at && Date.parse(row.last_event_at) > event.created * 1000;

async function subscriptionChanged(event: StripeLike, sub: Obj, deps: Deps): Promise<string> {
  const subscriptionId = str(sub.id)!;
  const customer = idOf(sub.customer);
  const found = await subscriptionPurchase(deps, subscriptionId, customer, event.livemode === true);
  // No buyer known yet (no checkout, no customer email): the checkout event will read it.
  if (!found) return "waiting_for_checkout";
  const { existing, personId } = found;
  const eventAt = new Date(event.created * 1000).toISOString();
  if (existing && isStale(existing, event)) return "stale";
  const deleted = event.type === "customer.subscription.deleted";
  const { keyed, candidates } = await splitItems(deps, subscriptionItems(sub));
  const first = candidates[0];
  const state = subscriptionFields(sub, first?.item.raw ?? {}, deleted);
  // Events of the same second can arrive in any order. Stripe never revives a canceled subscription
  // and never goes back to "incomplete", so those are older news.
  if (existing && !deleted && (existing.canceled || (state.status === "incomplete" && existing.status !== "incomplete"))) return "stale";
  const productKey = existing?.product_key ?? first?.key ?? (await resolveProduct(deps, sub.metadata, [state.stripe_price_id, state.stripe_product_id]));
  if (existing && !first) {
    state.stripe_price_id = existing.stripe_price_id;
    state.stripe_product_id = existing.stripe_product_id;
    state.current_period_start ??= existing.current_period_start;
    state.current_period_end ??= existing.current_period_end;
  }
  // A status change carries catalog prices. Keep the actual shares from checkout
  // or the paid invoice until a price or billing period changes.
  const samePeriod = existing && sameTime(existing.current_period_end, state.current_period_end);
  const keepAmount = samePeriod && existing.stripe_price_id === state.stripe_price_id && existing.amount !== null;
  const purchase = await save(
    deps,
    existing,
    {
      ...state,
      amount: keepAmount ? existing.amount : first?.item.amount ?? existing?.amount ?? null,
      product_key: productKey,
      stripe_subscription_id: subscriptionId,
      stripe_customer_id: customer ?? existing?.stripe_customer_id ?? null,
      last_event_at: eventAt,
      event_ids: addEvent(existing, event.id),
    },
    personId,
    "subscription",
    event.livemode === true,
    welcomeProduct(productKey),
  );
  if (first || deleted) {
    const children = await deps.store.addonPurchases(purchase.id);
    const addons = addonsOf(keyed, productKey);
    for (const addon of addons) {
      const prior = children.find((row) => row.product_key === addon.key);
      if (samePeriod && prior && prior.status !== "removed" && prior.stripe_price_id === addon.priceId) addon.amount = prior.amount ?? addon.amount;
      await saveAddon(event, deps, purchase, addon, children);
    }
    for (const child of children) {
      if (addons.some((a) => a.key === child.product_key) || isStale(child, event) || child.status === "removed") continue;
      if (deleted) await saveAddon(event, deps, purchase, addonFromRow(child), children);
      else if (event.type === "customer.subscription.updated" && keyed.every((i) => i.key)) {
        const removed = await deps.store.updatePurchase(child.id, {
          status: "removed", canceled: true, canceled_at: eventAt, last_event_at: eventAt, event_ids: addEvent(child, event.id),
        });
        await syncEntitlements(deps, removed);
      }
    }
  }
  return syncEntitlements(deps, purchase);
}

function addonFromRow(row: MemberPurchase): Addon {
  return { key: row.product_key!, priceId: row.stripe_price_id, productId: row.stripe_product_id, amount: row.amount };
}

function invoiceSubscription(inv: Obj): string | null {
  return idOf(inv.subscription) ?? idOf(obj(obj(inv.parent).subscription_details).subscription);
}

/** Invoice lines can use price or pricing.price_details.price. Sum credits and charges by price. */
function invoiceLines(inv: Obj) {
  const amounts = new Map<string, number>();
  const products = new Map<string, string | null>();
  let start: string | null = null;
  let end: string | null = null;
  const lines = obj(inv.lines).data;
  for (const line of Array.isArray(lines) ? lines.map(obj) : []) {
    const price = idOf(line.price) ?? idOf(obj(obj(line.pricing).price_details).price);
    const discounts = Array.isArray(line.discount_amounts) ? line.discount_amounts.map(obj) : [];
    const listed = num(line.amount);
    const amount = listed === null ? null : listed - discounts.reduce((sum, d) => sum + (num(d.amount) ?? 0), 0);
    if (price && amount !== null) {
      amounts.set(price, (amounts.get(price) ?? 0) + amount);
      products.set(price, idOf(obj(line.price).product) ?? idOf(obj(obj(line.pricing).price_details).product));
    }
    start = later(start, time(obj(line.period).start));
    end = later(end, time(obj(line.period).end));
  }
  return { amounts, products, start, end };
}

async function invoiceChanged(event: StripeLike, inv: Obj, deps: Deps, paid: boolean): Promise<string> {
  const subscriptionId = invoiceSubscription(inv);
  if (!subscriptionId) return "not_a_subscription";
  let found = await subscriptionPurchase(deps, subscriptionId, idOf(inv.customer), event.livemode === true);
  if (!found) return "waiting_for_checkout";
  if (!found.existing) {
    if (!paid) return "waiting_for_checkout";
    // Make the row from the subscription itself, then apply the payment.
    const sub = deps.api ? await deps.api.subscription(subscriptionId).catch(() => null) : null;
    if (!sub) return "waiting_for_checkout";
    await subscriptionChanged({ ...event, type: "customer.subscription.updated", data: { object: sub } }, sub, deps);
    found = await subscriptionPurchase(deps, subscriptionId, idOf(inv.customer), event.livemode === true);
    if (!found?.existing) return "waiting_for_checkout";
  }
  const existing = found.existing!;
  // An invoice says what was paid, never which items or cancel date the subscription has, so it does
  // not move last_event_at: a subscription event of the same moment that arrives after it still counts.
  // One older than the state we have changes no status; its payment is kept if it is the one on record,
  // the first, or for the same period, so a refund finds the purchase and what it paid for.
  const stale = isStale(existing, event);
  const { amounts, products, start, end } = invoiceLines(inv);
  const thisPeriod = !!end && !!existing.current_period_end && Date.parse(end) >= Date.parse(existing.current_period_end);
  if (stale && (paid ? existing.stripe_invoice_id && existing.stripe_invoice_id !== str(inv.id) && !thisPeriod : existing.status !== "past_due")) return "stale";
  // A failed try that arrives after the same invoice was paid is old news.
  if (!paid && existing.status === "active" && existing.stripe_invoice_id && existing.stripe_invoice_id === str(inv.id)) return "stale";
  const children = (await deps.store.addonPurchases(existing.id)).filter((row) => row.status !== "removed");
  let remaining = paid ? num(inv.amount_paid) : null;
  const mainLine = amounts.get(existing.stripe_price_id ?? "");
  const addons = children.map(addonFromRow);
  // An item the invoice does not list was not charged on it (an item added mid-year is billed alone): its amount stays.
  const listed = (priceId: string | null) => !amounts.size || amounts.has(priceId ?? "");
  for (const addon of addons) {
    if (!paid || !listed(addon.priceId)) continue;
    const share = amounts.get(addon.priceId ?? "") ?? addon.amount;
    if (share !== null) addon.amount = Math.max(0, Math.min(remaining ?? share, share));
    if (remaining !== null) remaining -= addon.amount ?? 0;
  }
  // An add-on added mid-year and billed alone, whose own event is still on the way: Stripe sends this
  // invoice again, and by then there is a row to put the money on. If the item is already gone again,
  // the money is still not the club's.
  let forAnother = false;
  if (paid && existing.stripe_price_id && !listed(existing.stripe_price_id)) {
    for (const price of amounts.keys()) {
      if (addons.some((addon) => addon.priceId === price)) continue;
      const key = await itemProduct(deps, { priceId: price, productId: products.get(price) ?? null });
      if (key && key !== existing.product_key && ADDON_PRODUCT_KEYS.has(key)) {
        if (!stale) throw new Error("invoice_before_its_item");
        forAnother = true;
      }
    }
  }
  const mainCharged = listed(existing.stripe_price_id) || !(forAnother || addons.some((addon) => amounts.has(addon.priceId ?? "")));
  // An item we have no row for yet (its event is still on the way) is not the club's money.
  const known = new Set([existing.stripe_price_id, ...addons.map((addon) => addon.priceId)]);
  if (mainLine !== undefined && remaining !== null && [...amounts.keys()].some((price) => !known.has(price))) remaining = Math.min(remaining, mainLine);
  // A payment that fails before the first one went through never opens access.
  const failedStatus = ACTIVE_SUBSCRIPTION.has(existing.status) ? "past_due" : existing.status;
  const purchase = await deps.store.updatePurchase(existing.id, {
    status: existing.canceled || stale ? existing.status : paid ? "active" : failedStatus,
    stripe_invoice_id: str(inv.id),
    event_ids: addEvent(existing, event.id),
    ...(paid ? {
      current_period_start: later(existing.current_period_start, start),
      current_period_end: later(existing.current_period_end, end),
      stripe_payment_intent_id: idOf(inv.payment_intent) ?? existing.stripe_payment_intent_id,
      amount: mainCharged ? (remaining ?? mainLine ?? existing.amount) : existing.amount,
      currency: str(inv.currency) ?? existing.currency,
    } : {}),
  });
  for (const addon of addons) await saveAddon(event, deps, purchase, addon, children);
  // Stripe moves the period on before it charges a renewal, so the unpaid year is not theirs yet:
  // access runs to the start of that period plus the grace days.
  if (!paid && purchase.status === "past_due" && inv.billing_reason === "subscription_cycle" && start) {
    const until = new Date(Date.parse(start) + GRACE_MS).toISOString();
    for (const row of await deps.store.addonPurchases(purchase.id)) await syncEntitlements(deps, row, until);
    return syncEntitlements(deps, purchase, until);
  }
  return syncEntitlements(deps, purchase);
}

/**
 * The purchase a charge paid for: by payment intent, then invoice, then (a subscription renewal
 * whose payment intent we never stored) the invoice payment's subscription. An add-on shares its
 * checkout's payment (and may be the newest row for it): the main purchase is returned.
 */
async function purchaseForCharge(deps: Deps, paymentIntent: string | null, invoice: string | null, { strict = false } = {}): Promise<MemberPurchase | null> {
  let purchase =
    (paymentIntent ? await deps.store.purchaseBy("stripe_payment_intent_id", paymentIntent) : null) ??
    (invoice ? await deps.store.purchaseBy("stripe_invoice_id", invoice) : null);
  if (!purchase && paymentIntent && deps.api) {
    // strict (disputes): a failed Stripe read throws, so the webhook answers 500 and Stripe resends;
    // only a real "no subscription" counts as no match.
    const lookup = deps.api.subscriptionForPaymentIntent(paymentIntent);
    const subscriptionId = strict ? await lookup : await lookup.catch(() => null);
    if (subscriptionId) purchase = await deps.store.purchaseBy("stripe_subscription_id", subscriptionId);
  }
  if (purchase?.parent_purchase_id) purchase = (await deps.store.purchaseById(purchase.parent_purchase_id)) ?? purchase;
  return purchase;
}

async function chargeRefunded(event: StripeLike, ch: Obj, deps: Deps): Promise<string> {
  // strict: a yearly payment is only found through Stripe, and a refund we miss leaves access on.
  const purchase = await purchaseForCharge(deps, idOf(ch.payment_intent), idOf(ch.invoice), { strict: true });
  if (!purchase) return "unknown_purchase";
  const addons = purchase.parent_purchase_id ? [] : await deps.store.addonPurchases(purchase.id);
  const amount = num(ch.amount) ?? 0;
  const refundedAmount = num(ch.amount_refunded) ?? 0;
  const recurring = purchase.kind === "subscription";
  const whole = ch.refunded === true || (amount > 0 && refundedAmount >= amount);
  // An item added mid-year is billed alone: refunding all of that charge ends that item only.
  const rows = [purchase, ...addons.filter((row) => row.status !== "removed")];
  const paidFor = rows.filter((row) => row.amount === amount);
  const alone = recurring && whole && rows.length > 1 && paidFor.length === 1 && rows.reduce((sum, row) => sum + (row.amount ?? 0), 0) > amount ? paidFor[0] : null;
  const full = whole && !alone;
  // Which add-ons the refund covers. Full: all of them. Partial: amount_refunded is the charge's
  // running total, so walk the add-ons newest first and end each one it fully covers (refunding
  // just the $99 ends the Inner Circle and leaves the club). What's left is the main row's part.
  let remaining = refundedAmount;
  const ending: MemberPurchase[] = [];
  for (const addon of [...addons].reverse()) {
    const price = addon.amount ?? 0;
    if (alone ? alone.id === addon.id : full || (price > 0 && remaining >= price)) {
      ending.push(addon);
      remaining = Math.max(0, remaining - price);
    }
  }
  // Exactly the club's share: half of the add-on given back is not a refund of the club.
  const endMain = full || (alone ? alone.id === purchase.id : recurring && addons.length > 0 && !!purchase.amount && remaining === purchase.amount);
  const updated = await deps.store.updatePurchase(purchase.id, {
    refunded: purchase.refunded || endMain,
    refunded_amount: recurring ? Math.max(purchase.refunded_amount, remaining) : addons.length ? remaining : Math.max(purchase.refunded_amount ?? 0, refundedAmount),
    status: full && purchase.kind === "one_time" ? "refunded" : purchase.status,
    event_ids: addEvent(purchase, event.id),
  });
  const ended: string[] = [];
  for (const addon of ending) {
    const row = await deps.store.updatePurchase(addon.id, {
      refunded: true,
      refunded_amount: Math.max(addon.refunded_amount ?? 0, addon.amount ?? 0),
      status: "refunded",
      event_ids: addEvent(addon, event.id),
    });
    ended.push(`${addon.product_key}=${await syncEntitlements(deps, row)}`);
  }
  const mainOutcome = endMain ? await syncEntitlements(deps, updated) : null;
  // The same event can retry after one of its writes failed. A completed event is
  // already filtered by claimEvent. A different event for the same refund is not new.
  const newlyEnded = [...(endMain ? [purchase] : []), ...ending].filter(
    (row) => (!row.refunded || row.event_ids.includes(event.id)) && row.status !== "removed",
  );
  if (deps.refunds && recurring && newlyEnded.length && purchase.stripe_subscription_id &&
      !purchase.canceled && !purchase.cancel_at_period_end && ACTIVE_SUBSCRIPTION.has(purchase.status)) {
    const person = await deps.store.personById(purchase.person_id).catch(() => null);
    const products = await Promise.all(newlyEnded.map(async (row) =>
      (row.product_key && (await deps.store.product(row.product_key).catch(() => null))?.name) || "membership"));
    deps.refunds.push({
      eventId: event.id, subscriptionId: purchase.stripe_subscription_id, livemode: purchase.livemode,
      buyer: person?.name || person?.email || "a member", products, renews: purchase.current_period_end,
      removeItem: !full && addons.some((row) => row.status !== "removed"),
      key: `${idOf(ch) ?? purchase.id}-${refundedAmount}`,
    });
  }
  if (mainOutcome) return mainOutcome;
  return ended.length ? `partial_refund addons:${ended.join(",")}` : "partial_refund";
}

/**
 * A chargeback (charge.dispute.*; the event's object is the dispute). Recorded, one row per
 * dispute (member_purchase_disputes), on the purchase the disputed charge paid for and on its
 * same-checkout add-ons (the Inner Circle ticked on the club's checkout was paid by the same
 * charge); no other purchase of the person is read or changed. Each purchase's dispute_hold comes
 * from all its disputes, and the access rule (purchaseAccess) does the rest: off while any
 * chargeback on it is open or once one is lost; won or closed lets the usual rules apply again
 * only when no other dispute on it holds. An inquiry (warning_* or a still-refundable charge) is
 * recorded and reported but never switches access off.
 *
 * Unknown purchase: recorded (the event's outcome), the team is told, the answer is still 200. A
 * Stripe read that fails while looking the purchase up throws instead (500, Stripe resends).
 * Order: a final status (won, lost, closed) is never undone by an older open status arriving late.
 * The team is emailed the first time we see a dispute, when an inquiry becomes a chargeback, and
 * when it reaches a final status.
 */
async function chargeDispute(event: StripeLike, d: Obj, deps: Deps): Promise<string> {
  const disputeId = str(d.id);
  if (!disputeId) return "no_dispute_id";
  const status = str(d.status) ?? "needs_response";
  const charge = obj(d.charge);
  const chargeId = idOf(d.charge);
  const paymentIntent = idOf(d.payment_intent) ?? idOf(charge.payment_intent);
  const eventAt = new Date(event.created * 1000).toISOString();
  const inquiryNow = isInquiry(status, d.is_charge_refundable);
  const base = {
    eventId: event.id,
    disputeId,
    reason: str(d.reason),
    amount: num(d.amount),
    currency: str(d.currency),
    evidenceDueBy: time(obj(d.evidence_details).due_by),
    livemode: event.livemode === true,
    chargeId,
    paymentIntentId: paymentIntent,
  };
  const purchase = await purchaseForCharge(deps, paymentIntent, idOf(charge.invoice), { strict: true });
  if (!purchase) {
    // No email address in the log, only Stripe's ids.
    console.warn(`stripe webhook ${event.id}: dispute ${disputeId} (${status}) matches no member purchase; recorded, nothing switched off`);
    if (event.type === "charge.dispute.created" || event.type === "charge.dispute.closed")
      deps.disputes?.push({ ...base, kind: disputeNoticeKind(status, inquiryNow), status, inquiry: inquiryNow, person: null, purchases: [], cancelSubscriptionIds: [] });
    return `dispute_${status}:unknown_purchase`;
  }
  const rows = [purchase, ...(await deps.store.addonPurchases(purchase.id))];
  let before: MemberDispute | null = null;
  let after: MemberDispute | null = null;
  const outcomes: { row: MemberPurchase; outcome: string }[] = [];
  for (const row of rows) {
    const existing = await deps.store.purchaseDisputes(row.id);
    const prev = existing.find((x) => x.dispute_id === disputeId) ?? null;
    // A final status sticks: an older, open status delivered late never undoes it.
    const kept = !!prev && DISPUTE_FINAL.has(prev.status) && !DISPUTE_FINAL.has(status);
    const next = kept ? prev!.status : status;
    const saved = await deps.store.saveDispute({
      dispute_id: disputeId,
      purchase_id: row.id,
      status: next,
      // An inquiry that ended (warning_closed) stays one; won or lost was a chargeback.
      inquiry: kept ? prev!.inquiry : next.startsWith("warning_") || (inquiryNow && !DISPUTE_FINAL.has(next)),
      reason: base.reason ?? prev?.reason ?? null,
      amount: base.amount ?? prev?.amount ?? null,
      currency: base.currency ?? prev?.currency ?? null,
      charge_id: chargeId ?? prev?.charge_id ?? null,
      payment_intent_id: paymentIntent ?? prev?.payment_intent_id ?? null,
      disputed_at: time(d.created) ?? prev?.disputed_at ?? eventAt,
      evidence_due_by: base.evidenceDueBy ?? prev?.evidence_due_by ?? null,
      closed_at: DISPUTE_FINAL.has(next) ? (prev?.closed_at ?? eventAt) : null,
      event_ids: [...(prev?.event_ids ?? []).filter((e) => e !== event.id), event.id].slice(-50),
    });
    if (row.id === purchase.id) [before, after] = [prev, saved];
    const all = [...existing.filter((x) => x.dispute_id !== disputeId), saved];
    const shown = governingDispute(all)!;
    const updated = await deps.store.updatePurchase(row.id, {
      dispute_hold: purchaseDisputeHold(all),
      dispute_id: shown.dispute_id,
      dispute_status: shown.status,
      dispute_inquiry: shown.inquiry,
      dispute_reason: shown.reason,
      dispute_amount: shown.amount,
      disputed_at: shown.disputed_at,
      dispute_evidence_due_by: shown.evidence_due_by,
      dispute_closed_at: shown.closed_at,
      event_ids: addEvent(row, event.id),
    });
    outcomes.push({ row: updated, outcome: await syncEntitlements(deps, updated) });
  }
  const mine = after!;
  const prior = before as MemberDispute | null;
  const notify = !prior || (DISPUTE_FINAL.has(mine.status) && !DISPUTE_FINAL.has(prior.status)) || (prior.inquiry && !mine.inquiry && !DISPUTE_FINAL.has(mine.status));
  if (notify && deps.disputes) {
    const person = await deps.store.personById(purchase.person_id).catch(() => null);
    const purchases = await Promise.all(
      outcomes.map(async ({ row, outcome }) => ({
        id: row.id,
        productName: (row.product_key ? (await deps.store.product(row.product_key).catch(() => null))?.name : null) ?? row.product_key ?? "Unknown product",
        kind: row.kind,
        accessOn: outcome.startsWith("granted"),
        subscriptionId: row.stripe_subscription_id,
        canceled: row.canceled,
        refunded: row.refunded,
        hold: row.dispute_hold ?? null,
      })),
    );
    deps.disputes.push({
      ...base,
      kind: disputeNoticeKind(mine.status, mine.inquiry),
      status: mine.status,
      inquiry: mine.inquiry,
      person: person ? { name: person.name, email: person.email } : null,
      purchases,
      // The app's Stripe key is read-only: a running subscription held by a lost chargeback is Liz's to cancel.
      cancelSubscriptionIds: outcomes
        .filter(({ row }) => row.dispute_hold === "lost" && row.kind === "subscription" && row.stripe_subscription_id && !row.canceled)
        .map(({ row }) => row.stripe_subscription_id!),
    });
  }
  const [first, ...addons] = outcomes;
  const label = `${mine.inquiry ? "inquiry" : "dispute"}_${mine.status}`;
  return addons.length ? `${label} ${first.outcome} addons:${addons.map(({ row, outcome }) => `${row.product_key}=${outcome}`).join(",")}` : `${label} ${first.outcome}`;
}

/** Whether a purchase gives access now, and until when. */
type AccessFields = Pick<MemberPurchase, "kind" | "status" | "created_at" | "current_period_end" | "cancel_at_period_end" | "refunded" | "dispute_hold">;
export function purchaseAccess(purchase: AccessFields, product: Pick<MemberProduct, "access_days">, now: Date): { active: boolean; endsAt: string | null; reason: string } {
  if (purchase.refunded) return { active: false, endsAt: null, reason: "refunded" };
  // A chargeback: nothing while it is open or once lost, whatever Stripe says about payments.
  if (purchase.dispute_hold) return { active: false, endsAt: null, reason: purchase.dispute_hold === "lost" ? "dispute_lost" : "disputed" };
  if (purchase.kind === "one_time") {
    if (purchase.status !== "paid") return { active: false, endsAt: null, reason: `payment_${purchase.status}` };
    const endsAt = product.access_days ? new Date(Date.parse(purchase.created_at) + product.access_days * 86400000).toISOString() : null;
    return { active: true, endsAt, reason: "paid" };
  }
  if (!ACTIVE_SUBSCRIPTION.has(purchase.status)) return { active: false, endsAt: null, reason: `subscription_${purchase.status}` };
  const periodEnd = purchase.current_period_end ? Date.parse(purchase.current_period_end) : null;
  const endsAt =
    periodEnd === null
      ? new Date(now.getTime() + GRACE_MS) // provisional until the subscription's period arrives
      : new Date(purchase.cancel_at_period_end ? periodEnd : periodEnd + GRACE_MS);
  return { active: true, endsAt: endsAt.toISOString(), reason: purchase.status };
}

/**
 * Make the purchase's entitlement rows match its state. Returns the handler's outcome.
 * noLaterThan caps the end after a failed renewal; while the payment is past due nothing moves it
 * later again, and the next paid invoice does.
 */
export async function syncEntitlements(deps: Deps, purchase: MemberPurchase, noLaterThan: string | null = null): Promise<string> {
  if (!purchase.product_key) return "unmapped_product";
  const product = await deps.store.product(purchase.product_key);
  if (!product) return "unknown_product";
  const now = deps.now?.() ?? new Date();
  const access = purchaseAccess(purchase, product, now);
  const rows = await deps.store.purchaseEntitlements(purchase.id);
  if (!access.active) {
    for (const row of rows.filter((r) => !r.revoked_at))
      await deps.store.updateEntitlement(row.id, { revoked_at: now.toISOString(), revoked_by: "stripe", revoked_reason: access.reason });
    return `revoked:${access.reason}`;
  }
  // The checkout may have moved the purchase to another member since this handler read it.
  const personId = (await deps.store.purchaseById(purchase.id))?.person_id ?? purchase.person_id;
  let inserted = false;
  for (const key of product.entitlements) {
    const row = rows.find((r) => r.entitlement_key === key);
    const ends = [access.endsAt, noLaterThan, purchase.status === "past_due" && row && !row.revoked_at ? row.ends_at : null].filter((at): at is string => !!at);
    const endsAt = ends.length ? ends.reduce((a, b) => (Date.parse(b) < Date.parse(a) ? b : a)) : null;
    if (!row) {
      inserted = true;
      await deps.store.insertEntitlement({
        person_id: personId,
        entitlement_key: key,
        product_key: product.key,
        purchase_id: purchase.id,
        starts_at: now.toISOString(),
        ends_at: endsAt,
        granted_by: "stripe",
        granted_by_user: null,
        note: null,
        revoked_at: null,
        revoked_by: null,
        revoked_by_user: null,
        revoked_reason: null,
      });
    } else if (row.revoked_by === "admin") {
      continue; // an admin's revoke stands
    } else if (row.person_id !== personId || !sameTime(row.ends_at, endsAt) || row.revoked_at) {
      await deps.store.updateEntitlement(row.id, { person_id: personId, ends_at: endsAt, revoked_at: null, revoked_by: null, revoked_reason: null });
    }
  }
  // A renewal, a resend or a late event only moves existing rows; a new row is a first grant.
  // An add-on product never triggers the welcome by itself: with the club in the same checkout
  // the club's grant does (one welcome); bought alone, there's no welcome for now.
  if (inserted && purchase.kind === "subscription" && ADDON_PRODUCT_KEYS.has(product.key) &&
      (purchase.source === "app" || purchase.source === "email")) deps.upgrades?.add(purchase.id);
  if (inserted && !ADDON_PRODUCT_KEYS.has(product.key)) {
    deps.granted?.add(personId);
    deps.welcomes?.set(purchase.id, personId);
  }
  return `granted:${access.reason}`;
}
