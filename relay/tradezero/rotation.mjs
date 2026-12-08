// #612 Single-flight token refresh and 24-hour rotation memory for the TradeZero relay.
//
// The relay runs on a single Fly.io machine, so in-memory coordination here ensures that:
//   1. At most one refresh is ever in flight for a given refresh token (keyed by SHA-256 hash).
//   2. Once a refresh succeeds, `hash(oldRefresh) -> { tokens, sealed }` is remembered for 24 hours
//      (bounded map, oldest evicted first) so callers holding an older sealed blob heal cleanly
//      without re-spending a single-use refresh token, even across multi-hop rotations.
//   3. Failed refreshes are never recorded in rotation memory so retries can try again.
//   4. Only SHA-256 hashes are used as keys; neither raw tokens nor hashes are ever logged.

import { createHash } from "node:crypto";
import { shouldRefreshToken } from "./oauth.mjs";
import { sealTokens } from "./seal.mjs";

export const DEFAULT_ROTATION_TTL_MS = 24 * 60 * 60 * 1000;
export const DEFAULT_ROTATION_MAX_ENTRIES = 5_000;
const MAX_CHAIN_HOPS = 64;

/** Returns the SHA-256 hex digest of a refresh token for use as an in-memory map key only. */
export function hashRefreshToken(refreshToken) {
  return createHash("sha256").update(refreshToken, "utf8").digest("hex");
}

function isNewerSameRefresh(candidate, current) {
  return candidate.access !== current.access || candidate.accessExpiresAt > current.accessExpiresAt;
}

/**
 * Creates a single-flight + rotation-memory coordinator bound to a relay's seal key.
 */
export function createTokenRotationCoordinator({
  sealKey,
  ttlMs = DEFAULT_ROTATION_TTL_MS,
  maxEntries = DEFAULT_ROTATION_MAX_ENTRIES,
  now = Date.now,
}) {
  /** @type {Map<string, { tokens: object, sealed: string, expiresAt: number }>} */
  const rotated = new Map();
  /** @type {Map<string, Promise<object>>} */
  const inflight = new Map();

  function pruneExpired(nowMs) {
    for (const [key, entry] of rotated) {
      if (nowMs >= entry.expiresAt) {
        rotated.delete(key);
      } else {
        // Entries are inserted in non-decreasing expiresAt order when clock is monotonic.
        break;
      }
    }
  }

  function getRotated(hashKey, nowMs) {
    const entry = rotated.get(hashKey);
    if (!entry) return null;
    if (nowMs >= entry.expiresAt) {
      rotated.delete(hashKey);
      return null;
    }
    return entry;
  }

  function setRotated(hashKey, entry, nowMs) {
    pruneExpired(nowMs);
    rotated.delete(hashKey);
    rotated.set(hashKey, entry);
    while (rotated.size > maxEntries) {
      const oldestKey = rotated.keys().next().value;
      if (oldestKey === undefined) break;
      rotated.delete(oldestKey);
    }
  }

  /**
   * Follows any remembered rotations starting from `tokens.refresh`.
   * Returns `{ tokens, sealed, changed }` where `sealed` is non-null iff `changed === true`.
   */
  function resolveLatest(tokens) {
    const nowMs = now();
    let current = tokens;
    let currentSealed = null;
    let changed = false;
    const visited = new Set();

    for (let hop = 0; hop < MAX_CHAIN_HOPS; hop += 1) {
      const key = hashRefreshToken(current.refresh);
      if (visited.has(key)) break;
      visited.add(key);

      const entry = getRotated(key, nowMs);
      if (!entry || entry.tokens.env !== current.env) break;

      if (entry.tokens.refresh !== current.refresh) {
        current = entry.tokens;
        currentSealed = entry.sealed;
        changed = true;
        continue;
      }

      // TradeZero kept the same refresh token but issued a newer access token.
      if (isNewerSameRefresh(entry.tokens, current)) {
        current = entry.tokens;
        currentSealed = entry.sealed;
        changed = true;
      }
      break;
    }

    return { tokens: current, sealed: currentSealed, changed };
  }

  /**
   * Coordinates refresh calls for `tokens` so at most one refresh runs per refresh token.
   * Concurrent callers share the exact same promise (and exact same newly sealed blob).
   */
  async function refreshSingleFlight(tokens, refreshFn) {
    // Re-check rotation memory first in case another request just finished rotating this token.
    const latest = resolveLatest(tokens);
    let target = tokens;
    if (latest.changed) {
      if (latest.tokens.access !== tokens.access && !shouldRefreshToken(latest.tokens.accessExpiresAt, now())) {
        return {
          ok: true,
          tzStatus: null,
          outcome: "healed_from_rotation",
          tokens: latest.tokens,
          sealed: latest.sealed,
          healed: true,
        };
      }
      target = latest.tokens;
    }

    const key = hashRefreshToken(target.refresh);
    const existing = inflight.get(key);
    if (existing) {
      return existing;
    }

    const promise = (async () => {
      const result = await refreshFn(target);
      if (!result || !result.ok) {
        // Failed refreshes are never recorded in rotation memory so retries can try again.
        return result;
      }
      const sealed = sealTokens(sealKey, result.tokens);
      const nowMs = now();
      setRotated(key, { tokens: result.tokens, sealed, expiresAt: nowMs + ttlMs }, nowMs);
      return {
        ...result,
        sealed,
        healed: false,
      };
    })().finally(() => {
      if (inflight.get(key) === promise) {
        inflight.delete(key);
      }
    });

    inflight.set(key, promise);
    return promise;
  }

  return {
    resolveLatest,
    refreshSingleFlight,
    size: () => rotated.size,
  };
}
