// #662 Trade from a Booker Stock Club alert: the orders placed from each alert, remembered on this
// device, and the one place the alert ticket sends an order from.
//
// Why this is not inside the ticket component: the ticket can go away while its one request is still
// on its way (the member closes it, the chat drops the row, the page reloads). The request and its
// answer must outlive that, or an accepted order would be forgotten and a reopened ticket would show
// a blank form. So:
//  - the send lives here, at module level. Its answer is recorded whether or not a ticket is showing;
//  - each order's id is written to this device's storage BEFORE the request leaves, per TradeZero
//    account and per alert, and its status is updated as TradeZero reports it;
//  - a reopened ticket shows the remembered order first and looks its status up by id (a read).
// This is memory, not a rule: it never blocks an order. The server alone decides what may be sent
// (POST /api/trading-desk/tradezero/order, unchanged). Nothing here sends an order twice: one call
// to placeAlertOrder makes one request, and no code path repeats it.
//
// The server's order log has no column for the alert an order came from, so the link from alert to
// order lives on the device only; the order itself is in the desk's own log and on the Trading Desk.
import { classifyPlaceOrderResponse, type OrderReviewSnapshot, type PlaceOrderClassification } from "@/lib/tradeZeroOrders";
import { alertPlaceOutcome, type AlertOrderStatusView, type AlertPlaceOutcome } from "@/lib/tradingDeskAlertTrade";

export const ALERT_ORDERS_STORAGE_KEY = "lb-alert-trade-orders:v1";
/** Remembered orders kept per alert and account, and in all. Older ones are on the Trading Desk. */
export const ALERT_ORDERS_PER_ALERT = 5;
export const ALERT_ORDERS_MAX = 60;

export type AlertOrderPhase =
  /** The request is on its way, or the page went away before its answer came. */
  | "sending"
  /** TradeZero answered: `status` is what it said, as last read. */
  | "status"
  /** No answer could be confirmed. */
  | "unknown";

export type AlertOrderRecord = {
  messageId: string;
  accountId: string;
  clientOrderId: string;
  symbol: string;
  /** The review sentence the member confirmed, so the status says which order it is about. */
  summary: string;
  phase: AlertOrderPhase;
  status: AlertOrderStatusView | null;
  placedAtMs: number;
};

const text = (value: unknown, max: number): string | null => (typeof value === "string" && value.length > 0 && value.length <= max ? value : null);

function parseStatus(raw: unknown): AlertOrderStatusView | null {
  if (!raw || typeof raw !== "object") return null;
  const view = raw as Record<string, unknown>;
  const tone = view.tone === "ok" || view.tone === "rejected" || view.tone === "pending" ? view.tone : null;
  if (typeof view.state !== "string" || !tone || typeof view.headline !== "string" || typeof view.tradeZeroStatus !== "string" || typeof view.final !== "boolean") return null;
  return { state: view.state as AlertOrderStatusView["state"], tone, headline: view.headline, tradeZeroStatus: view.tradeZeroStatus, final: view.final };
}

/** Reads what the device stored. Anything malformed is dropped: storage is the member's, not trusted. */
export function parseAlertOrderRecords(raw: string | null | undefined): AlertOrderRecord[] {
  if (!raw) return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const records: AlertOrderRecord[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const row = item as Record<string, unknown>;
    const messageId = text(row.messageId, 64), accountId = text(row.accountId, 64), clientOrderId = text(row.clientOrderId, 64), symbol = text(row.symbol, 16);
    const phase = row.phase === "sending" || row.phase === "status" || row.phase === "unknown" ? row.phase : null;
    if (!messageId || !accountId || !clientOrderId || !symbol || !phase) continue;
    if (typeof row.placedAtMs !== "number" || !Number.isFinite(row.placedAtMs)) continue;
    const status = parseStatus(row.status);
    // A "status" record without a readable status is an order whose result this device does not know.
    records.push({ messageId, accountId, clientOrderId, symbol, summary: text(row.summary, 400) ?? "", phase: phase === "status" && !status ? "unknown" : phase, status, placedAtMs: row.placedAtMs });
    if (records.length >= ALERT_ORDERS_MAX) break;
  }
  return records;
}

/** Adds or replaces one order (newest first), keeping the newest few per alert and account. */
export function rememberAlertOrder(list: readonly AlertOrderRecord[], record: AlertOrderRecord): AlertOrderRecord[] {
  const next = [record, ...list.filter((item) => item.clientOrderId !== record.clientOrderId)].sort((a, b) => b.placedAtMs - a.placedAtMs);
  const seen = new Map<string, number>();
  return next
    .filter((item) => {
      const key = `${item.accountId}\n${item.messageId}`;
      const count = (seen.get(key) ?? 0) + 1;
      seen.set(key, count);
      return count <= ALERT_ORDERS_PER_ALERT;
    })
    .slice(0, ALERT_ORDERS_MAX);
}

