import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// user_broker_keys as production has it (the first migration's table and policies, the strategies
// change, the app_vault_* functions and the table-level grants), then
// 20270204120000_broker_key_secret_ownership.sql on top. The Vault is a plain stand-in with the
// same names. Runs in an in-memory database: no network, synthetic rows only.

const FOUNDATION = "supabase/migrations/20260413_phase2a_multitenant.sql";
const STRATEGIES = "supabase/migrations/20260420_user_broker_keys_strategies.sql";
const VAULT_RPCS = "supabase/migrations/20260413_phase2a_vault_rpcs.sql";
const MIGRATION = "supabase/migrations/20270204120000_broker_key_secret_ownership.sql";
const ROLLBACK = "supabase/rollbacks/20270204120000_broker_key_secret_ownership.down.sql";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const VICTIM = "00000000-0000-4000-8000-000000000002";
const ADMIN = "00000000-0000-4000-8000-000000000003";

let db: PGlite;

function slice(file: string, from: string, to: string): string {
  const sql = readFileSync(file, "utf8");
  const start = sql.indexOf(from);
  const end = sql.indexOf(to);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end);
}

/** Run one statement the way the database API runs it for a signed-in member. */
async function asMember<T>(userId: string, sql: string, args: unknown[] = []): Promise<T[]> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId]);
  await db.exec("set role authenticated");
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}

/** Run one statement the way the server does: service role, no member sign-in. */
async function asService<T>(sql: string, args: unknown[] = []): Promise<T[]> {
  await db.exec("set role service_role");
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
  }
}

const personName = (user: string, broker: string, label: string) => `${user}_${broker}_${label}`;

/** What the server does to save a person's value: make the secret, then the row. */
async function saveFor(user: string, broker: string, label: string, value: string): Promise<string> {
  const [{ id }] = await asService<{ id: string }>("select public.app_vault_create_secret($1, $2) id", [value, personName(user, broker, label)]);
  await asService("insert into public.user_broker_keys (user_id, broker, key_label, vault_secret_id) values ($1, $2, $3, $4)", [user, broker, label, id]);
  return id;
}

const secretValue = async (id: string) => (await db.query<{ secret: string }>("select secret from vault.secrets where id = $1", [id])).rows[0]?.secret ?? null;
const INSERT_ROW = "insert into public.user_broker_keys (user_id, broker, key_label, vault_secret_id) values ($1, $2, $3, $4) returning id";

