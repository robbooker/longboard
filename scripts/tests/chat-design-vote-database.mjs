// Runs against an isolated PostgreSQL engine; never reads production credentials.
// Checks the design vote's five tables: picks (one answer per voter and pair, the checks on a row,
// what is measured about a pick), prize draw entries (one per voter, plain-letter emails), written
// answers and "Watch the video" presses (one per voter), the draw record (numbered, permanent, even
// for the server), that browsers (anon and signed-in) can reach none of them, and the rollback.
import { readFile } from 'node:fs/promises';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
const { PGlite } = await import('@electric-sql/pglite');
const { vector } = await import('@electric-sql/pglite-pgvector');
const db = new PGlite({ extensions: { vector } });
let checks = 0;
const q = async (sql, args = []) => (await db.query(sql, args)).rows;
const migration = (file) => readFile(new URL(`../../supabase/migrations/${file}`, import.meta.url), 'utf8');
await db.exec(`
create role anon; create role authenticated; create role service_role bypassrls;
create schema auth; create schema extensions;
grant usage on schema extensions to authenticated,service_role;
create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth, public to anon,authenticated,service_role;
grant execute on function auth.uid() to anon,authenticated,service_role;
create table public.profiles(id uuid primary key references auth.users(id),email text,role text);
grant select on public.profiles to service_role;
alter default privileges in schema public grant all on tables to service_role;
create publication supabase_realtime;
`);
// The chat's accounts (chat_accounts), which a pick may point at when the voter was signed in.
for (const file of ['20260827135528_public_chat_guest_room.sql', '20260901125001_longboard_chat_admin_buddy.sql', '20260915115419_chat_member_direct_messages.sql', '20260915204338_chat_social_room.sql', '20260915225504_member_chat_search.sql', '20260915231144_chat_semantic_search.sql', '20260915232125_chat_shortscout_admin_room.sql'])
  await db.exec(await migration(file));
const users = [randomUUID(), randomUUID()];
for (const [i, id] of users.entries()) {
  await q('insert into auth.users values($1)', [id]);
  await q("insert into profiles values($1,$2,'user')", [id, `test${i}@example.invalid`]);
}
await db.exec(await migration('20260916142421_shared_chat_login.sql'));
const [member, adminAccount] = users;
assert.equal((await q('select count(*)::int n from chat_accounts where id = any($1)', [users]))[0].n, 2); checks++;
await db.exec(await migration('20270209120100_chat_design_vote.sql'));

const TABLES = ['chat_design_vote_picks', 'chat_design_vote_entries', 'chat_design_vote_draws', 'chat_design_vote_comments', 'chat_design_vote_offer_clicks'];
const pick = (voter, a, b, winner, { screen = 'screen-one', account = null } = {}) =>
  q('insert into chat_design_vote_picks(voter_id,member_account_id,screen_id,entry_a,entry_b,winner) values($1,$2,$3,$4,$5,$6) returning id', [voter, account, screen, a, b, winner]);
const measured = (voter, a, b, winner, ms, side, device) =>
  q("insert into chat_design_vote_picks(voter_id,screen_id,entry_a,entry_b,winner,decision_ms,winner_side,device) values($1,'measured',$2,$3,$4,$5,$6,$7)", [voter, a, b, winner, ms, side, device]);
const comment = (voter, body) => q('insert into chat_design_vote_comments(voter_id,body) values($1,$2)', [voter, body]);
const click = (voter) => q('insert into chat_design_vote_offer_clicks(voter_id) values($1)', [voter]);
const entry = (voter, email, completed = 2) =>
  q('insert into chat_design_vote_entries(voter_id,email,email_lower,completed_screens) values($1,$2,$3,$4)', [voter, email, email.toLowerCase(), completed]);
const draw = (number, one, two, reason = null, { eligible = 3, by = adminAccount } = {}) =>
  q('insert into chat_design_vote_draws(draw_number,drawn_by,eligible_count,winner_one_voter,winner_one_email,winner_two_voter,winner_two_email,reason) values($1,$2,$3,$4,$5,$6,$7,$8)', [number, by, eligible, one, `${one}@example.invalid`, two, `${two}@example.invalid`, reason]);
const count = async (table, where = 'true') => (await q(`select count(*)::int n from ${table} where ${where}`))[0].n;

