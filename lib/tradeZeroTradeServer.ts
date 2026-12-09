import type { TradeZeroEnv } from "@/lib/tradeZeroConnect";
// #613 Shared server helpers for TradeZero trading routes:
// compare-and-set sealed token rotation persistence, reconnect marking, uncertain-order lookup,
// connection binding verification, and Polygon reference price checks.
import { polygonFetch } from "@/lib/polygon-api";
import { invalidateTradeZeroDeskCache } from "@/lib/tradeZeroDesk";
import { reconcileTradeZeroOrderStatus } from "@/lib/tradeZeroOrderLog";
import {
  classifyCancelOrderStatus,
  formatOrderOutcomeMessage,
  parseTradeZeroOrderResult,
  type TradeZeroOrderResult,
  type TradeZeroOrderSide,
} from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay, type RelayCallOptions, type RelayTradeResult } from "@/lib/tradeZeroRelay";
import { updateTradeZeroConnection, type TradeZeroConnection } from "@/lib/tradeZeroStore";

export const UNCERTAIN_LOOKUP_DELAY_MS = 2_000;
export const UNCERTAIN_LOOKUP_MAX_ATTEMPTS = 3;
export const CANCEL_CONFIRM_DELAY_MS = 500;
export const CANCEL_CONFIRM_MAX_ATTEMPTS = 4;

export const POLYGON_MARKET_HOURS_MAX_AGE_MS = 60_000;
export const POLYGON_EXTENDED_HOURS_MAX_AGE_MS = 5 * 60_000;

export const ACCOUNT_MISMATCH_MESSAGE = "Your account changed — refresh the desk";

const NY_TZ = "America/New_York";

export type SealTracker = {
  currentSealed: () => string;
  persistFromResult: (res: { sealed?: string; accessExpiresAt?: number }, outcome: string) => Promise<void>;
  markReconnect: (res: { sealed?: string; accessExpiresAt?: number }, outcome: string) => Promise<void>;
};

export function createTradeZeroSealTracker(
  connection: TradeZeroConnection,
  deps: {
    updateConnection?: typeof updateTradeZeroConnection;
    log?: (line: string) => void;
    now?: () => number;
  } = {},
): SealTracker {
  const updateConn = deps.updateConnection ?? updateTradeZeroConnection;
  const log = deps.log ?? ((line) => console.warn(line));
  const now = deps.now ?? Date.now;

  let currentSealed = connection.sealed;
  let storedSealed = connection.sealed;

  const persistFromResult = async (
    res: { sealed?: string; accessExpiresAt?: number },
    outcome: string,
  ): Promise<void> => {
    if (!res.sealed || res.sealed === storedSealed) return;
    currentSealed = res.sealed;
    const saved = await updateConn(connection.userId, connection.generation, {
      sealed: res.sealed,
      ...(res.accessExpiresAt !== undefined ? { accessExpiresAtMs: res.accessExpiresAt } : {}),
      expectSealed: storedSealed,
    });
    if (saved === "saved") {
      storedSealed = res.sealed;
    } else if (saved === "unavailable") {
      log(
        JSON.stringify({
          time: new Date(now()).toISOString(),
          event: "tradezero_seal_save_failed",
          outcome,
        }),
      );
    }
  };

  const markReconnect = async (
    res: { sealed?: string; accessExpiresAt?: number },
    outcome: string,
  ): Promise<void> => {
    log(
      JSON.stringify({
        time: new Date(now()).toISOString(),
        event: "tradezero_refresh_failed",
        outcome,
      }),
    );
    await persistFromResult(res, `${outcome}_seal_save`);
    await updateConn(connection.userId, connection.generation, { status: "reconnect" });
    invalidateTradeZeroDeskCache(connection.userId);
  };

  return {
    currentSealed: () => currentSealed,
    persistFromResult,
    markReconnect,
  };
}

/** Verifies that the client's claimed accountId and connection generation match the stored connection. */
export function verifyConnectionBinding(
  connection: Pick<TradeZeroConnection, "accountId" | "generation">,
  claimed: { accountId: string | null | undefined; generation: string | null | undefined },
): { ok: true } | { ok: false; code: "account_mismatch"; message: string } {
  const claimedAccount = typeof claimed.accountId === "string" ? claimed.accountId.trim() : "";
  const claimedGeneration = typeof claimed.generation === "string" ? claimed.generation.trim() : "";
  if (
    !claimedAccount ||
    !claimedGeneration ||
    !connection.accountId ||
    claimedAccount !== connection.accountId ||
    claimedGeneration !== connection.generation
  ) {
    return {
      ok: false,
      code: "account_mismatch",
      message: ACCOUNT_MISMATCH_MESSAGE,
    };
  }
  return { ok: true };
}

