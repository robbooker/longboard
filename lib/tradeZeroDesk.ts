// #612 TradeZero desk loader: reads accounts, account, positions, pnl, orders through the relay
// with a short server-side cache (3 s) keyed by userId + generation + accountId, in-flight
// deduplication, invalidation-epoch protection, and 10 s backoff on retryable failures.
// Persists refreshed sealed tokens (checking save results) and marks reconnect only on definitive
// refresh refusal.
import { deskFromTradeZero, type DeskView } from "@/lib/tradingDesk";
import { hasTradeZeroList, parseTradeZeroAccounts, tradeZeroFeedFromRelay, type TradeZeroAccountSummary } from "@/lib/tradeZeroMapper";
import { findTradeZeroAppPlacedOrderIds, reconcileTradeZeroOpenOrders } from "@/lib/tradeZeroOrderLog";
import { extractTradeZeroOrderStatuses, type TradeZeroRouteInfo } from "@/lib/tradeZeroOrders";
import { readTradeZeroRelay, type RelayCallOptions, type RelayReadResult } from "@/lib/tradeZeroRelay";
import { updateTradeZeroConnection, type TradeZeroConnection } from "@/lib/tradeZeroStore";
import type { TradeZeroEnv } from "@/lib/tradeZeroConnect";

export const TRADEZERO_DESK_CACHE_TTL_MS = 3_000;
export const TRADEZERO_ROUTES_CACHE_TTL_MS = 60_000;
export const TRADEZERO_RETRY_BACKOFF_MS = 10_000;
export const TRADEZERO_UNAVAILABLE_NOTE = "TradeZero isn't answering right now";

export type DeskTradeZeroMeta = {
  configured: boolean;
  connected: boolean;
  status: "disconnected" | "connected" | "reconnect";
  env: TradeZeroEnv | null;
  accountId: string | null;
  generation: string | null;
  accounts: TradeZeroAccountSummary[];
  /** "none": an empty desk (anyone but the owner with no live connection). */
  source: "tradezero" | "home-computer" | "sample" | "none";
  canLocate?: boolean;
};

export type LoadedTradeZeroDeskOk = {
  kind: "ok";
  desk: DeskView;
  accountId: string | null;
  accounts: TradeZeroAccountSummary[];
  unavailable?: boolean;
};

export type LoadedTradeZeroDesk = LoadedTradeZeroDeskOk | { kind: "reconnect" };

type CacheEntry = { at: number; result: LoadedTradeZeroDeskOk };
type BackoffEntry = { at: number; until: number; result: LoadedTradeZeroDeskOk };
type RoutesCacheEntry = { at: number; routes: TradeZeroRouteInfo[] };

const cache = new Map<string, CacheEntry>();
const lastGood = new Map<string, { sequence: number; result: LoadedTradeZeroDeskOk }>();
let readSequence = 0;
const shapeLogUntil = new Map<string, number>();
const retryBackoff = new Map<string, BackoffEntry>();
const inflight = new Map<string, Promise<LoadedTradeZeroDesk>>();
const routesCache = new Map<string, RoutesCacheEntry>();
const userEpoch = new Map<string, number>();
const lastSeenGeneration = new Map<string, string>();
let globalEpoch = 0;

function connectionKey(connection: Pick<TradeZeroConnection, "userId" | "generation" | "accountId">): string {
  return `${connection.userId}\0${connection.generation}\0${connection.accountId ?? ""}`;
}

/** The last good desk is kept per connection (not per account): the result says which account it
 * shows, and it is only reused for that same account. So the first automatic account pick, which
 * changes the cache key, doesn't lose it. */
function goodKey(connection: Pick<TradeZeroConnection, "userId" | "generation">): string {
  return `${connection.userId}\0${connection.generation}\0`;
}