// 1. The server (service role) saves picks: a choice, the other choice, a skip, a signed-in voter.
await db.exec('set role service_role');
const [v1, v2, v3] = [randomUUID(), randomUUID(), randomUUID()];
await pick(v1, 'aaa', 'bbb', 'aaa'); checks++;
await pick(v1, 'aaa', 'ccc', 'ccc'); checks++;
await pick(v1, 'ddd', 'eee', null, { screen: 'screen-two' }); checks++;
await pick(v2, 'aaa', 'bbb', 'bbb', { account: member }); checks++;
assert.equal(await count('chat_design_vote_picks'), 4); checks++;
assert.equal((await q('select winner from chat_design_vote_picks where voter_id=$1 and screen_id=$2', [v1, 'screen-two']))[0].winner, null); checks++;
assert.ok((await q('select created_at from chat_design_vote_picks limit 1'))[0].created_at instanceof Date); checks++;

// 2. One answer per voter and pair: a second answer to the same pair is refused, whoever it favours.
await assert.rejects(() => pick(v1, 'aaa', 'bbb', 'bbb'), /chat_design_vote_picks_one_answer|duplicate key/); checks++;
await assert.rejects(() => pick(v1, 'aaa', 'bbb', null), /chat_design_vote_picks_one_answer|duplicate key/); checks++;
// The pair has one spelling (smaller id first), so the same pair the other way round cannot get in either.
await assert.rejects(() => pick(v1, 'bbb', 'aaa', 'bbb'), /chat_design_vote_picks_pair_order|check/); checks++;
// Another voter, or the same designs on another screen, is a different answer.
await pick(v3, 'aaa', 'bbb', 'aaa'); checks++;
await pick(v1, 'aaa', 'bbb', 'aaa', { screen: 'screen-three' }); checks++;
assert.equal(await count('chat_design_vote_picks'), 6); checks++;

// 3. A row must make sense: two different designs, a winner that is one of them, well formed ids.
await assert.rejects(() => pick(v3, 'aaa', 'aaa', 'aaa', { screen: 's2' }), /check/); checks++;
await assert.rejects(() => pick(v3, 'aaa', 'ccc', 'zzz'), /check/); checks++;
await assert.rejects(() => pick(v3, 'AAA', 'ccc', null), /check/); checks++;
await assert.rejects(() => pick(v3, 'aaa', 'c c', null), /check/); checks++;
await assert.rejects(() => pick(v3, 'aaa', 'ccc', null, { screen: 'Not A Screen' }), /check/); checks++;
await assert.rejects(() => pick(null, 'aaa', 'ccc', null), /null value/); checks++;
await assert.rejects(() => pick(v3, 'aaa', 'ccc', null, { account: randomUUID() }), /foreign key/); checks++;

// 4. "This voter's picks" is served by an index that starts with the voter, and members by their own.
const indexes = (await q("select indexdef from pg_indexes where tablename='chat_design_vote_picks'")).map((r) => r.indexdef);
assert.ok(indexes.some((def) => /\(voter_id, screen_id, entry_a, entry_b\)/.test(def) && /UNIQUE/.test(def)), indexes.join('\n')); checks++;
assert.ok(indexes.some((def) => /\(member_account_id\)/.test(def)), indexes.join('\n')); checks++;

