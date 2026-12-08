// #612 TradeZero desk loader: reads accounts, account, positions, pnl, orders through the relay
// with a short per-user server-side cache (3 s) and in-flight deduplication to respect TradeZero's
// rate limits. Persists refreshed sealed tokens and marks reconnect + logs UTC outcome on failure.
import { deskFromTradeZero, type DeskView } from "@/lib/tradingDesk";
import { parseTradeZeroAccounts, tradeZeroFeedFromRelay, type TradeZeroAccountSummary } from "@/lib/tradeZeroMapper";
import { readTradeZeroRelay, type RelayCallOptions, type RelayReadResult } from "@/lib/tradeZeroRelay";
import { updateTradeZeroConnection, type TradeZeroConnection } from "@/lib/tradeZeroStore";
import type { TradeZeroEnv } from "@/lib/tradeZeroConnect";

export const TRADEZERO_DESK_CACHE_TTL_MS = 3_000;

export type DeskTradeZeroMeta = {
  configured: boolean;
  connected: boolean;
  status: "disconnected" | "connected" | "reconnect";
  env: TradeZeroEnv | null;
  accountId: string | null;
  accounts: TradeZeroAccountSummary[];
  source: "tradezero" | "home-computer" | "sample";
};

export type LoadedTradeZeroDesk =
  | {
      kind: "ok";
      desk: DeskView;
      accountId: string | null;
      accounts: TradeZeroAccountSummary[];
    }
  | { kind: "reconnect" };

type CacheEntry = { at: number; result: LoadedTradeZeroDesk };

const cache = new Map<string, CacheEntry>();
const inflight = new Map<string, Promise<LoadedTradeZeroDesk>>();

export function invalidateTradeZeroDeskCache(userId?: string): void {
  if (userId) {
    cache.delete(userId);
    inflight.delete(userId);
  } else {
    cache.clear();
    inflight.clear();
  }
}

export type LoadTradeZeroDeskDeps = {
  relayOptions?: RelayCallOptions;
  readRelay?: typeof readTradeZeroRelay;
  updateConnection?: typeof updateTradeZeroConnection;
  now?: () => number;
  log?: (line: string) => void;
};

function defaultLog(line: string) {
  console.warn(line);
}

/**
 * Loads the connected user's TradeZero account into DeskView via the relay.
 * Uses a 3 s per-user cache and coalesces concurrent polls.
 */
export function loadTradeZeroDesk(
  connection: TradeZeroConnection,
  deps: LoadTradeZeroDeskDeps = {},
): Promise<LoadedTradeZeroDesk> {
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const cached = cache.get(connection.userId);
  if (cached && nowMs >= cached.at && nowMs - cached.at < TRADEZERO_DESK_CACHE_TTL_MS) {
    return Promise.resolve(cached.result);
  }
  const existing = inflight.get(connection.userId);
  if (existing) return existing;

  const startedAt = nowMs;
  const promise = fetchTradeZeroDeskUncached(connection, deps)
    .then((result) => {
      if (result.kind === "ok") {
        cache.set(connection.userId, { at: startedAt, result });
      } else {
        cache.delete(connection.userId);
      }
      return result;
    })
    .finally(() => {
      if (inflight.get(connection.userId) === promise) {
        inflight.delete(connection.userId);
      }
    });

  inflight.set(connection.userId, promise);
  return promise;
}

