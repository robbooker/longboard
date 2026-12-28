// #612 TradeZero OAuth API field mapping — ALL field mapping in one file.
// The OAuth API is expected to match TradeZero's key-based REST shapes, but is parsed defensively:
// unknown, malformed, or missing fields turn into null/dash and never throw.
import type {
  TradeZeroFeed,
  TzAccount,
  TzDoneOrder,
  TzDoneOrderStatus,
  TzOrder,
  TzOrderSide,
  TzOrderStatus,
  TzOrderType,
  TzPnl,
  TzPosition,
  TzPositionPnl,
  TzTimeInForce,
} from "@/lib/tradeZeroFeed";
import { TRADEZERO_ACCOUNT_ID_RE, type TradeZeroEnv } from "@/lib/tradeZeroConnect";

export type TradeZeroAccountSummary = {
  accountId: string;
  accountType: "Paper" | "Live" | null;
  accountStatus: string | null;
};

type Obj = Record<string, unknown>;

const LIMIT = 1e12;
const MAX_POSITIONS = 200;
const MAX_ORDERS = 300;

const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);

function num(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isFinite(n) && Math.abs(n) <= LIMIT ? n : null;
}

function text(value: unknown, max = 64): string {
  if (typeof value !== "string" && typeof value !== "number") return "";
  return String(value).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
}

function listFrom(body: unknown, ...keys: string[]): unknown[] {
  if (Array.isArray(body)) return body;
  if (isObj(body)) {
    for (const k of keys) {
      if (Array.isArray(body[k])) return body[k] as unknown[];
    }
  }
  return [];
}

/** A missing or malformed response is not a successful empty list. */
export function hasTradeZeroList(raw: unknown, key: "positions" | "orders"): boolean {
  return Array.isArray(raw) || (isObj(raw) && Array.isArray(raw[key]));
}

function symbolOf(value: unknown): string {
  return text(value, 32)
    .toUpperCase()
    .replace(/[^A-Z0-9.\-/ ]/g, "")
    .replace(/^[^A-Z0-9]+/, "")
    .slice(0, 16)
    .trim();
}

function parseAccountType(value: unknown): "Paper" | "Live" | null {
  const lower = text(value, 16).toLowerCase();
  if (lower === "paper" || lower === "demo") return "Paper";
  if (lower === "live" || lower === "real") return "Live";
  return null;
}

/** Extracts valid accounts from GET /v1/api/accounts (array, { accounts: [...] }, or single object). */
export function parseTradeZeroAccounts(raw: unknown): Array<TradeZeroAccountSummary & { raw: Obj }> {
  const rows = Array.isArray(raw)
    ? raw
    : isObj(raw) && Array.isArray(raw.accounts)
      ? raw.accounts
      : isObj(raw) && (raw.account || raw.accountId)
        ? [raw]
        : [];

  const seen = new Set<string>();
  const out: Array<TradeZeroAccountSummary & { raw: Obj }> = [];
  for (const row of rows) {
    if (!isObj(row)) continue;
    const id = text(row.account ?? row.accountId, 40);
    if (!TRADEZERO_ACCOUNT_ID_RE.test(id)) continue;
    if (seen.has(id)) {
      // The same account listed twice with different types is never shown as Paper.
      const first = out.find((a) => a.accountId === id);
      const again = parseAccountType(row.accountType);
      if (first && first.accountType !== again) first.accountType = first.accountType === "Live" || again === "Live" ? "Live" : null;
      continue;
    }
    seen.add(id);
    out.push({
      accountId: id,
      accountType: parseAccountType(row.accountType),
      accountStatus: text(row.accountStatus, 32) || null,
      raw: row,
    });
  }
  return out;
}

/**
 * The account type the desk shows, from TradeZero's own words only (the order server makes the real
 * decision; this keeps the label honest):
 *  - "Live" if the detail reply or the accounts list says so;
 *  - "Paper" only if at least one says Paper and nothing disagrees;
 *  - null when it is missing, unrecognised, or the detail reply names a different account.
 */
export function resolveTradeZeroAccountType(
  detailRaw: unknown,
  listedType: "Paper" | "Live" | null,
  expectedAccountId: string | null,
): "Paper" | "Live" | null {
  const outer = isObj(detailRaw) ? detailRaw : {};
  const inner = isObj(outer.account) ? outer.account : outer;
  const named = [outer.accountId, isObj(outer.account) ? undefined : outer.account, inner.account, inner.accountId]
    .filter((v) => v !== undefined && v !== null && !isObj(v))
    .map((v) => text(v, 40));
  const idMismatch = expectedAccountId !== null && named.some((id) => id !== expectedAccountId);
  const rawTypes = [outer.accountType, inner.accountType].filter((v) => v !== undefined && v !== null && text(v, 64) !== "");
  const parsed = rawTypes.map((v) => parseAccountType(v));
  if (listedType === "Live" || parsed.includes("Live")) return "Live";
  if (idMismatch) return null;
  if (parsed.some((t) => t === null)) return null;
  return parsed[0] ?? listedType;
}

