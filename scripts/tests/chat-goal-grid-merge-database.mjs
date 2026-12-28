// The Goal Grid and the profile merge, on the full migration chain from the mobile fixture (an
// in-memory database, synthetic data only). A profile merge refuses to run while any column that
// points at chat_accounts is unclassified, so the Goal Grid's two such columns must be classified:
// 20270210120200_chat_goal_grids_merge.sql. Bob (Longboard) is linked to "Scout Tester" (ShortScout).
// Checks the classification; that a merge runs with the tables present; that the ShortScout
// account's grid follows the member to the kept account when that account has none; that the kept
// account's grid stays when both have one; that the tips log is left alone; that undo puts every
// grid back; and the guard against a drifted function, a second run, and the rollback.
// Usage: node scripts/tests/chat-goal-grid-merge-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people,scoutId};`;
const target = new URL(`.goal-grid-merge-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people, scoutId;
try {
  ({ db, people, scoutId } = await import(target.href));
} finally {
  await unlink(target);
}

// Restore the definition this historical migration checks before its rollback and replay.
await db.exec(await readFile(`${root}supabase/rollbacks/20270216120000_chat_big_news.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270217120000_chat_two_bots.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270214120000_chat_ai_replies.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270213120000_chat_ai_private.down.sql`, "utf8"));
await db.exec(await readFile(`${root}supabase/rollbacks/20270212120000_chat_personal_ai.down.sql`, "utf8"));
const NAME = '20270210120200_chat_goal_grids_merge';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const [, bob] = people;
const MERGE_MD5 = "select md5(pg_get_functiondef(p.oid)) v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_merge_account_columns'";
const BEFORE = '255686cee99fb0c4ab17c3ab8cd0f5ed'; // 20270209120200_chat_design_vote_merge.sql
const AFTER = '47e9a3f4e6264489eb71e9276e96f8f5';
const columns = async () => (await db.query('select table_name::text t, column_name c, action a from public.chat_merge_account_columns()')).rows.map((r) => [`${r.t.replace(/^public\./, '')}.${r.c}`, r.a]);

// A grid whose goal says whose it is.
const grid = (goal) => JSON.stringify({ v: 1, goal, areas: Array.from({ length: 8 }, (_, a) => ({ name: a === 0 ? `${goal}: area` : '', actions: Array.from({ length: 8 }, () => ({ t: '', d: false })) })) });
const goalOf = async (account) => (await one("select grid->>'goal' g from chat_goal_grids where account_id=$1", [account]))?.g ?? null;
const usageOf = async (account) => Number((await one('select count(*) n from chat_goal_grid_tip_usage where account_id=$1', [account])).n);

// 1. The chain applied it: the function is this migration's, and it runs (nothing is unclassified).
eq((await one(MERGE_MD5)).v, AFTER, 'the merge function is the one this migration writes');
ok(up.includes(BEFORE) && up.includes(AFTER), 'the migration names both fingerprints');
const classified = Object.fromEntries(await columns());
eq(classified['chat_goal_grids.account_id'], 'move', "a member's grid is classified 'move'");
eq(classified['chat_goal_grid_tip_usage.account_id'], 'keep', "the tips log is classified 'keep'");
eq(classified['chat_design_vote_picks.member_account_id'], 'keep', 'the columns before them are still classified');
eq(classified['chat_tasks.account_id'], 'move', 'and the ones before those');

// 2. Every column of the Goal Grid's tables that points at chat_accounts is one of those two.
const pointing = (await db.query("select c.conrelid::regclass::text t, a.attname::text col from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] where c.contype='f' and c.confrelid='public.chat_accounts'::regclass and c.conrelid::regclass::text like '%chat_goal_grid%' order by 1,2")).rows.map((r) => `${r.t.replace(/^public\./, '')}.${r.col}`);
eq(pointing, ['chat_goal_grid_tip_usage.account_id', 'chat_goal_grids.account_id'], 'no other account column in the Goal Grid');

// ---- The link (as consume_chat_login writes it when Bob connects ShortScout) ----
await db.query('insert into chat_accounts(id,longboard_user_id) values($1,$1) on conflict do nothing', [bob.id]);
await db.query('insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)', [bob.id, scoutId]);

// 3. Only the ShortScout account has a grid: the merge runs, and the grid follows the member to
// the account that is kept. The tips log stays where it was and holds nothing up.
await db.query('insert into chat_goal_grids(account_id,grid) values($1,$2::jsonb)', [scoutId, grid('Scout goal')]);
for (let i = 0; i < 3; i++) eq((await one('select public.chat_goal_grid_tips_consume($1,20,60,3000) r', [scoutId])).r, 'ok', 'a tips request counted on the ShortScout account');
eq((await one('select public.chat_goal_grid_tips_consume($1,20,60,3000) r', [bob.id])).r, 'ok', 'and one on the Longboard account');
const first = (await one('select public.chat_merge_next_linked_profile() r')).r;
ok(first && first.mergeId, 'the linked pair merges: no refusal with the Goal Grid tables present');
eq(await goalOf(bob.id), 'Scout goal', 'the grid is now on the kept (Longboard) account');
eq(await goalOf(scoutId), null, 'and no longer on the ShortScout account');
eq(Number((await one('select count(*) n from chat_goal_grids')).n), 1, 'one grid, not two');
eq([await usageOf(scoutId), await usageOf(bob.id)], [3, 1], 'the tips log is untouched by the merge');
eq((await one('select public.chat_goal_grid_tips_consume($1,20,60,3000) r', [bob.id])).r, 'ok', 'tips still count for the kept account');
ok((await db.query("select 1 from chat_profile_merge_log where merge_id=$1 and table_name like '%chat_goal_grids' and op='update' and column_name='account_id'", [first.mergeId])).rows.length === 1, 'the move is in the merge log');
ok((await db.query("select 1 from chat_profile_merge_log where merge_id=$1 and table_name like '%chat_goal_grid_tip_usage'", [first.mergeId])).rows.length === 0, 'nothing about the tips log is');

// 4. Undo puts the grid back on the ShortScout account.
const undone = (await one('select public.chat_unmerge_linked_profile($1) r', [first.mergeId])).r;
eq(undone.skipped, 0, 'undo skipped nothing');
eq([await goalOf(scoutId), await goalOf(bob.id)], ['Scout goal', null], 'after undo the grid is back where it was');

// 5. Both accounts have a grid: one grid per account, so the kept account's stays and the other is
// set aside (never blended, never overwritten), and undo brings it back.
await db.query('insert into chat_goal_grids(account_id,grid) values($1,$2::jsonb)', [bob.id, grid('Bob goal')]);
const second = (await one('select public.chat_merge_next_linked_profile() r')).r;
ok(second && second.mergeId && second.mergeId !== first.mergeId, 'the pair merges again, with a grid on each side');
eq(await goalOf(bob.id), 'Bob goal', "the kept account's grid is untouched");
eq((await one("select grid->'areas'->0->>'name' n from chat_goal_grids where account_id=$1", [bob.id])).n, 'Bob goal: area', 'none of the other grid is mixed into it');
eq(await goalOf(scoutId), null, "the ShortScout account's grid is set aside");
ok((await db.query("select 1 from chat_profile_merge_log where merge_id=$1 and table_name like '%chat_goal_grids' and op='delete' and row_data->'grid'->>'goal'='Scout goal'", [second.mergeId])).rows.length === 1, 'and kept whole in the merge log');
const undoneAgain = (await one('select public.chat_unmerge_linked_profile($1) r', [second.mergeId])).r;
eq(undoneAgain.skipped, 0, 'undo skipped nothing');
eq([await goalOf(scoutId), await goalOf(bob.id)], ['Scout goal', 'Bob goal'], 'after undo both grids are back, each on its own account');

// 6. Running the migration again changes nothing.
await db.exec(up + '\n-- run again');
eq((await one(MERGE_MD5)).v, AFTER, 'a second run leaves the same function');

// 7. Rollback restores the function exactly as the design vote's migration left it; and then, with
// the Goal Grid's tables still there, a merge refuses again (which is why the two rollbacks go together).
await db.exec(down);
eq((await one(MERGE_MD5)).v, BEFORE, 'rollback restores the merge function exactly as it was');
await assert.rejects(db.query('select * from public.chat_merge_account_columns()'), /merge_unclassified_account_column: (public\.)?chat_goal_grid/, 'unclassified again'); checks++;
await assert.rejects(db.query('select public.chat_merge_next_linked_profile()'), /merge_unclassified_account_column/, 'and a merge refuses: the fault this migration fixes'); checks++;
await db.exec('rollback').catch(() => {});

// 8. The guard: a merge function that is neither fingerprint stops the migration before it changes anything.
const fn = (await one("select pg_get_functiondef(p.oid) v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_merge_account_columns'")).v;
await db.exec(fn.replace("'reader_books.created_by' then 'keep'", "'reader_books.created_by' then 'keep' -- drifted"));
const drifted = (await one(MERGE_MD5)).v;
ok(![BEFORE, AFTER].includes(drifted), 'a changed function has another fingerprint');
await assert.rejects(db.exec(up + '\n-- drifted'), /unexpected definition for public\.chat_merge_account_columns/, 'the migration refuses'); checks++;
await db.exec('rollback').catch(() => {});
eq((await one(MERGE_MD5)).v, drifted, 'and changed nothing');
await db.exec(fn);

// 9. It applies again from the function it expects, and the pair merges.
await db.exec('rollback').catch(() => {});
await db.exec(up + '\n-- once more');
eq((await one(MERGE_MD5)).v, AFTER, 'applies cleanly after a rollback');
ok((await columns()).length > 40, 'and every account column is classified');
ok((await one('select public.chat_merge_next_linked_profile() r')).r?.mergeId, 'and a merge runs again');

console.log(`PASS ${checks} goal grid merge database checks: grid 'move' (follows the member; the kept account's grid wins; undo restores), tips log 'keep', second run, rollback, drift guard`);
process.exit(0);