async function fetchTradeZeroDeskUncached(
  connection: TradeZeroConnection,
  deps: LoadTradeZeroDeskDeps,
): Promise<LoadedTradeZeroDesk> {
  const readRelay = deps.readRelay ?? readTradeZeroRelay;
  const updateConn = deps.updateConnection ?? updateTradeZeroConnection;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? defaultLog;
  const relayOptions = deps.relayOptions ?? {};

  let currentSealed = connection.sealed;
  let sealedChanged = false;
  let latestExpiresAtMs: number | undefined;

  const trackSealed = (res: RelayReadResult) => {
    if (res.ok && res.sealed) {
      currentSealed = res.sealed;
      sealedChanged = true;
      if (res.accessExpiresAt !== undefined) latestExpiresAtMs = res.accessExpiresAt;
    }
  };

  const handleReconnect = async (outcome: string): Promise<LoadedTradeZeroDesk> => {
    log(
      JSON.stringify({
        time: new Date(now()).toISOString(),
        event: "tradezero_refresh_failed",
        outcome,
      }),
    );
    await updateConn(connection.userId, { status: "reconnect" });
    return { kind: "reconnect" };
  };

  // Step 1: Read /v1/api/accounts first. This both lists accounts and refreshes a near-expiry token
  // once cleanly before fanning out the parallel per-account reads.
  const accountsRes = await readRelay({ sealed: currentSealed, path: "/v1/api/accounts" }, relayOptions);
  if (!accountsRes.ok && accountsRes.reconnect) {
    return handleReconnect("accounts_reconnect");
  }
  trackSealed(accountsRes);

  const errors: string[] = [];
  if (!accountsRes.ok) {
    errors.push(`Accounts: ${accountsRes.error}`);
  } else if (accountsRes.status >= 400) {
    errors.push(`Accounts: HTTP ${accountsRes.status}`);
  }

  const parsedAccounts = accountsRes.ok && accountsRes.status < 400 ? parseTradeZeroAccounts(accountsRes.data) : [];
  const accountSummaries: TradeZeroAccountSummary[] = parsedAccounts.map(({ accountId, accountType, accountStatus }) => ({
    accountId,
    accountType,
    accountStatus,
  }));

  const chosen =
    (connection.accountId ? parsedAccounts.find((a) => a.accountId === connection.accountId) : null) ??
    parsedAccounts[0] ??
    null;
  const activeAccountId = chosen?.accountId ?? connection.accountId ?? null;
  const accountIdChanged = chosen !== null && chosen.accountId !== connection.accountId;

  // Persist refreshed token early if it already rotated on /accounts.
  if (sealedChanged || accountIdChanged) {
    await updateConn(connection.userId, {
      ...(sealedChanged ? { sealed: currentSealed } : {}),
      ...(latestExpiresAtMs !== undefined ? { accessExpiresAtMs: latestExpiresAtMs } : {}),
      ...(accountIdChanged ? { accountId: chosen.accountId } : {}),
    });
    sealedChanged = false;
    latestExpiresAtMs = undefined;
  }

  let accountRaw: unknown = chosen?.raw ?? null;
  let positionsRaw: unknown = [];
  let pnlRaw: unknown = null;
  let ordersRaw: unknown = [];

  // Step 2: Parallel reads for the active account.
  if (activeAccountId) {
    const [accountDetailRes, positionsRes, pnlRes, ordersRes] = await Promise.all([
      readRelay({ sealed: currentSealed, path: `/v1/api/account/${activeAccountId}` }, relayOptions),
      readRelay({ sealed: currentSealed, path: `/v1/api/accounts/${activeAccountId}/positions` }, relayOptions),
      readRelay({ sealed: currentSealed, path: `/v1/api/accounts/${activeAccountId}/pnl` }, relayOptions),
      readRelay({ sealed: currentSealed, path: `/v1/api/accounts/${activeAccountId}/orders` }, relayOptions),
    ]);

    for (const [label, res] of [
      ["account", accountDetailRes],
      ["positions", positionsRes],
      ["pnl", pnlRes],
      ["orders", ordersRes],
    ] as const) {
      if (!res.ok && res.reconnect) {
        return handleReconnect(`${label}_reconnect`);
      }
      trackSealed(res);
    }

    const errorOf = (res: RelayReadResult): string =>
      !res.ok ? (res.reconnect ? "reconnect_required" : res.error) : `HTTP ${res.status}`;

    if (accountDetailRes.ok && accountDetailRes.status < 400 && accountDetailRes.data) {
      accountRaw = accountDetailRes.data;
    } else if (!accountDetailRes.ok) {
      errors.push(`Account: ${errorOf(accountDetailRes)}`);
    } else if (accountDetailRes.status >= 400 && !chosen?.raw) {
      errors.push(`Account: HTTP ${accountDetailRes.status}`);
    }

    if (positionsRes.ok && positionsRes.status < 400) {
      positionsRaw = positionsRes.data;
    } else if (!positionsRes.ok) {
      errors.push(`Positions: ${errorOf(positionsRes)}`);
    } else {
      errors.push(`Positions: HTTP ${positionsRes.status}`);
    }

    if (pnlRes.ok && pnlRes.status < 400) {
      pnlRaw = pnlRes.data;
    } else if (!pnlRes.ok) {
      errors.push(`P&L: ${errorOf(pnlRes)}`);
    } else {
      errors.push(`P&L: HTTP ${pnlRes.status}`);
    }

    if (ordersRes.ok && ordersRes.status < 400) {
      ordersRaw = ordersRes.data;
    } else if (!ordersRes.ok) {
      errors.push(`Orders: ${errorOf(ordersRes)}`);
    } else {
      errors.push(`Orders: HTTP ${ordersRes.status}`);
    }

    if (sealedChanged) {
      await updateConn(connection.userId, {
        sealed: currentSealed,
        ...(latestExpiresAtMs !== undefined ? { accessExpiresAtMs: latestExpiresAtMs } : {}),
      });
    }
  } else if (errors.length === 0) {
    errors.push("No TradeZero accounts were returned for this sign-in.");
  }

  const feed = tradeZeroFeedFromRelay({
    accountRaw,
    positionsRaw,
    pnlRaw,
    ordersRaw,
    env: connection.env,
    updatedAt: new Date(now()).toISOString(),
    errors,
  });

  return {
    kind: "ok",
    desk: deskFromTradeZero(feed),
    accountId: activeAccountId,
    accounts: accountSummaries,
  };
}