// 4b. What is measured about a pick: time taken (0 to 600000 ms), the winner's side, the device class.
// Each may be missing; a pick saved without them (as in 1.) has nulls.
assert.deepEqual(await q('select decision_ms, winner_side, device from chat_design_vote_picks where voter_id=$1 and screen_id=$2', [v1, 'screen-two']), [{ decision_ms: null, winner_side: null, device: null }]); checks++;
const m1 = randomUUID();
await measured(m1, 'aaa', 'bbb', 'aaa', 0, 'left', 'phone'); checks++;
await measured(m1, 'aaa', 'ccc', 'ccc', 600000, 'right', 'tablet'); checks++;
await measured(m1, 'aaa', 'ddd', null, 1234, null, 'desktop'); checks++;
await measured(m1, 'aaa', 'eee', 'aaa', null, null, null); checks++;
await assert.rejects(() => measured(m1, 'aaa', 'fff', 'aaa', -1, 'left', 'phone'), /check/); checks++;
await assert.rejects(() => measured(m1, 'aaa', 'fff', 'aaa', 600001, 'left', 'phone'), /check/); checks++;
await assert.rejects(() => measured(m1, 'aaa', 'fff', 'aaa', 10, 'middle', 'phone'), /check/); checks++;
await assert.rejects(() => measured(m1, 'aaa', 'fff', 'aaa', 10, 'left', 'watch'), /check/); checks++;
await assert.rejects(() => measured(m1, 'aaa', 'fff', 'aaa', 10, 'left', 'Mozilla/5.0 (X11; Linux x86_64)'), /check/); checks++;
// A skip has no winner, so it cannot have a winner's side.
await assert.rejects(() => measured(m1, 'aaa', 'fff', null, 10, 'left', 'phone'), /check/); checks++;
assert.equal(await count('chat_design_vote_picks', "screen_id='measured'"), 4); checks++;
// No column anywhere in the vote's tables could hold a browser name or an address.
const columns = (await q("select table_name||'.'||column_name as c from information_schema.columns where table_schema='public' and table_name like 'chat_design_vote_%'")).map((r) => r.c);
assert.deepEqual(columns.filter((c) => /agent|ip|addr|referr|browser/i.test(c.split('.')[1])), []); checks++;
await q("delete from chat_design_vote_picks where screen_id='measured'").then(() => assert.fail('the server must not be able to delete picks'), (error) => assert.match(String(error), /permission denied/)); checks++;

// 5. Prize draw entries: one per voter. The same address may come from another voter (the page
// never has to say an address is already known; the draw counts it once).
await entry(v1, 'Pat@Example.invalid'); checks++;
await assert.rejects(() => entry(v1, 'other@example.invalid'), /duplicate key/); checks++;
await entry(v2, 'pat@example.invalid', 1); checks++;
await entry(v3, 'PAT@EXAMPLE.INVALID', 3); checks++;
assert.equal(await count('chat_design_vote_entries', "email_lower='pat@example.invalid'"), 3); checks++;
// The draw's view of it: one address, the earliest entry.
assert.equal((await q('select count(distinct email_lower)::int n from chat_design_vote_entries'))[0].n, 1); checks++;
const entryIndexes = (await q("select indexdef from pg_indexes where tablename='chat_design_vote_entries'")).map((r) => r.indexdef);
assert.ok(entryIndexes.some((def) => /\(email_lower\)/.test(def) && !/UNIQUE/.test(def)), entryIndexes.join('\n')); checks++;
assert.ok(!entryIndexes.some((def) => /\(email_lower\)/.test(def) && /UNIQUE/.test(def)), entryIndexes.join('\n')); checks++;
// Plain letters and numbers only: no accents, no other alphabets, no spaces or control characters.
const v4 = randomUUID();
for (const bad of ['jos\u00e9@example.invalid', '\u0430dmin@example.invalid', 'a b@example.invalid', 'tab\t@example.invalid', 'pat@ex\u00e4mple.invalid'])
  { await assert.rejects(() => entry(v4, bad), /check/, bad); checks++; }
// email_lower is the same whether the app or the database lower-cases it.
assert.equal(await count('chat_design_vote_entries', 'email_lower <> lower(email)'), 0); checks++;

// 5b. One written answer per voter, 1 to 500 characters, trimmed. One "Watch the video" press per voter.
await comment(v1, 'The darker ones were easier to read.'); checks++;
await assert.rejects(() => comment(v1, 'Another thought.'), /duplicate key/); checks++;
await comment(v2, 'x'.repeat(500)); checks++;
await assert.rejects(() => comment(v3, 'x'.repeat(501)), /check/); checks++;
await assert.rejects(() => comment(v3, ''), /check/); checks++;
await assert.rejects(() => comment(v3, '  padded  '), /check/); checks++;
await assert.rejects(() => comment(null, 'nobody'), /null value/); checks++;
// Markup is stored as the characters it is.
await comment(v3, '<script>alert(1)</script> & "quotes"'); checks++;
assert.equal((await q('select body from chat_design_vote_comments where voter_id=$1', [v3]))[0].body, '<script>alert(1)</script> & "quotes"'); checks++;
assert.deepEqual((await q("select column_name from information_schema.columns where table_name='chat_design_vote_comments' order by 1")).map((r) => r.column_name), ['body', 'created_at', 'voter_id']); checks++;
await click(v1); checks++;
await assert.rejects(() => click(v1), /duplicate key/); checks++;
await click(v2); checks++;
assert.equal(await count('chat_design_vote_offer_clicks'), 2); checks++;
assert.deepEqual((await q("select column_name from information_schema.columns where table_name='chat_design_vote_offer_clicks' order by 1")).map((r) => r.column_name), ['created_at', 'voter_id']); checks++;
const v5 = randomUUID();
// email_lower really is the lower-case email, the email is trimmed, and a screen must be finished.
await assert.rejects(() => q("insert into chat_design_vote_entries(voter_id,email,email_lower,completed_screens) values($1,'A@example.invalid','other@example.invalid',1)", [v5]), /check/); checks++;
await assert.rejects(() => q("insert into chat_design_vote_entries(voter_id,email,email_lower,completed_screens) values($1,' a@example.invalid ',' a@example.invalid ',1)", [v5]), /check/); checks++;
await assert.rejects(() => entry(v5, 'zed@example.invalid', 0), /check/); checks++;
assert.equal(await count('chat_design_vote_entries'), 3); checks++;

