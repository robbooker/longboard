import { memberReplyTo } from "@/lib/mail/replyTo";
import type { MemberDispute, MemberPurchase } from "@/lib/members/types";
import type { Mail, Mailer } from "@/lib/members/welcome";

/**
 * Chargebacks (Stripe disputes) on member purchases (Liz, 12-18). The Stripe handler
 * (stripeEvents.ts, chargeDispute) records the dispute on the purchase the disputed charge paid
 * for, switches that purchase's access off while the dispute is open or once it is lost, and lets
 * the usual rules apply again when it is won. This file holds the access rule and the email that
 * tells the team (support inbox) what happened.
 *
 * The email names the customer (name and email are fine in an email to the team); logs never do,
 * only the dispute and purchase ids.
 */

/** Statuses that end a dispute in our favour: it no longer holds the purchase's access. */
export const DISPUTE_RESTORES: ReadonlySet<string> = new Set(["won", "warning_closed", "prevented"]);
/** Statuses Stripe never moves on from. */
export const DISPUTE_FINAL: ReadonlySet<string> = new Set([...DISPUTE_RESTORES, "lost"]);

/**
 * An inquiry (the bank asking about a payment; not a chargeback yet): Stripe's warning_* statuses,
 * or a dispute whose charge can still be refunded (is_charge_refundable) that hasn't ended. It
 * never switches access off. If it turns into a chargeback, Stripe opens a new dispute (or the
 * same one moves on to needs_response with the funds taken), which then does.
 */
export function isInquiry(status: string, isChargeRefundable: unknown): boolean {
  return status.startsWith("warning_") || (isChargeRefundable === true && !DISPUTE_FINAL.has(status));
}

/** What one dispute does to its purchase's access: open or lost chargeback holds it; inquiries and wins don't. */
export function disputeHoldOf(row: Pick<MemberDispute, "status" | "inquiry">): "open" | "lost" | null {
  if (row.status === "lost") return "lost";
  if (row.inquiry || DISPUTE_RESTORES.has(row.status)) return null;
  return "open";
}

/** A purchase's hold from all its disputes: lost if any was lost, open if any chargeback is open, else none. */
export function purchaseDisputeHold(rows: Pick<MemberDispute, "status" | "inquiry">[]): "open" | "lost" | null {
  const holds = rows.map(disputeHoldOf);
  return holds.includes("lost") ? "lost" : holds.includes("open") ? "open" : null;
}

/** The dispute the purchase row shows: a lost one, else an open chargeback, else an open inquiry, else the latest. */
export function governingDispute(rows: MemberDispute[]): MemberDispute | null {
  const rank = (r: MemberDispute) => (disputeHoldOf(r) === "lost" ? 0 : disputeHoldOf(r) === "open" ? 1 : !DISPUTE_FINAL.has(r.status) ? 2 : 3);
  const time = (r: MemberDispute) => Date.parse(r.disputed_at ?? r.created_at ?? "") || 0;
  return [...rows].sort((a, b) => rank(a) - rank(b) || time(b) - time(a))[0] ?? null;
}

/** Short label for the admin page. */
export function disputeLabel(purchase: Pick<MemberPurchase, "dispute_status" | "dispute_hold" | "dispute_inquiry">): "open" | "won" | "lost" | "closed" | "inquiry" | null {
  if (!purchase.dispute_status) return null;
  if (purchase.dispute_hold) return purchase.dispute_hold;
  if (purchase.dispute_inquiry && !DISPUTE_FINAL.has(purchase.dispute_status)) return "inquiry";
  if (purchase.dispute_status === "won") return "won";
  if (purchase.dispute_status === "lost") return "lost";
  return "closed";
}

export type DisputeNoticeKind = "opened" | "inquiry" | "won" | "lost" | "closed";

export function disputeNoticeKind(status: string, inquiry: boolean): DisputeNoticeKind {
  if (status === "won") return "won";
  if (status === "lost") return "lost";
  if (DISPUTE_RESTORES.has(status)) return "closed";
  return inquiry ? "inquiry" : "opened";
}

export type DisputeNoticePurchase = {
  id: string;
  productName: string;
  kind: "subscription" | "one_time";
  /** Whether this purchase gives access after the event. */
  accessOn: boolean;
  subscriptionId: string | null;
  canceled: boolean;
  refunded: boolean;
  /** Held by a chargeback after the event (this one or another on the same purchase). */
  hold: "open" | "lost" | null;
};

export type DisputeNotice = {
  kind: DisputeNoticeKind;
  eventId: string;
  disputeId: string;
  status: string;
  reason: string | null;
  amount: number | null;
  currency: string | null;
  evidenceDueBy: string | null;
  livemode: boolean;
  chargeId: string | null;
  paymentIntentId: string | null;
  /** Null when no purchase of ours matches the disputed charge. */
  person: { name: string | null; email: string } | null;
  /** The purchases the disputed charge paid for (the main one and its same-checkout add-ons). */
  purchases: DisputeNoticePurchase[];
  /** Lost on a subscription that still runs: Liz cancels these in Stripe (the app's key is read-only). */
  cancelSubscriptionIds: string[];
  /** An inquiry: the bank is asking, not a chargeback yet; no access was switched off. */
  inquiry: boolean;
};

