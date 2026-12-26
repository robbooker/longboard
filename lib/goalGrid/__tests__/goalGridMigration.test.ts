import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { GOAL_GRID_MAX_BYTES, emptyGoalGrid, parseGoalGrid, setGoalGridCellText, type GoalGrid } from "@/lib/goalGrid/model";

// 20270210120100_chat_goal_grids.sql on an in-memory database: the two tables, who may touch them,
// the checks on a saved grid, the tips counter and the rollback. No network, made-up accounts.

const MIGRATION = "supabase/migrations/20270210120100_chat_goal_grids.sql";
const ROLLBACK = "supabase/rollbacks/20270210120100_chat_goal_grids.down.sql";
const TABLES = ["chat_goal_grid_tip_usage", "chat_goal_grids"];
const A = "11111111-1111-4111-8111-111111111111";
const B = "22222222-2222-4222-8222-222222222222";

let db: PGlite;

async function as<T>(role: "anon" | "authenticated" | "service_role", sql: string, args: unknown[] = []): Promise<T[]> {
  await db.exec(`set role ${role}`);
  try {
    return (await db.query<T>(sql, args)).rows;
  } finally {
    await db.exec("reset role");
  }
}
const save = (account: string, grid: unknown) => as("service_role", "insert into public.chat_goal_grids(account_id,grid) values($1,$2::jsonb) on conflict(account_id) do update set grid=excluded.grid, updated_at=now()", [account, JSON.stringify(grid)]);
const consume = async (account: string, perHour = 20, perDay = 60, total = 3000) => (await as<{ r: string }>("service_role", "select public.chat_goal_grid_tips_consume($1,$2,$3,$4) r", [account, perHour, perDay, total]))[0].r;
const tableExists = async (name: string) => (await db.query<{ t: string | null }>("select to_regclass($1)::text t", [`public.${name}`])).rows[0].t !== null;

