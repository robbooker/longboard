import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { memoryMemberStore } from "./memberMemoryStore";
import { handleStripeEvent, purchaseAccess } from "@/lib/members/stripeEvents";
import type { StripeApi } from "@/lib/members/stripeEvents";
import { disputeAlertMail, disputeHoldOf, disputeLabel, isInquiry, purchaseDisputeHold, type DisputeNotice } from "@/lib/members/disputes";

// Chargebacks (Stripe disputes), Liz 12-18: flag the purchase, tell the team, switch off the
// disputed purchase only (and the Inner Circle bought in the same checkout), keep everything else
// the customer paid for, and handle access when the dispute ends. On memory, with real Stripe
// signatures through the webhook route; no Stripe or Resend request leaves the test.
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
  id: `evt_dispute_${++seq}`,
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
const deliver = async (payload: object) => {
  const body = JSON.stringify(payload);
  const header = Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET });
  const response = await POST(new NextRequest("https://chat.robbooker.com/api/stripe/webhook", { method: "POST", headers: { "content-type": "application/json", "stripe-signature": header }, body }));
  return { status: response.status, body: await response.json() };
};
/** Handle one event directly, collecting the team alerts it asks for. */
const handle = async (payload: ReturnType<typeof event>) => {
  const disputes: DisputeNotice[] = [];
  const result = await handleStripeEvent(payload, { store: m.mem.store, api: m.api as StripeApi, disputes });
  return { ...result, disputes };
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
  customer_details: { email: "buyer@example.test", name: "Bea Buyer" },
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
  items: { object: "list", data: [{ id: "si_1", current_period_start: periodEnd - 30 * DAY, current_period_end: periodEnd, price: { id: "price_club_monthly", product: "prod_club", unit_amount: 2900, currency: "usd" } }] },
  ...over,
});
const dispute = (over: Record<string, unknown> = {}) => ({
  id: "du_test_both",
  object: "dispute",
  amount: 10000,
  currency: "usd",
  charge: "ch_test_both",
  payment_intent: "pi_test_both",
  reason: "fraudulent",
  status: "needs_response",
  created: nowS(),
  evidence_details: { due_by: nowS() + 7 * DAY },
  ...over,
});
const club = { priceId: "price_club_monthly", productId: "prod_club", amount: 100 };
const ic = { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 };
const fakeApi = (over: Partial<StripeApi> = {}): StripeApi => ({
  lineItems: vi.fn(async () => [club, ic]),
  subscription: vi.fn(async () => subscription()),
  customerEmail: vi.fn(async () => ({ email: "buyer@example.test", name: "Bea Buyer" })),
  subscriptionForPaymentIntent: vi.fn(async () => null),
  ...over,
});
const byProduct = (key: string, parent?: boolean) => m.mem.purchases.find((p) => p.product_key === key && (parent === undefined || !!p.parent_purchase_id === parent))!;
const purchaseKeys = (purchaseId: string) => m.mem.entitlements.filter((e) => e.purchase_id === purchaseId && !e.revoked_at).map((e) => e.entitlement_key).sort();
const ALL = ["bsc-inner-circle", "club-room", "gainers", "reader"];
const WITH_PASS = [...ALL, "trading-desk"];
const PASS_ONLY = ["trading-desk"];

/** Bea: the $1 club + the $99 Inner Circle in one checkout (pi_test_both), and a separate, unrelated purchase (pi_test_pass). */
async function clubWithInnerCircleAndPass() {
  m.mem.products.set("desk-pass", { key: "desk-pass", name: "Desk pass", access_days: null, active: true, entitlements: ["trading-desk"] });
  m.mem.stripeIds.set("price_desk_pass", "desk-pass");
  m.api = fakeApi();
  await deliver(event("checkout.session.completed", checkout({ id: "cs_test_bothItems1234567", amount_total: 10000, payment_intent: "pi_test_both" })));
  m.api = fakeApi({ lineItems: vi.fn(async () => [{ priceId: "price_desk_pass", productId: "prod_pass" }]) });
  await deliver(event("checkout.session.completed", checkout({ id: "cs_test_passOnly12345678", amount_total: 4900, payment_intent: "pi_test_pass" })));
  m.api = fakeApi();
  expect(m.mem.purchases).toHaveLength(3);
  expect(m.mem.activeKeys("buyer@example.test")).toEqual(WITH_PASS);
}

