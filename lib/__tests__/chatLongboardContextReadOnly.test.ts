import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The chat sign-in check (chat_longboard_request_context) as production has it, taken from the
// migration that last defined it, then 20270206120000_chat_longboard_context_read_only.sql on top.
// In-memory database: no network, made-up rows. The tables are the columns the function reads.

const LAST_DEFINITION = "supabase/migrations/20261109100000_members_stripe.sql";
const MIGRATION = "supabase/migrations/20270206120000_chat_longboard_context_read_only.sql";
const ROLLBACK = "supabase/rollbacks/20270206120000_chat_longboard_context_read_only.down.sql";

const id = (n: number) => `00000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
const MEMBER = id(1); // has a chat account, a Boardroom tag and an entitlement
const NEW_MEMBER = id(2); // signed in, profile, no chat account yet
const BANNED = id(3);
const DELETED = id(4);
const BOT = id(5);
const NO_PROFILE = id(6);
const EXPIRED = id(7);
const session = (user: string) => user.replace("4000", "4999");

let db: PGlite;

/** The function exactly as a file defines it: from its CREATE to the end of its body. */
function definitionIn(file: string): string {
  const sql = readFileSync(file, "utf8");
  const start = sql.indexOf("CREATE OR REPLACE FUNCTION public.chat_longboard_request_context(");
  const endMark = "end $function$;";
  const end = sql.indexOf(endMark, start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end + endMark.length);
}

const ask = async (user: string, sess = session(user)) =>
  (await db.query<{ value: unknown }>("select public.chat_longboard_request_context($1,$2) value", [user, sess])).rows[0].value;

/** The same question inside a read-only transaction, the way a read-only database answers it. */
async function askReadOnly(user: string): Promise<{ value?: unknown; error?: string }> {
  await db.exec("begin transaction read only");
  try {
    return { value: await ask(user) };
  } catch (e) {
    return { error: (e as Error).message };
  } finally {
    await db.exec("rollback");
  }
}

const accounts = async () =>
  (await db.query<{ id: string; longboard_user_id: string | null }>("select id, longboard_user_id from public.chat_accounts order by id")).rows;

const shape = async () =>
  (
    await db.query<{ prosecdef: boolean; provolatile: string; proconfig: string[]; args: string; service: boolean; anon: boolean; authenticated: boolean }>(`
      select p.prosecdef, p.provolatile, p.proconfig, pg_get_function_arguments(p.oid) args,
        has_function_privilege('service_role', p.oid, 'execute') service,
        has_function_privilege('anon', p.oid, 'execute') anon,
        has_function_privilege('authenticated', p.oid, 'execute') authenticated
      from pg_proc p where p.proname = 'chat_longboard_request_context'`)
  ).rows;

const EVERYONE = [MEMBER, BANNED, DELETED, BOT, NO_PROFILE, EXPIRED];
const answers = async () => {
  const out: Record<string, unknown> = {};
  for (const user of EVERYONE) out[user] = await ask(user);
  out["wrong session"] = await ask(MEMBER, session(NEW_MEMBER));
  return out;
};
let before: Record<string, unknown>;
let beforeNewMember: unknown;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, deleted_at timestamptz, banned_until timestamptz);
    create table auth.sessions (id uuid primary key, user_id uuid not null references auth.users(id), not_after timestamptz);
    create table public.profiles (id uuid primary key, email text, role text not null default 'user');
    create table public.user_tags (user_id uuid, tag text);
    create table public.chat_accounts (
      id uuid primary key default gen_random_uuid(),
      longboard_user_id uuid unique references auth.users(id) on delete cascade,
      created_at timestamptz not null default now()
    );
    create table public.chat_bot_accounts (account_id uuid primary key);
    create table public.entitlements (account uuid, key text);
    create function public.begin_chat_shortscout_renewal(p_account uuid, p_session_hash text default null) returns jsonb
      language sql stable set search_path = '' as $$ select jsonb_build_object('mode','absent') $$;
    create function public.member_account_entitlements(p_account uuid) returns text[]
      language sql stable set search_path = '' as $$
        select coalesce(array_agg(e.key order by e.key), '{}'::text[]) from public.entitlements e
        where e.account = p_account and exists(select 1 from public.chat_accounts a where a.id = p_account) $$;
  `);
  for (const user of [...EVERYONE, NEW_MEMBER]) {
    await db.query("insert into auth.users (id, deleted_at, banned_until) values ($1, $2, $3)", [
      user,
      user === DELETED ? "2026-01-01" : null,
      user === BANNED ? "2999-01-01" : null,
    ]);
    await db.query("insert into auth.sessions (id, user_id, not_after) values ($1, $2, $3)", [
      session(user),
      user,
      user === EXPIRED ? "2026-01-01" : null,
    ]);
    if (user !== NO_PROFILE)
      await db.query("insert into public.profiles (id, email, role) values ($1, $2, $3)", [user, `${user.slice(-2)}@example.test`, user === MEMBER ? "admin" : "user"]);
  }
  await db.query("insert into public.chat_accounts (id, longboard_user_id) values ($1, $1), ($2, $2)", [MEMBER, BOT]);
  await db.query("insert into public.chat_bot_accounts (account_id) values ($1)", [BOT]);
  await db.query("insert into public.user_tags (user_id, tag) values ($1, 'boardroom-cohort-2')", [MEMBER]);
  await db.query("insert into public.entitlements (account, key) values ($1, 'club'), ($2, 'club')", [MEMBER, NEW_MEMBER]);
  // The function as it is in production today, with the grants its own migrations gave it.
  await db.exec(definitionIn(LAST_DEFINITION));
  await db.exec(`
    revoke all on function public.chat_longboard_request_context(uuid,uuid) from public, anon, authenticated;
    grant execute on function public.chat_longboard_request_context(uuid,uuid) to service_role;
  `);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("chat sign-in check: a read-only database no longer locks members out", () => {
  it("starts from the old state: every call writes, so a read-only database refuses a member who already has a row", async () => {
    before = await answers();
    expect(before[MEMBER]).toMatchObject({ mode: "ok", boardroom: true, member: ["club"], user: { id: MEMBER, role: "admin" } });
    const locked = await askReadOnly(MEMBER);
    expect(locked.value).toBeUndefined();
    expect(locked.error).toMatch(/read-only transaction/);
    // A first visit under the old definition, to compare with the new one; then undone.
    beforeNewMember = await ask(NEW_MEMBER);
    expect(await accounts()).toContainEqual({ id: NEW_MEMBER, longboard_user_id: NEW_MEMBER });
    await db.query("delete from public.chat_accounts where id = $1", [NEW_MEMBER]);
  });

  it("applies cleanly, twice, and keeps security definer, the empty search path, the arguments and the grants", async () => {
    const was = await shape();
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    expect(await shape()).toEqual(was);
    expect(was).toEqual([
      { prosecdef: true, provolatile: "v", proconfig: ['search_path=""'], args: "p_user uuid, p_session uuid", service: true, anon: false, authenticated: false },
    ]);
    expect(sql).toMatch(/set local lock_timeout = '5s'/);
  });

  it("gives every caller the same answer as before", async () => {
    expect(await answers()).toEqual(before);
    expect(before[BANNED]).toEqual({ mode: "unauthenticated" });
    expect(before[DELETED]).toEqual({ mode: "unauthenticated" });
    expect(before[EXPIRED]).toEqual({ mode: "unauthenticated" });
    expect(before[BOT]).toEqual({ mode: "unauthenticated" });
    expect(before["wrong session"]).toEqual({ mode: "unauthenticated" });
    expect(before[NO_PROFILE]).toEqual({ mode: "no_profile" });
  });

  it("answers a member who already has a row while the database is read-only", async () => {
    const answer = await askReadOnly(MEMBER);
    expect(answer.error).toBeUndefined();
    expect(answer.value).toEqual(before[MEMBER]);
    // Refusals are still refusals in read-only mode: nothing is opened up.
    for (const user of [BANNED, DELETED, EXPIRED, BOT]) expect((await askReadOnly(user)).value).toEqual({ mode: "unauthenticated" });
    expect((await askReadOnly(NO_PROFILE)).value).toEqual({ mode: "no_profile" });
  });

  it("makes the same row for a new member, once, and never touches an existing one", async () => {
    const rowsBefore = await accounts();
    expect(rowsBefore.some((row) => row.id === NEW_MEMBER)).toBe(false);
    expect(await ask(NEW_MEMBER)).toEqual(beforeNewMember);
    expect(beforeNewMember).toMatchObject({ mode: "ok", member: ["club"], user: { id: NEW_MEMBER, role: "user" } });
    const rowsAfter = await accounts();
    expect(rowsAfter).toEqual([...rowsBefore, { id: NEW_MEMBER, longboard_user_id: NEW_MEMBER }].sort((a, b) => a.id.localeCompare(b.id)));
    const stamp = async () => (await db.query<{ xmin: string; created_at: Date }>("select xmin::text, created_at from public.chat_accounts order by id")).rows;
    const stamped = await stamp();
    expect(await ask(NEW_MEMBER)).toEqual(beforeNewMember);
    expect(await ask(MEMBER)).toEqual(before[MEMBER]);
    expect(await stamp()).toEqual(stamped);
    // From the second visit on, the new member is read-only safe too.
    expect((await askReadOnly(NEW_MEMBER)).value).toEqual(beforeNewMember);
  });

  it("still needs a writable database for a member's very first visit, as before", async () => {
    await db.query("delete from public.chat_accounts where id = $1", [NEW_MEMBER]);
    expect((await askReadOnly(NEW_MEMBER)).error).toMatch(/read-only transaction/);
    expect((await accounts()).some((row) => row.id === NEW_MEMBER)).toBe(false);
  });

  it("stays safe when two first visits arrive together: the insert keeps its conflict rule", async () => {
    const body = definitionIn(MIGRATION);
    expect(body).toContain("if not exists(select 1 from public.chat_accounts a where a.id=p_user) then");
    expect(body).toContain("insert into public.chat_accounts(id,longboard_user_id) values(p_user,p_user) on conflict (id) do nothing;");
    // The other visit's row lands between this one's look and its insert: the insert does nothing.
    await db.exec(`
      create function public.other_visit_wins() returns trigger language plpgsql as $t$
      begin
        if not exists(select 1 from public.chat_accounts where id = new.id) then
          insert into public.chat_accounts(id, longboard_user_id, created_at) values (new.id, new.longboard_user_id, '2020-01-01');
        end if;
        return new;
      end $t$;
      create trigger other_visit_wins before insert on public.chat_accounts for each row when (pg_trigger_depth() = 0) execute function public.other_visit_wins();
    `);
    expect(await ask(NEW_MEMBER)).toEqual(beforeNewMember);
    const rows = (await db.query<{ created_at: Date }>("select created_at from public.chat_accounts where id = $1", [NEW_MEMBER])).rows;
    expect(rows).toHaveLength(1);
    expect(rows[0].created_at.getUTCFullYear()).toBe(2020);
    await db.exec("drop trigger other_visit_wins on public.chat_accounts; drop function public.other_visit_wins();");
  });

  it("the rollback is the definition production has today, and puts it back", async () => {
    expect(definitionIn(ROLLBACK)).toBe(definitionIn(LAST_DEFINITION));
    const was = await shape();
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    expect(await shape()).toEqual(was);
    expect(await answers()).toEqual(before);
    expect((await askReadOnly(MEMBER)).error).toMatch(/read-only transaction/);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    expect((await askReadOnly(MEMBER)).value).toEqual(before[MEMBER]);
  });
});