function deleteUserEntries(userId: string): void {
  const prefix = `${userId}\0`;
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
  for (const key of Array.from(lastGood.keys())) {
    if (key.startsWith(prefix)) lastGood.delete(key);
  }
  for (const key of Array.from(retryBackoff.keys())) {
    if (key.startsWith(prefix)) retryBackoff.delete(key);
  }
  for (const key of Array.from(inflight.keys())) {
    if (key.startsWith(prefix)) inflight.delete(key);
  }
  for (const key of Array.from(routesCache.keys())) {
    if (key.startsWith(prefix)) routesCache.delete(key);
  }
}

export function invalidateTradeZeroDeskCache(userId?: string): void {
  if (userId) {
    userEpoch.set(userId, (userEpoch.get(userId) ?? 0) + 1);
    deleteUserEntries(userId);
    lastSeenGeneration.delete(userId);
  } else {
    globalEpoch += 1;
    cache.clear();
    lastGood.clear();
    shapeLogUntil.clear();
    retryBackoff.clear();
    inflight.clear();
    routesCache.clear();
    userEpoch.clear();
    lastSeenGeneration.clear();
  }
}

/**
 * Clears only the desk read cache (positions/orders/pnl) after an order or cancel so the next
 * poll immediately fetches fresh open orders, while preserving cached routes & lastGood fallback.
 */
export function invalidateTradeZeroOrdersCache(userId: string): void {
  const prefix = `${userId}\0`;
  for (const key of Array.from(cache.keys())) {
    if (key.startsWith(prefix)) cache.delete(key);
  }
  for (const key of Array.from(retryBackoff.keys())) {
    if (key.startsWith(prefix)) retryBackoff.delete(key);
  }
  for (const key of Array.from(inflight.keys())) {
    if (key.startsWith(prefix)) inflight.delete(key);
  }
}

export function getCachedTradeZeroRoutes(
  connection: Pick<TradeZeroConnection, "userId" | "generation" | "accountId">,
  nowMs = Date.now(),
): TradeZeroRouteInfo[] | null {
  const entry = routesCache.get(connectionKey(connection));
  if (!entry) return null;
  if (nowMs >= entry.at && nowMs - entry.at < TRADEZERO_ROUTES_CACHE_TTL_MS) {
    return entry.routes;
  }
  routesCache.delete(connectionKey(connection));
  return null;
}

export function setCachedTradeZeroRoutes(
  connection: Pick<TradeZeroConnection, "userId" | "generation" | "accountId">,
  routes: TradeZeroRouteInfo[],
  nowMs = Date.now(),
): void {
  routesCache.set(connectionKey(connection), { at: nowMs, routes });
}

/**
 * Whose desk this is. "owner" (the default) keeps the labels the owner's desk has always had. For
 * anyone else ("member": admins and members on their own account) an open order reads "You" only
 * when this app placed it for them, and a dash otherwise: never "Rob", and never "Bot" because of
 * an id that happens to start with "bot-".
 */
export type TradeZeroDeskViewer = "owner" | "member";

/**
 * A desk with nothing on it: what anyone but the owner gets while they have no live TradeZero
 * connection (never connected, or it needs renewing). No positions, orders, activity or figures.
 */
export function emptyTradeZeroDesk(env: TradeZeroEnv | null, nowMs = Date.now()): DeskView {
  const desk = deskFromTradeZero(
    tradeZeroFeedFromRelay({
      accountRaw: null,
      positionsRaw: [],
      pnlRaw: null,
      ordersRaw: [],
      env: env ?? "paper",
      updatedAt: new Date(nowMs).toISOString(),
      errors: [],
    }),
  );
  return {
    ...desk,
    updatedAt: null,
    readAt: { positions: null, orders: null, account: null, pnl: null },
    account: { ...desk.account, openPnl: null },
  };
}

export type LoadTradeZeroDeskDeps = {
  viewer?: TradeZeroDeskViewer;
  findAppPlacedOrderIds?: typeof findTradeZeroAppPlacedOrderIds;
  relayOptions?: RelayCallOptions;
  readRelay?: typeof readTradeZeroRelay;
  updateConnection?: typeof updateTradeZeroConnection;
  reconcileOrders?: typeof reconcileTradeZeroOpenOrders;
  now?: () => number;
  log?: (line: string) => void;
};