// 5c. The server itself can only read and add: it cannot change, delete or empty any of the tables.
for (const table of TABLES) {
  await assert.rejects(() => db.query(`update ${table} set created_at = now()`), /permission denied/, `service role update ${table}`); checks++;
  await assert.rejects(() => db.query(`delete from ${table}`), /permission denied/, `service role delete ${table}`); checks++;
  await assert.rejects(() => db.query(`truncate ${table}`), /permission denied/, `service role truncate ${table}`); checks++;
  const grants = (await q("select privilege_type from information_schema.role_table_grants where table_name=$1 and grantee='service_role' order by 1", [table])).map((r) => r.privilege_type);
  assert.deepEqual(grants, ['INSERT', 'SELECT'], `${table}: ${grants}`); checks++;
  const others = await count('information_schema.role_table_grants', `table_name='${table}' and grantee in ('anon','authenticated','PUBLIC')`);
  assert.equal(others, 0, `${table} has no grants for browser roles`); checks++;
}

// 6. No browser role can read or write any of the three tables, signed in or not.
await db.exec('reset role');
for (const table of TABLES) {
  const state = (await q('select relrowsecurity from pg_class where oid=$1::regclass', [`public.${table}`]))[0];
  assert.equal(state.relrowsecurity, true, `${table} has row level security on`); checks++;
  assert.equal(await count('pg_policies', `tablename='${table}'`), 0, `${table} has no policies`); checks++;
  assert.equal(await count('pg_publication_tables', `pubname='supabase_realtime' and tablename='${table}'`), 0, `${table} is not in realtime`); checks++;
}
for (const role of ['anon', 'authenticated']) {
  await db.exec(`set role ${role}; set request.jwt.claim.sub = '${member}'`);
  for (const table of TABLES) {
    await assert.rejects(() => db.query(`select * from ${table}`), /permission denied/); checks++;
    await assert.rejects(() => db.query(`delete from ${table}`), /permission denied/); checks++;
  }
  await assert.rejects(() => pick(randomUUID(), 'aaa', 'bbb', 'aaa'), /permission denied/); checks++;
  await assert.rejects(() => entry(randomUUID(), 'x@example.invalid'), /permission denied/); checks++;
  await assert.rejects(() => db.query("update chat_design_vote_picks set winner='bbb'"), /permission denied/); checks++;
  await assert.rejects(() => db.query('select email from chat_design_vote_entries'), /permission denied/); checks++;
  await assert.rejects(() => draw(9, v1, v2), /permission denied/); checks++;
  await assert.rejects(() => comment(randomUUID(), 'hello'), /permission denied/); checks++;
  await assert.rejects(() => click(randomUUID()), /permission denied/); checks++;
  await assert.rejects(() => db.query('select body from chat_design_vote_comments'), /permission denied/); checks++;
  await db.exec('reset role');
}
// Even with a grant, row level security with no policy shows a browser role nothing.
await db.exec('grant select on chat_design_vote_picks, chat_design_vote_entries, chat_design_vote_comments, chat_design_vote_offer_clicks to authenticated; set role authenticated');
assert.equal(await count('chat_design_vote_picks'), 0); checks++;
assert.equal(await count('chat_design_vote_entries'), 0); checks++;
assert.equal(await count('chat_design_vote_comments'), 0); checks++;
assert.equal(await count('chat_design_vote_offer_clicks'), 0); checks++;
await db.exec('reset role; revoke select on chat_design_vote_picks, chat_design_vote_entries, chat_design_vote_comments, chat_design_vote_offer_clicks from authenticated');

