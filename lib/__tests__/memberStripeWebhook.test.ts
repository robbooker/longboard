import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { memoryMemberStore } from "./memberMemoryStore";
import { GRACE_MS, handleStripeEvent, parseProductMap, purchaseAccess } from "@/lib/members/stripeEvents";
import type { StripeApi } from "@/lib/members/stripeEvents";

// #384: the Stripe webhook end to end on memory: real Stripe signatures (generateTestHeaderString),
// each event type, idempotency, ordering and the access rules. No Stripe request is ever made.
const m = vi.hoisted(() => ({ mem: null as unknown as ReturnType<typeof import("./memberMemoryStore").memoryMemberStore>, api: null as unknown }));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({}) }));
vi.mock("@/lib/members/memberStore", () => ({ supabaseMemberStore: () => m.mem.store }));
vi.mock("@/lib/members/stripeApi", () => ({ stripeApi: () => m.api }));
import { POST } from "@/app/api/stripe/webhook/route";
import { NextRequest } from "next/server";

const SECRET = "whsec_synthetic_test_secret_never_a_real_one";
const DAY = 86400;
const nowS = () => Math.floor(Date.now() / 1000);
let seq = 0;
const event = (type: string, object: Record<string, unknown>, extra: Record<string, unknown> = {}) => ({
  id: `evt_test_${++seq}`,
  object: "event",
  api_version: "2026-09-30.endive",
  created: nowS() + seq,
  livemode: false,
  pending_webhooks: 1,
  request: { id: null, idempotency_key: null },
  type,
  data: { object },
  ...extra,
});
const deliver = async (payload: object, { secret = SECRET, tamper = false, signature }: { secret?: string; tamper?: boolean; signature?: string | null } = {}) => {
  const body = JSON.stringify(payload);
  const header = signature === undefined ? Stripe.webhooks.generateTestHeaderString({ payload: body, secret }) : signature;
  const headers: Record<string, string> = { "content-type": "application/json" };
  if (header !== null) headers["stripe-signature"] = header;
  const response = await POST(new NextRequest("https://chat.robbooker.com/api/stripe/webhook", { method: "POST", headers, body: tamper ? body.replace("buyer", "other") : body }));
  return { status: response.status, body: await response.json() };
};
const checkout = (over: Record<string, unknown> = {}) => ({
  id: `cs_test_${seq}abcdefghijkl`,
  object: "checkout.session",
  mode: "payment",
  payment_status: "paid",
  status: "complete",
  amount_total: 4900,
  currency: "usd",
  customer: "cus_test_buyer",
  customer_details: { email: " Buyer@Example.test ", name: "Bea Buyer" },
  payment_intent: "pi_test_one",
  subscription: null,
  metadata: {},
  ...over,
});
const subscription = (over: Record<string, unknown> = {}, periodEnd = nowS() + 30 * DAY) => ({
  id: "sub_test_club",
  object: "subscription",
  customer: "cus_test_buyer",
  status: "active",
  cancel_at_period_end: false,
  canceled_at: null,
  currency: "usd",
  metadata: {},
  // Current API versions keep the period on the item.
  items: { object: "list", data: [{ id: "si_1", current_period_start: periodEnd - 30 * DAY, current_period_end: periodEnd, price: { id: "price_club_monthly", product: "prod_club", unit_amount: 2900, currency: "usd" } }] },
  ...over,
});
const fakeApi = (over: Partial<StripeApi> = {}): StripeApi => ({
  lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club" }]),
  subscription: vi.fn(async () => subscription()),
  customerEmail: vi.fn(async () => ({ email: "buyer@example.test", name: "Bea Buyer" })),
  subscriptionForPaymentIntent: vi.fn(async () => null),
  ...over,
});

beforeEach(() => {
  m.mem = memoryMemberStore();
  m.api = fakeApi();
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  delete process.env.STRIPE_PRODUCT_MAP;
});

describe("signature", () => {
  it("refuses a missing, wrong-secret, tampered or stale signature before reading anything", async () => {
    const payload = event("checkout.session.completed", checkout());
    expect((await deliver(payload, { signature: null })).status).toBe(400);
    expect(await deliver(payload, { secret: "whsec_someone_else" })).toMatchObject({ status: 400, body: { error: "invalid_signature" } });
    expect((await deliver(payload, { tamper: true })).status).toBe(400);
    const old = Stripe.webhooks.generateTestHeaderString({ payload: JSON.stringify(payload), secret: SECRET, timestamp: nowS() - 3600 });
    expect((await deliver(payload, { signature: old })).status).toBe(400);
    expect(m.mem.events.size).toBe(0);
    expect(m.mem.people).toHaveLength(0);
  });
  it("is closed until STRIPE_WEBHOOK_SECRET is set", async () => {
    delete process.env.STRIPE_WEBHOOK_SECRET;
    expect(await deliver(event("checkout.session.completed", checkout()))).toMatchObject({ status: 503, body: { error: "webhook_not_configured" } });
  });
});

describe("checkout.session.completed", () => {
  it("records the buyer by normalized email and grants the club's entitlements once, however often Stripe resends", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_unknown", productId: "prod_unknown" }]) });
    const payload = event("checkout.session.completed", checkout({ metadata: { lb_product: "booker-stock-club" } }));
    expect(await deliver(payload)).toMatchObject({ status: 200, body: { status: "processed", outcome: "granted:paid" } });
    expect(await deliver(payload)).toMatchObject({ status: 200, body: { status: "duplicate" } });
    expect(m.mem.people).toEqual([expect.objectContaining({ email: "buyer@example.test", name: "Bea Buyer", stripe_customer_id: "cus_test_buyer" })]);
    expect(m.mem.purchases).toEqual([expect.objectContaining({ kind: "one_time", status: "paid", amount: 4900, currency: "usd", product_key: "booker-stock-club", stripe_payment_intent_id: "pi_test_one", event_ids: [payload.id] })]);
    expect(m.mem.entitlements.map((e) => [e.entitlement_key, e.granted_by, e.ends_at])).toEqual([["club-room", "stripe", null], ["gainers", "stripe", null], ["reader", "stripe", null]]);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
  });
  it("maps the product from the price in the table, the env map, or not at all", async () => {
    await deliver(event("checkout.session.completed", checkout()));
    expect(m.mem.purchases[0]).toMatchObject({ product_key: "booker-stock-club", stripe_price_id: "price_club_monthly" });
    m.mem = memoryMemberStore();
    m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_envonly1", productId: null }]) });
    process.env.STRIPE_PRODUCT_MAP = "price_envonly1:one-month-pass";
    expect((await deliver(event("checkout.session.completed", checkout()))).body.outcome).toBe("granted:paid");
    expect(m.mem.entitlements[0]).toMatchObject({ entitlement_key: "gainers" });
    // access_days: one-time passes end.
    expect(Date.parse(m.mem.entitlements[0].ends_at!) - Date.parse(m.mem.purchases[0].created_at)).toBe(30 * DAY * 1000);
    m.mem = memoryMemberStore();
    m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_other", productId: "prod_other" }]) });
    expect((await deliver(event("checkout.session.completed", checkout()))).body.outcome).toBe("unmapped_product");
    expect(m.mem.purchases).toHaveLength(1);
    expect(m.mem.entitlements).toHaveLength(0);
  });
  it("waits for an async payment, then grants on async_payment_succeeded", async () => {
    const session = checkout({ payment_status: "unpaid" });
    expect((await deliver(event("checkout.session.completed", session))).body.outcome).toBe("awaiting_payment");
    expect(m.mem.purchases).toHaveLength(0);
    expect((await deliver(event("checkout.session.async_payment_succeeded", { ...session, payment_status: "paid" }))).body.outcome).toBe("granted:paid");
  });
  it("works without STRIPE_SECRET_KEY when the session names the product", async () => {
    m.api = null;
    expect((await deliver(event("checkout.session.completed", checkout({ metadata: { lb_product: "booker-stock-club" } })))).body.outcome).toBe("granted:paid");
    expect((await deliver(event("checkout.session.completed", checkout({ id: "cs_test_nometa1234567", customer_details: { email: "two@example.test" } })))).body.outcome).toBe("unmapped_product");
  });
  it("answers 500 when the database fails, so Stripe sends it again, and the retry completes", async () => {
    const payload = event("checkout.session.completed", checkout());
    (m.mem.store as { failNext?: string }).failNext = "insertPurchase";
    expect(await deliver(payload)).toMatchObject({ status: 500, body: { error: "processing_failed" } });
    expect(m.mem.events.get(payload.id)).toMatchObject({ processed: false, error: expect.stringContaining("connection reset") });
    expect(await deliver(payload)).toMatchObject({ status: 200, body: { status: "processed" } });
    expect(m.mem.events.get(payload.id)).toMatchObject({ processed: true, attempts: 2 });
    expect(m.mem.entitlements).toHaveLength(3);
  });
  it("records an event it doesn't use and does nothing", async () => {
    expect(await deliver(event("customer.created", { id: "cus_x", object: "customer" }))).toMatchObject({ status: 200, body: { status: "ignored" } });
  });
});