function defaultLog(line: string) {
  console.warn(line);
}

function isRetryableReadFailure(res: RelayReadResult): boolean {
  if (!res.ok) return !res.reconnect && res.retry;
  return res.status === 429 || res.status >= 500;
}

function buildUnavailableResult(
  connection: TradeZeroConnection,
  prior: LoadedTradeZeroDeskOk | undefined,
  nowMs: number,
): LoadedTradeZeroDeskOk {
  if (prior) {
    return {
      ...prior,
      desk: {
        ...prior.desk,
        doneOrders: Array.isArray(prior.desk.doneOrders) ? prior.desk.doneOrders : [],
        feedErrors: [TRADEZERO_UNAVAILABLE_NOTE],
      },
      unavailable: true,
    };
  }
  return {
    kind: "ok",
    desk: { ...emptyTradeZeroDesk(connection.env, nowMs), feedErrors: [TRADEZERO_UNAVAILABLE_NOTE] },
    accountId: connection.accountId,
    accounts: [],
    unavailable: true,
  };
}

/**
 * Loads the connected user's TradeZero account into DeskView via the relay.
 * Uses a 3 s cache keyed by (userId, generation, accountId), coalesces concurrent polls,
 * prevents invalidated/stale in-flight promises from repopulating the cache, and backs off
 * for at least 10 s after retryable upstream failures without forcing a reconnect.
 */
export function loadTradeZeroDesk(
  connection: TradeZeroConnection,
  deps: LoadTradeZeroDeskDeps = {},
): Promise<LoadedTradeZeroDesk> {
  const now = deps.now ?? Date.now;
  const nowMs = now();
  const key = connectionKey(connection);

  // If the connection's generation changed underneath (e.g. reconnected on another instance),
  // bump this user's epoch and drop entries for the old generation.
  const prevGen = lastSeenGeneration.get(connection.userId);
  if (prevGen !== undefined && prevGen !== connection.generation) {
    userEpoch.set(connection.userId, (userEpoch.get(connection.userId) ?? 0) + 1);
    deleteUserEntries(connection.userId);
  }
  lastSeenGeneration.set(connection.userId, connection.generation);

  const backoff = retryBackoff.get(key);
  if (backoff) {
    if (nowMs >= backoff.at && nowMs < backoff.until) {
      return Promise.resolve(backoff.result);
    }
    retryBackoff.delete(key);
  }

  const cached = cache.get(key);
  if (cached && nowMs >= cached.at && nowMs - cached.at < TRADEZERO_DESK_CACHE_TTL_MS) {
    return Promise.resolve(cached.result);
  }

  const existing = inflight.get(key);
  if (existing) return existing;

  const startGlobalEpoch = globalEpoch;
  const startUserEpoch = userEpoch.get(connection.userId) ?? 0;
  const startedAt = nowMs;
  // Reuse the last good desk only for the account this connection now shows (another server
  // instance may have switched accounts since this one saved it).
  const sequence = ++readSequence;
  const savedKey = goodKey(connection);
  const keptGood = lastGood.get(savedKey)?.result;
  const priorGood =
    keptGood && (connection.accountId === null || keptGood.accountId === connection.accountId) ? keptGood : undefined;

  const isStillCurrent = () =>
    // Order invalidation removes the pending read. Automatic account selection can also
    // leave two cache keys writing to the same connection's last good reading.
    inflight.get(key) === promise &&
    (lastGood.get(savedKey)?.sequence ?? 0) < sequence &&
    globalEpoch === startGlobalEpoch &&
    (userEpoch.get(connection.userId) ?? 0) === startUserEpoch &&
    lastSeenGeneration.get(connection.userId) === connection.generation;

  const promise = fetchTradeZeroDeskUncached(connection, deps, priorGood)
    .then((fetched) => {
      if (isStillCurrent()) {
        if (fetched.result.kind === "reconnect") {
          cache.delete(key);
          lastGood.delete(goodKey(connection));
          retryBackoff.delete(key);
        } else if (fetched.retryable) {
          const finishedAt = now();
          cache.delete(key);
          // A retryable partial response may still contain a first good positions or orders read.
          if (fetched.result.desk.updatedAt) lastGood.set(savedKey, { sequence, result: fetched.result });
          retryBackoff.set(key, {
            at: finishedAt,
            until: finishedAt + TRADEZERO_RETRY_BACKOFF_MS,
            result: fetched.result,
          });
        } else {
          retryBackoff.delete(key);
          cache.set(key, { at: startedAt, result: fetched.result });
          lastGood.set(savedKey, { sequence, result: fetched.result });
        }
      }
      return fetched.result;
    })
    .finally(() => {
      if (inflight.get(key) === promise) {
        inflight.delete(key);
      }
    });

  inflight.set(key, promise);
  return promise;
}

