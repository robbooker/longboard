// #574 Member managers database check (20261209120000_chat_member_managers.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. chat_member_managers and chat_member_manager_log exist, start empty, have RLS on, no policies;
//  2. anon and authenticated (including a non-manager admin) cannot read or write either table;
//  3. service_role can add/check managers and write/read log rows;
//  4. action check constraint enforces allowed actions;
//  5. deleting a user cascades from chat_member_managers;
//  6. the read-only ShortScout lookup is service-role only and answers for ShortScout sign-ins;
//  7. rollback and re-apply cleanly.
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-member-managers-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261209120000_chat_member_managers';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const [alice, bob, mallory] = people.map((p) => p.id);

// 1. Tables exist, start empty, RLS enabled, zero policies (service_role only).
for (const tbl of ['chat_member_managers', 'chat_member_manager_log']) {
  eq((await one(`select relrowsecurity from pg_class where relname=$1`, [tbl])).relrowsecurity, true, `RLS enabled on ${tbl}`);
  eq((await all(`select policyname from pg_policies where tablename=$1`, [tbl])).length, 0, `no RLS policies on ${tbl}`);
  eq((await one(`select count(*)::int n from public.${tbl}`)).n, 0, `${tbl} starts empty`);
}

// 2. Neither anon nor authenticated (even an admin JWT such as Alice) can read or write either table.
for (const [label, role, sub] of [
  ['anon', 'anon', ''],
  ['authenticated member', 'authenticated', bob],
  ['authenticated admin (non-manager)', 'authenticated', alice],
]) {
  await db.exec(`reset role; set role ${role}`);
  await db.query(`select set_config('request.jwt.claim.sub', $1, false)`, [sub]);
  await rejects(db.query(`select * from public.chat_member_managers`), /permission denied/, `${label} cannot read chat_member_managers`);
  await rejects(db.query(`insert into public.chat_member_managers(user_id) values($1)`, [alice]), /permission denied/, `${label} cannot insert into chat_member_managers`);
  await rejects(db.query(`delete from public.chat_member_managers`), /permission denied/, `${label} cannot delete from chat_member_managers`);
  await rejects(db.query(`select * from public.chat_member_manager_log`), /permission denied/, `${label} cannot read chat_member_manager_log`);
  await rejects(
    db.query(`insert into public.chat_member_manager_log(actor_user_id,action,subject) values($1,'tag_add','boardroom-cohort-1')`, [alice]),
    /permission denied/,
    `${label} cannot insert into chat_member_manager_log`,
  );
}
await db.exec('reset role');
await db.query(`select set_config('request.jwt.claim.sub', '', false)`);

// 3. service_role can manage chat_member_managers and write/read chat_member_manager_log.
await db.exec('set role service_role');
await db.query(`insert into public.chat_member_managers(user_id, added_by) values($1, $1)`, [alice]);
eq((await all(`select user_id from public.chat_member_managers where user_id=$1`, [alice])).length, 1, 'service_role sees manager row');
eq((await all(`select user_id from public.chat_member_managers where user_id=$1`, [bob])).length, 0, 'non-manager has no row');

await db.query(
  `insert into public.chat_member_manager_log(actor_user_id, actor_email, target_user_id, target_email, action, subject, note)
   values($1, 'alice@example.test', $2, 'bob@example.test', 'tag_add', 'boardroom-cohort-1', 'verified payment')`,
  [alice, bob],
);
await db.query(
  `insert into public.chat_member_manager_log(actor_user_id, actor_email, target_user_id, target_email, action, subject, note)
   values($1, 'alice@example.test', $2, 'bob@example.test', 'access_grant', 'rockwell', 'support ticket 42')`,
  [alice, bob],
);
const logs = await all(
  `select action, subject, note from public.chat_member_manager_log where target_user_id=$1 order by created_at asc, id asc`,
  [bob],
);
eq(logs.length, 2, 'two log rows recorded for target');
eq(logs.map((r) => r.action).sort(), ['access_grant', 'tag_add'], 'log actions match');

// 4. Invalid action rejected by check constraint.
await rejects(
  db.query(`insert into public.chat_member_manager_log(actor_user_id, action, subject) values($1, 'make_admin', 'admin')`, [alice]),
  /check constraint/,
  'invalid log action refused',
);
await db.exec('reset role');