const REASONS: Record<string, string> = {
  fraudulent: "Fraudulent (the cardholder says they did not make this payment)",
  unrecognized: "Unrecognized (the cardholder does not recognize the payment)",
  product_not_received: "Product not received",
  product_unacceptable: "Product unacceptable",
  subscription_canceled: "Subscription canceled (the customer says they canceled)",
  duplicate: "Duplicate charge",
  credit_not_processed: "Credit not processed (the customer says a refund was promised)",
  general: "General",
  customer_initiated: "Customer initiated",
  incorrect_account_details: "Incorrect account details",
  insufficient_funds: "Insufficient funds",
  bank_cannot_process: "Bank cannot process",
  debit_not_authorized: "Debit not authorized",
  check_returned: "Check returned",
  noncompliant: "Noncompliant",
};

export const disputeReasonText = (reason: string | null) => (reason ? (REASONS[reason] ?? reason.replace(/_/g, " ")) : "Not given");

export function disputeMoney(amount: number | null, currency: string | null): string {
  if (amount === null) return "unknown amount";
  const code = (currency ?? "usd").toUpperCase();
  try {
    return new Intl.NumberFormat("en-US", { style: "currency", currency: code }).format(amount / 100);
  } catch {
    return `${(amount / 100).toFixed(2)} ${code}`;
  }
}

const easternTime = (iso: string | null) =>
  iso
    ? new Intl.DateTimeFormat("en-US", { timeZone: "America/New_York", month: "short", day: "numeric", year: "numeric", hour: "numeric", minute: "2-digit", timeZoneName: "short" }).format(new Date(iso))
    : "not given";

const dashboard = (livemode: boolean, path: string) => `https://dashboard.stripe.com/${livemode ? "" : "test/"}${path}`;

