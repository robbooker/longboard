// Tasks database check on the full migration chain from the mobile fixture (an in-memory database,
// synthetic data only): chat_tasks and its constraints, RLS and service-role-only grants,
// chat_tasks_set_positions() (one account's open tasks only, all or nothing),
// chat_merge_account_columns() (classification, and the guard that refuses to replace a drifted
// function), cascade on account delete, running the migration twice, rollback and clean re-apply.
// Usage: node scripts/tests/chat-tasks-database.mjs
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.tasks-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}

// The latest migration to replace chat_merge_account_columns() again (the Goal Grid's two columns).
// This check is about an earlier definition, so that later one is rolled back first, together
// with the tables it classifies; its own check is chat-goal-grid-merge-database.mjs.
await db.exec(await readFile(`${root}supabase/rollbacks/20270216120000_chat_big_news.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270217120000_chat_two_bots.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270214120000_chat_ai_replies.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270213120000_chat_ai_private.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270212120000_chat_personal_ai.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270210120200_chat_goal_grids_merge.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270210120100_chat_goal_grids.down.sql`, 'utf8'));

// A later migration replaced chat_merge_account_columns() again (the design vote's two columns).
// This check is about the tasks migration's own definition, so that later one is rolled back
// first, together with the tables it classifies; its own check is chat-design-vote-merge-database.mjs.
await db.exec(await readFile(`${root}supabase/rollbacks/20270209120200_chat_design_vote_merge.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270209120100_chat_design_vote.down.sql`, 'utf8'));

const NAME = '20270131120000_chat_tasks';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const fails = async (sql, args, m, match) => { await assert.rejects(db.query(sql, args), match, m); checks++; };
const [alice, bob] = people;
const MERGE_MD5 = "select md5(pg_get_functiondef(p.oid)) v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_merge_account_columns'";
const BEFORE = '59b014a0c7c8f69326e69db9a2af7b21';
const AFTER = '08425a261a1e5cedda5e6e114e06b1f0';

// 1. The chain applied it (the fixture runs every migration in order): table, function, fingerprint.
ok((await one("select to_regclass('public.chat_tasks')::text v")).v, 'chat_tasks exists after the chain');
eq((await one(MERGE_MD5)).v, AFTER, 'the merge function is the one this migration writes');
ok(up.includes(BEFORE) && up.includes(AFTER), 'the migration names both fingerprints');

// 2. Constraints.
const add = (account, title, extra = {}) => db.query('insert into chat_tasks(account_id,title,kind,week,position,done,done_at) values($1,$2,$3,$4,$5,$6,$7) returning id', [account, title, extra.kind ?? 'small', extra.week ?? '2026-12-21', extra.position ?? 0, extra.done ?? false, extra.done ? (extra.done_at ?? new Date().toISOString()) : null]).then((r) => r.rows[0].id);
const a1 = await add(alice.id, 'Alice one', { position: 30 });
const a2 = await add(alice.id, 'Alice two', { position: 20 });
const a3 = await add(alice.id, 'Alice three', { position: 10 });
const aDone = await add(alice.id, 'Alice done', { position: 99, done: true });
const b1 = await add(bob.id, 'Bob one', { position: 5 });
const row = ['insert into chat_tasks(account_id,title,week) values($1,$2,$3)', 'insert into chat_tasks(account_id,title,week,kind) values($1,$2,$3,$4)', 'insert into chat_tasks(account_id,title,week,done_at) values($1,$2,$3,now())'];
await fails(row[0], [alice.id, 'x', '2026-12-22'], 'a week that is not a Monday is refused');
await fails(row[0], [alice.id, '', '2026-12-21'], 'an empty title is refused');
await fails(row[0], [alice.id, ' padded ', '2026-12-21'], 'an untrimmed title is refused');
await fails(row[0], [alice.id, 'x'.repeat(301), '2026-12-21'], 'a 301-character title is refused');
await fails(row[1], [alice.id, 'x', '2026-12-21', 'huge'], 'an unknown kind is refused');
await fails(row[2], [alice.id, 'x', '2026-12-21'], 'done_at on an open task is refused');
await fails(row[0], ['00000000-0000-4000-8000-00000000dead', 'x', '2026-12-21'], 'an account that does not exist is refused');
ok(await add(alice.id, 'x'.repeat(300)), 'a 300-character title is accepted');
await db.query("delete from chat_tasks where length(title)=300");

// 3. RLS on, no policies, service role only.
ok((await one("select relrowsecurity v from pg_class where relname='chat_tasks'")).v, 'RLS on');
eq((await one("select count(*)::int n from pg_policies where tablename='chat_tasks'")).n, 0, 'no policies');
const FN = 'public.chat_tasks_set_positions(uuid,uuid[],bigint[])';
for (const role of ['anon', 'authenticated']) {
  for (const right of ['select', 'insert', 'update', 'delete']) ok(!(await one('select has_table_privilege($1,$2,$3) v', [role, 'public.chat_tasks', right])).v, `${role} cannot ${right}`);
  ok(!(await one("select has_function_privilege($1,$2,'execute') v", [role, FN])).v, `${role} cannot run chat_tasks_set_positions`);
}
for (const right of ['select', 'insert', 'update', 'delete']) ok((await one("select has_table_privilege('service_role','public.chat_tasks',$1) v", [right])).v, `service_role can ${right}`);
ok((await one("select has_function_privilege('service_role',$1,'execute') v", [FN])).v, 'service_role can run chat_tasks_set_positions');
await db.exec('set role authenticated');
try {
  await db.query("select set_config('request.jwt.claim.sub',$1,false)", [alice.id]);
  await fails('select * from chat_tasks', [], 'a signed-in browser cannot read the table directly');
} finally {
  await db.exec('reset role');
}

