import { createClient, SupabaseClient } from "@supabase/supabase-js";
import { brokerUrlKindFor, checkBrokerUrl } from "@/lib/brokerUrl";

export type Broker = "alpaca" | "tradezero";
export const BROKERS: readonly Broker[] = ["alpaca", "tradezero"] as const;

/** Which key_label values are true secrets (never returned to the client)
 *  vs routing/identification values that are stored in the vault for uniform
 *  encryption but can be decrypted and shown in the UI. */
const SECRET_LABELS: Record<Broker, readonly string[]> = {
  alpaca: ["api_key", "api_secret"],
  tradezero: ["proxy_api_key"],
};

/** Whitelist of accepted key_label values per broker. The POST handler
 *  rejects anything not in this list. */
export const ALLOWED_LABELS: Record<Broker, readonly string[]> = {
  alpaca: ["api_key", "api_secret", "base_url"],
  tradezero: ["proxy_url", "proxy_api_key", "account_id"],
};

function isSecret(broker: Broker, label: string): boolean {
  return SECRET_LABELS[broker].includes(label);
}

export type AlpacaKeysView = {
  configured: boolean;
  api_key_set: boolean;
  api_secret_set: boolean;
  base_url: string | null;
  updated_at: string | null;
};

export type TradeZeroKeysView = {
  configured: boolean;
  proxy_url: string | null;
  proxy_api_key_set: boolean;
  account_id: string | null;
  updated_at: string | null;
};

export type BrokerKeysGetResult = {
  alpaca: AlpacaKeysView;
  tradezero: TradeZeroKeysView;
};

type KeyRow = {
  user_id: string;
  broker: Broker;
  vault_secret_id: string;
  key_label: string;
  created_at: string;
  updated_at: string;
};

function adminClient(): SupabaseClient {
  const url = process.env.NEXT_PUBLIC_SUPABASE_URL;
  const key = process.env.SUPABASE_SERVICE_ROLE_KEY;
  if (!url || !key) {
    throw new Error("broker_keys_server_misconfigured: missing Supabase URL or service-role key");
  }
  return createClient(url, key, {
    auth: { persistSession: false, autoRefreshToken: false },
  });
}

/** Whose secret a row says it holds: a person's (userId) or a strategy's (strategyId). */
type SecretOwner = { userId: string | null; strategyId: string | null; broker: Broker; label: string };

const personOwner = (userId: string, broker: Broker, label: string): SecretOwner => ({ userId, strategyId: null, broker, label });

/** The name a person's secret is created under. The database only lets a person's row point at,
 *  read, overwrite or delete the secret with exactly this name
 *  (supabase/migrations/20270204120000_broker_key_secret_ownership.sql). */
export function brokerSecretName(userId: string, broker: Broker, label: string): string {
  return `${userId}_${broker}_${label}`;
}

/** Decrypt one secret for its owner. The database refuses when the secret was not created for
 *  that owner, so a row that points at someone else's secret is never decrypted. */
async function vaultRead(admin: SupabaseClient, id: string, owner: SecretOwner): Promise<string | null> {
  const { data, error } = await admin.rpc("app_broker_key_read_secret", {
    p_id: id,
    p_user: owner.userId,
    p_strategy: owner.strategyId,
    p_broker: owner.broker,
    p_label: owner.label,
  });
  if (error) {
    // Not this owner's secret: treated as not saved, never decrypted.
    if (error.message.includes("broker_key_secret_not_owned")) {
      console.warn("[brokerKeys] refused a saved value that does not belong to its owner", owner.broker, owner.label);
      return null;
    }
    throw new Error(`vault_read_failed: ${error.message}`);
  }
  return typeof data === "string" ? data : null;
}

async function vaultCreate(admin: SupabaseClient, value: string, name: string): Promise<string> {
  const { data, error } = await admin.rpc("app_vault_create_secret", { p_value: value, p_name: name });
  if (error) throw new Error(`vault_create_failed: ${error.message}`);
  if (typeof data !== "string") throw new Error("vault_create_no_id");
  return data;
}

/** Overwrite a person's own secret. Refused by the database when it is not theirs. */
async function vaultUpdate(admin: SupabaseClient, id: string, value: string, owner: SecretOwner): Promise<void> {
  const { error } = await admin.rpc("app_broker_key_update_secret", {
    p_id: id,
    p_value: value,
    p_user: owner.userId,
    p_broker: owner.broker,
    p_label: owner.label,
  });
  if (error) throw new Error(`vault_update_failed: ${error.message}`);
}

/** Delete a person's own secret. A secret that is not theirs is left alone (the database answers
 *  false and deletes nothing); the caller still removes the row that pointed at it. */
