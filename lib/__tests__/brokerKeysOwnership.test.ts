import { beforeEach, describe, expect, it, vi } from "vitest";

// lib/brokerKeys.ts: every read, overwrite and delete of a saved value goes through the
// owner-checked database functions with the owner the row was looked up for, and a broker address
// is checked before it is saved. The database side of the rule is in brokerKeySecretOwnership.test.ts.
const mock = vi.hoisted(() => ({ rpc: vi.fn(), rows: [] as Record<string, unknown>[], inserted: [] as unknown[], deleted: 0 }));
vi.mock("@supabase/supabase-js", () => ({
  createClient: () => ({
    rpc: mock.rpc,
    from: () => {
      const filters: Record<string, unknown> = {};
      const matching = () => mock.rows.filter((r) => Object.entries(filters).every(([k, v]) => r[k] === v));
      const query = {
        select: () => query,
        eq: (col: string, value: unknown) => ((filters[col] = value), query),
        is: (col: string, value: unknown) => ((filters[col] = value), query),
        maybeSingle: async () => ({ data: matching()[0] ?? null, error: null }),
        update: () => query,
        delete: () => ((mock.deleted += 1), query),
        insert: async (row: unknown) => (mock.inserted.push(row), { error: null }),
        then: (resolve: (v: unknown) => void) => resolve({ data: matching(), error: null }),
      };
      return query;
    },
  }),
}));

import { deleteUserBrokerKey, getAlpacaCredsForStrategy, getAlpacaCredsForUser, getTradeZeroCredsForUser, getUserBrokerKeys, setUserBrokerKey } from "@/lib/brokerKeys";

const USER = "00000000-0000-4000-8000-000000000001";
const row = (broker: string, key_label: string, vault_secret_id: string, owner: Record<string, unknown> = { user_id: USER, strategy_id: null }) => ({ ...owner, broker, key_label, vault_secret_id, created_at: "2026-01-01", updated_at: "2026-01-02" });
const NOT_OWNED = { data: null, error: { message: "broker_key_secret_not_owned" } };

beforeEach(() => {
  vi.clearAllMocks();
  mock.rows = [];
  mock.inserted = [];
  mock.deleted = 0;
  process.env.NEXT_PUBLIC_SUPABASE_URL = "https://db.example.test";
  process.env.SUPABASE_SERVICE_ROLE_KEY = "test-service-key";
  mock.rpc.mockImplementation(async (_fn: string, args: { p_id: string }) => ({ data: `value-of-${args.p_id}`, error: null }));
});

describe("reading saved values", () => {
  it("asks the database for each value as its owner, never by id alone", async () => {
    mock.rows = [row("alpaca", "api_key", "s1"), row("alpaca", "api_secret", "s2"), row("alpaca", "base_url", "s3"), row("tradezero", "proxy_url", "s4"), row("tradezero", "proxy_api_key", "s5"), row("tradezero", "account_id", "s6")];
    const view = await getUserBrokerKeys(USER);
    expect(view.alpaca).toMatchObject({ configured: true, base_url: "value-of-s3" });
    expect(view.tradezero).toMatchObject({ configured: true, proxy_url: "value-of-s4", account_id: "value-of-s6" });
    expect((await getAlpacaCredsForUser(USER)).ok).toBe(true);
    expect(await getTradeZeroCredsForUser(USER)).toEqual({ ok: true, creds: { proxyUrl: "value-of-s4", proxyApiKey: "value-of-s5", accountId: "value-of-s6" } });
    for (const [fn, args] of mock.rpc.mock.calls) {
      expect(fn).toBe("app_broker_key_read_secret");
      const saved = mock.rows.find((r) => r.vault_secret_id === args.p_id)!;
      expect(args).toEqual({ p_id: saved.vault_secret_id, p_user: USER, p_strategy: null, p_broker: saved.broker, p_label: saved.key_label });
    }
  });

  it("treats a row that points at someone else's secret as not saved", async () => {
    mock.rows = [row("alpaca", "api_key", "s1"), row("alpaca", "api_secret", "s2"), row("alpaca", "base_url", "theirs"), row("tradezero", "proxy_url", "theirs-2"), row("tradezero", "proxy_api_key", "s5"), row("tradezero", "account_id", "s6")];
    mock.rpc.mockImplementation(async (_fn: string, args: { p_id: string }) => (args.p_id.startsWith("theirs") ? NOT_OWNED : { data: `value-of-${args.p_id}`, error: null }));
    const view = await getUserBrokerKeys(USER);
    expect(view.alpaca.base_url).toBeNull();
    expect(view.tradezero).toMatchObject({ configured: false, proxy_url: null });
    expect(await getTradeZeroCredsForUser(USER)).toEqual({ ok: false, missing: ["proxy_url"] });
    expect(JSON.stringify(view)).not.toContain("theirs");
  });

  it("reads a strategy's values as that strategy", async () => {
    mock.rows = [row("alpaca", "api_key", "st1", { user_id: null, strategy_id: "long-short" }), row("alpaca", "api_secret", "st2", { user_id: null, strategy_id: "long-short" })];
    expect(await getAlpacaCredsForStrategy("long-short")).toEqual({ ok: true, creds: { apiKey: "value-of-st1", apiSecret: "value-of-st2", baseUrl: "https://paper-api.alpaca.markets/v2" } });
    expect(mock.rpc).toHaveBeenCalledWith("app_broker_key_read_secret", { p_id: "st1", p_user: null, p_strategy: "long-short", p_broker: "alpaca", p_label: "api_key" });
  });
});