/** Maps a single account object (from /v1/api/account/{id} or /v1/api/accounts). */
export function mapTradeZeroAccount(
  raw: unknown,
  listedType: "Paper" | "Live" | null = null,
  expectedAccountId: string | null = null,
): TzAccount {
  const unwrapped = isObj(raw) && isObj(raw.account) ? raw.account : isObj(raw) ? raw : {};
  return {
    accountStatus: text(unwrapped.accountStatus, 32) || null,
    // Only what TradeZero says. Never guessed from the Paper/Live sign-in button (12-08: a paper
    // sign-in opened a real-money account and the guess labelled it Paper).
    accountType: resolveTradeZeroAccountType(raw, listedType, expectedAccountId),
    availableCash: num(unwrapped.availableCash),
    buyingPower: num(unwrapped.buyingPower) ?? num(unwrapped.bp),
    equity: num(unwrapped.equity),
    leverage: num(unwrapped.leverage),
    overnightBp: num(unwrapped.overnightBp),
    totalLocateCosts: num(unwrapped.totalLocateCosts),
    sharesTraded: num(unwrapped.sharesTraded),
  };
}

/** Maps GET /v1/api/accounts/{accountId}/positions defensively. */
export function mapTradeZeroPositions(raw: unknown): TzPosition[] {
  const out: TzPosition[] = [];
  for (const item of listFrom(raw, "positions")) {
    if (!isObj(item)) continue;
    const symbol = symbolOf(item.symbol);
    const rawShares = num(item.shares) ?? 0;
    const shares = Math.abs(rawShares);
    if (!symbol || shares <= 0) continue;
    const sideText = text(item.side, 16);
    const side: "Long" | "Short" = /short/i.test(sideText) || (!sideText && rawShares < 0) ? "Short" : "Long";
    out.push({
      positionId: text(item.positionId, 64) || symbol,
      symbol,
      shares,
      side,
      priceAvg: num(item.priceAvg) ?? 0,
    });
    if (out.length >= MAX_POSITIONS) break;
  }
  return out;
}

/** Maps GET /v1/api/accounts/{accountId}/pnl defensively and joins rows to open positions. */
export function mapTradeZeroPnl(raw: unknown, positions: TzPosition[]): TzPnl {
  const b = isObj(raw) ? raw : {};
  const ids = new Set(positions.map((p) => p.positionId));
  const bySymbol = new Map(positions.map((p) => [p.symbol, p.positionId]));

  const rows: TzPositionPnl[] = [];
  for (const item of listFrom(b.pnl, "positions")) {
    if (!isObj(item)) continue;
    const sym = symbolOf(item.symbol);
    let positionId = text(item.positionId, 64) || sym;
    if (!ids.has(positionId) && sym && bySymbol.has(sym)) {
      positionId = bySymbol.get(sym) ?? positionId;
    }
    if (!ids.has(positionId)) continue;
    rows.push({
      positionId,
      unrealizedPnL: num(item.unrealizedPnL) ?? num(item.unrealizedPnl),
      exposure: num(item.exposure) ?? 0,
      dayPnl: num(item.dayPnl) ?? num(item.dayPnL),
    });
  }

  return {
    accountValue: num(b.accountValue),
    exposure: num(b.exposure),
    dayPnl: num(b.dayPnl) ?? num(b.dayPnL),
    dayUnrealized: num(b.dayUnrealized),
    totalUnrealized: num(b.totalUnrealized),
    pnl: rows,
  };
}

const normalizeKey = (value: unknown) => text(value, 32).toLowerCase().replace(/[^a-z+]/g, "");

const ORDER_SIDES: Record<string, TzOrderSide> = {
  buy: "Buy",
  sell: "Sell",
  short: "Short",
  sellshort: "Short",
  shortsell: "Short",
  cover: "Cover",
  buytocover: "Cover",
};

const ORDER_TYPES: Record<string, TzOrderType> = {
  market: "Market",
  mkt: "Market",
  limit: "Limit",
  lmt: "Limit",
  stop: "Stop",
  stopmarket: "Stop",
  stoplimit: "StopLimit",
  range: "Range",
};