export function forgetAlertOrder(list: readonly AlertOrderRecord[], clientOrderId: string): AlertOrderRecord[] {
  return list.filter((item) => item.clientOrderId !== clientOrderId);
}

/** The orders remembered for one alert on one TradeZero account, newest first. */
export function alertOrdersFor(list: readonly AlertOrderRecord[], messageId: string, accountId: string): AlertOrderRecord[] {
  return list.filter((item) => item.messageId === messageId && item.accountId === accountId).sort((a, b) => b.placedAtMs - a.placedAtMs);
}

// ---- The live store (browser only) ----

let records: AlertOrderRecord[] = [];
let loaded = false;
let version = 0;
/** Orders whose one request is on its way in this page. */
const inFlight = new Set<string>();
/** Orders placed since this page loaded (shown even while the account is being re-read). */
const sessionIds = new Set<string>();
/** A refusal that came back while no ticket was showing, per alert: nothing was sent, and why. */
const notSent = new Map<string, string>();
const listeners = new Set<() => void>();

// A reload or a move to another page breaks the request off in this page (the server still finishes
// it). That is not an answer: the order stays "sending" on the device, and the next page looks it up.
let leaving = false;
// The browser breaks the request off before "pagehide", so "beforeunload" has to set this. But a
// leave prompt can be cancelled, and then the page stays: the mark is taken back after a few
// seconds, on the member's next click or key, and on "pageshow". It never sticks on a page in use.
export const ALERT_LEAVING_RESET_MS = 3000;
if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
  const stay = () => void (leaving = false);
  window.addEventListener("beforeunload", () => {
    leaving = true;
    setTimeout(stay, ALERT_LEAVING_RESET_MS);
  });
  window.addEventListener("pagehide", () => void (leaving = true));
  window.addEventListener("pageshow", stay);
  window.addEventListener("pointerdown", stay, true);
  window.addEventListener("keydown", stay, true);
}

function storage(): Storage | null {
  try {
    return typeof window === "undefined" ? null : window.localStorage;
  } catch {
    return null;
  }
}

/**
 * Whether this page's copy of an order replaces the device's. Another tab may have written since
 * this page last read, so the device's copy wins unless this page knows more:
 *  - a status TradeZero confirmed is never replaced by "unknown" or "sending";
 *  - an order the device no longer lists comes back only if this page placed it (it is not yet
 *    written, or storage failed), never one another tab dropped because it was not sent.
 */
function minePrevails(mine: AlertOrderRecord, theirs: AlertOrderRecord | undefined): boolean {
  if (!theirs) return sessionIds.has(mine.clientOrderId);
  if (theirs.phase === "status") return false;
  if (mine.phase === "status" || inFlight.has(mine.clientOrderId)) return true;
  return mine.phase === "unknown" && theirs.phase === "sending";
}

function load(force = false) {
  if (loaded && !force) return;
  loaded = true;
  const stored = parseAlertOrderRecords(storage()?.getItem(ALERT_ORDERS_STORAGE_KEY));
  let merged = stored;
  for (const mine of records) {
    if (minePrevails(mine, stored.find((item) => item.clientOrderId === mine.clientOrderId))) merged = rememberAlertOrder(merged, mine);
  }
  records = merged;
}

/**
 * Every write: read the device's list again (another tab may have written), merge order by order,
 * make the one change, then save. A write never carries this tab's older view of other orders.
 */
function write(change: (list: AlertOrderRecord[]) => AlertOrderRecord[]) {
  load(true);
  records = change(records);
  save();
}

function save() {
  try {
    storage()?.setItem(ALERT_ORDERS_STORAGE_KEY, JSON.stringify(records));
  } catch {
    // Storage full or switched off: the page still remembers until it is closed.
  }
  version += 1;
  listeners.forEach((tell) => tell());
}

export function subscribeAlertOrders(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}
export const alertOrdersVersion = (): number => version;

/** Reads the device's list again (a ticket does this when it opens). */
export function refreshAlertOrders() {
  load(true);
  version += 1;
  listeners.forEach((tell) => tell());
}

export function readAlertOrders(): readonly AlertOrderRecord[] {
  load();
  return records;
}

/** The newest order placed from this alert since the page loaded, whatever the account read says. */
export function sessionAlertOrder(messageId: string): AlertOrderRecord | null {
  load();
  return records.find((item) => item.messageId === messageId && sessionIds.has(item.clientOrderId)) ?? null;
}

