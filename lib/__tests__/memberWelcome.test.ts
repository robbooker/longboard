import { beforeEach, describe, expect, it, vi } from "vitest";
import { memoryMemberStore } from "./memberMemoryStore";
import { memoryWelcomeStore } from "./memberWelcomeMemoryStore";
import {
  CHECKOUT_TOKEN_TTL_MS,
  WELCOME_TTL_MS,
  checkoutSignIn,
  deliverWelcome,
  deliverPurchaseWelcome,
  retryPurchaseWelcomes,
  sweepDuePurchaseWelcomes,
  welcomeAfterWebhook,
  purchaseWelcomeKey,
  issueWelcomeToken,
  newWelcomeToken,
  retryWelcomes,
  resendQueuedWelcomes,
  supabaseWelcomeStore,
  WELCOME_RESEND_REQUESTED,
  suggestedName,
  validWelcomeToken,
  welcomeEmail,
  welcomeVersionFor,
  RISK_DISCLOSURE,
  WELCOME_PS_ON,
  upgradeEmail,
  deliverUpgradeEmail,
  retryUpgradeEmails,
  welcomeTokenHash,
  welcomeTokenState,
  welcomePs,
  promoUnsubscribeLinks,
  type Mail,
  PAID_ONCE,
  PAID_YEARLY,
  billingOf,
} from "@/lib/members/welcome";
import { promoUnsubscribeToken, unsubscribeFromPromos, verifyPromoUnsubscribeToken } from "@/lib/members/promoUnsubscribe";

// #390: the welcome email's tokens, sends and retries, on memory.
let clock = new Date("2026-11-08T15:00:00Z");
const later = (ms: number) => (clock = new Date(clock.getTime() + ms));
let mem: ReturnType<typeof memoryMemberStore>;
let w: ReturnType<typeof memoryWelcomeStore>;
let outbox: Mail[];
let failSend: string | null;
const mailer = vi.fn(async (mail: Mail) => {
  if (failSend) return { ok: false, error: failSend };
  outbox.push(mail);
  return { ok: true };
});
const UNSUB_SECRET = "synthetic_unsubscribe_secret_never_real";
const deps = () => ({ mailer, now: () => clock, unsubscribeSecret: UNSUB_SECRET });

/** A buyer with the club's entitlements, bought `ago` ms before the clock. */
async function buyer(email = "bea@example.test", ago = 60_000, sessionId = "cs_test_welcome1234567") {
  const person = await mem.store.upsertPerson(email, { name: "Bea Buyer" });
  const purchase = await mem.store.insertPurchase({
    person_id: person.id, product_key: "booker-stock-club", kind: "one_time", status: "paid", stripe_customer_id: null,
    stripe_checkout_session_id: sessionId, stripe_subscription_id: null, stripe_payment_intent_id: null, stripe_invoice_id: null,
    stripe_price_id: null, stripe_product_id: null, amount: 100, currency: "usd", livemode: false, current_period_start: null,
    current_period_end: null, cancel_at_period_end: false, canceled: false, canceled_at: null, refunded: false, refunded_amount: 0,
    last_event_at: null, event_ids: [], welcome_email_status: "due",
  });
  mem.purchases.find((p) => p.id === purchase.id)!.created_at = new Date(clock.getTime() - ago).toISOString();
  await mem.store.insertEntitlement({
    person_id: person.id, entitlement_key: "gainers", product_key: "booker-stock-club", purchase_id: purchase.id,
    starts_at: new Date(clock.getTime() - ago).toISOString(), ends_at: null, granted_by: "stripe", granted_by_user: null, note: null,
    revoked_at: null, revoked_by: null, revoked_by_user: null, revoked_reason: null,
  });
  return mem.people.find((p) => p.id === person.id)!;
}
const linkToken = (mail: Mail) => mail.text.match(/\/join\/club\/welcome\?t=([A-Za-z0-9_-]{43})/)?.[1];

beforeEach(() => {
  clock = new Date("2026-11-08T15:00:00Z");
  mem = memoryMemberStore();
  w = memoryWelcomeStore(mem, { now: () => clock });
  outbox = [];
  failSend = null;
  mailer.mockClear();
  process.env.MEMBERS_CHAT_URL = "https://chat.robbooker.com";
});

describe("welcome tokens", () => {
  it("are 32 random bytes, stored only as a sha256 hash", async () => {
    const seen = new Set<string>();
    for (let i = 0; i < 50; i++) {
      const t = newWelcomeToken();
      expect(validWelcomeToken(t)).toBe(true);
      expect(Buffer.from(t, "base64url")).toHaveLength(32);
      seen.add(t);
    }
    expect(seen.size).toBe(50);
    const person = await buyer();
    const token = await issueWelcomeToken(w.store, person, "email", null, clock);
    expect(w.tokens).toHaveLength(1);
    expect(w.tokens[0]).toMatchObject({ person_id: person.id, email: "bea@example.test", purpose: "email", token_hash: welcomeTokenHash(token) });
    expect(JSON.stringify(w.tokens)).not.toContain(token);
    expect(welcomeTokenHash(token)).toMatch(/^[0-9a-f]{64}$/);
    for (const bad of [null, 42, "", "short", `${token}x`, token.slice(1) + "!"]) expect(validWelcomeToken(bad)).toBe(false);
  });
  it("last 7 days from email, 15 minutes from checkout", async () => {
    const person = await buyer();
    const email = await issueWelcomeToken(w.store, person, "email", null, clock);
    const checkout = await issueWelcomeToken(w.store, person, "checkout", "cs_test_welcome1234567", clock);
    expect(Date.parse(w.tokens[0].expires_at) - clock.getTime()).toBe(WELCOME_TTL_MS);
    expect(Date.parse(w.tokens[1].expires_at) - clock.getTime()).toBe(CHECKOUT_TOKEN_TTL_MS);
    expect((await welcomeTokenState(w.store, email, clock)).state).toBe("ready");
    later(16 * 60 * 1000);
    expect((await welcomeTokenState(w.store, checkout, clock)).state).toBe("expired");
    later(WELCOME_TTL_MS);
    expect((await welcomeTokenState(w.store, email, clock)).state).toBe("expired");
    expect(await w.store.redeem(welcomeTokenHash(email), "a".repeat(64), clock)).toEqual({ status: "expired" });
    expect((await welcomeTokenState(w.store, newWelcomeToken(), clock)).state).toBe("invalid");
  });
  it("work once; checking one never uses it", async () => {
    const person = await buyer();
    const token = await issueWelcomeToken(w.store, person, "email", null, clock);
    for (let i = 0; i < 3; i++) expect((await welcomeTokenState(w.store, token, clock)).state).toBe("ready");
    expect(await w.store.redeem(welcomeTokenHash(token), "a".repeat(64), clock)).toMatchObject({ status: "ok", member: false, name: "Bea Buyer" });
    expect(mem.people[0].chat_account_id).toBeTruthy();
    expect(await w.store.redeem(welcomeTokenHash(token), "b".repeat(64), clock)).toEqual({ status: "used" });
    expect((await welcomeTokenState(w.store, token, clock)).state).toBe("used");
    expect(w.sessions).toHaveLength(1);
  });
  it("the chat name is filled in from Stripe when it is a valid chat name", () => {
    expect(suggestedName("Bea Buyer")).toBe("Bea Buyer");
    expect(suggestedName("  Bea   Buyer ")).toBe("Bea Buyer");
    expect(suggestedName(null)).toBe("");
    expect(suggestedName("x")).toBe("");
  });
});

