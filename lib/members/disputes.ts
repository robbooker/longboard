import { memberReplyTo } from "@/lib/members/replyTo";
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

/** Statuses that end a dispute in our favour: the purchase's access follows the usual rules again. */
export const DISPUTE_RESTORES: ReadonlySet<string> = new Set(["won", "warning_closed", "prevented"]);
/** Statuses Stripe never moves on from. */
export const DISPUTE_FINAL: ReadonlySet<string> = new Set([...DISPUTE_RESTORES, "lost"]);

/** Open (any status not listed as ending in our favour, so a new Stripe status is safe) or lost: no access. */
export function disputeBlocksAccess(status: string | null | undefined): boolean {
  return !!status && !DISPUTE_RESTORES.has(status);
}

/** Short label for the admin page: open, won, lost or closed. */
export function disputeLabel(status: string | null | undefined): "open" | "won" | "lost" | "closed" | null {
  if (!status) return null;
  if (status === "won") return "won";
  if (status === "lost") return "lost";
  if (DISPUTE_RESTORES.has(status)) return "closed";
  return "open";
}

export type DisputeNoticeKind = "opened" | "won" | "lost" | "closed";

export function disputeNoticeKind(status: string): DisputeNoticeKind {
  const label = disputeLabel(status);
  return label === "open" || !label ? "opened" : label;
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
  /** Another dispute on the same purchase is still open or was lost (this one changed nothing). */
  otherDisputeHolds?: boolean;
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
  const subject =
    n.kind === "opened"
      ? `${test}Chargeback opened: ${what} (${money})`
      : n.kind === "won"
        ? `${test}Chargeback won: ${what} (${money})`
        : n.kind === "lost"
          ? `${test}Chargeback lost: ${what} (${money})`
          : `${test}Dispute closed: ${what} (${money})`;
  const lines: string[] = [];
  const who = n.person ? `${n.person.name ? `${n.person.name} ` : ""}<${n.person.email}>` : "Unknown: no member purchase matches this payment";
  if (n.kind === "opened") lines.push("A customer has disputed a payment with their bank (a chargeback).");
  else if (n.kind === "won") lines.push("The bank decided this chargeback in our favour.");
  else if (n.kind === "lost") lines.push("The bank decided this chargeback for the customer. The money is gone.");
  else lines.push("This dispute was closed without a chargeback against us.");
  lines.push("");
  lines.push(`Customer: ${who}`);
  lines.push(`Product: ${products.length ? products.join(", ") : "unknown"}`);
  lines.push(`Amount disputed: ${money}`);
  lines.push(`Reason: ${disputeReasonText(n.reason)}`);
  lines.push(`Stripe dispute: ${n.disputeId} (status: ${n.status})`);
  if (n.kind === "opened") lines.push(`Evidence due: ${easternTime(n.evidenceDueBy)}`);
  lines.push(`Open in Stripe: ${dashboard(n.livemode, `disputes/${n.disputeId}`)}`);
  lines.push("");
  if (!n.purchases.length) {
    lines.push("Access: nothing was switched off, because this payment matches no member purchase. Please look it up in Stripe.");
  } else if (n.otherDisputeHolds) {
    lines.push("Access: unchanged. Another dispute on this purchase is still open or was lost, so its access stays off.");
  } else if (n.kind === "opened") {
    lines.push(`Access switched off: ${products.join(", ")}. Anything else this customer paid for is untouched.`);
    lines.push("It comes back by itself if we win, and stays off if we lose.");
  } else {
    const on = n.purchases.filter((p) => p.accessOn).map((p) => p.productName);
    const off = n.purchases.filter((p) => !p.accessOn);
    if (on.length) lines.push(`Access back on: ${on.join(", ")}.`);
    for (const p of off)
      lines.push(`Access off: ${p.productName}${n.kind === "lost" ? " (stays off)" : p.refunded ? " (refunded)" : p.canceled ? " (canceled)" : " (ended or removed by other rules)"}.`);
  }
  if (n.cancelSubscriptionIds.length) {
    lines.push("");
    lines.push("Action needed: please cancel this subscription in Stripe so it stops billing (the app can't cancel it):");
    for (const id of n.cancelSubscriptionIds) lines.push(`  ${id}: ${dashboard(n.livemode, `subscriptions/${id}`)}`);
  }
  if (n.kind === "opened") {
    lines.push("");
    lines.push("Next: answer the dispute in Stripe with evidence before the due date.");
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
