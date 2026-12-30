import { createHash, randomBytes } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { chatName } from "@/lib/chatDisplayName";
import { memberKeys } from "@/lib/memberAccess";
import { isLongboardEmail } from "@/lib/members/join";
import type { MemberPerson, MemberPurchase } from "@/lib/members/types";
import { chatUrl, resendMailer, type Mail, type Mailer } from "@/lib/mail/mailer";
import { CLUB_PATH, longboardSignInLink, validWelcomeToken, welcomeLink } from "@/lib/signInLinks";
import { clubPricing } from "@/lib/members/clubPricing";
import { purchaseAccess } from "@/lib/members/stripeEvents";
import { UPGRADE_PATH } from "@/lib/members/upgrade";
import { promoUnsubscribeOneClickUrl, promoUnsubscribeToken, promoUnsubscribeUrl } from "@/lib/members/promoUnsubscribe";
export { DEFAULT_REPLY_TO } from "@/lib/mail/replyTo";
// #659: the mailer and the plain sign-in-link pieces live in shared files now; re-exported so the member code and its tests read them here as before.
export { chatUrl, resendMailer, senderWithName, type Mail, type Mailer } from "@/lib/mail/mailer";
export { CLUB_PATH, WELCOME_TOKEN_RE, longboardSignInLink, validWelcomeToken, welcomeLink } from "@/lib/signInLinks";

/**
 * #390: the Booker Stock Club welcome. When Stripe first grants a person access, we email them
 * "Welcome to the Booker Stock Club!" with one button that signs them in (no typing). The link
 * carries a random token; only its sha256 is stored, it works once, for 7 days, for that person.
 * The thank-you page can make a short-lived token from the Stripe checkout session instead
 * (2 hours after the purchase, one sign-in per session). Email of a Longboard account: the welcome
 * says the club is on their Longboard account and links to the Longboard sign-in (no token).
 *
 * Sending never fails the Stripe webhook: the status is recorded on the person (welcome_*), a
 * failed send is retried once (on a later webhook or the member-welcomes cron), and admins can
 * resend from the Members page.
 *
 * Liz, 12-18: a welcome is triggered by a successful purchase of a new membership, whether or not
 * the buyer already has a chat account. So the webhook's welcome is claimed and sent once per
 * purchase (member_purchases.welcome_email_status, like Email 03's upgrade_email_status), not once
 * per person; the person's welcome_* fields are still updated for the Members page. The admin
 * resend and the queued re-sends stay per person.
 */
export const WELCOME_TTL_MS = 7 * 24 * 60 * 60 * 1000;
export const CHECKOUT_TOKEN_TTL_MS = 15 * 60 * 1000;
export const CHECKOUT_SIGN_IN_WINDOW_MS = 2 * 60 * 60 * 1000;
/** "Email me a new link": this many links per person an hour. */
export const NEW_LINKS_PER_HOUR = 3;
/** Thank-you button presses per checkout session an hour. */
export const CHECKOUT_TOKENS_PER_HOUR = 5;

export type WelcomeStatus = "pending" | "sent" | "failed" | "not_needed";
export type WelcomeKind = "club" | "longboard";
export type WelcomeToken = {
  id: string;
  person_id: string;
  email: string;
  token_hash: string;
  purpose: "email" | "checkout";
  checkout_session_id: string | null;
  created_at: string;
  expires_at: string;
  consumed_at: string | null;
};
export type RedeemResult =
  | { status: "ok"; account: string; member: boolean; name: string | null }
  | { status: "invalid" | "used" | "expired" | "session_used" | "longboard_account" | "no_access" | "no_purchase" };

/** What the welcome reads and writes. Supabase in the app, memory in tests. */
export interface WelcomeStore {
  /** Mark the welcome 'pending' if it may go now ('first': never sent; 'admin': always). */
  claim(personId: string, mode: "first" | "admin"): Promise<MemberPerson | null>;
  /** Claim the welcomes due their one automatic retry. */
  claimRetries(limit: number): Promise<MemberPerson[]>;
  /** Takes up to `limit` queued re-sends (welcome_status 'failed' + welcome_error 'resend_requested'), marking each 'pending'. One caller wins a row. */
  claimResends(limit: number): Promise<MemberPerson[]>;
  finish(personId: string, fields: { welcome_status: WelcomeStatus; welcome_kind?: WelcomeKind | null; welcome_error?: string | null; welcome_sent_at?: string | null }): Promise<void>;
  person(id: string): Promise<MemberPerson | null>;
  hasAccess(email: string): Promise<boolean>;
  /** The email's active entitlement keys (member_email_entitlements). */
  accessKeys(email: string): Promise<string[]>;
  isLongboardEmail(email: string): Promise<boolean>;
  insertToken(row: Omit<WelcomeToken, "id" | "created_at" | "consumed_at">): Promise<void>;
  tokenByHash(hash: string): Promise<WelcomeToken | null>;
  countTokens(by: { personId: string } | { sessionId: string }, purpose: WelcomeToken["purpose"], since: Date): Promise<number>;
  checkoutPurchase(sessionId: string): Promise<{ person_id: string; created_at: string } | null>;
  checkoutSessionUsed(sessionId: string): Promise<boolean>;
  /**
   * Has this email opted out of promotional email? Either opt-out we keep counts: the webinar
   * emails' unsubscribe link (webinar_registrations.unsubscribed_at, any webinar) or the members'
   * own "Unsubscribe from promotional emails" link (member_people.promo_opted_out_at, Liz 12-18).
   */
  promoOptedOut(email: string): Promise<boolean>;
  /** Claim a purchase's Inner Circle upgrade email (Email 03): its buyer, the first time only. */
  claimUpgradeEmail(purchaseId: string): Promise<MemberPerson | null>;
  /** Re-claim Email 03s still 'pending' since before `before` (their buyers), at most `limit`. */
  claimStuckUpgradeEmails(limit: number, before: Date): Promise<{ purchaseId: string; person: MemberPerson }[]>;
  finishUpgradeEmail(purchaseId: string, status: "sent" | "failed"): Promise<void>;
  /**
   * Claim a purchase's welcome email: only a purchase still 'due' (new, never claimed), marking
   * it 'pending'. One caller wins; returns its buyer's id. A purchase recorded before
   * per-purchase welcomes (status null) is never claimed.
   */
  claimPurchaseWelcome(purchaseId: string): Promise<string | null>;
  /**
   * Re-claim purchase welcomes due their one automatic retry at `now`: 'failed' two minutes ago
   * or more, or stuck 'pending' for ten (one send so far). `was` is the status it was taken from,
   * `since` when that status was set.
   */
  claimPurchaseWelcomeRetries(limit: number, now: Date): Promise<{ purchaseId: string; personId: string; was: "failed" | "pending"; since: string | null }[]>;
  finishPurchaseWelcome(purchaseId: string, status: "sent" | "failed" | "not_needed"): Promise<void>;
  /** Product keys of the add-ons bought in the same checkout as this purchase (not refunded). */
  purchaseAddonKeys(purchaseId: string): Promise<string[]>;
  /** How the person pays for the club and for the Inner Circle: 'yearly' only when it renews. With a purchase, what was bought in it is told by that purchase. */
  billing(personId: string, purchaseId?: string): Promise<Billing>;
  /** The person's purchase welcome that last changed (claimed ones only: pending, sent, failed or not needed), or null. */
  latestPurchaseWelcome(personId: string): Promise<{ status: "pending" | "sent" | "failed" | "not_needed"; attempts: number; at: string | null } | null>;
  /**
   * Claim purchase welcomes left 'due' (a webhook that recorded the purchase and stopped before
   * its welcome): recorded between a day and five minutes before `now`, their last Stripe event
   * processed, access granted. The same atomic 'due' -> 'pending' claim as claimPurchaseWelcome.
   */
  claimDuePurchaseWelcomes(limit: number, now: Date): Promise<{ purchaseId: string; personId: string; createdAt: string }[]>;
  /** Use the token and open a chat session (hash of the cookie value) in one transaction. */
  redeem(tokenHash: string, sessionHash: string, expiresAt: Date): Promise<RedeemResult>;
}

/** The entitlement the BSC Inner Circle add-on grants (product 'bsc-inner-circle'). */
export const INNER_CIRCLE_KEY = "bsc-inner-circle";

/**
 * Did this buyer also take the BSC Inner Circle add-on? The webhook records the add-on and grants
 * it before the welcome runs (same request, after handleStripeEvent), so this is already true when
 * the one welcome for that checkout goes out (welcomeVersionFor picks Email 02 by it).
 */
export async function hasInnerCircle(store: Pick<WelcomeStore, "accessKeys">, email: string): Promise<boolean> {
  return (await store.accessKeys(email)).includes(INNER_CIRCLE_KEY);
}

