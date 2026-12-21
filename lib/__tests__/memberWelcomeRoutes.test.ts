import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import Stripe from "stripe";
import { NextRequest } from "next/server";
import { memoryMemberStore } from "./memberMemoryStore";
import { memoryWelcomeStore } from "./memberWelcomeMemoryStore";
import type { StripeApi } from "@/lib/members/stripeEvents";

// #390: the welcome through the real routes, on memory: the Stripe webhook (Stripe's own test
// signatures) sends one welcome on a first grant only and never fails on a send; the welcome page
// and its POST; the thank-you page's checkout-session sign-in; "Email me a new link"; the admin
// resend. Resend is answered by a stubbed fetch; nothing leaves the machine.
const m = vi.hoisted(() => ({
  mem: null as unknown as ReturnType<typeof import("./memberMemoryStore").memoryMemberStore>,
  w: null as unknown as ReturnType<typeof import("./memberWelcomeMemoryStore").memoryWelcomeStore>,
  api: null as unknown,
  chatUser: { ok: false, status: 401 } as Record<string, unknown>,
  admin: { ok: true, user: { id: "admin-1", role: "admin" } } as Record<string, unknown>,
}));
vi.mock("@/lib/chatAdmin", () => ({ createChatAdminClient: () => ({}), requestOriginAllowed: () => true }));
vi.mock("@/lib/members/memberStore", () => ({ supabaseMemberStore: () => m.mem.store }));
vi.mock("@/lib/members/stripeApi", () => ({ stripeApi: () => m.api }));
vi.mock("@/lib/members/welcome", async (original) => ({ ...(await original<typeof import("@/lib/members/welcome")>()), supabaseWelcomeStore: () => m.w.store }));
// joinStatus reads Supabase directly: answer it from memory (the session's buyer, if recorded).
vi.mock("@/lib/members/join", async (original) => ({
  ...(await original<typeof import("@/lib/members/join")>()),
  joinStatus: async (_db: unknown, by: { sessionId?: string }) => {
    const purchase = m.mem.purchases.find((p) => p.stripe_checkout_session_id === by.sessionId);
    const person = purchase && m.mem.people.find((p) => p.id === purchase.person_id);
    return person ? { status: "ready", email: person.email } : { status: "pending" };
  },
}));
vi.mock("@/lib/chatAuth", () => ({ requireChatUser: async () => m.chatUser }));
// The opt-out write, on memory: sets promo_opted_out_at on the person the first time.
vi.mock("@/lib/members/promoUnsubscribe", async (original) => ({
  ...(await original<typeof import("@/lib/members/promoUnsubscribe")>()),
  supabasePromoUnsubscribeStore: () => ({
    async markOptedOut(id: string, nowIso: string) {
      const person = m.mem.people.find((p) => p.id === id);
      if (!person) return "not_found";
      if (person.promo_opted_out_at) return "already";
      person.promo_opted_out_at = nowIso;
      return "unsubscribed";
    },
  }),
}));
vi.mock("@/lib/auth", () => ({ requireAdmin: async () => m.admin }));
vi.mock("@/lib/memberManagerAuth", () => ({ requireMemberManager: async () => m.admin }));
vi.mock("@/lib/fonts/gainersFonts", () => ({ gainersHead: { variable: "h" }, gainersBody: { variable: "b" } }));
vi.mock("next/navigation", () => ({ redirect: (to: string) => { throw new Error(`redirect:${to}`); } }));
import { POST as webhook } from "@/app/api/stripe/webhook/route";
import { POST as redeem } from "@/app/api/members/join/welcome/route";
import { POST as resend } from "@/app/api/members/join/welcome/resend/route";
import { POST as checkoutSession } from "@/app/api/members/join/session/route";
import { GET as status } from "@/app/api/members/join/status/route";
import { POST as adminResend } from "@/app/api/admin/members/welcome/route";
import { GET as welcomeCron } from "@/app/api/cron/member-welcomes/route";
import WelcomePage from "@/app/join/club/welcome/page";
import JoinClubPage from "@/app/join/club/page";
import { GET as unsubscribeGet, POST as unsubscribePost } from "@/app/api/members/unsubscribe/route";
import { promoUnsubscribeToken } from "@/lib/members/promoUnsubscribe";
import { hasInnerCircle, welcomeTokenHash } from "@/lib/members/welcome";