const ORDER_TIFS: Record<string, TzTimeInForce> = {
  day: "Day",
  "day+": "Day_Plus",
  dayplus: "Day_Plus",
  gtc: "GTC",
  goodtillcancel: "GTC",
  "gtc+": "GTC_Plus",
  gtcplus: "GTC_Plus",
  attheopening: "AtTheOpening",
  opg: "AtTheOpening",
  immediateorcancel: "ImmediateOrCancel",
  ioc: "ImmediateOrCancel",
  fillorkill: "FillOrKill",
  fok: "FillOrKill",
};

const DONE_ORDER_RE = /^(filled|canceled|cancelled|rejected|expired|done|doneforday|replaced|stopped)$/;

function mapOrderSide(rawSide: unknown, rawOpenClose: unknown): TzOrderSide | null {
  const sideKey = normalizeKey(rawSide);
  const openCloseKey = normalizeKey(rawOpenClose);
  if (sideKey === "buy" && openCloseKey === "close") return "Cover";
  if (sideKey === "sell" && openCloseKey === "open") return "Short";
  if (sideKey === "buy" && openCloseKey === "open") return "Buy";
  if (sideKey === "sell" && openCloseKey === "close") return "Sell";
  return ORDER_SIDES[sideKey] ?? null;
}

function mapOrderStatus(statusKey: string): TzOrderStatus {
  if (statusKey.includes("partial")) return "PartiallyFilled";
  if (statusKey === "pendingcancel") return "PendingCancel";
  if (statusKey.includes("pending")) return "PendingNew";
  return "New";
}

function mapDoneOrderStatus(statusKey: string): TzDoneOrderStatus {
  if (statusKey === "filled") return "Filled";
  if (statusKey === "canceled" || statusKey === "cancelled") return "Canceled";
  if (statusKey === "rejected") return "Rejected";
  if (statusKey === "expired") return "Expired";
  return "Done";
}

function parseIsoDate(...values: unknown[]): string | null {
  for (const value of values) {
    const raw = text(value, 40);
    if (!raw) continue;
    const ms = Date.parse(raw);
    if (Number.isFinite(ms)) return new Date(ms).toISOString();
  }
  return null;
}

/** Maps GET /v1/api/accounts/{accountId}/orders defensively (only working/open orders). */
export function mapTradeZeroOrders(raw: unknown): TzOrder[] {
  const out: TzOrder[] = [];
  for (const item of listFrom(raw, "orders")) {
    if (!isObj(item)) continue;
    const statusKey = normalizeKey(item.orderStatus ?? item.status);
    if (statusKey && DONE_ORDER_RE.test(statusKey)) continue;

    const orderQuantity = Math.abs(num(item.orderQuantity) ?? 0);
    const rawLeaves = num(item.leavesQuantity);
    const leavesQuantity = rawLeaves !== null ? Math.abs(rawLeaves) : orderQuantity;
    if (rawLeaves !== null && leavesQuantity <= 0) continue;

    const symbol = symbolOf(item.symbol);
    if (!symbol) continue;

    const createdText = text(item.createdDate ?? item.createDate ?? item.createdAt ?? item.startTime, 40);
    const createdMs = createdText ? Date.parse(createdText) : NaN;
    const clientOrderId = text(item.clientOrderId ?? item.orderId, 64) || `${symbol}-${out.length + 1}`;

    out.push({
      clientOrderId,
      symbol,
      side: mapOrderSide(item.side, item.openClose),
      orderQuantity,
      orderStatus: mapOrderStatus(statusKey),
      limitPrice: num(item.limitPrice),
      leavesQuantity,
      priceAvg: num(item.priceAvg) ?? 0,
      route: text(item.route, 16) || "—",
      orderType: ORDER_TYPES[normalizeKey(item.orderType ?? item.type)] ?? null,
      timeInForce: ORDER_TIFS[normalizeKey(item.timeInForce ?? item.tif)] ?? null,
      stopPrice: num(item.stopPrice) ?? num(item.priceStop),
      rangeLowPrice: num(item.rangeLowPrice),
      rangeHighPrice: num(item.rangeHighPrice),
      createdDate: Number.isFinite(createdMs) ? new Date(createdMs).toISOString() : null,
    });
    if (out.length >= MAX_ORDERS) break;
  }
  return out;
}