describe("the welcome email (Liz's copy, 12-18)", () => {
  const LINK = "https://chat.robbooker.com/join/club/welcome?t=abc";
  const clubList = [
    "- The #1 Stock of the Day. My top stock to watch before the market opens, every trading day.",
    "- The #1 Short of the Day. For those of you interested in short selling.",
    "- Real-Time Alerts. Delivered to your devices through the Booker App.",
    "- Monday Morning Live Webinars. Join me every Monday at 8 AM Eastern before the market opens.",
    "- Complete Training Library. Learn my trading system, including entries, exits, risk management and trade selection. Available January 1.",
    "- My Trading Indicator. Install and use the same indicator I use to plan my trades. Available now in the Booker App.",
    "- The $5,000 Project. Follow along as I trade $5,000 of my own money. The wins, the losses, the mistakes. All of it. We get started January 10.",
    "- January 30–31 Online Trading Workshop. I’ll spend two days teaching you my trading systems and giving you a first look at some new ones I’m working on. If you can’t make it, you’ll get the recording. More details coming January 10.",
  ].join("\n");
  // Liz's final Inner Circle list (12-18, copy/liz-email02-1218.md): six items, no brokerage item.
  const icList = [
    "- Monthly Trading Masterclasses. Each month, I’ll take you deeper into my trading strategies, beginning with our January 30–31 online workshop. More details coming January 10.",
    "- Monthly Members-Only Q&A. Bring your trading questions and let’s talk through them together. Our first session is Saturday, January 16, at 10 AM Eastern. You’ll receive the join link one week before the session.",
    "- Big Trades Monthly Newsletter. Follow my research into stocks I believe have the potential for significant moves. The first issue arrives January 1.",
    "- Two-Day Live Trading Conference. Join me in person on December 4–5, 2027, for an entire weekend dedicated to becoming a better trader. More details coming in April.",
    "- Live Conference Streaming. If you can’t make it in person, you can attend the entire conference online.",
    "- Full Conference Recordings. Revisit every session and learn at your own pace.",
  ].join("\n");
  // Liz's final footer (12-18), the same on all three emails; the risk disclosure is the very last line.
  const footer = (link: string, seven = true) => [
    "---",
    ...(seven ? ["Your personal sign-in link is valid for seven days and can be used once. You can request a new link if needed."] : []),
    `If the button doesn’t work, copy this address into your browser: ${link}`,
    "Need help? Contact support@robbooker.com.",
    "If you did not make this purchase, you can disregard this email.",
    RISK_DISCLOSURE,
  ];

  it("Email 01 (club only): Liz's words, in order, from Rob", () => {
    const mail = welcomeEmail("club", LINK, "Bea Buyer");
    expect(mail).toMatchObject({ subject: "Welcome to the Booker Stock Club!", fromName: "Rob Booker", tag: "club-welcome" });
    expect(mail.text).toBe(
      [
        "Hi Bea,",
        "I’m really happy to have you in the Booker Stock Club!",
        "I’ve got some pretty cool stuff waiting for you inside.",
        "Here’s your personal link to get in. No password needed.",
        `Enter the Booker Stock Club: ${LINK}`,
        "Where to get started",
        "I’d start in the Booker Stock Club room inside the Booker App. That’s where I’ll be sharing the stocks I’m watching every trading morning.",
        `Here’s what’s included in your membership:\n${clubList}`,
        "And all of that for a dollar.",
        "One time. Period.",
        "No monthly fees. No annual renewal.",
        "I’m looking forward to spending some time with you!",
        "I love the heck out of you,\nRob",
        ...footer(LINK),
      ].join("\n\n"),
    );
    expect(mail.text).not.toContain("Inner Circle");
    expect(mail.text).not.toMatch(/[—']/);
    expect(mail.text.endsWith(RISK_DISCLOSURE)).toBe(true);
    // Hidden preheader first in the body (Liz's club-only preview line), padded so the inbox preview stops there.
    expect(mail.html).toMatch(/^<!doctype html><html><body[^>]*>\n<span style="display:none !important;[^"]*">Your membership is ready\. Here&rsquo;s where to get started\.&zwnj;&nbsp;/);
    expect(mail.html).toContain("I&rsquo;m really happy to have you in the <strong>Booker Stock Club!</strong>");
    expect(mail.html).toContain("<strong>Where to get started</strong>");
    expect(mail.html).toContain("<strong>Here&rsquo;s what&rsquo;s included in your membership:</strong>");
    expect(mail.html).toContain("<li style=\"margin:0 0 12px\"><strong>The #1 Stock of the Day.</strong> My top stock to watch before the market opens, every trading day.</li>");
    expect(mail.html).toContain("I love the heck out of you,<br>Rob</p>");
    expect(mail.html).toContain("<em>Your personal sign-in link is valid for seven days and can be used once. You can request a new link if needed.</em>");
    expect(mail.html).toContain('Need help? Contact <a href="mailto:support@robbooker.com" style="color:#53605a">support@robbooker.com</a>.');
    expect(mail.html).toContain("If you did not make this purchase, you can disregard this email.");
    // The risk disclosure: small italic, the last line of the footer.
    expect(mail.html).toMatch(/<em style="font-size:12px">Trading involves substantial risk[^<]*<\/em>\n<\/td><\/tr><\/table>/);
    expect(mail.html.indexOf("Trading involves substantial risk")).toBeGreaterThan(mail.html.indexOf("If you did not make this purchase"));
    // The same cream card and orange button.
    expect(mail.html).toContain("background:#fffaf3;border:1px solid #dbc4b4");
    expect(mail.html).toContain(`<a href="${LINK}" style="display:inline-block;background:#9b2c26;color:#ffffff;`);
    expect(mail.html).toContain(">Enter the Booker Stock Club &rarr;</a>");
    expect(mail.html).toContain("January 30&ndash;31 Online Trading Workshop.");
    expect(mail.html.match(/<a /g)).toHaveLength(3); // the button, the copy-this-address fallback, support
    expect(mail.html).not.toMatch(/[’→–]/); // entities only in the HTML
  });

  it("Email 02 (club + Inner Circle): Liz's final copy, both lists and its own subject", () => {
    const mail = welcomeEmail("club", LINK, "Bea Buyer", "inner-circle");
    expect(mail).toMatchObject({ subject: "Welcome to the Booker Stock Club Inner Circle!", fromName: "Rob Booker", tag: "inner-circle-welcome" });
    expect(mail.text).toBe(
      [
        "Hi Bea,",
        "I’m really happy to have you in the Booker Stock Club Inner Circle!",
        "We’ve got a lot to look forward to together.",
        "Here’s your personal link to get in. No password needed.",
        `Enter the Booker Stock Club: ${LINK}`,
        "Where to get started",
        "I’d start in the Booker Stock Club room inside the Booker App. That’s where I’ll be sharing the stocks I’m watching every trading morning.",
        "You can also use Integrated Brokerage Trading to connect your TradeZero account directly to the Booker App.",
        `Your Inner Circle membership\n${icList}`,
        `And here’s everything included in your Booker Stock Club membership:\n${clubList}`,
        "Your Booker Stock Club membership and Inner Circle upgrade are both one-time payments.",
        "No monthly fees. No annual renewal.",
        "We’re going to have a lot of fun together.",
        "I love the heck out of you,\nRob",
        ...footer(LINK),
      ].join("\n\n"),
    );
    expect(mail.text).not.toContain("for a dollar");
    expect(mail.html).toContain("I&rsquo;m really happy to have you in the <strong>Booker Stock Club Inner Circle!</strong>");
    expect(mail.html).toContain("<strong>Your Inner Circle membership</strong>");
    expect(mail.html.indexOf("Monthly Trading Masterclasses")).toBeLessThan(mail.html.indexOf("The #1 Stock of the Day"));
    expect(mail.html).toContain(">Booker Stock Club</p>");
    expect(mail.html).toContain(">Inner Circle</p>");
    expect(mail.html).toContain("<strong>Monthly Members-Only Q&amp;A.</strong>");
    expect(mail.html).toContain("December 4&ndash;5, 2027");
    expect(mail.html).toMatch(/">We&rsquo;ve got some pretty cool things planned for 2027\.&zwnj;&nbsp;/);
  });

  it("a Rob Booker account (both versions): sign in as always, no one-tap line, no seven-day note", () => {
    const signIn = "https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub";
    for (const version of ["club", "inner-circle"] as const) {
      const mail = welcomeEmail("longboard", signIn, null, version);
      expect(mail.tag).toBe(`${version}-welcome-longboard`);
      expect(mail.fromName).toBe("Rob Booker");
      expect(mail.text.startsWith("Hi there,\n\n")).toBe(true);
      expect(mail.text).toContain("Click below and sign in with your Rob Booker account as you always do, using this email address.");
      expect(mail.text).toContain(`Sign in with your Rob Booker account: ${signIn}`);
      expect(mail.html).toContain(">Sign in with your Rob Booker account</a>");
      expect(mail.text).not.toContain("No password needed");
      expect(mail.text).not.toContain("seven days");
      expect(mail.html).not.toContain("seven days");
      expect(mail.text).toContain("I love the heck out of you,\nRob");
      expect(mail.text).toContain(footer(signIn, false).join("\n\n"));
    }
  });

  it("Email 01's P.S.: after the sign-off, before the footer, a text link (not a button) to the upgrade page, then the opt-out line", () => {
    const PERSON = "3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c";
    const promoUnsubscribe = promoUnsubscribeLinks(PERSON, "s3cret")!;
    const token = promoUnsubscribeToken(PERSON, "s3cret")!;
    expect(promoUnsubscribe).toEqual({ url: `https://chat.robbooker.com/members/unsubscribe?t=${token}`, oneClickUrl: `https://chat.robbooker.com/api/members/unsubscribe?t=${token}` });
    const mail = welcomeEmail("club", LINK, "Bea Buyer", "club", { ps: true, promoUnsubscribe, now: new Date("2026-12-30T12:00:00Z") });
    const ps = [
      "P.S. With the Inner Circle, you can join my monthly masterclasses and Q&A sessions, and attend our two-day trading conference.",
      "It\u2019s $99. One time.",
      "Upgrade to the Inner Circle: https://chat.robbooker.com/chat/upgrade?src=email",
      `Don\u2019t want offers like this? Unsubscribe from promotional emails: ${promoUnsubscribe.url}`,
    ].join("\n\n");
    // No email address in the opt-out links, only the signed member id.
    expect(promoUnsubscribe.url).not.toContain("@");
    expect(mail.html).toContain(`Don&rsquo;t want offers like this? <a href="${promoUnsubscribe.url}" style="color:#53605a">Unsubscribe from promotional emails</a>.</p>`);
    expect(mail.html.indexOf("Unsubscribe from promotional emails")).toBeGreaterThan(mail.html.indexOf("Upgrade to the Inner Circle"));
    expect(mail.html.indexOf("Unsubscribe from promotional emails")).toBeLessThan(mail.html.lastIndexOf("<hr"));
    // RFC 8058 one-click, opting out of promotions only.
    expect(mail.headers).toEqual({ "List-Unsubscribe": `<${promoUnsubscribe.oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" });
    // The fallback access link stays in the footer.
    expect(mail.text).toContain(`If the button doesn\u2019t work, copy this address into your browser: ${LINK}`);
    expect(mail.text).toContain(`I love the heck out of you,\nRob\n\n${ps}\n\n---\n\n`);
    expect(mail.html).toContain('<a href="https://chat.robbooker.com/chat/upgrade?src=email" style="color:#9b2c26"><strong>Upgrade to the Inner Circle &rarr;</strong></a>');
    expect(mail.html).toContain("masterclasses and Q&amp;A sessions");
    expect(mail.text).not.toContain("trade directly from alerts");
    expect(mail.html.match(/background:#9b2c26;color:#ffffff/g)).toHaveLength(1); // still one burgundy button
    expect(mail.html.indexOf("Upgrade to the Inner Circle")).toBeGreaterThan(mail.html.indexOf("I love the heck out of you"));
    expect(mail.html.indexOf("Upgrade to the Inner Circle")).toBeLessThan(mail.html.lastIndexOf("<hr"));
    // Not asked for, never on Email 02, and never without its opt-out link.
    for (const other of [
      welcomeEmail("club", LINK, "Bea Buyer"),
      welcomeEmail("club", LINK, "Bea Buyer", "inner-circle", { ps: true, promoUnsubscribe }),
      welcomeEmail("club", LINK, "Bea Buyer", "club", { ps: true }),
      welcomeEmail("club", LINK, "Bea Buyer", "club", { ps: true, promoUnsubscribe: null }),
    ]) {
      expect(other.text).not.toContain("P.S.");
      expect(other.text).not.toContain("Unsubscribe from promotional emails");
      expect(other.headers).toBeUndefined();
    }
  });

  it("Email 03 (the upgrade): Liz's final words (12-18), her subject and preview, the shared footer", () => {
    const mail = upgradeEmail("club", LINK, "Bea Buyer");
    expect(mail).toMatchObject({ subject: "You\u2019re in the Inner Circle!", fromName: "Rob Booker", tag: "inner-circle-upgrade" });
    expect(mail.text).toBe(
      [
        "Hi Bea,",
        "I\u2019m really happy you\u2019ve decided to join me in the Inner Circle!",
        "We\u2019ve got some pretty cool things planned for 2027.",
        "Here\u2019s your personal link to get back into the Booker App. No password needed.",
        `Enter the Booker Stock Club: ${LINK}`,
        `Your Inner Circle membership\n${icList}`, // the same list as Email 02
        "If you haven\u2019t connected your TradeZero account yet, you can do that through the Trading Desk inside the Booker App.",
        "And, of course, you still have everything that comes with your Booker Stock Club membership.",
        "Your Inner Circle upgrade is a one-time payment.",
        "No monthly fees. No annual renewal.",
        "We\u2019re going to have a lot of fun together.",
        "I love the heck out of you,\nRob",
        ...footer(LINK),
      ].join("\n\n"),
    );
    expect(mail.html).toMatch(/">Here are a few dates to put on your calendar\.&zwnj;&nbsp;/);
    expect(mail.html).toContain(">Enter the Booker Stock Club &rarr;</a>");
    expect(mail.html).toContain("I&rsquo;m really happy you&rsquo;ve decided to join me in the <strong>Inner Circle!</strong>");
    expect(mail.html).toContain("<strong>Your Inner Circle membership</strong>");
    expect(mail.html).toContain(">Inner Circle</p>");
    expect(mail.text).not.toContain("P.S.");
    const lb = upgradeEmail("longboard", "https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub", null);
    expect(lb.tag).toBe("inner-circle-upgrade-longboard");
    expect(lb.text.startsWith("Hi there,\n\n")).toBe(true);
    expect(lb.text).toContain("Click below and sign in with your Rob Booker account as you always do, using this email address.");
    expect(lb.html).toContain(">Sign in with your Rob Booker account</a>");
    expect(lb.text).not.toContain("seven days");
  });

  it("falls back to \"Hi there,\" and escapes the buyer's name", () => {
    expect(welcomeEmail("club", LINK, null).text.startsWith("Hi there,\n\n")).toBe(true);
    expect(welcomeEmail("club", LINK, "   ").text.startsWith("Hi there,\n\n")).toBe(true);
    expect(welcomeEmail("club", "https://x.test/", "<b>Bea</b>").html).not.toContain("<b>Bea");
  });

});

describe("the emails to someone who pays every year (from January 1, 2027)", () => {
  const once = /for a dollar|one-time|One time|No annual renewal|No monthly fees|\$1\b/;
  const link = "https://chat.example.test/join/club/welcome?t=x";
  const january = new Date("2027-01-04T12:00:00Z");
  const ps = { ps: true, promoUnsubscribe: promoUnsubscribeLinks("3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c", "secret") };
  /** The section under Rob's letter (Liz, 12-30), without its rules and blank lines. */
  const details = (text: string) => text.split("\nMembership details\n")[1]?.split("---")[0].split("\n").filter(Boolean);
  it("say the price and how to cancel in their own section under the letter, and nothing about paying once", () => {
    const club = welcomeEmail("club", link, "Sam", "club", { ...ps, billing: PAID_YEARLY, now: january });
    const inner = welcomeEmail("club", link, "Sam", "inner-circle", { billing: PAID_YEARLY });
    const upgrade = upgradeEmail("club", link, "Sam", PAID_YEARLY);
    const stop = "To cancel your renewal, email support@robbooker.com.";
    expect(details(club.text)).toEqual(["Booker Stock Club: $99/year", `Your membership renews automatically each year unless canceled. ${stop}`]);
    expect(details(inner.text)).toEqual(["Booker Stock Club: $99/year", "Inner Circle upgrade: $299/year", "Total annual membership: $398/year", `Your membership renews automatically each year unless canceled. ${stop}`]);
    expect(details(upgrade.text)).toEqual(["Inner Circle upgrade: $299/year", `Your Inner Circle membership renews automatically each year unless canceled. ${stop}`]);
    for (const mail of [club, inner, upgrade]) {
      for (const body of [mail.text, mail.html]) {
        expect(body).not.toMatch(once);
        // After Rob's name and any P.S., before the footer.
        const at = body.indexOf("Membership details");
        expect(at).toBeGreaterThan(body.lastIndexOf("I love the heck out of you,"));
        expect(at).toBeGreaterThan(body.indexOf("Unsubscribe from promotional emails"));
        expect(at).toBeLessThan(body.indexOf("If the button doesn"));
        // Rob's own words name no price of what they bought.
        expect(body.slice(0, at)).not.toMatch(/\$99|\$398|renews/);
      }
    }
  });
  it("someone who has the club for good and pays for the Inner Circle every year sees exactly that", () => {
    const mixed = { club: "one_time", innerCircle: "yearly" } as const;
    const mail = welcomeEmail("club", link, "Sam", "inner-circle", { billing: mixed });
    expect(details(mail.text)).toEqual(["Booker Stock Club: one-time payment", "Inner Circle upgrade: $299/year", "Your Inner Circle membership renews automatically each year unless canceled. To cancel your renewal, email support@robbooker.com."]);
    expect(mail.text).not.toMatch(/both one-time|No annual renewal|\$99\b|\$398/);
  });
  it("someone who paid once for everything has no such section: their letter is as it was", () => {
    for (const mail of [welcomeEmail("club", link, "Sam", "club", { ...ps, now: january }), welcomeEmail("club", link, "Sam", "inner-circle"), upgradeEmail("club", link, "Sam")]) {
      expect(mail.text + mail.html).not.toMatch(/Membership details|\/year|unless canceled/);
      expect(mail.text).toMatch(/No monthly fees\. No annual renewal\./);
    }
  });
  it("reads how each is paid from the purchases: paid once anywhere counts as for good, and a purchase's own email goes by that purchase", () => {
    const row = (id: string, product_key: string, kind: string, parent_purchase_id: string | null = null) => ({ id, product_key, kind, parent_purchase_id, status: kind === "one_time" ? "paid" : "active", created_at: "2027-01-05T00:00:00Z", current_period_end: null, refunded: false, cancel_at_period_end: false }) as Parameters<typeof billingOf>[0][number];
    const club = "booker-stock-club", ic = "bsc-inner-circle";
    const upgraded = [row("a", club, "one_time"), row("b", ic, "subscription")];
    const both = [row("c", club, "subscription"), row("d", ic, "subscription", "c")];
    expect(billingOf([])).toEqual({ club: "none", innerCircle: "none" });
    expect(billingOf(upgraded)).toEqual({ club: "one_time", innerCircle: "yearly" });
    expect(billingOf(upgraded, "b")).toEqual({ club: "one_time", innerCircle: "yearly" });
    expect(billingOf(both)).toEqual(PAID_YEARLY);
    expect(billingOf(both, "c")).toEqual(PAID_YEARLY);
    expect(billingOf([...both, row("a", club, "one_time")])).toEqual({ club: "one_time", innerCircle: "yearly" });
    expect(billingOf([...both, row("a", club, "one_time")], "c")).toEqual(PAID_YEARLY);
    // The Inner Circle paid once before January, the club bought yearly by itself later.
    expect(billingOf([row("a", ic, "one_time"), row("c", club, "subscription")], "c")).toEqual({ club: "yearly", innerCircle: "one_time" });
  });
  it("a canceled renewal, a charged-back purchase and an Inner Circle given by hand are told as they are", () => {
    const row = (id: string, product_key: string, more = {}) => ({ id, product_key, kind: "subscription", status: "active", created_at: "2027-01-05T00:00:00Z", current_period_end: null, refunded: false, parent_purchase_id: null, cancel_at_period_end: false, ...more }) as Parameters<typeof billingOf>[0][number];
    const club = "booker-stock-club", ic = "bsc-inner-circle";
    const canceled = billingOf([row("a", club, { cancel_at_period_end: true })]);
    expect(canceled).toEqual({ club: "ending", innerCircle: "none" });
    const stopped = welcomeEmail("club", link, "Sam", "club", { billing: canceled });
    expect(details(stopped.text)).toEqual(["Booker Stock Club: renewal canceled", "You keep your access until the end of the year you paid for. Questions? Email support@robbooker.com."]);
    expect(stopped.text).not.toMatch(/for a dollar|renews automatically/);
    const kept = upgradeEmail("club", link, "Sam", billingOf([row("b", ic, { cancel_at_period_end: true })]));
    expect(details(kept.text)).toEqual(["Inner Circle upgrade: renewal canceled", "You keep your access until the end of the year you paid for. Questions? Email support@robbooker.com."]);
    const forGood = welcomeEmail("club", link, "Sam", "inner-circle", { billing: billingOf([row("a", club, { kind: "one_time", status: "paid" }), row("b", ic, { cancel_at_period_end: true })]) });
    expect(details(forGood.text)).toEqual(["Booker Stock Club: one-time payment", "Inner Circle upgrade: renewal canceled", "You keep your Inner Circle access until the end of the year you paid for. Questions? Email support@robbooker.com."]);
    // They come back and buy again: the new purchase renews.
    expect(billingOf([row("a", club, { cancel_at_period_end: true }), row("b", club)]).club).toBe("yearly");
    expect(billingOf([row("a", club, { kind: "one_time", status: "paid", dispute_hold: "lost" }), row("b", club)]).club).toBe("yearly");
    // Only what they pay for is listed.
    const given = welcomeEmail("club", link, "Sam", "inner-circle", { billing: billingOf([row("a", club)]) });
    expect(details(given.text)).toEqual(["Booker Stock Club: $99/year", "Your membership renews automatically each year unless canceled. To cancel your renewal, email support@robbooker.com."]);
    expect(given.text).not.toMatch(/Inner Circle upgrade:|one-time payment/);
    // The other way round: the Inner Circle paid once, the club canceled.
    const clubEnds = welcomeEmail("club", link, "Sam", "inner-circle", { billing: billingOf([row("a", club, { cancel_at_period_end: true }), row("b", ic, { kind: "one_time", status: "paid" })]) });
    expect(details(clubEnds.text)?.at(-1)).toBe("You keep your Booker Stock Club access until the end of the year you paid for. Questions? Email support@robbooker.com.");
    // A subscription that is over, or a purchase refunded or charged back, is not something they pay for.
    expect(billingOf([row("a", club, { status: "canceled" }), row("b", ic)])).toEqual({ club: "none", innerCircle: "yearly" });
    expect(billingOf([row("a", club, { refunded: true }), row("b", ic, { dispute_hold: "open" })])).toEqual({ club: "none", innerCircle: "none" });
    // Nothing they pay for on file, or the Inner Circle given by hand on top of a $1 club: no line claims how they paid for it.
    const price = /dollar|one-time|One time\.|No annual renewal|\/year|Membership details/;
    expect(welcomeEmail("club", link, "Sam", "club", { billing: billingOf([row("a", club, { dispute_hold: "lost" })]) }).text).not.toMatch(price);
    const byHand = billingOf([row("a", club, { kind: "one_time", status: "paid" })]);
    expect(welcomeEmail("club", link, "Sam", "inner-circle", { billing: byHand }).text).not.toMatch(price);
    expect(upgradeEmail("club", link, "Sam", byHand).text).not.toMatch(price);
    // Half canceled: the terms name the one that still renews.
    const half = welcomeEmail("club", link, "Sam", "inner-circle", { billing: billingOf([row("a", club), row("b", ic, { cancel_at_period_end: true })]) });
    expect(details(half.text)).toEqual(["Booker Stock Club: $99/year", "Inner Circle upgrade: renewal canceled", "Your membership renews automatically each year unless canceled. To cancel your renewal, email support@robbooker.com."]);
  });
  it("the P.S. names the price asked on the day it is sent, whoever gets it", () => {
    expect(welcomeEmail("club", link, "Sam", "club", { ...ps, billing: PAID_YEARLY, now: january }).text).toContain("It\u2019s an additional $299 a year.");
    expect(welcomeEmail("club", link, "Sam", "club", { ...ps, now: january }).text).toMatch(/for a dollar[\s\S]*It\u2019s an additional \$299 a year\./);
    expect(welcomeEmail("club", link, "Sam", "club", { ...ps, now: new Date("2027-01-01T05:59:00Z") }).text).toContain("It\u2019s $99. One time.");
  });
});

describe("sending", () => {
  it("goes once for a person, with a working one-tap link", async () => {
    const person = await buyer();
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("sent");
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("skipped");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].to).toBe("bea@example.test");
    const token = linkToken(outbox[0])!;
    expect(outbox[0].html).toContain(`https://chat.robbooker.com/join/club/welcome?t=${token}`);
    expect((await welcomeTokenState(w.store, token, clock)).state).toBe("ready");
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_kind: "club", welcome_attempts: 1, welcome_sent_at: clock.toISOString() });
  });
  it("picks Email 02 for a buyer who has the Inner Circle, Email 01 otherwise; one email each", async () => {
    const club = await buyer();
    const both = await buyer("ic@example.test", 60_000, "cs_test_welcomeIC1234567");
    const icPurchase = mem.purchases.find((p) => p.person_id === both.id)!;
    await mem.store.insertEntitlement({
      person_id: both.id, entitlement_key: "bsc-inner-circle", product_key: "bsc-inner-circle", purchase_id: null,
      starts_at: new Date(clock.getTime() - 60_000).toISOString(), ends_at: null, granted_by: "stripe", granted_by_user: null, note: null,
      revoked_at: null, revoked_by: null, revoked_by_user: null, revoked_reason: null,
    });
    expect(icPurchase).toBeTruthy();
    expect(await deliverWelcome(w.store, club.id, "first", deps())).toBe("sent");
    expect(await deliverWelcome(w.store, both.id, "first", deps())).toBe("sent");
    expect(await deliverWelcome(w.store, both.id, "first", deps())).toBe("skipped");
    expect(outbox.map((mail) => [mail.to, mail.subject, mail.fromName])).toEqual([
      ["bea@example.test", "Welcome to the Booker Stock Club!", "Rob Booker"],
      ["ic@example.test", "Welcome to the Booker Stock Club Inner Circle!", "Rob Booker"],
    ]);
    expect(await welcomeVersionFor(w.store, "ic@example.test")).toBe("inner-circle");
    expect(await welcomeVersionFor(w.store, "bea@example.test")).toBe("club");
  });
  it("Email 01 carries the Inner Circle P.S. (on by default), except for someone who unsubscribed from the webinar emails or from member promotions", async () => {
    expect(WELCOME_PS_ON).toBe(true);
    const bea = await buyer();
    const cy = await buyer("cy@example.test", 60_000, "cs_test_welcomeCy12345678");
    const di = await buyer("di@example.test", 60_000, "cs_test_welcomeDi12345678");
    w.optedOut.add("cy@example.test");
    di.promo_opted_out_at = clock.toISOString();
    await deliverWelcome(w.store, bea.id, "first", deps());
    await deliverWelcome(w.store, cy.id, "first", deps());
    await deliverWelcome(w.store, di.id, "first", deps());
    expect(outbox.map((mail) => [mail.to, mail.text.includes("P.S. With the Inner Circle"), mail.text.includes("/chat/upgrade?src=email"), mail.text.includes("Unsubscribe from promotional emails")])).toEqual([
      ["bea@example.test", true, true, true],
      ["cy@example.test", false, false, false],
      ["di@example.test", false, false, false],
    ]);
    // Bea's opt-out link names her member record, signed.
    const link = outbox[0].text.match(/\/members\/unsubscribe\?t=([^\s]+)/)?.[1];
    expect(verifyPromoUnsubscribeToken(decodeURIComponent(link ?? ""), UNSUB_SECRET)).toBe(bea.id);
    expect(outbox[0].headers?.["List-Unsubscribe-Post"]).toBe("List-Unsubscribe=One-Click");
  });
  it("never to someone who already holds the Inner Circle (Email 02 instead, no P.S.), and never with the P.S. switched off", async () => {
    const both = await buyer("ic@example.test", 60_000, "cs_test_welcomeIc12345678");
    await mem.store.insertEntitlement({
      person_id: both.id, entitlement_key: "bsc-inner-circle", product_key: "bsc-inner-circle", purchase_id: null,
      starts_at: new Date(clock.getTime() - 86_400_000).toISOString(), ends_at: null, granted_by: "admin", granted_by_user: null, note: "bought earlier",
      revoked_at: null, revoked_by: null, revoked_by_user: null, revoked_reason: null,
    });
    let reads = 0;
    w.store.promoOptedOut = async () => {
      reads++;
      return false;
    };
    expect(await welcomePs(w.store, "ic@example.test", "inner-circle", true)).toBe(false);
    expect(await deliverWelcome(w.store, both.id, "first", deps())).toBe("sent");
    expect(outbox[0].subject).toBe("Welcome to the Booker Stock Club Inner Circle!");
    expect(outbox[0].text).not.toContain("P.S.");
    expect(outbox[0].text).not.toContain("/chat/upgrade");
    expect(outbox[0].headers).toBeUndefined();
    const bea = await buyer();
    expect(await deliverWelcome(w.store, bea.id, "first", { ...deps(), psOn: false })).toBe("sent");
    expect(outbox[1].text).not.toContain("P.S.");
    expect(reads).toBe(0); // neither even reads the opt-out
  });
  it("no opt-out link (server secret missing): the P.S. is left out and it is logged", async () => {
    const bea = await buyer();
    const saved = process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(await deliverWelcome(w.store, bea.id, "first", { mailer, now: () => clock })).toBe("sent");
    } finally {
      if (saved !== undefined) process.env.SUPABASE_SERVICE_ROLE_KEY = saved;
    }
    expect(outbox[0].text).not.toContain("P.S.");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("P.S. left out"));
    error.mockRestore();
  });
  it("Email 03 goes once per upgrade purchase, with a working one-tap link to the member's own email", async () => {
    const bea = await buyer();
    const purchase = await mem.store.insertPurchase({ ...mem.purchases[0], id: undefined, stripe_checkout_session_id: "cs_test_upgrade123456", product_key: "bsc-inner-circle", amount: 9900, source: "app" } as never);
    expect(await deliverUpgradeEmail(w.store, purchase.id, deps())).toBe("sent");
    expect(await deliverUpgradeEmail(w.store, purchase.id, deps())).toBe("skipped");
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: "bea@example.test", subject: "You\u2019re in the Inner Circle!", fromName: "Rob Booker" });
    const token = linkToken(outbox[0])!;
    expect((await welcomeTokenState(w.store, token, clock)).state).toBe("ready");
    expect(mem.purchases.find((p) => p.id === purchase.id)).toMatchObject({ upgrade_email_status: "sent" });
    expect(mem.people.find((p) => p.id === bea.id)?.welcome_status ?? null).toBeNull(); // the club welcome is its own thing
    // A failed send is recorded on the purchase, and not retried by a replay.
    const second = await mem.store.insertPurchase({ ...mem.purchases[0], id: undefined, stripe_checkout_session_id: "cs_test_upgrade654321", product_key: "bsc-inner-circle" } as never);
    failSend = "resend_500";
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(await deliverUpgradeEmail(w.store, second.id, deps())).toBe("failed");
    expect(await deliverUpgradeEmail(w.store, second.id, deps())).toBe("skipped");
    expect(mem.purchases.find((p) => p.id === second.id)).toMatchObject({ upgrade_email_status: "failed" });
    expect(error).toHaveBeenCalledWith(expect.stringContaining("upgrade email"));
    error.mockRestore();
  });
  it("a promotional opt-out never stops transactional emails: the welcome, a new link and Email 03 still go", async () => {
    const bea = await buyer();
    bea.promo_opted_out_at = clock.toISOString();
    expect(await deliverWelcome(w.store, bea.id, "first", deps())).toBe("sent");
    expect(await deliverWelcome(w.store, bea.id, "admin", deps())).toBe("sent");
    const purchase = await mem.store.insertPurchase({ ...mem.purchases[0], id: undefined, stripe_checkout_session_id: "cs_test_upgradeOptOut12", product_key: "bsc-inner-circle" } as never);
    expect(await deliverUpgradeEmail(w.store, purchase.id, deps())).toBe("sent");
    expect(outbox.map((mail) => [mail.subject, mail.text.includes("P.S.")])).toEqual([
      ["Welcome to the Booker Stock Club!", false],
      ["Welcome to the Booker Stock Club!", false],
      ["You\u2019re in the Inner Circle!", false],
    ]);
  });
  it("an opt-out read that fails never breaks Email 01: the P.S. is left out and it is logged", async () => {
    const bea = await buyer();
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    w.store.promoOptedOut = async () => {
      throw new Error("promo_read: connection reset");
    };
    expect(await deliverWelcome(w.store, bea.id, "first", { ...deps(), psOn: true })).toBe("sent");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].text).not.toContain("P.S.");
    expect(error).toHaveBeenCalledWith(expect.stringContaining("P.S. left out"));
    error.mockRestore();
  });
  it("an Email 03 stuck in 'pending' over 10 minutes is logged and sent again, once, with a per-purchase idempotency key", async () => {
    await buyer();
    const purchase = await mem.store.insertPurchase({ ...mem.purchases[0], id: undefined, stripe_checkout_session_id: "cs_test_upgradeStuck1234", product_key: "bsc-inner-circle" } as never);
    expect(await w.store.claimUpgradeEmail(purchase.id)).toBeTruthy(); // claimed, then the run stopped
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    later(5 * 60 * 1000);
    expect(await retryUpgradeEmails(w.store, 5, deps())).toEqual([]); // not yet
    later(6 * 60 * 1000);
    expect(await retryUpgradeEmails(w.store, 5, deps())).toEqual(["sent"]);
    expect(await retryUpgradeEmails(w.store, 5, deps())).toEqual([]);
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ subject: "You\u2019re in the Inner Circle!", idempotencyKey: `inner-circle-upgrade-${purchase.id}` });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("stuck in pending"));
    expect(mem.purchases.find((p) => p.id === purchase.id)).toMatchObject({ upgrade_email_status: "sent" });
    warn.mockRestore();
  });
  it("isn't needed for someone who already has a chat account", async () => {
    const person = await buyer();
    person.chat_account_id = "11111111-1111-4111-8111-111111111111";
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("not_needed");
    expect(outbox).toHaveLength(0);
    // An admin can still send one.
    expect(await deliverWelcome(w.store, person.id, "admin", deps())).toBe("sent");
  });
  it("to a Longboard account's email: no token, the Longboard sign-in", async () => {
    const person = await buyer("lb@example.test");
    w.longboard.add("lb@example.test");
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("sent");
    expect(w.tokens).toHaveLength(0);
    expect(outbox[0].text).toContain("https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub");
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_kind: "longboard" });
  });
  it("a failed send is recorded, retried once after two minutes, then left for an admin", async () => {
    const person = await buyer();
    failSend = "resend_500";
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("failed");
    expect(mem.people[0]).toMatchObject({ welcome_status: "failed", welcome_error: "resend_500", welcome_attempts: 1 });
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]); // too soon
    later(3 * 60 * 1000);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual(["failed"]);
    later(3 * 60 * 1000);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]); // only once
    failSend = null;
    expect(await deliverWelcome(w.store, person.id, "admin", deps())).toBe("sent");
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_attempts: 3 });
  });
  it("a retry that works is recorded as sent", async () => {
    const person = await buyer();
    failSend = "resend_timeout";
    await deliverWelcome(w.store, person.id, "first", deps());
    failSend = null;
    later(3 * 60 * 1000);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(outbox).toHaveLength(1);
  });
  it("a store failure while sending is recorded, never thrown", async () => {
    const person = await buyer();
    w.store.insertToken = async () => {
      throw new Error("token_insert: down");
    };
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("failed");
    expect(mem.people[0]).toMatchObject({ welcome_status: "failed", welcome_error: "token_insert: down" });
  });
});