const SECRET = "whsec_synthetic_welcome_test_secret_never_real";
const DAY = 86400;
const nowS = () => Math.floor(Date.now() / 1000);
let seq = 0;
let outbox: { to: string[]; subject: string; text: string; html: string; headers?: Record<string, string> }[];
let resendStatus = 200;
const event = (type: string, object: Record<string, unknown>, created = nowS() + ++seq) => ({
  id: `evt_test_welcome_${++seq}`, object: "event", api_version: "2026-09-30.endive", created, livemode: false, pending_webhooks: 1,
  request: { id: null, idempotency_key: null }, type, data: { object },
});
const deliver = async (payload: object) => {
  const body = JSON.stringify(payload);
  const response = await webhook(new NextRequest("https://chat.robbooker.com/api/stripe/webhook", {
    method: "POST", headers: { "content-type": "application/json", "stripe-signature": Stripe.webhooks.generateTestHeaderString({ payload: body, secret: SECRET }) }, body,
  }));
  return { status: response.status, body: await response.json() };
};
const post = async (handler: (r: NextRequest) => Promise<Response>, path: string, payload: unknown) => {
  const response = await handler(new NextRequest(`https://chat.robbooker.com${path}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(payload) }));
  return { status: response.status, body: await response.json(), cookie: response.headers.get("set-cookie") };
};
const SESSION = "cs_test_welcomeBuyer12345";
const checkout = (over: Record<string, unknown> = {}) => ({
  id: SESSION, object: "checkout.session", mode: "subscription", payment_status: "paid", status: "complete", amount_total: 100, currency: "usd",
  customer: "cus_test_bea", subscription: "sub_test_bea", customer_details: { email: "Bea@Example.test", name: "Bea Buyer" }, metadata: {}, ...over,
});
const subscription = (periodEnd = nowS() + 30 * DAY) => ({
  id: "sub_test_bea", object: "subscription", customer: "cus_test_bea", status: "active", cancel_at_period_end: false, metadata: {},
  items: { object: "list", data: [{ id: "si_1", current_period_start: periodEnd - 30 * DAY, current_period_end: periodEnd, price: { id: "price_club_monthly", product: "prod_club", unit_amount: 100, currency: "usd" } }] },
});
const fakeApi = (): StripeApi => ({
  lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club" }]),
  subscription: vi.fn(async () => subscription()),
  customerEmail: vi.fn(async () => ({ email: "bea@example.test", name: "Bea Buyer" })),
  subscriptionForPaymentIntent: vi.fn(async () => null),
});
const tokenIn = (mail: { text: string }) => mail.text.match(/\/join\/club\/welcome\?t=([A-Za-z0-9_-]{43})/)?.[1];
const bea = () => m.mem.people.find((p) => p.email === "bea@example.test")!;
/** Make the clock jump by moving every stored time back (the routes use the real clock). */
const ageEverything = (ms: number) => {
  for (const p of m.mem.people) if (p.welcome_updated_at) p.welcome_updated_at = new Date(Date.parse(p.welcome_updated_at) - ms).toISOString();
  for (const p of m.mem.purchases) {
    p.created_at = new Date(Date.parse(p.created_at) - ms).toISOString();
    if (p.welcome_email_at) p.welcome_email_at = new Date(Date.parse(p.welcome_email_at) - ms).toISOString();
  }
  for (const t of m.w.tokens) {
    t.created_at = new Date(Date.parse(t.created_at) - ms).toISOString();
    t.expires_at = new Date(Date.parse(t.expires_at) - ms).toISOString();
  }
};

beforeEach(() => {
  m.mem = memoryMemberStore();
  m.w = memoryWelcomeStore(m.mem);
  m.api = fakeApi();
  m.chatUser = { ok: false, status: 401 };
  m.admin = { ok: true, user: { id: "admin-1", role: "admin" } };
  outbox = [];
  resendStatus = 200;
  process.env.STRIPE_WEBHOOK_SECRET = SECRET;
  process.env.RESEND_API_KEY = "re_synthetic_never_real";
  process.env.MEMBERS_FROM_EMAIL = "Booker Stock Club <club@example.test>";
  process.env.MEMBERS_CHAT_URL = "https://chat.robbooker.com";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "synthetic_service_role_never_real";
  const real = globalThis.fetch;
  vi.stubGlobal("fetch", async (url: string | URL | Request, init?: RequestInit) => {
    if (String(url).startsWith("https://api.resend.com/")) {
      if (resendStatus !== 200) return new Response("{}", { status: resendStatus });
      outbox.push(JSON.parse(String(init?.body)));
      return new Response(JSON.stringify({ id: "email_test" }), { status: 200 });
    }
    return real(url, init);
  });
});
afterEach(() => vi.unstubAllGlobals());

describe("the webhook's welcome", () => {
  it("goes exactly once, on the first grant: not on a resend, a renewal or a late event", async () => {
    const paid = event("checkout.session.completed", checkout());
    expect((await deliver(paid)).body).toEqual({ received: true, status: "processed", outcome: "granted:active" });
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: ["bea@example.test"], subject: "Welcome to the Booker Stock Club!", from: "Rob Booker <club@example.test>" });
    expect(outbox[0].html).toContain(">Enter the Booker Stock Club &rarr;</a>");
    expect(bea()).toMatchObject({ welcome_status: "sent", welcome_kind: "club", welcome_attempts: 1 });
    // Stripe resends the same event.
    expect((await deliver(paid)).body.status).toBe("duplicate");
    // The renewal.
    const invoice = { id: "in_renew", object: "invoice", customer: "cus_test_bea", amount_paid: 100, currency: "usd", parent: { type: "subscription_details", subscription_details: { subscription: "sub_test_bea" } }, lines: { data: [{ period: { end: nowS() + 60 * DAY } }] } };
    expect((await deliver(event("invoice.paid", invoice))).body.outcome).toBe("granted:active");
    // A late subscription event, and checkout.session.async_payment_succeeded for the same session.
    await deliver(event("customer.subscription.updated", subscription(), nowS() - 3600));
    await deliver(event("checkout.session.async_payment_succeeded", checkout()));
    expect(outbox).toHaveLength(1);
    expect(m.w.tokens).toHaveLength(1);
  });
  it("the club with the BSC Inner Circle add-on: one welcome, the Inner Circle one", async () => {
    m.api = { ...fakeApi(), lineItems: vi.fn(async () => [{ priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 }, { priceId: "price_club_monthly", productId: "prod_club", amount: 100 }]) };
    const paid = event("checkout.session.completed", checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", amount_total: 10000 }));
    expect((await deliver(paid)).body.outcome).toBe("granted:paid addons:bsc-inner-circle=granted:paid");
    expect(m.mem.purchases).toHaveLength(2);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: ["bea@example.test"], subject: "Welcome to the Booker Stock Club Inner Circle!", from: "Rob Booker <club@example.test>" });
    expect(outbox[0].text).toContain("Your Inner Circle membership\n- Monthly Trading Masterclasses.");
    expect(await hasInnerCircle(m.w.store, "bea@example.test")).toBe(true);
    await deliver(event("checkout.session.completed", checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", amount_total: 10000 })));
    expect(outbox).toHaveLength(1);
  });
  it("the add-on's save fails after the club grant: Stripe's retry still sends exactly one welcome (the Inner Circle one)", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.api = { ...fakeApi(), lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club", amount: 100 }, { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 }]) };
    const paid = event("checkout.session.completed", checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", amount_total: 10000 }));
    (m.mem.store as { failNext?: string }).failNext = "insertAddonPurchase";
    expect(await deliver(paid)).toMatchObject({ status: 500 });
    expect(outbox).toHaveLength(0);
    expect(await deliver(paid)).toMatchObject({ status: 200, body: { outcome: "granted:paid addons:bsc-inner-circle=granted:paid" } });
    expect(outbox.map((mail) => mail.subject)).toEqual(["Welcome to the Booker Stock Club Inner Circle!"]);
    await deliver(event("checkout.session.completed", checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", amount_total: 10000 })));
    expect(outbox).toHaveLength(1);
    error.mockRestore();
  });
  it("the Inner Circle bought on its own sends no welcome (club member or not)", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const payment = { mode: "payment", subscription: null };
    m.api = { ...fakeApi(), lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club", amount: 100 }]) };
    await deliver(event("checkout.session.completed", checkout({ ...payment, payment_intent: "pi_test_club", amount_total: 100 })));
    expect(outbox).toHaveLength(1);
    m.api = { ...fakeApi(), lineItems: vi.fn(async () => [{ priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 }]) };
    expect((await deliver(event("checkout.session.completed", checkout({ ...payment, id: "cs_test_icOnlyBea1234567", payment_intent: "pi_test_ic", amount_total: 9900 })))).body.outcome).toBe("granted:paid");
    expect(outbox).toHaveLength(1);
    // A new person who only bought the Inner Circle: no club welcome either.
    await deliver(event("checkout.session.completed", checkout({ ...payment, id: "cs_test_icOnlyNew1234567", payment_intent: "pi_test_ic2", amount_total: 9900, customer: "cus_test_new", customer_details: { email: "new@example.test", name: "Ned New" } })));
    expect(outbox).toHaveLength(1);
    expect(m.mem.people.find((p) => p.email === "new@example.test")?.welcome_status ?? null).toBeNull();
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
  });
  describe("Liz's three purchase scenarios", () => {
    const club = { priceId: "price_club_monthly", productId: "prod_club", amount: 100 };
    const ic = { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 };
    const payment = (over: Record<string, unknown> = {}) => checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", ...over });
    it("$1: Email 01 only, with the P.S., its opt-out line and one-click List-Unsubscribe", async () => {
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [club]) };
      await deliver(event("checkout.session.completed", payment({ amount_total: 100 })));
      expect(outbox).toHaveLength(1);
      expect(outbox[0]).toMatchObject({ subject: "Welcome to the Booker Stock Club!", from: "Rob Booker <club@example.test>" });
      expect(outbox[0].text).toContain("P.S. With the Inner Circle");
      expect(outbox[0].text).toContain("https://chat.robbooker.com/chat/upgrade?src=email");
      expect(outbox[0].text).toContain("Unsubscribe from promotional emails: https://chat.robbooker.com/members/unsubscribe?t=");
      expect(outbox[0].headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
      expect(outbox[0].text).toContain("Trading involves substantial risk of loss");
      expect(m.mem.purchases.map((p) => p.product_key)).toEqual(["booker-stock-club"]);
    });
    it("$100: Email 02 only, no P.S., Inner Circle granted", async () => {
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [club, ic]) };
      await deliver(event("checkout.session.completed", payment({ amount_total: 10000 })));
      expect(outbox.map((mail) => mail.subject)).toEqual(["Welcome to the Booker Stock Club Inner Circle!"]);
      expect(outbox[0].text).not.toContain("P.S.");
      expect(outbox[0].headers).toBeUndefined();
      expect(await hasInnerCircle(m.w.store, "bea@example.test")).toBe(true);
      expect(m.mem.purchases.find((p) => p.product_key === "bsc-inner-circle")).toMatchObject({ source: "checkout" });
    });
    it("$99 upgrade with the same email: Inner Circle granted, Email 03 only, no second club welcome", async () => {
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [club]) };
      await deliver(event("checkout.session.completed", payment({ amount_total: 100 })));
      const member = bea();
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [ic]) };
      const up = payment({ id: "cs_test_upgradeSame123456", amount_total: 9900, payment_intent: "pi_test_same", client_reference_id: `icup_${member.id}_email` });
      expect((await deliver(event("checkout.session.completed", up))).body.outcome).toBe("granted:paid");
      expect(outbox.map((mail) => [mail.to[0], mail.subject])).toEqual([
        ["bea@example.test", "Welcome to the Booker Stock Club!"],
        ["bea@example.test", "You\u2019re in the Inner Circle!"],
      ]);
      expect(m.mem.people).toHaveLength(1);
      expect(m.mem.purchases.find((p) => p.product_key === "bsc-inner-circle")).toMatchObject({ person_id: member.id, source: "email", checkout_email: null, upgrade_email_status: "sent" });
      expect(await hasInnerCircle(m.w.store, "bea@example.test")).toBe(true);
      await deliver(event("checkout.session.completed", up));
      expect(outbox).toHaveLength(2);
    });
    it("$99 upgrade with another email: Email 03 only, to the member, once; the link signs them in", async () => {
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [club]) };
      await deliver(event("checkout.session.completed", payment({ amount_total: 100 })));
      const member = bea();
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [ic]) };
      const up = payment({ id: "cs_test_upgradeBea123456", amount_total: 9900, payment_intent: "pi_test_up", client_reference_id: `icup_${member.id}_app`, customer: "cus_test_work", customer_details: { email: "bea.work@example.test" } });
      expect((await deliver(event("checkout.session.completed", up))).body.outcome).toBe("granted:paid");
      expect(outbox.map((mail) => [mail.to[0], mail.subject])).toEqual([
        ["bea@example.test", "Welcome to the Booker Stock Club!"],
        ["bea@example.test", "You\u2019re in the Inner Circle!"],
      ]);
      expect(m.mem.purchases.find((p) => p.product_key === "bsc-inner-circle")).toMatchObject({ person_id: member.id, source: "app", checkout_email: "bea.work@example.test", upgrade_email_status: "sent" });
      // Replays send nothing more.
      await deliver(event("checkout.session.completed", up));
      await deliver(event("checkout.session.async_payment_succeeded", up));
      expect(outbox).toHaveLength(2);
      const t = tokenIn(outbox[1])!;
      expect(await post(redeem, "/api/members/join/welcome", { t })).toMatchObject({ status: 200, body: { ok: true, next: "/chat?room=club" } });
    });
  });
  it("a failed send doesn't fail the webhook; a later webhook retries it once", async () => {
    resendStatus = 500;
    expect(await deliver(event("checkout.session.completed", checkout()))).toMatchObject({ status: 200, body: { status: "processed", outcome: "granted:active" } });
    expect(bea()).toMatchObject({ welcome_status: "failed", welcome_error: "resend_500", welcome_attempts: 1 });
    resendStatus = 200;
    // Another buyer's purchase a few minutes later carries the retry.
    ageEverything(3 * 60 * 1000);
    m.api = { ...fakeApi(), customerEmail: vi.fn(async () => ({ email: "cy@example.test", name: null })) };
    await deliver(event("checkout.session.completed", checkout({ id: "cs_test_cyBuyer1234567", subscription: "sub_test_cy", customer: "cus_test_cy", customer_details: { email: "cy@example.test" } })));
    expect(outbox.map((mail) => mail.to[0]).sort()).toEqual(["bea@example.test", "cy@example.test"]);
    expect(bea()).toMatchObject({ welcome_status: "sent", welcome_attempts: 2 });
  });
  it("only one automatic retry", async () => {
    resendStatus = 503;
    await deliver(event("checkout.session.completed", checkout()));
    for (let i = 0; i < 3; i++) {
      ageEverything(3 * 60 * 1000);
      await deliver(event("invoice.paid", { id: `in_${i}`, object: "invoice", subscription: "sub_test_bea", lines: { data: [] } }));
    }
    expect(bea()).toMatchObject({ welcome_status: "failed", welcome_attempts: 2 });
  });
  it("a Longboard account's email gets the Longboard welcome, no token", async () => {
    m.w.longboard.add("bea@example.test");
    await deliver(event("checkout.session.completed", checkout()));
    expect(outbox).toHaveLength(1);
    expect(outbox[0].text).toContain("https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub");
    expect(outbox[0].html).toContain(">Sign in with your Rob Booker account</a>");
    expect(m.w.tokens).toHaveLength(0);
    expect(bea()).toMatchObject({ welcome_status: "sent", welcome_kind: "longboard" });
  });
  it("someone who signed up with a code first gets the welcome for their purchase too (Liz, 12-18)", async () => {
    await m.mem.store.upsertPerson("bea@example.test", { name: "Bea Buyer" });
    Object.assign(bea(), { chat_account_id: "22222222-2222-4222-8222-222222222222", welcome_status: "not_needed" });
    await deliver(event("checkout.session.completed", checkout()));
    expect(outbox.map((mail) => [mail.to[0], mail.subject])).toEqual([["bea@example.test", "Welcome to the Booker Stock Club!"]]);
    expect(bea()).toMatchObject({ welcome_status: "sent", welcome_kind: "club", chat_account_id: "22222222-2222-4222-8222-222222222222" });
  });

  describe("Liz's rule (12-18): a purchase sends its email once, whether or not the buyer has a chat account", () => {
    const ACCOUNT = "44444444-4444-4444-8444-444444444444";
    const club = { priceId: "price_club_monthly", productId: "prod_club", amount: 100 };
    const ic = { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 };
    const payment = (over: Record<string, unknown> = {}) => checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", ...over });
    const buy = async (items: typeof club[], over: Record<string, unknown>) => {
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => items) };
      const session = payment(over);
      const paid = event("checkout.session.completed", session);
      expect((await deliver(paid)).status).toBe(200);
      return { paid, session };
    };
    /** Who the buyer is before this purchase. */
    const buyers = {
      "a new person": async () => {},
      "an existing chat account": async () => {
        // Joined with a code earlier: a person with a chat account, marked 'not_needed', no purchase.
        await m.mem.store.upsertPerson("bea@example.test", { name: "Bea Buyer" });
        Object.assign(bea(), { chat_account_id: ACCOUNT, welcome_status: "not_needed" });
      },
      "someone welcomed for an earlier purchase": async () => {
        // Bought and was welcomed before this change: a signed-in member whose old purchase has no welcome status.
        await buy([club], { id: "cs_test_earlierClub123456", payment_intent: "pi_test_earlier", amount_total: 100 });
        expect(bea()).toMatchObject({ welcome_status: "sent" });
        bea().chat_account_id = ACCOUNT;
        for (const p of m.mem.purchases) Object.assign(p, { welcome_email_status: null, welcome_email_attempts: 0, welcome_email_at: null });
        outbox.length = 0;
      },
    };
    /** Every way the same purchase can come round again: none sends another email. */
    const comesRoundAgain = async (paid: object, session: Record<string, unknown>) => {
      const before = outbox.length;
      expect((await deliver(paid)).body.status).toBe("duplicate"); // Stripe resends the event
      await deliver(event("checkout.session.completed", session)); // the same checkout under a new event id
      await deliver(event("checkout.session.async_payment_succeeded", session));
      ageEverything(3 * 60 * 1000);
      process.env.CRON_SECRET = "synthetic-cron";
      await welcomeCron(new NextRequest("https://chat.robbooker.com/api/cron/member-welcomes", { headers: { authorization: "Bearer synthetic-cron" } }));
      delete process.env.CRON_SECRET;
      expect(outbox).toHaveLength(before);
    };
    for (const [who, setUp] of Object.entries(buyers)) {
      const existing = who !== "a new person";
      it(`$1 club, ${who}: Email 01 only, once; the link signs in the one account`, async () => {
        await setUp();
        const { paid, session } = await buy([club], { amount_total: 100 });
        expect(outbox.map((mail) => [mail.to[0], mail.subject])).toEqual([["bea@example.test", "Welcome to the Booker Stock Club!"]]);
        expect(outbox[0].text).toContain("P.S. With the Inner Circle");
        expect(bea()).toMatchObject({ welcome_status: "sent", welcome_kind: "club" });
        expect(m.mem.purchases.at(-1)).toMatchObject({ product_key: "booker-stock-club", welcome_email_status: "sent", welcome_email_attempts: 1 });
        await comesRoundAgain(paid, session);
        // Signing in with the link: the existing account (no second one), and no further email.
        const signedIn = await post(redeem, "/api/members/join/welcome", { t: tokenIn(outbox[0]) });
        expect(signedIn).toMatchObject({ status: 200, body: { ok: true, next: "/chat?room=club" } });
        expect(m.mem.people).toHaveLength(1);
        if (existing) expect(bea().chat_account_id).toBe(ACCOUNT);
        expect(m.w.sessions.at(-1)?.account).toBe(bea().chat_account_id);
        await comesRoundAgain(paid, session);
        expect(outbox).toHaveLength(1);
      });
      it(`$1 + $99 together, ${who}: Email 02 only, once`, async () => {
        await setUp();
        const { paid, session } = await buy([club, ic], { amount_total: 10000 });
        expect(outbox.map((mail) => [mail.to[0], mail.subject])).toEqual([["bea@example.test", "Welcome to the Booker Stock Club Inner Circle!"]]);
        expect(outbox[0].text).not.toContain("P.S.");
        expect(await hasInnerCircle(m.w.store, "bea@example.test")).toBe(true);
        expect(m.mem.purchases.find((p) => p.stripe_checkout_session_id === SESSION)).toMatchObject({ welcome_email_status: "sent" });
        expect(m.mem.purchases.at(-1)).toMatchObject({ product_key: "bsc-inner-circle", parent_purchase_id: expect.any(String) });
        await comesRoundAgain(paid, session);
        expect(await post(redeem, "/api/members/join/welcome", { t: tokenIn(outbox[0]) })).toMatchObject({ status: 200 });
        if (existing) expect(bea().chat_account_id).toBe(ACCOUNT);
        expect(m.mem.people).toHaveLength(1);
        expect(outbox).toHaveLength(1);
      });
      it(`$99 upgrade on its own, ${who === "a new person" ? "a club member who never signed in" : who}: Email 03 only, once`, async () => {
        await setUp();
        // The upgrade is for a club member: make them one first (their club purchase is before this change).
        if (!m.mem.purchases.length) {
          await buy([club], { id: "cs_test_earlierClub123456", payment_intent: "pi_test_earlier", amount_total: 100 });
          for (const p of m.mem.purchases) Object.assign(p, { welcome_email_status: null, welcome_email_attempts: 0, welcome_email_at: null });
          outbox.length = 0;
        }
        const { paid, session } = await buy([ic], { id: "cs_test_upgradeMatrix12345", payment_intent: "pi_test_upgrade", amount_total: 9900, client_reference_id: `icup_${bea().id}_app` });
        expect(outbox.map((mail) => [mail.to[0], mail.subject])).toEqual([["bea@example.test", "You\u2019re in the Inner Circle!"]]);
        expect(m.mem.purchases.at(-1)).toMatchObject({ product_key: "bsc-inner-circle", upgrade_email_status: "sent" });
        await comesRoundAgain(paid, session);
        expect(await post(redeem, "/api/members/join/welcome", { t: tokenIn(outbox[0]) })).toMatchObject({ status: 200 });
        if (existing) expect(bea().chat_account_id).toBe(ACCOUNT);
        expect(m.mem.people).toHaveLength(1);
        expect(outbox).toHaveLength(1);
      });
    }
    it("a Rob Booker account that already signed in: the 'sign in with your Rob Booker account' email, no one-tap link", async () => {
      await buyers["an existing chat account"]();
      m.w.longboard.add("bea@example.test");
      await buy([club], { amount_total: 100 });
      expect(outbox).toHaveLength(1);
      expect(outbox[0].html).toContain(">Sign in with your Rob Booker account</a>");
      expect(m.w.tokens).toHaveLength(0);
      expect(bea()).toMatchObject({ welcome_status: "sent", welcome_kind: "longboard" });
    });
    it("a purchase recorded before this change is never emailed, whatever arrives for it later", async () => {
      await buyers["someone welcomed for an earlier purchase"]();
      const old = payment({ id: "cs_test_earlierClub123456", payment_intent: "pi_test_earlier", amount_total: 100 });
      m.api = { ...fakeApi(), lineItems: vi.fn(async () => [club]) };
      await deliver(event("checkout.session.completed", old));
      await deliver(event("checkout.session.async_payment_succeeded", old));
      ageEverything(60 * 60 * 1000);
      process.env.CRON_SECRET = "synthetic-cron";
      await welcomeCron(new NextRequest("https://chat.robbooker.com/api/cron/member-welcomes", { headers: { authorization: "Bearer synthetic-cron" } }));
      delete process.env.CRON_SECRET;
      expect(outbox).toHaveLength(0);
      expect(m.mem.purchases[0].welcome_email_status).toBeNull();
    });
    it("a failed send to a member with a chat account is retried once by the cron, then sent once", async () => {
      await buyers["an existing chat account"]();
      resendStatus = 500;
      const { paid, session } = await buy([club], { amount_total: 100 });
      expect(outbox).toHaveLength(0);
      expect(m.mem.purchases[0]).toMatchObject({ welcome_email_status: "failed", welcome_email_attempts: 1 });
      expect(bea()).toMatchObject({ welcome_status: "failed", welcome_error: "resend_500" });
      await deliver(paid); // a replay of the event does not re-send
      expect(outbox).toHaveLength(0);
      resendStatus = 200;
      ageEverything(3 * 60 * 1000);
      process.env.CRON_SECRET = "synthetic-cron";
      const run = await welcomeCron(new NextRequest("https://chat.robbooker.com/api/cron/member-welcomes", { headers: { authorization: "Bearer synthetic-cron" } }));
      delete process.env.CRON_SECRET;
      expect(await run.json()).toMatchObject({ purchasesRetried: 1, purchasesSent: 1, retried: 0 });
      expect(outbox.map((mail) => mail.subject)).toEqual(["Welcome to the Booker Stock Club!"]);
      expect(m.mem.purchases[0]).toMatchObject({ welcome_email_status: "sent", welcome_email_attempts: 2 });
      await comesRoundAgain(paid, session);
      expect(outbox).toHaveLength(1);
    });
    it("the admin's Resend welcome still works for a member with a chat account, and is its own email", async () => {
      await buyers["an existing chat account"]();
      await buy([club], { amount_total: 100 });
      expect(await post(adminResend, "/api/admin/members/welcome", { person_id: bea().id })).toMatchObject({ status: 200, body: { welcome_status: "sent" } });
      expect(outbox).toHaveLength(2);
      expect(bea()).toMatchObject({ welcome_status: "sent", welcome_attempts: 2 });
    });
    it("access granted by an admin (no purchase) sends nothing, as before", async () => {
      const person = await m.mem.store.upsertPerson("gift@example.test", { name: "Gil Gift" });
      await m.mem.store.insertEntitlement({
        person_id: person.id, entitlement_key: "club-room", product_key: "booker-stock-club", purchase_id: null, starts_at: new Date().toISOString(), ends_at: null,
        granted_by: "admin", granted_by_user: "admin-1", note: null, revoked_at: null, revoked_by: null, revoked_by_user: null, revoked_reason: null,
      });
      // Another buyer's webhook and the cron run their sweeps: nothing for the gifted member.
      await buy([club], { amount_total: 100 });
      ageEverything(60 * 60 * 1000);
      process.env.CRON_SECRET = "synthetic-cron";
      await welcomeCron(new NextRequest("https://chat.robbooker.com/api/cron/member-welcomes", { headers: { authorization: "Bearer synthetic-cron" } }));
      delete process.env.CRON_SECRET;
      expect(outbox.map((mail) => mail.to[0])).toEqual(["bea@example.test"]);
      expect(m.mem.people.find((p) => p.email === "gift@example.test")?.welcome_status ?? null).toBeNull();
    });
  });
});

describe("the welcome link", () => {
  const welcomed = async () => {
    await deliver(event("checkout.session.completed", checkout()));
    return tokenIn(outbox[0])!;
  };
  const page = async (t: string) => {
    const element = (await WelcomePage({ searchParams: Promise.resolve({ t }) })) as { props: { initialState: string; token: string | null } };
    return element.props;
  };
  it("opening it (GET) never uses it; the button (POST) does, once", async () => {
    const t = await welcomed();
    for (let i = 0; i < 3; i++) expect(await page(t)).toMatchObject({ initialState: "ready", token: t });
    expect(m.w.tokens[0].consumed_at).toBeNull();
    const first = await post(redeem, "/api/members/join/welcome", { t });
    expect(first).toMatchObject({ status: 200, body: { ok: true, needsName: true, name: "Bea Buyer", next: "/chat?room=club" } });
    expect(first.cookie).toMatch(/^lb-chat-session=/);
    expect(bea().chat_account_id).toBeTruthy();
    expect(m.w.sessions).toHaveLength(1);
    expect(await post(redeem, "/api/members/join/welcome", { t })).toMatchObject({ status: 410, body: { error: "used" } });
    expect(await page(t)).toMatchObject({ initialState: "used" });
  });
  it("expired and unknown links get friendly pages and no session", async () => {
    const t = await welcomed();
    ageEverything(8 * DAY * 1000);
    expect(await page(t)).toMatchObject({ initialState: "expired" });
    expect(await post(redeem, "/api/members/join/welcome", { t })).toMatchObject({ status: 410, body: { error: "expired" } });
    expect(await page("A".repeat(43))).toMatchObject({ initialState: "invalid", token: null });
    expect(await page("nonsense")).toMatchObject({ initialState: "invalid" });
    expect(await post(redeem, "/api/members/join/welcome", { t: "nonsense" })).toMatchObject({ status: 404 });
    expect(m.w.sessions).toHaveLength(0);
  });
  it("a signed-in club member opening it goes to the room, leaving it unused", async () => {
    const t = await welcomed();
    m.chatUser = { ok: true, access: { member: ["gainers", "club-room", "reader"] }, user: { id: "x" } };
    await expect(page(t)).rejects.toThrow("redirect:/chat?room=club");
    expect(m.w.tokens[0].consumed_at).toBeNull();
  });
  it("Email me a new link: works from an expired or used link, only to the purchase email, 3 an hour", async () => {
    const t = await welcomed();
    ageEverything(8 * DAY * 1000);
    for (let i = 0; i < 3; i++) expect(await post(resend, "/api/members/join/welcome/resend", { t })).toMatchObject({ status: 200, body: { sent: true } });
    expect(await post(resend, "/api/members/join/welcome/resend", { t })).toMatchObject({ status: 429, body: { error: "too_many_links" } });
    expect(outbox.map((mail) => mail.to[0])).toEqual(Array(4).fill("bea@example.test"));
    expect(JSON.stringify((await post(resend, "/api/members/join/welcome/resend", { t })).body)).not.toContain("bea@");
    const fresh = tokenIn(outbox.at(-1)!)!;
    expect(await post(redeem, "/api/members/join/welcome", { t: fresh })).toMatchObject({ status: 200 });
    expect(await post(resend, "/api/members/join/welcome/resend", { t: "B".repeat(43) })).toMatchObject({ status: 404 });
  });
  it("Email me a new link still works when the P.S. opt-out read fails (the P.S. is left out)", async () => {
    const t = await welcomed();
    ageEverything(8 * DAY * 1000);
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    m.w.store.promoOptedOut = async () => {
      throw new Error("promo_read: down");
    };
    expect(await post(resend, "/api/members/join/welcome/resend", { t })).toMatchObject({ status: 200, body: { sent: true } });
    expect(outbox.at(-1)!.text).not.toContain("P.S.");
    error.mockRestore();
  });
  it("Email me a new link sends the version the person bought (club, or Inner Circle)", async () => {
    const t = await welcomed();
    ageEverything(8 * DAY * 1000);
    expect(await post(resend, "/api/members/join/welcome/resend", { t })).toMatchObject({ status: 200 });
    expect(outbox.at(-1)).toMatchObject({ subject: "Welcome to the Booker Stock Club!", from: "Rob Booker <club@example.test>" });
    m.mem = memoryMemberStore();
    m.w = memoryWelcomeStore(m.mem);
    outbox = [];
    m.api = { ...fakeApi(), lineItems: vi.fn(async () => [{ priceId: "price_club_monthly", productId: "prod_club", amount: 100 }, { priceId: "price_1UnuYfHlkIPey37seHhHzE46", productId: "prod_test_ic", amount: 9900 }]) };
    await deliver(event("checkout.session.completed", checkout({ mode: "payment", subscription: null, payment_intent: "pi_test_bea", amount_total: 10000 })));
    const icToken = tokenIn(outbox[0])!;
    ageEverything(8 * DAY * 1000);
    expect(await post(resend, "/api/members/join/welcome/resend", { t: icToken })).toMatchObject({ status: 200 });
    expect(outbox.map((mail) => mail.subject)).toEqual(Array(2).fill("Welcome to the Booker Stock Club Inner Circle!"));
  });
});

describe("the promotional opt-out (Liz, 12-18)", () => {
  const unsubscribe = async (url: string, init: RequestInit = {}) => {
    const response = await unsubscribePost(new NextRequest(url, { method: "POST", ...init } as never));
    return { status: response.status, location: response.headers.get("location"), body: response.headers.get("content-type")?.includes("json") ? await response.json() : null };
  };
  const member = async () => {
    await deliver(event("checkout.session.completed", checkout()));
    return bea();
  };
  it("one-click (RFC 8058) records it; the next welcome has no P.S.; transactional emails still go", async () => {
    const person = await member();
    const oneClick = outbox[0].headers!["List-Unsubscribe"].slice(1, -1);
    expect(oneClick.startsWith("https://chat.robbooker.com/api/members/unsubscribe?t=")).toBe(true);
    // The link names nobody: no email address in it. (Its token is random letters and numbers,
    // which can spell "bea" by chance, so the check is for the address itself.)
    expect(decodeURIComponent(oneClick).toLowerCase()).not.toContain("example.test");
    expect(decodeURIComponent(oneClick)).not.toContain("@");
    expect(await unsubscribe(oneClick, { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" })).toMatchObject({ status: 200, body: { ok: true } });
    expect(person.promo_opted_out_at).toBeTruthy();
    expect(await unsubscribe(oneClick, { headers: { "content-type": "application/x-www-form-urlencoded" }, body: "List-Unsubscribe=One-Click" })).toMatchObject({ status: 200, body: { ok: true } });
    // "Email me a new link": still sent (it is transactional), now without the P.S.
    const t = tokenIn(outbox[0])!;
    ageEverything(8 * DAY * 1000);
    expect(await post(resend, "/api/members/join/welcome/resend", { t })).toMatchObject({ status: 200, body: { sent: true } });
    expect(outbox.at(-1)!.text).not.toContain("P.S.");
    expect(outbox.at(-1)!.headers).toBeUndefined();
  });
  it("the page's button (JSON) and its no-script form (redirect back); GET only redirects to the page; bad links are refused", async () => {
    const person = await member();
    const token = promoUnsubscribeToken(person.id)!;
    expect(await unsubscribe("https://chat.robbooker.com/api/members/unsubscribe", { headers: { "content-type": "application/json" }, body: JSON.stringify({ t: token }) })).toMatchObject({ status: 200, body: { ok: true } });
    expect(await unsubscribe("https://chat.robbooker.com/api/members/unsubscribe", { headers: { "content-type": "application/x-www-form-urlencoded" }, body: `t=${encodeURIComponent(token)}&from=page` })).toMatchObject({ status: 303, location: "https://chat.robbooker.com/members/unsubscribe?done=1" });
    expect(await unsubscribe("https://chat.robbooker.com/api/members/unsubscribe", { headers: { "content-type": "application/json" }, body: JSON.stringify({ t: `${person.id}.${"A".repeat(43)}` }) })).toMatchObject({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(await unsubscribe("https://chat.robbooker.com/api/members/unsubscribe?t=00000000-0000-4000-8000-000000000000.x")).toMatchObject({ status: 400 });
    const unknown = promoUnsubscribeToken("00000000-0000-4000-8000-000000000000")!;
    expect(await unsubscribe(`https://chat.robbooker.com/api/members/unsubscribe?t=${unknown}`)).toMatchObject({ status: 400, body: { ok: false, error: "invalid_link" } });
    const opened = await unsubscribeGet(new NextRequest(`https://chat.robbooker.com/api/members/unsubscribe?t=${token}`));
    expect(opened.status).toBe(303);
    expect(opened.headers.get("location")).toBe(`https://chat.robbooker.com/members/unsubscribe?t=${encodeURIComponent(token)}`);
  });
});