/** Maps GET /v1/api/accounts/{accountId}/orders defensively (only finished orders skipped by `mapTradeZeroOrders`). */
export function mapTradeZeroDoneOrders(raw: unknown): TzDoneOrder[] {
  const out: TzDoneOrder[] = [];
  for (const item of listFrom(raw, "orders")) {
    if (!isObj(item)) continue;
    const statusKey = normalizeKey(item.orderStatus ?? item.status);
    const isDoneStatus = Boolean(statusKey && DONE_ORDER_RE.test(statusKey));

    const orderQuantity = Math.abs(num(item.orderQuantity) ?? 0);
    const rawLeaves = num(item.leavesQuantity);
    const leavesQuantity = rawLeaves !== null ? Math.abs(rawLeaves) : orderQuantity;
    const isZeroLeaves = rawLeaves !== null && leavesQuantity <= 0;

    if (!isDoneStatus && !isZeroLeaves) continue;

    const symbol = symbolOf(item.symbol);
    if (!symbol) continue;

    const orderStatus = mapDoneOrderStatus(statusKey);
    const rawExecuted =
      num(item.executed) ??
      num(item.executedQuantity) ??
      num(item.filledQuantity) ??
      num(item.cumQty);
    const rawPriceAvg = num(item.priceAvg);
    const priceAvg = rawPriceAvg !== null && rawPriceAvg > 0 ? rawPriceAvg : null;
    // Zero shares left does not mean shares filled (a cancelled or rejected order also has none left).
    // Trust TradeZero's own executed count; without one, only a fill price is evidence of a fill.
    const executedQuantity =
      rawExecuted !== null && rawExecuted >= 0
        ? Math.min(rawExecuted, orderQuantity || rawExecuted)
        : orderStatus === "Filled"
          ? orderQuantity
          : priceAvg !== null && rawLeaves !== null
            ? Math.max(0, orderQuantity - leavesQuantity)
            : 0;

    const clientOrderId = text(item.clientOrderId ?? item.orderId, 64) || `${symbol}-${out.length + 1}`;

    out.push({
      clientOrderId,
      symbol,
      side: mapOrderSide(item.side, item.openClose),
      orderQuantity,
      executedQuantity,
      priceAvg,
      limitPrice: num(item.limitPrice),
      stopPrice: num(item.stopPrice) ?? num(item.priceStop),
      orderType: ORDER_TYPES[normalizeKey(item.orderType ?? item.type)] ?? null,
      timeInForce: ORDER_TIFS[normalizeKey(item.timeInForce ?? item.tif)] ?? null,
      route: text(item.route, 16) || "—",
      orderStatus,
      createdDate: parseIsoDate(item.createdDate, item.createDate, item.createdAt, item.startTime),
      lastUpdated: parseIsoDate(item.lastUpdated, item.updatedDate, item.transactTime, item.executedDate),
    });
  }
  if (out.length <= MAX_ORDERS) return out;
  // Over the cap: keep the newest (the desk sorts for display), so the ones left out are the oldest.
  const when = (o: TzDoneOrder) => Date.parse(o.lastUpdated ?? o.createdDate ?? "") || 0;
  return [...out].sort((a, b) => when(b) - when(a)).slice(0, MAX_ORDERS);
}

/** Turns raw TradeZero relay replies into a `TradeZeroFeed` ready for `deskFromTradeZero`. */
export function tradeZeroFeedFromRelay(params: {
  accountRaw: unknown;
  positionsRaw: unknown;
  pnlRaw: unknown;
  ordersRaw: unknown;
  env: TradeZeroEnv;
  /** The type TradeZero's own accounts list gave for this account, if the detail reply omits it. */
  listedAccountType?: "Paper" | "Live" | null;
  /** The account these replies are for; a detail reply naming another account is not trusted. */
  accountId?: string | null;
  updatedAt: string;
  errors?: string[];
}): TradeZeroFeed {
  const positions = mapTradeZeroPositions(params.positionsRaw);
  const errors = (params.errors ?? []).slice(0, 5);
  return {
    sample: false,
    account: mapTradeZeroAccount(params.accountRaw, params.listedAccountType ?? null, params.accountId ?? null),
    positions,
    pnl: mapTradeZeroPnl(params.pnlRaw, positions),
    orders: mapTradeZeroOrders(params.ordersRaw),
    doneOrders: mapTradeZeroDoneOrders(params.ordersRaw),
    bridge: {
      updatedAt: params.updatedAt,
      source: "TradeZero",
      automation: "off",
      positions: {},
      activity: [],
      feed: {
        state: errors.length > 0 ? "error" : "ok",
        stream: "off",
        pollEveryMs: 10_000,
        errors,
      },
    },
  };
}
