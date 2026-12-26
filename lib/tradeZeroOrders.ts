// #613 Shared TradeZero order rules, route helpers, review wording, and order limits.
// Safe to import in both client components and server routes (no Node-only modules).
// Order validation rules mirror relay/tradezero/orders.mjs and are cross-checked in Vitest.

export const TRADEZERO_SYMBOL_RE = /^[A-Z0-9._-]{1,12}$/;
export const TRADEZERO_CLIENT_ORDER_ID_RE = /^[A-Za-z0-9-]{1,32}$/;
export const TRADEZERO_ORDER_PATH_ID_RE = /^[A-Za-z0-9-]{1,40}$/;
export const TRADEZERO_ROUTE_NAME_RE = /^[A-Za-z0-9._-]{1,32}$/;

export const TRADEZERO_MIN_ORDER_QUANTITY = 1;
// A format bound only (catches a garbled number), not a trading limit: TradeZero decides size.
export const TRADEZERO_MAX_ORDER_QUANTITY = 1_000_000_000;
export const TRADEZERO_MAX_PRICE = 1_000_000_000;

export const TRADEZERO_MAX_ORDER_SHARES_ENV = "TRADEZERO_MAX_ORDER_SHARES";
export const TRADEZERO_MAX_ORDER_VALUE_ENV = "TRADEZERO_MAX_ORDER_VALUE";
export const DEFAULT_TRADEZERO_MAX_ORDER_SHARES = 10_000;
export const DEFAULT_TRADEZERO_MAX_ORDER_VALUE = 50_000;
export const TRADEZERO_REFERENCE_PRICE_UNAVAILABLE_MESSAGE =
  "Can't check this order's size right now — use a Limit order.";

export const UNRESOLVED_POLL_INTERVAL_MS = 5_000;

/** The flood guard's 429 (lib/tradeZeroRateGuard.ts): its code, and the one line a person sees. */
export const TRADING_DESK_SLOW_DOWN_CODE = "slow_down";
export const TRADING_DESK_SLOW_DOWN_MESSAGE = "Too many requests at once. Try again in a moment.";
export const UNRESOLVED_POLL_DURATION_MS = 120_000;

export const TRADEZERO_TRADER_ACTIONS = ["Buy", "Sell", "Short", "Cover"] as const;
export type TradeZeroTraderAction = (typeof TRADEZERO_TRADER_ACTIONS)[number];

export const TRADEZERO_ORDER_SIDES = ["Buy", "Sell"] as const;
export type TradeZeroOrderSide = (typeof TRADEZERO_ORDER_SIDES)[number];

export const TRADEZERO_OPEN_CLOSE = ["Open", "Close"] as const;
export type TradeZeroOpenClose = (typeof TRADEZERO_OPEN_CLOSE)[number];

export const TRADEZERO_ORDER_TYPES = ["Market", "Limit", "Stop", "StopLimit"] as const;
export type TradeZeroOrderType = (typeof TRADEZERO_ORDER_TYPES)[number];

export const TRADEZERO_ORDER_TIFS = [
  "Day",
  "Day_Plus",
  "GoodTillCancel",
  "GTC_Plus",
  "AtTheOpening",
  "ImmediateOrCancel",
  "FillOrKill",
] as const;
export type TradeZeroTimeInForce = (typeof TRADEZERO_ORDER_TIFS)[number];

export const TRADEZERO_STANDARD_TIFS: readonly TradeZeroTimeInForce[] = [
  "Day",
  "Day_Plus",
  "GoodTillCancel",
  "GTC_Plus",
  "AtTheOpening",
];

export const TRADEZERO_EXTRA_TIFS: readonly TradeZeroTimeInForce[] = [
  "ImmediateOrCancel",
  "FillOrKill",
];

export const TRADEZERO_ORDER_TYPE_LABELS: Record<TradeZeroOrderType, string> = {
  Market: "Market",
  Limit: "Limit",
  Stop: "Stop",
  StopLimit: "Stop Limit",
};

export const TRADEZERO_TIF_LABELS: Record<TradeZeroTimeInForce, string> = {
  Day: "Day",
  Day_Plus: "Day+",
  GoodTillCancel: "GTC",
  GTC_Plus: "GTC+",
  AtTheOpening: "At the open",
  ImmediateOrCancel: "IOC",
  FillOrKill: "FOK",
};

export type TradeZeroRouteInfo = {
  routeName: string;
  orderTypes: TradeZeroOrderType[];
  securityTypes: string[];
  timesInForce: TradeZeroTimeInForce[];
};

export type ValidatedTradeZeroOrder = {
  securityType: "Stock";
  symbol: string;
  side: TradeZeroOrderSide;
  openClose: TradeZeroOpenClose;
  orderType: TradeZeroOrderType;
  orderQuantity: number;
  timeInForce: TradeZeroTimeInForce;
  limitPrice?: number;
  stopPrice?: number;
  clientOrderId: string;
  route: string;
};

export type TradeZeroOrderValidationResult =
  | { ok: true; order: ValidatedTradeZeroOrder }
  | { ok: false; code: string; message: string };

export type TradeZeroOrderResult = {
  clientOrderId: string;
  orderStatus: string;
  text: string | null;
  orderQuantity: number | null;
  leavesQuantity: number | null;
  executed: number | null;
  canceledQuantity: number | null;
  limitPrice: number | null;
  priceStop: number | null;
  priceAvg: number | null;
  orderType: string | null;
  side: string | null;
  openClose: string | null;
  route: string | null;
  symbol: string | null;
  timeInForce: string | null;
  startTime: string | null;
  lastUpdated: string | null;
};

export type TradeZeroOrderLimits = {
  maxShares: number;
  maxValue: number;
};

const ALLOWED_ORDER_KEYS = new Set([
  "securityType",
  "symbol",
  "side",
  "openClose",
  "orderType",
  "orderQuantity",
  "timeInForce",
  "limitPrice",
  "stopPrice",
  "clientOrderId",
  "route",
]);

const NON_CANCELLABLE_STATUSES = new Set([
  "rejected",
  "filled",
  "canceled",
  "cancelled",
  "expired",
  "doneforday",
  "pendingcancel",
]);

const BASE36 = "0123456789abcdefghijklmnopqrstuvwxyz";

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/** Maps Buy/Sell/Short/Cover into TradeZero's `(side, openClose)` fields. */
export function traderActionToFields(action: TradeZeroTraderAction): {
  side: TradeZeroOrderSide;
  openClose: TradeZeroOpenClose;
} {
  switch (action) {
    case "Buy":
      return { side: "Buy", openClose: "Open" };
    case "Sell":
      return { side: "Sell", openClose: "Close" };
    case "Short":
      return { side: "Sell", openClose: "Open" };
    case "Cover":
      return { side: "Buy", openClose: "Close" };
  }
}

export function fieldsToTraderAction(
  side: TradeZeroOrderSide,
  openClose: TradeZeroOpenClose,
): TradeZeroTraderAction {
  if (side === "Buy" && openClose === "Open") return "Buy";
  if (side === "Sell" && openClose === "Close") return "Sell";
  if (side === "Sell" && openClose === "Open") return "Short";
  return "Cover";
}

/** Validates a positive stock price: max 4 decimals under $1, max 2 decimals when >= $1. */
export function isValidOrderPrice(value: unknown): value is number {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0 || value > TRADEZERO_MAX_PRICE) {
    return false;
  }
  const maxDecimals = value >= 1 ? 2 : 4;
  return Number(value.toFixed(maxDecimals)) === value;
}

/**
 * A price typed into an order ticket: undefined when the box is empty, NaN when it is not a number
 * (validateTradeZeroOrder then refuses it). Shared by the desk's ticket and the alert ticket.
 */
export function parsePositiveNumberInput(raw: string): number | undefined {
  const trimmed = raw.trim();
  if (!trimmed) return undefined;
  const n = Number(trimmed);
  return Number.isFinite(n) ? n : NaN;
}

/** A share count typed into an order ticket: whole digits only, anything else is NaN. */
export function parseIntegerInput(raw: string): number {
  const trimmed = raw.trim();
  if (!/^\d+$/.test(trimmed)) return NaN;
  return Number(trimmed);
}

