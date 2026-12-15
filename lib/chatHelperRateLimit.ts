import { createHash } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";

export const CHAT_HELPER_PER_MINUTE = 6;
export const CHAT_HELPER_PER_DAY = 30;
export const CHAT_HELPER_DAILY_TOTAL_DEFAULT = 5_000;
export const CHAT_HELPER_MINUTE_MS = 60 * 1000;
export const CHAT_HELPER_DAY_MS = 24 * 60 * 60 * 1000;
export const CHAT_HELPER_RATE_MAX_KEYS = 5_000;

const PG_INT4_MAX = 2_147_483_647;

export type ChatHelperRateLimitResult =
  | { ok: true }
  | { ok: false; scope: "minute" | "day" | "total" | "unavailable" };

export type ChatHelperRateLimitContext = {
  isAdmin?: boolean;
};

export type ChatHelperRateLimitOptions = {
  perMinute?: number;
  perDay?: number;
  minuteMs?: number;
  dayMs?: number;
  maxKeys?: number;
  now?: () => number;
};

export interface ChatHelperRateLimiter {
  checkAndConsume(accountId: string, context?: ChatHelperRateLimitContext): ChatHelperRateLimitResult;
  size(): number;
  reset(): void;
}

export interface AsyncChatHelperRateLimiter {
  checkAndConsume(
    accountId: string,
    context?: ChatHelperRateLimitContext,
  ): Promise<ChatHelperRateLimitResult>;
}

export type AnyChatHelperRateLimiter = {
  checkAndConsume(
    accountId: string,
    context?: ChatHelperRateLimitContext,
  ): ChatHelperRateLimitResult | Promise<ChatHelperRateLimitResult>;
};

export type DbChatHelperRateLimitOptions = {
  perMinute?: number;
  perDay?: number;
  dailyTotal?: number;
  env?: Readonly<Record<string, string | undefined>>;
  getClient?: () => Pick<SupabaseClient, "rpc"> | null;
  fallback?: ChatHelperRateLimiter;
};

/**
 * Parses CHAT_HELPER_DAILY_TOTAL from environment:
 * - "0" turns the global daily cap off (returns 0).
 * - A positive integer (up to Postgres int4 max) sets that daily cap.
 * - Unset, empty, negative, decimal, or invalid values fall back to 5000.
 */
export function chatHelperDailyTotal(
  env: Readonly<Record<string, string | undefined>> = process.env,
): number {
  const raw = env.CHAT_HELPER_DAILY_TOTAL?.trim();
  if (!raw) return CHAT_HELPER_DAILY_TOTAL_DEFAULT;
  if (raw === "0") return 0;
  if (!/^[1-9]\d*$/.test(raw)) return CHAT_HELPER_DAILY_TOTAL_DEFAULT;
  const parsed = Number.parseInt(raw, 10);
  if (!Number.isSafeInteger(parsed) || parsed <= 0 || parsed > PG_INT4_MAX) {
    return CHAT_HELPER_DAILY_TOTAL_DEFAULT;
  }
  return parsed;
}

function hashAccount(accountId: string): string {
  return createHash("sha256").update(`helper:${accountId}`).digest("hex");
}

/**
 * Sliding-window per-account in-memory rate limiter for the chat helper route
 * (modelled on lib/webinar/rateLimit.ts). Enforces both per-minute and per-day limits
 * with a hard key cap evicting the oldest entry on insert.
 *
 * Used directly in tests and as the admin-only fallback when the database counter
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
 * Database-backed sliding-window rate limiter calling public.chat_helper_consume
 * through the service-role client. Enforces per-minute, per-day, and global daily caps.
 *
 * When the counter is unavailable (missing client, RPC error, or exception):
 * - Logs once with console.error (no account ids).
 * - Admins fall back to the in-memory limiter so staff keep access.
 * - Non-admins fail closed with scope "unavailable" (503, no model call).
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

  let loggedFailure = false;
  const logOnce = (reason: string) => {
    if (loggedFailure) return;
    loggedFailure = true;
    console.error("[chat-helper-rate-limit] database counter failed:", reason);
  };

  const onCounterFailure = (
    reason: string,
    accountId: string,
    context?: ChatHelperRateLimitContext,
  ): ChatHelperRateLimitResult => {
    logOnce(reason);
    if (context?.isAdmin === true) {
      return fallback.checkAndConsume(accountId);
    }
    return { ok: false, scope: "unavailable" };
  };

  return {
    async checkAndConsume(
      accountId: string,
      context?: ChatHelperRateLimitContext,
    ): Promise<ChatHelperRateLimitResult> {
      const db = getClient();
      if (!db) {
        return onCounterFailure("admin_client_unavailable", accountId, context);
      }

      const totalPerDay =
        options.dailyTotal ?? chatHelperDailyTotal(options.env ?? process.env);

      try {
        const { data, error } = await db.rpc("chat_helper_consume", {
          p_account: accountId,
          p_per_minute: perMinute,
          p_per_day: perDay,
          p_total_per_day: totalPerDay,
        });
        if (error) {
          return onCounterFailure(error.code || error.message || "rpc_error", accountId, context);
        }
        if (data === "ok") {
          loggedFailure = false;
          return { ok: true };
        }
        if (data === "minute" || data === "day" || data === "total") {
          loggedFailure = false;
          return { ok: false, scope: data };
        }
        return onCounterFailure("unexpected_rpc_result", accountId, context);
      } catch (err) {
        return onCounterFailure(
          err instanceof Error ? err.name : "rpc_exception",
          accountId,
          context,
        );
      }
    },
  };
}

export const defaultDbChatHelperRateLimiter = createDbChatHelperRateLimiter();