beforeAll(async () => {
  db = new PGlite();
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    grant usage on schema public to anon, authenticated, service_role;
    create table public.chat_accounts(id uuid primary key);
    insert into public.chat_accounts(id) values('${A}'),('${B}');
  `);
  await db.exec(readFileSync(MIGRATION, "utf8"));
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("20270210120100_chat_goal_grids.sql", () => {
  it("makes the two tables with RLS on and no policies", async () => {
    const rows = (await db.query<{ relname: string; relrowsecurity: boolean }>("select relname, relrowsecurity from pg_class where relnamespace='public'::regnamespace and relname = any($1) order by relname", [TABLES])).rows;
    expect(rows).toEqual([{ relname: "chat_goal_grid_tip_usage", relrowsecurity: true }, { relname: "chat_goal_grids", relrowsecurity: true }]);
    expect((await db.query("select 1 from pg_policies where schemaname='public' and tablename = any($1)", [TABLES])).rows).toEqual([]);
  });

  it("gives members and visitors nothing: no read, no write, no counter", async () => {
    for (const role of ["anon", "authenticated"] as const) {
      for (const table of TABLES) {
        await expect(as(role, `select * from public.${table}`), `${role} read ${table}`).rejects.toThrow(/permission denied/);
        await expect(as(role, `delete from public.${table}`), `${role} delete ${table}`).rejects.toThrow(/permission denied/);
      }
      await expect(as(role, "insert into public.chat_goal_grids(account_id,grid) values($1,$2::jsonb)", [A, JSON.stringify(emptyGoalGrid())])).rejects.toThrow(/permission denied/);
      await expect(as(role, "update public.chat_goal_grids set grid=grid")).rejects.toThrow(/permission denied/);
      await expect(as(role, "select public.chat_goal_grid_tips_consume($1,20,60,3000)", [A])).rejects.toThrow(/permission denied/);
    }
    const grants = (await db.query<{ grantee: string }>("select distinct grantee from information_schema.role_table_grants where table_schema='public' and table_name = any($1) and grantee in ('anon','authenticated','PUBLIC')", [TABLES])).rows;
    expect(grants).toEqual([]);
    // The server reads and writes grids, cannot delete them, and reaches the usage log only through the counter.
    await expect(as("service_role", "delete from public.chat_goal_grids")).rejects.toThrow(/permission denied/);
    await expect(as("service_role", "select * from public.chat_goal_grid_tip_usage")).rejects.toThrow(/permission denied/);
  });

  it("keeps one grid per member: a second save replaces the first, and what comes back is still a grid", async () => {
    const first = setGoalGridCellText(emptyGoalGrid(), { kind: "goal" }, "Run a 10k");
    const second = setGoalGridCellText(first, { kind: "area", area: 0 }, "Sleep");
    await save(A, first);
    await save(A, second);
    await save(B, emptyGoalGrid());
    const rows = await as<{ account_id: string; grid: unknown }>("service_role", "select account_id, grid from public.chat_goal_grids order by account_id");
    expect(rows.map((row) => row.account_id)).toEqual([A, B]);
    // jsonb reorders the keys; the page's check rebuilds the grid in its own order.
    expect(parseGoalGrid(rows[0].grid)).toEqual(second);
    expect(parseGoalGrid(rows[1].grid)).toEqual(emptyGoalGrid());
  });

  it("refuses a row that is not the outline of a grid, or is too large, or belongs to no account", async () => {
    const grid = emptyGoalGrid();
    for (const bad of [[], "grid", { ...grid, v: 2 }, { v: 1, areas: grid.areas }, { ...grid, goal: 5 }, { ...grid, areas: grid.areas.slice(0, 7) }, { ...grid, areas: "none" }])
      await expect(save(A, bad), JSON.stringify(bad).slice(0, 60)).rejects.toThrow(/check constraint/);
    await expect(save(A, { ...grid, goal: "x".repeat(40_000) })).rejects.toThrow(/check constraint/);
    await expect(save("33333333-3333-4333-8333-333333333333", grid)).rejects.toThrow(/foreign key/);
    // The widest grid the page allows is well inside the database's cap.
    const wide = "\u20ac".repeat(80);
    const widest: GoalGrid = { v: 1, goal: wide, areas: Array.from({ length: 8 }, () => ({ name: wide, actions: Array.from({ length: 8 }, () => ({ t: wide, d: true })) })) };
    expect(GOAL_GRID_MAX_BYTES).toBeLessThan(32_768);
    await save(B, widest);
    const size = (await as<{ n: number }>("service_role", "select octet_length(grid::text) n from public.chat_goal_grids where account_id=$1", [B]))[0].n;
    expect(size).toBeLessThan(32_768);
  });

  it("counts tips per member: allowed up to the hourly limit, then 'hour'; another member is not affected", async () => {
    for (let i = 0; i < 3; i++) expect(await consume(A, 3, 60)).toBe("ok");
    expect(await consume(A, 3, 60)).toBe("hour");
    expect(await consume(A, 3, 60)).toBe("hour");
    expect(await consume(B, 3, 60)).toBe("ok");
    // A refused request is not recorded.
    expect((await db.query<{ n: number }>("select count(*)::int n from public.chat_goal_grid_tip_usage where account_id=$1", [A])).rows[0].n).toBe(3);
  });

  it("applies the daily limit to requests older than an hour, and forgets them after a day", async () => {
    await db.exec(`update public.chat_goal_grid_tip_usage set used_at = now() - interval '2 hours' where account_id='${A}'`);
    expect(await consume(A, 3, 4)).toBe("ok");
    expect(await consume(A, 3, 4)).toBe("day");
    await db.exec(`update public.chat_goal_grid_tip_usage set used_at = now() - interval '26 hours' where account_id='${A}'`);
    expect(await consume(A, 3, 4)).toBe("ok");
    // The old rows were cleared as it went.
    expect((await db.query<{ n: number }>("select count(*)::int n from public.chat_goal_grid_tip_usage where account_id=$1", [A])).rows[0].n).toBe(1);
  });

  it("refuses limits that make no sense", async () => {
    await expect(consume(A, 0, 60)).rejects.toThrow(/invalid_chat_goal_grid_tips_consume_args/);
    await expect(consume(A, 20, 60, 0)).rejects.toThrow(/invalid_chat_goal_grid_tips_consume_args/);
    await expect(as("service_role", "select public.chat_goal_grid_tips_consume(null,20,60,3000)")).rejects.toThrow(/invalid_chat_goal_grid_tips_consume_args/);
  });

  it("stops everyone at the daily ceiling for all members together, counts nothing past it, and opens again a day later", async () => {
    await db.exec("delete from public.chat_goal_grid_tip_usage");
    expect(await consume(A, 20, 60, 3)).toBe("ok");
    expect(await consume(B, 20, 60, 3)).toBe("ok");
    expect(await consume(A, 20, 60, 3)).toBe("ok");
    // Three used by two members: the fourth is refused for both, though neither is near their own limit.
    expect(await consume(B, 20, 60, 3)).toBe("total");
    expect(await consume(A, 20, 60, 3)).toBe("total");
    expect((await db.query<{ n: number }>("select count(*)::int n from public.chat_goal_grid_tip_usage")).rows[0].n).toBe(3);
    // A member's own limit is named first when both are reached.
    expect(await consume(A, 2, 60, 3)).toBe("hour");
    // Requests older than an hour still count toward the day's ceiling; older than a day they do not.
    await db.exec("update public.chat_goal_grid_tip_usage set used_at = now() - interval '5 hours'");
    expect(await consume(B, 20, 60, 3)).toBe("total");
    await db.exec("update public.chat_goal_grid_tip_usage set used_at = now() - interval '26 hours'");
    expect(await consume(B, 20, 60, 3)).toBe("ok");
  });

  it("removes a member's grid and tip count with their account", async () => {
    await db.exec(`delete from public.chat_accounts where id='${B}'`);
    expect((await db.query("select 1 from public.chat_goal_grids where account_id=$1", [B])).rows).toEqual([]);
    expect((await db.query("select 1 from public.chat_goal_grid_tip_usage where account_id=$1", [B])).rows).toEqual([]);
  });

  it("the rollback removes both tables and the counter, and the migration applies again after it", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    for (const table of TABLES) expect(await tableExists(table)).toBe(false);
    expect((await db.query("select 1 from pg_proc where proname='chat_goal_grid_tips_consume'")).rows).toEqual([]);
    expect(await tableExists("chat_accounts")).toBe(true);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    for (const table of TABLES) expect(await tableExists(table)).toBe(true);
  });
});