/** True during regular US stock market hours: Mon–Fri, 09:30–16:00 America/New_York. */
export function isUsRegularMarketHours(nowMs: number): boolean {
  const fmt = new Intl.DateTimeFormat("en-US", {
    timeZone: NY_TZ,
    weekday: "short",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  });
  const parts = fmt.formatToParts(new Date(nowMs));
  const weekday = parts.find((p) => p.type === "weekday")?.value ?? "";
  if (weekday === "Sat" || weekday === "Sun") return false;
  const hour = Number(parts.find((p) => p.type === "hour")?.value);
  const minute = Number(parts.find((p) => p.type === "minute")?.value);
  if (!Number.isFinite(hour) || !Number.isFinite(minute)) return true;
  const totalMinutes = hour * 60 + minute;
  return totalMinutes >= 9 * 60 + 30 && totalMinutes < 16 * 60;
}

/** Max allowed price age: 60 s during regular market hours, 5 minutes outside regular hours. */
export function maxReferencePriceAgeMs(nowMs: number): number {
  return isUsRegularMarketHours(nowMs) ? POLYGON_MARKET_HOURS_MAX_AGE_MS : POLYGON_EXTENDED_HOURS_MAX_AGE_MS;
}

/** Normalizes Polygon timestamps (nanoseconds, microseconds, milliseconds, or seconds) to epoch ms. */
export function polygonTimestampToMs(raw: unknown): number | null {
  if (typeof raw !== "number" || !Number.isFinite(raw) || raw <= 0) return null;
  if (raw >= 1e17) return Math.floor(raw / 1_000_000);
  if (raw >= 1e14) return Math.floor(raw / 1_000);
  if (raw >= 1e11) return Math.floor(raw);
  if (raw >= 1e9) return Math.floor(raw * 1_000);
  return null;
}

type PolygonSnapshotLike = {
  ticker?: string;
  lastTrade?: { p?: unknown; t?: unknown };
  lastQuote?: { P?: unknown; p?: unknown; ask_price?: unknown; bid_price?: unknown; t?: unknown };
};

function isPositivePrice(v: unknown): v is number {
  return typeof v === "number" && Number.isFinite(v) && v > 0;
}

/**
 * Extracts a fresh reference price from a Polygon stock snapshot response:
 * uses lastTrade.p or lastQuote ask (Buy/Cover) / bid (Sell/Short), rejecting prices older than
 * 60 s during regular market hours or 5 minutes during extended hours.
 */
export function extractFreshPolygonReferencePrice(
  snapshot: unknown,
  side: TradeZeroOrderSide,
  nowMs: number,
  symbol?: string,
): number | null {
  if (!snapshot || typeof snapshot !== "object") return null;
  const obj = snapshot as Record<string, unknown>;

  let entry: PolygonSnapshotLike | null = null;
  const upper = symbol?.trim().toUpperCase();

  if (Array.isArray(obj.tickers)) {
    const list = obj.tickers.filter((item): item is PolygonSnapshotLike => Boolean(item && typeof item === "object"));
    entry =
      (upper ? list.find((item) => typeof item.ticker === "string" && item.ticker.toUpperCase() === upper) : null) ??
      list[0] ??
      null;
  } else if (obj.ticker && typeof obj.ticker === "object") {
    entry = obj.ticker as PolygonSnapshotLike;
  } else if ("lastTrade" in obj || "lastQuote" in obj) {
    entry = obj as PolygonSnapshotLike;
  }

  if (!entry) return null;

  const maxAgeMs = maxReferencePriceAgeMs(nowMs);
  const candidates: Array<{ price: number; tsMs: number; kind: "trade" | "quote" }> = [];

  if (entry.lastTrade && typeof entry.lastTrade === "object") {
    const tradePrice = entry.lastTrade.p;
    const tradeTs = polygonTimestampToMs(entry.lastTrade.t);
    if (isPositivePrice(tradePrice) && tradeTs !== null && nowMs - tradeTs <= maxAgeMs) {
      candidates.push({ price: tradePrice, tsMs: tradeTs, kind: "trade" });
    }
  }

  if (entry.lastQuote && typeof entry.lastQuote === "object") {
    const quotePrice =
      side === "Buy"
        ? (entry.lastQuote.P ?? entry.lastQuote.ask_price)
        : (entry.lastQuote.p ?? entry.lastQuote.bid_price);
    const quoteTs = polygonTimestampToMs(entry.lastQuote.t);
    if (isPositivePrice(quotePrice) && quoteTs !== null && nowMs - quoteTs <= maxAgeMs) {
      candidates.push({ price: quotePrice, tsMs: quoteTs, kind: "quote" });
    }
  }

  if (candidates.length === 0) return null;
  if (candidates.length === 1) return candidates[0].price;

  // Prefer the fresher reading; on tie prefer the side-specific quote (ask for Buy/Cover, bid for Sell/Short).
  candidates.sort((a, b) => {
    if (b.tsMs !== a.tsMs) return b.tsMs - a.tsMs;
    return a.kind === "quote" ? -1 : 1;
  });
  return candidates[0].price;
}

