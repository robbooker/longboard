// Flood protection for the Trading Desk routes (not a trading limit).
//
// Every desk request that reaches the relay spends one entry in the relay's replay guard, and a full
// guard refuses everyone, cancels included. So one looping script or one broken tab must not be able
// to send without bound. Each signed-in person gets a token bucket: a burst of 40 requests, refilled
// at 10 a second. Nobody trading by hand comes near it, and the desk's own polling (the desk every
// 10 s, locate offers every 1.5 s, an unconfirmed order every 5 s, across several tabs and panes)
// stays far below it. The owner and admins are counted the same way as members.
//
// The buckets live in this server instance's memory. Vercel runs several instances, so the real
// ceiling is this rate times the number of instances: acceptable for a first guard, and it keeps a
// database round trip off every desk poll.
import { NextResponse } from "next/server";
import { TRADING_DESK_SLOW_DOWN_CODE, TRADING_DESK_SLOW_DOWN_MESSAGE } from "@/lib/tradeZeroOrders";

export const TRADING_DESK_RATE_BURST = 40;
export const TRADING_DESK_RATE_PER_SECOND = 10;
/** Above this many buckets, the ones that have refilled completely are dropped. */
const MAX_BUCKETS = 5_000;

type Bucket = { tokens: number; at: number };

const buckets = new Map<string, Bucket>();

export type TradingDeskRateResult = { ok: true } | { ok: false; retryAfterSeconds: number };

function prune(nowMs: number): void {
  const fullAfterMs = (TRADING_DESK_RATE_BURST / TRADING_DESK_RATE_PER_SECOND) * 1000;
  for (const [key, bucket] of buckets) {
    if (nowMs - bucket.at >= fullAfterMs || nowMs < bucket.at) buckets.delete(key);
  }
}

/** Takes one request from this person's bucket, or says how long to wait. */
export function takeTradingDeskRequest(userId: string, nowMs = Date.now()): TradingDeskRateResult {
  const key = userId.toLowerCase();
  let bucket = buckets.get(key);
  if (!bucket) {
    if (buckets.size >= MAX_BUCKETS) prune(nowMs);
    bucket = { tokens: TRADING_DESK_RATE_BURST, at: nowMs };
    buckets.set(key, bucket);
  } else {
    const elapsedMs = Math.max(0, nowMs - bucket.at);
    bucket.tokens = Math.min(TRADING_DESK_RATE_BURST, bucket.tokens + (elapsedMs / 1000) * TRADING_DESK_RATE_PER_SECOND);
    bucket.at = nowMs;
  }
  if (bucket.tokens >= 1) {
    bucket.tokens -= 1;
    return { ok: true };
  }
  const waitMs = ((1 - bucket.tokens) / TRADING_DESK_RATE_PER_SECOND) * 1000;
  return { ok: false, retryAfterSeconds: Math.max(1, Math.ceil(waitMs / 1000)) };
}

/**
 * The 429 a desk route answers with when this person is over the rate, or null to carry on. Call it
 * right after the sign-in and gate checks: before the connection is read, before any relay call and
 * before anything is written to the order or locate log.
 */
export function tradingDeskSlowDown(userId: string, nowMs = Date.now()): NextResponse | null {
  const taken = takeTradingDeskRequest(userId, nowMs);
  if (taken.ok) return null;
  return NextResponse.json(
    // `outcome: "not_sent"` tells the desk's order and locate screens that nothing left this server.
    { ok: false, error: TRADING_DESK_SLOW_DOWN_CODE, outcome: "not_sent", message: TRADING_DESK_SLOW_DOWN_MESSAGE, retryAfterSeconds: taken.retryAfterSeconds },
    { status: 429, headers: { "Cache-Control": "private, no-store", "Retry-After": String(taken.retryAfterSeconds) } },
  );
}

/** Forgets every bucket (tests). */
export function resetTradingDeskRateGuard(): void {
  buckets.clear();
}