describe("checkout from a webinar offer link (client_reference_id)", () => {
  const REG = "3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c";
  const outcomeOf = async (over: Record<string, unknown>) => (await deliver(event("checkout.session.completed", checkout(over)))).body.outcome;
  let warn: ReturnType<typeof vi.spyOn>;
  let error: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    error = vi.spyOn(console, "error").mockImplementation(() => {});
  });
  afterEach(() => {
    warn.mockRestore();
    error.mockRestore();
  });

  it("links the purchase to the registration, with the grant exactly as without it", async () => {
    m.mem.webinarRegistrations.add(REG);
    expect(await outcomeOf({ client_reference_id: REG.toUpperCase() })).toBe("granted:paid");
    expect(m.mem.purchases).toEqual([expect.objectContaining({ webinar_registration_id: REG, status: "paid", product_key: "booker-stock-club" })]);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    expect(warn).not.toHaveBeenCalled();
  });

  it("a retry of the same checkout (new event id) keeps one link and links nothing twice", async () => {
    m.mem.webinarRegistrations.add(REG);
    const session = checkout({ client_reference_id: REG });
    await deliver(event("checkout.session.completed", session));
    const link = vi.spyOn(m.mem.store, "linkWebinarRegistration" as never);
    expect(await deliver(event("checkout.session.completed", session))).toMatchObject({ status: 200, body: { status: "processed", outcome: "granted:paid" } });
    expect(link).not.toHaveBeenCalled();
    expect(m.mem.purchases).toHaveLength(1);
    expect(m.mem.purchases[0].webinar_registration_id).toBe(REG);
    expect(m.mem.entitlements).toHaveLength(3);
  });

  it("ignores a missing, malformed or unknown id: same grant, nothing linked, nothing about the value logged", async () => {
    for (const ref of [undefined, null, "", "not-a-uuid", "abc'; drop table x;--", `${REG}x`, 42, "00000000-0000-4000-8000-000000000000"]) {
      m.mem = memoryMemberStore();
      m.mem.webinarRegistrations.add(REG);
      expect(await outcomeOf({ client_reference_id: ref })).toBe("granted:paid");
      expect(m.mem.purchases[0].webinar_registration_id ?? null).toBeNull();
      expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    }
    const logged = warn.mock.calls.map((c: unknown[]) => String(c[0])).join("\n");
    expect(logged).toContain("matches no webinar registration");
    expect(logged).toContain("not a registration id");
    expect(logged).not.toContain("00000000-0000-4000-8000-000000000000");
    expect(logged).not.toContain("drop table");
  });

  it("a failed link is logged and never turns into a 500 or changes the grant", async () => {
    m.mem.webinarRegistrations.add(REG);
    (m.mem.store as { failNext?: string }).failNext = "linkWebinarRegistration";
    const payload = event("checkout.session.completed", checkout({ client_reference_id: REG }));
    expect(await deliver(payload)).toMatchObject({ status: 200, body: { status: "processed", outcome: "granted:paid" } });
    expect(m.mem.events.get(payload.id)).toMatchObject({ processed: true, outcome: "granted:paid" });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("webinar registration link failed"));
  });

  it("an unpaid checkout links nothing until the payment succeeds", async () => {
    m.mem.webinarRegistrations.add(REG);
    const session = checkout({ payment_status: "unpaid", client_reference_id: REG });
    expect((await deliver(event("checkout.session.completed", session))).body.outcome).toBe("awaiting_payment");
    expect(m.mem.purchases).toHaveLength(0);
    expect((await deliver(event("checkout.session.async_payment_succeeded", { ...session, payment_status: "paid" }))).body.outcome).toBe("granted:paid");
    expect(m.mem.purchases[0].webinar_registration_id).toBe(REG);
  });

  it("a subscription checkout links too, and a purchase already linked keeps its first registration", async () => {
    const OTHER = "9c8b7a6f-5e4d-4c3b-8a2f-1e0d9c8b7a6f";
    m.mem.webinarRegistrations.add(REG);
    m.mem.webinarRegistrations.add(OTHER);
    const club = checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null, client_reference_id: REG });
    expect((await deliver(event("checkout.session.completed", club))).body.outcome).toBe("granted:active");
    expect((await deliver(event("checkout.session.completed", { ...club, client_reference_id: OTHER }))).body.outcome).toBe("granted:active");
    expect(m.mem.purchases).toHaveLength(1);
    expect(m.mem.purchases[0].webinar_registration_id).toBe(REG);
  });
});