describe("the welcome of a purchase (Liz, 12-18: once per purchase, chat account or not)", () => {
  const ACCOUNT = "11111111-1111-4111-8111-111111111111";
  const purchaseOf = (person: { id: string }) => mem.purchases.filter((p) => p.person_id === person.id && !p.parent_purchase_id).at(-1)!;
  /** The Inner Circle add-on, bought in the same checkout as `main` (its entitlement too). */
  const withAddon = async (main: { id: string; person_id: string }) => {
    const addon = await mem.store.insertPurchase({ ...mem.purchases.find((p) => p.id === main.id)!, id: undefined, stripe_checkout_session_id: null, product_key: "bsc-inner-circle", amount: 9900, parent_purchase_id: main.id, source: "checkout" } as never);
    await mem.store.insertEntitlement({
      person_id: main.person_id, entitlement_key: "bsc-inner-circle", product_key: "bsc-inner-circle", purchase_id: addon.id, starts_at: new Date(clock.getTime() - 1000).toISOString(),
      ends_at: null, granted_by: "stripe", granted_by_user: null, note: null, revoked_at: null, revoked_by: null, revoked_by_user: null, revoked_reason: null,
    });
  };
  /** A second club purchase for the same person. */
  const buysAgain = async (person: { id: string; email: string }, sessionId: string) => {
    await buyer(person.email, 30_000, sessionId);
    return purchaseOf(person);
  };

  it("a new buyer: Email 01 once, with the purchase's idempotency key; replays and a second ask send nothing", async () => {
    const bea = await buyer();
    const purchase = purchaseOf(bea);
    expect(purchase.welcome_email_status).toBe("due");
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("sent");
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("skipped");
    await welcomeAfterWebhook(w.store, [[purchase.id, bea.id]], deps());
    expect(outbox).toHaveLength(1);
    expect(outbox[0]).toMatchObject({ to: "bea@example.test", subject: "Welcome to the Booker Stock Club!", idempotencyKey: purchaseWelcomeKey(purchase.id) });
    expect(outbox[0].text).toContain("P.S. With the Inner Circle");
    expect((await welcomeTokenState(w.store, linkToken(outbox[0])!, clock)).state).toBe("ready");
    expect(mem.purchases.find((p) => p.id === purchase.id)).toMatchObject({ welcome_email_status: "sent", welcome_email_attempts: 1 });
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_kind: "club", welcome_attempts: 1, welcome_sent_at: clock.toISOString() });
  });
  it("a buyer who already has a chat account gets it too: a one-tap link that signs that same account in", async () => {
    const bea = await buyer();
    Object.assign(bea, { chat_account_id: ACCOUNT, welcome_status: "not_needed" });
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(bea).id, deps())).toBe("sent");
    expect(outbox).toHaveLength(1);
    expect(outbox[0].subject).toBe("Welcome to the Booker Stock Club!");
    expect(outbox[0].text).toContain("Here\u2019s your personal link to get in. No password needed.");
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_kind: "club", chat_account_id: ACCOUNT });
    // The link signs the existing account in: no second account, and signing in sends nothing.
    expect(await w.store.redeem(welcomeTokenHash(linkToken(outbox[0])!), "a".repeat(64), new Date(clock.getTime() + 1000))).toMatchObject({ status: "ok", account: ACCOUNT });
    expect(mem.people).toHaveLength(1);
    expect(mem.people[0].chat_account_id).toBe(ACCOUNT);
    expect(outbox).toHaveLength(1);
  });
  it("a Rob Booker account with a chat account: the 'sign in with your Rob Booker account' link, no token", async () => {
    const lb = await buyer("lb@example.test");
    lb.chat_account_id = ACCOUNT;
    w.longboard.add("lb@example.test");
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(lb).id, deps())).toBe("sent");
    expect(w.tokens).toHaveLength(0);
    expect(outbox[0].text).toContain("https://chat.robbooker.com/login?next=%2Fchat%3Froom%3Dclub");
    expect(outbox[0].html).toContain(">Sign in with your Rob Booker account</a>");
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_kind: "longboard" });
  });
  it("someone welcomed before who buys again gets the new purchase's welcome, once", async () => {
    const bea = await buyer();
    const first = purchaseOf(bea);
    expect(await deliverPurchaseWelcome(w.store, first.id, deps())).toBe("sent");
    bea.chat_account_id = ACCOUNT;
    const second = await buysAgain(bea, "cs_test_welcomeAgain1234");
    expect(second.id).not.toBe(first.id);
    expect(await deliverPurchaseWelcome(w.store, second.id, deps())).toBe("sent");
    expect(await deliverPurchaseWelcome(w.store, second.id, deps())).toBe("skipped");
    expect(await deliverPurchaseWelcome(w.store, first.id, deps())).toBe("skipped");
    expect(outbox.map((mail) => mail.idempotencyKey)).toEqual([purchaseWelcomeKey(first.id), purchaseWelcomeKey(second.id)]);
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_attempts: 2 });
  });
  it("the club with the Inner Circle add-on: Email 02 only, no P.S. (new, with a chat account, or welcomed before)", async () => {
    const fresh = await buyer("new@example.test", 60_000, "cs_test_welcomeIcNew12345");
    const linked = await buyer("linked@example.test", 60_000, "cs_test_welcomeIcLinked12");
    linked.chat_account_id = ACCOUNT;
    const again = await buyer("again@example.test", 60_000, "cs_test_welcomeIcAgain123");
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(again).id, deps())).toBe("sent");
    const second = await buysAgain(again, "cs_test_welcomeIcAgain456");
    outbox.length = 0;
    for (const purchase of [purchaseOf(fresh), purchaseOf(linked), second]) {
      await withAddon(purchase);
      expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("sent");
      expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("skipped");
    }
    expect(outbox.map((mail) => [mail.to, mail.subject, mail.text.includes("P.S.")])).toEqual([
      ["new@example.test", "Welcome to the Booker Stock Club Inner Circle!", false],
      ["linked@example.test", "Welcome to the Booker Stock Club Inner Circle!", false],
      ["again@example.test", "Welcome to the Booker Stock Club Inner Circle!", false],
    ]);
  });
  it("Email 01's version follows the purchase: an Inner Circle holder buying the club alone gets Email 01 without the P.S.; an opted-out buyer too", async () => {
    const holder = await buyer("holder@example.test", 60_000, "cs_test_welcomeHolder1234");
    await withAddon(purchaseOf(holder));
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(holder).id, deps())).toBe("sent");
    const second = await buysAgain(holder, "cs_test_welcomeHolder5678");
    expect(await deliverPurchaseWelcome(w.store, second.id, deps())).toBe("sent");
    const quiet = await buyer("quiet@example.test", 60_000, "cs_test_welcomeQuiet12345");
    quiet.promo_opted_out_at = clock.toISOString();
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(quiet).id, deps())).toBe("sent");
    expect(outbox.map((mail) => [mail.subject, mail.text.includes("P.S.")])).toEqual([
      ["Welcome to the Booker Stock Club Inner Circle!", false],
      ["Welcome to the Booker Stock Club!", false],
      ["Welcome to the Booker Stock Club!", false],
    ]);
  });
  it("a purchase recorded before per-purchase welcomes (status null) is never emailed", async () => {
    const bea = await buyer();
    const purchase = purchaseOf(bea);
    mem.purchases.find((p) => p.id === purchase.id)!.welcome_email_status = null;
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("skipped");
    later(60 * 60 * 1000);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual([]);
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual([]);
    await welcomeAfterWebhook(w.store, [[purchase.id, bea.id]], deps());
    expect(outbox).toHaveLength(0);
    expect(mem.people[0].welcome_status ?? null).toBeNull();
  });
  it("a failed send is retried once after two minutes with the same key, for a buyer with a chat account too; then left for an admin", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bea = await buyer();
    bea.chat_account_id = ACCOUNT;
    const purchase = purchaseOf(bea);
    failSend = "resend_500";
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("failed");
    expect(mem.purchases.find((p) => p.id === purchase.id)).toMatchObject({ welcome_email_status: "failed", welcome_email_attempts: 1 });
    expect(mem.people[0]).toMatchObject({ welcome_status: "failed", welcome_error: "resend_500" });
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("skipped"); // a replayed event never re-sends
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual([]); // too soon
    later(3 * 60 * 1000);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual(["failed"]);
    later(3 * 60 * 1000);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual([]); // only once
    expect(mailer.mock.calls.map(([mail]) => mail.idempotencyKey)).toEqual([purchaseWelcomeKey(purchase.id), purchaseWelcomeKey(purchase.id)]);
    failSend = null;
    expect(await deliverWelcome(w.store, bea.id, "admin", deps())).toBe("sent");
    expect(outbox).toHaveLength(1);
    error.mockRestore();
  });
  it("a retry that works is one email; the per-person retry never sends a second one for the same purchase", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bea = await buyer();
    const purchase = purchaseOf(bea);
    failSend = "resend_timeout";
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("failed");
    failSend = null;
    later(3 * 60 * 1000);
    // The per-person sweep runs first here (as another request could): it leaves the purchase's welcome alone.
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]);
    expect(outbox).toHaveLength(0);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual([]);
    expect(outbox).toHaveLength(1);
    expect(mem.purchases.find((p) => p.id === purchase.id)).toMatchObject({ welcome_email_status: "sent", welcome_email_attempts: 2 });
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent" });
    error.mockRestore();
  });
  it("stuck in 'pending' over ten minutes: sent again once with the same key; if the person was already recorded sent, only the purchase is marked", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bea = await buyer();
    const stuck = purchaseOf(bea);
    expect(await w.store.claimPurchaseWelcome(stuck.id)).toBe(bea.id); // claimed, then the run stopped
    later(5 * 60 * 1000);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual([]);
    later(6 * 60 * 1000);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual([]);
    expect(outbox).toHaveLength(1);
    expect(outbox[0].idempotencyKey).toBe(purchaseWelcomeKey(stuck.id));
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("stuck in pending"));
    // The send went out and the person was recorded, but the purchase's own record was lost.
    const cy = await buyer("cy@example.test", 60_000, "cs_test_welcomeStuckCy123");
    const lost = purchaseOf(cy);
    expect(await deliverPurchaseWelcome(w.store, lost.id, deps())).toBe("sent");
    Object.assign(mem.purchases.find((p) => p.id === lost.id)!, { welcome_email_status: "pending" });
    later(11 * 60 * 1000);
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(outbox).toHaveLength(2); // nothing more to cy
    expect(mem.purchases.find((p) => p.id === lost.id)).toMatchObject({ welcome_email_status: "sent" });
    warn.mockRestore();
  });
  it("no access any more (refunded before the send): nothing is sent, recorded as not needed", async () => {
    const bea = await buyer();
    mem.entitlements[0].revoked_at = clock.toISOString();
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(bea).id, deps())).toBe("not_needed");
    expect(outbox).toHaveLength(0);
    expect(purchaseOf(bea)).toMatchObject({ welcome_email_status: "not_needed" });
  });
  it("a store failure is recorded on the purchase and the person, never thrown", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bea = await buyer();
    w.store.purchaseAddonKeys = async () => {
      throw new Error("purchase_addons_read: down");
    };
    expect(await deliverPurchaseWelcome(w.store, purchaseOf(bea).id, deps())).toBe("failed");
    expect(purchaseOf(bea)).toMatchObject({ welcome_email_status: "failed" });
    expect(outbox).toHaveLength(0);
    error.mockRestore();
  });
  it("a claim that errors (the columns not there yet) falls back to the per-person first welcome and logs; never no email, never two", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const claim = w.store.claimPurchaseWelcome;
    w.store.claimPurchaseWelcome = async () => {
      throw new Error("purchase_welcome_claim: column member_purchases.welcome_email_status does not exist");
    };
    const cy = await buyer("cy@example.test", 60_000, "cs_test_welcomeDownCy1234");
    const purchase = purchaseOf(cy);
    mem.purchases.find((p) => p.id === purchase.id)!.event_ids = ["evt_test_cy"];
    mem.events.set("evt_test_cy", { type: "checkout.session.completed", processed: true, attempts: 1 });
    await welcomeAfterWebhook(w.store, [[purchase.id, cy.id]], deps());
    await welcomeAfterWebhook(w.store, [[purchase.id, cy.id]], deps()); // a second event for the checkout
    expect(outbox.map((mail) => [mail.to, mail.subject])).toEqual([["cy@example.test", "Welcome to the Booker Stock Club!"]]);
    expect(error).toHaveBeenCalledWith(expect.stringContaining("falling back to the per-person welcome"));
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent" });
    // The claim works again and the purchase is still 'due': the sweep sees the person welcomed since and only marks it.
    w.store.claimPurchaseWelcome = claim;
    later(6 * 60 * 1000);
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(outbox).toHaveLength(1);
    expect(purchaseOf(cy)).toMatchObject({ welcome_email_status: "sent" });
    error.mockRestore();
    warn.mockRestore();
  });
  it("the cron's sweep: a purchase still 'due' five minutes on (its event done, access granted) is sent once; not sooner, not with its event unfinished, not without access", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bea = await buyer("bea@example.test", 0);
    bea.chat_account_id = ACCOUNT;
    const purchase = purchaseOf(bea);
    mem.purchases.find((p) => p.id === purchase.id)!.event_ids = ["evt_test_due"];
    mem.events.set("evt_test_due", { type: "checkout.session.completed", processed: false, attempts: 1 });
    later(4 * 60 * 1000);
    mem.events.get("evt_test_due")!.processed = true;
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual([]); // under five minutes
    later(2 * 60 * 1000);
    mem.events.get("evt_test_due")!.processed = false;
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual([]); // Stripe will retry the event
    mem.events.get("evt_test_due")!.processed = true;
    mem.entitlements[0].revoked_at = clock.toISOString();
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual([]); // no access from it
    mem.entitlements[0].revoked_at = null;
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(await sweepDuePurchaseWelcomes(w.store, 5, deps())).toEqual([]);
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("skipped"); // a late event for it
    expect(outbox.map((mail) => mail.idempotencyKey)).toEqual([purchaseWelcomeKey(purchase.id)]);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("still due"));
    warn.mockRestore();
  });
  it("the per-person retry leaves a person to their purchase's retry with a settled status (never 'pending'), and still sends a queued re-send once the purchase welcome is done", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    const bea = await buyer();
    const purchase = purchaseOf(bea);
    failSend = "resend_500";
    expect(await deliverPurchaseWelcome(w.store, purchase.id, deps())).toBe("failed");
    failSend = null;
    later(3 * 60 * 1000);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]);
    expect(mem.people[0]).toMatchObject({ welcome_status: "failed", welcome_error: "left_to_purchase_retry" });
    expect(await retryPurchaseWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(outbox).toHaveLength(1);
    // Later, queued by hand for a re-send (#809), no chat account: the retry or the queue sends it, once.
    later(30 * 60 * 1000);
    Object.assign(mem.people[0], { welcome_status: "failed", welcome_error: WELCOME_RESEND_REQUESTED, welcome_attempts: 1, welcome_updated_at: new Date(clock.getTime() - 5 * 60 * 1000).toISOString() });
    const retried = await retryWelcomes(w.store, 5, deps());
    const queued = await resendQueuedWelcomes(w.store, 15, deps());
    expect([...retried, ...queued]).toEqual(["sent"]);
    expect(outbox).toHaveLength(2);
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_error: null });
    error.mockRestore();
  });
});