/** Where the team's alerts go: MEMBERS_DISPUTE_ALERT_TO when it is one plain address, else the support inbox members reply to. */
export function disputeAlertTo(): string {
  const configured = process.env.MEMBERS_DISPUTE_ALERT_TO?.trim() ?? "";
  return /^[^\s@,<>"]+@[^\s@,<>"]+\.[^\s@,<>"]+$/.test(configured) ? configured : memberReplyTo();
}

const escapeHtml = (value: string) => value.replace(/&/g, "&amp;").replace(/</g, "&lt;").replace(/>/g, "&gt;").replace(/"/g, "&quot;");

/** The alert email for one dispute event: plain sentences, the facts, and what to do next. */
export function disputeAlertMail(n: DisputeNotice, to = disputeAlertTo()): Mail {
  const test = n.livemode ? "" : "[TEST] ";
  const money = disputeMoney(n.amount, n.currency);
  const products = n.purchases.map((p) => p.productName);
  const what = products.length ? products.join(" + ") : "a payment we can't match";
  const subject = `${test}${
    n.kind === "opened" ? "Chargeback opened" : n.kind === "inquiry" ? "Bank inquiry (not a chargeback yet)" : n.kind === "won" ? "Chargeback won" : n.kind === "lost" ? "Chargeback lost" : n.inquiry ? "Bank inquiry closed" : "Dispute closed"
  }: ${what} (${money})`;
  const lines: string[] = [];
  const who = n.person ? `${n.person.name ? `${n.person.name} ` : ""}<${n.person.email}>` : "Unknown: no member purchase matches this payment";
  if (n.kind === "opened") lines.push("A customer has disputed a payment with their bank (a chargeback).");
  else if (n.kind === "inquiry") lines.push("A customer's bank is asking about a payment (an inquiry). This is not a chargeback yet.");
  else if (n.kind === "won") lines.push("The bank decided this chargeback in our favour.");
  else if (n.kind === "lost") lines.push("The bank decided this chargeback for the customer. The money is gone.");
  else lines.push(n.inquiry ? "The bank's inquiry was closed without a chargeback." : "This dispute was closed without a chargeback against us.");
  lines.push("");
  lines.push(`Customer: ${who}`);
  lines.push(`Product: ${products.length ? products.join(", ") : "unknown"}`);
  lines.push(`Amount disputed: ${money}`);
  lines.push(`Reason: ${disputeReasonText(n.reason)}`);
  lines.push(`Stripe dispute: ${n.disputeId} (status: ${n.status})`);
  if (n.kind === "opened" || n.kind === "inquiry") lines.push(`${n.kind === "inquiry" ? "Answer due" : "Evidence due"}: ${easternTime(n.evidenceDueBy)}`);
  lines.push(`Open in Stripe: ${dashboard(n.livemode, `disputes/${n.disputeId}`)}`);
  lines.push("");
  const heldBy = (p: DisputeNoticePurchase) =>
    p.hold === "lost" ? (n.kind === "lost" ? " (stays off)" : " (another chargeback on this purchase was lost, so it stays off)") : p.hold === "open" ? " (a chargeback on this purchase is still open)" : p.refunded ? " (refunded)" : p.canceled ? " (canceled)" : " (ended or removed by other rules)";
  if (!n.purchases.length) {
    lines.push("Access: nothing was switched off, because this payment matches no member purchase. Please look it up in Stripe.");
  } else if (n.kind === "inquiry") {
    lines.push("Access: nothing was switched off. If the bank turns this into a chargeback, Stripe tells us and the access is switched off then.");
    for (const p of n.purchases.filter((p) => !p.accessOn)) lines.push(`Already off: ${p.productName}${heldBy(p)}.`);
  } else if (n.kind === "opened") {
    lines.push(`Access switched off: ${products.join(", ")}. Anything else this customer paid for is untouched.`);
    lines.push("It comes back by itself if we win (and no other chargeback on it is open or lost), and stays off if we lose.");
  } else {
    const on = n.purchases.filter((p) => p.accessOn).map((p) => p.productName);
    if (on.length) lines.push(`Access ${n.inquiry ? "on" : "back on"}: ${on.join(", ")}.`);
    for (const p of n.purchases.filter((p) => !p.accessOn)) lines.push(`Access off: ${p.productName}${heldBy(p)}.`);
  }
  if (n.cancelSubscriptionIds.length) {
    lines.push("");
    lines.push("Action needed: please cancel this subscription in Stripe so it stops billing (the app can't cancel it):");
    for (const id of n.cancelSubscriptionIds) lines.push(`  ${id}: ${dashboard(n.livemode, `subscriptions/${id}`)}`);
  }
  if (n.kind === "opened" || n.kind === "inquiry") {
    lines.push("");
    lines.push(n.kind === "inquiry" ? "Next: answer the inquiry in Stripe before the due date." : "Next: answer the dispute in Stripe with evidence before the due date.");
  }
  const text = lines.join("\n");
  const html = `<div style="font-family:Arial,Helvetica,sans-serif;font-size:14px;line-height:1.5;color:#1d1d1d">${lines
    .map((line) => (line ? `<div>${escapeHtml(line).replace(/(https:\/\/dashboard\.stripe\.com\/[^\s<]+)/g, '<a href="$1">$1</a>')}</div>` : "<br>"))
    .join("")}</div>`;
  return { to, subject, text, html, tag: "member-dispute", idempotencyKey: `member-dispute-${n.disputeId}-${n.kind}` };
}

/** Send each alert; a failed send is logged with the dispute id only (never the customer) and never throws. */
export async function sendDisputeAlerts(notices: DisputeNotice[], mailer: Mailer, to = disputeAlertTo()): Promise<number> {
  let sent = 0;
  for (const notice of notices) {
    try {
      const result = await mailer(disputeAlertMail(notice, to));
      if (result.ok) sent++;
      else console.error(`stripe webhook ${notice.eventId}: dispute alert ${notice.disputeId} (${notice.kind}) not sent: ${result.error ?? "failed"}`);
    } catch (error) {
      console.error(`stripe webhook ${notice.eventId}: dispute alert ${notice.disputeId} (${notice.kind}) failed: ${error instanceof Error ? error.message.slice(0, 200) : "failed"}`);
    }
  }
  return sent;
}

export type RefundNotice = {
  eventId: string;
  subscriptionId: string;
  livemode: boolean;
  buyer: string;
  products: string[];
  renews: string | null;
  removeItem: boolean;
  key: string;
};

/** Refunds do not stop billing. Only the team can change the subscription in Stripe. */
export async function sendRefundAlerts(notices: RefundNotice[], mailer: Mailer, to = disputeAlertTo()) {
  for (const notice of notices) {
    try {
      const url = dashboard(notice.livemode, `subscriptions/${notice.subscriptionId}`);
      const when = notice.renews ? `on ${easternTime(notice.renews)}` : "at renewal";
      const action = notice.removeItem ? "remove the refunded item from the subscription" : "cancel the subscription";
      const message = `You refunded ${notice.products.join(" and ")} for ${notice.buyer}. Stripe will charge them again ${when} unless you ${action}.`;
      const result = await mailer({
        to,
        subject: `${notice.livemode ? "" : "[TEST] "}Stop the next charge after a refund`,
        text: `${message}\n\nOpen the subscription in Stripe. ${url}`,
        html: `<p>${escapeHtml(message)}</p><p><a href="${escapeHtml(url)}">Open the subscription in Stripe.</a></p>`,
        tag: "member-refund",
        idempotencyKey: `member-refund-${notice.key}`,
      });
      if (result.ok) continue;
    } catch {
      // A mail provider error can include personal details.
    }
    console.error(`stripe webhook ${notice.eventId}: refund alert failed`);
  }
}