describe("subscriptions", () => {
  const club = () => checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null, invoice: "in_first", amount_total: 2900 });
  const ends = () => m.mem.entitlements.map((e) => e.ends_at);
  it("grants until the period end plus three days, read from the subscription", async () => {
    const periodEnd = nowS() + 30 * DAY;
    m.api = fakeApi({ subscription: vi.fn(async () => subscription({}, periodEnd)) });
    expect((await deliver(event("checkout.session.completed", club()))).body.outcome).toBe("granted:active");
    expect(m.mem.purchases[0]).toMatchObject({ kind: "subscription", status: "active", stripe_subscription_id: "sub_test_club", current_period_end: new Date(periodEnd * 1000).toISOString() });
    expect(ends()).toEqual(Array(3).fill(new Date(periodEnd * 1000 + GRACE_MS).toISOString()));
  });
  it("subscription.created before the checkout: the buyer comes from the customer, nothing is doubled", async () => {
    expect((await deliver(event("customer.subscription.created", subscription()))).body.outcome).toBe("granted:active");
    expect((await deliver(event("checkout.session.completed", club()))).body.outcome).toBe("granted:active");
    expect(m.mem.people).toHaveLength(1);
    expect(m.mem.purchases).toHaveLength(1);
    expect(m.mem.purchases[0]).toMatchObject({ stripe_checkout_session_id: expect.stringMatching(/^cs_test_/), stripe_subscription_id: "sub_test_club" });
    expect(m.mem.entitlements).toHaveLength(3);
  });
  it("renewal (invoice.paid) extends; payment_failed keeps access; cancel at period end ends there; deleted revokes", async () => {
    const first = nowS() + 10 * DAY;
    m.api = fakeApi({ subscription: vi.fn(async () => subscription({}, first)) });
    await deliver(event("checkout.session.completed", club()));
    const next = first + 30 * DAY;
    // Current API shape: the subscription is under parent.subscription_details.
    const invoice = { id: "in_renew", object: "invoice", customer: "cus_test_buyer", amount_paid: 2900, currency: "usd", parent: { type: "subscription_details", subscription_details: { subscription: "sub_test_club" } }, lines: { data: [{ period: { start: first, end: next } }] } };
    expect((await deliver(event("invoice.paid", invoice))).body.outcome).toBe("granted:active");
    expect(ends()).toEqual(Array(3).fill(new Date(next * 1000 + GRACE_MS).toISOString()));
    expect(m.mem.purchases[0]).toMatchObject({ stripe_invoice_id: "in_renew", current_period_end: new Date(next * 1000).toISOString() });
    // Older API shape: invoice.subscription.
    expect((await deliver(event("invoice.payment_failed", { id: "in_fail", object: "invoice", subscription: "sub_test_club" }))).body.outcome).toBe("granted:past_due");
    expect(m.mem.purchases[0].status).toBe("past_due");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    expect((await deliver(event("customer.subscription.updated", subscription({ cancel_at_period_end: true }, next)))).body.outcome).toBe("granted:active");
    expect(ends()).toEqual(Array(3).fill(new Date(next * 1000).toISOString()));
    const deleted = event("customer.subscription.deleted", subscription({ status: "canceled", ended_at: nowS() }, next));
    expect((await deliver(deleted)).body.outcome).toBe("revoked:subscription_canceled");
    expect(m.mem.entitlements.every((e) => e.revoked_by === "stripe" && e.revoked_reason === "subscription_canceled")).toBe(true);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    // A late, older "active" update can't bring it back.
    const stale = event("customer.subscription.updated", subscription({}, next), { created: deleted.created - 100 });
    expect((await deliver(stale)).body.outcome).toBe("stale");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
  });
  it("unpaid and incomplete subscriptions have no access", async () => {
    await deliver(event("customer.subscription.created", subscription({ status: "incomplete" })));
    expect(m.mem.entitlements).toHaveLength(0);
    expect((await deliver(event("customer.subscription.updated", subscription({ status: "active" })))).body.outcome).toBe("granted:active");
    expect((await deliver(event("customer.subscription.updated", subscription({ status: "unpaid" })))).body.outcome).toBe("revoked:subscription_unpaid");
  });
  it("a subscription event with no way to find the buyer waits for the checkout", async () => {
    m.api = null;
    expect((await deliver(event("customer.subscription.created", subscription()))).body.outcome).toBe("waiting_for_checkout");
  });
  it("an admin's revoke stands through renewals", async () => {
    await deliver(event("checkout.session.completed", club()));
    const gainers = m.mem.entitlements.find((e) => e.entitlement_key === "gainers")!;
    Object.assign(gainers, { revoked_at: new Date().toISOString(), revoked_by: "admin", revoked_reason: "chargeback" });
    await deliver(event("invoice.paid", { id: "in_2", object: "invoice", subscription: "sub_test_club", lines: { data: [{ period: { end: nowS() + 60 * DAY } }] } }));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "reader"]);
  });
});

describe("charge.refunded", () => {
  it("a full refund revokes the purchase's access; a partial one is only recorded", async () => {
    await deliver(event("checkout.session.completed", checkout()));
    const charge = { id: "ch_1", object: "charge", payment_intent: "pi_test_one", amount: 4900, amount_refunded: 1000, refunded: false };
    expect((await deliver(event("charge.refunded", charge))).body.outcome).toBe("partial_refund");
    expect(m.mem.purchases[0]).toMatchObject({ refunded: false, refunded_amount: 1000 });
    expect(m.mem.activeKeys("buyer@example.test")).toHaveLength(3);
    expect((await deliver(event("charge.refunded", { ...charge, amount_refunded: 4900, refunded: true }))).body.outcome).toBe("revoked:refunded");
    expect(m.mem.purchases[0]).toMatchObject({ refunded: true, status: "refunded", refunded_amount: 4900 });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
  });
  it("finds a subscription's purchase through its invoice payment", async () => {
    await deliver(event("checkout.session.completed", checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null })));
    m.api = fakeApi({ subscriptionForPaymentIntent: vi.fn(async () => "sub_test_club") });
    expect((await deliver(event("charge.refunded", { id: "ch_2", object: "charge", payment_intent: "pi_sub_invoice", amount: 2900, amount_refunded: 2900, refunded: true }))).body.outcome).toBe("revoked:refunded");
    // A later renewal or update doesn't bring a refunded purchase back.
    await deliver(event("customer.subscription.updated", subscription()));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
  });
  it("a refund for something we never sold is recorded and ignored", async () => {
    expect((await deliver(event("charge.refunded", { id: "ch_3", object: "charge", payment_intent: "pi_elsewhere", amount: 100, amount_refunded: 100, refunded: true }))).body.outcome).toBe("unknown_purchase");
  });
});