let warn: ReturnType<typeof vi.spyOn>;
let error: ReturnType<typeof vi.spyOn>;
beforeEach(() => {
  m.mem = memoryMemberStore();
  m.api = fakeApi();
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  delete process.env.STRIPE_PRODUCT_MAP;
  delete process.env.RESEND_API_KEY;
  delete process.env.MEMBERS_FROM_EMAIL;
  delete process.env.MEMBERS_DISPUTE_ALERT_TO;
  delete process.env.MEMBERS_REPLY_TO;
  warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  error = vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  // Never a customer's email in a log line.
  for (const call of [...warn.mock.calls, ...error.mock.calls]) expect(String(call.join(" "))).not.toMatch(/@/);
  warn.mockRestore();
  error.mockRestore();
  vi.unstubAllGlobals();
});

describe("charge.dispute.created", () => {
  it("switches off only the disputed purchase and its same-checkout Inner Circle; the customer's other purchase keeps its access", async () => {
    await clubWithInnerCircleAndPass();
    const pass = byProduct("desk-pass");
    const result = await handle(event("charge.dispute.created", dispute()));
    expect(result).toMatchObject({ status: "processed", outcome: "dispute_needs_response revoked:disputed addons:bsc-inner-circle=revoked:disputed" });
    const main = byProduct("booker-stock-club");
    const addon = byProduct("bsc-inner-circle", true);
    for (const row of [main, addon])
      expect(row).toMatchObject({ dispute_id: "du_test_both", dispute_status: "needs_response", dispute_reason: "fraudulent", dispute_amount: 10000, dispute_closed_at: null, status: "paid", refunded: false });
    expect(main.dispute_evidence_due_by).toBeTruthy();
    expect(purchaseKeys(main.id)).toEqual([]);
    expect(purchaseKeys(addon.id)).toEqual([]);
    expect(m.mem.entitlements.filter((e) => e.revoked_at).every((e) => e.revoked_by === "stripe" && e.revoked_reason === "disputed")).toBe(true);
    // The unrelated pass: not flagged, still granted.
    expect(byProduct("desk-pass").event_ids).toEqual(pass.event_ids);
    expect(byProduct("desk-pass").dispute_status ?? null).toBeNull();
    expect(purchaseKeys(pass.id)).toEqual(PASS_ONLY);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
    // The team is told: who, what, how much, why, the dispute and what was switched off.
    expect(result.disputes).toHaveLength(1);
    expect(result.disputes[0]).toMatchObject({
      kind: "opened",
      disputeId: "du_test_both",
      status: "needs_response",
      amount: 10000,
      reason: "fraudulent",
      person: { name: "Bea Buyer", email: "buyer@example.test" },
      purchases: [expect.objectContaining({ productName: "Booker Stock Club", accessOn: false }), expect.objectContaining({ productName: "BSC Inner Circle", accessOn: false })],
      cancelSubscriptionIds: [],
    });
  });

  it("a dispute on the Inner Circle bought on its own leaves the club subscription alone", async () => {
    await deliver(event("checkout.session.completed", checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null, amount_total: 2900 })));
    m.api = fakeApi({ lineItems: vi.fn(async () => [ic]) });
    await deliver(event("checkout.session.completed", checkout({ id: "cs_test_icOnly1234567890", amount_total: 9900, payment_intent: "pi_test_ic_only" })));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
    const result = await handle(event("charge.dispute.created", dispute({ id: "du_test_ic", amount: 9900, payment_intent: "pi_test_ic_only" })));
    expect(result.outcome).toBe("dispute_needs_response revoked:disputed");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    expect(byProduct("booker-stock-club").dispute_id ?? null).toBeNull();
  });

  it("finds the purchase when the dispute names the Inner Circle row's payment (the same one) or only the charge's invoice", async () => {
    await clubWithInnerCircleAndPass();
    // The add-on row is the newest with pi_test_both: the dispute still lands on the club and its add-on.
    expect((await handle(event("charge.dispute.created", dispute()))).outcome).toContain("addons:bsc-inner-circle=revoked:disputed");
    m.mem = memoryMemberStore();
    await deliver(event("checkout.session.completed", checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null, invoice: "in_first", amount_total: 2900 })));
    const byInvoice = await handle(event("charge.dispute.created", dispute({ id: "du_test_inv", payment_intent: null, charge: { id: "ch_inv", invoice: "in_first" } })));
    expect(byInvoice.outcome).toBe("dispute_needs_response revoked:disputed");
  });
});

