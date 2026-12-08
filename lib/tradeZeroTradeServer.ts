// #613 Shared server helpers for TradeZero trading routes:
// compare-and-set sealed token rotation persistence, reconnect marking, and uncertain-order lookup.
import { invalidateTradeZeroDeskCache } from "@/lib/tradeZeroDesk";
import { parseTradeZeroOrderResult, type TradeZeroOrderResult } from "@/lib/tradeZeroOrders";
import { tradeTradeZeroRelay, type RelayCallOptions, type RelayTradeResult } from "@/lib/tradeZeroRelay";
import { updateTradeZeroConnection, type TradeZeroConnection } from "@/lib/tradeZeroStore";

export const UNCERTAIN_LOOKUP_DELAY_MS = 2_000;
export const UNCERTAIN_LOOKUP_MAX_ATTEMPTS = 3;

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

export type UncertainLookupOutcome =
  | { kind: "found"; order: TradeZeroOrderResult; attempts: number }
  | { kind: "not_found"; attempts: number }
  | { kind: "reconnect"; attempts: number }
  | { kind: "unknown"; attempts: number };

const defaultSleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

/**
 * Safety #4 recovery: after an uncertain `place` outcome (timeout, network error, or 5xx),
 * NEVER resend the order. Instead, wait ~2 s and query `getOrder` up to 3 times to discover
 * whether TradeZero accepted the order.
 */
export async function lookupUncertainTradeZeroOrder(params: {
  accountId: string;
  clientOrderId: string;
  sealTracker: SealTracker;
  relayOptions?: RelayCallOptions;
  tradeRelay?: typeof tradeTradeZeroRelay;
  sleep?: (ms: number) => Promise<void>;
  delayMs?: number;
  maxAttempts?: number;
}): Promise<UncertainLookupOutcome> {
  const tradeRelay = params.tradeRelay ?? tradeTradeZeroRelay;
  const sleep = params.sleep ?? defaultSleep;
  const delayMs = params.delayMs ?? UNCERTAIN_LOOKUP_DELAY_MS;
  const maxAttempts = params.maxAttempts ?? UNCERTAIN_LOOKUP_MAX_ATTEMPTS;

  let saw404 = false;
  let all404 = true;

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
      all404 = false;
      continue;
    }

    if (res.status === 200) {
      const parsed = parseTradeZeroOrderResult(res.data);
      if (parsed) {
        return { kind: "found", order: parsed, attempts: attempt };
      }
      all404 = false;
      continue;
    }

    if (res.status === 404) {
      saw404 = true;
      continue;
    }

    all404 = false;
  }

  if (saw404 && all404) {
    return { kind: "not_found", attempts: maxAttempts };
  }
  return { kind: "unknown", attempts: maxAttempts };
}