describe("queued re-sends (welcome_status 'failed' + welcome_error 'resend_requested')", () => {
  /** What the queueing SQL does to a person. */
  const queue = (person: { welcome_status?: string | null; welcome_error?: string | null; welcome_updated_at?: string | null }) =>
    Object.assign(person, { welcome_status: "failed", welcome_error: WELCOME_RESEND_REQUESTED, welcome_updated_at: clock.toISOString() });
  const innerCircle = (personId: string) =>
    mem.store.insertEntitlement({
      person_id: personId, entitlement_key: "bsc-inner-circle", product_key: "bsc-inner-circle", purchase_id: null,
      starts_at: new Date(clock.getTime() - 86_400_000).toISOString(), ends_at: null, granted_by: "admin", granted_by_user: null, note: null,
      revoked_at: null, revoked_by: null, revoked_by_user: null, revoked_reason: null,
    });

  it("a queued person is sent their welcome once, with a fresh link; a second run sends nothing", async () => {
    const person = await buyer();
    expect(await deliverWelcome(w.store, person.id, "first", deps())).toBe("sent");
    const first = linkToken(outbox[0])!;
    later(60 * 60 * 1000);
    queue(person);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual(["sent"]);
    expect(outbox).toHaveLength(2);
    expect(outbox[1].to).toBe("bea@example.test");
    const fresh = linkToken(outbox[1])!;
    expect(fresh).not.toBe(first);
    expect((await welcomeTokenState(w.store, fresh, clock)).state).toBe("ready");
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_error: null, welcome_sent_at: clock.toISOString() });
    later(30 * 60 * 1000);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual([]);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]);
    expect(outbox).toHaveLength(2);
  });
  it("someone who already signed in gets it too (the automatic retry would never send theirs)", async () => {
    const person = await buyer();
    person.chat_account_id = "11111111-1111-4111-8111-111111111111";
    person.welcome_attempts = 2;
    queue(person);
    later(3 * 60 * 1000);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual(["sent"]);
    expect(outbox).toHaveLength(1);
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_attempts: 2 });
  });
  it("picks the version as usual: Email 01 with the P.S. and opt-out link, Email 02 for an Inner Circle holder, no P.S. for someone opted out", async () => {
    const club = await buyer();
    const both = await buyer("ic@example.test", 60_000, "cs_test_welcomeIc12345678");
    await innerCircle(both.id);
    const out = await buyer("cy@example.test", 60_000, "cs_test_welcomeCy12345678");
    w.optedOut.add("cy@example.test");
    for (const person of [club, both, out]) queue(person);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual(["sent", "sent", "sent"]);
    expect(outbox.map((mail) => [mail.to, mail.subject, mail.text.includes("P.S. With the Inner Circle"), mail.text.includes("Unsubscribe from promotional emails")])).toEqual([
      ["bea@example.test", "Welcome to the Booker Stock Club!", true, true],
      ["ic@example.test", "Welcome to the Booker Stock Club Inner Circle!", false, false],
      ["cy@example.test", "Welcome to the Booker Stock Club!", false, false],
    ]);
    expect(outbox[0].headers?.["List-Unsubscribe"]).toBeTruthy();
  });
  it("leaves other failed people alone, and honors the limit", async () => {
    const failed = await buyer();
    failSend = "resend_500";
    expect(await deliverWelcome(w.store, failed.id, "first", deps())).toBe("failed");
    failSend = null;
    const never = await buyer("never@example.test", 60_000, "cs_test_welcomeNv12345678");
    const queued = [await buyer("q1@example.test", 60_000, "cs_test_welcomeQa12345678"), await buyer("q2@example.test", 60_000, "cs_test_welcomeQb12345678")];
    for (const person of queued) queue(person);
    expect(await resendQueuedWelcomes(w.store, 1, deps())).toEqual(["sent"]);
    expect(outbox.map((mail) => mail.to)).toEqual(["q1@example.test"]);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual(["sent"]);
    expect(outbox.map((mail) => mail.to)).toEqual(["q1@example.test", "q2@example.test"]);
    expect(mem.people.find((p) => p.id === failed.id)).toMatchObject({ welcome_status: "failed", welcome_error: "resend_500", welcome_attempts: 1 });
    expect(mem.people.find((p) => p.id === never.id)!.welcome_status ?? null).toBeNull();
  });
  it("a re-send that fails is recorded with the real error and is not queued again", async () => {
    const person = await buyer();
    person.chat_account_id = "11111111-1111-4111-8111-111111111111";
    queue(person);
    failSend = "resend_500";
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual(["failed"]);
    expect(mem.people[0]).toMatchObject({ welcome_status: "failed", welcome_error: "resend_500" });
    failSend = null;
    later(60 * 60 * 1000);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual([]);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual([]);
    expect(outbox).toHaveLength(0);
  });
  it("when the automatic retry takes a queued row first, it is still one email", async () => {
    const person = await buyer(); // not signed in, no attempts: the automatic retry may claim it
    queue(person);
    later(3 * 60 * 1000);
    expect(await retryWelcomes(w.store, 5, deps())).toEqual(["sent"]);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual([]);
    expect(outbox).toHaveLength(1);
    expect(mem.people[0]).toMatchObject({ welcome_status: "sent", welcome_error: null });
  });
  it("no access any more: nothing is sent", async () => {
    const person = await mem.store.upsertPerson("gone@example.test", { name: "Gone" });
    queue(mem.people.find((p) => p.id === person.id)!);
    expect(await resendQueuedWelcomes(w.store, 15, deps())).toEqual(["not_needed"]);
    expect(outbox).toHaveLength(0);
  });

  describe("the database claim", () => {
    type Row = { id: string; welcome_status: string | null; welcome_error: string | null; welcome_updated_at: string; welcome_attempts: number };
    /** member_people over the few supabase-js calls claimResends makes; each await is one statement. */
    function fakeDb(rows: Row[]) {
      const statements: string[] = [];
      const from = (table: string) => {
        expect(table).toBe("member_people");
        let patch: Record<string, unknown> | null = null;
        let max = Infinity;
        const filters: ((row: Row) => boolean)[] = [];
        const builder = {
          select: () => builder,
          update: (fields: Record<string, unknown>) => ((patch = fields), builder),
          eq: (column: keyof Row, value: unknown) => (filters.push((row) => row[column] === value), builder),
          in: (column: keyof Row, values: unknown[]) => (filters.push((row) => values.includes(row[column])), builder),
          order: () => builder,
          limit: (n: number) => ((max = n), builder),
          then: (resolve: (result: { data: Row[]; error: null }) => unknown) => {
            const hit = rows.filter((row) => filters.every((f) => f(row))).slice(0, max);
            statements.push(patch ? "update" : "select");
            if (patch) for (const row of hit) Object.assign(row, patch);
            return Promise.resolve({ data: hit.map((row) => ({ ...row })), error: null }).then(resolve);
          },
        };
        return builder;
      };
      return { db: { from } as never, statements };
    }
    const row = (id: string, welcome_status: string | null, welcome_error: string | null): Row => ({ id, welcome_status, welcome_error, welcome_updated_at: "2026-12-18T10:00:00.000Z", welcome_attempts: 2 });

    it("takes only queued rows, up to the limit, in one update that sets them pending", async () => {
      const rows = [row("a", "failed", "resend_requested"), row("b", "failed", "resend_500"), row("c", "sent", null), row("d", "failed", "resend_requested"), row("e", "failed", "resend_requested"), row("f", "pending", "resend_requested")];
      const { db, statements } = fakeDb(rows);
      const claimed = await supabaseWelcomeStore(db).claimResends(2);
      expect(claimed.map((p) => p.id)).toEqual(["a", "d"]);
      expect(statements).toEqual(["select", "update"]);
      expect(rows.map((r) => [r.id, r.welcome_status, r.welcome_error])).toEqual([
        ["a", "pending", null], ["b", "failed", "resend_500"], ["c", "sent", null], ["d", "pending", null], ["e", "failed", "resend_requested"], ["f", "pending", "resend_requested"],
      ]);
      expect(rows.every((r) => r.welcome_attempts === 2)).toBe(true);
      expect(rows[0].welcome_updated_at).not.toBe("2026-12-18T10:00:00.000Z");
    });
    it("nothing queued: no update at all", async () => {
      const { db, statements } = fakeDb([row("b", "failed", "resend_500")]);
      expect(await supabaseWelcomeStore(db).claimResends(15)).toEqual([]);
      expect(statements).toEqual(["select"]);
    });
    it("two overlapping runs that both read the same queued rows: each row goes to one of them", async () => {
      const rows = [row("a", "failed", "resend_requested"), row("d", "failed", "resend_requested")];
      const { db } = fakeDb(rows);
      const [one, two] = await Promise.all([supabaseWelcomeStore(db).claimResends(15), supabaseWelcomeStore(db).claimResends(15)]);
      expect([...one, ...two].map((p) => p.id).sort()).toEqual(["a", "d"]);
    });
  });
});