async function vaultDelete(admin: SupabaseClient, id: string, owner: SecretOwner): Promise<void> {
  const { error } = await admin.rpc("app_broker_key_delete_secret", {
    p_id: id,
    p_user: owner.userId,
    p_broker: owner.broker,
    p_label: owner.label,
  });
  if (error) throw new Error(`vault_delete_failed: ${error.message}`);
}

/** Build the client-safe view of a user's broker keys. Secrets are returned
 *  only as booleans (<label>_set); non-secret routing values (base_url,
 *  proxy_url, account_id) are decrypted and returned in plaintext. */
export async function getUserBrokerKeys(userId: string): Promise<BrokerKeysGetResult> {
  const admin = adminClient();
  const { data: rows, error } = await admin
    .from("user_broker_keys")
    .select("user_id, broker, vault_secret_id, key_label, created_at, updated_at")
    .eq("user_id", userId);
  if (error) throw new Error(`broker_keys_fetch_failed: ${error.message}`);

  const byKey = new Map<string, KeyRow>();
  for (const r of (rows ?? []) as KeyRow[]) {
    byKey.set(`${r.broker}:${r.key_label}`, r);
  }

  // Pre-decrypt every non-secret we found.
  const decrypted = new Map<string, string>();
  const entries = Array.from(byKey.entries());
  for (const [key, row] of entries) {
    if (!isSecret(row.broker, row.key_label)) {
      const value = await vaultRead(admin, row.vault_secret_id, personOwner(userId, row.broker, row.key_label));
      if (value !== null) decrypted.set(key, value);
    }
  }

  function latestUpdated(broker: Broker): string | null {
    let latest: string | null = null;
    for (const r of Array.from(byKey.values())) {
      if (r.broker === broker && (!latest || r.updated_at > latest)) latest = r.updated_at;
    }
    return latest;
  }

  const alpacaKeySet = byKey.has("alpaca:api_key");
  const alpacaSecretSet = byKey.has("alpaca:api_secret");

  const tzProxyApiKeySet = byKey.has("tradezero:proxy_api_key");
  const tzProxyUrl = decrypted.get("tradezero:proxy_url") ?? null;
  const tzAccountId = decrypted.get("tradezero:account_id") ?? null;

  return {
    alpaca: {
      configured: alpacaKeySet && alpacaSecretSet,
      api_key_set: alpacaKeySet,
      api_secret_set: alpacaSecretSet,
      base_url: decrypted.get("alpaca:base_url") ?? null,
      updated_at: latestUpdated("alpaca"),
    },
    tradezero: {
      configured: !!(tzProxyUrl && tzProxyApiKeySet && tzAccountId),
      proxy_url: tzProxyUrl,
      proxy_api_key_set: tzProxyApiKeySet,
      account_id: tzAccountId,
      updated_at: latestUpdated("tradezero"),
    },
  };
}

/** Create or update a single (user, broker, label) secret. Empty strings are
 *  rejected — use deleteUserBrokerKey() to remove a value. */
export async function setUserBrokerKey(userId: string, broker: Broker, label: string, value: string): Promise<void> {
  if (!value) throw new Error("empty_value");
  if (!ALLOWED_LABELS[broker].includes(label)) throw new Error(`invalid_label: ${label}`);
  // A broker address must be one of the real broker addresses (lib/brokerUrl.ts).
  const urlKind = brokerUrlKindFor(broker, label);
  if (urlKind) {
    const check = checkBrokerUrl(urlKind, value);
    if (!check.ok) throw new Error(`invalid_broker_url: ${check.message}`);
  }

  const admin = adminClient();
  const { data: existing, error: selErr } = await admin
    .from("user_broker_keys")
    .select("vault_secret_id")
    .eq("user_id", userId)
    .eq("broker", broker)
    .eq("key_label", label)
    .maybeSingle();
  if (selErr) throw new Error(`lookup_failed: ${selErr.message}`);

  if (existing?.vault_secret_id) {
    await vaultUpdate(admin, existing.vault_secret_id, value, personOwner(userId, broker, label));
    const { error: upErr } = await admin
      .from("user_broker_keys")
      .update({ updated_at: new Date().toISOString() })
      .eq("user_id", userId)
      .eq("broker", broker)
      .eq("key_label", label);
    if (upErr) throw new Error(`table_update_failed: ${upErr.message}`);
    return;
  }

  const secretName = brokerSecretName(userId, broker, label);
  const newId = await vaultCreate(admin, value, secretName);
  const { error: insErr } = await admin.from("user_broker_keys").insert({
    user_id: userId,
    broker,
    vault_secret_id: newId,
    key_label: label,
  });
  if (insErr) {
    // Best-effort cleanup so we don't leak an orphan vault row.
    // The row never existed, so this is the plain delete of the secret made a moment ago.
    try { await admin.rpc("app_vault_delete_secret", { p_id: newId }); } catch {}
    throw new Error(`table_insert_failed: ${insErr.message}`);
  }
}

