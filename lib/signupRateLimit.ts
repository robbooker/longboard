import { createHash } from "node:crypto";

export const WEBINAR_RATE_WINDOW_MS = 10 * 60 * 1000;
export const WEBINAR_IP_LIMIT = 5;
export const WEBINAR_EMAIL_LIMIT = 5;
export const WEBINAR_RATE_MAX_KEYS = 5_000;

export type RateLimitOptions = {
  windowMs?: number;
  ipLimit?: number;
  emailLimit?: number;
  maxKeys?: number;
  now?: () => number;
};

export interface WebinarRateLimiter {
  checkAndConsume(ip: string, email: string): { ok: true } | { ok: false; scope: "ip" | "email" };
  size(): number;
  reset(): void;
}

function hashKey(prefix: "ip" | "email", value: string): string {
  return createHash("sha256").update(`${prefix}:${value}`).digest("hex");
}

/**
 * Small sliding-window in-memory rate limiter for webinar registration.
 * Keeps a hard key cap (default 5,000) evicting the oldest entry on insert without
 * scanning/pruning the entire map on every call.
 */
export function createWebinarRateLimiter(options: RateLimitOptions = {}): WebinarRateLimiter {
  const windowMs = options.windowMs ?? WEBINAR_RATE_WINDOW_MS;
  const ipLimit = options.ipLimit ?? WEBINAR_IP_LIMIT;
  const emailLimit = options.emailLimit ?? WEBINAR_EMAIL_LIMIT;
  const maxKeys = Math.max(2, options.maxKeys ?? WEBINAR_RATE_MAX_KEYS);
  const now = options.now ?? (() => Date.now());
  const buckets = new Map<string, number[]>();

  const recentFor = (key: string, cutoff: number): number[] => {
    const existing = buckets.get(key);
    if (!existing) return [];
    const kept = existing.filter((ts) => ts > cutoff);
    if (kept.length === 0) buckets.delete(key);
    else if (kept.length !== existing.length) buckets.set(key, kept);
    return kept;
  };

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
    checkAndConsume(ip: string, email: string) {
      const ts = now();
      const cutoff = ts - windowMs;

      const ipKey = hashKey("ip", ip);
      const emailKey = hashKey("email", email);
      const ipRecent = recentFor(ipKey, cutoff);
      if (ipRecent.length >= ipLimit) return { ok: false, scope: "ip" };

      const emailRecent = recentFor(emailKey, cutoff);
      if (emailRecent.length >= emailLimit) return { ok: false, scope: "email" };

      ipRecent.push(ts);
      emailRecent.push(ts);
      setBounded(ipKey, ipRecent);
      setBounded(emailKey, emailRecent);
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

export const defaultWebinarRateLimiter = createWebinarRateLimiter();