type PaidRow = Pick<MemberPurchase, "id" | "parent_purchase_id" | "kind" | "product_key" | "status" | "created_at" | "current_period_end" | "cancel_at_period_end" | "refunded" | "dispute_hold">;

/** How the club and the Inner Circle are paid, from the purchases that give a person access now (not one refunded, charged back or ended). What was bought in `purchaseId` (or as an add-on to it) goes by that checkout. */
export function billingOf(rows: PaidRow[], purchaseId?: string): Billing {
  const pays = (key: string): Pays => {
    const all = rows.filter((row) => row.product_key === key && purchaseAccess(row, { access_days: null }, new Date()).active);
    const here = all.filter((row) => purchaseId && (row.id === purchaseId || row.parent_purchase_id === purchaseId));
    const mine = here.length > 0 ? here : all;
    // Someone who also paid once keeps it for good, so it does not have to renew.
    if (mine.some((row) => row.kind !== "subscription")) return "one_time";
    if (mine.length === 0) return "none";
    return mine.every((row) => row.cancel_at_period_end) ? "ending" : "yearly";
  };
  return { club: pays("booker-stock-club"), innerCircle: pays(INNER_CIRCLE_KEY) };
}

export const newWelcomeToken = () => randomBytes(32).toString("base64url");
export const welcomeTokenHash = (token: string) => createHash("sha256").update(token).digest("hex");
/** The Stripe name, if it works as a chat name, to fill in the name box. */
export const suggestedName = (name: string | null | undefined) => chatName(name ?? "") ?? "";

export async function issueWelcomeToken(store: WelcomeStore, person: Pick<MemberPerson, "id" | "email">, purpose: WelcomeToken["purpose"], sessionId: string | null = null, now = new Date()) {
  const token = newWelcomeToken();
  await store.insertToken({
    person_id: person.id,
    email: person.email,
    token_hash: welcomeTokenHash(token),
    purpose,
    checkout_session_id: purpose === "checkout" ? sessionId : null,
    expires_at: new Date(now.getTime() + (purpose === "checkout" ? CHECKOUT_TOKEN_TTL_MS : WELCOME_TTL_MS)).toISOString(),
  });
  return token;
}

export type TokenState = { state: "ready"; token: WelcomeToken } | { state: "used" | "expired"; token: WelcomeToken } | { state: "invalid" };