/**
 * Fetches a fresh server-side Polygon reference price for Market / Stop dollar-limit checks.
 * Reuses `polygonFetch` from `lib/polygon-api.ts` directly (never calls browser routes).
 * Returns `null` if Polygon is unavailable or has no fresh trade/quote (caller must fail closed).
 */
export async function fetchPolygonReferencePrice(
  symbol: string,
  side: TradeZeroOrderSide,
  deps: {
    polygonFetchImpl?: typeof polygonFetch;
    now?: () => number;
  } = {},
): Promise<number | null> {
  const upper = symbol.trim().toUpperCase();
  if (!upper) return null;
  const fetchPolygon = deps.polygonFetchImpl ?? polygonFetch;
  const now = deps.now ?? Date.now;
  try {
    const path = `/v2/snapshot/locale/us/markets/stocks/tickers?tickers=${encodeURIComponent(upper)}`;
    const data = await fetchPolygon<unknown>(path);
    return extractFreshPolygonReferencePrice(data, side, now(), upper);
  } catch {
    return null;
  }
}

export type UncertainLookupOutcome =
  | { kind: "found"; order: TradeZeroOrderResult; attempts: number; reconciled?: boolean }
  | { kind: "unresolved"; attempts: number }
  | { kind: "reconnect"; attempts: number };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Safety #4 recovery: after an uncertain `place` outcome (timeout, network error, or 5xx),
 * NEVER resend the order. Instead, wait ~2 s and query `getOrder` up to 3 times to discover
 * whether TradeZero accepted the order. If still not found (404) or unconfirmed after 3 tries,
 * return `unresolved` (never claim "Order wasn't placed").
 */
export async function lookupUncertainTradeZeroOrder(params: {
  accountId: string;
  env: TradeZeroEnv;
  clientOrderId: string;
  sealTracker: SealTracker;
  userId?: string;
  relayOptions?: RelayCallOptions;
  tradeRelay?: typeof tradeTradeZeroRelay;
  reconcileOrder?: typeof reconcileTradeZeroOrderStatus;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
  maxAttempts?: number;
}): Promise<UncertainLookupOutcome> {
  const tradeRelay = params.tradeRelay ?? tradeTradeZeroRelay;
  const reconcileOrder = params.reconcileOrder ?? reconcileTradeZeroOrderStatus;
  const sleep = params.sleep ?? defaultSleep;
  const delayMs = params.delayMs ?? UNCERTAIN_LOOKUP_DELAY_MS;
  const maxAttempts = params.maxAttempts ?? UNCERTAIN_LOOKUP_MAX_ATTEMPTS;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (delayMs > 0) {
      await sleep(delayMs);
    }

    const res: RelayTradeResult = await tradeRelay(
      {
        action: "getOrder",
        sealed: params.sealTracker.currentSealed(),
        accountId: params.accountId,
        clientOrderId: params.clientOrderId,
      },
      params.relayOptions,
    );

    await params.sealTracker.persistFromResult(res, `uncertain_lookup_${attempt}`);

    if (!res.ok) {
      if (res.reconnect) {
        await params.sealTracker.markReconnect(res, "uncertain_lookup_reconnect");
        return { kind: "reconnect", attempts: attempt };
      }
      // 404 (res.notFound) or transient error -> keep retrying up to maxAttempts, then unresolved.
      continue;
    }

    if (res.status >= 200 && res.status < 300) {
      const parsed = parseTradeZeroOrderResult(res.data);
      if (parsed) {
        let reconciled: boolean | undefined;
        if (params.userId) {
          const finalId = parsed.clientOrderId || params.clientOrderId;
          const outcome = formatOrderOutcomeMessage(parsed);
          const headline = outcome.headline === "Working" ? "Order is working" : outcome.headline;
          const rec = await reconcileOrder({
            userId: params.userId,
            accountId: params.accountId,
            env: params.env,
            clientOrderId: params.clientOrderId,
            orderStatus: parsed.orderStatus,
            tzClientOrderId: finalId !== params.clientOrderId ? finalId : null,
            resultText: parsed.text ?? headline,
            httpStatus: 200,
          });
          reconciled = rec === "updated";
        }
        return { kind: "found", order: parsed, attempts: attempt, ...(reconciled !== undefined ? { reconciled } : {}) };
      }
    }
  }

  return { kind: "unresolved", attempts: maxAttempts };
}