// 5. Deleting an auth.users row cascades cleanly from chat_member_managers.
const tempId = '00000000-0000-4000-8000-000000000077';
await db.query(`insert into auth.users(id) values($1)`, [tempId]);
await db.query(`insert into public.chat_member_managers(user_id, added_by) values($1, $2)`, [tempId, alice]);
eq((await one(`select count(*)::int n from public.chat_member_managers where user_id=$1`, [tempId])).n, 1, 'temp manager inserted');
await db.query(`delete from auth.users where id=$1`, [tempId]);
eq((await one(`select count(*)::int n from public.chat_member_managers where user_id=$1`, [tempId])).n, 0, 'deleting auth.users cascades from chat_member_managers');

// 6. The read-only ShortScout lookup: service_role only, and it answers for an account that signs
//    in through ShortScout (no Longboard profile), which begin_chat_shortscout_renewal(account, null)
//    refuses as "invalid" because nobody is signed in as that account.
ok(mallory, 'fixture users loaded');
for (const role of ['anon', 'authenticated']) {
  await db.exec(`reset role; set role ${role}`);
  await rejects(db.query(`select public.chat_member_manager_shortscout($1)`, [alice]), /permission denied/, `${role} cannot call the ShortScout lookup`);
}
await db.exec('reset role; set role service_role');
eq((await one(`select public.chat_member_manager_shortscout($1) v`, [alice])).v, { mode: 'absent' }, 'an account with no ShortScout link reads as absent');
await db.exec('reset role');
const ssAccount = '00000000-0000-4000-8000-000000000574';
const ssSubject = '00000000-0000-4000-8000-000000005740';
await db.query(`insert into public.chat_accounts(id) values($1)`, [ssAccount]);
await db.query(
  `insert into public.chat_provider_identities(provider, subject, account_id, membership_level, verified_at)
   values('shortscout', $1, $2, 'mastermind', now())`,
  [ssSubject, ssAccount],
);
await db.exec('set role service_role');
eq((await one(`select public.begin_chat_shortscout_renewal($1, null) v`, [ssAccount])).v.mode, 'invalid', 'the chat\'s own reader refuses an account nobody is signed in as');
ok((await one(`select public.chat_member_manager_shortscout($1) v`, [ssAccount])).v.mode !== 'absent', 'a linked account never reads as absent');
await db.exec('reset role');
await db.query(
  `insert into public.chat_shortscout_authorization(subject, decision, membership_level, valid_until)
   values($1, 'allow', 'mastermind', now() + interval '1 day')
   on conflict (subject) do update set decision='allow', membership_level='mastermind', valid_until=now() + interval '1 day'`,
  [ssSubject],
);
await db.exec('set role service_role');
const ready = (await one(`select public.chat_member_manager_shortscout($1) v`, [ssAccount])).v;
eq([ready.mode, ready.decision, ready.level], ['ready', 'allow', 'mastermind'], 'a current copy reads as ready, with its level');
eq(ready.binding.subject, ssSubject, 'the answer carries the account\'s ShortScout link');
await db.exec('reset role');
await db.query(`update public.chat_shortscout_authorization set valid_until=now() - interval '1 minute' where subject=$1`, [ssSubject]);
await db.exec('set role service_role');
eq((await one(`select public.chat_member_manager_shortscout($1) v`, [ssAccount])).v.mode, 'unavailable', 'an overdue copy reads as unavailable');
await db.exec('reset role');
eq((await one(`select provolatile from pg_proc where proname='chat_member_manager_shortscout'`)).provolatile, 's', 'the lookup is read-only (stable)');
await db.query(`delete from public.chat_shortscout_authorization where subject=$1`, [ssSubject]);
await db.query(`delete from public.chat_provider_identities where account_id=$1`, [ssAccount]);
await db.query(`delete from public.chat_accounts where id=$1`, [ssAccount]);

// 7. Rollback and re-apply cleanly.
await db.exec(down + '\n-- rollback');
eq((await one(`select to_regproc('public.chat_member_manager_shortscout')::text t`)).t, null, 'rollback drops the ShortScout lookup');
eq((await one(`select to_regclass('public.chat_member_managers')::text t`)).t, null, 'rollback drops chat_member_managers');
eq((await one(`select to_regclass('public.chat_member_manager_log')::text t`)).t, null, 'rollback drops chat_member_manager_log');
await db.exec(up + '\n-- reapply');
eq((await one(`select to_regclass('public.chat_member_managers')::text t`)).t, 'chat_member_managers', 're-apply recreates chat_member_managers');
eq((await one(`select to_regclass('public.chat_member_manager_log')::text t`)).t, 'chat_member_manager_log', 're-apply recreates chat_member_manager_log');

console.log(`chat-member-managers-database: ${checks} checks passed`);
process.exit(0);