/** Generates a fresh 31-character clientOrderId (`rb-` + 28 random base36 chars). */
export function generateClientOrderId(): string {
  let out = "rb-";
  const buf = new Uint8Array(64);
  while (out.length < 31) {
    globalThis.crypto.getRandomValues(buf);
    for (let i = 0; i < buf.length && out.length < 31; i += 1) {
      // Rejection sampling to avoid modulo bias (252 = 7 * 36).
      if (buf[i] < 252) {
        out += BASE36[buf[i] % 36];
      }
    }
  }
  return out;
}

/**
 * Validates a TradeZero place-order payload against every API and safety rule.
 * Optionally checks route capabilities when `routeInfo` is supplied.
 */
export function validateTradeZeroOrder(
  raw: unknown,
  options?: { routeInfo?: TradeZeroRouteInfo | null },
): TradeZeroOrderValidationResult {
  if (!isPlainObject(raw)) {
    return { ok: false, code: "invalid_order", message: "Order must be an object." };
  }

  for (const key of Object.keys(raw)) {
    if (!ALLOWED_ORDER_KEYS.has(key)) {
      return { ok: false, code: "unknown_field", message: `Unknown order field: ${key}` };
    }
  }

  if (raw.securityType !== undefined && raw.securityType !== "Stock") {
    return { ok: false, code: "invalid_security_type", message: "Only Stock orders are supported." };
  }

  if (typeof raw.symbol !== "string") {
    return { ok: false, code: "invalid_symbol", message: "Symbol is required." };
  }
  const symbol = raw.symbol.trim().toUpperCase();
  if (!TRADEZERO_SYMBOL_RE.test(symbol)) {
    return {
      ok: false,
      code: "invalid_symbol",
      message: "Symbol must be 1–12 characters (letters, numbers, ., _, -).",
    };
  }

  if (typeof raw.side !== "string" || !(TRADEZERO_ORDER_SIDES as readonly string[]).includes(raw.side)) {
    return { ok: false, code: "invalid_side", message: "Side must be Buy or Sell." };
  }
  const side = raw.side as TradeZeroOrderSide;

  if (typeof raw.openClose !== "string" || !(TRADEZERO_OPEN_CLOSE as readonly string[]).includes(raw.openClose)) {
    return { ok: false, code: "invalid_open_close", message: "openClose must be Open or Close." };
  }
  const openClose = raw.openClose as TradeZeroOpenClose;

  if (typeof raw.orderType !== "string" || !(TRADEZERO_ORDER_TYPES as readonly string[]).includes(raw.orderType)) {
    return {
      ok: false,
      code: "invalid_order_type",
      message: "Order type must be Market, Limit, Stop, or StopLimit.",
    };
  }
  const orderType = raw.orderType as TradeZeroOrderType;

  if (
    typeof raw.orderQuantity !== "number" ||
    !Number.isSafeInteger(raw.orderQuantity) ||
    raw.orderQuantity < TRADEZERO_MIN_ORDER_QUANTITY ||
    raw.orderQuantity > TRADEZERO_MAX_ORDER_QUANTITY
  ) {
    return {
      ok: false,
      code: "invalid_quantity",
      message: "Shares must be a whole number from 1 to 1,000,000.",
    };
  }
  const orderQuantity = raw.orderQuantity;

  if (typeof raw.timeInForce !== "string" || !(TRADEZERO_ORDER_TIFS as readonly string[]).includes(raw.timeInForce)) {
    return { ok: false, code: "invalid_tif", message: "Unsupported time in force." };
  }
  const timeInForce = raw.timeInForce as TradeZeroTimeInForce;

  if (typeof raw.clientOrderId !== "string" || !TRADEZERO_CLIENT_ORDER_ID_RE.test(raw.clientOrderId)) {
    return {
      ok: false,
      code: "invalid_client_order_id",
      message: "clientOrderId must be 1–32 letters, numbers, or hyphens.",
    };
  }
  const clientOrderId = raw.clientOrderId;

  if (typeof raw.route !== "string" || !TRADEZERO_ROUTE_NAME_RE.test(raw.route.trim())) {
    return { ok: false, code: "invalid_route", message: "A valid route is required." };
  }
  const route = raw.route.trim();

  const needsLimit = orderType === "Limit" || orderType === "StopLimit";
  const needsStop = orderType === "Stop" || orderType === "StopLimit";

  let limitPrice: number | undefined;
  if (needsLimit) {
    if (!isValidOrderPrice(raw.limitPrice)) {
      return {
        ok: false,
        code: "invalid_limit_price",
        message: "Limit price must be above 0 (up to 2 decimals at $1+, up to 4 decimals under $1).",
      };
    }
    limitPrice = raw.limitPrice;
  } else if (raw.limitPrice !== undefined) {
    return {
      ok: false,
      code: "unexpected_limit_price",
      message: `${orderType} orders must not include a limit price.`,
    };
  }

  let stopPrice: number | undefined;
  if (needsStop) {
    if (!isValidOrderPrice(raw.stopPrice)) {
      return {
        ok: false,
        code: "invalid_stop_price",
        message: "Stop price must be above 0 (up to 2 decimals at $1+, up to 4 decimals under $1).",
      };
    }
    stopPrice = raw.stopPrice;
  } else if (raw.stopPrice !== undefined) {
    return {
      ok: false,
      code: "unexpected_stop_price",
      message: `${orderType} orders must not include a stop price.`,
    };
  }

  // TradeZero order type / time-in-force combination rules
  if (orderType === "Market" && (timeInForce === "GoodTillCancel" || timeInForce === "GTC_Plus")) {
    return {
      ok: false,
      code: "invalid_combination",
      message: "Market orders cannot use GTC or GTC+.",
    };
  }

  if ((orderType === "Market" || orderType === "Stop") && timeInForce === "Day_Plus") {
    return {
      ok: false,
      code: "invalid_combination",
      message: "Market and Stop orders cannot use Day+.",
    };
  }

  if (orderType === "Stop" && timeInForce === "GTC_Plus") {
    return {
      ok: false,
      code: "invalid_combination",
      message: "Stop orders cannot use GTC+.",
    };
  }

  if (timeInForce === "AtTheOpening" && orderType !== "Market" && orderType !== "Limit") {
    return {
      ok: false,
      code: "invalid_combination",
      message: "At the open is only allowed for Market or Limit orders.",
    };
  }

  // Stop-Limit sanity check
  if (orderType === "StopLimit" && limitPrice !== undefined && stopPrice !== undefined) {
    if (side === "Buy" && limitPrice < stopPrice) {
      return {
        ok: false,
        code: "invalid_stop_limit_prices",
        message: "Buy stop-limit orders require limit price to be at least the stop price.",
      };
    }
    if (side === "Sell" && limitPrice > stopPrice) {
      return {
        ok: false,
        code: "invalid_stop_limit_prices",
        message: "Sell stop-limit orders require limit price to be at most the stop price.",
      };
    }
  }

  // Route capability check (fail closed: require positive evidence for Stock, orderType, and timeInForce)
  const routeInfo = options?.routeInfo;
  if (routeInfo) {
    if (routeInfo.routeName !== route) {
      return {
        ok: false,
        code: "route_not_allowed",
        message: `Route ${route} is not available for this account.`,
      };
    }
    if (!routeInfo.securityTypes.some((s) => s.toLowerCase() === "stock")) {
      return {
        ok: false,
        code: "security_type_not_on_route",
        message: `Stock orders are not available on route ${route}.`,
      };
    }
    if (!routeInfo.orderTypes.includes(orderType)) {
      return {
        ok: false,
        code: "order_type_not_on_route",
        message: `${TRADEZERO_ORDER_TYPE_LABELS[orderType]} orders are not available on route ${route}.`,
      };
    }
    if (!routeInfo.timesInForce.includes(timeInForce)) {
      return {
        ok: false,
        code: "tif_not_on_route",
        message: `${TRADEZERO_TIF_LABELS[timeInForce]} is not available on route ${route}.`,
      };
    }
  }

  const clean: ValidatedTradeZeroOrder = {
    securityType: "Stock",
    symbol,
    side,
    openClose,
    orderType,
    orderQuantity,
    timeInForce,
    clientOrderId,
    route,
    ...(limitPrice !== undefined ? { limitPrice } : {}),
    ...(stopPrice !== undefined ? { stopPrice } : {}),
  };

  return { ok: true, order: clean };
}

