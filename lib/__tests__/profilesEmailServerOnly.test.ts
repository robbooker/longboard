import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The profiles table as production has it (the first migration's table, helper, triggers and
// policies, with the table-level grants) with 20270202120000_profiles_email_guard.sql, then
// 20270207120000_profiles_email_server_only.sql on top. In-memory database: no network, synthetic rows.

const FOUNDATION = "supabase/migrations/20260413_phase2a_multitenant.sql";
const EARLIER = "supabase/migrations/20270202120000_profiles_email_guard.sql";
const OWNER_GUARD = "supabase/migrations/20270204120200_profiles_owner_guard.sql";
const MIGRATION = "supabase/migrations/20270207120000_profiles_email_server_only.sql";
const ROLLBACK = "supabase/rollbacks/20270207120000_profiles_email_server_only.down.sql";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const OTHER = "00000000-0000-4000-8000-000000000002";
const ADMIN = "00000000-0000-4000-8000-000000000003";

let db: PGlite;

/** The profiles part of the first migration: from the table to just before the broker keys. */
function foundationSql(): string {
  const sql = readFileSync(FOUNDATION, "utf8");
  const start = sql.indexOf("create table if not exists profiles");
  const end = sql.indexOf("create table if not exists user_broker_keys");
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

async function emailOf(id: string): Promise<string> {
  return (await db.query<{ email: string }>("select email from public.profiles where id = $1", [id])).rows[0].email;
}

async function roleOf(id: string): Promise<string> {
  return (await db.query<{ role: string }>("select role from public.profiles where id = $1", [id])).rows[0].role;
}

async function guardBody(): Promise<string> {
  return (await db.query<{ d: string }>("select pg_get_functiondef('public.prevent_role_self_escalation()'::regprocedure) d")).rows[0].d;
}

const SET_EMAIL = "update public.profiles set email = $2 where id = $1 returning id";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
  `);
  await db.exec(foundationSql());
  // Production's table-level grants: members read and update, the server does everything.
  await db.exec(`
    grant select, update on public.profiles to authenticated;
    grant all on public.profiles to service_role;
    grant select, insert on auth.users to service_role;
  `);
  // New sign-in accounts get their profile from the handle_new_user trigger.
  await db.query("insert into auth.users (id, email) values ($1, 'member@example.test'), ($2, 'other@example.test'), ($3, 'admin@example.test')", [MEMBER, OTHER, ADMIN]);
  await db.query("update public.profiles set role = 'admin' where id = $1", [ADMIN]);
  await db.exec(readFileSync(EARLIER, "utf8"));
  await db.exec(readFileSync(OWNER_GUARD, "utf8"));
}, 60_000);

afterAll(async () => {
  await db?.close();
});

const MEMBER_REFUSED = /only admins can change email/;
const ADMIN_REFUSED = /profile email can only be changed by the server/;

describe("profiles email: server only", () => {
  it("starts from the earlier guard: a member is refused, an admin can change their own and anyone's", async () => {
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, "other@example.test"])).rejects.toThrow(MEMBER_REFUSED);
    expect(await asMember(ADMIN, SET_EMAIL, [ADMIN, "admin-moved@example.test"])).toHaveLength(1);
    expect(await asMember(ADMIN, SET_EMAIL, [OTHER, "other-moved@example.test"])).toHaveLength(1);
    await db.query(SET_EMAIL, [ADMIN, "admin@example.test"]);
    await db.query(SET_EMAIL, [OTHER, "other@example.test"]);
  });

  it("applies cleanly, twice, and leaves the one trigger in place", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    const before = await guardBody();
    await db.exec(sql);
    const after = await guardBody();
    expect(after).not.toBe(before);
    await db.exec(sql);
    expect(await guardBody()).toBe(after);
    const triggers = await db.query<{ n: number }>("select count(*)::int n from pg_trigger where tgrelid = 'public.profiles'::regclass and tgname = 'profiles_prevent_role_escalation'");
    expect(triggers.rows[0].n).toBe(1);
  });

  it("an admin can no longer change the email on their own row", async () => {
    await expect(asMember(ADMIN, SET_EMAIL, [ADMIN, "other@example.test"])).rejects.toThrow(ADMIN_REFUSED);
    await expect(asMember(ADMIN, SET_EMAIL, [ADMIN, "Admin@Example.test"])).rejects.toThrow(ADMIN_REFUSED);
    await expect(asMember(ADMIN, "update public.profiles set email = $2, updated_at = now() where id = $1", [ADMIN, "x@example.test"])).rejects.toThrow(ADMIN_REFUSED);
    expect(await emailOf(ADMIN)).toBe("admin@example.test");
  });

  it("an admin can no longer change the email on anyone else's row either", async () => {
    await expect(asMember(ADMIN, SET_EMAIL, [OTHER, "member@example.test"])).rejects.toThrow(ADMIN_REFUSED);
    await expect(asMember(ADMIN, SET_EMAIL, [MEMBER, "admin@example.test"])).rejects.toThrow(ADMIN_REFUSED);
    expect(await emailOf(OTHER)).toBe("other@example.test");
    expect(await emailOf(MEMBER)).toBe("member@example.test");
  });

  it("a member is refused exactly as before", async () => {
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, "other@example.test"])).rejects.toThrow(MEMBER_REFUSED);
    expect(await asMember(MEMBER, SET_EMAIL, [OTHER, "member@example.test"])).toEqual([]);
    expect(await emailOf(MEMBER)).toBe("member@example.test");
  });

  it("everything else an admin or a member does to a profile still works", async () => {
    await asMember(ADMIN, "update public.profiles set role = 'admin' where id = $1", [OTHER]);
    expect(await roleOf(OTHER)).toBe("admin");
    await asMember(ADMIN, "update public.profiles set role = 'user', updated_at = now() where id = $1", [OTHER]);
    expect(await roleOf(OTHER)).toBe("user");
    // Sending the same email back is not a change.
    expect(await asMember(ADMIN, "update public.profiles set email = $2, updated_at = now() where id = $1 returning id", [ADMIN, "admin@example.test"])).toHaveLength(1);
    expect(await asMember(ADMIN, "update public.profiles set email = $2, role = 'user' where id = $1 returning id", [OTHER, "other@example.test"])).toHaveLength(1);
    expect(await asMember(MEMBER, "update public.profiles set email = $2, updated_at = now() where id = $1 returning id", [MEMBER, "member@example.test"])).toHaveLength(1);
    await expect(asMember(MEMBER, "update public.profiles set role = 'admin' where id = $1", [MEMBER])).rejects.toThrow(/only admins can change role/);
    expect(await roleOf(MEMBER)).toBe("user");
  });

  it("the server paths still work: service role, new sign-in accounts, upserts, SQL by hand", async () => {
    expect(await asService(SET_EMAIL, [MEMBER, "member-moved@example.test"])).toHaveLength(1);
    expect(await asService(SET_EMAIL, [ADMIN, "admin-moved@example.test"])).toHaveLength(1);
    await asService("insert into public.profiles (id, email) values ($1, $2) on conflict (id) do update set email = excluded.email", [MEMBER, "member@example.test"]);
    expect(await emailOf(MEMBER)).toBe("member@example.test");
    const fresh = "00000000-0000-4000-8000-000000000004";
    await asService("insert into auth.users (id, email) values ($1, 'fresh@example.test')", [fresh]);
    expect(await emailOf(fresh)).toBe("fresh@example.test");
    await db.query(SET_EMAIL, [ADMIN, "admin@example.test"]);
    expect(await emailOf(ADMIN)).toBe("admin@example.test");
  });

  it("the rollback puts the earlier guard back", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    expect(await guardBody()).not.toMatch(/changed by the server/);
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, "other@example.test"])).rejects.toThrow(MEMBER_REFUSED);
    expect(await asMember(ADMIN, SET_EMAIL, [ADMIN, "admin-moved@example.test"])).toHaveLength(1);
    await db.query(SET_EMAIL, [ADMIN, "admin@example.test"]);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await expect(asMember(ADMIN, SET_EMAIL, [ADMIN, "other@example.test"])).rejects.toThrow(ADMIN_REFUSED);
  });
});
