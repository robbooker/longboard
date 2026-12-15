// #612 HMAC-SHA256 request signing between the chat server and the TradeZero relay.
//
// Canonical string: `${time}\n${nonce}\n${method}\n${path}\n${body}`
// Checked in constant time; timestamps more than 60 s from server time and replayed nonces
// (remembered for 2 minutes in a bounded map) are rejected.

import { createHmac, timingSafeEqual } from "node:crypto";

export const MAX_CLOCK_SKEW_MS = 60_000;
export const NONCE_TTL_MS = 120_000;
// With the desk open to members, 10,000 per 2 minutes (about 83 requests a second) was a ceiling one
// busy tab could reach, and a full store refuses everyone (cancels included). 100,000 is about 833 a
// second. Memory: a full store of 22-character nonces measured about 9 MB of heap (about 90 bytes
// an entry) in Node, on the relay's 256 MB machine. Replay protection is unchanged: a
// nonce inside its window is still never evicted.
export const MAX_NONCE_ENTRIES = 100_000;
const UNIX_MS_RE = /^\d{10,16}$/;
const NONCE_RE = /^[A-Za-z0-9_-]{16,64}$/;
const HEX_SIG_RE = /^[0-9a-f]{64}$/;

/** Bounded 2-minute replay cache for signed request nonces. */
export function createNonceStore({ ttlMs = NONCE_TTL_MS, maxEntries = MAX_NONCE_ENTRIES } = {}) {
  /** @type {Map<string, number>} */
  const used = new Map();

  function pruneExpired(nowMs) {
    for (const [key, expiresAt] of used) {
      if (nowMs >= expiresAt) {
        used.delete(key);
      } else {
        break;
      }
    }
  }

  /**
   * Returns true if `nonce` has not been seen within the TTL window and records it;
   * returns false if `nonce` is a replay.
   */
  function consume(nonce, nowMs = Date.now()) {
    pruneExpired(nowMs);
    const existing = used.get(nonce);
    if (existing !== undefined && nowMs < existing) {
      return false;
    }
    if (existing !== undefined) {
      used.delete(nonce);
    }
    // Never evict a nonce that is still inside its window (that would let it be replayed): when
    // full, refuse new requests until entries expire.
    if (used.size >= maxEntries) {
      return false;
    }
    used.set(nonce, nowMs + ttlMs);
    return true;
  }

  return {
    consume,
    size: () => used.size,
  };
}

export function computeRelaySignature(sharedKey, { time, nonce, method, path, body }) {
  const canonical = `${time}\n${nonce}\n${method.toUpperCase()}\n${path}\n${body}`;
  return createHmac("sha256", sharedKey).update(canonical, "utf8").digest("hex");
}

export function verifyRelaySignature(
  sharedKey,
  { timeHeader, nonceHeader, sigHeader, method, path, body, nowMs = Date.now(), maxSkewMs = MAX_CLOCK_SKEW_MS, nonceStore },
) {
  if (typeof sharedKey !== "string" || sharedKey.length === 0) {
    return { ok: false, reason: "missing_shared_key" };
  }
  if (typeof timeHeader !== "string" || !UNIX_MS_RE.test(timeHeader)) {
    return { ok: false, reason: "invalid_time" };
  }
  const timestamp = Number(timeHeader);
  if (!Number.isSafeInteger(timestamp) || Math.abs(nowMs - timestamp) > maxSkewMs) {
    return { ok: false, reason: "stale_time" };
  }
  if (typeof nonceHeader !== "string" || !NONCE_RE.test(nonceHeader)) {
    return { ok: false, reason: "invalid_nonce" };
  }
  if (typeof sigHeader !== "string") {
    return { ok: false, reason: "missing_signature" };
  }
  const normalizedSig = sigHeader.trim().toLowerCase();
  if (!HEX_SIG_RE.test(normalizedSig)) {
    return { ok: false, reason: "invalid_signature" };
  }
  const expected = computeRelaySignature(sharedKey, {
    time: timeHeader,
    nonce: nonceHeader,
    method,
    path,
    body,
  });
  const a = Buffer.from(normalizedSig, "hex");
  const b = Buffer.from(expected, "hex");
  if (a.length !== b.length || !timingSafeEqual(a, b)) {
    return { ok: false, reason: "bad_signature" };
  }
  // Only record the nonce after HMAC verification so unauthenticated traffic cannot pollute the store.
  if (nonceStore && !nonceStore.consume(nonceHeader, nowMs)) {
    return { ok: false, reason: "replayed_nonce" };
  }
  return { ok: true };
}