describe("saving and removing", () => {
  it("overwrites an existing value only through the owner-checked function", async () => {
    mock.rows = [row("alpaca", "api_key", "s1")];
    mock.rpc.mockResolvedValue({ data: null, error: null });
    await setUserBrokerKey(USER, "alpaca", "api_key", "new");
    expect(mock.rpc.mock.calls).toEqual([["app_broker_key_update_secret", { p_id: "s1", p_value: "new", p_user: USER, p_broker: "alpaca", p_label: "api_key" }]]);
    mock.rpc.mockResolvedValue(NOT_OWNED);
    await expect(setUserBrokerKey(USER, "alpaca", "api_key", "new")).rejects.toThrow(/broker_key_secret_not_owned/);
  });

  it("creates a new secret under the owner's name", async () => {
    mock.rpc.mockResolvedValue({ data: "new-id", error: null });
    await setUserBrokerKey(USER, "tradezero", "account_id", "A1");
    expect(mock.rpc.mock.calls).toEqual([["app_vault_create_secret", { p_value: "A1", p_name: `${USER}_tradezero_account_id` }]]);
    expect(mock.inserted).toEqual([{ user_id: USER, broker: "tradezero", vault_secret_id: "new-id", key_label: "account_id" }]);
  });

  it("refuses a broker address that is not the broker's before anything is stored", async () => {
    await expect(setUserBrokerKey(USER, "alpaca", "base_url", "https://example.test/v2")).rejects.toThrow(/invalid_broker_url/);
    await expect(setUserBrokerKey(USER, "tradezero", "proxy_url", "http://127.0.0.1:9000")).rejects.toThrow(/invalid_broker_url/);
    expect(mock.rpc).not.toHaveBeenCalled();
    expect(mock.inserted).toEqual([]);
  });

  it("removes each value through the owner-checked delete, then the rows", async () => {
    mock.rows = [row("alpaca", "api_key", "s1"), row("alpaca", "base_url", "theirs")];
    mock.rpc.mockImplementation(async (_fn: string, args: { p_id: string }) => ({ data: args.p_id !== "theirs", error: null }));
    await deleteUserBrokerKey(USER, "alpaca");
    expect(mock.rpc.mock.calls).toEqual([
      ["app_broker_key_delete_secret", { p_id: "s1", p_user: USER, p_broker: "alpaca", p_label: "api_key" }],
      ["app_broker_key_delete_secret", { p_id: "theirs", p_user: USER, p_broker: "alpaca", p_label: "base_url" }],
    ]);
    expect(mock.deleted).toBe(1);
  });
});