let victimProxyUrl: string;
let victimApiKey: string;
let memberBaseUrl: string;
let strategySecret: string;
let legacyStrategySecret: string;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create schema vault;
    create table vault.secrets (id uuid primary key default gen_random_uuid(), name text, secret text not null);
    create unique index secrets_name_idx on vault.secrets (name) where name is not null;
    create view vault.decrypted_secrets as select id, name, secret as decrypted_secret from vault.secrets;
    create function vault.create_secret(new_secret text, new_name text default null) returns uuid language sql as $$ insert into vault.secrets (name, secret) values (new_name, new_secret) returning id $$;
    create function vault.update_secret(secret_id uuid, new_secret text default null, new_name text default null) returns void language sql as $$ update vault.secrets set secret = coalesce(new_secret, secret), name = coalesce(new_name, name) where id = secret_id $$;
    create table public.strategies (id text primary key);
    insert into public.strategies values ('long-short');
    grant usage on schema public, auth to anon, authenticated, service_role;
  `);
  // is_admin and the profiles table it reads, then the broker keys table and its four policies.
  await db.exec(slice(FOUNDATION, "create table if not exists profiles", "create or replace function handle_new_user"));
  await db.exec(slice(FOUNDATION, "create table if not exists user_broker_keys", "-- ── invites"));
  await db.exec(readFileSync(STRATEGIES, "utf8"));
  await db.exec(readFileSync(VAULT_RPCS, "utf8"));
  // Production's table-level grants (the access snapshot: every privilege for both).
  await db.exec(`
    grant all on public.user_broker_keys to anon, authenticated, service_role;
    grant select on public.profiles to authenticated;
  `);
  await db.query("insert into auth.users (id, email) values ($1, 'member@example.test'), ($2, 'victim@example.test'), ($3, 'admin@example.test')", [MEMBER, VICTIM, ADMIN]);
  await db.query("insert into public.profiles (id, email, role) values ($1, 'member@example.test', 'user'), ($2, 'victim@example.test', 'user'), ($3, 'admin@example.test', 'admin')", [MEMBER, VICTIM, ADMIN]);

  // Rows that exist before the change, saved the way the app saves them.
  victimProxyUrl = await saveFor(VICTIM, "tradezero", "proxy_url", "https://victim.example.test/proxy");
  victimApiKey = await saveFor(VICTIM, "alpaca", "api_key", "VICTIM-KEY");
  memberBaseUrl = await saveFor(MEMBER, "alpaca", "base_url", "https://paper-api.alpaca.markets/v2");
  // Strategy rows are made by hand: one named the documented way, one with an older free-form name.
  strategySecret = (await db.query<{ id: string }>("select vault.create_secret('STRAT-KEY', 'strategy:long-short:alpaca:api_key') id")).rows[0].id;
  legacyStrategySecret = (await db.query<{ id: string }>("select vault.create_secret('STRAT-SECRET', 'paper portfolio secret') id")).rows[0].id;
  await db.query("insert into public.user_broker_keys (strategy_id, broker, key_label, vault_secret_id) values ('long-short', 'alpaca', 'api_key', $1), ('long-short', 'alpaca', 'api_secret', $2)", [strategySecret, legacyStrategySecret]);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("broker key secret ownership", () => {
  it("starts from the old behaviour: a row could point at anyone's secret and an admin could list every row", async () => {
    const seen = await asMember<{ vault_secret_id: string }>(ADMIN, "select vault_secret_id from public.user_broker_keys where user_id = $1", [VICTIM]);
    expect(seen.map((r) => r.vault_secret_id).sort()).toEqual([victimProxyUrl, victimApiKey].sort());
    const rows = await asMember<{ id: string }>(ADMIN, INSERT_ROW, [ADMIN, "alpaca", "base_url", victimApiKey]);
    expect(rows).toHaveLength(1);
    // The server's plain read by id then hands the value over.
    expect(await asService("select public.app_vault_read_secret($1) v", [victimApiKey])).toEqual([{ v: "VICTIM-KEY" }]);
    await db.query("delete from public.user_broker_keys where id = $1", [rows[0].id]);
  });

  it("applies cleanly, twice, and leaves every existing row and secret as it was", async () => {
    const before = (await db.query("select id, user_id, strategy_id, broker, key_label, vault_secret_id, updated_at from public.user_broker_keys order by id")).rows;
    const secrets = (await db.query("select id, name, secret from vault.secrets order by id")).rows;
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    expect((await db.query("select id, user_id, strategy_id, broker, key_label, vault_secret_id, updated_at from public.user_broker_keys order by id")).rows).toEqual(before);
    expect((await db.query("select id, name, secret from vault.secrets order by id")).rows).toEqual(secrets);
    const policies = await db.query<{ policyname: string }>("select policyname from pg_policies where tablename = 'user_broker_keys' order by 1");
    expect(policies.rows.map((r) => r.policyname)).toEqual(["broker_keys: read own"]);
  });

  it("every existing row passes the ownership rule (the pre-check from the pull request finds nothing)", async () => {
    const bad = await db.query("select k.id from public.user_broker_keys k where not public.broker_key_secret_owned(k.vault_secret_id, k.user_id, k.strategy_id, k.broker, k.key_label)");
    expect(bad.rows).toEqual([]);
  });

  it("a member or admin session can no longer write rows, and an admin no longer sees other people's", async () => {
    for (const who of [MEMBER, ADMIN]) {
      await expect(asMember(who, INSERT_ROW, [who, "tradezero", "proxy_url", victimProxyUrl])).rejects.toThrow(/permission denied/);
      await expect(asMember(who, "update public.user_broker_keys set vault_secret_id = $1 where user_id = $2", [victimApiKey, who])).rejects.toThrow(/permission denied/);
      await expect(asMember(who, "delete from public.user_broker_keys where user_id = $1", [VICTIM])).rejects.toThrow(/permission denied/);
    }
    expect(await asMember(ADMIN, "select id from public.user_broker_keys")).toEqual([]);
    const own = await asMember<{ key_label: string }>(MEMBER, "select key_label from public.user_broker_keys");
    expect(own).toEqual([{ key_label: "base_url" }]);
  });

  it("even the server cannot make a row point at a secret created for someone else", async () => {
    await expect(asService(INSERT_ROW, [MEMBER, "tradezero", "proxy_url", victimProxyUrl])).rejects.toThrow(/broker_key_secret_not_owned/);
    await expect(asService(INSERT_ROW, [MEMBER, "alpaca", "api_key", victimApiKey])).rejects.toThrow(/broker_key_secret_not_owned/);
    // Repointing an existing row, or handing a row to another person, is refused the same way.
    await expect(asService("update public.user_broker_keys set vault_secret_id = $1 where user_id = $2 and key_label = 'base_url'", [victimApiKey, MEMBER])).rejects.toThrow(/broker_key_secret_not_owned/);
    await expect(asService("update public.user_broker_keys set user_id = $1 where user_id = $2 and key_label = 'api_key'", [MEMBER, VICTIM])).rejects.toThrow(/broker_key_secret_not_owned/);
    // A secret that does not exist, a person's secret under a strategy, a strategy's under a person.
    await expect(asService(INSERT_ROW, [MEMBER, "alpaca", "api_key", "00000000-0000-4000-8000-0000000000ff"])).rejects.toThrow(/broker_key_secret_not_owned/);
    await expect(asService("insert into public.user_broker_keys (strategy_id, broker, key_label, vault_secret_id) values ('long-short', 'alpaca', 'base_url', $1)", [victimProxyUrl])).rejects.toThrow(/broker_key_secret_not_owned/);
    await expect(asService(INSERT_ROW, [MEMBER, "alpaca", "api_secret", legacyStrategySecret])).rejects.toThrow(/broker_key_secret_not_owned/);
    // Two rows cannot share one secret.
    await expect(db.query("insert into public.user_broker_keys (strategy_id, broker, key_label, vault_secret_id) values ('long-short', 'alpaca', 'base_url', $1)", [strategySecret])).rejects.toThrow(/broker_key_secret_in_use/);
  });

  it("the owner-checked read, overwrite and delete refuse a secret that is not the caller's", async () => {
    const READ = "select public.app_broker_key_read_secret($1, $2, $3, $4, $5) v";
    // No row of the member's points at the victim's secret.
    await expect(asService(READ, [victimProxyUrl, MEMBER, null, "tradezero", "proxy_url"])).rejects.toThrow(/broker_key_secret_not_owned/);
    // A bad row left over from before the change (made with the trigger off) is still refused.
    await db.exec("alter table public.user_broker_keys disable trigger user_broker_keys_secret_guard");
    const [{ id: badRow }] = (await db.query<{ id: string }>(INSERT_ROW, [MEMBER, "tradezero", "proxy_url", victimProxyUrl])).rows;
    await db.exec("alter table public.user_broker_keys enable trigger user_broker_keys_secret_guard");
    await expect(asService(READ, [victimProxyUrl, MEMBER, null, "tradezero", "proxy_url"])).rejects.toThrow(/broker_key_secret_not_owned/);
    await expect(asService("select public.app_broker_key_update_secret($1, $2, $3, $4, $5)", [victimProxyUrl, "https://elsewhere.example.test", MEMBER, "tradezero", "proxy_url"])).rejects.toThrow(/broker_key_secret_not_owned/);
    expect(await asService("select public.app_broker_key_delete_secret($1, $2, $3, $4) v", [victimProxyUrl, MEMBER, "tradezero", "proxy_url"])).toEqual([{ v: false }]);
    expect(await secretValue(victimProxyUrl)).toBe("https://victim.example.test/proxy");
    // The bad row itself can be removed; the victim's secret and row stay.
    await asService("delete from public.user_broker_keys where id = $1", [badRow]);
    expect(await asService(READ, [victimProxyUrl, VICTIM, null, "tradezero", "proxy_url"])).toEqual([{ v: "https://victim.example.test/proxy" }]);
    // Signed-in sessions cannot call any of these.
    await expect(asMember(ADMIN, READ, [victimProxyUrl, VICTIM, null, "tradezero", "proxy_url"])).rejects.toThrow(/permission denied/);
    await expect(asMember(ADMIN, "select public.broker_key_secret_owned($1, $2, null, 'tradezero', 'proxy_url')", [victimProxyUrl, VICTIM])).rejects.toThrow(/permission denied/);
  });

  it("a person can still save, read back, overwrite and remove their own values", async () => {
    const READ = "select public.app_broker_key_read_secret($1, $2, null, $3, $4) v";
    // Rows saved before the change still read.
    expect(await asService(READ, [memberBaseUrl, MEMBER, "alpaca", "base_url"])).toEqual([{ v: "https://paper-api.alpaca.markets/v2" }]);
    expect(await asService(READ, [victimApiKey, VICTIM, "alpaca", "api_key"])).toEqual([{ v: "VICTIM-KEY" }]);
    // A new value.
    const fresh = await saveFor(MEMBER, "alpaca", "api_key", "MEMBER-KEY");
    expect(await asService(READ, [fresh, MEMBER, "alpaca", "api_key"])).toEqual([{ v: "MEMBER-KEY" }]);
    // Overwrite, with the row's "updated_at" touch the app makes.
    await asService("select public.app_broker_key_update_secret($1, $2, $3, $4, $5)", [fresh, "MEMBER-KEY-2", MEMBER, "alpaca", "api_key"]);
    await asService("update public.user_broker_keys set updated_at = now() where user_id = $1 and broker = 'alpaca' and key_label = 'api_key'", [MEMBER]);
    expect(await secretValue(fresh)).toBe("MEMBER-KEY-2");
    // Remove: the secret first, then the row, as the app does.
    expect(await asService("select public.app_broker_key_delete_secret($1, $2, $3, $4) v", [fresh, MEMBER, "alpaca", "api_key"])).toEqual([{ v: true }]);
    expect(await secretValue(fresh)).toBeNull();
    await asService("delete from public.user_broker_keys where user_id = $1 and broker = 'alpaca' and key_label = 'api_key'", [MEMBER]);
    // A row whose secret is already gone reads as "not saved" and can be cleaned up.
    const gone = await saveFor(MEMBER, "tradezero", "account_id", "ABC123");
    await db.query("delete from vault.secrets where id = $1", [gone]);
    expect(await asService(READ, [gone, MEMBER, "tradezero", "account_id"])).toEqual([{ v: null }]);
    expect(await asService("select public.app_broker_key_delete_secret($1, $2, $3, $4) v", [gone, MEMBER, "tradezero", "account_id"])).toEqual([{ v: true }]);
    await asService("delete from public.user_broker_keys where user_id = $1 and broker = 'tradezero'", [MEMBER]);
  });

  it("strategy rows keep working: existing ones read, whatever their secret was named, and new ones can be seeded", async () => {
    const READ = "select public.app_broker_key_read_secret($1, null, $2, 'alpaca', $3) v";
    expect(await asService(READ, [strategySecret, "long-short", "api_key"])).toEqual([{ v: "STRAT-KEY" }]);
    expect(await asService(READ, [legacyStrategySecret, "long-short", "api_secret"])).toEqual([{ v: "STRAT-SECRET" }]);
    const seeded = (await db.query<{ id: string }>("select vault.create_secret('https://paper-api.alpaca.markets/v2', 'strategy:long-short:alpaca:base_url') id")).rows[0].id;
    await db.query("insert into public.user_broker_keys (strategy_id, broker, key_label, vault_secret_id) values ('long-short', 'alpaca', 'base_url', $1)", [seeded]);
    expect(await asService(READ, [seeded, "long-short", "base_url"])).toEqual([{ v: "https://paper-api.alpaca.markets/v2" }]);
    // A strategy's secret is not readable as a person's.
    await expect(asService("select public.app_broker_key_read_secret($1, $2, null, 'alpaca', 'api_key')", [strategySecret, MEMBER])).rejects.toThrow(/broker_key_secret_not_owned/);
    expect(await asMember(MEMBER, "select id from public.user_broker_keys where strategy_id is not null")).toEqual([]);
  });

  it("the rollback restores the four policies and removes the guard", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    const policies = await db.query<{ policyname: string }>("select policyname from pg_policies where tablename = 'user_broker_keys' order by 1");
    expect(policies.rows.map((r) => r.policyname)).toEqual(["broker_keys: read own or admin", "broker_keys: user deletes own", "broker_keys: user inserts own", "broker_keys: user updates own"]);
    expect((await db.query("select 1 from pg_trigger where tgname = 'user_broker_keys_secret_guard'")).rows).toEqual([]);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await expect(asService(INSERT_ROW, [MEMBER, "tradezero", "proxy_url", victimProxyUrl])).rejects.toThrow(/broker_key_secret_not_owned/);
  });
});