describe("BSC Inner Circle add-on on the club checkout", () => {
  const IC_PRICE = "price_1UnuYfHlkIPey37seHhHzE46";
  const club = { priceId: "price_club_monthly", productId: "prod_club", amount: 100 };
  const ic = { priceId: IC_PRICE, productId: "prod_test_ic", amount: 9900 };
  const both = (over: Record<string, unknown> = {}) => checkout({ id: "cs_test_bothItems1234567", amount_total: 10000, payment_intent: "pi_test_both", ...over });
  const main = () => m.mem.purchases.find((p) => !p.parent_purchase_id)!;
  const addon = () => m.mem.purchases.find((p) => p.parent_purchase_id)!;
  const ALL = ["bsc-inner-circle", "club-room", "gainers", "reader"];

  it("club only: one purchase, exactly as before", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [club]) });
    expect((await deliver(event("checkout.session.completed", checkout({ amount_total: 100 }))))).toMatchObject({ status: 200, body: { status: "processed", outcome: "granted:paid" } });
    expect(m.mem.purchases).toEqual([expect.objectContaining({ product_key: "booker-stock-club", amount: 100, stripe_price_id: "price_club_monthly" })]);
    expect(m.mem.purchases[0].parent_purchase_id ?? null).toBeNull();
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
  });

  it("club + Inner Circle: two purchases, each with its own amount, both entitlements, one person to welcome", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [club, ic]) });
    expect((await deliver(event("checkout.session.completed", both()))).body.outcome).toBe("granted:paid addons:bsc-inner-circle=granted:paid");
    expect(m.mem.purchases).toHaveLength(2);
    expect(main()).toMatchObject({ product_key: "booker-stock-club", kind: "one_time", status: "paid", amount: 100, stripe_checkout_session_id: "cs_test_bothItems1234567", stripe_price_id: "price_club_monthly", stripe_payment_intent_id: "pi_test_both" });
    expect(addon()).toMatchObject({ product_key: "bsc-inner-circle", kind: "one_time", status: "paid", amount: 9900, currency: "usd", parent_purchase_id: main().id, person_id: main().person_id, stripe_checkout_session_id: null, stripe_price_id: IC_PRICE, stripe_payment_intent_id: "pi_test_both" });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
    expect(m.mem.entitlements.find((e) => e.entitlement_key === "bsc-inner-circle")).toMatchObject({ product_key: "bsc-inner-circle", purchase_id: addon().id, ends_at: null });
    // The welcome step gets the buyer once, not once per purchase row.
    m.mem = memoryMemberStore();
    const granted = new Set<string>();
    await handleStripeEvent(event("checkout.session.completed", both()), { store: m.mem.store, api: m.api as StripeApi, granted });
    expect(granted.size).toBe(1);
    expect([...granted]).toEqual([m.mem.people[0].id]);
  });

  it("Inner Circle listed first: the club is still the main purchase", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [ic, club]) });
    expect((await deliver(event("checkout.session.completed", both()))).body.outcome).toBe("granted:paid addons:bsc-inner-circle=granted:paid");
    expect(main()).toMatchObject({ product_key: "booker-stock-club", stripe_price_id: "price_club_monthly", amount: 100 });
    expect(addon()).toMatchObject({ product_key: "bsc-inner-circle", amount: 9900 });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
  });

  it("a resent or repeated event records nothing twice", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [club, ic]) });
    const payload = event("checkout.session.completed", both());
    await deliver(payload);
    expect((await deliver(payload)).body.status).toBe("duplicate");
    // The same session again under new event ids (async_payment_succeeded, a second completed).
    await deliver(event("checkout.session.async_payment_succeeded", both()));
    await deliver(event("checkout.session.completed", both()));
    expect(m.mem.purchases).toHaveLength(2);
    expect(m.mem.entitlements).toHaveLength(4);
    expect(addon().event_ids).toHaveLength(3);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
  });

  it("a full refund of the payment ends both", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [club, ic]) });
    await deliver(event("checkout.session.completed", both()));
    const charge = { id: "ch_both", object: "charge", payment_intent: "pi_test_both", amount: 10000, amount_refunded: 10000, refunded: true };
    expect((await deliver(event("charge.refunded", charge))).body.outcome).toBe("revoked:refunded");
    expect(main()).toMatchObject({ refunded: true, status: "refunded", refunded_amount: 100 });
    expect(addon()).toMatchObject({ refunded: true, status: "refunded", refunded_amount: 9900 });
    expect(m.mem.entitlements.every((e) => e.revoked_by === "stripe" && e.revoked_reason === "refunded")).toBe(true);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    // A late resend of the checkout doesn't bring either back.
    await deliver(event("checkout.session.completed", both()));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    expect(m.mem.purchases).toHaveLength(2);
  });

  it("refunding only the $99 ends the Inner Circle and keeps the club; the rest later ends the club too", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [club, ic]) });
    await deliver(event("checkout.session.completed", both()));
    const charge = { id: "ch_both", object: "charge", payment_intent: "pi_test_both", amount: 10000, amount_refunded: 9900, refunded: false };
    expect((await deliver(event("charge.refunded", charge))).body.outcome).toBe("partial_refund addons:bsc-inner-circle=revoked:refunded");
    expect(addon()).toMatchObject({ refunded: true, status: "refunded", refunded_amount: 9900 });
    expect(main()).toMatchObject({ refunded: false, status: "paid", refunded_amount: 0 });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    expect((await deliver(event("charge.refunded", { ...charge, amount_refunded: 10000, refunded: true }))).body.outcome).toBe("revoked:refunded");
    expect(main()).toMatchObject({ refunded: true, status: "refunded", refunded_amount: 100 });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
  });

  it("refunding only the $1 is a partial refund on the club row: both keep access, as before", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [club, ic]) });
    await deliver(event("checkout.session.completed", both()));
    const charge = { id: "ch_both", object: "charge", payment_intent: "pi_test_both", amount: 10000, amount_refunded: 100, refunded: false };
    expect((await deliver(event("charge.refunded", charge))).body.outcome).toBe("partial_refund");
    expect(main()).toMatchObject({ refunded: false, refunded_amount: 100 });
    expect(addon()).toMatchObject({ refunded: false, refunded_amount: 0, status: "paid" });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
  });

  it("can't read the line items of a checkout over $1: fails so Stripe retries, and the retry records both", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.api = fakeApi({ lineItems: vi.fn(async () => { throw new Error("stripe unreachable"); }) });
    const payload = event("checkout.session.completed", both());
    expect(await deliver(payload)).toMatchObject({ status: 500, body: { error: "processing_failed" } });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("line items unreadable"));
    expect(m.mem.entitlements).toHaveLength(0);
    m.api = fakeApi({ lineItems: vi.fn(async () => [club, ic]) });
    expect((await deliver(payload)).body.outcome).toBe("granted:paid addons:bsc-inner-circle=granted:paid");
    expect(m.mem.purchases).toHaveLength(2);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
    error.mockRestore();
  });

  it("can't read the line items of a $1 checkout: tolerant as before", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => { throw new Error("stripe unreachable"); }) });
    expect(await deliver(event("checkout.session.completed", checkout({ amount_total: 100, metadata: { lb_product: "booker-stock-club" } })))).toMatchObject({ status: 200, body: { outcome: "granted:paid" } });
    expect(m.mem.purchases).toHaveLength(1);
  });
});

describe("BSC Inner Circle bought on its own (the Inner Circle-only Payment Link)", () => {
  const ic = { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 };
  const icOnly = (over: Record<string, unknown> = {}) => checkout({ id: "cs_test_icOnly1234567890", amount_total: 9900, payment_intent: "pi_test_ic_only", ...over });
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());

  it("a club member: a normal Inner Circle purchase, granted, no welcome, nothing to follow up", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club", amount: 100 }]) });
    await deliver(event("checkout.session.completed", checkout({ amount_total: 100 })));
    m.api = fakeApi({ lineItems: vi.fn(async () => [ic]) });
    const granted = new Set<string>();
    expect(await handleStripeEvent(event("checkout.session.completed", icOnly()), { store: m.mem.store, api: m.api as StripeApi, granted })).toEqual({ status: "processed", outcome: "granted:paid" });
    expect(granted.size).toBe(0);
    expect(m.mem.purchases).toHaveLength(2);
    expect(m.mem.purchases[1]).toMatchObject({ product_key: "bsc-inner-circle", kind: "one_time", status: "paid", amount: 9900, stripe_price_id: ic.priceId, stripe_checkout_session_id: "cs_test_icOnly1234567890" });
    expect(m.mem.purchases[1].parent_purchase_id ?? null).toBeNull();
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["bsc-inner-circle", "club-room", "gainers", "reader"]);
    expect(warn).not.toHaveBeenCalled();
    // A resend changes nothing.
    await deliver(event("checkout.session.completed", icOnly()));
    expect(m.mem.purchases).toHaveLength(2);
    expect(m.mem.entitlements).toHaveLength(4);
  });

  it("someone without the club: recorded and granted, no welcome, one log line to follow up by hand", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [ic]) });
    const granted = new Set<string>();
    const payload = event("checkout.session.completed", icOnly({ customer_details: { email: "other@example.test", name: "Oli Other" } }));
    expect((await handleStripeEvent(payload, { store: m.mem.store, api: m.api as StripeApi, granted })).outcome).toBe("granted:paid");
    expect(granted.size).toBe(0);
    expect(m.mem.purchases).toEqual([expect.objectContaining({ product_key: "bsc-inner-circle", status: "paid" })]);
    expect(m.mem.activeKeys("other@example.test")).toEqual(["bsc-inner-circle"]);
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("bsc-inner-circle bought on its own");
    expect(line).toContain("no club access");
    expect(line).toContain("follow up by hand");
    expect(line).not.toContain("other@example.test");
    // A retry of the same checkout doesn't log again.
    await deliver(event("checkout.session.completed", icOnly({ customer_details: { email: "other@example.test" } })));
    expect(warn).toHaveBeenCalledTimes(1);
  });
});