describe("the club door's return to the upgrade page (?next=)", () => {
  const render = async (params: Record<string, string>) => JoinClubPage({ searchParams: Promise.resolve(params) });
  it("a signed-in club member goes back to the upgrade page; anything else the club room", async () => {
    m.chatUser = { ok: true, access: { member: ["gainers", "club-room", "reader"] }, user: { id: "x" } };
    await expect(render({ next: "/chat/upgrade?src=email" })).rejects.toThrow("redirect:/chat/upgrade?src=email");
    await expect(render({ next: "/chat/upgrade?src=app" })).rejects.toThrow("redirect:/chat/upgrade?src=app");
    for (const bad of ["https://evil.example/", "//evil.example/chat/upgrade?src=email", "/admin", "/chat/upgrade?src=email&x=1"]) {
      await expect(render({ next: bad })).rejects.toThrow("redirect:/chat?room=club");
    }
    await expect(render({})).rejects.toThrow("redirect:/chat?room=club");
  });
  it("a signed-out visitor's sign-in form carries only the allow-listed page", async () => {
    const element = (await render({ next: "/chat/upgrade?src=email" })) as { props: { next: string | null } };
    expect(element.props.next).toBe("/chat/upgrade?src=email");
    for (const bad of ["https://evil.example/", "javascript:alert(1)", "/chat?room=admin"]) {
      expect(((await render({ next: bad })) as { props: { next: string | null } }).props.next).toBeNull();
    }
  });
});

