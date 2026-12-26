import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The order switch's table and its history as production has them (their migrations and the
// table-level grants from the access snapshot), then 20270204120100_app_settings_no_member_writes.sql.
// In-memory database: no network.

const SETTINGS = "supabase/migrations/20260412_app_settings.sql";
const AUDIT = "supabase/migrations/20260415_audit_logs.sql";
const MIGRATION = "supabase/migrations/20270204120100_app_settings_no_member_writes.sql";
const ROLLBACK = "supabase/rollbacks/20270204120100_app_settings_no_member_writes.down.sql";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";

let db: PGlite;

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

async function asService<T>(sql: string, args: unknown[] = []): Promise<T[]> {
  await db.exec("set role service_role");
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
  }
}

const enabled = async () => (await db.query<{ v: boolean }>("select order_submission_enabled v from public.app_settings where id = 1")).rows[0].v;
const FLIP = "update public.app_settings set order_submission_enabled = $1 where id = 1 returning id";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select current_user::text $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
  `);
  await db.exec(readFileSync(SETTINGS, "utf8"));
  const audit = readFileSync(AUDIT, "utf8");
  const start = audit.indexOf("create table if not exists app_settings_history");
  const end = audit.indexOf("-- ── order submission audit");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  await db.exec(audit.slice(start, end));
  await db.exec(`
    grant all on public.app_settings, public.app_settings_history to anon, authenticated, service_role;
    grant usage on all sequences in schema public to anon, authenticated, service_role;
  `);
  await db.query("insert into auth.users (id, email) values ($1, 'member@example.test'), ($2, 'admin@example.test')", [MEMBER, ADMIN]);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("order switch: no member writes in the database", () => {
  it("starts from the old state: no policy lets a session write, but the write privileges are still granted", async () => {
    expect(await asMember(MEMBER, FLIP, [false])).toEqual([]);
    expect(await enabled()).toBe(true);
    const grants = await db.query<{ n: number }>("select count(*)::int n from information_schema.role_table_grants where table_name = 'app_settings' and grantee in ('anon','authenticated') and privilege_type in ('INSERT','UPDATE','DELETE')");
    expect(grants.rows[0].n).toBe(6);
  });

  it("applies cleanly, twice", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const grants = await db.query<{ n: number }>("select count(*)::int n from information_schema.role_table_grants where table_name in ('app_settings','app_settings_history') and grantee in ('anon','authenticated') and privilege_type in ('INSERT','UPDATE','DELETE','TRUNCATE')");
    expect(grants.rows[0].n).toBe(0);
  });

  it("no signed-in session, member or admin, can change the switch or its history", async () => {
    for (const who of [MEMBER, ADMIN]) {
      await expect(asMember(who, FLIP, [false])).rejects.toThrow(/permission denied/);
      await expect(asMember(who, "delete from public.app_settings")).rejects.toThrow(/permission denied/);
      await expect(asMember(who, "insert into public.app_settings_history (field, source) values ('order_submission_enabled', 'ui')")).rejects.toThrow(/permission denied/);
    }
    // Even with a policy added by mistake, the missing privilege still stops the write.
    await db.exec(`create policy "test: open" on public.app_settings for update using (true) with check (true)`);
    await expect(asMember(MEMBER, FLIP, [false])).rejects.toThrow(/permission denied/);
    await db.exec(`drop policy "test: open" on public.app_settings`);
    expect(await enabled()).toBe(true);
  });

  it("members still read the switch and the server still changes it and records it", async () => {
    expect(await asMember(MEMBER, "select order_submission_enabled v from public.app_settings")).toEqual([{ v: true }]);
    expect(await asService(FLIP, [false])).toHaveLength(1);
    await asService("insert into public.app_settings_history (field, source, old_value, new_value) values ('order_submission_enabled', 'ui', 'true', 'false')");
    expect(await asMember(MEMBER, "select order_submission_enabled v from public.app_settings")).toEqual([{ v: false }]);
    expect(await asService(FLIP, [true])).toHaveLength(1);
  });

  it("the rollback puts the grants back", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    expect(await asMember(MEMBER, FLIP, [false])).toEqual([]);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await expect(asMember(MEMBER, FLIP, [false])).rejects.toThrow(/permission denied/);
  });
});