/** Delete a single key (when label is provided) or all keys for a broker
 *  (when omitted). Vault secret goes first, then the table row. */
export async function deleteUserBrokerKey(userId: string, broker: Broker, label?: string): Promise<void> {
  const admin = adminClient();

  const selBase = admin
    .from("user_broker_keys")
    .select("vault_secret_id, key_label")
    .eq("user_id", userId)
    .eq("broker", broker);
  const { data: rows, error } = label ? await selBase.eq("key_label", label) : await selBase;
  if (error) throw new Error(`delete_lookup_failed: ${error.message}`);
  if (!rows || rows.length === 0) return;

  for (const row of rows) {
    await vaultDelete(admin, row.vault_secret_id, personOwner(userId, broker, row.key_label as string));
  }

  const delBase = admin
    .from("user_broker_keys")
    .delete()
    .eq("user_id", userId)
    .eq("broker", broker);
  const { error: delErr } = label ? await delBase.eq("key_label", label) : await delBase;
  if (delErr) throw new Error(`table_delete_failed: ${delErr.message}`);
}

export type AlpacaCreds = { apiKey: string; apiSecret: string; baseUrl: string };
export type TradeZeroCreds = { proxyUrl: string; proxyApiKey: string; accountId: string };
export type BrokerCredsResult<T> = { ok: true; creds: T } | { ok: false; missing: string[] };

const ALPACA_DEFAULT_BASE_URL = "https://paper-api.alpaca.markets/v2";

/** Lightweight status check for the current user's broker configuration.
 *  Returns only booleans — no decryption, single table query. Used by
 *  /api/auth/me/broker-status to drive dashboard banners. */
export async function getBrokerKeyStatus(userId: string): Promise<{ alpaca: { configured: boolean }; tradezero: { configured: boolean } }> {
  const admin = adminClient();
  const { data: rows, error } = await admin
    .from("user_broker_keys")
    .select("broker, key_label")
    .eq("user_id", userId);
  if (error) throw new Error(`broker_status_fetch_failed: ${error.message}`);

  const labels: Record<Broker, Set<string>> = { alpaca: new Set(), tradezero: new Set() };
  for (const r of (rows ?? []) as { broker: Broker; key_label: string }[]) {
    labels[r.broker].add(r.key_label);
  }

  return {
    alpaca: {
      configured: labels.alpaca.has("api_key") && labels.alpaca.has("api_secret"),
    },
    tradezero: {
      configured:
        labels.tradezero.has("proxy_url") &&
        labels.tradezero.has("proxy_api_key") &&
        labels.tradezero.has("account_id"),
    },
  };
}

/** Fetches decrypted Alpaca credentials. Returns ok=false with a list of
 *  missing labels if any required label isn't stored. base_url is optional
 *  and defaults to the paper-trading endpoint. */
export async function getAlpacaCredsForUser(userId: string): Promise<BrokerCredsResult<AlpacaCreds>> {
  const admin = adminClient();
  const { data: rows, error } = await admin
    .from("user_broker_keys")
    .select("key_label, vault_secret_id")
    .eq("user_id", userId)
    .eq("broker", "alpaca");
  if (error) throw new Error(`alpaca_creds_fetch_failed: ${error.message}`);

  const idByLabel = new Map<string, string>();
  for (const r of (rows ?? []) as { key_label: string; vault_secret_id: string }[]) {
    idByLabel.set(r.key_label, r.vault_secret_id);
  }

  const missing: string[] = [];
  if (!idByLabel.has("api_key")) missing.push("api_key");
  if (!idByLabel.has("api_secret")) missing.push("api_secret");
  if (missing.length > 0) return { ok: false, missing };

  const baseUrlId = idByLabel.get("base_url");
  const [apiKey, apiSecret, baseUrl] = await Promise.all([
    vaultRead(admin, idByLabel.get("api_key")!, personOwner(userId, "alpaca", "api_key")),
    vaultRead(admin, idByLabel.get("api_secret")!, personOwner(userId, "alpaca", "api_secret")),
    baseUrlId ? vaultRead(admin, baseUrlId, personOwner(userId, "alpaca", "base_url")) : Promise.resolve<string | null>(null),
  ]);

  const decryptMissing: string[] = [];
  if (!apiKey) decryptMissing.push("api_key");
  if (!apiSecret) decryptMissing.push("api_secret");
  if (decryptMissing.length > 0) return { ok: false, missing: decryptMissing };

  return {
    ok: true,
    creds: {
      apiKey: apiKey as string,
      apiSecret: apiSecret as string,
      baseUrl: baseUrl ?? ALPACA_DEFAULT_BASE_URL,
    },
  };
}