describe("the dispute ends", () => {
  it("won: access comes back exactly as before, and the team is told", async () => {
    await clubWithInnerCircleAndPass();
    await handle(event("charge.dispute.created", dispute()));
    await handle(event("charge.dispute.funds_withdrawn", dispute({ status: "needs_response" })));
    await handle(event("charge.dispute.updated", dispute({ status: "under_review" })));
    const won = await handle(event("charge.dispute.closed", dispute({ status: "won" })));
    expect(won.outcome).toBe("dispute_won granted:paid addons:bsc-inner-circle=granted:paid");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(WITH_PASS);
    expect(byProduct("booker-stock-club")).toMatchObject({ dispute_status: "won", dispute_closed_at: expect.any(String) });
    // Rows were switched back on, not made again (no second welcome).
    expect(m.mem.entitlements).toHaveLength(5);
    expect(won.disputes).toEqual([expect.objectContaining({ kind: "won", purchases: [expect.objectContaining({ accessOn: true }), expect.objectContaining({ accessOn: true })] })]);
    // funds_reinstated after the win changes nothing and sends nothing more.
    const after = await handle(event("charge.dispute.funds_reinstated", dispute({ status: "won" })));
    expect(after.disputes).toEqual([]);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(WITH_PASS);
  });

  it("won does not bring back a purchase refunded meanwhile", async () => {
    await clubWithInnerCircleAndPass();
    await handle(event("charge.dispute.created", dispute()));
    await deliver(event("charge.refunded", { id: "ch_test_both", object: "charge", payment_intent: "pi_test_both", amount: 10000, amount_refunded: 10000, refunded: true }));
    const won = await handle(event("charge.dispute.closed", dispute({ status: "won" })));
    expect(won.outcome).toBe("dispute_won revoked:refunded addons:bsc-inner-circle=revoked:refunded");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
  });

  it("lost: access stays off, and a resent checkout never brings it back", async () => {
    await clubWithInnerCircleAndPass();
    await handle(event("charge.dispute.created", dispute()));
    const lost = await handle(event("charge.dispute.closed", dispute({ status: "lost" })));
    expect(lost.outcome).toBe("dispute_lost revoked:dispute_lost addons:bsc-inner-circle=revoked:dispute_lost");
    expect(lost.disputes).toEqual([expect.objectContaining({ kind: "lost", cancelSubscriptionIds: [] })]);
    await deliver(event("checkout.session.completed", checkout({ id: "cs_test_bothItems1234567", amount_total: 10000, payment_intent: "pi_test_both" })));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
    // A late, older "under review" update never undoes the final status.
    await handle(event("charge.dispute.updated", dispute({ status: "under_review" }), { created: nowS() - 3600 }));
    expect(byProduct("booker-stock-club").dispute_status).toBe("lost");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
  });

});

