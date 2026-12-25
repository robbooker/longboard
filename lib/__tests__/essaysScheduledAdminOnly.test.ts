import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The essays index and its search function as production has them (their two migrations, the
// is_admin helper from the first migration, the table-level grants), then
// 20270205120000_essays_scheduled_admin_only.sql on top. In-memory database: no network, made-up rows.

const FOUNDATION = "supabase/migrations/20260413_phase2a_multitenant.sql";
const ESSAYS = "supabase/migrations/20260420_essays.sql";
const SEARCH = "supabase/migrations/20260420_essays_search_rpc.sql";
const MIGRATION = "supabase/migrations/20270205120000_essays_scheduled_admin_only.sql";
const ROLLBACK = "supabase/rollbacks/20270205120000_essays_scheduled_admin_only.down.sql";

const MEMBER = "00000000-0000-4000-8000-000000000001";
const ADMIN = "00000000-0000-4000-8000-000000000002";

let db: PGlite;

function isAdminSql(): string {
  const sql = readFileSync(FOUNDATION, "utf8");
  const start = sql.indexOf("create or replace function is_admin(user_id uuid)");
  const endMark = "grant execute on function is_admin(uuid) to authenticated;";
  const end = sql.indexOf(endMark);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end + endMark.length);
}

async function asRole<T>(role: "authenticated" | "anon", userId: string | null, sql: string, args: unknown[] = []): Promise<T[]> {
  await db.query("select set_config('request.jwt.claim.sub', $1, false)", [userId ?? ""]);
  await db.exec(`set role ${role}`);
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
    await db.query("select set_config('request.jwt.claim.sub', '', false)");
  }
}
const asMember = <T>(userId: string, sql: string, args: unknown[] = []) => asRole<T>("authenticated", userId, sql, args);

async function asService<T>(sql: string, args: unknown[] = []): Promise<T[]> {
  await db.exec("set role service_role");
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
  }
}

const LIST = "select slug from public.essays order by issue";
const slugs = (rows: { slug: string }[]) => rows.map((r) => r.slug);
const SEARCH_ALL = "select slug from public.search_essays('pivot', true) order by issue";
const SEARCH_DEFAULT = "select slug from public.search_essays('pivot') order by issue";

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create schema auth;
    create table auth.users (id uuid primary key, email text);
    create function auth.uid() returns uuid language sql stable as $$ select nullif(current_setting('request.jwt.claim.sub', true), '')::uuid $$;
    create function auth.role() returns text language sql stable as $$ select current_user::text $$;
    grant usage on schema public, auth to anon, authenticated, service_role;
    create table public.profiles (id uuid primary key, email text, role text not null default 'user');
    alter table public.profiles enable row level security;
  `);
  await db.exec(isAdminSql());
  await db.exec(readFileSync(ESSAYS, "utf8"));
  await db.exec(readFileSync(SEARCH, "utf8"));
  await db.exec("grant all on public.essays to anon, authenticated, service_role;");
  await db.query("insert into public.profiles (id, email, role) values ($1, 'member@example.test', 'user'), ($2, 'admin@example.test', 'admin')", [MEMBER, ADMIN]);
  await db.exec(`
    insert into public.essays (slug, issue, title, body, publish_at) values
      ('out-no-date', 1, 'The pivot, part one', 'pivot body one', null),
      ('out-past', 2, 'The pivot, part two', 'pivot body two', now() - interval '1 day'),
      ('scheduled', 3, 'The pivot, part three', 'pivot body three, not out yet', now() + interval '7 days');
  `);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("essays: scheduled essays are for admins only until they are out", () => {
  it("starts from the old state: a member reads a scheduled essay, directly and through search", async () => {
    expect(slugs(await asMember(MEMBER, LIST))).toEqual(["out-no-date", "out-past", "scheduled"]);
    expect(slugs(await asMember(MEMBER, SEARCH_ALL))).toContain("scheduled");
  });

  it("applies cleanly, twice", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const policies = await db.query<{ policyname: string }>("select policyname from pg_policies where tablename = 'essays'");
    expect(policies.rows).toEqual([{ policyname: "authenticated read" }]);
  });

  it("a member reads published essays only, whatever they ask search for", async () => {
    expect(slugs(await asMember(MEMBER, LIST))).toEqual(["out-no-date", "out-past"]);
    expect(await asMember(MEMBER, "select body from public.essays where slug = 'scheduled'")).toEqual([]);
    expect(slugs(await asMember(MEMBER, SEARCH_ALL))).toEqual(["out-no-date", "out-past"]);
    expect(slugs(await asMember(MEMBER, SEARCH_DEFAULT))).toEqual(["out-no-date", "out-past"]);
  });

  it("an admin and the server still read everything", async () => {
    expect(slugs(await asMember(ADMIN, LIST))).toEqual(["out-no-date", "out-past", "scheduled"]);
    expect(slugs(await asMember(ADMIN, SEARCH_ALL))).toEqual(["out-no-date", "out-past", "scheduled"]);
    expect(slugs(await asMember(ADMIN, SEARCH_DEFAULT))).toEqual(["out-no-date", "out-past"]);
    expect(slugs(await asService(LIST))).toEqual(["out-no-date", "out-past", "scheduled"]);
    expect(slugs(await asService(SEARCH_ALL))).toEqual(["out-no-date", "out-past", "scheduled"]);
  });

  it("a signed-out session still reads nothing, and no session can write", async () => {
    expect(await asRole("anon", null, LIST)).toEqual([]);
    expect(await asMember(MEMBER, "update public.essays set publish_at = null where slug = 'scheduled' returning slug")).toEqual([]);
    expect(await asMember(ADMIN, "update public.essays set title = 'x' where slug = 'scheduled' returning slug")).toEqual([]);
  });

  it("a scheduled essay opens to members when its time comes", async () => {
    await asService("update public.essays set publish_at = now() - interval '1 minute' where slug = 'scheduled'");
    expect(slugs(await asMember(MEMBER, LIST))).toEqual(["out-no-date", "out-past", "scheduled"]);
    await asService("update public.essays set publish_at = now() + interval '7 days' where slug = 'scheduled'");
    expect(slugs(await asMember(MEMBER, LIST))).toEqual(["out-no-date", "out-past"]);
  });

  it("the rollback puts the old policy back", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    expect(slugs(await asMember(MEMBER, LIST))).toEqual(["out-no-date", "out-past", "scheduled"]);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    expect(slugs(await asMember(MEMBER, LIST))).toEqual(["out-no-date", "out-past"]);
  });
});