// 4. chat_tasks_set_positions: one account's open tasks, all or nothing.
const positions = async () => Object.fromEntries((await db.query('select title,position::int p from chat_tasks order by title')).rows.map((r) => [r.title, r.p]));
const setPositions = (account, ids, values) => db.query('select public.chat_tasks_set_positions($1,$2::uuid[],$3::bigint[]) n', [account, ids, values]).then((r) => r.rows[0].n);
const start = await positions();
eq(await setPositions(alice.id, [a3, a1, a2], [30, 29, 28]), 3, 'three positions saved');
eq(await positions(), { ...start, 'Alice three': 30, 'Alice one': 29, 'Alice two': 28 }, 'the new order, nothing else touched');
eq(await setPositions(alice.id, [b1, aDone, a1], [1000, 1000, 31]), 1, "another member's task and a finished task are left alone");
eq(await positions(), { ...start, 'Alice three': 30, 'Alice one': 31, 'Alice two': 28 }, 'only her own open task moved');
eq(await setPositions(bob.id, [a1, a2, a3], [1, 2, 3]), 0, "Bob cannot reorder Alice's tasks");
const beforeBad = await positions();
await fails('select public.chat_tasks_set_positions($1,$2::uuid[],$3::bigint[])', [alice.id, [a1, a2], [1]], 'lists of different lengths are refused', /chat_tasks_positions_mismatch/);
eq(await positions(), beforeBad, 'and nothing was saved');
eq(await setPositions(alice.id, [], []), 0, 'an empty list changes nothing');
const touched = await one('select updated_at > created_at v from chat_tasks where id=$1', [a1]);
ok(touched.v, 'a moved task is marked updated');

// 5. The profile merge knows the column.
const merge = (await db.query('select table_name::text t, column_name c, action a from public.chat_merge_account_columns()')).rows;
eq(merge.find((r) => r.t.replace(/^public\./, '') === 'chat_tasks')?.a, 'move', "chat_tasks.account_id is classified 'move'");
eq(merge.find((r) => r.t.replace(/^public\./, '') === 'chat_crossword_progress')?.a, 'move', 'the columns before it are still classified');

// 6. Deleting an account takes its tasks.
const gone = '00000000-0000-4000-8000-0000000000fe';
await db.query('insert into chat_accounts(id) values($1)', [gone]);
await add(gone, 'Will go');
await db.query('delete from chat_accounts where id=$1', [gone]);
eq((await one('select count(*)::int n from chat_tasks where account_id=$1', [gone])).n, 0, 'cascade on account delete');

// 7. Running it again changes nothing and loses nothing.
const kept = (await one('select count(*)::int n from chat_tasks')).n;
await db.exec(up + '\n-- run again');
eq((await one('select count(*)::int n from chat_tasks')).n, kept, 'a second run keeps every row');
eq((await one(MERGE_MD5)).v, AFTER, 'and the same function');

// 8. Rollback: table and function gone, the merge function back to the one before.
await db.exec(down);
ok(!(await one("select to_regclass('public.chat_tasks')::text v")).v, 'rollback drops the table');
ok(!(await one('select to_regprocedure($1)::text v', [FN])).v, 'rollback drops chat_tasks_set_positions');
eq((await one(MERGE_MD5)).v, BEFORE, 'rollback restores the merge function exactly as it was');
ok((await db.query('select * from public.chat_merge_account_columns()')).rows.length > 30, 'which works again without the table');

// 9. The guard: a merge function that is neither fingerprint stops the migration before it changes anything.
const fn = (await one("select pg_get_functiondef(p.oid) v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_merge_account_columns'")).v;
await db.exec(fn.replace("'reader_books.created_by' then 'keep'", "'reader_books.created_by' then 'keep' -- drifted"));
ok(![BEFORE, AFTER].includes((await one(MERGE_MD5)).v), 'a changed function has another fingerprint');
await assert.rejects(db.exec(up + '\n-- drifted'), /unexpected definition for public\.chat_merge_account_columns/, 'the migration refuses'); checks++;
await db.exec('rollback').catch(() => {});
ok(!(await one("select to_regclass('public.chat_tasks')::text v")).v, 'and created nothing');
await db.exec(fn);
eq((await one(MERGE_MD5)).v, BEFORE, 'the function put back');

// 10. Re-apply after the rollback.
await db.exec(up + '\n-- re-applied after rollback');
ok((await one("select to_regclass('public.chat_tasks')::text v")).v, 'the migration re-applies cleanly');
ok((await one('select to_regprocedure($1)::text v', [FN])).v, 'with its function');
eq((await one(MERGE_MD5)).v, AFTER, 'and the merge function');

console.log(`PASS ${checks} Tasks database assertions: constraints, RLS and grants, chat_tasks_set_positions (own open tasks only, all or nothing), merge classification, cascade, second run, rollback, the fingerprint guard, re-apply.`);
process.exit(0);