describe("inquiries (the bank asking; not a chargeback yet)", () => {
  it("are recorded and reported, never switch access off, and a real chargeback that follows does", async () => {
    await clubWithInnerCircleAndPass();
    const opened = await handle(event("charge.dispute.created", dispute({ id: "du_test_inq", status: "warning_needs_response" })));
    expect(opened.outcome).toBe("inquiry_warning_needs_response granted:paid addons:bsc-inner-circle=granted:paid");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(WITH_PASS);
    expect(m.mem.disputes.map((x) => [x.dispute_id, x.status, x.inquiry])).toEqual([["du_test_inq", "warning_needs_response", true], ["du_test_inq", "warning_needs_response", true]]);
    expect(byProduct("booker-stock-club")).toMatchObject({ dispute_hold: null, dispute_id: "du_test_inq", dispute_inquiry: true });
    expect(disputeLabel(byProduct("booker-stock-club"))).toBe("inquiry");
    expect(opened.disputes).toEqual([expect.objectContaining({ kind: "inquiry", inquiry: true, purchases: [expect.objectContaining({ accessOn: true }), expect.objectContaining({ accessOn: true })] })]);
    const mail = disputeAlertMail(opened.disputes[0], "support@example.test");
    expect(mail.subject).toBe("[TEST] Bank inquiry (not a chargeback yet): Booker Stock Club + BSC Inner Circle ($100.00)");
    expect(mail.text).toContain("This is not a chargeback yet");
    expect(mail.text).toContain("Access: nothing was switched off");
    // An update while still an inquiry: nothing more.
    expect((await handle(event("charge.dispute.updated", dispute({ id: "du_test_inq", status: "warning_under_review" })))).disputes).toEqual([]);
    // It ends without a chargeback.
    const closed = await handle(event("charge.dispute.closed", dispute({ id: "du_test_inq", status: "warning_closed" })));
    expect(closed.outcome).toBe("inquiry_warning_closed granted:paid addons:bsc-inner-circle=granted:paid");
    expect(closed.disputes).toEqual([expect.objectContaining({ kind: "closed", inquiry: true })]);
    expect(disputeAlertMail(closed.disputes[0], "support@example.test").subject).toMatch(/^\[TEST\] Bank inquiry closed:/);
    // Later the bank files a real chargeback: Stripe opens a new dispute, which switches access off.
    const real = await handle(event("charge.dispute.created", dispute({ id: "du_test_real" })));
    expect(real.outcome).toBe("dispute_needs_response revoked:disputed addons:bsc-inner-circle=revoked:disputed");
    expect(real.disputes).toEqual([expect.objectContaining({ kind: "opened", inquiry: false })]);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
  });

  it("a dispute whose charge can still be refunded (is_charge_refundable) is an inquiry; once it becomes a chargeback, access goes", async () => {
    await clubWithInnerCircleAndPass();
    const first = await handle(event("charge.dispute.created", dispute({ is_charge_refundable: true })));
    expect(first.outcome).toBe("inquiry_needs_response granted:paid addons:bsc-inner-circle=granted:paid");
    expect(first.disputes).toEqual([expect.objectContaining({ kind: "inquiry" })]);
    // The same dispute moves on with the funds taken: now a chargeback, and the team hears once.
    const escalated = await handle(event("charge.dispute.funds_withdrawn", dispute({ is_charge_refundable: false })));
    expect(escalated.outcome).toBe("dispute_needs_response revoked:disputed addons:bsc-inner-circle=revoked:disputed");
    expect(escalated.disputes).toEqual([expect.objectContaining({ kind: "opened" })]);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
    expect((await handle(event("charge.dispute.updated", dispute({ status: "under_review" })))).disputes).toEqual([]);
  });
});

describe("subscriptions", () => {
  const clubSub = () => checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null, invoice: "in_first", amount_total: 2900 });
  const renewal = (id: string, end: number) => ({ id, object: "invoice", customer: "cus_test_buyer", amount_paid: 2900, currency: "usd", payment_intent: `pi_${id}`, parent: { type: "subscription_details", subscription_details: { subscription: "sub_test_club" } }, lines: { data: [{ period: { start: end - 30 * DAY, end } }] } });

  it("renewals, invoice and subscription events never re-grant while the dispute is open; won restores with the newest period", async () => {
    await deliver(event("checkout.session.completed", clubSub()));
    // The disputed charge is a renewal we only know through its invoice payment.
    m.api = fakeApi({ subscriptionForPaymentIntent: vi.fn(async () => "sub_test_club") });
    const opened = await handle(event("charge.dispute.created", dispute({ id: "du_test_sub", amount: 2900, payment_intent: "pi_old_renewal" })));
    expect(opened.outcome).toBe("dispute_needs_response revoked:disputed");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    const next = nowS() + 60 * DAY;
    for (const payload of [
      event("invoice.paid", renewal("in_renew", next)),
      event("invoice.payment_succeeded", renewal("in_renew", next)),
      event("customer.subscription.updated", subscription({}, next)),
      event("invoice.payment_failed", { id: "in_fail", object: "invoice", subscription: "sub_test_club" }),
      event("checkout.session.completed", clubSub()),
    ]) {
      expect((await deliver(payload)).body.outcome).toBe("revoked:disputed");
      expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    }
    expect(m.mem.purchases).toHaveLength(1);
    const won = await handle(event("charge.dispute.closed", dispute({ id: "du_test_sub", amount: 2900, payment_intent: "pi_old_renewal", status: "won" })));
    expect(won.outcome).toBe("dispute_won granted:past_due");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
  });

  it("lost on a running subscription: access stays off and the alert asks Liz to cancel it in Stripe (the app never calls Stripe to cancel)", async () => {
    await deliver(event("checkout.session.completed", clubSub()));
    await handle(event("charge.dispute.created", dispute({ id: "du_test_sub", amount: 2900, payment_intent: null, charge: { id: "ch_sub", invoice: "in_first" } })));
    const api = m.api as StripeApi;
    const lost = await handle(event("charge.dispute.closed", dispute({ id: "du_test_sub", amount: 2900, payment_intent: null, charge: { id: "ch_sub", invoice: "in_first" }, status: "lost" })));
    expect(lost.outcome).toBe("dispute_lost revoked:dispute_lost");
    expect(lost.disputes[0]).toMatchObject({ kind: "lost", cancelSubscriptionIds: ["sub_test_club"] });
    const mail = disputeAlertMail(lost.disputes[0], "support@example.test");
    expect(mail.text).toContain("please cancel this subscription in Stripe");
    expect(mail.text).toContain("sub_test_club");
    // The StripeApi has no write at all; the reads it has were not used to cancel anything.
    expect(Object.keys(api).sort()).toEqual(["customerEmail", "lineItems", "subscription", "subscriptionForPaymentIntent"]);
    await deliver(event("invoice.paid", renewal("in_renew2", nowS() + 60 * DAY)));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
  });
});

