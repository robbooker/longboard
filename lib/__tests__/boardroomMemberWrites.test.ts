import { readFileSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import { afterAll, beforeAll, describe, expect, it } from "vitest";

// The Boardroom tables as production has them (their two migrations, with the table-level grants),
// then 20270205120100_boardroom_member_writes.sql on top. In-memory database: no network, made-up rows.

const PHASE_4A = "supabase/migrations/20260426_phase4a_boardroom.sql";
const PHASE_4B = "supabase/migrations/20260427_phase4b_team_tasks_changelog.sql";
const MIGRATION = "supabase/migrations/20270205120100_boardroom_member_writes.sql";
const ROLLBACK = "supabase/rollbacks/20270205120100_boardroom_member_writes.down.sql";

const ANN = "00000000-0000-4000-8000-000000000001"; // cohort 1
const BEN = "00000000-0000-4000-8000-000000000002"; // cohort 1
const CAL = "00000000-0000-4000-8000-000000000003"; // cohort 2
const DEE = "00000000-0000-4000-8000-000000000004"; // a member with no Boardroom cohort

const REQ_1 = "10000000-0000-4000-8000-000000000001"; // cohort 1, published
const REQ_2 = "10000000-0000-4000-8000-000000000002"; // cohort 2, published
const REQ_DRAFT = "10000000-0000-4000-8000-000000000003"; // cohort 1, not published
const TASK = "20000000-0000-4000-8000-000000000001"; // cohort 1, created by Ann, assigned to Ben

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

const NEW_REQUEST = "insert into public.boardroom_feature_requests (cohort, title, submitted_by, is_published, upvote_count) values ($1, $2, $3, $4, $5)";
const VOTE = "insert into public.boardroom_feature_request_votes (request_id, user_id) values ($1, $2)";
const UNVOTE = "delete from public.boardroom_feature_request_votes where request_id = $1 and user_id = $2 returning request_id";
const votes = async (request: string) => (await db.query<{ n: number }>("select count(*)::int n from public.boardroom_feature_request_votes where request_id = $1", [request])).rows[0].n;
const task = async () => (await db.query<{ cohort: string; created_by: string; status: string; title: string; assignee_id: string | null }>("select cohort, created_by, status, title, assignee_id from public.boardroom_tasks where id = $1", [TASK])).rows[0];
const RLS = /row-level security/;
const PINNED = /a task keeps its cohort and its creator/;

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
  await db.query("insert into auth.users (id, email) values ($1, 'ann@example.test'), ($2, 'ben@example.test'), ($3, 'cal@example.test'), ($4, 'dee@example.test')", [ANN, BEN, CAL, DEE]);
  await db.exec(readFileSync(PHASE_4A, "utf8"));
  await db.exec(readFileSync(PHASE_4B, "utf8"));
  await db.exec(`
    grant all on all tables in schema public to anon, authenticated, service_role;
    grant usage on all sequences in schema public to anon, authenticated, service_role;
  `);
  await db.query("insert into public.user_tags (user_id, tag) values ($1, 'boardroom-cohort-1'), ($2, 'boardroom-cohort-1'), ($3, 'boardroom-cohort-2')", [ANN, BEN, CAL]);
  await db.query("insert into public.boardroom_feature_requests (id, cohort, title, submitted_by, is_published) values ($1, 'cohort-1', 'One', $4, true), ($2, 'cohort-2', 'Two', $5, true), ($3, 'cohort-1', 'Draft', $4, false)", [REQ_1, REQ_2, REQ_DRAFT, ANN, CAL]);
  await db.query("insert into public.boardroom_tasks (id, cohort, title, created_by, assignee_id) values ($1, 'cohort-1', 'Write the agenda', $2, $3)", [TASK, ANN, BEN]);
}, 60_000);

afterAll(async () => {
  await db?.close();
});

