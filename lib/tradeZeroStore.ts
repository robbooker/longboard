// #612 Database store for per-user TradeZero OAuth connections (service role only).
// Stores only the opaque AES-256-GCM `sealed` blob returned by the relay, never raw tokens.
// Every OAuth completion writes a new `generation` UUID; updates match (user_id, generation)
// so stale writes can never overwrite a newer connection.
import { randomUUID } from "node:crypto";
import type { SupabaseClient } from "@supabase/supabase-js";
import { createChatAdminClient } from "@/lib/chatAdmin";
import { parseTradeZeroEnv, TRADEZERO_ACCOUNT_ID_RE, type TradeZeroEnv } from "@/lib/tradeZeroConnect";

export type TradeZeroConnectionStatus = "connected" | "reconnect";

export type TradeZeroConnection = {
  userId: string;
  env: TradeZeroEnv;
  sealed: string;
  accessExpiresAt: string | null;
  accountId: string | null;
  status: TradeZeroConnectionStatus;
  generation: string;
  createdAt: string;
  updatedAt: string;
};

export type UpdateTradeZeroConnectionResult = "saved" | "stale" | "unavailable";

const TABLE = "chat_tradezero_connections";

function parseRow(row: unknown): TradeZeroConnection | null {
  if (!row || typeof row !== "object") return null;
  const r = row as Record<string, unknown>;
  const userId = typeof r.user_id === "string" ? r.user_id : "";
  const env = parseTradeZeroEnv(typeof r.env === "string" ? r.env : null);
  const sealed = typeof r.sealed === "string" ? r.sealed : "";
  const status = r.status === "connected" || r.status === "reconnect" ? r.status : null;
  const generation = typeof r.generation === "string" ? r.generation : "";
  if (!userId || !env || !sealed || !status || !generation) return null;
  const rawAccount = typeof r.account_id === "string" ? r.account_id : null;
  const accountId = rawAccount && TRADEZERO_ACCOUNT_ID_RE.test(rawAccount) ? rawAccount : null;
  return {
    userId,
    env,
    sealed,
    accessExpiresAt: typeof r.access_expires_at === "string" ? r.access_expires_at : null,
    accountId,
    status,
    generation,
    createdAt: typeof r.created_at === "string" ? r.created_at : new Date().toISOString(),
    updatedAt: typeof r.updated_at === "string" ? r.updated_at : new Date().toISOString(),
  };
}

/** Reads the user's TradeZero connection, or null when missing or table isn't migrated yet. */
export async function readTradeZeroConnection(
  userId: string,
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<TradeZeroConnection | null> {
  if (!db) return null;
  try {
    const { data, error } = await db
      .from(TABLE)
      .select("user_id, env, sealed, access_expires_at, account_id, status, generation, created_at, updated_at")
      .eq("user_id", userId)
      .maybeSingle();
    if (error || !data) return null;
    return parseRow(data);
  } catch {
    return null;
  }
}

export async function upsertTradeZeroConnection(
  params: {
    userId: string;
    env: TradeZeroEnv;
    sealed: string;
    accessExpiresAtMs: number;
    accountId?: string | null;
    status?: TradeZeroConnectionStatus;
  },
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<"saved" | "unavailable"> {
  if (!db) return "unavailable";
  try {
    const nowIso = new Date().toISOString();
    const generation = randomUUID();
    const { error } = await db.from(TABLE).upsert(
      {
        user_id: params.userId,
        env: params.env,
        sealed: params.sealed,
        access_expires_at: new Date(params.accessExpiresAtMs).toISOString(),
        account_id: params.accountId ?? null,
        status: params.status ?? "connected",
        generation,
        updated_at: nowIso,
      },
      { onConflict: "user_id" },
    );
    return error ? "unavailable" : "saved";
  } catch {
    return "unavailable";
  }
}

export async function updateTradeZeroConnection(
  userId: string,
  generation: string,
  patch: {
    sealed?: string;
    accessExpiresAtMs?: number;
    accountId?: string | null;
    status?: TradeZeroConnectionStatus;
    /** Compare-and-set: only update while the row still holds this sealed blob (else "stale"). */
    expectSealed?: string;
    /** Compare-and-set: only update while the row still has this account (null = none picked yet). */
    expectAccountId?: string | null;
  },
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<UpdateTradeZeroConnectionResult> {
  if (!db || !generation) return "unavailable";
  try {
    const update: Record<string, unknown> = { updated_at: new Date().toISOString() };
    if (patch.sealed !== undefined) update.sealed = patch.sealed;
    if (patch.accessExpiresAtMs !== undefined) {
      update.access_expires_at = new Date(patch.accessExpiresAtMs).toISOString();
    }
    if (patch.accountId !== undefined) update.account_id = patch.accountId;
    if (patch.status !== undefined) update.status = patch.status;
    let query = db.from(TABLE).update(update).eq("user_id", userId).eq("generation", generation);
    if (patch.expectSealed !== undefined) query = query.eq("sealed", patch.expectSealed);
    if (patch.expectAccountId !== undefined) {
      query = patch.expectAccountId === null ? query.is("account_id", null) : query.eq("account_id", patch.expectAccountId);
    }
    const { data, error } = await query.select("user_id");
    if (error) return "unavailable";
    if (!Array.isArray(data) || data.length === 0) return "stale";
    return "saved";
  } catch {
    return "unavailable";
  }
}

export async function deleteTradeZeroConnection(
  userId: string,
  db: SupabaseClient | null = createChatAdminClient(),
): Promise<"deleted" | "unavailable"> {
  if (!db) return "unavailable";
  try {
    const { error } = await db.from(TABLE).delete().eq("user_id", userId);
    return error ? "unavailable" : "deleted";
  } catch {
    return "unavailable";
  }
}
