// The design vote and the profile merge, on the full migration chain from the mobile fixture (an
// in-memory database, synthetic data only). A profile merge refuses to run while any column that
// points at chat_accounts is unclassified, so the vote's two such columns must be classified:
// 20270209120200_chat_design_vote_merge.sql. Checks the classification, that a real merge runs and
// leaves the vote's rows alone, the guard against a drifted function, a second run, and the rollback.
// Usage: node scripts/tests/chat-design-vote-merge-database.mjs
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.design-vote-merge-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try {
  ({ db, people } = await import(target.href));
} finally {
  await unlink(target);
}

// A later migration replaced chat_merge_account_columns() again (the Goal Grid's two columns).
// This check is about the design vote's own definition, so that later one is rolled back first, together
// with the tables it classifies; its own check is chat-goal-grid-merge-database.mjs.
await db.exec(await readFile(`${root}supabase/rollbacks/20270216120000_chat_big_news.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270217120000_chat_two_bots.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270214120000_chat_ai_replies.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270213120000_chat_ai_private.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270212120000_chat_personal_ai.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270210120200_chat_goal_grids_merge.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270210120100_chat_goal_grids.down.sql`, 'utf8'));

const NAME = '20270209120200_chat_design_vote_merge';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
let checks = 0;
const ok = (v, m) => { assert.ok(v, m); checks++; };
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const [alice, bob] = people;
const MERGE_MD5 = "select md5(pg_get_functiondef(p.oid)) v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_merge_account_columns'";
const BEFORE = '08425a261a1e5cedda5e6e114e06b1f0';
const AFTER = '255686cee99fb0c4ab17c3ab8cd0f5ed';
const columns = async () => (await db.query('select table_name::text t, column_name c, action a from public.chat_merge_account_columns()')).rows.map((r) => [`${r.t.replace(/^public\./, '')}.${r.c}`, r.a]);

// 1. The chain applied it: the function is this migration's, and it runs (nothing is unclassified).
eq((await one(MERGE_MD5)).v, AFTER, 'the merge function is the one this migration writes');
ok(up.includes(BEFORE) && up.includes(AFTER), 'the migration names both fingerprints');
const classified = Object.fromEntries(await columns());
eq(classified['chat_design_vote_picks.member_account_id'], 'keep', "a pick's account is classified 'keep'");
eq(classified['chat_design_vote_draws.drawn_by'], 'keep', "a draw's admin is classified 'keep'");
eq(classified['chat_tasks.account_id'], 'move', 'the columns before them are still classified');

// 2. Every column of the vote's tables that points at chat_accounts is one of those two.
const pointing = (await db.query("select c.conrelid::regclass::text t, a.attname::text col from pg_constraint c join pg_attribute a on a.attrelid=c.conrelid and a.attnum=c.conkey[1] where c.contype='f' and c.confrelid='public.chat_accounts'::regclass and c.conrelid::regclass::text like '%chat_design_vote_%' order by 1,2")).rows.map((r) => `${r.t.replace(/^public\./, '')}.${r.col}`);
eq(pointing, ['chat_design_vote_draws.drawn_by', 'chat_design_vote_picks.member_account_id'], 'no other account column in the vote');

// 3. With a pick and a draw on record, the merge's own walk over the columns works, and "keep"
// means the merge never touches them: no move is planned for either table.
const voter = randomUUID();
await db.query("insert into chat_design_vote_picks(voter_id,member_account_id,screen_id,entry_a,entry_b,winner) values($1,$2,'room','aaa','bbb','aaa')", [voter, bob.id]);
await db.query("insert into chat_design_vote_draws(draw_number,drawn_by,eligible_count,winner_one_voter,winner_one_email,winner_two_voter,winner_two_email) values(1,$1,2,$2,'one@example.invalid',$3,'two@example.invalid')", [alice.id, randomUUID(), randomUUID()]);
const moves = (await db.query("select table_name::text t from public.chat_merge_account_columns() where action='move'")).rows.map((r) => r.t);
ok(moves.length > 15 && !moves.some((t) => t.includes('chat_design_vote')), 'the merge moves nothing in the vote');
// The next linked profile merges (or there is none to merge) without the refusal.
await db.query('select public.chat_merge_next_linked_profile()'); checks++;
eq((await one('select member_account_id::text v from chat_design_vote_picks where voter_id=$1', [voter])).v, bob.id, 'the pick still names the account that was signed in');
eq((await one('select drawn_by::text v from chat_design_vote_draws where draw_number=1')).v, alice.id, 'the draw still names who ran it');

// 4. Running it again changes nothing.
await db.exec(up + '\n-- run again');
eq((await one(MERGE_MD5)).v, AFTER, 'a second run leaves the same function');

// 5. Rollback restores the function exactly as it was; and then, with the vote's tables still
// there, a merge refuses again (which is why the two rollbacks go together).
await db.exec(down);
eq((await one(MERGE_MD5)).v, BEFORE, 'rollback restores the merge function exactly as it was');
await assert.rejects(db.query('select * from public.chat_merge_account_columns()'), /merge_unclassified_account_column: (public\.)?chat_design_vote_/, 'unclassified again'); checks++;

// 6. The guard: a merge function that is neither fingerprint stops the migration before it changes anything.
const fn = (await one("select pg_get_functiondef(p.oid) v from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_merge_account_columns'")).v;
await db.exec(fn.replace("'reader_books.created_by' then 'keep'", "'reader_books.created_by' then 'keep' -- drifted"));
const drifted = (await one(MERGE_MD5)).v;
ok(![BEFORE, AFTER].includes(drifted), 'a changed function has another fingerprint');
await assert.rejects(db.exec(up + '\n-- drifted'), /unexpected definition for public\.chat_merge_account_columns/, 'the migration refuses'); checks++;
await db.exec('rollback').catch(() => {});
eq((await one(MERGE_MD5)).v, drifted, 'and changed nothing');
await db.exec(fn);

// 7. It applies again from the function it expects.
await db.exec('rollback').catch(() => {});
await db.exec(up + '\n-- once more');
eq((await one(MERGE_MD5)).v, AFTER, 'applies cleanly after a rollback');
ok((await columns()).length > 40, 'and every account column is classified');

console.log(`PASS ${checks} design vote merge database checks: both account columns classified 'keep', a merge runs and leaves the vote's rows alone, second run, rollback, drift guard`);
process.exit(0);