describe("several disputes on one purchase (e.g. two renewals of one subscription)", () => {
  const clubSub = () => checkout({ mode: "subscription", subscription: "sub_test_club", payment_intent: null, amount_total: 2900 });
  const jan = (over: Record<string, unknown> = {}) => dispute({ id: "du_test_jan", amount: 2900, payment_intent: "pi_renewal_jan", ...over });
  const feb = (over: Record<string, unknown> = {}) => dispute({ id: "du_test_feb", amount: 2900, payment_intent: "pi_renewal_feb", ...over });
  beforeEach(() => {
    m.api = fakeApi({ subscriptionForPaymentIntent: vi.fn(async () => "sub_test_club") });
  });

  it("Feb lost, then Jan won: access stays off, and the won email still asks Liz to cancel the subscription", async () => {
    await deliver(event("checkout.session.completed", clubSub()));
    expect((await handle(event("charge.dispute.created", jan()))).outcome).toBe("dispute_needs_response revoked:disputed");
    const febOpened = await handle(event("charge.dispute.created", feb()));
    expect(febOpened.outcome).toBe("dispute_needs_response revoked:disputed");
    expect(febOpened.disputes).toEqual([expect.objectContaining({ kind: "opened", disputeId: "du_test_feb" })]);
    expect(m.mem.disputes.map((x) => [x.dispute_id, x.status])).toEqual([["du_test_jan", "needs_response"], ["du_test_feb", "needs_response"]]);
    const febLost = await handle(event("charge.dispute.closed", feb({ status: "lost" })));
    expect(febLost.outcome).toBe("dispute_lost revoked:dispute_lost");
    expect(febLost.disputes).toEqual([expect.objectContaining({ kind: "lost", cancelSubscriptionIds: ["sub_test_club"] })]);
    const janWon = await handle(event("charge.dispute.closed", jan({ status: "won" })));
    expect(janWon.outcome).toBe("dispute_won revoked:dispute_lost");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    expect(byProduct("booker-stock-club")).toMatchObject({ dispute_hold: "lost", dispute_id: "du_test_feb", dispute_status: "lost" });
    expect(janWon.disputes).toEqual([expect.objectContaining({ kind: "won", disputeId: "du_test_jan", cancelSubscriptionIds: ["sub_test_club"], purchases: [expect.objectContaining({ accessOn: false, hold: "lost" })] })]);
    const mail = disputeAlertMail(janWon.disputes[0], "support@example.test");
    expect(mail.text).toContain("another chargeback on this purchase was lost, so it stays off");
    expect(mail.text).toContain("please cancel this subscription in Stripe");
    // Renewals never bring it back.
    await deliver(event("customer.subscription.updated", subscription()));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
  });

  it("both open: winning one keeps access off until the other is won too", async () => {
    await deliver(event("checkout.session.completed", clubSub()));
    await handle(event("charge.dispute.created", jan()));
    await handle(event("charge.dispute.created", feb()));
    const janWon = await handle(event("charge.dispute.closed", jan({ status: "won" })));
    expect(janWon.outcome).toBe("dispute_won revoked:disputed");
    expect(janWon.disputes[0].purchases[0]).toMatchObject({ accessOn: false, hold: "open" });
    expect(disputeAlertMail(janWon.disputes[0], "support@example.test").text).toContain("a chargeback on this purchase is still open");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    expect(byProduct("booker-stock-club")).toMatchObject({ dispute_hold: "open", dispute_id: "du_test_feb" });
    expect((await handle(event("charge.dispute.closed", feb({ status: "won" })))).outcome).toBe("dispute_won granted:active");
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    expect(byProduct("booker-stock-club").dispute_hold).toBeNull();
  });

  it("a Stripe read that fails while finding the purchase answers 500 so Stripe resends; the resend records it", async () => {
    await deliver(event("checkout.session.completed", clubSub()));
    m.api = fakeApi({ subscriptionForPaymentIntent: vi.fn(async () => { throw new Error("stripe unreachable"); }) });
    const payload = event("charge.dispute.created", jan());
    expect(await deliver(payload)).toMatchObject({ status: 500, body: { error: "processing_failed" } });
    expect(m.mem.events.get(payload.id)).toMatchObject({ processed: false, error: "stripe unreachable" });
    expect(m.mem.disputes).toHaveLength(0);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(["club-room", "gainers", "reader"]);
    m.api = fakeApi({ subscriptionForPaymentIntent: vi.fn(async () => "sub_test_club") });
    expect(await deliver(payload)).toMatchObject({ status: 200, body: { status: "processed", outcome: "dispute_needs_response revoked:disputed" } });
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    // A real "no subscription for this payment" is still a no-match (200, recorded).
    m.api = fakeApi({ subscriptionForPaymentIntent: vi.fn(async () => null) });
    expect((await deliver(event("charge.dispute.created", dispute({ id: "du_test_none", payment_intent: "pi_nobody" })))).body).toMatchObject({ status: "processed", outcome: "dispute_needs_response:unknown_purchase" });
  });
});