/** Defensively parses GET /v1/api/accounts/{id}/routes into supported Stock routes only. */
export function parseTradeZeroRoutes(raw: unknown): TradeZeroRouteInfo[] {
  const rows = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw.routes)
      ? raw.routes
      : [];

  const seen = new Set<string>();
  const out: TradeZeroRouteInfo[] = [];

  for (const row of rows) {
    if (!isPlainObject(row)) continue;
    const routeName = typeof row.routeName === "string" ? row.routeName.trim() : "";
    if (!TRADEZERO_ROUTE_NAME_RE.test(routeName) || seen.has(routeName)) continue;

    const securityTypes = Array.isArray(row.securityTypes)
      ? row.securityTypes.filter((v): v is string => typeof v === "string")
      : [];
    if (!securityTypes.some((s) => s.toLowerCase() === "stock")) {
      continue;
    }

    const orderTypes = Array.isArray(row.orderTypes)
      ? row.orderTypes.filter(
          (v): v is TradeZeroOrderType =>
            typeof v === "string" && (TRADEZERO_ORDER_TYPES as readonly string[]).includes(v),
        )
      : [];

    const timesInForce = Array.isArray(row.timesInForce)
      ? row.timesInForce.filter(
          (v): v is TradeZeroTimeInForce =>
            typeof v === "string" && (TRADEZERO_ORDER_TIFS as readonly string[]).includes(v),
        )
      : [];

    seen.add(routeName);
    out.push({ routeName, orderTypes, securityTypes, timesInForce });
  }

  return out;
}

/** Picks the default route: PAPER on paper, else SMART if listed, else first supporting `orderType`. */
export function pickDefaultTradeZeroRoute(
  routes: TradeZeroRouteInfo[],
  env: "paper" | "live" | null,
  orderType: TradeZeroOrderType,
): string {
  if (routes.length === 0) return env === "paper" ? "PAPER" : "";
  if (env === "paper") {
    const paper = routes.find((r) => r.routeName === "PAPER");
    if (paper) return paper.routeName;
  }
  const smartSupporting = routes.find(
    (r) => r.routeName === "SMART" && r.orderTypes.includes(orderType),
  );
  if (smartSupporting) return smartSupporting.routeName;
  const firstSupporting = routes.find((r) => r.orderTypes.includes(orderType));
  if (firstSupporting) return firstSupporting.routeName;
  const smartAny = routes.find((r) => r.routeName === "SMART");
  if (smartAny) return smartAny.routeName;
  return routes[0].routeName;
}

const KNOWN_WORKING_STATUSES = new Set(["new", "pendingnew", "accepted", "open", "working", "partiallyfilled", "partialfill", "replaced", "pendingreplace"]);

/**
 * True only for a status we positively recognise as "still working at TradeZero". Unknown words are
 * NOT working (used where being wrong could let a second replacement through).
 */
export function isKnownWorkingOrderStatus(status: string | null | undefined): boolean {
  if (!status) return false;
  return KNOWN_WORKING_STATUSES.has(status.toLowerCase().replace(/[^a-z]/g, ""));
}

/** True iff an order status can still be canceled (never Rejected, Filled, Canceled, Expired, DoneForDay). */
export function canCancelOrderStatus(status: string | null | undefined): boolean {
  if (!status) return true;
  const key = status.toLowerCase().replace(/[^a-z]/g, "");
  return !NON_CANCELLABLE_STATUSES.has(key);
}

function formatReviewPrice(value: number): string {
  const places = Math.abs(value) < 1 ? 4 : 2;
  return value.toLocaleString("en-US", {
    minimumFractionDigits: places,
    maximumFractionDigits: places,
  });
}

function tifReviewPhrase(tif: TradeZeroTimeInForce): string {
  switch (tif) {
    case "Day":
      return "good for the day";
    case "Day_Plus":
      return "good for the day plus extended hours";
    case "GoodTillCancel":
      return "good till canceled";
    case "GTC_Plus":
      return "good till canceled plus extended hours";
    case "AtTheOpening":
      return "at the open";
    case "ImmediateOrCancel":
      return "immediate or cancel";
    case "FillOrKill":
      return "fill or kill";
  }
}

/**
 * Formats one plain-English review sentence before submitting an order, e.g.:
 * "Buy 100 AAPL at a limit of $185.50, good for the day, route SMART, paper account PAPER-1"
 */
export function formatOrderReviewSentence(
  order: ValidatedTradeZeroOrder,
  /** What TradeZero says the account is; "unknown" when it didn't say. */
  env: "paper" | "live" | "unknown",
  accountId?: string,
): string {
  const action = fieldsToTraderAction(order.side, order.openClose);
  const qty = order.orderQuantity.toLocaleString("en-US");
  let priceClause: string;
  switch (order.orderType) {
    case "Market":
      priceClause = "at market";
      break;
    case "Limit":
      priceClause = `at a limit of $${formatReviewPrice(order.limitPrice ?? 0)}`;
      break;
    case "Stop":
      priceClause = `at a stop of $${formatReviewPrice(order.stopPrice ?? 0)}`;
      break;
    case "StopLimit":
      priceClause = `at a stop of $${formatReviewPrice(order.stopPrice ?? 0)} and a limit of $${formatReviewPrice(order.limitPrice ?? 0)}`;
      break;
  }
  const trimmedAccount = accountId?.trim();
  const envWord = env === "live" ? "real-money " : env === "paper" ? "paper " : "";
  const accountLabel = trimmedAccount ? `${envWord}account ${trimmedAccount}` : `${envWord}account`;
  return `${action} ${qty} ${order.symbol} ${priceClause}, ${tifReviewPhrase(order.timeInForce)}, route ${order.route}, ${accountLabel}`;
}

/**
 * Formats one plain-English review sentence before replacing an open order, e.g.:
 * "Replace order rb-1 with: Buy 100 AAPL at a limit of $185.50, good for the day, route SMART, paper account PAPER-1"
 */
export function formatReplaceOrderReviewSentence(
  oldOrderId: string,
  order: ValidatedTradeZeroOrder,
  env: "paper" | "live" | "unknown",
  accountId?: string,
): string {
  return `Replace order ${oldOrderId} with: ${formatOrderReviewSentence(order, env, accountId)}`;
}

const NY_SESSION_FORMATTER = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/New_York",
  weekday: "short",
  hour: "2-digit",
  minute: "2-digit",
  second: "2-digit",
  hourCycle: "h23",
});

export type TradeZeroMarketSession = "regular" | "extended";

/**
 * Returns whether `now` falls inside regular US stock market hours
 * (Mon–Fri 09:30:00–15:59:59 America/New_York, no holiday calendar) or extended hours.
 */
export function tradeZeroMarketSession(now: Date): TradeZeroMarketSession {
  const parts = NY_SESSION_FORMATTER.formatToParts(now);
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  const isWeekday = weekday !== "Sat" && weekday !== "Sun" && weekday.length > 0;
  const rawHour = Number(parts.find((p) => p.type === "hour")?.value);
  const hour = rawHour === 24 ? 0 : rawHour;
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  const second = Number(parts.find((p) => p.type === "second")?.value);

  const totalSeconds =
    Number.isFinite(hour) && Number.isFinite(minute) && Number.isFinite(second)
      ? hour * 3600 + minute * 60 + second
      : 10 * 3600;

  return isWeekday && totalSeconds >= 9 * 3600 + 30 * 60 && totalSeconds < 16 * 3600
    ? "regular"
    : "extended";
}

/**
 * Returns the default Time in Force for a TradeZero order:
 * - Regular session (Mon–Fri 09:30:00–15:59:59 America/New_York, no holiday calendar): "Day".
 * - Outside regular session (pre-market, after hours, weekends): "Day_Plus" when both the order
 *   type (not Market or Stop) and route support Day_Plus; otherwise "Day".
 */
export function defaultTradeZeroTimeInForce(
  now: Date,
  orderType: TradeZeroOrderType,
  route?: Pick<TradeZeroRouteInfo, "timesInForce"> | null,
): TradeZeroTimeInForce {
  if (tradeZeroMarketSession(now) === "regular") {
    return "Day";
  }

  if (orderType === "Market" || orderType === "Stop") {
    return "Day";
  }

  if (route && !route.timesInForce.includes("Day_Plus")) {
    return "Day";
  }

  return "Day_Plus";
}

/**
 * Re-evaluates the automatic default Time in Force when the trading session changes (e.g. across
 * 09:30 or 16:00 Eastern) or when order type / route changes. Returns `currentTif` untouched when
 * the user picked a TIF manually, is editing an open order, or has a review step open.
 */