describe("thank-you page sign-in by checkout session", () => {
  it("works within 2 hours, for an unlinked buyer, once per session", async () => {
    const person = await buyer();
    expect(await checkoutSignIn(w.store, "cs_test_welcome1234567", clock)).toEqual({ ok: true, personId: person.id, email: "bea@example.test" });
    expect(await checkoutSignIn(w.store, "cs_test_unknown1234567", clock)).toEqual({ ok: false, reason: "pending" });
    const one = await issueWelcomeToken(w.store, person, "checkout", "cs_test_welcome1234567", clock);
    const two = await issueWelcomeToken(w.store, person, "checkout", "cs_test_welcome1234567", clock);
    expect((await w.store.redeem(welcomeTokenHash(one), "a".repeat(64), clock)).status).toBe("ok");
    expect(await w.store.redeem(welcomeTokenHash(two), "b".repeat(64), clock)).toEqual({ status: "session_used" });
    expect(await checkoutSignIn(w.store, "cs_test_welcome1234567", clock)).toEqual({ ok: false, reason: "linked" });
    person.chat_account_id = null;
    expect(await checkoutSignIn(w.store, "cs_test_welcome1234567", clock)).toEqual({ ok: false, reason: "session_used" });
  });
  it("not after 2 hours", async () => {
    await buyer("old@example.test", 2 * 60 * 60 * 1000 + 1000, "cs_test_oldsession12345");
    expect(await checkoutSignIn(w.store, "cs_test_oldsession12345", clock)).toEqual({ ok: false, reason: "too_old" });
  });
  it("not for a Longboard account's email", async () => {
    await buyer("lb@example.test", 1000, "cs_test_lbsession123456");
    w.longboard.add("lb@example.test");
    expect(await checkoutSignIn(w.store, "cs_test_lbsession123456", clock)).toEqual({ ok: false, reason: "longboard_account" });
  });
});