export const isAlertOrderInFlight = (clientOrderId: string): boolean => inFlight.has(clientOrderId);

/** Records what TradeZero says about a remembered order (from a status look-up). */
export function noteAlertOrderStatus(clientOrderId: string, status: AlertOrderStatusView) {
  write((list) => {
    const current = list.find((item) => item.clientOrderId === clientOrderId);
    return current ? rememberAlertOrder(list, { ...current, phase: "status", status }) : list;
  });
}

/** An order whose request left this page but whose answer never came back to it. */
export function noteAlertOrderUnknown(clientOrderId: string) {
  if (inFlight.has(clientOrderId)) return;
  write((list) => {
    // Read again first: another tab may have recorded TradeZero's answer, which is never undone.
    const current = list.find((item) => item.clientOrderId === clientOrderId);
    return current && current.phase === "sending" ? rememberAlertOrder(list, { ...current, phase: "unknown" }) : list;
  });
}

/** The reason the last order from this alert was not sent, if it came back with no ticket showing. Read once. */
export function takeAlertNotSent(messageId: string): string | null {
  const message = notSent.get(messageId) ?? null;
  notSent.delete(messageId);
  return message;
}

export type AlertPlaceResult = { classified: PlaceOrderClassification; outcome: AlertPlaceOutcome };

/**
 * Sends the reviewed order: ONE request to the desk's own order route, from the member's click on
 * Place order. Returns null, sending nothing, when this very order or another from the same alert is
 * already on its way (a double click). It never sends again: a failed or unanswered request is
 * recorded as "unknown" and left for the member and the Trading Desk.
 */
export async function placeAlertOrder(input: { messageId: string; symbol: string; summary: string; review: OrderReviewSnapshot }): Promise<AlertPlaceResult | null> {
  load(true);
  const { messageId, review } = input;
  const clientOrderId = review.order.clientOrderId;
  if (!clientOrderId || inFlight.has(clientOrderId)) return null;
  if (records.some((item) => item.clientOrderId === clientOrderId)) return null;
  if (records.some((item) => item.messageId === messageId && inFlight.has(item.clientOrderId))) return null;

  inFlight.add(clientOrderId);
  sessionIds.add(clientOrderId);
  notSent.delete(messageId);
  const record: AlertOrderRecord = { messageId, accountId: review.accountId, clientOrderId, symbol: input.symbol, summary: input.summary, phase: "sending", status: null, placedAtMs: Date.now() };
  // Written before the request leaves, so a reload in the middle still knows this order's id.
  write((list) => rememberAlertOrder(list, record));

  let classified: PlaceOrderClassification;
  let body: unknown = null;
  try {
    const response = await fetch("/api/trading-desk/tradezero/order", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ accountId: review.accountId, generation: review.generation, order: review.order }),
      // Let the request finish even if the page is being left.
      keepalive: true,
    });
    body = await response.json().catch(() => null);
    classified = classifyPlaceOrderResponse({ httpStatus: response.status, body, reviewedClientOrderId: clientOrderId });
  } catch {
    // The request may or may not have arrived. It is not sent again.
    classified = classifyPlaceOrderResponse({ networkError: true, reviewedClientOrderId: clientOrderId });
  }
  const outcome = alertPlaceOutcome(classified, body);
  inFlight.delete(clientOrderId);
  // The page is going away and that is all that broke the request: leave the order as "sending".
  if (leaving && classified.kind === "unresolved" && body === null) {
    version += 1;
    listeners.forEach((tell) => tell());
    return { classified, outcome };
  }
  if (outcome.kind === "status") {
    sessionIds.add(outcome.clientOrderId);
    write((list) => rememberAlertOrder(forgetAlertOrder(list, clientOrderId), { ...record, clientOrderId: outcome.clientOrderId, phase: "status", status: outcome.status }));
  } else if (outcome.kind === "unconfirmed") {
    // Unless another tab has already recorded TradeZero's answer for it.
    write((list) => (list.some((item) => item.clientOrderId === clientOrderId && item.phase === "status") ? list : rememberAlertOrder(list, { ...record, phase: "unknown" })));
  } else {
    // The server refused before anything was sent: there is no order to remember.
    sessionIds.delete(clientOrderId);
    notSent.set(messageId, outcome.message);
    write((list) => forgetAlertOrder(list, clientOrderId));
  }
  return { classified, outcome };
}

/** For tests: forget everything this page holds. */
export function resetAlertOrdersForTest() {
  records = [];
  loaded = false;
  version = 0;
  inFlight.clear();
  sessionIds.clear();
  notSent.clear();
  listeners.clear();
}