export function resolveSessionTimeInForce(params: {
  now: Date;
  currentTif: TradeZeroTimeInForce;
  orderType: TradeZeroOrderType;
  route?: Pick<TradeZeroRouteInfo, "timesInForce"> | null;
  tifManuallyPicked: boolean;
  isEditing: boolean;
  hasReviewOpen: boolean;
}): TradeZeroTimeInForce {
  if (params.tifManuallyPicked || params.isEditing || params.hasReviewOpen) {
    return params.currentTif;
  }
  const preferred = defaultTradeZeroTimeInForce(params.now, params.orderType, params.route);
  if (!params.route || params.route.timesInForce.length === 0 || params.route.timesInForce.includes(preferred)) {
    return preferred;
  }
  if (params.route.timesInForce.includes("Day") && isOrderTypeTifValid(params.orderType, "Day", params.route)) {
    return "Day";
  }
  return (
    params.route.timesInForce.find((t) => isOrderTypeTifValid(params.orderType, t, params.route)) ??
    params.route.timesInForce[0]
  );
}

/** True iff the given `(orderType, tif)` combination is valid on TradeZero (and on `route`, if supplied). */
export function isOrderTypeTifValid(
  orderType: TradeZeroOrderType,
  tif: TradeZeroTimeInForce,
  route?: Pick<TradeZeroRouteInfo, "timesInForce"> | null,
): boolean {
  if (route && route.timesInForce.length > 0 && !route.timesInForce.includes(tif)) {
    return false;
  }
  if (orderType === "Market" && (tif === "GoodTillCancel" || tif === "GTC_Plus" || tif === "Day_Plus")) {
    return false;
  }
  if (orderType === "Stop" && (tif === "Day_Plus" || tif === "GTC_Plus" || tif === "AtTheOpening")) {
    return false;
  }
  if (orderType === "StopLimit" && tif === "AtTheOpening") {
    return false;
  }
  return true;
}

export type PositionTicketInput = {
  symbol: string;
  side: "Long" | "Short";
  shares: number;
};

export type PositionTicketFill = {
  symbol: string;
  action: "Sell" | "Cover";
  shares: string;
};

/** Maps a position row to the closing-order fields loaded into the OrderTicket on tap. */
export function positionToTicketFill(position: PositionTicketInput): PositionTicketFill {
  const absShares = Number.isFinite(position.shares) ? Math.round(Math.abs(position.shares)) : 0;
  return {
    symbol: position.symbol.trim().toUpperCase(),
    action: position.side === "Short" ? "Cover" : "Sell",
    shares: absShares > 0 ? String(absShares) : "",
  };
}

export type OpenOrderTicketInput = {
  id?: string;
  clientOrderId?: string;
  symbol: string;
  side: string | null;
  openClose?: string | null;
  type?: string | null;
  orderType?: string | null;
  tif?: string | null;
  timeInForce?: string | null;
  qty?: number;
  orderQuantity?: number;
  filled?: number;
  executed?: number | null;
  remaining?: number;
  leavesQuantity?: number | null;
  limitPrice?: number | null;
  stopPrice?: number | null;
  priceStop?: number | null;
  price?: string | null;
  route?: string | null;
};

export type OrderTicketDraft = {
  editingOrderId: string;
  seenExecuted: number;
  action: TradeZeroTraderAction;
  symbol: string;
  shares: string;
  orderType: TradeZeroOrderType;
  limitPrice: string;
  stopPrice: string;
  timeInForce: TradeZeroTimeInForce;
  route: string;
};

function formatEditablePrice(value: number | null | undefined): string {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return "";
  const decimals = value < 1 ? 4 : 2;
  return value.toFixed(decimals);
}

function parsePriceNumber(raw: string | undefined): number | null {
  if (!raw) return null;
  const cleaned = raw.replace(/,/g, "").trim();
  if (!cleaned) return null;
  const n = Number(cleaned);
  return Number.isFinite(n) && n > 0 ? n : null;
}