describe("the promotional opt-out link (Liz, 12-18)", () => {
  const PERSON = "3f2b6c1e-8a4d-4c7e-9b1a-2d5e6f7a8b9c";
  it("signs only the member id; anything altered, foreign or unsigned is refused", () => {
    const token = promoUnsubscribeToken(PERSON, "s3cret")!;
    expect(token.startsWith(`${PERSON}.`)).toBe(true);
    expect(verifyPromoUnsubscribeToken(token, "s3cret")).toBe(PERSON);
    expect(verifyPromoUnsubscribeToken(token, "other")).toBeNull();
    const other = "00000000-0000-4000-8000-000000000000";
    for (const bad of [`${other}.${token.split(".")[1]}`, `${PERSON}.${"A".repeat(43)}`, PERSON, "", null, 42, `${token}x`, "x".repeat(200)]) {
      expect(verifyPromoUnsubscribeToken(bad, "s3cret")).toBeNull();
    }
    expect(promoUnsubscribeToken(PERSON, undefined)).toBeNull();
    expect(promoUnsubscribeToken("not-a-uuid", "s3cret")).toBeNull();
  });
  it("records the opt-out once, says done again, refuses a bad link, and answers 503 when it can't write", async () => {
    const token = promoUnsubscribeToken(PERSON, "s3cret")!;
    const marked: string[] = [];
    const store = { markOptedOut: async (id: string) => (marked.push(id), marked.length === 1 ? ("unsubscribed" as const) : ("already" as const)) };
    expect(await unsubscribeFromPromos(token, { store, secret: "s3cret" })).toEqual({ status: 200, body: { ok: true } });
    expect(await unsubscribeFromPromos(token, { store, secret: "s3cret" })).toEqual({ status: 200, body: { ok: true } });
    expect(marked).toEqual([PERSON, PERSON]);
    expect(await unsubscribeFromPromos("nope", { store, secret: "s3cret" })).toEqual({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(await unsubscribeFromPromos(token, { store: { markOptedOut: async () => "not_found" as const }, secret: "s3cret" })).toEqual({ status: 400, body: { ok: false, error: "invalid_link" } });
    expect(await unsubscribeFromPromos(token, { store: { markOptedOut: async () => { throw new Error("db"); } }, secret: "s3cret" })).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
    expect(await unsubscribeFromPromos(token, { store: null, secret: "s3cret" })).toEqual({ status: 503, body: { ok: false, error: "unavailable" } });
  });
});