describe("a dispute we can't match", () => {
  it("is recorded on the event, the team is told, nothing else changes, and Stripe gets a 200", async () => {
    await clubWithInnerCircleAndPass();
    const before = JSON.stringify(m.mem.purchases);
    const payload = event("charge.dispute.created", dispute({ id: "du_test_elsewhere", payment_intent: "pi_elsewhere", charge: "ch_elsewhere", amount: 4200 }));
    const result = await handle(payload);
    expect(result).toMatchObject({ status: "processed", outcome: "dispute_needs_response:unknown_purchase" });
    expect(m.mem.events.get(payload.id)).toMatchObject({ processed: true, outcome: "dispute_needs_response:unknown_purchase" });
    expect(JSON.stringify(m.mem.purchases)).toBe(before);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(WITH_PASS);
    expect(result.disputes).toEqual([expect.objectContaining({ kind: "opened", disputeId: "du_test_elsewhere", person: null, purchases: [], amount: 4200, chargeId: "ch_elsewhere" })]);
    expect(disputeAlertMail(result.disputes[0], "support@example.test").text).toContain("matches no member purchase");
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("du_test_elsewhere"));
    // Through the route: 200, not a retry.
    expect(await deliver(event("charge.dispute.closed", dispute({ id: "du_test_elsewhere", payment_intent: "pi_elsewhere", status: "lost" })))).toMatchObject({ status: 200, body: { status: "processed", outcome: "dispute_lost:unknown_purchase" } });
  });
});

describe("repeats", () => {
  it("the same event twice does nothing the second time: no second change, no second alert", async () => {
    await clubWithInnerCircleAndPass();
    const payload = event("charge.dispute.created", dispute());
    const first = await handle(payload);
    const second = await handle(payload);
    expect(first.disputes).toHaveLength(1);
    expect(second).toMatchObject({ status: "duplicate", outcome: "already_processed", disputes: [] });
    expect(byProduct("booker-stock-club").event_ids.filter((id) => id === payload.id)).toHaveLength(1);
    // A different event for the same open dispute (Stripe's funds_withdrawn) sends no second "opened" alert.
    expect((await handle(event("charge.dispute.funds_withdrawn", dispute()))).disputes).toEqual([]);
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(PASS_ONLY);
  });
});