/** Same shape as getAlpacaCredsForUser but scoped to a strategy instead
 *  of a user. Uses the new strategy_id column on user_broker_keys
 *  (migration 20260420_user_broker_keys_strategies.sql). Strategy-scoped
 *  rows have user_id null + strategy_id set; RLS locks them to the
 *  service role, which this helper uses. */
export async function getAlpacaCredsForStrategy(strategyId: string): Promise<BrokerCredsResult<AlpacaCreds>> {
  const admin = adminClient();
  const { data: rows, error } = await admin
    .from("user_broker_keys")
    .select("key_label, vault_secret_id")
    .is("user_id", null)
    .eq("strategy_id", strategyId)
    .eq("broker", "alpaca");
  if (error) throw new Error(`alpaca_strategy_creds_fetch_failed: ${error.message}`);
  const strategyOwner = (label: string): SecretOwner => ({ userId: null, strategyId, broker: "alpaca", label });

  const idByLabel = new Map<string, string>();
  for (const r of (rows ?? []) as { key_label: string; vault_secret_id: string }[]) {
    idByLabel.set(r.key_label, r.vault_secret_id);
  }

  const missing: string[] = [];
  if (!idByLabel.has("api_key")) missing.push("api_key");
  if (!idByLabel.has("api_secret")) missing.push("api_secret");
  if (missing.length > 0) return { ok: false, missing };

  const baseUrlId = idByLabel.get("base_url");
  const [apiKey, apiSecret, baseUrl] = await Promise.all([
    vaultRead(admin, idByLabel.get("api_key")!, strategyOwner("api_key")),
    vaultRead(admin, idByLabel.get("api_secret")!, strategyOwner("api_secret")),
    baseUrlId ? vaultRead(admin, baseUrlId, strategyOwner("base_url")) : Promise.resolve<string | null>(null),
  ]);

  const decryptMissing: string[] = [];
  if (!apiKey) decryptMissing.push("api_key");
  if (!apiSecret) decryptMissing.push("api_secret");
  if (decryptMissing.length > 0) return { ok: false, missing: decryptMissing };

  return {
    ok: true,
    creds: {
      apiKey: apiKey as string,
      apiSecret: apiSecret as string,
      baseUrl: baseUrl ?? ALPACA_DEFAULT_BASE_URL,
    },
  };
}

/** Fetches decrypted TradeZero credentials. All three fields are required. */
export async function getTradeZeroCredsForUser(userId: string): Promise<BrokerCredsResult<TradeZeroCreds>> {
  const admin = adminClient();
  const { data: rows, error } = await admin
    .from("user_broker_keys")
    .select("key_label, vault_secret_id")
    .eq("user_id", userId)
    .eq("broker", "tradezero");
  if (error) throw new Error(`tradezero_creds_fetch_failed: ${error.message}`);

  const idByLabel = new Map<string, string>();
  for (const r of (rows ?? []) as { key_label: string; vault_secret_id: string }[]) {
    idByLabel.set(r.key_label, r.vault_secret_id);
  }

  const missing: string[] = [];
  if (!idByLabel.has("proxy_url")) missing.push("proxy_url");
  if (!idByLabel.has("proxy_api_key")) missing.push("proxy_api_key");
  if (!idByLabel.has("account_id")) missing.push("account_id");
  if (missing.length > 0) return { ok: false, missing };

  const [proxyUrl, proxyApiKey, accountId] = await Promise.all([
    vaultRead(admin, idByLabel.get("proxy_url")!, personOwner(userId, "tradezero", "proxy_url")),
    vaultRead(admin, idByLabel.get("proxy_api_key")!, personOwner(userId, "tradezero", "proxy_api_key")),
    vaultRead(admin, idByLabel.get("account_id")!, personOwner(userId, "tradezero", "account_id")),
  ]);

  const decryptMissing: string[] = [];
  if (!proxyUrl) decryptMissing.push("proxy_url");
  if (!proxyApiKey) decryptMissing.push("proxy_api_key");
  if (!accountId) decryptMissing.push("account_id");
  if (decryptMissing.length > 0) return { ok: false, missing: decryptMissing };

  return {
    ok: true,
    creds: {
      proxyUrl: proxyUrl as string,
      proxyApiKey: proxyApiKey as string,
      accountId: accountId as string,
    },
  };
}

/** Server-side decryption entry point for Step 6's broker API routes.
 *  Returns null if the user hasn't stored that key. */
export async function readUserBrokerSecret(userId: string, broker: Broker, label: string): Promise<string | null> {
  const admin = adminClient();
  const { data: row, error } = await admin
    .from("user_broker_keys")
    .select("vault_secret_id")
    .eq("user_id", userId)
    .eq("broker", broker)
    .eq("key_label", label)
    .maybeSingle();
  if (error) throw new Error(`read_lookup_failed: ${error.message}`);
  if (!row?.vault_secret_id) return null;
  return vaultRead(admin, row.vault_secret_id, personOwner(userId, broker, label));
}
