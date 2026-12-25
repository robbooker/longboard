import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The profiles table as production has it (the first migration's table, helper, triggers and
// policies, with the table-level grants) and the two tables that name the owner, then
// 20270204120200_profiles_owner_guard.sql on top. In-memory database: no network, synthetic rows.

const FOUNDATION = "supabase/migrations/20260413_phase2a_multitenant.sql";
const MIGRATION = "supabase/migrations/20270204120200_profiles_owner_guard.sql";
const ROLLBACK = "supabase/rollbacks/20270204120200_profiles_owner_guard.down.sql";

const OWNER = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";
const MEMBER = "00000000-0000-4000-8000-000000000003";
const PARTICIPANT = "00000000-0000-4000-8000-000000000004";

let db: PGlite;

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

const profile = async (id: string) => (await db.query<{ role: string; email: string }>("select role, email from public.profiles where id = $1", [id])).rows[0];
const SET_ROLE = "update public.profiles set role = $2 where id = $1 returning id";
const REFUSED = /only the owner can change the owner account/;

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
  // The owner marker, shaped as 20260916171034_private_chat_features.sql and the chat accounts
  // table have it: server only, one owner at most.
  await db.exec(`
    create table public.chat_accounts (id uuid primary key, longboard_user_id uuid);
    create table public.chat_feature_members (account_id uuid primary key references public.chat_accounts(id), role text not null check (role in ('owner','participant')));
    create unique index chat_feature_one_owner on public.chat_feature_members(role) where role = 'owner';
    alter table public.chat_accounts enable row level security;
    alter table public.chat_feature_members enable row level security;
    revoke all on public.chat_accounts, public.chat_feature_members from public, anon, authenticated;
    grant all on public.chat_accounts, public.chat_feature_members to service_role;
    grant select, update, delete on public.profiles to authenticated;
    grant all on public.profiles to service_role;
    grant select, insert, delete on auth.users to service_role;
  `);
  await db.query("insert into auth.users (id, email) values ($1, 'owner@example.test'), ($2, 'admin@example.test'), ($3, 'member@example.test'), ($4, 'participant@example.test')", [OWNER, ADMIN, MEMBER, PARTICIPANT]);
  await db.query("update public.profiles set role = 'admin' where id in ($1, $2, $3)", [OWNER, ADMIN, PARTICIPANT]);
  await db.query("insert into public.chat_accounts (id, longboard_user_id) values ($1, $1), ($2, $2), ($3, $3), ($4, $4)", [OWNER, ADMIN, MEMBER, PARTICIPANT]);
  await db.query("insert into public.chat_feature_members (account_id, role) values ($1, 'owner'), ($2, 'participant')", [OWNER, PARTICIPANT]);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("profiles owner guard", () => {
  it("starts from the old behaviour: another admin could make the owner an ordinary member", async () => {
    expect(await asMember(ADMIN, SET_ROLE, [OWNER, "user"])).toHaveLength(1);
    expect((await profile(OWNER)).role).toBe("user");
    await db.query(SET_ROLE, [OWNER, "admin"]);
  });

  it("applies cleanly, twice, beside the existing role guard", async () => {
    const guardBefore = (await db.query<{ d: string }>("select pg_get_functiondef('public.prevent_role_self_escalation()'::regprocedure) d")).rows[0].d;
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const triggers = await db.query<{ tgname: string }>("select tgname from pg_trigger where tgrelid = 'public.profiles'::regclass and not tgisinternal order by 1");
    expect(triggers.rows.map((r) => r.tgname)).toEqual(["profiles_prevent_role_escalation", "profiles_protect_owner"]);
    expect((await db.query<{ d: string }>("select pg_get_functiondef('public.prevent_role_self_escalation()'::regprocedure) d")).rows[0].d).toBe(guardBefore);
  });

  it("another admin's session cannot change the owner's role or email, or delete the owner's profile", async () => {
    for (const who of [ADMIN, PARTICIPANT]) {
      await expect(asMember(who, SET_ROLE, [OWNER, "user"])).rejects.toThrow(REFUSED);
      await expect(asMember(who, "update public.profiles set email = 'taken@example.test' where id = $1", [OWNER])).rejects.toThrow(REFUSED);
      await expect(asMember(who, "update public.profiles set role = 'user', updated_at = now() where role = 'admin' and id <> $1", [who])).rejects.toThrow(REFUSED);
    }
    // No policy lets a session delete a profile today; with one, the guard still refuses.
    await db.exec(`create policy "test: admin deletes any" on public.profiles for delete using (public.is_admin(auth.uid()))`);
    await expect(asMember(ADMIN, "delete from public.profiles where id = $1", [OWNER])).rejects.toThrow(REFUSED);
    await db.exec(`drop policy "test: admin deletes any" on public.profiles`);
    expect(await profile(OWNER)).toEqual({ role: "admin", email: "owner@example.test" });
  });

  it("an admin can still change every other member, and harmless columns of the owner's row", async () => {
    expect(await asMember(ADMIN, SET_ROLE, [MEMBER, "admin"])).toHaveLength(1);
    expect(await asMember(ADMIN, SET_ROLE, [MEMBER, "user"])).toHaveLength(1);
    expect(await asMember(ADMIN, SET_ROLE, [PARTICIPANT, "user"])).toHaveLength(1);
    await db.query(SET_ROLE, [PARTICIPANT, "admin"]);
    expect(await asMember(ADMIN, "update public.profiles set email = 'member-2@example.test' where id = $1 returning id", [MEMBER])).toHaveLength(1);
    expect(await asMember(ADMIN, "update public.profiles set updated_at = now(), role = role where id = $1 returning id", [OWNER])).toHaveLength(1);
    // A member is still stopped by the existing rules, as before.
    expect(await asMember(MEMBER, SET_ROLE, [OWNER, "user"])).toEqual([]);
    await expect(asMember(MEMBER, SET_ROLE, [MEMBER, "admin"])).rejects.toThrow(/only admins can change role/);
  });

  it("the owner's own session and the server are not stopped", async () => {
    expect(await asMember(OWNER, "update public.profiles set email = 'owner-new@example.test' where id = $1 returning id", [OWNER])).toHaveLength(1);
    expect(await asMember(OWNER, SET_ROLE, [OWNER, "user"])).toHaveLength(1);
    // Back again by the server (service role), then by SQL run by hand.
    expect(await asService(SET_ROLE, [OWNER, "admin"])).toHaveLength(1);
    await db.query("update public.profiles set email = 'owner@example.test' where id = $1", [OWNER]);
    expect(await profile(OWNER)).toEqual({ role: "admin", email: "owner@example.test" });
    // Deleting any other account from the server still removes its profile.
    const gone = "00000000-0000-4000-8000-000000000009";
    await asService("insert into auth.users (id, email) values ($1, 'gone@example.test')", [gone]);
    await asService("delete from auth.users where id = $1", [gone]);
    expect(await profile(gone)).toBeUndefined();
  });

  it("with no owner named, nothing is refused", async () => {
    await db.query("delete from public.chat_feature_members where role = 'owner'");
    expect(await asMember(ADMIN, SET_ROLE, [OWNER, "user"])).toHaveLength(1);
    await db.query(SET_ROLE, [OWNER, "admin"]);
    await db.query("insert into public.chat_feature_members (account_id, role) values ($1, 'owner')", [OWNER]);
    await expect(asMember(ADMIN, SET_ROLE, [OWNER, "user"])).rejects.toThrow(REFUSED);
  });

  it("the rollback removes the guard and leaves the role guard", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    const triggers = await db.query<{ tgname: string }>("select tgname from pg_trigger where tgrelid = 'public.profiles'::regclass and not tgisinternal order by 1");
    expect(triggers.rows.map((r) => r.tgname)).toEqual(["profiles_prevent_role_escalation"]);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await expect(asMember(ADMIN, SET_ROLE, [OWNER, "user"])).rejects.toThrow(REFUSED);
  });
});