/** What a link is, without using it up (the welcome page's GET). */
export async function welcomeTokenState(store: WelcomeStore, token: unknown, now = new Date()): Promise<TokenState> {
  if (!validWelcomeToken(token)) return { state: "invalid" };
  const row = await store.tokenByHash(welcomeTokenHash(token));
  if (!row) return { state: "invalid" };
  if (row.consumed_at) return { state: "used", token: row };
  if (Date.parse(row.expires_at) <= now.getTime()) return { state: "expired", token: row };
  return { state: "ready", token: row };
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** Zero-width non-joiner + no-break space pairs after the preheader, so body text stays out of the inbox preview. */
const PREHEADER_PADDING = "&zwnj;&nbsp;".repeat(90);
/** Liz's "Preview" line (both versions): the hidden preheader. */
/** Email 02's preview line (Liz, 12-18 final). */
export const WELCOME_PREHEADER = "We\u2019ve got some pretty cool things planned for 2027.";
/** Email 01's preview line (Liz, 12-18 final). */
export const CLUB_WELCOME_PREHEADER = "Your membership is ready. Here\u2019s where to get started.";
/** Sender display name on both welcomes (address stays MEMBERS_FROM_EMAIL's). One line to change. */
export const WELCOME_FROM_NAME = "Rob Booker";
export const SUPPORT_EMAIL = "support@robbooker.com";

/** 'club': the $1 club only (Liz's Email 01). 'inner-circle': club + the Inner Circle add-on (Email 02). */
export type WelcomeVersion = "club" | "inner-circle";
type Pays = "one_time" | "yearly" | "ending" | "none";
/** How they pay for each: once (bought before January 1, 2027), every year, for this year only (renewal canceled), or no purchase on file (given by hand). Someone can hold the club for good and pay for the Inner Circle every year. Only the lines about the price differ. */
export type Billing = { club: Pays; innerCircle: Pays };
export const PAID_ONCE: Billing = { club: "one_time", innerCircle: "one_time" };
export const PAID_YEARLY: Billing = { club: "yearly", innerCircle: "yearly" };

/** A line of copy: plain parts, bold (<strong>) parts and text links. */
export type Rich = (string | { b: string } | { a: string; href: string })[];

/** Liz's final Email 01 list (12-18), with the dates Rob confirmed. Also on the club welcome pages. */
const CLUB_ITEMS: Rich[] = [
  [{ b: "The #1 Stock of the Day." }, " My top stock to watch before the market opens, every trading day."],
  [{ b: "The #1 Short of the Day." }, " For those of you interested in short selling."],
  [{ b: "Real-Time Alerts." }, " Delivered to your devices through the Booker App."],
  [{ b: "Monday Morning Live Webinars." }, " Join me every Monday at 8 AM Eastern before the market opens."],
  [{ b: "Complete Training Library." }, " Learn my trading system, including entries, exits, risk management and trade selection. Available January 1."],
  [{ b: "My Trading Indicator." }, " Install and use the same indicator I use to plan my trades. Available now in the Booker App."],
  [{ b: "The $5,000 Project." }, " Follow along as I trade $5,000 of my own money. The wins, the losses, the mistakes. All of it. We get started January 10."],
  [{ b: "January 30\u201331 Online Trading Workshop." }, " I\u2019ll spend two days teaching you my trading systems and giving you a first look at some new ones I\u2019m working on. If you can\u2019t make it, you\u2019ll get the recording. More details coming January 10."],
];

const INNER_CIRCLE_ITEMS: Rich[] = [
  [{ b: "Monthly Trading Masterclasses." }, " Each month, I\u2019ll take you deeper into my trading strategies, beginning with our January 30\u201331 online workshop. More details coming January 10."],
  [{ b: "Monthly Members-Only Q&A." }, " Bring your trading questions and let\u2019s talk through them together. Our first session is Saturday, January 16, at 10 AM Eastern. You\u2019ll receive the join link one week before the session."],
  [{ b: "Big Trades Monthly Newsletter." }, " Follow my research into stocks I believe have the potential for significant moves. The first issue arrives January 1."],
  [{ b: "Two-Day Live Trading Conference." }, " Join me in person on December 4\u20135, 2027, for an entire weekend dedicated to becoming a better trader. More details coming in April."],
  [{ b: "Live Conference Streaming." }, " If you can\u2019t make it in person, you can attend the entire conference online."],
  [{ b: "Full Conference Recordings." }, " Revisit every session and learn at your own pace."],
];

/** A block of a letter from Rob: a paragraph (with bold parts), a bold line, a list under a bold lead, a text link, the sign-off. */
export type Block =
  | { p: Rich }
  | { strong: string }
  | { list: Rich[]; lead: string }
  | { link: string; href: string }
  | { optOut: string; optOutLink: string; href: string }
  | { details: { name: string; price: string }[]; total?: string; terms: string }
  | { signOff: true };

export type Letter = {
  preheader: string;
  /** The gold "Inner Circle" label under the Booker Stock Club heading (Inner Circle emails). */
  innerCircle: boolean;
  /** Before the button. */
  top: Block[];
  button: { label: string; textLabel: string; href: string };
  /** After the button, down to the sign-off and any P.S. */
  body: Block[];
  /** The one-time link's seven-day note (club sign-in links only). */
  linkNote: boolean;
  /** "If you did not make this purchase..." (purchase emails); left out when null. */
  notYou: string | null;
  /** The promotional opt-out as a small footer line (member updates); the welcomes leave it out. */
  footerOptOut?: { line: string; link: string; href: string } | null;
};

/** Liz's risk disclosure (12-18): small italic text, the last line of the footer on all three emails. */
export const RISK_DISCLOSURE =
  "Trading involves substantial risk of loss and is not suitable for all investors. Past performance is not indicative of future results. All information provided is for educational and informational purposes only and should not be construed as investment advice.";
const LINK_NOTE = "Your personal sign-in link is valid for seven days and can be used once. You can request a new link if needed.";
const LOVE = "I love the heck out of you,";
const SIGNATURE = "Rob";
const plainRich = (line: Rich) => line.map((part) => (typeof part === "string" ? part : "b" in part ? part.b : `${part.a} (${part.href})`)).join("");
// Typographic characters as HTML entities, so the body reads right whatever charset a mail client assumes.
const ent = (value: string) => escapeHtml(value).replace(/\u2019/g, "&rsquo;").replace(/\u2192/g, "&rarr;").replace(/\u2013/g, "&ndash;");
const richHtml = (line: Rich) =>
  line.map((part) => (typeof part === "string" ? ent(part) : "b" in part ? `<strong>${ent(part.b)}</strong>` : `<a href="${escapeHtml(part.href)}" style="color:#9b2c26">${ent(part.a)}</a>`)).join("");
const P = '<p style="margin:0 0 14px;font-size:16px;line-height:1.55">';
/** Section headings: a little larger, with room above, so the email scans easily (Liz, 12-18). */
const H = '<p style="margin:24px 0 10px;font-size:18px;line-height:1.35;color:#17211f">';
/** The header: the website's burgundy for the title, the Inner Circle gold (product image) for the label. */
const BURGUNDY = "#9b2c26";
const GOLD = "#8a6a24";

const DETAILS_HEADING = "Membership details";

function blockText(block: Block): string {
  if ("details" in block)
    return ["---", "", DETAILS_HEADING, ...block.details.map((row) => `${row.name}: ${row.price}`), ...(block.total ? [`Total annual membership: ${block.total}`] : []), "", block.terms].join("\n");
  if ("optOut" in block) return `${block.optOut} ${block.optOutLink}: ${block.href}`;
  if ("p" in block) return plainRich(block.p);
  if ("strong" in block) return block.strong;
  if ("list" in block) return `${block.lead}\n${block.list.map((item) => `- ${plainRich(item)}`).join("\n")}`;
  if ("link" in block) return `${block.link.replace(/ \u2192$/, "")}: ${block.href}`;
  return `${LOVE}\n${SIGNATURE}`;
}

function blockHtml(block: Block): string {
  if ("details" in block) {
    const rule = '<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 18px">';
    const line = (name: string, price: string, bold = false) =>
      `<tr><td style="padding:0 12px 12px 0">${bold ? `<strong>${ent(name)}</strong>` : ent(name)}</td><td align="right" style="padding:0 0 12px;white-space:nowrap">${bold ? `<strong>${ent(price)}</strong>` : ent(price)}</td></tr>`;
    const table = (rows: string) => `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="font-family:Georgia,serif;font-size:16px;line-height:1.55;color:#17211f">${rows}</table>`;
    const prices = block.details.length === 1 ? `${P}${ent(`${block.details[0].name}: ${block.details[0].price}`)}</p>` : table(block.details.map((row) => line(row.name, row.price)).join(""));
    return `<div style="margin:24px 0 0">${rule}</div>
${P}<strong>${DETAILS_HEADING}</strong></p>
${prices}${block.total ? `\n${rule.replace("margin:0 0 18px", "margin:4px 0 16px")}\n${table(line("Total annual membership", block.total, true))}` : ""}
<p style="margin:0 0 14px;font-size:14px;line-height:1.5">${ent(block.terms)}</p>`;
  }
  if ("optOut" in block)
    return `<p style="margin:0 0 14px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#53605a">${ent(block.optOut)} <a href="${escapeHtml(block.href)}" style="color:#53605a">${ent(block.optOutLink)}</a>.</p>`;
  if ("p" in block) return `${P}${richHtml(block.p)}</p>`;
  if ("strong" in block) return `${H}<strong>${ent(block.strong)}</strong></p>`;
  if ("list" in block)
    return `${H}<strong>${ent(block.lead)}</strong></p>\n<ul style="margin:0 0 18px;padding:0 0 0 22px;font-size:16px;line-height:1.55">\n${block.list.map((item) => `<li style="margin:0 0 12px">${richHtml(item)}</li>`).join("\n")}\n</ul>`;
  if ("link" in block) return `${P}<a href="${escapeHtml(block.href)}" style="color:#9b2c26"><strong>${ent(block.link)}</strong></a></p>`;
  return `${P}${ent(LOVE)}<br>${ent(SIGNATURE)}</p>`;
}

/** Rob's letter in the cream card with the orange button (Liz's design), as text and HTML. */
export function renderLetter(letter: Letter): { text: string; html: string } {
  const link = letter.button.href;
  const fallback = "If the button doesn\u2019t work, copy this address into your browser:";
  const text = [
    ...letter.top.map(blockText),
    `${letter.button.textLabel}: ${link}`,
    ...letter.body.map(blockText),
    "---",
    ...(letter.linkNote ? [LINK_NOTE] : []),
    `${fallback} ${link}`,
    `Need help? Contact ${SUPPORT_EMAIL}.`,
    ...(letter.notYou ? [letter.notYou] : []),
    ...(letter.footerOptOut ? [`${letter.footerOptOut.line} ${letter.footerOptOut.link}: ${letter.footerOptOut.href}`] : []),
    RISK_DISCLOSURE,
  ].join("\n\n");
  const html = `<!doctype html><html><body style="margin:0;padding:0;background:#fff4e8">
<span style="display:none !important;visibility:hidden;mso-hide:all;font-size:1px;line-height:1px;color:#fff4e8;max-height:0;max-width:0;opacity:0;overflow:hidden">${ent(letter.preheader)}${PREHEADER_PADDING}</span>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="background:#fff4e8;padding:32px 12px"><tr><td align="center">
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" style="max-width:520px;background:#fffaf3;border:1px solid #dbc4b4;border-radius:4px">
<tr><td style="padding:32px 32px 8px;font-family:Georgia,serif;color:#17211f">
<p style="margin:0 0 ${letter.innerCircle ? "8px" : "18px"};text-align:center;font-size:26px;line-height:1.2;font-weight:700;letter-spacing:0.5px;color:${BURGUNDY}">Booker Stock Club</p>
${letter.innerCircle ? `<p style="margin:0 0 18px;text-align:center;font-family:Helvetica,Arial,sans-serif;font-size:12px;font-weight:700;letter-spacing:3px;text-transform:uppercase;color:${GOLD}">Inner Circle</p>` : ""}
<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 24px">
${letter.top.map(blockHtml).join("\n")}
</td></tr>
<tr><td style="padding:10px 32px 28px">
<a href="${escapeHtml(link)}" style="display:inline-block;background:${BURGUNDY};color:#ffffff;font-family:Helvetica,Arial,sans-serif;font-size:16px;font-weight:700;text-decoration:none;padding:14px 26px;border-radius:8px">${ent(letter.button.label)}</a>
</td></tr>
<tr><td style="padding:0 32px 14px;font-family:Georgia,serif;color:#17211f">
${letter.body.map(blockHtml).join("\n")}
</td></tr>
<tr><td style="padding:0 32px 28px;font-family:Helvetica,Arial,sans-serif;font-size:13px;line-height:1.5;color:#53605a">
<hr style="border:none;border-top:1px solid #dbc4b4;margin:0 0 18px">
${letter.linkNote ? `<em>${ent(LINK_NOTE)}</em><br><br>\n` : ""}${ent(fallback)}<br><a href="${escapeHtml(link)}" style="color:#53605a;word-break:break-all">${escapeHtml(link)}</a><br><br>
Need help? Contact <a href="mailto:${SUPPORT_EMAIL}" style="color:#53605a">${SUPPORT_EMAIL}</a>.<br><br>
${letter.notYou ? `${ent(letter.notYou)}<br><br>\n` : ""}${letter.footerOptOut ? `${ent(letter.footerOptOut.line)} <a href="${escapeHtml(letter.footerOptOut.href)}" style="color:#53605a">${ent(letter.footerOptOut.link)}</a>.<br><br>\n` : ""}<em style="font-size:12px">${ent(RISK_DISCLOSURE)}</em>
</td></tr></table></td></tr></table></body></html>`;
  return { text, html };
}

const helloLine = (name: string | null) => {
  const first = (name ?? "").trim().split(/\s+/)[0]?.slice(0, 40) ?? "";
  return first ? `Hi ${first},` : "Hi there,";
};
const signInButton = (kind: WelcomeKind, href: string) =>
  kind === "club"
    ? { label: "Enter the Booker Stock Club \u2192", textLabel: "Enter the Booker Stock Club", href }
    : { label: "Sign in with your Rob Booker account", textLabel: "Sign in with your Rob Booker account", href };
const LONGBOARD_LINK_LINE = "Click below and sign in with your Rob Booker account as you always do, using this email address.";

/** The Inner Circle upgrade page, from the club welcome's P.S. (src=email, so upgrades from the email are counted apart). */
export const upgradeLinkFromEmail = () => `${chatUrl()}${UPGRADE_PATH}?src=email`;

/** The small line under the P.S. (Liz, 12-18): the promotional-email opt-out. */
export const PROMO_OPT_OUT_LINE = "Don\u2019t want offers like this?";
export const PROMO_OPT_OUT_LINK = "Unsubscribe from promotional emails";

/** The member's promotional opt-out links (signed member id, no email), or null when the server secret is missing. */
export type PromoUnsubscribeLinks = { url: string; oneClickUrl: string };
export function promoUnsubscribeLinks(personId: string, secret: string | undefined = process.env.SUPABASE_SERVICE_ROLE_KEY): PromoUnsubscribeLinks | null {
  const token = promoUnsubscribeToken(personId, secret);
  return token ? { url: promoUnsubscribeUrl(token, chatUrl()), oneClickUrl: promoUnsubscribeOneClickUrl(token, chatUrl()) } : null;
}

/**
 * Liz's P.S. for Email 01 (12-18, shortened): after the sign-off, a plain text link (not a
 * button), then the small promotional opt-out line.
 */
function innerCirclePs(unsubscribe: PromoUnsubscribeLinks, now: Date): Block[] {
  const { yearly, upgradePrice } = clubPricing(now);
  return [
    { p: ["P.S. With the Inner Circle, you can join my monthly masterclasses and Q&A sessions, and attend our two-day trading conference."] },
    { p: [yearly ? `It\u2019s an additional ${upgradePrice}.` : `It\u2019s ${upgradePrice}. One time.`] },
    { link: "Upgrade to the Inner Circle \u2192", href: upgradeLinkFromEmail() },
    { optOut: PROMO_OPT_OUT_LINE, optOutLink: PROMO_OPT_OUT_LINK, href: unsubscribe.url },
  ];
}

/**
 * Liz, 12-30: what a yearly buyer pays and how to stop it, in its own section under Rob's letter
 * instead of in his words. Someone who pays for one of the two once sees that beside the yearly
 * price. Nothing for someone who paid once for everything here: their letter says so itself.
 */
function membershipDetails(billing: Billing, holds: { club: boolean; innerCircle: boolean }): Block[] {
  const rows = [
    ...(holds.club ? [{ name: "Booker Stock Club", access: "Booker Stock Club", pays: billing.club, price: "$99/year" }] : []),
    ...(holds.innerCircle ? [{ name: "Inner Circle upgrade", access: "Inner Circle", pays: billing.innerCircle, price: "$299/year" }] : []),
  ].filter((row) => row.pays !== "none");
  const yearly = rows.filter((row) => row.pays === "yearly");
  if (rows.every((row) => row.pays === "one_time")) return [];
  const renews = yearly.some((row) => row.name === "Booker Stock Club") ? "membership" : "Inner Circle membership";
  return [
    {
      details: rows.map((row) => ({ name: row.name, price: { yearly: row.price, ending: "renewal canceled", one_time: "one-time payment", none: "" }[row.pays] })),
      ...(yearly.length === 2 ? { total: "$398/year" } : {}),
      terms:
        yearly.length > 0
          ? `Your ${renews} renews automatically each year unless canceled. To cancel your renewal, email ${SUPPORT_EMAIL}.`
          : `You keep your ${rows.some((row) => row.pays === "one_time") ? `${rows.find((row) => row.pays === "ending")!.access} ` : ""}access until the end of the year you paid for. Questions? Email ${SUPPORT_EMAIL}.`,
    },
  ];
}

/**
 * The welcome email (Liz's copy, 12-18), a personal note from Rob. version: 'club' (Email 01) or
 * 'inner-circle' (Email 02, the club list plus the Inner Circle list). kind: 'club' carries the
 * one-tap link (works once, for 7 days); 'longboard' signs in with the Rob Booker account (no
 * one-time link, so no seven-day line). opts.ps: Email 01's Inner Circle P.S. (never on Email 02),
 * only with opts.promoUnsubscribe (its opt-out line, and the RFC 8058 List-Unsubscribe headers,
 * which opt out of promotional email only). opts.billing: how this buyer pays. The P.S. names the
 * price the upgrade page asks at opts.now.
 */
export function welcomeEmail(
  kind: WelcomeKind,
  link: string,
  name: string | null,
  version: WelcomeVersion = "club",
  opts: { ps?: boolean; promoUnsubscribe?: PromoUnsubscribeLinks | null; billing?: Billing; now?: Date } = {},
): Omit<Mail, "to"> {
  const ic = version === "inner-circle";
  const billing = opts.billing ?? PAID_ONCE;
  const details = membershipDetails(billing, { club: true, innerCircle: ic });
  // Rob's lines about paying once are only for someone who did, for everything this letter lists.
  const paidOnce = billing.club === "one_time" && (!ic || billing.innerCircle === "one_time");
  const ps = !ic && opts.ps === true && opts.promoUnsubscribe ? opts.promoUnsubscribe : null;
  const { text, html } = renderLetter({
    preheader: ic ? WELCOME_PREHEADER : CLUB_WELCOME_PREHEADER,
    innerCircle: ic,
    top: [
      { p: [helloLine(name)] },
      { p: ["I\u2019m really happy to have you in the ", { b: ic ? "Booker Stock Club Inner Circle!" : "Booker Stock Club!" }] },
      { p: [ic ? "We\u2019ve got a lot to look forward to together." : "I\u2019ve got some pretty cool stuff waiting for you inside."] },
      { p: [kind === "club" ? "Here\u2019s your personal link to get in. No password needed." : LONGBOARD_LINK_LINE] },
    ],
    button: signInButton(kind, link),
    body: [
      { strong: "Where to get started" },
      { p: ["I\u2019d start in the Booker Stock Club room inside the Booker App. That\u2019s where I\u2019ll be sharing the stocks I\u2019m watching every trading morning."] },
      ...(ic ? [{ p: ["You can also use Integrated Brokerage Trading to connect your TradeZero account directly to the Booker App."] } as Block] : []),
      // Email 02: the Inner Circle benefits first, so they see what they unlocked (Liz, 12-18).
      ...(ic
        ? [
            { lead: "Your Inner Circle membership", list: INNER_CIRCLE_ITEMS },
            { lead: "And here\u2019s everything included in your Booker Stock Club membership:", list: CLUB_ITEMS },
          ]
        : [{ lead: "Here\u2019s what\u2019s included in your membership:", list: CLUB_ITEMS }]),
      ...(!paidOnce
        ? [ic ? "We\u2019re going to have a lot of fun together." : "I\u2019m looking forward to spending some time with you!"]
        : ic
        ? ["Your Booker Stock Club membership and Inner Circle upgrade are both one-time payments.", "No monthly fees. No annual renewal.", "We\u2019re going to have a lot of fun together."]
        : ["And all of that for a dollar.", "One time. Period.", "No monthly fees. No annual renewal.", "I\u2019m looking forward to spending some time with you!"]
      ).map((line): Block => ({ p: [line] })),
      { signOff: true },
      ...(ps ? innerCirclePs(ps, opts.now ?? new Date()) : []),
      ...details,
    ],
    linkNote: kind === "club",
    notYou: "If you did not make this purchase, you can disregard this email.",
  });
  const subject = ic ? "Welcome to the Booker Stock Club Inner Circle!" : "Welcome to the Booker Stock Club!";
  const tag = `${ic ? "inner-circle" : "club"}-welcome${kind === "longboard" ? "-longboard" : ""}`;
  const headers = ps ? { "List-Unsubscribe": `<${ps.oneClickUrl}>`, "List-Unsubscribe-Post": "List-Unsubscribe=One-Click" } : undefined;
  return { subject, text, html, tag, fromName: WELCOME_FROM_NAME, ...(headers ? { headers } : {}) };
}

export const UPGRADE_PREHEADER = "Here are a few dates to put on your calendar.";

/**
 * Email 03 (Liz, 12-18): an existing club member bought the Inner Circle upgrade. kind 'club': a
 * fresh one-tap sign-in link for their account; 'longboard': sign in with the Rob Booker account.
 */
export function upgradeEmail(kind: WelcomeKind, link: string, name: string | null, billing: Billing = PAID_ONCE): Omit<Mail, "to"> {
  const details = membershipDetails(billing, { club: false, innerCircle: true });
  const { text, html } = renderLetter({
    preheader: UPGRADE_PREHEADER,
    innerCircle: true,
    top: [
      { p: [helloLine(name)] },
      { p: ["I\u2019m really happy you\u2019ve decided to join me in the ", { b: "Inner Circle!" }] },
      { p: ["We\u2019ve got some pretty cool things planned for 2027."] },
      { p: [kind === "club" ? "Here\u2019s your personal link to get back into the Booker App. No password needed." : LONGBOARD_LINK_LINE] },
    ],
    button: signInButton(kind, link),
    body: [
      { lead: "Your Inner Circle membership", list: INNER_CIRCLE_ITEMS },
      { p: ["If you haven\u2019t connected your TradeZero account yet, you can do that through the Trading Desk inside the Booker App."] },
      { p: ["And, of course, you still have everything that comes with your Booker Stock Club membership."] },
      ...(billing.innerCircle === "one_time" ? ["Your Inner Circle upgrade is a one-time payment.", "No monthly fees. No annual renewal."] : []).map((line): Block => ({ p: [line] })),
      { p: ["We\u2019re going to have a lot of fun together."] },
      { signOff: true },
      ...details,
    ],
    linkNote: kind === "club",
    notYou: "If you did not make this purchase, you can disregard this email.",
  });
  return { subject: "You\u2019re in the Inner Circle!", text, html, tag: `inner-circle-upgrade${kind === "longboard" ? "-longboard" : ""}`, fromName: WELCOME_FROM_NAME };
}

/** A list item for the web pages: the bold name, then the sentence (the email's wording). */
export type MembershipItem = { title: string; detail: string };
const pageItems = (items: Rich[]): MembershipItem[] =>
  items.map((item) => ({ title: plainRich(item.filter((part) => typeof part !== "string")), detail: plainRich(item.filter((part) => typeof part === "string")).trim() }));

/**
 * Where a one-tap sign-in link may land instead of the club room (member update emails): whole
 * exact paths only, so nothing off-site or unexpected can ride along (anything else is null: the
 * club room as always).
 */
export const WELCOME_NEXT_ALLOWED: readonly string[] = ["/chat?page=free-willy"];
export function parseWelcomeNext(value: unknown): string | null {
  return typeof value === "string" && WELCOME_NEXT_ALLOWED.includes(value) ? value : null;
}
/** The one-tap link that lands on `next` (an allowed path) after signing in; any other `next` gives the plain link. */
export const welcomeLinkTo = (token: string, next: string) => (parseWelcomeNext(next) ? `${welcomeLink(token)}&next=${encodeURIComponent(next)}` : welcomeLink(token));
/** The Rob Booker account sign-in that returns to `next`. */
export const longboardSignInLinkTo = (next: string) => `${chatUrl()}/login?next=${encodeURIComponent(parseWelcomeNext(next) ?? CLUB_PATH)}`;

/** Rob's eight Booker Stock Club items (Email 01's list), for the club's web pages. */
export function clubItems(): MembershipItem[] {
  return pageItems(CLUB_ITEMS);
}

/** The seven Inner Circle items (Email 02's list), for the upgrade page and the club's web pages. */
export function innerCircleItems(): MembershipItem[] {
  return pageItems(INNER_CIRCLE_ITEMS);
}

/** The upgrade page from inside the app (src=app). */
export const UPGRADE_LINK_FROM_APP = `${UPGRADE_PATH}?src=app`;

/**
 * What the club's web pages add under the club list, for a person they know (welcome token,
 * checkout session or sign-in): the Inner Circle list for a holder, the upgrade link for a
 * club-only member, nothing for anyone else or an unknown visitor.
 */
export function membershipExtras(keys: readonly string[] | null): { innerCircle: MembershipItem[] | null; upgradeHref: string | null } {
  if (!keys) return { innerCircle: null, upgradeHref: null };
  if (keys.includes(INNER_CIRCLE_KEY)) return { innerCircle: innerCircleItems(), upgradeHref: null };
  return { innerCircle: null, upgradeHref: keys.includes("club-room") ? UPGRADE_LINK_FROM_APP : null };
}

/** Which welcome this person gets: Email 02 when they hold the Inner Circle entitlement, else Email 01. */
export async function welcomeVersionFor(store: Pick<WelcomeStore, "accessKeys">, email: string): Promise<WelcomeVersion> {
  return (await hasInnerCircle(store, email)) ? "inner-circle" : "club";
}

/**
 * psOn: tests only, to send with the P.S. switched on or off (defaults to WELCOME_PS_ON).
 * unsubscribeSecret: tests only, the opt-out link's signing secret (defaults to SUPABASE_SERVICE_ROLE_KEY).
 */
type SendDeps = { mailer?: Mailer; now?: () => Date; psOn?: boolean; unsubscribeSecret?: string };

/**
 * Liz, 12-18: the P.S. is on, with members' own promotional opt-out (the line under it, and
 * List-Unsubscribe). Set false here to hold it again (the copy and the opt-out check stay ready).
 */
export const WELCOME_PS_ON = true;

/** Email 01's Inner Circle P.S.: only on the club version, and not for someone who opted out of promotions. */
export async function welcomePs(store: Pick<WelcomeStore, "promoOptedOut">, email: string, version: WelcomeVersion, on: boolean = WELCOME_PS_ON): Promise<boolean> {
  if (!on || version !== "club") return false;
  try {
    return !(await store.promoOptedOut(email));
  } catch (error) {
    // Never let the opt-out read break the welcome: without an answer, leave the P.S. out.
    console.error(`welcome P.S. opt-out read failed, P.S. left out: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    return false;
  }
}

/**
 * Email 03 for an Inner Circle upgrade purchase, once per purchase (claimed on the purchase row,
 * so a resent webhook sends nothing). Goes to the member's own email with a fresh one-tap link (or
 * the Rob Booker sign-in for a Rob Booker account). Never throws; a failed send is recorded on the
 * purchase and logged for a hand resend.
 */
export async function deliverUpgradeEmail(store: WelcomeStore, purchaseId: string, deps: SendDeps = {}): Promise<"sent" | "failed" | "skipped"> {
  const person = await store.claimUpgradeEmail(purchaseId).catch(() => null);
  if (!person) return "skipped";
  return sendUpgradeClaimed(store, purchaseId, person, deps);
}

/** A purchase welcome that failed is retried once, this long after; one stuck in 'pending', this long after. */
export const PURCHASE_WELCOME_RETRY_MS = 2 * 60 * 1000;
export const PURCHASE_WELCOME_STUCK_MS = 10 * 60 * 1000;

/** Email 03 stuck in 'pending' this long (a run that stopped between claim and send) is retried. */
export const UPGRADE_EMAIL_STUCK_MS = 10 * 60 * 1000;

/**
 * Email 03s stuck in 'pending' over 10 minutes: logged and sent again. Idempotent: the row is
 * re-claimed atomically (one sweep wins), and the send carries a Resend Idempotency-Key per
 * purchase, so one that did go out within 24 hours is not delivered twice. 'failed' ones are only
 * logged at the time (no automatic retry).
 */
export async function retryUpgradeEmails(store: WelcomeStore, limit = 5, deps: SendDeps = {}) {
  const now = deps.now?.() ?? new Date();
  const stuck = await store.claimStuckUpgradeEmails(limit, new Date(now.getTime() - UPGRADE_EMAIL_STUCK_MS)).catch(() => []);
  const results: ("sent" | "failed")[] = [];
  for (const { purchaseId, person } of stuck) {
    console.warn(`inner circle upgrade email for purchase ${purchaseId} was stuck in pending over 10 minutes; sending again`);
    results.push(await sendUpgradeClaimed(store, purchaseId, person, deps));
  }
  return results;
}

async function sendUpgradeClaimed(store: WelcomeStore, purchaseId: string, person: MemberPerson, deps: SendDeps): Promise<"sent" | "failed"> {
  const now = deps.now?.() ?? new Date();
  try {
    const kind: WelcomeKind = (await store.isLongboardEmail(person.email)) ? "longboard" : "club";
    const link = kind === "club" ? welcomeLink(await issueWelcomeToken(store, person, "email", null, now)) : longboardSignInLink();
    const sent = await (deps.mailer ?? resendMailer)({ to: person.email, ...upgradeEmail(kind, link, person.name, await store.billing(person.id, purchaseId)), idempotencyKey: `inner-circle-upgrade-${purchaseId}` });
    await store.finishUpgradeEmail(purchaseId, sent.ok ? "sent" : "failed");
    if (!sent.ok) console.error(`inner circle upgrade email for purchase ${purchaseId} failed: ${sent.error ?? "send_failed"}`);
    return sent.ok ? "sent" : "failed";
  } catch (error) {
    await store.finishUpgradeEmail(purchaseId, "failed").catch(() => {});
    console.error(`inner circle upgrade email for purchase ${purchaseId} failed: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    return "failed";
  }
}

/**
 * Send a claimed ('pending') welcome and record how it went on the person. Never throws.
 * purchase: the welcome of one purchase (always sent, also to a buyer with a chat account): the
 * version is what that checkout bought (Email 02 with the Inner Circle add-on, else Email 01), and
 * the send carries the purchase's Resend Idempotency-Key.
 */
async function sendClaimed(store: WelcomeStore, person: MemberPerson, force: boolean, deps: SendDeps, purchase?: { id: string; version: WelcomeVersion; idempotencyKey: string }): Promise<WelcomeStatus> {
  const now = deps.now?.() ?? new Date();
  let kind: WelcomeKind | null = null;
  try {
    // Already has a chat account (signed up with a code first): nothing to send unless an admin asks.
    if (person.chat_account_id && !force) {
      await store.finish(person.id, { welcome_status: "not_needed" });
      return "not_needed";
    }
    kind = (await store.isLongboardEmail(person.email)) ? "longboard" : "club";
    if (kind === "club" && !(await store.hasAccess(person.email))) {
      await store.finish(person.id, { welcome_status: "not_needed", welcome_error: "no_access" });
      return "not_needed";
    }
    // One welcome per buyer: the Inner Circle version replaces the club one, never adds to it. The
    // webhook grants the add-on before the welcome runs, so a club + Inner Circle buyer is already
    // recognized here.
    const version = purchase?.version ?? (await welcomeVersionFor(store, person.email));
    // A purchase's Email 01 for someone who already holds the Inner Circle: no P.S. selling it.
    const holdsInnerCircle = purchase && version === "club" ? await hasInnerCircle(store, person.email) : false;
    const ps = !holdsInnerCircle && (await welcomePs(store, person.email, version, deps.psOn ?? WELCOME_PS_ON));
    // No opt-out link (server secret missing): no P.S., never a promotion without its opt-out.
    const promoUnsubscribe = ps ? promoUnsubscribeLinks(person.id, deps.unsubscribeSecret ?? process.env.SUPABASE_SERVICE_ROLE_KEY) : null;
    if (ps && !promoUnsubscribe) console.error("welcome P.S. left out: promotional unsubscribe link not configured");
    const link = kind === "club" ? welcomeLink(await issueWelcomeToken(store, person, "email", null, now)) : longboardSignInLink();
    const sent = await (deps.mailer ?? resendMailer)({
      to: person.email,
      ...welcomeEmail(kind, link, person.name, version, { ps, promoUnsubscribe, now, billing: await store.billing(person.id, purchase?.id) }),
      ...(purchase ? { idempotencyKey: purchase.idempotencyKey } : {}),
    });
    await store.finish(
      person.id,
      sent.ok
        ? { welcome_status: "sent", welcome_kind: kind, welcome_sent_at: now.toISOString(), welcome_error: null }
        : { welcome_status: "failed", welcome_kind: kind, welcome_error: (sent.error ?? "send_failed").slice(0, 300) },
    );
    return sent.ok ? "sent" : "failed";
  } catch (error) {
    await store
      .finish(person.id, { welcome_status: "failed", welcome_kind: kind, welcome_error: (error instanceof Error ? error.message : "failed").slice(0, 300) })
      .catch(() => {});
    return "failed";
  }
}

/** The first welcome for a person (from the webhook), or an admin's resend. */
export async function deliverWelcome(store: WelcomeStore, personId: string, mode: "first" | "admin", deps: SendDeps = {}): Promise<WelcomeStatus | "skipped"> {
  const person = await store.claim(personId, mode).catch(() => null);
  if (!person) return "skipped";
  return sendClaimed(store, person, mode === "admin", deps);
}

/** The Resend Idempotency-Key of a purchase's welcome: every automatic send of it shares the key, so Resend delivers one. */
export const purchaseWelcomeKey = (purchaseId: string) => `club-welcome-${purchaseId}`;

/**
 * The welcome for one purchase (from the webhook), exactly once: claimed atomically on the
 * purchase row ('due' -> 'pending'), so a resent or duplicate Stripe event, a retry of the event
 * or a second event for the same checkout sends nothing more. Sent whether or not the buyer
 * already has a chat account: a Rob Booker account gets the "sign in with your Rob Booker
 * account" link, anyone else a fresh one-tap link (it signs an existing chat account in, never
 * makes a second one). Email 02 when the checkout included the Inner Circle add-on, else Email 01.
 * Never throws.
 */
export async function deliverPurchaseWelcome(store: WelcomeStore, purchaseId: string, deps: SendDeps = {}, buyerId: string | null = null): Promise<WelcomeStatus | "skipped"> {
  let personId: string | null;
  try {
    personId = await store.claimPurchaseWelcome(purchaseId);
  } catch (error) {
    // The claim could not be made (e.g. the welcome_email_* columns are not there yet): never leave
    // the buyer with no email. Fall back to the per-person first welcome (once per person). If the
    // purchase was recorded 'due', the cron's sweep sees the person already welcomed and only marks it.
    console.error(`welcome claim for purchase ${purchaseId} failed, falling back to the per-person welcome: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    return buyerId ? deliverWelcome(store, buyerId, "first", deps) : "skipped";
  }
  if (!personId) return "skipped";
  return sendPurchaseClaimed(store, purchaseId, personId, deps);
}

async function sendPurchaseClaimed(store: WelcomeStore, purchaseId: string, personId: string, deps: SendDeps): Promise<WelcomeStatus> {
  let claimedPerson = false;
  try {
    const version: WelcomeVersion = (await store.purchaseAddonKeys(purchaseId)).includes(INNER_CIRCLE_KEY) ? "inner-circle" : "club";
    // The person's own welcome fields follow (Members page): 'pending' and one more attempt.
    const person = await store.claim(personId, "admin");
    if (!person) throw new Error("person_not_found");
    claimedPerson = true;
    const status = await sendClaimed(store, person, true, deps, { id: purchaseId, version, idempotencyKey: purchaseWelcomeKey(purchaseId) });
    // The person is finished first (inside sendClaimed), the purchase after it: see retryWelcomes.
    await store.finishPurchaseWelcome(purchaseId, status === "sent" || status === "not_needed" ? status : "failed");
    if (status === "failed") console.error(`welcome email for purchase ${purchaseId} failed`);
    return status;
  } catch (error) {
    const message = (error instanceof Error ? error.message : "failed").slice(0, 300);
    if (claimedPerson) await store.finish(personId, { welcome_status: "failed", welcome_error: message }).catch(() => {});
    await store.finishPurchaseWelcome(purchaseId, "failed").catch(() => {});
    console.error(`welcome email for purchase ${purchaseId} failed: ${message.slice(0, 200)}`);
    return "failed";
  }
}

/**
 * The one automatic retry of purchase welcomes: a send that failed (after two minutes), or one
 * stuck in 'pending' over ten minutes (a run that stopped between claim and finish). Re-claimed
 * atomically (one sweep wins) and sent with the same Idempotency-Key, so a welcome that did reach
 * Resend is not delivered twice. A stuck one whose person was already recorded 'sent' since the
 * claim only gets its purchase marked 'sent'.
 */
export async function retryPurchaseWelcomes(store: WelcomeStore, limit = 5, deps: SendDeps = {}) {
  const now = deps.now?.() ?? new Date();
  const due = await store.claimPurchaseWelcomeRetries(limit, now).catch((error) => {
    console.error(`purchase welcome retries could not be read: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    return [];
  });
  const results: WelcomeStatus[] = [];
  for (const { purchaseId, personId, was, since } of due) {
    if (was === "pending") {
      console.warn(`welcome email for purchase ${purchaseId} was stuck in pending over 10 minutes`);
      const person = await store.person(personId).catch(() => null);
      const sentAt = person?.welcome_status === "sent" && person.welcome_sent_at ? Date.parse(person.welcome_sent_at) : NaN;
      if (since && sentAt >= Date.parse(since)) {
        await store.finishPurchaseWelcome(purchaseId, "sent").catch(() => {});
        results.push("sent");
        continue;
      }
    }
    results.push(await sendPurchaseClaimed(store, purchaseId, personId, deps));
  }
  return results;
}

/** A purchase welcome 'left due' this long (and under a day) is swept by the cron. */
export const PURCHASE_WELCOME_DUE_MS = 5 * 60 * 1000;
export const PURCHASE_WELCOME_DUE_MAX_MS = 24 * 60 * 60 * 1000;

/**
 * The cron's sweep of purchase welcomes still 'due' five minutes after the purchase was recorded
 * (the webhook recorded and granted it, then stopped before its welcome): claimed with the same
 * atomic claim and sent once. If the person was welcomed since the purchase (the per-person
 * fallback), the purchase is only marked 'sent'.
 */
export async function sweepDuePurchaseWelcomes(store: WelcomeStore, limit = 5, deps: SendDeps = {}) {
  const now = deps.now?.() ?? new Date();
  const due = await store.claimDuePurchaseWelcomes(limit, now).catch((error) => {
    console.error(`due purchase welcomes could not be read: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    return [];
  });
  const results: WelcomeStatus[] = [];
  for (const { purchaseId, personId, createdAt } of due) {
    console.warn(`welcome email for purchase ${purchaseId} was still due over 5 minutes after the purchase; sending now`);
    const person = await store.person(personId).catch(() => null);
    const sentAt = person?.welcome_status === "sent" && person.welcome_sent_at ? Date.parse(person.welcome_sent_at) : NaN;
    if (sentAt >= Date.parse(createdAt)) {
      await store.finishPurchaseWelcome(purchaseId, "sent").catch(() => {});
      results.push("sent");
      continue;
    }
    results.push(await sendPurchaseClaimed(store, purchaseId, personId, deps));
  }
  return results;
}

/** How long after a purchase welcome last changed the per-person retry still leaves the person to it. */
export const PURCHASE_WELCOME_RECENT_MS = 3 * 60 * 1000;

/**
 * The one automatic retry of failed (or stuck) per-person welcomes (admin sends, queued re-sends
 * taken here first, and welcomes from before per-purchase welcomes). A person whose purchase
 * welcome is in flight (pending, or failed with its retry to come) or changed in the last three
 * minutes is left to the purchase's own retry, never sent from here too (a second email); their
 * claim is undone to a settled status (never left 'pending').
 */
export async function retryWelcomes(store: WelcomeStore, limit = 5, deps: SendDeps = {}) {
  const now = deps.now?.() ?? new Date();
  const due = await store.claimRetries(limit).catch(() => [] as MemberPerson[]);
  const results: WelcomeStatus[] = [];
  for (const person of due) {
    // Unknown (read failed) counts as in flight: better no retry than a second welcome.
    const latest = await store.latestPurchaseWelcome(person.id).catch(() => ({ status: "pending" as const, attempts: 0, at: null }));
    const inFlight = latest && (latest.status === "pending" || (latest.status === "failed" && latest.attempts < 2));
    const recent = latest && latest.at && now.getTime() - Date.parse(latest.at) < PURCHASE_WELCOME_RECENT_MS;
    if (latest && (inFlight || recent)) {
      await store
        .finish(person.id, latest.status === "sent" || latest.status === "not_needed" ? { welcome_status: latest.status, welcome_error: null } : { welcome_status: "failed", welcome_error: "left_to_purchase_retry" })
        .catch(() => {});
      continue;
    }
    results.push(await sendClaimed(store, person, false, deps));
  }
  return results;
}

/** welcome_error on a 'failed' person that asks for a one-time re-send of their welcome (queued by SQL). */
export const WELCOME_RESEND_REQUESTED = "resend_requested";

/**
 * Queued re-sends of the welcome email (the cron): a person set by hand to welcome_status 'failed'
 * with welcome_error 'resend_requested' gets their welcome once more, the usual version (Email 01
 * or 02, P.S. as usual) with a fresh link, also when they already have a chat account. Claiming
 * flips the row to 'pending' and clears the marker in one update, so a request is sent once; a
 * send that fails is recorded 'failed' with its real error, so it is not queued again.
 */
export async function resendQueuedWelcomes(store: WelcomeStore, limit = 15, deps: SendDeps = {}) {
  const queued = await store.claimResends(limit).catch(() => [] as MemberPerson[]);
  const results: WelcomeStatus[] = [];
  for (const person of queued) results.push(await sendClaimed(store, person, true, deps));
  return results;
}

/** After a webhook's database work is done: the welcome of each purchase it granted (once per purchase), then retry old failures. */
export async function welcomeAfterWebhook(store: WelcomeStore, purchases: Iterable<readonly [purchaseId: string, personId: string]>, deps: SendDeps = {}, upgrades: Iterable<string> = []) {
  for (const [purchaseId, personId] of purchases) await deliverPurchaseWelcome(store, purchaseId, deps, personId);
  for (const purchaseId of upgrades) await deliverUpgradeEmail(store, purchaseId, deps);
  // Purchases first: a buyer's own purchase welcome is never also retried by the per-person sweep.
  await retryPurchaseWelcomes(store, 3, deps);
  await retryWelcomes(store, 3, deps);
  await retryUpgradeEmails(store, 3, deps);
}

export type CheckoutSignIn =
  | { ok: true; personId: string; email: string }
  | { ok: false; reason: "pending" | "too_old" | "linked" | "session_used" | "no_access" | "longboard_account" };

/** May this checkout session sign its buyer in with one tap (thank-you page)? */
export async function checkoutSignIn(store: WelcomeStore, sessionId: string, now = new Date()): Promise<CheckoutSignIn> {
  const purchase = await store.checkoutPurchase(sessionId);
  if (!purchase) return { ok: false, reason: "pending" };
  if (now.getTime() - Date.parse(purchase.created_at) > CHECKOUT_SIGN_IN_WINDOW_MS) return { ok: false, reason: "too_old" };
  const person = await store.person(purchase.person_id);
  if (!person) return { ok: false, reason: "pending" };
  if (person.chat_account_id) return { ok: false, reason: "linked" };
  if (await store.checkoutSessionUsed(sessionId)) return { ok: false, reason: "session_used" };
  if (await store.isLongboardEmail(person.email)) return { ok: false, reason: "longboard_account" };
  if (!(await store.hasAccess(person.email))) return { ok: false, reason: "no_access" };
  return { ok: true, personId: person.id, email: person.email };
}

/** The welcome tables through the service-role client. */
export function supabaseWelcomeStore(db: SupabaseClient): WelcomeStore {
  const fail = (what: string, error: { message?: string } | null) => {
    if (error) throw new Error(`${what}: ${error.message ?? "failed"}`);
  };
  return {
    async claim(personId, mode) {
      const { data, error } = await db.rpc("member_welcome_claim", { p_person: personId, p_mode: mode });
      fail("welcome_claim", error);
      return (data as MemberPerson | null) ?? null;
    },
    async claimRetries(limit) {
      const { data, error } = await db.rpc("member_welcome_claim_retries", { p_limit: limit });
      fail("welcome_retries", error);
      return Array.isArray(data) ? (data as MemberPerson[]) : [];
    },
    async claimResends(limit) {
      const { data: queued, error: readError } = await db
        .from("member_people")
        .select("id")
        .eq("welcome_status", "failed")
        .eq("welcome_error", WELCOME_RESEND_REQUESTED)
        .order("welcome_updated_at", { ascending: true })
        .limit(Math.min(Math.max(Math.trunc(limit) || 0, 0), 50));
      fail("welcome_resend_read", readError);
      const ids = ((queued ?? []) as { id: string }[]).map((row) => row.id);
      if (!ids.length) return [];
      // One statement: only rows that are still queued are taken, so of two overlapping runs (or a
      // run and the automatic retry) exactly one gets each row.
      const stamp = new Date().toISOString();
      const { data, error } = await db
        .from("member_people")
        .update({ welcome_status: "pending", welcome_error: null, welcome_updated_at: stamp, updated_at: stamp })
        .in("id", ids)
        .eq("welcome_status", "failed")
        .eq("welcome_error", WELCOME_RESEND_REQUESTED)
        .select("*");
      fail("welcome_resend_claim", error);
      return (data ?? []) as MemberPerson[];
    },
    async finish(personId, fields) {
      const stamp = new Date().toISOString();
      const { error } = await db
        .from("member_people")
        .update({ ...fields, welcome_updated_at: stamp, updated_at: stamp })
        .eq("id", personId);
      fail("welcome_finish", error);
    },
    async person(id) {
      const { data, error } = await db.from("member_people").select("*").eq("id", id).maybeSingle();
      fail("person_read", error);
      return (data as MemberPerson) ?? null;
    },
    async hasAccess(email) {
      const { data, error } = await db.rpc("member_email_entitlements", { p_email: email });
      fail("access_read", error);
      return memberKeys(data).length > 0;
    },
    async accessKeys(email) {
      const { data, error } = await db.rpc("member_email_entitlements", { p_email: email });
      fail("access_read", error);
      return memberKeys(data);
    },
    isLongboardEmail: (email) => isLongboardEmail(db, email),
    async insertToken(row) {
      const { error } = await db.from("member_welcome_tokens").insert(row);
      fail("token_insert", error);
    },
    async tokenByHash(hash) {
      const { data, error } = await db.from("member_welcome_tokens").select("*").eq("token_hash", hash).maybeSingle();
      fail("token_read", error);
      return (data as WelcomeToken) ?? null;
    },
    async countTokens(by, purpose, since) {
      let query = db.from("member_welcome_tokens").select("id").eq("purpose", purpose).gt("created_at", since.toISOString());
      query = "personId" in by ? query.eq("person_id", by.personId) : query.eq("checkout_session_id", by.sessionId);
      const { data, error } = await query;
      fail("token_count", error);
      return (data ?? []).length;
    },
    async checkoutPurchase(sessionId) {
      const { data, error } = await db
        .from("member_purchases")
        .select("person_id,created_at")
        .eq("stripe_checkout_session_id", sessionId)
        .maybeSingle();
      fail("purchase_read", error);
      return (data as { person_id: string; created_at: string }) ?? null;
    },
    async checkoutSessionUsed(sessionId) {
      const { data, error } = await db
        .from("member_welcome_tokens")
        .select("id")
        .eq("checkout_session_id", sessionId)
        .gt("consumed_at", "1970-01-01T00:00:00Z") // = used (not null); the test fixture has no not.is
        .limit(1);
      fail("token_read", error);
      return (data ?? []).length > 0;
    },
    async promoOptedOut(email) {
      const { data, error } = await db
        .from("webinar_registrations")
        .select("id")
        .eq("email", email)
        .gt("unsubscribed_at", "1970-01-01T00:00:00Z") // = opted out (not null)
        .limit(1);
      fail("promo_read", error);
      if ((data ?? []).length > 0) return true;
      const member = await db
        .from("member_people")
        .select("id")
        .eq("email", email)
        .gt("promo_opted_out_at", "1970-01-01T00:00:00Z") // = opted out (not null)
        .limit(1);
      fail("promo_read", member.error);
      return (member.data ?? []).length > 0;
    },
    async claimUpgradeEmail(purchaseId) {
      const { data, error } = await db
        .from("member_purchases")
        .update({ upgrade_email_status: "pending", upgrade_email_at: new Date().toISOString() })
        .eq("id", purchaseId)
        .is("upgrade_email_status", null)
        .select("person_id");
      fail("upgrade_email_claim", error);
      const personId = ((data ?? [])[0] as { person_id?: string } | undefined)?.person_id;
      return personId ? this.person(personId) : null;
    },
    async claimStuckUpgradeEmails(limit, before) {
      const { data, error } = await db
        .from("member_purchases")
        .select("id")
        .eq("upgrade_email_status", "pending")
        .lt("upgrade_email_at", before.toISOString())
        .limit(limit);
      fail("upgrade_email_stuck_read", error);
      const claimed: { purchaseId: string; person: MemberPerson }[] = [];
      for (const { id } of (data ?? []) as { id: string }[]) {
        // Only the sweep whose update still sees it stuck takes it.
        const { data: row, error: claimError } = await db
          .from("member_purchases")
          .update({ upgrade_email_at: new Date().toISOString() })
          .eq("id", id)
          .eq("upgrade_email_status", "pending")
          .lt("upgrade_email_at", before.toISOString())
          .select("person_id");
        fail("upgrade_email_reclaim", claimError);
        const personId = ((row ?? [])[0] as { person_id?: string } | undefined)?.person_id;
        const person = personId ? await this.person(personId) : null;
        if (person) claimed.push({ purchaseId: id, person });
      }
      return claimed;
    },
    async finishUpgradeEmail(purchaseId, status) {
      const { error } = await db
        .from("member_purchases")
        .update({ upgrade_email_status: status, upgrade_email_at: new Date().toISOString() })
        .eq("id", purchaseId);
      fail("upgrade_email_finish", error);
    },
    async claimPurchaseWelcome(purchaseId) {
      // One statement: only a purchase still 'due' is taken, so one caller wins.
      const { data, error } = await db
        .from("member_purchases")
        .update({ welcome_email_status: "pending", welcome_email_attempts: 1, welcome_email_at: new Date().toISOString() })
        .eq("id", purchaseId)
        .eq("welcome_email_status", "due")
        .select("person_id");
      fail("purchase_welcome_claim", error);
      return ((data ?? [])[0] as { person_id?: string } | undefined)?.person_id ?? null;
    },
    async claimPurchaseWelcomeRetries(limit, now) {
      const claimed: { purchaseId: string; personId: string; was: "failed" | "pending"; since: string | null }[] = [];
      const max = Math.min(Math.max(Math.trunc(limit) || 0, 0), 20);
      for (const [was, ageMs] of [["failed", PURCHASE_WELCOME_RETRY_MS], ["pending", PURCHASE_WELCOME_STUCK_MS]] as const) {
        if (claimed.length >= max) break;
        const before = new Date(now.getTime() - ageMs).toISOString();
        const { data, error } = await db
          .from("member_purchases")
          .select("id,welcome_email_attempts,welcome_email_at")
          .eq("welcome_email_status", was)
          .lt("welcome_email_attempts", 2)
          .lt("welcome_email_at", before)
          .order("welcome_email_at", { ascending: true })
          .limit(max - claimed.length);
        fail("purchase_welcome_retry_read", error);
        for (const row of (data ?? []) as { id: string; welcome_email_attempts: number; welcome_email_at: string | null }[]) {
          // Only the sweep whose update still sees the row as it was read takes it.
          const { data: taken, error: claimError } = await db
            .from("member_purchases")
            .update({ welcome_email_status: "pending", welcome_email_attempts: row.welcome_email_attempts + 1, welcome_email_at: new Date().toISOString() })
            .eq("id", row.id)
            .eq("welcome_email_status", was)
            .eq("welcome_email_attempts", row.welcome_email_attempts)
            .lt("welcome_email_at", before)
            .select("person_id");
          fail("purchase_welcome_retry_claim", claimError);
          const personId = ((taken ?? [])[0] as { person_id?: string } | undefined)?.person_id;
          if (personId) claimed.push({ purchaseId: row.id, personId, was, since: row.welcome_email_at });
        }
      }
      return claimed;
    },
    async finishPurchaseWelcome(purchaseId, status) {
      const { error } = await db
        .from("member_purchases")
        .update({ welcome_email_status: status, welcome_email_at: new Date().toISOString() })
        .eq("id", purchaseId);
      fail("purchase_welcome_finish", error);
    },
    async purchaseAddonKeys(purchaseId) {
      const { data, error } = await db.from("member_purchases").select("product_key,refunded").eq("parent_purchase_id", purchaseId).neq("status", "removed");
      fail("purchase_addons_read", error);
      return ((data ?? []) as { product_key: string | null; refunded: boolean }[]).filter((row) => row.product_key && !row.refunded).map((row) => row.product_key as string);
    },
    async billing(personId, purchaseId) {
      const { data, error } = await db
        .from("member_purchases")
        .select("id,parent_purchase_id,kind,product_key,status,created_at,current_period_end,cancel_at_period_end,refunded,dispute_hold")
        .eq("person_id", personId)
        .in("product_key", ["booker-stock-club", INNER_CIRCLE_KEY]);
      fail("purchase_billing_read", error);
      return billingOf((data ?? []) as PaidRow[], purchaseId);
    },
    async latestPurchaseWelcome(personId) {
      const { data, error } = await db
        .from("member_purchases")
        .select("welcome_email_status,welcome_email_attempts,welcome_email_at")
        .eq("person_id", personId)
        .in("welcome_email_status", ["pending", "sent", "failed", "not_needed"])
        .order("welcome_email_at", { ascending: false })
        .limit(1);
      fail("purchase_welcome_read", error);
      const row = (data ?? [])[0] as { welcome_email_status: "pending" | "sent" | "failed" | "not_needed"; welcome_email_attempts: number; welcome_email_at: string | null } | undefined;
      return row ? { status: row.welcome_email_status, attempts: row.welcome_email_attempts ?? 0, at: row.welcome_email_at } : null;
    },
    async claimDuePurchaseWelcomes(limit, now) {
      const max = Math.min(Math.max(Math.trunc(limit) || 0, 0), 20);
      const { data, error } = await db
        .from("member_purchases")
        .select("id,created_at,event_ids")
        .eq("welcome_email_status", "due")
        .lt("created_at", new Date(now.getTime() - PURCHASE_WELCOME_DUE_MS).toISOString())
        .gt("created_at", new Date(now.getTime() - PURCHASE_WELCOME_DUE_MAX_MS).toISOString())
        .order("created_at", { ascending: false })
        .limit(50);
      fail("purchase_welcome_due_read", error);
      const claimed: { purchaseId: string; personId: string; createdAt: string }[] = [];
      for (const row of (data ?? []) as { id: string; created_at: string; event_ids: string[] | null }[]) {
        if (claimed.length >= max) break;
        // Its last Stripe event must be done: one that failed is Stripe's to retry (and may still add the add-on).
        const lastEvent = (row.event_ids ?? []).at(-1);
        if (!lastEvent) continue;
        const event = await db.from("member_stripe_events").select("processed_at").eq("event_id", lastEvent).maybeSingle();
        fail("purchase_welcome_due_event", event.error);
        if (!(event.data as { processed_at: string | null } | null)?.processed_at) continue;
        // Access granted by this purchase (a subscription not yet active has none).
        const access = await db.from("member_entitlements").select("id,revoked_at").eq("purchase_id", row.id);
        fail("purchase_welcome_due_access", access.error);
        if (!((access.data ?? []) as { revoked_at: string | null }[]).some((e) => !e.revoked_at)) continue;
        const { data: taken, error: claimError } = await db
          .from("member_purchases")
          .update({ welcome_email_status: "pending", welcome_email_attempts: 1, welcome_email_at: new Date().toISOString() })
          .eq("id", row.id)
          .eq("welcome_email_status", "due")
          .select("person_id");
        fail("purchase_welcome_due_claim", claimError);
        const personId = ((taken ?? [])[0] as { person_id?: string } | undefined)?.person_id;
        if (personId) claimed.push({ purchaseId: row.id, personId, createdAt: row.created_at });
      }
      return claimed;
    },
    async redeem(tokenHash, sessionHash, expiresAt) {
      const { data, error } = await db.rpc("member_redeem_welcome_token", {
        p_token_hash: tokenHash,
        p_session_hash: sessionHash,
        p_expires_at: expiresAt.toISOString(),
      });
      fail("token_redeem", error);
      return data as RedeemResult;
    },
  };
}