function resolveOpenOrderAction(side: string | null | undefined, openClose?: string | null): TradeZeroTraderAction {
  const sideKey = (side ?? "").trim().toLowerCase().replace(/[^a-z]/g, "");
  const ocKey = (openClose ?? "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (sideKey === "buy" && ocKey === "close") return "Cover";
  if (sideKey === "sell" && ocKey === "open") return "Short";
  if (sideKey === "buy" && ocKey === "open") return "Buy";
  if (sideKey === "sell" && ocKey === "close") return "Sell";
  if (sideKey === "sell") return "Sell";
  if (sideKey === "short" || sideKey === "sellshort" || sideKey === "shortsell") return "Short";
  if (sideKey === "cover" || sideKey === "buytocover") return "Cover";
  return "Buy";
}

function resolveOpenOrderType(rawType: string | null | undefined): TradeZeroOrderType {
  const key = (rawType ?? "").trim().toLowerCase().replace(/[^a-z]/g, "");
  if (key === "market" || key === "mkt") return "Market";
  if (key === "stop" || key === "stopmarket") return "Stop";
  if (key === "stoplimit") return "StopLimit";
  return "Limit";
}

function resolveOpenOrderTif(rawTif: string | null | undefined): TradeZeroTimeInForce {
  const key = (rawTif ?? "").trim().toLowerCase().replace(/[^a-z+]/g, "");
  if (key === "day+" || key === "dayplus") return "Day_Plus";
  if (key === "gtc" || key === "goodtillcancel") return "GoodTillCancel";
  if (key === "gtc+" || key === "gtcplus") return "GTC_Plus";
  if (key === "atopen" || key === "attheopen" || key === "attheopening" || key === "opg") return "AtTheOpening";
  if (key === "ioc" || key === "immediateorcancel") return "ImmediateOrCancel";
  if (key === "fok" || key === "fillorkill") return "FillOrKill";
  return "Day";
}

/** Maps an open order (from the desk table or TradeZero payload) into OrderTicket editing fields. */
export function openOrderToTicketDraft(order: OpenOrderTicketInput): OrderTicketDraft {
  const editingOrderId = (order.id ?? order.clientOrderId ?? "").trim();
  const action = resolveOpenOrderAction(order.side, order.openClose);
  const symbol = order.symbol.trim().toUpperCase();
  const orderType = resolveOpenOrderType(order.orderType ?? order.type);
  const timeInForce = resolveOpenOrderTif(order.timeInForce ?? order.tif);

  const rawQty =
    typeof order.remaining === "number" && Number.isFinite(order.remaining) && order.remaining > 0
      ? order.remaining
      : typeof order.leavesQuantity === "number" && Number.isFinite(order.leavesQuantity) && order.leavesQuantity > 0
        ? order.leavesQuantity
        : typeof order.qty === "number" && Number.isFinite(order.qty) && order.qty > 0
          ? order.qty
          : typeof order.orderQuantity === "number" && Number.isFinite(order.orderQuantity) && order.orderQuantity > 0
            ? order.orderQuantity
            : 0;
  const shares = rawQty > 0 ? String(Math.round(Math.abs(rawQty))) : "";

  let limitNum = typeof order.limitPrice === "number" && Number.isFinite(order.limitPrice) && order.limitPrice > 0 ? order.limitPrice : null;
  let stopNum =
    typeof order.stopPrice === "number" && Number.isFinite(order.stopPrice) && order.stopPrice > 0
      ? order.stopPrice
      : typeof order.priceStop === "number" && Number.isFinite(order.priceStop) && order.priceStop > 0
        ? order.priceStop
        : null;

  // Fallback to formatted price label when numeric prices aren't supplied directly.
  if (order.price) {
    if (orderType === "Limit" && limitNum === null) {
      limitNum = parsePriceNumber(order.price);
    } else if (orderType === "Stop" && stopNum === null) {
      const m = order.price.match(/Stop\s+([\d,]+(?:\.\d+)?)/i);
      stopNum = parsePriceNumber(m?.[1] ?? order.price);
    } else if (orderType === "StopLimit") {
      if (stopNum === null) {
        const mStop = order.price.match(/Stop\s+([\d,]+(?:\.\d+)?)/i);
        stopNum = parsePriceNumber(mStop?.[1]);
      }
      if (limitNum === null) {
        const mLmt = order.price.match(/Lmt\s+([\d,]+(?:\.\d+)?)/i);
        limitNum = parsePriceNumber(mLmt?.[1]);
      }
    }
  }

  const limitPrice = orderType === "Limit" || orderType === "StopLimit" ? formatEditablePrice(limitNum) : "";
  const stopPrice = orderType === "Stop" || orderType === "StopLimit" ? formatEditablePrice(stopNum) : "";

  const rawRoute = (order.route ?? "").trim();
  const route = rawRoute && rawRoute !== "—" ? rawRoute : "";

  const totalQty =
    typeof order.qty === "number" && Number.isFinite(order.qty) && order.qty >= 0
      ? order.qty
      : typeof order.orderQuantity === "number" && Number.isFinite(order.orderQuantity) && order.orderQuantity >= 0
        ? order.orderQuantity
        : null;
  const remQty =
    typeof order.remaining === "number" && Number.isFinite(order.remaining) && order.remaining >= 0
      ? order.remaining
      : typeof order.leavesQuantity === "number" && Number.isFinite(order.leavesQuantity) && order.leavesQuantity >= 0
        ? order.leavesQuantity
        : null;
  const seenExecuted =
    typeof order.filled === "number" && Number.isFinite(order.filled) && order.filled >= 0
      ? Math.round(order.filled)
      : typeof order.executed === "number" && Number.isFinite(order.executed) && order.executed >= 0
        ? Math.round(order.executed)
        : totalQty !== null && remQty !== null
          ? Math.max(0, Math.round(totalQty - remQty))
          : 0;

  return {
    editingOrderId,
    seenExecuted,
    action,
    symbol,
    shares,
    orderType,
    limitPrice,
    stopPrice,
    timeInForce,
    route,
  };
}

function optionalNum(value: unknown): number | null {
  const n =
    typeof value === "number"
      ? value
      : typeof value === "string" && value.trim() !== ""
        ? Number(value)
        : NaN;
  return Number.isFinite(n) ? n : null;
}

function optionalText(value: unknown, max = 300): string | null {
  if (typeof value !== "string" && typeof value !== "number") return null;
  const cleaned = String(value).replace(/[\u0000-\u001f\u007f]/g, "").trim().slice(0, max);
  return cleaned.length > 0 ? cleaned : null;
}

/** Defensively parses TradeZero's 200 order object returned by place, getOrder, or cancel. */
export function parseTradeZeroOrderResult(raw: unknown): TradeZeroOrderResult | null {
  if (!isPlainObject(raw)) return null;
  // Confirmed order evidence needs both an order identity and TradeZero's orderStatus. A generic
  // envelope like {status:"OK"} is NOT an order and must never count as "Working".
  const clientOrderId = optionalText(raw.clientOrderId ?? raw.orderId, 64);
  const orderStatus = optionalText(raw.orderStatus, 40);
  if (!clientOrderId || !orderStatus) return null;
  if (!/^[A-Za-z][A-Za-z_ ]{1,39}$/.test(orderStatus) || /^ok$/i.test(orderStatus)) return null;
  return {
    clientOrderId,
    orderStatus,
    text: optionalText(raw.text, 500),
    orderQuantity: optionalNum(raw.orderQuantity),
    leavesQuantity: optionalNum(raw.leavesQuantity),
    executed: optionalNum(raw.executed),
    canceledQuantity: optionalNum(raw.canceledQuantity),
    limitPrice: optionalNum(raw.limitPrice),
    priceStop: optionalNum(raw.priceStop ?? raw.stopPrice),
    priceAvg: optionalNum(raw.priceAvg),
    orderType: optionalText(raw.orderType, 32),
    side: optionalText(raw.side, 16),
    openClose: optionalText(raw.openClose, 16),
    route: optionalText(raw.route, 32),
    symbol: optionalText(raw.symbol, 16),
    timeInForce: optionalText(raw.timeInForce, 32),
    startTime: optionalText(raw.startTime, 64),
    lastUpdated: optionalText(raw.lastUpdated, 64),
  };
}

/**
 * Extracts (clientOrderId, orderStatus, text) for every order returned by TradeZero's
 * `/orders` endpoint (all statuses, including Filled/Rejected/Canceled) for server-side
 * reconciliation of unconfirmed order log rows.
 */
export function extractTradeZeroOrderStatuses(
  raw: unknown,
): Array<{ clientOrderId: string; orderStatus: string; text: string | null }> {
  const rows = Array.isArray(raw)
    ? raw
    : isPlainObject(raw) && Array.isArray(raw.orders)
      ? raw.orders
      : [];
  const out: Array<{ clientOrderId: string; orderStatus: string; text: string | null }> = [];
  for (const item of rows) {
    const parsed = parseTradeZeroOrderResult(item);
    if (!parsed || !parsed.clientOrderId) continue;
    out.push({
      clientOrderId: parsed.clientOrderId,
      orderStatus: parsed.orderStatus,
      text: parsed.text,
    });
  }
  return out;
}

export type CancelOrderStatusClassification =
  | { kind: "cancelled" }
  | { kind: "finished"; verb: "filled" | "finished" }
  | { kind: "pending" };

/**
 * Classifies an order status returned by cancel or a follow-up `getOrder` when replacing an order.
 * Only an explicit final cancelled status (`Canceled` / `Cancelled`, case-insensitive) counts as
 * cancelled; terminal non-cancelled statuses count as finished; everything else stays pending.
 */
export function classifyCancelOrderStatus(
  order: TradeZeroOrderResult | null,
): CancelOrderStatusClassification {
  if (!order) return { kind: "pending" };
  const key = order.orderStatus.toLowerCase().replace(/[^a-z]/g, "");
  if (key === "canceled" || key === "cancelled") {
    return { kind: "cancelled" };
  }
  if (key === "filled") {
    return { kind: "finished", verb: "filled" };
  }
  if (
    key === "rejected" ||
    key === "expired" ||
    key === "doneforday" ||
    key === "done" ||
    key === "replaced" ||
    key === "stopped"
  ) {
    return { kind: "finished", verb: "finished" };
  }
  if (key === "partiallyfilled" && order.leavesQuantity !== null && order.leavesQuantity <= 0) {
    return { kind: "finished", verb: "finished" };
  }
  return { kind: "pending" };
}

/** Turns a TradeZero order response into the short plain-English status shown on the ticket. */
export function formatOrderOutcomeMessage(order: TradeZeroOrderResult): {
  kind: "ok" | "rejected" | "pending";
  headline: string;
} {
  const key = order.orderStatus.toLowerCase().replace(/[^a-z]/g, "");
  if (key === "rejected") {
    return {
      kind: "rejected",
      headline: order.text ? `Rejected: ${order.text}` : "Rejected",
    };
  }
  if (key === "filled") {
    return {
      kind: "ok",
      headline:
        order.priceAvg !== null && order.priceAvg > 0
          ? `Filled at $${formatReviewPrice(order.priceAvg)}`
          : "Filled",
    };
  }
  if (key === "partiallyfilled") {
    return {
      kind: "ok",
      headline:
        order.priceAvg !== null && order.priceAvg > 0
          ? `Partially filled at $${formatReviewPrice(order.priceAvg)}`
          : "Partially filled",
    };
  }
  if (key === "canceled" || key === "cancelled") {
    return { kind: "ok", headline: "Canceled" };
  }
  if (key === "expired") {
    return { kind: "ok", headline: "Expired" };
  }
  if (key === "doneforday") {
    return { kind: "ok", headline: "Done for day" };
  }
  if (key === "pendingcancel") {
    return { kind: "pending", headline: "Pending cancel" };
  }
  return { kind: "ok", headline: "Working" };
}

/** Reads optional server-side share and dollar limits from env (with safe defaults). */
export function readTradeZeroOrderLimits(
  env: Record<string, string | undefined> = typeof process !== "undefined" ? process.env : {},
): TradeZeroOrderLimits {
  const parsePositive = (raw: string | undefined, fallback: number, integer: boolean): number => {
    if (!raw || !raw.trim()) return fallback;
    const n = Number(raw.trim());
    if (!Number.isFinite(n) || n <= 0) return fallback;
    return integer ? Math.floor(n) : n;
  };
  return {
    maxShares: parsePositive(env[TRADEZERO_MAX_ORDER_SHARES_ENV], DEFAULT_TRADEZERO_MAX_ORDER_SHARES, true),
    maxValue: parsePositive(env[TRADEZERO_MAX_ORDER_VALUE_ENV], DEFAULT_TRADEZERO_MAX_ORDER_VALUE, false),
  };
}

/** Enforces server-configured share and dollar value limits before placing an order. */
export function checkTradeZeroOrderLimits(
  order: ValidatedTradeZeroOrder,
  limits: TradeZeroOrderLimits,
  referencePrice?: number | null,
):
  | { ok: true }
  | {
      ok: false;
      code: "max_shares_exceeded" | "max_value_exceeded" | "reference_price_unavailable";
      message: string;
    } {
  if (order.orderQuantity > limits.maxShares) {
    return {
      ok: false,
      code: "max_shares_exceeded",
      message: `Order of ${order.orderQuantity.toLocaleString("en-US")} shares exceeds the maximum limit of ${limits.maxShares.toLocaleString("en-US")} shares.`,
    };
  }

  const hasValidRefPrice =
    typeof referencePrice === "number" && Number.isFinite(referencePrice) && referencePrice > 0;

  let unitPrice: number | null = null;
  if (order.orderType === "Limit") {
    unitPrice = order.limitPrice ?? null;
  } else if (order.orderType === "StopLimit") {
    if (order.limitPrice !== undefined && order.stopPrice !== undefined) {
      unitPrice = Math.max(order.limitPrice, order.stopPrice);
    }
  } else if (order.orderType === "Market") {
    if (!hasValidRefPrice) {
      return {
        ok: false,
        code: "reference_price_unavailable",
        message: TRADEZERO_REFERENCE_PRICE_UNAVAILABLE_MESSAGE,
      };
    }
    unitPrice = referencePrice;
  } else if (order.orderType === "Stop") {
    if (!hasValidRefPrice) {
      return {
        ok: false,
        code: "reference_price_unavailable",
        message: TRADEZERO_REFERENCE_PRICE_UNAVAILABLE_MESSAGE,
      };
    }
    unitPrice =
      typeof order.stopPrice === "number" && Number.isFinite(order.stopPrice) && order.stopPrice > 0
        ? Math.max(order.stopPrice, referencePrice)
        : referencePrice;
  }

  if (unitPrice === null) {
    return {
      ok: false,
      code: "reference_price_unavailable",
      message: TRADEZERO_REFERENCE_PRICE_UNAVAILABLE_MESSAGE,
    };
  }

  const estimatedValue = order.orderQuantity * unitPrice;
  if (estimatedValue > limits.maxValue) {
    const estStr = estimatedValue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const maxStr = limits.maxValue.toLocaleString("en-US", { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    return {
      ok: false,
      code: "max_value_exceeded",
      message: `Estimated order value ($${estStr}) exceeds the maximum limit of $${maxStr}.`,
    };
  }

  return { ok: true };
}

export type TradeZeroUnconfirmedOrder = {
  id: string;
  /** The account and paper/live the order was sent for (Check again / Clear use these). */
  accountId: string | null;
  env: string | null;
  symbol: string | null;
  side: string | null;
  quantity: number | null;
  createdAt: string | null;
};

export type UnresolvedOrderState = {
  clientOrderId: string;
  accountId: string;
  generation: string;
  startedAtMs: number;
  lastCheckedAtMs: number | null;
  checkError: string | null;
  autoPollingExpired: boolean;
  seenOnServer?: boolean;
  /** The account the order was sent for; look-ups and Clear always use this, never the open account. */
  orderAccountId?: string | null;
  symbol?: string | null;
  side?: string | null;
  quantity?: number | null;
  createdAt?: string | null;
  /** Optional custom banner text (e.g. when a replace cancelled the old order and the new one is unconfirmed). */
  bannerMessage?: string | null;
};

export type UnresolvedLookupReply =
  | {
      kind: "found";
      clientOrderId: string;
      outcome: { kind: "ok" | "rejected" | "pending"; headline: string };
    }
  | { kind: "not_found" }
  | { kind: "error"; message: string };

export type ResolvedOrderFeedback = {
  kind: "ok" | "rejected";
  headline: string;
  detail?: string;
};

/** Exact banner copy shown when a placement cannot be confirmed yet. */
export function formatUnresolvedOrderBannerMessage(clientOrderId: string): string {
  return `We can't confirm this order yet (id ${clientOrderId}). It may still reach TradeZero. Don't place it again until it shows up or you've checked in TradeZero.`;
}

/** Banner copy shown when a replace cancelled the old order but the new order cannot be confirmed yet. */
export function formatReplaceUnresolvedBannerMessage(oldOrderId: string, newClientOrderId: string): string {
  return `The old order (${oldOrderId}) was cancelled. ${formatUnresolvedOrderBannerMessage(newClientOrderId)}`;
}

export function createUnresolvedOrderState(params: {
  clientOrderId: string;
  accountId: string;
  generation: string;
  nowMs: number;
  seenOnServer?: boolean;
  symbol?: string | null;
  side?: string | null;
  quantity?: number | null;
  createdAt?: string | null;
  bannerMessage?: string | null;
}): UnresolvedOrderState {
  return {
    clientOrderId: params.clientOrderId,
    accountId: params.accountId,
    generation: params.generation,
    startedAtMs: params.nowMs,
    lastCheckedAtMs: null,
    checkError: null,
    autoPollingExpired: false,
    ...(params.seenOnServer !== undefined ? { seenOnServer: params.seenOnServer } : {}),
    ...(params.symbol !== undefined ? { symbol: params.symbol } : {}),
    ...(params.side !== undefined ? { side: params.side } : {}),
    ...(params.quantity !== undefined ? { quantity: params.quantity } : {}),
    ...(params.createdAt !== undefined ? { createdAt: params.createdAt } : {}),
    ...(params.bannerMessage !== undefined ? { bannerMessage: params.bannerMessage } : {}),
  };
}

/**
 * Reconciles client unresolved-order state with the server's authoritative `unconfirmedOrder`
 * field from the desk API (so reloads, remounts, and other tabs always see the server block,
 * and reconciliation or clearing on another tab automatically unblocks once confirmed).
 */
export function syncUnresolvedOrderWithServer(
  local: UnresolvedOrderState | null,
  serverUnconfirmed: TradeZeroUnconfirmedOrder | null,
  binding: { accountId: string; generation: string },
  nowMs: number,
): UnresolvedOrderState | null {
  if (serverUnconfirmed && serverUnconfirmed.id) {
    const parsedCreated = serverUnconfirmed.createdAt ? Date.parse(serverUnconfirmed.createdAt) : NaN;
    if (local && local.clientOrderId === serverUnconfirmed.id) {
      return {
        ...local,
        accountId: binding.accountId,
        generation: binding.generation,
        orderAccountId: serverUnconfirmed.accountId ?? local.orderAccountId ?? local.accountId,
        seenOnServer: true,
        symbol: serverUnconfirmed.symbol,
        side: serverUnconfirmed.side,
        quantity: serverUnconfirmed.quantity,
        createdAt: serverUnconfirmed.createdAt,
      };
    }
    const startedAtMs = Number.isFinite(parsedCreated) ? parsedCreated : nowMs;
    return {
      clientOrderId: serverUnconfirmed.id,
      accountId: binding.accountId,
      generation: binding.generation,
      startedAtMs,
      lastCheckedAtMs: null,
      checkError: null,
      autoPollingExpired: nowMs - startedAtMs >= UNRESOLVED_POLL_DURATION_MS,
      seenOnServer: true,
      orderAccountId: serverUnconfirmed.accountId ?? null,
      symbol: serverUnconfirmed.symbol,
      side: serverUnconfirmed.side,
      quantity: serverUnconfirmed.quantity,
      createdAt: serverUnconfirmed.createdAt,
    };
  }

  // Server has no unconfirmed order: if local state was backed by the server, it has been
  // reconciled or cleared on the server -> unblock. If local state was never seen on the server
  // (e.g., network dropped mid-flight), keep it until Check again or explicit clear.
  if (local?.seenOnServer) {
    return null;
  }
  return local;
}

/**
 * Explicit pre-send refusal error codes returned by `POST /api/trading-desk/tradezero/order`
 * strictly BEFORE sending an order to TradeZero. Any other failure (network error, non-JSON,
 * HTTP 5xx, gateway 502/504, 200 with unexpected body, or unknown error) is treated as
 * unresolved so the user never double-places.
 */
export const EXPLICIT_PRE_SEND_REFUSAL_CODES = new Set([
  "forbidden_origin",
  "not_found",
  "not_connected",
  "no_account_selected",
  "account_mismatch",
  "invalid_json",
  "invalid_body",
  "invalid_order",
  "unknown_field",
  "invalid_security_type",
  "invalid_symbol",
  "invalid_side",
  "invalid_open_close",
  "invalid_order_type",
  "invalid_quantity",
  "invalid_seen_executed",
  "invalid_tif",
  "invalid_client_order_id",
  "invalid_route",
  "invalid_limit_price",
  "unexpected_limit_price",
  "invalid_stop_price",
  "unexpected_stop_price",
  "invalid_combination",
  "invalid_stop_limit_prices",
  "route_not_allowed",
  "security_type_not_on_route",
  "order_type_not_on_route",
  "tif_not_on_route",
  "max_shares_exceeded",
  "max_value_exceeded",
  "live_trading_off",
  "unconfirmed_order",
  "duplicate_client_order_id",
  "already_replacing",
  "reconnect_required",
  // The server's flood guard (lib/tradeZeroRateGuard.ts) answers before anything is sent or logged.
  "slow_down",
]);

export type PlaceOrderResponseInput =
  | {
      networkError: true;
      reviewedClientOrderId: string;
    }
  | {
      networkError?: false;
      httpStatus: number;
      body: unknown;
      reviewedClientOrderId: string;
    };

export type PlaceOrderClassification =
  | {
      kind: "confirmed";
      clientOrderId: string;
      feedback: ResolvedOrderFeedback;
    }
  | {
      kind: "not_sent";
      error: string;
      message: string;
      refreshDesk: boolean;
      clearReview: boolean;
      unconfirmedOrder?: TradeZeroUnconfirmedOrder | null;
    }
  | {
      kind: "unresolved";
      clientOrderId: string;
      clearReview: false;
      refreshDesk: true;
    };

/**
 * Classifies the outcome of `POST /api/trading-desk/tradezero/order` on the client.
 * Fails safe to `unresolved` for network errors, non-JSON bodies, HTTP 5xx (including 502/504),
 * 200 with unexpected body, or any response that is not an explicit pre-send server refusal or a
 * well-formed confirmed order reply.
 */
export function classifyPlaceOrderResponse(input: PlaceOrderResponseInput): PlaceOrderClassification {
  if (input.networkError) {
    return {
      kind: "unresolved",
      clientOrderId: input.reviewedClientOrderId,
      clearReview: false,
      refreshDesk: true,
    };
  }

  const { httpStatus, body, reviewedClientOrderId } = input;
  if (!isPlainObject(body)) {
    return {
      kind: "unresolved",
      clientOrderId: reviewedClientOrderId,
      clearReview: false,
      refreshDesk: true,
    };
  }

  // Explicit unresolved marker from server (including 504 or 401 reconnect during lookup)
  if (body.outcome === "unresolved") {
    const cid = optionalText(body.clientOrderId, 64) ?? reviewedClientOrderId;
    return {
      kind: "unresolved",
      clientOrderId: cid,
      clearReview: false,
      refreshDesk: true,
    };
  }

  // Any HTTP 5xx (500, 502, 503, 504, etc.) is ambiguous -> unresolved
  if (httpStatus >= 500) {
    return {
      kind: "unresolved",
      clientOrderId: reviewedClientOrderId,
      clearReview: false,
      refreshDesk: true,
    };
  }

  // 2xx must carry a well-formed confirmed order outcome; otherwise ambiguous -> unresolved
  if (httpStatus >= 200 && httpStatus < 300) {
    const outcomeRaw = body.outcome;
    if (
      body.ok === true &&
      isPlainObject(outcomeRaw) &&
      (outcomeRaw.kind === "ok" || outcomeRaw.kind === "rejected" || outcomeRaw.kind === "pending") &&
      typeof outcomeRaw.headline === "string" &&
      outcomeRaw.headline.trim().length > 0 &&
      (typeof body.clientOrderId === "string" && body.clientOrderId.trim().length > 0)
    ) {
      const clientOrderId = body.clientOrderId.trim();
      return {
        kind: "confirmed",
        clientOrderId,
        feedback: {
          kind: outcomeRaw.kind === "rejected" ? "rejected" : "ok",
          headline: outcomeRaw.headline.trim(),
          detail: `Order ID ${clientOrderId}`,
        },
      };
    }

    return {
      kind: "unresolved",
      clientOrderId: reviewedClientOrderId,
      clearReview: false,
      refreshDesk: true,
    };
  }

  // Only explicit 4xx refusals made by the server before sending count as "not sent".
  if (httpStatus >= 400 && httpStatus < 500) {
    const errorCode = typeof body.error === "string" ? body.error.trim() : "";
    if (EXPLICIT_PRE_SEND_REFUSAL_CODES.has(errorCode)) {
      const message =
        typeof body.message === "string" && body.message.trim().length > 0
          ? body.message.trim()
          : "Order wasn't placed.";
      const unconfirmedOrder: TradeZeroUnconfirmedOrder | null =
        errorCode === "unconfirmed_order" && typeof body.clientOrderId === "string" && body.clientOrderId.trim()
          ? {
              id: body.clientOrderId.trim(),
              accountId: optionalText(body.accountId, 40),
              env: optionalText(body.env, 8),
              symbol: optionalText(body.symbol, 16),
              side: optionalText(body.side, 16),
              quantity: optionalNum(body.quantity),
              createdAt: optionalText(body.createdAt, 64),
            }
          : null;
      return {
        kind: "not_sent",
        error: errorCode,
        message,
        refreshDesk:
          httpStatus === 409 ||
          errorCode === "reconnect_required" ||
          errorCode === "unconfirmed_order",
        clearReview: errorCode !== "unconfirmed_order",
        ...(unconfirmedOrder ? { unconfirmedOrder } : {}),
      };
    }
  }

  // Any other status or unrecognised error code -> fail safe as unresolved
  return {
    kind: "unresolved",
    clientOrderId: reviewedClientOrderId,
    clearReview: false,
    refreshDesk: true,
  };
}

export const REPLACE_UNKNOWN_MESSAGE =
  "We couldn't confirm what happened to this change. Check the order list before trying again.";

export type ReplaceOrderClassification =
  | {
      kind: "replaced";
      clientOrderId: string;
      feedback: ResolvedOrderFeedback;
    }
  | {
      kind: "cancel_failed";
      error: string;
      message: string;
      exitEditing: boolean;
      refreshDesk: true;
    }
  | {
      kind: "old_order_finished";
      message: string;
      exitEditing: true;
      refreshDesk: true;
    }
  | {
      kind: "cancel_unconfirmed";
      error: string;
      message: string;
      exitEditing: true;
      refreshDesk: true;
    }
  | {
      kind: "cancel_unknown";
      error: string;
      message: string;
      exitEditing: true;
      refreshDesk: true;
    }
  | {
      kind: "cancelled_not_replaced";
      message: string;
      refreshDesk: true;
    }
  | {
      kind: "not_sent";
      error: string;
      message: string;
      refreshDesk: true;
      clearReview: boolean;
      unconfirmedOrder?: TradeZeroUnconfirmedOrder | null;
    }
  | {
      kind: "cancelled_unconfirmed";
      clientOrderId: string;
      bannerMessage?: string;
      clearReview: false;
      refreshDesk: true;
    }
  | {
      kind: "unknown";
      clientOrderId: string;
      message: string;
      clearReview: false;
      refreshDesk: true;
    };

/**
 * Classifies the outcome of `POST /api/trading-desk/tradezero/order/[clientOrderId]/replace`.
 * A network error, non-JSON body, generic 5xx, or unexpected reply from our server means `unknown`
 * (never claims the old order was cancelled). Every outcome refreshes the desk orders.
 */
export function classifyReplaceOrderResponse(
  input: PlaceOrderResponseInput & { oldOrderId: string },
): ReplaceOrderClassification {
  if (input.networkError) {
    return {
      kind: "unknown",
      clientOrderId: input.reviewedClientOrderId,
      message: REPLACE_UNKNOWN_MESSAGE,
      clearReview: false,
      refreshDesk: true,
    };
  }

  const { httpStatus, body, reviewedClientOrderId, oldOrderId } = input;
  if (!isPlainObject(body)) {
    return {
      kind: "unknown",
      clientOrderId: reviewedClientOrderId,
      message: REPLACE_UNKNOWN_MESSAGE,
      clearReview: false,
      refreshDesk: true,
    };
  }

  if (httpStatus >= 200 && httpStatus < 300 && body.outcome === "replaced" && body.ok === true) {
    const cid = optionalText(body.clientOrderId, 64) ?? reviewedClientOrderId;
    const headline = optionalText(body.message, 300) ?? "Order updated.";
    return {
      kind: "replaced",
      clientOrderId: cid,
      feedback: {
        kind: "ok",
        headline,
        detail: `Order ID ${cid}`,
      },
    };
  }

  if (body.outcome === "cancel_failed") {
    const errorCode = typeof body.error === "string" ? body.error.trim() : "cancel_failed";
    const message = optionalText(body.message, 500) ?? "That order couldn't be changed. It was left as it was.";
    return {
      kind: "cancel_failed",
      error: errorCode,
      message,
      exitEditing: httpStatus === 404 || errorCode === "order_not_found",
      refreshDesk: true,
    };
  }

  if (body.outcome === "old_order_finished") {
    const message =
      optionalText(body.message, 500) ??
      "That order already finished before it could be changed. No new order was placed.";
    return {
      kind: "old_order_finished",
      message,
      exitEditing: true,
      refreshDesk: true,
    };
  }

  if (body.outcome === "cancel_unconfirmed") {
    const errorCode = typeof body.error === "string" ? body.error.trim() : "cancel_unconfirmed";
    const message =
      optionalText(body.message, 500) ??
      "The cancel was sent, but TradeZero hasn't confirmed it yet. No new order was placed. Check the order list and try again.";
    return {
      kind: "cancel_unconfirmed",
      error: errorCode,
      message,
      exitEditing: true,
      refreshDesk: true,
    };
  }

  if (body.outcome === "cancel_unknown") {
    const errorCode = typeof body.error === "string" ? body.error.trim() : "cancel_unknown";
    const message =
      optionalText(body.message, 500) ??
      "We couldn't confirm whether the old order was cancelled. No new order was placed. Check the order list.";
    return {
      kind: "cancel_unknown",
      error: errorCode,
      message,
      exitEditing: true,
      refreshDesk: true,
    };
  }

  if (body.outcome === "cancelled_not_replaced") {
    const message =
      optionalText(body.message, 500) ??
      "The old order was cancelled, but TradeZero rejected the new one. No order is working now.";
    return {
      kind: "cancelled_not_replaced",
      message,
      refreshDesk: true,
    };
  }

  if (body.outcome === "cancelled_unconfirmed" || body.outcome === "unresolved") {
    const cid = optionalText(body.clientOrderId, 64) ?? reviewedClientOrderId;
    const bannerMessage = optionalText(body.message, 500) ?? formatReplaceUnresolvedBannerMessage(oldOrderId, cid);
    return {
      kind: "cancelled_unconfirmed",
      clientOrderId: cid,
      bannerMessage,
      clearReview: false,
      refreshDesk: true,
    };
  }

  // Pre-send 4xx refusal before cancel was ever sent
  if (httpStatus >= 400 && httpStatus < 500) {
    const errorCode = typeof body.error === "string" ? body.error.trim() : "";
    if (EXPLICIT_PRE_SEND_REFUSAL_CODES.has(errorCode)) {
      const classified = classifyPlaceOrderResponse(input);
      if (classified.kind === "not_sent") {
        return { ...classified, refreshDesk: true };
      }
    }
  }

  return {
    kind: "unknown",
    clientOrderId: reviewedClientOrderId,
    message: REPLACE_UNKNOWN_MESSAGE,
    clearReview: false,
    refreshDesk: true,
  };
}

export const ACCOUNT_CHANGED_CONFIRMATION_MESSAGE = "Account changed — check the orders again";

export type ConnectionBinding = {
  accountId: string | null;
  generation: string | null;
};

export type CancelAllConfirmation = {
  accountId: string;
  generation: string;
  count: number;
};

export type CancelOrderConfirmation = {
  orderId: string;
  accountId: string;
  generation: string;
};

export type OrderReviewSnapshot = {
  order: ValidatedTradeZeroOrder;
  accountId: string;
  generation: string;
  env: "paper" | "live" | "unknown";
  /** Present when reviewing a replacement of an open order. */
  replaceOrderId?: string;
  /** Executed/filled shares of the old order as shown when Edit was pressed. */
  replaceSeenExecuted?: number;
};

/** True when the desk's active accountId or connection generation no longer matches a captured snapshot. */
export function hasConnectionBindingChanged(
  captured: ConnectionBinding,
  current: ConnectionBinding,
): boolean {
  return captured.accountId !== current.accountId || captured.generation !== current.generation;
}

/** Closes an open Cancel-all confirmation and emits the notice if account/generation changed. */
export function reconcileCancelAllConfirmation(
  confirmation: CancelAllConfirmation | null,
  current: ConnectionBinding,
): { confirmation: CancelAllConfirmation | null; notice: string | null } {
  if (!confirmation) return { confirmation: null, notice: null };
  if (hasConnectionBindingChanged(confirmation, current)) {
    return { confirmation: null, notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE };
  }
  return { confirmation, notice: null };
}

/** Closes an open single-order Cancel confirmation and emits the notice if account/generation changed. */
export function reconcileCancelOrderConfirmation(
  confirmation: CancelOrderConfirmation | null,
  current: ConnectionBinding,
): { confirmation: CancelOrderConfirmation | null; notice: string | null } {
  if (!confirmation) return { confirmation: null, notice: null };
  if (hasConnectionBindingChanged(confirmation, current)) {
    return { confirmation: null, notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE };
  }
  return { confirmation, notice: null };
}

/** Closes an open order Review step and emits the notice if account/generation changed. */
export function reconcileOrderReview(
  review: OrderReviewSnapshot | null,
  current: ConnectionBinding,
): { review: OrderReviewSnapshot | null; notice: string | null } {
  if (!review) return { review: null, notice: null };
  if (hasConnectionBindingChanged(review, current)) {
    return { review: null, notice: ACCOUNT_CHANGED_CONFIRMATION_MESSAGE };
  }
  return { review, notice: null };
}

/** True while automatic 5 s background polling is still within the 2-minute window. */
export function shouldAutoCheckUnresolvedOrder(
  state: UnresolvedOrderState | null,
  nowMs: number,
): boolean {
  if (!state) return false;
  return nowMs - state.startedAtMs < UNRESOLVED_POLL_DURATION_MS;
}

/** True iff placing a new order is allowed (never while an unresolved order banner is active). */
export function canPlaceNewOrder(params: {
  submitting: boolean;
  unresolved: UnresolvedOrderState | null;
}): boolean {
  return !params.submitting && params.unresolved === null;
}

/** Pure state transition for manual or automatic `getOrder` checks on an unresolved order. */
export function applyUnresolvedLookupResult(
  state: UnresolvedOrderState,
  reply: UnresolvedLookupReply,
  nowMs: number,
): { unresolved: UnresolvedOrderState | null; feedback: ResolvedOrderFeedback | null } {
  if (reply.kind === "found") {
    const headline =
      reply.outcome.headline === "Working" ? "Order is working" : reply.outcome.headline || "Order is working";
    return {
      unresolved: null,
      feedback: {
        kind: reply.outcome.kind === "rejected" ? "rejected" : "ok",
        headline,
        detail: reply.clientOrderId ? `Order ID ${reply.clientOrderId}` : undefined,
      },
    };
  }

  const autoPollingExpired = nowMs - state.startedAtMs >= UNRESOLVED_POLL_DURATION_MS;
  if (reply.kind === "not_found") {
    return {
      unresolved: {
        ...state,
        lastCheckedAtMs: nowMs,
        checkError: null,
        autoPollingExpired,
      },
      feedback: null,
    };
  }

  return {
    unresolved: {
      ...state,
      lastCheckedAtMs: nowMs,
      checkError: reply.message,
      autoPollingExpired,
    },
    feedback: null,
  };
}

/** Clears the unresolved banner only after explicit confirmation. */
export function clearUnresolvedOrderAfterConfirm(
  confirmed: boolean,
  state: UnresolvedOrderState | null,
): UnresolvedOrderState | null {
  return confirmed ? null : state;
}