export type CancelConfirmOutcome =
  | { kind: "cancelled"; order: TradeZeroOrderResult; attempts: number }
  | { kind: "finished"; order: TradeZeroOrderResult; verb: "filled" | "finished"; attempts: number }
  | { kind: "unconfirmed"; order: TradeZeroOrderResult | null; attempts: number; reconnect?: boolean };

/**
 * Confirms that an order being replaced has reached a final cancelled status before placing a
 * replacement order. Only `Canceled` / `Cancelled` (case-insensitive) counts as cancelled.
 * If the 2xx cancel reply does not already show a final status (e.g. `PendingCancel` or empty
 * body), polls `getOrder` up to `maxAttempts` (default 4) times, `delayMs` (~500 ms) apart.
 */
export async function confirmTradeZeroOrderCancelled(params: {
  accountId: string;
  clientOrderId: string;
  initialOrder: TradeZeroOrderResult | null;
  sealTracker: SealTracker;
  relayOptions?: RelayCallOptions;
  tradeRelay?: typeof tradeTradeZeroRelay;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
  maxAttempts?: number;
}): Promise<CancelConfirmOutcome> {
  const initialStatus = classifyCancelOrderStatus(params.initialOrder);
  if (initialStatus.kind === "cancelled" && params.initialOrder) {
    return { kind: "cancelled", order: params.initialOrder, attempts: 0 };
  }
  if (initialStatus.kind === "finished" && params.initialOrder) {
    return { kind: "finished", order: params.initialOrder, verb: initialStatus.verb, attempts: 0 };
  }

  const tradeRelay = params.tradeRelay ?? tradeTradeZeroRelay;
  const sleep = params.sleep ?? defaultSleep;
  const delayMs = params.delayMs ?? CANCEL_CONFIRM_DELAY_MS;
  const maxAttempts = params.maxAttempts ?? CANCEL_CONFIRM_MAX_ATTEMPTS;

  let lastOrder = params.initialOrder;

  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
    if (delayMs > 0) {
      await sleep(delayMs);
    }

    const res: RelayTradeResult = await tradeRelay(
      {
        action: "getOrder",
        sealed: params.sealTracker.currentSealed(),
        accountId: params.accountId,
        clientOrderId: params.clientOrderId,
      },
      params.relayOptions,
    );

    await params.sealTracker.persistFromResult(res, `replace_cancel_confirm_${attempt}`);

    if (!res.ok) {
      if (res.reconnect) {
        await params.sealTracker.markReconnect(res, "replace_cancel_confirm_reconnect");
        return { kind: "unconfirmed", order: lastOrder, attempts: attempt, reconnect: true };
      }
      continue;
    }

    if (res.status >= 200 && res.status < 300) {
      const parsed = parseTradeZeroOrderResult(res.data);
      if (parsed) {
        lastOrder = parsed;
        const status = classifyCancelOrderStatus(parsed);
        if (status.kind === "cancelled") {
          return { kind: "cancelled", order: parsed, attempts: attempt };
        }
        if (status.kind === "finished") {
          return { kind: "finished", order: parsed, verb: status.verb, attempts: attempt };
        }
      }
    }
  }

  return { kind: "unconfirmed", order: lastOrder, attempts: maxAttempts };
}