async function fetchTradeZeroDeskUncached(
  connection: TradeZeroConnection,
  deps: LoadTradeZeroDeskDeps,
  priorGood: LoadedTradeZeroDeskOk | undefined,
): Promise<{ result: LoadedTradeZeroDesk; retryable: boolean }> {
  const readRelay = deps.readRelay ?? readTradeZeroRelay;
  const updateConn = deps.updateConnection ?? updateTradeZeroConnection;
  const reconcileOrders = deps.reconcileOrders ?? reconcileTradeZeroOpenOrders;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? defaultLog;
  const relayOptions = deps.relayOptions ?? {};

  let currentSealed = connection.sealed;
  /** The sealed blob the row holds as far as this request knows (for compare-and-set writes). */
  let storedSealed = connection.sealed;
  let sealedChanged = false;
  let latestExpiresAtMs: number | undefined;

  const trackSealed = (res: RelayReadResult) => {
    if (res.sealed) {
      currentSealed = res.sealed;
      sealedChanged = true;
      if (res.accessExpiresAt !== undefined) latestExpiresAtMs = res.accessExpiresAt;
    }
  };

  const persistUpdate = async (
    patch: {
      sealed?: string;
      accessExpiresAtMs?: number;
      accountId?: string | null;
      status?: "connected" | "reconnect";
      expectAccountId?: string | null;
    },
    outcome: string,
  ) => {
    // A newer request may already have saved a newer sealed blob: only replace the one we read, so
    // tokens never go backwards (a "stale" answer is fine; the relay's rotation memory covers it).
    const saved = await updateConn(connection.userId, connection.generation, {
      ...patch,
      ...(patch.sealed !== undefined ? { expectSealed: storedSealed } : {}),
    });
    if (saved === "saved" && patch.sealed !== undefined) storedSealed = patch.sealed;
    if (saved === "unavailable" && patch.sealed !== undefined) {
      log(
        JSON.stringify({
          time: new Date(now()).toISOString(),
          event: "tradezero_seal_save_failed",
          outcome,
        }),
      );
    }
    return saved;
  };

  const persistSealedIfChanged = async (outcome: string) => {
    if (!sealedChanged) return;
    await persistUpdate(
      {
        sealed: currentSealed,
        ...(latestExpiresAtMs !== undefined ? { accessExpiresAtMs: latestExpiresAtMs } : {}),
      },
      outcome,
    );
    sealedChanged = false;
    latestExpiresAtMs = undefined;
  };

  const handleReconnect = async (outcome: string): Promise<{ result: LoadedTradeZeroDesk; retryable: boolean }> => {
    log(
      JSON.stringify({
        time: new Date(now()).toISOString(),
        event: "tradezero_refresh_failed",
        outcome,
      }),
    );
    await persistUpdate(
      {
        status: "reconnect",
        ...(sealedChanged ? { sealed: currentSealed } : {}),
        ...(sealedChanged && latestExpiresAtMs !== undefined ? { accessExpiresAtMs: latestExpiresAtMs } : {}),
      },
      outcome,
    );
    sealedChanged = false;
    latestExpiresAtMs = undefined;
    return { result: { kind: "reconnect" }, retryable: false };
  };

  // Step 1: Read /v1/api/accounts first. This both lists accounts and refreshes a near-expiry token
  // once cleanly before fanning out the parallel per-account reads.
  const accountsRes = await readRelay({ sealed: currentSealed, path: "/v1/api/accounts" }, relayOptions);
  const accountsAt = new Date(now()).toISOString();
  trackSealed(accountsRes);
  if (!accountsRes.ok && accountsRes.reconnect) {
    return handleReconnect("accounts_reconnect");
  }

  // On retryable failures (503 retry, 429, 5xx, network/timeout): keep status "connected",
  // persist any rotated sealed blob, back off 10 s, and surface the "not answering" state.
  if (isRetryableReadFailure(accountsRes)) {
    await persistSealedIfChanged("accounts_retryable_seal_save");
    return {
      result: buildUnavailableResult(connection, priorGood, now()),
      retryable: true,
    };
  }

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

  // No saved pick yet: prefer an account TradeZero itself calls Paper, so a first connect never lands on
  // a real-money account when a paper one exists. (The owner can still switch with the account picker.)
  const chosen =
    (connection.accountId ? parsedAccounts.find((a) => a.accountId === connection.accountId) : null) ??
    parsedAccounts.find((a) => a.accountType === "Paper") ??
    parsedAccounts[0] ??
    null;
  const activeAccountId = chosen?.accountId ?? connection.accountId ?? null;
  const accountIdChanged = chosen !== null && chosen.accountId !== connection.accountId;

  // Persist refreshed token early if it already rotated on /accounts.
  if (sealedChanged || accountIdChanged) {
    await persistUpdate(
      {
        ...(sealedChanged ? { sealed: currentSealed } : {}),
        ...(sealedChanged && latestExpiresAtMs !== undefined ? { accessExpiresAtMs: latestExpiresAtMs } : {}),
        // Picking the first account automatically must not undo a choice the member just made.
        ...(accountIdChanged ? { accountId: chosen.accountId, expectAccountId: connection.accountId } : {}),
      },
      "accounts_seal_save",
    );
    sealedChanged = false;
    latestExpiresAtMs = undefined;
  }

  let accountRaw: unknown = chosen?.raw ?? null;
  let positionsRaw: unknown = null;
  let pnlRaw: unknown = null;
  let ordersRaw: unknown = null;
  let sawRetryable = false;
  const prior = priorGood?.accountId === activeAccountId ? priorGood.desk : undefined;
  const readAt: NonNullable<DeskView["readAt"]> = { positions: null, orders: null, account: null, pnl: null };

  // Step 2: Parallel reads for the active account.
  if (activeAccountId) {
    // Timestamp each response before waiting for slower siblings or order reconciliation.
    const read = async (path: string) => {
      const result = await readRelay({ sealed: currentSealed, path }, relayOptions);
      return { ...result, at: new Date(now()).toISOString() };
    };
    const [accountDetailRes, positionsRes, pnlRes, ordersRes] = await Promise.all([
      read(`/v1/api/account/${activeAccountId}`),
      read(`/v1/api/accounts/${activeAccountId}/positions`),
      read(`/v1/api/accounts/${activeAccountId}/pnl`),
      read(`/v1/api/accounts/${activeAccountId}/orders`),
    ]);

    const batch = [
      ["account", accountDetailRes],
      ["positions", positionsRes],
      ["pnl", pnlRes],
      ["orders", ordersRes],
    ] as const;

    // Collect any rotated sealed blobs from all replies before deciding on reconnect/errors.
    for (const [, res] of batch) {
      trackSealed(res);
    }

    for (const [label, res] of batch) {
      if (!res.ok && res.reconnect) {
        return handleReconnect(`${label}_reconnect`);
      }
      if (isRetryableReadFailure(res)) {
        sawRetryable = true;
      }
    }

    // Reconcile any unconfirmed place log rows that now appear in TradeZero's orders response.
    if (ordersRes.ok && ordersRes.status < 400) {
      const foundStatuses = extractTradeZeroOrderStatuses(ordersRes.data);
      if (foundStatuses.length > 0 && activeAccountId) {
        await reconcileOrders(connection.userId, foundStatuses, { accountId: activeAccountId, env: connection.env });
      }
    }

    const pushUnavailableOnce = () => {
      if (!errors.includes(TRADEZERO_UNAVAILABLE_NOTE)) {
        errors.push(TRADEZERO_UNAVAILABLE_NOTE);
      }
    };

    const logUnknownList = (endpoint: "positions" | "orders", data: unknown) => {
      const at = now();
      const key = goodKey(connection);
      if ((shapeLogUntil.get(key) ?? 0) > at) return;
      shapeLogUntil.forEach((until, id) => {
        if (until <= at) shapeLogUntil.delete(id);
      });
      shapeLogUntil.set(key, at + 3_600_000);
      // Never serialize the body. Dynamic keys can themselves be account numbers or IDs.
      const type = data === null ? "null" : typeof data;
      const keys = data && typeof data === "object"
        ? Object.keys(data).filter((name) => /^[a-zA-Z_]{1,48}$/.test(name) &&
            ![activeAccountId, connection.userId, connection.generation].includes(name)).slice(0, 20)
        : [];
      log(JSON.stringify({ endpoint, type, keys }));
    };

    const errorOf = (res: RelayReadResult): string =>
      !res.ok ? (res.reconnect ? "reconnect_required" : res.error) : `HTTP ${res.status}`;

    if (accountDetailRes.ok && accountDetailRes.status < 400 && accountDetailRes.data) {
      accountRaw = accountDetailRes.data;
      readAt.account = accountDetailRes.at;
    } else if (isRetryableReadFailure(accountDetailRes)) {
      pushUnavailableOnce();
    } else if (!accountDetailRes.ok) {
      errors.push(`Account: ${errorOf(accountDetailRes)}`);
    } else if (accountDetailRes.status >= 400 && !chosen?.raw) {
      errors.push(`Account: HTTP ${accountDetailRes.status}`);
    }

    if (positionsRes.ok && positionsRes.status < 400 && hasTradeZeroList(positionsRes.data, "positions")) {
      readAt.positions = positionsRes.at;
      positionsRaw = positionsRes.data;
    } else if (isRetryableReadFailure(positionsRes) || (positionsRes.ok && positionsRes.status < 400)) {
      if (positionsRes.ok && positionsRes.status === 200) logUnknownList("positions", positionsRes.data);
      pushUnavailableOnce();
    } else if (!positionsRes.ok) {
      errors.push(`Positions: ${errorOf(positionsRes)}`);
    } else {
      errors.push(`Positions: HTTP ${positionsRes.status}`);
    }

    if (pnlRes.ok && pnlRes.status < 400 && pnlRes.data && typeof pnlRes.data === "object" && !Array.isArray(pnlRes.data)) {
      readAt.pnl = pnlRes.at;
      pnlRaw = pnlRes.data;
    } else if (isRetryableReadFailure(pnlRes) || (pnlRes.ok && pnlRes.status < 400)) {
      pushUnavailableOnce();
    } else if (!pnlRes.ok) {
      errors.push(`P&L: ${errorOf(pnlRes)}`);
    } else {
      errors.push(`P&L: HTTP ${pnlRes.status}`);
    }

    if (ordersRes.ok && ordersRes.status < 400 && hasTradeZeroList(ordersRes.data, "orders")) {
      readAt.orders = ordersRes.at;
      ordersRaw = ordersRes.data;
    } else if (isRetryableReadFailure(ordersRes) || (ordersRes.ok && ordersRes.status < 400)) {
      if (ordersRes.ok && ordersRes.status === 200) logUnknownList("orders", ordersRes.data);
      pushUnavailableOnce();
    } else if (!ordersRes.ok) {
      errors.push(`Orders: ${errorOf(ordersRes)}`);
    } else {
      errors.push(`Orders: HTTP ${ordersRes.status}`);
    }

    await persistSealedIfChanged("detail_seal_save");
  } else if (errors.length === 0) {
    errors.push("No TradeZero accounts were returned for this sign-in.");
  }

  const feed = tradeZeroFeedFromRelay({
    accountRaw,
    positionsRaw,
    pnlRaw,
    ordersRaw,
    env: connection.env,
    listedAccountType: chosen?.accountType ?? null,
    accountId: activeAccountId,
    updatedAt: new Date(now()).toISOString(),
    errors,
  });

  let desk: DeskView = deskFromTradeZero(feed);
  if ((deps.viewer ?? "owner") === "member") {
    const findAppPlaced = deps.findAppPlacedOrderIds ?? findTradeZeroAppPlacedOrderIds;
    const mine =
      activeAccountId && desk.orders.length > 0
        ? await findAppPlaced(connection.userId, { accountId: activeAccountId, env: connection.env }, desk.orders.map((o) => o.id))
        : new Set<string>();
    desk = { ...desk, orders: desk.orders.map((o) => ({ ...o, placedBy: mine.has(o.id) ? ("You" as const) : null })) };
  }

  // Only combine data for this account. Never join old position P&L to new share quantities.
  if (desk.account.equity === null && desk.account.buyingPower === null) {
    readAt.account = null;
  } else {
    readAt.account ??= accountsAt;
  }
  if (feed.pnl.dayPnl === null && feed.pnl.dayUnrealized === null && feed.pnl.totalUnrealized === null &&
      feed.pnl.exposure === null && !feed.pnl.pnl.length) readAt.pnl = null;
  if (!desk.feedErrors.length && ((!readAt.account && prior?.readAt?.account) || (!readAt.pnl && prior?.readAt?.pnl))) {
    desk.feedErrors = [TRADEZERO_UNAVAILABLE_NOTE];
  }
  if (!readAt.account && prior?.readAt?.account) {
    desk.account.equity = prior.account.equity;
    desk.account.buyingPower = prior.account.buyingPower;
    readAt.account = prior.readAt.account;
  }
  desk.account.reportedExposure = feed.pnl.exposure || null;
  if (!readAt.pnl && prior?.readAt?.pnl) {
    // A previous mark belongs only to the same holdings, regardless of row order.
    const previous = new Map(prior.positions.map((p) => [p.id, p]));
    const unchanged = !readAt.positions || (prior.readAt.positions && previous.size === prior.positions.length && desk.positions.length === previous.size &&
      desk.positions.every((p) => {
        const old = previous.get(p.id);
        previous.delete(p.id);
        return old && old.symbol === p.symbol && old.side === p.side && old.shares === p.shares && old.avgPrice === p.avgPrice;
      }));
    if (unchanged) {
      desk.positions = prior.positions;
      desk.totals = prior.totals;
      desk.account.exposure = prior.account.exposure;
      desk.account.reportedExposure = prior.account.reportedExposure;
      desk.account.openPnl = prior.account.openPnl;
    } else {
      desk.account.openPnl = null;
    }
    desk.account.dayPnl = prior.account.dayPnl;
    desk.account.dayRealized = prior.account.dayRealized;
    desk.account.dayUnrealized = prior.account.dayUnrealized;
    readAt.pnl = prior.readAt.pnl;
  } else if (feed.pnl.totalUnrealized === null && (!readAt.positions || pnlRaw === null || desk.positions.some((p) => p.missingPnl))) {
    desk.account.openPnl = null;
  }
  if (!readAt.positions && prior?.readAt?.positions) {
    desk.positions = prior.positions;
    desk.totals = prior.totals;
    desk.account.exposure = prior.account.exposure;
    readAt.positions = prior.readAt.positions;
  }
  if (!readAt.orders && prior?.readAt?.orders) {
    desk.orders = prior.orders;
    desk.doneOrders = prior.doneOrders;
    readAt.orders = prior.readAt.orders;
  }
  desk.readAt = readAt;
  desk.updatedAt = Object.values(readAt).filter((at): at is string => at !== null).sort()[0] ?? null;

  return {
    result: {
      kind: "ok",
      desk,
      accountId: activeAccountId,
      accounts: accountSummaries,
      ...(sawRetryable ? { unavailable: true } : {}),
    },
    retryable: sawRetryable,
  };
}