describe("Inner Circle upgrade from the app or the welcome email (icup_ reference)", () => {
  const ic = { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 };
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => warn.mockRestore());
  const member = async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club", amount: 100 }]) });
    await deliver(event("checkout.session.completed", checkout({ amount_total: 100 })));
    m.api = fakeApi({ lineItems: vi.fn(async () => [ic]) });
    return m.mem.people[0];
  };
  const upgrade = (personId: string, src = "email", over: Record<string, unknown> = {}) =>
    checkout({ id: "cs_test_upgradeFromApp12345", amount_total: 9900, payment_intent: "pi_test_upgrade", client_reference_id: `icup_${personId}_${src}`, customer: "cus_test_work", customer_details: { email: "Work@Other.test", name: "Bea At Work" }, ...over });

  it("attaches the purchase to the named member even when they pay with another email; Email 03 queued, no club welcome", async () => {
    const bea = await member();
    const granted = new Set<string>();
    const upgrades = new Set<string>();
    expect(await handleStripeEvent(event("checkout.session.completed", upgrade(bea.id)), { store: m.mem.store, api: m.api as StripeApi, granted, upgrades })).toEqual({ status: "processed", outcome: "granted:paid" });
    expect(m.mem.people).toHaveLength(1); // no new person for the work email
    const bought = m.mem.purchases[1];
    expect(bought).toMatchObject({ person_id: bea.id, product_key: "bsc-inner-circle", status: "paid", amount: 9900, source: "email", checkout_email: "work@other.test", stripe_checkout_session_id: "cs_test_upgradeFromApp12345" });
    expect([...upgrades]).toEqual([bought.id]);
    expect(granted.size).toBe(0);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["bsc-inner-circle", "club-room", "gainers", "reader"]);
    expect(warn).not.toHaveBeenCalled(); // not a webinar registration, not a stray Inner Circle buyer
    // A replay (new event id) records nothing twice.
    await deliver(event("checkout.session.completed", upgrade(bea.id)));
    expect(m.mem.purchases).toHaveLength(2);
    expect(m.mem.entitlements).toHaveLength(4);
  });

  it("records the source: app, or checkout for the box on the $1 checkout", async () => {
    const bea = await member();
    await deliver(event("checkout.session.completed", upgrade(bea.id, "app", { customer_details: { email: "buyer@example.test" } })));
    expect(m.mem.purchases[1]).toMatchObject({ source: "app", checkout_email: null, person_id: bea.id });
    m.mem = memoryMemberStore();
    m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club", amount: 100 }, ic]) });
    await deliver(event("checkout.session.completed", checkout({ amount_total: 10000 })));
    expect(m.mem.purchases.map((p) => [p.product_key, p.source ?? null])).toEqual([["booker-stock-club", null], ["bsc-inner-circle", "checkout"]]);
  });

  it("a reference naming no member: recorded on the checkout email's person, logged", async () => {
    m.api = fakeApi({ lineItems: vi.fn(async () => [ic]) });
    const upgrades = new Set<string>();
    await handleStripeEvent(event("checkout.session.completed", upgrade("00000000-0000-4000-8000-000000000000")), { store: m.mem.store, api: m.api as StripeApi, upgrades });
    expect(m.mem.people.map((p) => p.email)).toEqual(["work@other.test"]);
    expect(m.mem.purchases[0]).toMatchObject({ product_key: "bsc-inner-circle", source: "email" });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("upgrade reference names no member"));
  });
});

describe("access rules", () => {
  const base = { kind: "subscription", status: "active", refunded: false, cancel_at_period_end: false, current_period_end: "2026-12-01T00:00:00.000Z", created_at: "2026-11-01T00:00:00.000Z" } as never;
  const now = new Date("2026-11-08T00:00:00Z");
  it("follows status, period and refunds", () => {
    expect(purchaseAccess(base, { access_days: null }, now)).toEqual({ active: true, endsAt: "2026-12-04T00:00:00.000Z", reason: "active" });
    expect(purchaseAccess({ ...(base as object), cancel_at_period_end: true } as never, { access_days: null }, now).endsAt).toBe("2026-12-01T00:00:00.000Z");
    expect(purchaseAccess({ ...(base as object), current_period_end: null } as never, { access_days: null }, now).endsAt).toBe("2026-11-11T00:00:00.000Z");
    for (const status of ["canceled", "unpaid", "incomplete", "incomplete_expired", "paused"])
      expect(purchaseAccess({ ...(base as object), status } as never, { access_days: null }, now).active).toBe(false);
    expect(purchaseAccess({ ...(base as object), refunded: true } as never, { access_days: null }, now)).toMatchObject({ active: false, reason: "refunded" });
    expect(purchaseAccess({ ...(base as object), kind: "one_time", status: "paid" } as never, { access_days: 7 }, now).endsAt).toBe("2026-11-08T00:00:00.000Z");
  });
  it("reads STRIPE_PRODUCT_MAP and skips anything malformed", () => {
    expect([...parseProductMap("price_A1:booker-stock-club, prod_B2=booker-stock-club bad:x price_C3:Bad_Key")]).toEqual([
      ["price_A1", "booker-stock-club"],
      ["prod_B2", "booker-stock-club"],
    ]);
    expect(parseProductMap(undefined).size).toBe(0);
  });
});