describe("the team's email", () => {
  it("goes through Resend to the support inbox once the database work is done, with everything Liz needs", async () => {
    await clubWithInnerCircleAndPass();
    process.env.RESEND_API_KEY = "re_synthetic_never_real";
    process.env.MEMBERS_FROM_EMAIL = "Booker Stock Club <club@example.test>";
    const sent: { headers: Record<string, string>; body: Record<string, unknown> }[] = [];
    vi.stubGlobal("fetch", vi.fn(async (url: string, init: RequestInit) => {
      expect(url).toBe("https://api.resend.com/emails");
      sent.push({ headers: init.headers as Record<string, string>, body: JSON.parse(String(init.body)) });
      return new Response("{}", { status: 200 });
    }));
    expect((await deliver(event("charge.dispute.created", dispute()))).status).toBe(200);
    expect(sent).toHaveLength(1);
    const { body, headers } = sent[0];
    expect(body).toMatchObject({ to: ["support@robbooker.com"], subject: "[TEST] Chargeback opened: Booker Stock Club + BSC Inner Circle ($100.00)" });
    expect(headers["Idempotency-Key"]).toBe("member-dispute-du_test_both-opened");
    const text = String(body.text);
    for (const part of ["Bea Buyer <buyer@example.test>", "Amount disputed: $100.00", "Reason: Fraudulent", "du_test_both", "Evidence due:", "Access switched off: Booker Stock Club, BSC Inner Circle", "Anything else this customer paid for is untouched", "https://dashboard.stripe.com/test/disputes/du_test_both"])
      expect(text).toContain(part);
    // The address goes in the email, never in the link.
    expect(String(body.html)).not.toMatch(/href="[^"]*@/);
    // The won follow-up.
    await deliver(event("charge.dispute.closed", dispute({ status: "won" })));
    expect(sent).toHaveLength(2);
    expect(sent[1].body.subject).toBe("[TEST] Chargeback won: Booker Stock Club + BSC Inner Circle ($100.00)");
    expect(String(sent[1].body.text)).toContain("Access back on: Booker Stock Club, BSC Inner Circle.");
  });

  it("a failed send is logged with the dispute id only and never fails the webhook", async () => {
    await clubWithInnerCircleAndPass();
    process.env.RESEND_API_KEY = "re_synthetic_never_real";
    process.env.MEMBERS_FROM_EMAIL = "club@example.test";
    process.env.MEMBERS_DISPUTE_ALERT_TO = "liz@example.test";
    vi.stubGlobal("fetch", vi.fn(async () => new Response("{}", { status: 500 })));
    expect(await deliver(event("charge.dispute.created", dispute()))).toMatchObject({ status: 200, body: { status: "processed" } });
    expect(error).toHaveBeenCalledWith(expect.stringMatching(/dispute alert du_test_both \(opened\) not sent: resend_500/));
  });
});