describe("Boardroom: what a member's own session can write", () => {
  it("starts from the old state: a pre-set vote count, a vote from outside the cohort and a rewritten task creator all go through", async () => {
    await asMember(ANN, NEW_REQUEST, ["cohort-1", "Old: padded", ANN, false, 500]);
    await asMember(DEE, VOTE, [REQ_1, DEE]);
    expect(await votes(REQ_1)).toBe(1);
    await asMember(BEN, "update public.boardroom_tasks set created_by = $2 where id = $1", [TASK, BEN]);
    expect(await task()).toMatchObject({ cohort: "cohort-1", created_by: BEN });
    // Moving a task to a cohort the member is not in was already refused (the row must stay readable to them).
    await expect(asMember(BEN, "update public.boardroom_tasks set cohort = 'cohort-2' where id = $1", [TASK])).rejects.toThrow(RLS);
    // Put the rows back as they were.
    await db.query("delete from public.boardroom_feature_requests where title = 'Old: padded'");
    await db.query("delete from public.boardroom_feature_request_votes");
    await db.query("update public.boardroom_tasks set cohort = 'cohort-1', created_by = $2 where id = $1", [TASK, ANN]);
  });

  it("applies cleanly, twice", async () => {
    const sql = readFileSync(MIGRATION, "utf8");
    await db.exec(sql);
    await db.exec(sql);
    const triggers = await db.query<{ n: number }>("select count(*)::int n from pg_trigger where tgname = 'boardroom_tasks_pin_fields'");
    expect(triggers.rows[0].n).toBe(1);
  });

  it("a new request must start with no votes; the page's own insert still works", async () => {
    await expect(asMember(ANN, NEW_REQUEST, ["cohort-1", "Padded", ANN, false, 500])).rejects.toThrow(RLS);
    await expect(asMember(ANN, NEW_REQUEST, ["cohort-1", "Padded", ANN, false, 1])).rejects.toThrow(RLS);
    // The same values the page sends (app/api/boardroom/feature-requests/route.ts).
    await asMember(ANN, NEW_REQUEST, ["cohort-1", "A real idea", ANN, false, 0]);
    expect((await db.query("select 1 from public.boardroom_feature_requests where title = 'A real idea' and upvote_count = 0")).rows).toHaveLength(1);
    // The old checks still hold: own name, own cohort.
    await expect(asMember(ANN, NEW_REQUEST, ["cohort-1", "As Ben", BEN, false, 0])).rejects.toThrow(RLS);
    await expect(asMember(ANN, NEW_REQUEST, ["cohort-2", "Other cohort", ANN, false, 0])).rejects.toThrow(RLS);
    await expect(asMember(DEE, NEW_REQUEST, ["cohort-1", "No cohort", DEE, false, 0])).rejects.toThrow(RLS);
  });

  it("a vote counts only in the voter's own cohort; voting and un-voting there work as before", async () => {
    await expect(asMember(DEE, VOTE, [REQ_1, DEE])).rejects.toThrow(RLS);
    await expect(asMember(CAL, VOTE, [REQ_1, CAL])).rejects.toThrow(RLS);
    await expect(asMember(ANN, VOTE, [REQ_2, ANN])).rejects.toThrow(RLS);
    await expect(asMember(ANN, VOTE, [REQ_1, BEN])).rejects.toThrow(RLS);
    // A request id that does not exist answers the same way as one in another cohort.
    await expect(asMember(DEE, VOTE, ["10000000-0000-4000-8000-00000000ffff", DEE])).rejects.toThrow(RLS);
    expect(await votes(REQ_1)).toBe(0);

    await asMember(ANN, VOTE, [REQ_1, ANN]);
    await asMember(BEN, VOTE, [REQ_1, BEN]);
    await asMember(CAL, VOTE, [REQ_2, CAL]);
    await asMember(ANN, VOTE, [REQ_DRAFT, ANN]); // own cohort, not yet published: allowed as before
    expect(await votes(REQ_1)).toBe(2);
    expect(await asMember(ANN, "select request_id from public.boardroom_feature_request_votes order by request_id")).toEqual([{ request_id: REQ_1 }, { request_id: REQ_DRAFT }]);
    expect(await asMember(ANN, UNVOTE, [REQ_1, ANN])).toHaveLength(1);
    expect(await votes(REQ_1)).toBe(1);
  });

  it("the cohort helper answers only about the caller's own cohorts", async () => {
    const ask = "select public.boardroom_request_in_my_cohort($1) ok";
    expect(await asMember(ANN, ask, [REQ_1])).toEqual([{ ok: true }]);
    expect(await asMember(ANN, ask, [REQ_2])).toEqual([{ ok: false }]);
    expect(await asMember(DEE, ask, [REQ_1])).toEqual([{ ok: false }]);
    await db.exec("set role anon");
    try {
      await expect(db.query(ask, [REQ_1])).rejects.toThrow(/permission denied/);
    } finally {
      await db.exec("reset role");
    }
  });

  it("a task keeps its cohort and its creator; everything else stays editable by creator and assignee", async () => {
    await expect(asMember(BEN, "update public.boardroom_tasks set cohort = 'cohort-2' where id = $1", [TASK])).rejects.toThrow(PINNED);
    await expect(asMember(BEN, "update public.boardroom_tasks set created_by = $2 where id = $1", [TASK, BEN])).rejects.toThrow(PINNED);
    await expect(asMember(ANN, "update public.boardroom_tasks set created_by = null where id = $1", [TASK])).rejects.toThrow(PINNED);
    expect(await task()).toMatchObject({ cohort: "cohort-1", created_by: ANN });

    expect(await asMember(BEN, "update public.boardroom_tasks set status = 'done', description = 'sent' where id = $1 returning id", [TASK])).toHaveLength(1);
    expect(await asMember(ANN, "update public.boardroom_tasks set title = 'Write and send the agenda', assignee_id = $2, due_date = '2027-03-01' where id = $1 returning id", [TASK, ANN])).toHaveLength(1);
    // Setting the same cohort and creator again is not a change.
    expect(await asMember(ANN, "update public.boardroom_tasks set cohort = 'cohort-1', created_by = $2, status = 'open' where id = $1 returning id", [TASK, ANN])).toHaveLength(1);
    expect(await task()).toMatchObject({ cohort: "cohort-1", created_by: ANN, status: "open", title: "Write and send the agenda", assignee_id: ANN });
    // Someone who is neither creator nor assignee still changes nothing.
    expect(await asMember(BEN, "update public.boardroom_tasks set status = 'done' where id = $1 returning id", [TASK])).toEqual([]);
    expect(await asMember(CAL, "update public.boardroom_tasks set status = 'done' where id = $1 returning id", [TASK])).toEqual([]);
  });

  it("members still add and delete their own tasks", async () => {
    const added = await asMember<{ id: string }>(BEN, "insert into public.boardroom_tasks (cohort, title, created_by) values ('cohort-1', 'Book the room', $1) returning id", [BEN]);
    expect(added).toHaveLength(1);
    expect(await asMember(BEN, "delete from public.boardroom_tasks where id = $1 returning id", [added[0].id])).toHaveLength(1);
  });

  it("the server is not checked: it sets the count, votes for anyone and moves tasks", async () => {
    expect(await asService("update public.boardroom_feature_requests set upvote_count = 7 where id = $1 returning id", [REQ_1])).toHaveLength(1);
    await asService(NEW_REQUEST, ["cohort-2", "Seeded by an admin", null, true, 12]);
    await asService(VOTE, [REQ_2, DEE]);
    expect(await asService("update public.boardroom_tasks set cohort = 'cohort-2', created_by = $2 where id = $1 returning id", [TASK, CAL])).toHaveLength(1);
    await asService("update public.boardroom_tasks set cohort = 'cohort-1', created_by = $2 where id = $1", [TASK, ANN]);
  });

  it("the rollback puts the old rules back", async () => {
    await db.exec(readFileSync(ROLLBACK, "utf8"));
    await asMember(ANN, NEW_REQUEST, ["cohort-1", "Padded after rollback", ANN, false, 500]);
    await asMember(DEE, VOTE, [REQ_1, DEE]);
    expect(await asMember(ANN, "update public.boardroom_tasks set created_by = $2, assignee_id = $3 where id = $1 returning id", [TASK, BEN, ANN])).toHaveLength(1);
    expect((await db.query("select 1 from pg_proc where proname in ('boardroom_request_in_my_cohort','boardroom_tasks_pin_fields')")).rows).toEqual([]);
    await db.query("update public.boardroom_tasks set created_by = $2 where id = $1", [TASK, ANN]);
    await db.exec(readFileSync(MIGRATION, "utf8"));
    await expect(asMember(ANN, NEW_REQUEST, ["cohort-1", "Padded again", ANN, false, 500])).rejects.toThrow(RLS);
    await expect(asMember(ANN, "update public.boardroom_tasks set created_by = $2 where id = $1", [TASK, BEN])).rejects.toThrow(PINNED);
  });
});
