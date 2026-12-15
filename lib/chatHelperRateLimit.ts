import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";

export const CHAT_HELPER_PER_MINUTE = 6;
export const CHAT_HELPER_PER_DAY = 30;
export const CHAT_HELPER_MINUTE_MS = 60 * 1000;
export const CHAT_HELPER_DAY_MS = 24 * 60 * 60 * 1000;
export const CHAT_HELPER_RATE_MAX_KEYS = 5_000;

export type ChatHelperRateLimitResult = { ok: true } | { ok: false; scope: "minute" | "day" };

export type ChatHelperRateLimitOptions = {
  perMinute?: number;
  perDay?: number;
  minuteMs?: number;
  dayMs?: number;
  maxKeys?: number;
  now?: () => number;
};

export interface ChatHelperRateLimiter {
  checkAndConsume(accountId: string): ChatHelperRateLimitResult;
  size(): number;
  reset(): void;
}

export interface AsyncChatHelperRateLimiter {
  checkAndConsume(accountId: string): Promise<ChatHelperRateLimitResult>;
}

export type AnyChatHelperRateLimiter = {
  checkAndConsume(accountId: string): ChatHelperRateLimitResult | Promise<ChatHelperRateLimitResult>;
};

export type DbChatHelperRateLimitOptions = {
  perMinute?: number;
  perDay?: number;
  getClient?: () => Pick<SupabaseClient, "rpc"> | null;
  fallback?: ChatHelperRateLimiter;
};

function hashAccount(accountId: string): string {
  return createHash("sha256").update(`helper:${accountId}`).digest("hex");
}

/**
 * Sliding-window per-account in-memory rate limiter for the chat helper route
 * (modelled on lib/webinar/rateLimit.ts). Enforces both per-minute and per-day limits
 * with a hard key cap evicting the oldest entry on insert.
 *
 * Used directly in tests and as the per-instance fallback when the database counter
 * is unavailable.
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

/**
 * Database-backed sliding-window per-account rate limiter calling public.chat_helper_consume
 * through the service-role client. Falls back to the in-memory limiter if the RPC errors
 * (table/function missing, client unconfigured, or network failure) and logs once.
 */
export function createDbChatHelperRateLimiter(
  options: DbChatHelperRateLimitOptions = {},
): AsyncChatHelperRateLimiter {
  const perMinute = options.perMinute ?? CHAT_HELPER_PER_MINUTE;
  const perDay = options.perDay ?? CHAT_HELPER_PER_DAY;
  const getClient = options.getClient ?? createChatAdminClient;
  const fallback =
    options.fallback ??
    (options.perMinute !== undefined || options.perDay !== undefined
      ? createChatHelperRateLimiter({ perMinute, perDay })
      : defaultChatHelperRateLimiter);

  let loggedFallback = false;
  const logOnce = (reason: string) => {
    if (loggedFallback) return;
    loggedFallback = true;
    console.error("[chat-helper-rate-limit] database counter failed, using in-memory fallback:", reason);
  };

  return {
    async checkAndConsume(accountId: string): Promise<ChatHelperRateLimitResult> {
      const db = getClient();
      if (!db) {
        logOnce("admin_client_unavailable");
        return fallback.checkAndConsume(accountId);
      }

      try {
        const { data, error } = await db.rpc("chat_helper_consume", {
          p_account: accountId,
          p_per_minute: perMinute,
          p_per_day: perDay,
        });
        if (error) {
          logOnce(error.code || error.message || "rpc_error");
          return fallback.checkAndConsume(accountId);
        }
        if (data === "ok") {
          loggedFallback = false;
          return { ok: true };
        }
        if (data === "minute" || data === "day") {
          loggedFallback = false;
          return { ok: false, scope: data };
        }
        logOnce("unexpected_rpc_result");
        return fallback.checkAndConsume(accountId);
      } catch (err) {
        logOnce(err instanceof Error ? err.name : "rpc_exception");
        return fallback.checkAndConsume(accountId);
      }
    },
  };
}

export const defaultDbChatHelperRateLimiter = createDbChatHelperRateLimiter();