describe("yearly club and Inner Circle", () => {
  const club = { priceId: "price_yearClub", productId: "prod_club", amount: 9900 };
  const ic = { priceId: "price_yearCircle", productId: "prod_test_ic", amount: 29900 };
  const end = nowS() + 365 * DAY;
  const sub = (items = [club, ic], over = {}) => subscription({
    items: { data: items.map((item) => ({
      current_period_start: end - 365 * DAY, current_period_end: end,
      price: { id: item.priceId, product: item.productId, unit_amount: item.amount },
    })) }, ...over,
  });
  const session = (over = {}) => checkout({ mode: "subscription", subscription: "sub_test_club", amount_total: 39800, invoice: "in_year", payment_intent: null, ...over });
  const api = (items = [club, ic]) => fakeApi({ lineItems: async () => items, subscription: async () => sub(items) });
  const invoice = { id: "in_next", subscription: "sub_test_club", amount_paid: 39800 };
  const keys = () => m.mem.activeKeys("buyer@example.test");
  const versions: string[] = [];
  const upgrades: string[] = [];
  beforeEach(async () => {
    m.mem.stripeIds.set(club.productId, "booker-stock-club");
    m.mem.stripeIds.set(ic.productId, "bsc-inner-circle");
    m.api = api();
    versions.length = upgrades.length = 0;
    const welcome = await import("@/lib/members/welcome");
    vi.spyOn(welcome, "welcomeAfterWebhook").mockImplementation(async (_, requests, _deps, ids) => {
      for (const [id] of requests) {
        const children = await m.mem.store.addonPurchases(id);
        versions.push(children.some((row) => row.product_key === "bsc-inner-circle") ? "inner-circle" : "club");
      }
      upgrades.push(...(ids ?? []));
    });
  });
  afterEach(() => vi.restoreAllMocks());

  for (const first of ["checkout", "subscription"]) {
    for (const reversed of [true, false]) {
      it(`saves both items before one welcome, ${first} first, reversed ${reversed}`, async () => {
        const items = reversed ? [ic, club] : [club, ic];
        m.api = api(items);
        const created = event("customer.subscription.created", sub(items));
        const paid = event("checkout.session.completed", session());
        for (const e of first === "checkout" ? [paid, created] : [created, paid]) {
          expect((await deliver(e)).status).toBe(200);
          expect((await deliver(e)).body.status).toBe("duplicate");
        }
        const [main, child] = m.mem.purchases;
        expect(m.mem.purchases).toHaveLength(2);
        expect(main).toMatchObject({ product_key: "booker-stock-club", stripe_price_id: club.priceId, amount: 9900, stripe_subscription_id: "sub_test_club" });
        expect(child).toMatchObject({ kind: "subscription", status: "active", source: "checkout", parent_purchase_id: main.id,
          stripe_subscription_id: null, stripe_checkout_session_id: null, stripe_product_id: ic.productId, stripe_price_id: ic.priceId, amount: 29900 });
        expect(keys()).toEqual(["bsc-inner-circle", "club-room", "gainers", "reader"]);
        expect(versions).toEqual(["inner-circle"]);
        expect(upgrades).toEqual([]);
      });
    }
    for (const different of [true, false]) {
      it(`attaches link B to the member, ${first} first, different email ${different}`, async () => {
        m.api = api([ic]);
        const email = different ? "member@example.test" : "buyer@example.test";
        const member = await m.mem.store.upsertPerson(email, { name: "Member", stripe_customer_id: null });
        const created = event("customer.subscription.created", sub([ic]));
        const paid = event("checkout.session.completed", session({ amount_total: 29900, client_reference_id: `icup_${member.id}_app` }));
        for (const e of first === "checkout" ? [paid, created] : [created, paid]) await deliver(e);
        await deliver(paid);
        await deliver(event("invoice.paid", { ...invoice, amount_paid: 29900 }));
        expect(m.mem.purchases).toHaveLength(1);
        expect(m.mem.purchases[0]).toMatchObject({ person_id: member.id, amount: 29900, source: "app", checkout_email: different ? "buyer@example.test" : null });
        expect(m.mem.entitlements).toHaveLength(1);
        expect(m.mem.activeKeys(email)).toEqual(["bsc-inner-circle"]);
        if (different) expect(keys()).toEqual([]);
        expect(versions).toEqual([]);
        expect(upgrades).toEqual([m.mem.purchases[0].id]);
      });
    }
  }

  it("moves the club and its child without restoring an admin revoke", async () => {
    await deliver(event("customer.subscription.created", sub()));
    const row = m.mem.entitlements.find((e) => e.entitlement_key === "reader")!;
    await m.mem.store.updateEntitlement(row.id, { revoked_by: "admin", revoked_at: new Date().toISOString() });
    await deliver(event("checkout.session.completed", session({ customer_details: { email: "other@example.test" } })));
    expect(keys()).toEqual([]);
    expect(m.mem.activeKeys("other@example.test")).toEqual(["bsc-inner-circle", "club-room", "gainers"]);
    expect(row.revoked_by).toBe("admin");
  });

  it("welcomes the club alone, adds, removes and restores the same child", async () => {
    m.api = api([club]);
    await deliver(event("checkout.session.completed", session({ amount_total: 9900 })));
    expect(m.mem.purchases).toHaveLength(1);
    const added = event("customer.subscription.updated", sub());
    await deliver(added);
    const child = m.mem.purchases[1];
    expect(keys()).toContain("bsc-inner-circle");
    await deliver(event("customer.subscription.updated", sub([], { items: null })));
    expect(keys()).toContain("bsc-inner-circle");
    await deliver(event("customer.subscription.updated", sub([club])));
    await deliver({ ...added, id: "evt_late_year" });
    await deliver(event("invoice.paid", { ...invoice, amount_paid: 9900 }));
    expect(keys()).not.toContain("bsc-inner-circle");
    await deliver(event("customer.subscription.updated", sub()));
    expect(m.mem.purchases).toHaveLength(2);
    expect(child.status).toBe("active");
    expect(keys()).toContain("bsc-inner-circle");
    expect(versions).toEqual(["club"]);
  });

  it("keeps both grants through grace and recovery, splits renewals and cancels both", async () => {
    await deliver(event("checkout.session.completed", session()));
    await deliver(event("invoice.payment_failed", invoice));
    expect(m.mem.purchases.map((p) => p.status)).toEqual(["past_due", "past_due"]);
    const ends = (ms: number) => expect(m.mem.entitlements.every((e) => Date.parse(e.ends_at!) === ms)).toBe(true);
    ends(end * 1000 + GRACE_MS);
    const next = end + DAY * 365;
    const lines = { data: [
      { pricing: { price_details: { price: ic.priceId } }, amount: 28900, period: { start: end, end: next } },
      { price: { id: club.priceId }, amount: 10900, period: { start: end, end: next } },
    ] };
    for (const bill of [{ ...invoice, lines }, invoice, invoice]) {
      await deliver(event("invoice.paid", bill));
      expect(m.mem.purchases.map((p) => p.amount)).toEqual([10900, 28900]);
      expect(m.mem.purchases.every((p) => p.status === "active" && p.current_period_start === new Date(end * 1000).toISOString())).toBe(true);
      ends(next * 1000 + GRACE_MS);
    }
    await deliver(event("customer.subscription.updated", sub([ic, club], { current_period_end: next, cancel_at_period_end: true })));
    ends(next * 1000);
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([10900, 28900]);
    await deliver(event("customer.subscription.deleted", sub()));
    expect(m.mem.purchases.every((p) => p.canceled)).toBe(true);
    expect(keys()).toEqual([]);
    expect(versions).toEqual(["inner-circle"]);
  });

  it("an invoice never hides a subscription event of the same moment that arrives after it", async () => {
    const at = nowS() + 10_000; // after every event made by event()
    await deliver({ ...event("checkout.session.completed", session()), created: at });
    await deliver({ ...event("invoice.paid", invoice), created: at + 5 });
    await deliver({ ...event("customer.subscription.updated", sub([club], { cancel_at_period_end: true })), created: at + 4 });
    expect(m.mem.purchases[0].cancel_at_period_end).toBe(true);
    expect(keys()).not.toContain("bsc-inner-circle");
  });

  it("an item added mid-year and billed alone leaves the club's own amount as it was", async () => {
    m.api = api([club]);
    await deliver(event("checkout.session.completed", session({ amount_total: 9900 })));
    await deliver(event("customer.subscription.updated", sub()));
    const lines = { data: [{ price: { id: ic.priceId }, amount: 15000, period: { start: nowS(), end } }] };
    await deliver(event("invoice.paid", { ...invoice, amount_paid: 15000, lines }));
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([9900, 15000]);
  });

  it("a late failed payment does not undo a newer paid state", async () => {
    const at = nowS() + 10_000; // after every event made by event()
    await deliver(event("checkout.session.completed", session()));
    await deliver({ ...event("customer.subscription.updated", sub()), created: at + 60 });
    await deliver({ ...event("invoice.payment_failed", invoice), created: at + 30 });
    expect(m.mem.purchases.map((p) => p.status)).toEqual(["active", "active"]);
  });

  it("a handler that loses the race to create the row looks again and finishes in the same request", async () => {
    const insert = m.mem.store.insertPurchase;
    const created = event("customer.subscription.created", sub());
    let raced = false;
    m.mem.store.insertPurchase = async (row) => {
      if (raced) return insert(row);
      raced = true;
      await deliver(created);
      throw new Error('purchase_insert: duplicate key value violates unique constraint "member_purchases_stripe_subscription_id_key"');
    };
    const result = await deliver(event("checkout.session.completed", session()));
    expect(result.status).toBe(200);
    expect(m.mem.purchases.map((p) => [p.product_key, p.amount])).toEqual([["booker-stock-club", 9900], ["bsc-inner-circle", 29900]]);
    expect(keys()).toContain("bsc-inner-circle");
    expect(versions).toHaveLength(1);
  });

  it("a refund Stripe can't be asked about right now is tried again, not forgotten", async () => {
    await deliver(event("checkout.session.completed", session()));
    const charge = { id: "ch_year", object: "charge", payment_intent: "pi_year", amount: 39800, amount_refunded: 39800, refunded: true };
    const refund = event("charge.refunded", charge);
    m.api = fakeApi({ subscriptionForPaymentIntent: async () => { throw new Error("unavailable"); } });
    expect((await deliver(refund)).status).toBe(500);
    m.api = fakeApi({ subscriptionForPaymentIntent: async () => "sub_test_club" });
    expect((await deliver(refund)).body.outcome).toBe("revoked:refunded");
    expect(keys()).toEqual([]);
  });

  for (const back of [10000, 14950, 29800]) {
    it(`a refund of ${back} cents matches neither share, so nobody loses anything`, async () => {
      await deliver(event("checkout.session.completed", session({ payment_intent: "pi_year" })));
      const charge = { id: "ch_year", object: "charge", payment_intent: "pi_year", amount: 39800, amount_refunded: back, refunded: false };
      expect((await deliver(event("charge.refunded", charge))).body.outcome).toBe("partial_refund");
      expect(keys()).toEqual(["bsc-inner-circle", "club-room", "gainers", "reader"]);
    });
  }

  it("refunding an Inner Circle that was added later and billed alone keeps the club", async () => {
    m.api = api([club]);
    await deliver(event("checkout.session.completed", session({ amount_total: 9900 })));
    await deliver(event("customer.subscription.updated", sub()));
    const lines = { data: [{ price: { id: ic.priceId }, amount: 15000, period: { start: nowS(), end } }] };
    await deliver(event("invoice.paid", { ...invoice, amount_paid: 15000, lines, payment_intent: "pi_added" }));
    await deliver(event("charge.refunded", { id: "ch_added", object: "charge", payment_intent: "pi_added", amount: 15000, amount_refunded: 15000, refunded: true }));
    expect(keys()).toEqual(["club-room", "gainers", "reader"]);
  });

  it("events of one second in any order: created never undoes active, updated never revives a canceled one", async () => {
    const at = nowS() + 10_000; // after every event made by event()
    await deliver({ ...event("customer.subscription.updated", sub()), created: at });
    await deliver({ ...event("customer.subscription.created", sub(undefined, { status: "incomplete" })), created: at });
    expect(keys()).toContain("club-room");
    await deliver({ ...event("customer.subscription.deleted", sub()), created: at + 9 });
    await deliver({ ...event("customer.subscription.updated", sub()), created: at + 9 });
    expect(keys()).toEqual([]);
  });

  it("a declined first payment opens nothing and sends nothing", async () => {
    await deliver(event("customer.subscription.created", sub(undefined, { status: "incomplete" })));
    await deliver(event("invoice.payment_failed", { ...invoice, billing_reason: "subscription_create" }));
    expect(m.mem.purchases[0].status).toBe("incomplete");
    expect(keys()).toEqual([]);
    expect(versions).toEqual([]);
  });

  for (const first of ["the failed invoice", "the past due status"]) {
    it(`a failed renewal keeps access for the grace days only, ${first} first, and a payment brings the year back`, async () => {
      await deliver(event("checkout.session.completed", session()));
      const next = end + 365 * DAY;
      const moved = (over = {}) => ({ ...sub(undefined, over), items: { data: [club, ic].map((item) => ({ current_period_start: end, current_period_end: next, price: { id: item.priceId, product: item.productId, unit_amount: item.amount } })) } });
      const lines = { data: [club, ic].map((item) => ({ price: { id: item.priceId }, amount: item.amount, period: { start: end, end: next } })) };
      const ends = () => [...new Set(m.mem.entitlements.map((e) => Date.parse(e.ends_at!)))];
      const at = nowS() + 10_000; // after every event made by event()
      await deliver({ ...event("customer.subscription.updated", moved()), created: at });
      const failed = { ...event("invoice.payment_failed", { ...invoice, billing_reason: "subscription_cycle", lines }), created: at + 60 };
      const due = { ...event("customer.subscription.updated", moved({ status: "past_due" })), created: at + 61 };
      for (const e of first === "the failed invoice" ? [failed, due] : [due, failed]) await deliver(e);
      expect(ends()).toEqual([end * 1000 + GRACE_MS]);
      await deliver({ ...event("invoice.paid", { ...invoice, billing_reason: "subscription_cycle", lines }), created: at + 90 });
      expect(ends()).toEqual([next * 1000 + GRACE_MS]);
      await deliver({ ...failed, id: "evt_late_failure" });
      expect(ends()).toEqual([next * 1000 + GRACE_MS]);
    });
  }

  it("a failed try that arrives after the same invoice was paid changes nothing", async () => {
    await deliver(event("checkout.session.completed", session()));
    const at = nowS() + 10_000;
    await deliver({ ...event("invoice.paid", invoice), created: at + 90 });
    expect((await deliver({ ...event("invoice.payment_failed", invoice), created: at + 60 })).body.outcome).toBe("stale");
    expect(m.mem.purchases.map((p) => p.status)).toEqual(["active", "active"]);
  });

  it("an invoice that lists an item we have no row for yet doesn't put its money on the club", async () => {
    m.api = api([club]);
    await deliver(event("checkout.session.completed", session({ amount_total: 9900 })));
    const lines = { data: [club, ic].map((item) => ({ price: { id: item.priceId }, amount: item.amount, period: { start: end - 365 * DAY, end } })) };
    await deliver(event("invoice.paid", { ...invoice, lines }));
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([9900]);
  });

  it("losing several races in a row still finishes in one request", async () => {
    let lost = 0;
    const insert = m.mem.store.insertEntitlement;
    m.mem.store.insertEntitlement = async (row) => {
      if (lost++ < 3) throw new Error("entitlement_insert: duplicate key value violates unique constraint");
      return insert(row);
    };
    expect((await deliver(event("checkout.session.completed", session()))).status).toBe(200);
    expect(keys()).toEqual(["bsc-inner-circle", "club-room", "gainers", "reader"]);
    expect(versions).toEqual(["inner-circle"]);
  });

  it("an upgrade that moves to the member while another event is being handled stays with the member", async () => {
    m.api = api([ic]);
    const member = await m.mem.store.upsertPerson("member@example.test", { name: "Member", stripe_customer_id: null });
    await deliver(event("customer.subscription.created", sub([ic])));
    const read = m.mem.store.purchaseEntitlements;
    let moved = false;
    m.mem.store.purchaseEntitlements = async (id) => {
      if (!moved) {
        moved = true;
        await deliver(event("checkout.session.completed", session({ amount_total: 29900, client_reference_id: `icup_${member.id}_app` })));
      }
      return read(id);
    };
    await deliver(event("customer.subscription.updated", sub([ic], { current_period_end: end + DAY })));
    expect(m.mem.activeKeys("member@example.test")).toEqual(["bsc-inner-circle"]);
    expect(keys()).toEqual([]);
    expect(upgrades).toEqual([m.mem.purchases[0].id]);
  });

  it("the invoice for an item added mid-year waits for the item, and its refund ends that item only", async () => {
    m.api = api([club]);
    await deliver(event("checkout.session.completed", session({ amount_total: 9900 })));
    const lines = { data: [{ pricing: { price_details: { price: ic.priceId, product: ic.productId } }, amount: 15000, period: { start: nowS(), end } }] };
    const paid = event("invoice.paid", { ...invoice, amount_paid: 15000, lines, payment_intent: "pi_added" });
    expect((await deliver(paid)).status).toBe(500);
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([9900]);
    await deliver(event("customer.subscription.updated", sub()));
    expect((await deliver(paid)).status).toBe(200);
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([9900, 15000]);
    await deliver(event("charge.refunded", { id: "ch_added", object: "charge", payment_intent: "pi_added", amount: 15000, amount_refunded: 15000, refunded: true }));
    expect(keys()).toEqual(["club-room", "gainers", "reader"]);
  });

  it("a late invoice for an item that is already gone again never becomes the club's amount", async () => {
    m.api = api([club]);
    await deliver(event("checkout.session.completed", session({ amount_total: 9900 })));
    const lines = { data: [{ price: { id: ic.priceId, product: ic.productId }, amount: 15000, period: { start: nowS(), end } }] };
    const paid = event("invoice.paid", { ...invoice, amount_paid: 15000, lines });
    await deliver(event("customer.subscription.updated", sub()));
    await deliver(event("customer.subscription.updated", sub([club])));
    expect((await deliver(paid)).status).toBe(200);
    expect(m.mem.purchases[0].amount).toBe(9900);
    expect(keys()).toEqual(["club-room", "gainers", "reader"]);
  });

  const orders = (list: number[]): number[][] => (list.length < 2 ? [list] : list.flatMap((x, i) => orders([...list.slice(0, i), ...list.slice(i + 1)]).map((rest) => [x, ...rest])));
  for (const link of ["both", "upgrade"]) {
    for (const spread of [0, 1]) {
      it(`${link}: the four events of one purchase end in the same place in all 24 orders, ${spread ? "seconds apart" : "in one second"}`, async () => {
        const items = link === "both" ? [club, ic] : [ic];
        const total = items.reduce((sum, item) => sum + item.amount, 0);
        const lines = { data: items.map((item) => ({ price: { id: item.priceId, product: item.productId }, amount: item.amount, period: { start: end - 365 * DAY, end } })) };
        for (const order of orders([0, 1, 2, 3])) {
          m.mem = memoryMemberStore();
          m.mem.stripeIds.set(club.productId, "booker-stock-club");
          m.mem.stripeIds.set(ic.productId, "bsc-inner-circle");
          m.api = api(items);
          versions.length = upgrades.length = 0;
          const member = await m.mem.store.upsertPerson("member@example.test", { name: "Member", stripe_customer_id: null });
          const at = nowS();
          const events = [
            event("customer.subscription.created", sub(items, { status: "incomplete" })),
            event("customer.subscription.updated", sub(items)),
            event("invoice.paid", { ...invoice, id: "in_year", amount_paid: total, lines }),
            event("checkout.session.completed", session({ amount_total: total, ...(link === "upgrade" ? { client_reference_id: `icup_${member.id}_app` } : {}) })),
          ].map((e, i) => ({ ...e, created: at + i * spread }));
          for (const i of order) expect((await deliver(events[i])).status).toBe(200);
          const label = order.join("");
          expect([label, m.mem.purchases.map((p) => [p.product_key, p.status, p.amount])]).toEqual([label, items.map((item) => [item === club ? "booker-stock-club" : "bsc-inner-circle", "active", item.amount])]);
          expect([label, m.mem.activeKeys(link === "both" ? "buyer@example.test" : "member@example.test")]).toEqual([label, link === "both" ? ["bsc-inner-circle", "club-room", "gainers", "reader"] : ["bsc-inner-circle"]]);
          if (link === "both") expect([label, versions]).toEqual([label, ["inner-circle"]]);
          else expect([label, versions, [...new Set(upgrades)]]).toEqual([label, [], [m.mem.purchases[0].id]]);
        }
      });
    }
  }

  it("a discount is taken off each share", async () => {
    await deliver(event("checkout.session.completed", session({ amount_total: 19900 })));
    const lines = { data: [club, ic].map((item) => ({ price: { id: item.priceId }, amount: item.amount, discount_amounts: [{ amount: item.amount / 2, discount: "di_half" }], period: { start: end - 365 * DAY, end } })) };
    await deliver(event("invoice.paid", { ...invoice, amount_paid: 19900, lines }));
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([4950, 14950]);
  });

  it("a cancellation Stripe schedules by date counts as one at the period end", async () => {
    await deliver(event("checkout.session.completed", session()));
    await deliver(event("customer.subscription.updated", sub(undefined, { cancel_at: end })));
    expect(m.mem.purchases.every((p) => p.cancel_at_period_end)).toBe(true);
  });

  it("uses subscription items when checkout lines fail and retries if both reads fail", async () => {
    const paid = event("checkout.session.completed", session());
    const lineItems = async () => { throw new Error("unavailable"); };
    m.api = fakeApi({ lineItems, subscription: async () => null });
    expect((await deliver(paid)).status).toBe(500);
    expect(m.mem.purchases).toHaveLength(0);
    m.api = fakeApi({ lineItems, subscription: async () => sub([ic, club]) });
    expect((await deliver(paid)).status).toBe(200);
    expect(m.mem.purchases.map((p) => p.amount)).toEqual([9900, 29900]);
    expect(versions).toEqual(["inner-circle"]);
  });
});
