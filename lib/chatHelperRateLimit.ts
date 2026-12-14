import { createHash } from "node:crypto";

export const CHAT_HELPER_PER_MINUTE = 6;
export const CHAT_HELPER_PER_DAY = 30;
export const CHAT_HELPER_MINUTE_MS = 60 * 1000;
export const CHAT_HELPER_DAY_MS = 24 * 60 * 60 * 1000;
export const CHAT_HELPER_RATE_MAX_KEYS = 5_000;

export type ChatHelperRateLimitOptions = {
  perMinute?: number;
  perDay?: number;
  minuteMs?: number;
  dayMs?: number;
  maxKeys?: number;
  now?: () => number;
};

export interface ChatHelperRateLimiter {
  checkAndConsume(accountId: string): { ok: true } | { ok: false; scope: "minute" | "day" };
  size(): number;
  reset(): void;
}

function hashAccount(accountId: string): string {
  return createHash("sha256").update(`helper:${accountId}`).digest("hex");
}

/**
 * Sliding-window per-account in-memory rate limiter for the chat helper route
 * (modelled on lib/webinar/rateLimit.ts). Enforces both per-minute and per-day limits
 * with a hard key cap evicting the oldest entry on insert.
 *
 * Note: the counts are in memory per server instance (best effort); back this with a
 * database counter before opening the helper to members.
 */
export function createChatHelperRateLimiter(
  options: ChatHelperRateLimitOptions = {},
): ChatHelperRateLimiter {
  const perMinute = options.perMinute ?? CHAT_HELPER_PER_MINUTE;
  const perDay = options.perDay ?? CHAT_HELPER_PER_DAY;
  const minuteMs = options.minuteMs ?? CHAT_HELPER_MINUTE_MS;
  const dayMs = options.dayMs ?? CHAT_HELPER_DAY_MS;
  const maxKeys = Math.max(2, options.maxKeys ?? CHAT_HELPER_RATE_MAX_KEYS);
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, number[]>();

  const setBounded = (key: string, stamps: number[]) => {
    if (buckets.has(key)) buckets.delete(key);
    while (buckets.size >= maxKeys) {
      const oldest = buckets.keys().next().value;
      if (oldest === undefined) break;
      buckets.delete(oldest);
    }
    buckets.set(key, stamps);
  };

  return {
    checkAndConsume(accountId: string) {
      const ts = now();
      const key = hashAccount(accountId);
      const dayCutoff = ts - dayMs;
      const minuteCutoff = ts - minuteMs;

      const existing = buckets.get(key);
      const kept = existing ? existing.filter((stamp) => stamp > dayCutoff) : [];
      if (existing && kept.length === 0) buckets.delete(key);

      let minuteCount = 0;
      for (const stamp of kept) {
        if (stamp > minuteCutoff) minuteCount++;
      }
      if (minuteCount >= perMinute) {
        if (kept.length > 0) setBounded(key, kept);
        return { ok: false, scope: "minute" };
      }
      if (kept.length >= perDay) {
        setBounded(key, kept);
        return { ok: false, scope: "day" };
      }

      kept.push(ts);
      setBounded(key, kept);
      return { ok: true };
    },
    size() {
      return buckets.size;
    },
    reset() {
      buckets.clear();
    },
  };
}

export const defaultChatHelperRateLimiter = createChatHelperRateLimiter();