describe("the thank-you page (checkout session)", () => {
  const purchased = async () => {
    await deliver(event("checkout.session.completed", checkout()));
    // The memory store stamps rows on a fixed past clock; this purchase is from just now.
    for (const p of m.mem.purchases) p.created_at = new Date().toISOString();
  };
  it("offers one tap, and signs in with nothing typed, once per session", async () => {
    await purchased();
    const ask = await status(new NextRequest(`https://chat.robbooker.com/api/members/join/status?session_id=${SESSION}`));
    expect(await ask.json()).toEqual({ status: "ready", email: "bea@example.test", oneTap: true });
    const issued = await post(checkoutSession, "/api/members/join/session", { session_id: SESSION });
    expect(issued).toMatchObject({ status: 200, body: { token: expect.stringMatching(/^[A-Za-z0-9_-]{43}$/) } });
    expect(m.w.tokens.find((t) => t.token_hash === welcomeTokenHash(issued.body.token))).toMatchObject({ purpose: "checkout", checkout_session_id: SESSION });
    expect(await post(redeem, "/api/members/join/welcome", { t: issued.body.token })).toMatchObject({ status: 200, body: { needsName: true } });
    // Used: the same session can't sign in again (another browser, or after signing out).
    expect(await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).toMatchObject({ status: 409, body: { error: "linked" } });
    bea().chat_account_id = null;
    expect(await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).toMatchObject({ status: 410, body: { error: "session_used" } });
    const after = await status(new NextRequest(`https://chat.robbooker.com/api/members/join/status?session_id=${SESSION}`));
    expect((await after.json()).oneTap).toBe(false);
  });
  it("a token made from the session can't be used once another one was", async () => {
    await purchased();
    const a = (await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).body.token;
    const b = (await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).body.token;
    expect((await post(redeem, "/api/members/join/welcome", { t: a })).status).toBe(200);
    expect(await post(redeem, "/api/members/join/welcome", { t: b })).toMatchObject({ status: 410, body: { error: "session_used" } });
  });
  it("only within 2 hours of the purchase", async () => {
    await purchased();
    ageEverything(2 * 60 * 60 * 1000 + 60_000);
    expect(await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).toMatchObject({ status: 410, body: { error: "too_old" } });
    const ask = await status(new NextRequest(`https://chat.robbooker.com/api/members/join/status?session_id=${SESSION}`));
    expect((await ask.json()).oneTap).toBe(false);
  });
  it("before the purchase is recorded: pending; a bad id: refused; at most 5 presses an hour", async () => {
    expect(await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).toMatchObject({ status: 404, body: { error: "pending" } });
    expect(await post(checkoutSession, "/api/members/join/session", { session_id: "{CHECKOUT_SESSION_ID}" })).toMatchObject({ status: 400 });
    await purchased();
    for (let i = 0; i < 5; i++) expect((await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).status).toBe(200);
    expect(await post(checkoutSession, "/api/members/join/session", { session_id: SESSION })).toMatchObject({ status: 429, body: { error: "too_many_tries" } });
  });
});