describe("the access rule", () => {
  const base = { kind: "one_time", status: "paid", refunded: false, created_at: "2026-11-01T00:00:00.000Z" } as never;
  const now = new Date("2026-11-08T00:00:00Z");
  it("a held purchase grants nothing; a chargeback holds while open or once lost, never an inquiry or a win", () => {
    expect(purchaseAccess({ ...(base as object), dispute_hold: "open" } as never, { access_days: null }, now)).toMatchObject({ active: false, reason: "disputed" });
    expect(purchaseAccess({ ...(base as object), dispute_hold: "lost" } as never, { access_days: null }, now)).toMatchObject({ active: false, reason: "dispute_lost" });
    expect(purchaseAccess({ ...(base as object), dispute_hold: null, dispute_status: "won" } as never, { access_days: null }, now)).toMatchObject({ active: true, reason: "paid" });
    for (const status of ["needs_response", "under_review", "some_new_status"]) expect(disputeHoldOf({ status, inquiry: false })).toBe("open");
    for (const status of ["won", "warning_closed", "prevented"]) expect(disputeHoldOf({ status, inquiry: false })).toBeNull();
    for (const status of ["warning_needs_response", "warning_under_review", "needs_response"]) expect(disputeHoldOf({ status, inquiry: true })).toBeNull();
    expect(disputeHoldOf({ status: "lost", inquiry: false })).toBe("lost");
    expect(purchaseDisputeHold([{ status: "won", inquiry: false }, { status: "lost", inquiry: false }, { status: "needs_response", inquiry: false }])).toBe("lost");
    expect(purchaseDisputeHold([{ status: "won", inquiry: false }, { status: "under_review", inquiry: false }])).toBe("open");
    expect(purchaseDisputeHold([{ status: "won", inquiry: false }, { status: "warning_needs_response", inquiry: true }])).toBeNull();
    expect([isInquiry("warning_under_review", false), isInquiry("needs_response", true), isInquiry("needs_response", false), isInquiry("won", true)]).toEqual([true, true, false, false]);
    expect([disputeLabel({ dispute_status: "under_review", dispute_hold: "open" }), disputeLabel({ dispute_status: "won" }), disputeLabel({ dispute_status: "lost", dispute_hold: "lost" }), disputeLabel({ dispute_status: "warning_closed", dispute_inquiry: true }), disputeLabel({ dispute_status: null })]).toEqual(["open", "won", "lost", "closed", null]);
  });
});

describe("yearly club and Inner Circle on one invoice", () => {
  const lines = [{ ...club, amount: 9900 }, { ...ic, amount: 29900 }];
  const yearly = (cancel = false) => subscription({ cancel_at_period_end: cancel, items: { data: lines.map((line) => ({
    price: { id: line.priceId, product: line.productId, unit_amount: line.amount }, current_period_end: nowS() + DAY * 365,
  })) } });
  const refund = (amount: number) => event("charge.refunded", {
    id: "ch_year", invoice: "in_year", amount: 39800, amount_refunded: amount, refunded: amount === 39800,
  });
  const sent: string[] = [];
  beforeEach(async () => {
    m.api = fakeApi({ lineItems: async () => lines, subscription: async () => yearly() });
    await deliver(event("checkout.session.completed", checkout({ mode: "subscription", subscription: "sub_test_club", invoice: "in_year", amount_total: 39800, payment_intent: null })));
    sent.length = 0;
    process.env.RESEND_API_KEY = "re_synthetic_never_real";
    process.env.MEMBERS_FROM_EMAIL = "Booker Stock Club <club@example.test>";
    vi.stubGlobal("fetch", vi.fn(async (_url: string, init: RequestInit) => {
      const mail = JSON.parse(String(init.body));
      sent.push(mail.text);
      return new Response("{}", { status: 200 });
    }));
  });
  for (const amount of [39800, 29900, 9900]) {
    it(`ends only the refunded shares for ${amount} cents and alerts once`, async () => {
      const payload = refund(amount);
      await deliver(payload);
      await deliver(payload);
      await deliver(refund(amount));
      await deliver(event("customer.subscription.updated", yearly()));
      await deliver(event("invoice.paid", { id: "in_second", subscription: "sub_test_club", amount_paid: 39800 }));
      expect(m.mem.purchases.map((row) => row.refunded_amount)).toEqual([amount === 29900 ? 0 : 9900, amount === 9900 ? 0 : 29900]);
      expect(m.mem.activeKeys("buyer@example.test")).toEqual(amount === 39800 ? [] : amount === 29900 ? ALL.slice(1) : [ALL[0]]);
      expect(sent).toHaveLength(1);
      expect(sent[0]).toContain(amount === 39800 ? "cancel the subscription" : "remove the refunded item");
      expect(sent[0]).toContain("https://dashboard.stripe.com/test/subscriptions/sub_test_club");
    });
  }
  it("skips the refund alert when already set to cancel", async () => {
    await deliver(event("customer.subscription.updated", yearly(true)));
    await deliver(refund(39800));
    expect(sent).toEqual([]);
  });
  it("holds both purchases during a chargeback and restores both on a win", async () => {
    const claim = dispute({ amount: 39800, payment_intent: null, charge: { id: "ch_year", invoice: "in_year" } });
    await deliver(event("charge.dispute.created", claim));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual([]);
    await deliver(event("charge.dispute.closed", { ...claim, status: "won" }));
    expect(m.mem.activeKeys("buyer@example.test")).toEqual(ALL);
  });
});
