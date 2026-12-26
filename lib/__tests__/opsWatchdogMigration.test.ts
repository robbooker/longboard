import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// 20270206130000_ops_watchdog.sql on an in-memory database: the Stripe events table as its own
// migration makes it, then the watchdog's two tables and its index. No network, made-up rows.

const MEMBERS = "supabase/migrations/20261109100000_members_stripe.sql";
const MIGRATION = "supabase/migrations/20270206130000_ops_watchdog.sql";
const ROLLBACK = "supabase/rollbacks/20270206130000_ops_watchdog.down.sql";
const TABLES = ["ops_watchdog_alerts", "ops_cron_runs"];

let db: PGlite;

/** The member_stripe_events table, cut from its migration. */
function stripeEventsSql(): string {
  const sql = readFileSync(MEMBERS, "utf8");
  const start = sql.indexOf("create table public.member_stripe_events(");
  const end = sql.indexOf(");", start);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  return sql.slice(start, end + 2);
}

async function as<T>(role: "anon" | "authenticated" | "service_role", sql: string, args: unknown[] = []): Promise<T[]> {
  await db.exec(`set role ${role}`);
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
  }
}
const tableExists = async (name: string) => (await db.query<{ t: string | null }>("select to_regclass($1)::text t", [`public.${name}`])).rows[0].t !== null;
const indexExists = async () => (await db.query("select 1 from pg_indexes where schemaname='public' and indexname='member_stripe_events_processed_idx'")).rows.length === 1;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
  `);
  await db.exec(stripeEventsSql());
  await db.exec("alter table public.member_stripe_events enable row level security; grant select,insert,update,delete on public.member_stripe_events to service_role;");
  await db.exec(readFileSync(MIGRATION, "utf8"));
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("20270206130000_ops_watchdog.sql", () => {
  it("makes the two tables with RLS on and no policies", async () => {
    const rows = (await db.query<{ relname: string; relrowsecurity: boolean }>("select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relname = any($1) order by relname", [TABLES])).rows;
    expect(rows).toEqual([{ relname: "ops_cron_runs", relrowsecurity: true }, { relname: "ops_watchdog_alerts", relrowsecurity: true }]);
    expect((await db.query("select 1 from pg_policies where schemaname='public' and tablename = any($1)", [TABLES])).rows).toEqual([]);
    expect(await indexExists()).toBe(true);
  });

  it("gives members and visitors nothing: no read, no write", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      for (const table of TABLES) {
        await expect(as(role, `select * from public.${table}`), `${role} read ${table}`).rejects.toThrow(/permission denied/);
        await expect(as(role, `delete from public.${table}`), `${role} delete ${table}`).rejects.toThrow(/permission denied/);
      }
      await expect(as(role, "insert into public.ops_watchdog_alerts(signal) values('gainers-quiet')")).rejects.toThrow(/permission denied/);
      await expect(as(role, "insert into public.ops_cron_runs(job,last_run_at,last_status) values('chat-summary',now(),'ok')")).rejects.toThrow(/permission denied/);
      await expect(as(role, "update public.ops_watchdog_alerts set status='ok'")).rejects.toThrow(/permission denied/);
    }
    const grants = (await db.query<{ grantee: string }>("select distinct grantee from information_schema.role_table_grants where table_schema='public' and table_name = any($1) and grantee in ('anon','authenticated','PUBLIC')", [TABLES])).rows;
    expect(grants).toEqual([]);
  });

  it("lets the service role keep the watchdog's state the way the app writes it", async () => {
    await as("service_role", "insert into public.ops_watchdog_alerts(signal,status,since,last_posted_at,posts,detail) values('gainers-quiet','bad',now(),now(),1,'{\"episode\":\"x\"}'), ('cron:ai-insights','bad',now(),now(),1,'{}'), ('stripe-unmatched','ok',now(),now(),1,'{\"cursor\":\"2026-12-23T16:42:05.000Z\"}')");
    // The app's upsert: the same signal again updates its row.
    await as("service_role", "insert into public.ops_watchdog_alerts(signal,status,posts) values('gainers-quiet','ok',0) on conflict(signal) do update set status=excluded.status, posts=excluded.posts");
    expect(await as("service_role", "select signal,status,posts from public.ops_watchdog_alerts order by signal")).toEqual([
      { signal: "cron:ai-insights", status: "bad", posts: 1 },
      { signal: "gainers-quiet", status: "ok", posts: 0 },
      { signal: "stripe-unmatched", status: "ok", posts: 1 },
    ]);
    await expect(as("service_role", "insert into public.ops_watchdog_alerts(signal,status) values('x','broken')")).rejects.toThrow(/check constraint/);
    await expect(as("service_role", "insert into public.ops_watchdog_alerts(signal) values('Not A Signal')")).rejects.toThrow(/check constraint/);
  });

  it("keeps one run record per job; a failed run leaves the last good time alone", async () => {
    await as("service_role", "insert into public.ops_cron_runs(job,last_run_at,last_status,last_ok_at) values('chat-summary','2026-12-23T04:45:00Z','ok','2026-12-23T04:45:00Z') on conflict(job) do update set last_run_at=excluded.last_run_at,last_status=excluded.last_status,last_ok_at=excluded.last_ok_at");
    await as("service_role", "insert into public.ops_cron_runs(job,last_run_at,last_status) values('chat-summary','2026-12-24T04:45:00Z','failed') on conflict(job) do update set last_run_at=excluded.last_run_at,last_status=excluded.last_status");
    const rows = await as<{ job: string; last_status: string; ok: string }>("service_role", "select job,last_status,to_char(last_ok_at at time zone 'UTC','YYYY-MM-DD') ok from public.ops_cron_runs");
    expect(rows).toEqual([{ job: "chat-summary", last_status: "failed", ok: "2026-12-23" }]);
    await expect(as("service_role", "insert into public.ops_cron_runs(job,last_run_at,last_status) values('x',now(),'maybe')")).rejects.toThrow(/check constraint/);
  });

  it("lists recent Stripe events as the watchdog asks for them", async () => {
    await as("service_role", "insert into public.member_stripe_events(event_id,type,livemode,processed_at,outcome) values('evt_a','checkout.session.completed',true,now(),'unmapped_product'),('evt_b','checkout.session.completed',true,now()-interval '5 days','unmapped_product'),('evt_c','checkout.session.completed',true,null,null)");
    const rows = await as<{ event_id: string }>("service_role", "select event_id from public.member_stripe_events where livemode and processed_at > now()-interval '2 days' and (outcome='no_email' or outcome like 'unmapped_product%' or outcome like 'unknown_product%') order by processed_at");
    expect(rows).toEqual([{ event_id: "evt_a" }]);
  });

  it("rolls back cleanly and can be applied again", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    for (const table of TABLES) expect(await tableExists(table), table).toBe(false);
    expect(await indexExists()).toBe(false);
    expect(await tableExists("member_stripe_events")).toBe(true);
    expect((await db.query<{ n: number }>("select count(*)::int n from public.member_stripe_events")).rows[0].n).toBe(3);
    await db.exec(readFileSync(ROLLBACK, "utf8")); // a second rollback is harmless
    await db.exec(readFileSync(MIGRATION, "utf8"));
    for (const table of TABLES) expect(await tableExists(table), table).toBe(true);
    expect(await indexExists()).toBe(true);
  });
});