describe("admin resend", () => {
  it("sends a new welcome and records it; admins only", async () => {
    resendStatus = 500;
    await deliver(event("checkout.session.completed", checkout()));
    resendStatus = 200;
    expect(await post(adminResend, "/api/admin/members/welcome", { person_id: bea().id })).toMatchObject({ status: 200, body: { welcome_status: "sent" } });
    expect(bea()).toMatchObject({ welcome_status: "sent", welcome_attempts: 2 });
    expect(outbox).toHaveLength(1);
    expect(await post(adminResend, "/api/admin/members/welcome", { person_id: "33333333-3333-4333-8333-333333333333" })).toMatchObject({ status: 404 });
    m.admin = { ok: false, status: 403, error: "forbidden" };
    expect(await post(adminResend, "/api/admin/members/welcome", { person_id: bea().id })).toMatchObject({ status: 403 });
  });
});

describe("the welcome cron's queued re-sends", () => {
  const run = async (auth = "Bearer synthetic-cron") => {
    const response = await welcomeCron(new NextRequest("https://chat.robbooker.com/api/cron/member-welcomes", { headers: { authorization: auth } }));
    return { status: response.status, body: await response.json() };
  };
  it("sends a queued person's welcome once (also when they have signed in), reports it, and sends nothing on the next run", async () => {
    process.env.CRON_SECRET = "synthetic-cron";
    await deliver(event("checkout.session.completed", checkout()));
    expect(outbox).toHaveLength(1);
    expect(await run("Bearer wrong")).toMatchObject({ status: 401 });
    expect(await run()).toMatchObject({ status: 200, body: { retried: 0, sent: 0, resendsClaimed: 0, resendsSent: 0 } });
    Object.assign(bea(), { chat_account_id: "11111111-1111-4111-8111-111111111111", welcome_status: "failed", welcome_error: "resend_requested" });
    expect(await run()).toMatchObject({ status: 200, body: { retried: 0, sent: 0, resendsClaimed: 1, resendsSent: 1 } });
    expect(outbox).toHaveLength(2);
    expect(outbox[1].to).toEqual(["bea@example.test"]);
    expect(outbox[1].subject).toBe(outbox[0].subject);
    expect(outbox[1].text).toMatch(/\/join\/club\/welcome\?t=[A-Za-z0-9_-]{43}/);
    expect(bea()).toMatchObject({ welcome_status: "sent", welcome_error: null });
    expect(await run()).toMatchObject({ status: 200, body: { resendsClaimed: 0, resendsSent: 0 } });
    expect(outbox).toHaveLength(2);
    delete process.env.CRON_SECRET;
  });
});