// 7. The draw record: numbered from 1, two different winners, a re-draw needs a reason, and it is permanent.
await db.exec('set role service_role');
await assert.rejects(() => draw(1, v1, v1), /chat_design_vote_draws_two_winners|check/); checks++;
await assert.rejects(() => draw(0, v1, v2), /check/); checks++;
await assert.rejects(() => draw(1, v1, v2, null, { eligible: 1 }), /check/); checks++;
await assert.rejects(() => draw(1, v1, v2, null, { by: randomUUID() }), /foreign key/); checks++;
await draw(1, v1, v2); checks++;
await assert.rejects(() => draw(1, v2, v3), /duplicate key/); checks++;
await assert.rejects(() => draw(2, v2, v3), /chat_design_vote_draws_redraw_reason|check/); checks++;
await assert.rejects(() => draw(2, v2, v3, 'x'), /check/); checks++;
await draw(2, v2, v3, 'A winner did not answer'); checks++;
// The server cannot touch a recorded draw at all...
await assert.rejects(() => q("update chat_design_vote_draws set winner_one_email='changed@example.invalid' where draw_number=1"), /permission denied/); checks++;
await assert.rejects(() => q('delete from chat_design_vote_draws where draw_number=1'), /permission denied/); checks++;
await assert.rejects(() => db.query('truncate chat_design_vote_draws'), /permission denied/); checks++;
// ...and even the table's owner is stopped by the triggers: no change, no delete, no truncate.
await db.exec('reset role');
await assert.rejects(() => q("update chat_design_vote_draws set winner_one_email='changed@example.invalid' where draw_number=1"), /design_vote_draw_is_permanent/); checks++;
await assert.rejects(() => q('delete from chat_design_vote_draws where draw_number=1'), /design_vote_draw_is_permanent/); checks++;
await assert.rejects(() => db.query('truncate chat_design_vote_draws'), /design_vote_draw_is_permanent/); checks++;
await assert.rejects(() => db.query('truncate chat_design_vote_draws cascade'), /design_vote_draw_is_permanent/); checks++;
const triggers = (await q("select tgname from pg_trigger where tgrelid='public.chat_design_vote_draws'::regclass and not tgisinternal order by 1")).map((r) => r.tgname);
assert.deepEqual(triggers, ['chat_design_vote_draws_keep', 'chat_design_vote_draws_keep_all']); checks++;
assert.equal(await count('chat_design_vote_draws'), 2); checks++;
assert.deepEqual((await q('select draw_number, winner_one_email, reason from chat_design_vote_draws order by draw_number')).map((r) => [r.draw_number, r.winner_one_email, r.reason]), [[1, `${v1}@example.invalid`, null], [2, `${v2}@example.invalid`, 'A winner did not answer']]); checks++;

// 8. A chat account that goes away leaves the vote in place, no longer linked to anyone.
await db.exec('reset role');
await q('delete from chat_accounts where id=$1', [member]);
assert.deepEqual(await q('select member_account_id from chat_design_vote_picks where voter_id=$1', [v2]), [{ member_account_id: null }]); checks++;
assert.equal(await count('chat_design_vote_picks'), 10); checks++;

// 9. The rollback file removes everything the migration added, and the migration applies again after it.
const rollback = await readFile(new URL('../../supabase/rollbacks/20270209120100_chat_design_vote.down.sql', import.meta.url), 'utf8');
await db.exec(rollback);
for (const table of TABLES) { assert.equal((await q('select to_regclass($1) as t', [`public.${table}`]))[0].t, null); checks++; }
assert.equal(await count('pg_proc', "proname='chat_design_vote_draws_keep'"), 0); checks++;
await db.exec(await migration('20270209120100_chat_design_vote.sql')); checks++;
await db.exec(rollback); checks++;
console.log(`PASS ${checks} design vote database checks: picks (one answer per voter and pair, row checks, measurements, indexes), draw entries (one per voter, plain-letter emails, shared addresses allowed), written answers and video presses (one per voter), select and insert only for the server, no access for anon or signed-in browsers, the permanent draw record (update, delete, truncate), account removal, rollback`);
