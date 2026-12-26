import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The profiles table as production has it (the first migration's table, helper, triggers and
// policies, with the table-level grants), then 20270202120000_profiles_email_guard.sql on top.
// Runs in an in-memory database: no network, synthetic rows only.

const FOUNDATION = "supabase/migrations/20260413_phase2a_multitenant.sql";
const MIGRATION = "supabase/migrations/20270202120000_profiles_email_guard.sql";
const ROLLBACK = "supabase/rollbacks/20270202120000_profiles_email_guard.down.sql";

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
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("profiles email guard", () => {
  it("starts from the old behaviour: the guard looked at role only", async () => {
    expect(await emailOf(MEMBER)).toBe("member@example.test");
    await asMember(MEMBER, SET_EMAIL, [MEMBER, "changed@example.test"]);
    expect(await emailOf(MEMBER)).toBe("changed@example.test");
    await db.query(SET_EMAIL, [MEMBER, "member@example.test"]);
    await expect(asMember(MEMBER, "update public.profiles set role = 'admin' where id = $1", [MEMBER])).rejects.toThrow(/only admins can change role/);
  });

  it("applies cleanly, twice", async () => {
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

  it("a member cannot change the email on their own row", async () => {
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, "other@example.test"])).rejects.toThrow(/only admins can change email/);
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, "Member@Example.test"])).rejects.toThrow(/only admins can change email/);
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, " member@example.test"])).rejects.toThrow(/only admins can change email/);
    await expect(asMember(MEMBER, "update public.profiles set email = $2, updated_at = now() where id = $1", [MEMBER, "x@example.test"])).rejects.toThrow(/only admins can change email/);
    expect(await emailOf(MEMBER)).toBe("member@example.test");
  });

  it("a member still cannot touch another member's row", async () => {
    expect(await asMember(MEMBER, SET_EMAIL, [OTHER, "member@example.test"])).toEqual([]);
    expect(await emailOf(OTHER)).toBe("other@example.test");
  });

  it("a member can still update a harmless column, and send the same email back", async () => {
    const stamp = "2031-01-02T03:04:05.000Z";
    const rows = await asMember<{ updated_at: Date }>(MEMBER, "update public.profiles set updated_at = $2 where id = $1 returning updated_at", [MEMBER, stamp]);
    expect(new Date(rows[0].updated_at).toISOString()).toBe(stamp);
    const same = await asMember(MEMBER, "update public.profiles set email = $2, updated_at = now() where id = $1 returning id", [MEMBER, "member@example.test"]);
    expect(same).toHaveLength(1);
    expect(await asMember<{ email: string }>(MEMBER, "select email from public.profiles")).toEqual([{ email: "member@example.test" }]);
  });

  it("the role guard still works", async () => {
    await expect(asMember(MEMBER, "update public.profiles set role = 'admin' where id = $1", [MEMBER])).rejects.toThrow(/only admins can change role/);
    await expect(asMember(MEMBER, "update public.profiles set role = 'admin', email = 'x@example.test' where id = $1", [MEMBER])).rejects.toThrow(/only admins can change/);
    expect(await roleOf(MEMBER)).toBe("user");
  });

  it("an admin can still change a member's email and role", async () => {
    expect(await asMember(ADMIN, SET_EMAIL, [OTHER, "other-new@example.test"])).toHaveLength(1);
    expect(await emailOf(OTHER)).toBe("other-new@example.test");
    await asMember(ADMIN, "update public.profiles set role = 'admin' where id = $1", [OTHER]);
    expect(await roleOf(OTHER)).toBe("admin");
    await asMember(ADMIN, "update public.profiles set role = 'user' where id = $1", [OTHER]);
    expect(await asMember(ADMIN, SET_EMAIL, [ADMIN, "admin-new@example.test"])).toHaveLength(1);
    expect(await emailOf(ADMIN)).toBe("admin-new@example.test");
  });

  it("the server paths still work: service role, new sign-in accounts, upserts", async () => {
    expect(await asService(SET_EMAIL, [MEMBER, "member-moved@example.test"])).toHaveLength(1);
    expect(await emailOf(MEMBER)).toBe("member-moved@example.test");
    await asService("update public.profiles set role = 'admin', updated_at = now() where id = $1", [MEMBER]);
    await asService("update public.profiles set role = 'user' where id = $1", [MEMBER]);
    // The bot and seed scripts' shape: insert, or update the email on a row that is already there.
    await asService("insert into public.profiles (id, email) values ($1, $2) on conflict (id) do update set email = excluded.email", [MEMBER, "member@example.test"]);
    expect(await emailOf(MEMBER)).toBe("member@example.test");
    // A new sign-in account still gets its profile.
    const fresh = "00000000-0000-4000-8000-000000000004";
    await asService("insert into auth.users (id, email) values ($1, 'fresh@example.test')", [fresh]);
    expect(await emailOf(fresh)).toBe("fresh@example.test");
    // SQL run by hand (no sign-in at all).
    await db.query(SET_EMAIL, [fresh, "fresh-2@example.test"]);
    expect(await emailOf(fresh)).toBe("fresh-2@example.test");
  });

  it("the rollback puts the role-only guard back", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    expect(await guardBody()).not.toMatch(/change email/);
    await expect(asMember(MEMBER, "update public.profiles set role = 'admin' where id = $1", [MEMBER])).rejects.toThrow(/only admins can change role/);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await expect(asMember(MEMBER, SET_EMAIL, [MEMBER, "other@example.test"])).rejects.toThrow(/only admins can change email/);
  });
});
