// #570 Webinar attendees database check (20261207120000_chat_stage_attendees.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. RLS enabled & service_role only (anon/authenticated denied table and functions);
//  2. join, second seat (no double-count), partial leave, final leave, rejoin (summed seconds);
//  3. stage-broadcast and non-viewer identities ignored;
//  4. missed-leave and missed-join recovered by chat_stage_attendee_sync;
//  5. broadcast close trigger reconciles active attendees with last_seen_at = ended_at;
//  6. public-webinar guest account recorded with sign-up display name (is_admin = false),
//     admin recorded with is_admin = true;
//  7. two broadcasts in one room kept completely apart;
//  8. rollback and re-apply cleanly.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-stage-attendees-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261207120000_chat_stage_attendees';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const [alice, bob] = people.map((p) => p.id);
const memberOf = async (acct) => (await one('select id from longboard_chat_members where user_id=$1', [acct])).id;
const aliceMem = await memberOf(alice);
const bobMem = await memberOf(bob);
const seat = (memId, n) => `${memId}#${n.toString(16).padStart(8, '0')}`;

// 1. Table exists with RLS and service_role only.
eq((await one(`select relrowsecurity from pg_class where relname='chat_stage_attendees'`)).relrowsecurity, true, 'RLS enabled on chat_stage_attendees');
eq((await all(`select policyname from pg_policies where tablename='chat_stage_attendees'`)).length, 0, 'no RLS policies (service_role only)');
for (const role of ['anon', 'authenticated']) {
  await db.exec(`reset role; set role ${role}`);
  await rejects(db.query(`select * from public.chat_stage_attendees`), /permission denied/, `${role} denied table read`);
  await rejects(db.query(`select public.chat_stage_attendee_join('main',$1,null,now())`, [seat(bobMem, 1)]), /permission denied/, `${role} denied join RPC`);
  await rejects(db.query(`select public.chat_stage_attendee_leave('main',$1,now())`, [seat(bobMem, 1)]), /permission denied/, `${role} denied leave RPC`);
  await rejects(db.query(`select public.chat_stage_attendee_sync($1,'{}'::text[],now())`, [randomUUID()]), /permission denied/, `${role} denied sync RPC`);
}
await db.exec('reset role');

// 2. Open broadcast 1 in 'main': join, second seat, partial leave, final leave, rejoin, and close reconciliation.
const b1 = randomUUID();
const t0 = new Date('2026-11-30T15:00:00Z');
const at = (secs) => new Date(t0.getTime() + secs * 1000).toISOString();
const openBroadcast = async (id, room, startedIso) => {
  const res = (await one(`select public.chat_stage_broadcast_open($1,$2,$3,$4,$5) r`, [
    id, room, `🔴 ${room} is live now.`, startedIso, `The live video in ${room} has ended.`,
  ])).r;
  eq(res.posted, true, `broadcast ${id} opened`);
};
await openBroadcast(b1, 'main', at(0));

// stage-broadcast and invalid identities ignored.
eq((await one(`select public.chat_stage_attendee_join('main','stage-broadcast','Live video',$1) ok`, [at(5)])).ok, false, 'stage-broadcast ignored');
eq((await one(`select public.chat_stage_attendee_join('main','bogus','Bogus',$1) ok`, [at(5)])).ok, false, 'invalid identity ignored');

// Bob joins seat 1 at +10s, opens seat 2 at +40s, closes seat 2 at +70s (still watching!), closes seat 1 at +130s (120s watched).
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [seat(bobMem, 1), at(10)])).ok, true, 'Bob joins seat 1');
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [seat(bobMem, 1), at(20)])).ok, true, 'duplicate join on seat 1 is idempotent');
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [seat(bobMem, 2), at(40)])).ok, true, 'Bob opens seat 2');
eq((await one(`select public.chat_stage_attendee_leave('main',$1,$2) ok`, [seat(bobMem, 2), at(70)])).ok, true, 'Bob leaves seat 2');
let bobRow = await one(`select display_name,is_admin,total_seconds,active_seats,active_joined_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq(bobRow.is_admin, false, 'Bob marked non-admin');
eq(bobRow.total_seconds, 0, 'still active on seat 1: not yet finalized');
eq(bobRow.active_seats, [seat(bobMem, 1)], 'only seat 1 remains active');
ok(bobRow.active_joined_at !== null, 'active_joined_at kept while seat 1 open');

eq((await one(`select public.chat_stage_attendee_leave('main',$1,$2) ok`, [seat(bobMem, 1), at(130)])).ok, true, 'Bob leaves seat 1');
bobRow = await one(`select total_seconds,active_seats,active_joined_at,first_joined_at,last_seen_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq(bobRow.total_seconds, 120, 'Bob first stretch = 120s (no double counting across 2 seats)');
eq(bobRow.active_seats, [], 'no active seats after leaving');
eq(bobRow.active_joined_at, null, 'active_joined_at cleared');

// Bob rejoins at +200s and stays until broadcast closes at +500s (+300s => 420s total).
// Alice (admin) joins at +50s and has a missed leave reconciled at broadcast close (+450s total).
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Alice',$2) ok`, [seat(aliceMem, 1), at(50)])).ok, true, 'Alice joins');
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [seat(bobMem, 1), at(200)])).ok, true, 'Bob rejoins');

// Test chat_stage_attendee_sync recovering a missed leave AND missed join mid-broadcast.
// Temporarily sync with only Alice present at +260s -> Bob closes out (+60s => 180s total), then Bob rejoins via sync at +300s.
const activeAfterSync1 = (await one(`select public.chat_stage_attendee_sync($1,$2::text[],$3) n`, [b1, [seat(aliceMem, 1)], at(260)])).n;
eq(activeAfterSync1, 1, 'sync closes Bob whose leave webhook was missed');
bobRow = await one(`select total_seconds,active_joined_at from chat_stage_attendees where notice_id=$1 and account_id=$2`, [b1, bob]);
eq([bobRow.total_seconds, bobRow.active_joined_at], [180, null], 'Bob accumulated 120 + 60 = 180s on missed-leave sync');

const activeAfterSync2 = (await one(`select public.chat_stage_attendee_sync($1,$2::text[],$3) n`, [b1, [seat(aliceMem, 1), seat(bobMem, 1)], at(300)])).n;
eq(activeAfterSync2, 2, 'sync adds Bob back on missed-join');

// Broadcast 1 closes at +500s -> trigger reconciles both Alice (+450s) and Bob (+200s => 380s).
const closed1 = (await one(`select public.chat_stage_broadcast_close($1,$2,$3) ok`, [b1, 'The live video in LB has ended.', at(500)])).ok;
eq(closed1, true, 'broadcast 1 closed');
const rows1 = await all(`select account_id,display_name,is_admin,total_seconds,active_seats,active_joined_at,first_joined_at,last_seen_at from chat_stage_attendees where notice_id=$1 order by display_name`, [b1]);
eq(rows1.length, 2, 'broadcast 1 has 2 attendees');
eq([rows1[0].display_name, rows1[0].is_admin, rows1[0].total_seconds, rows1[0].active_joined_at], ['Alice', true, 450, null], 'Alice reconciled at close: admin, 450s, no longer active');
eq(new Date(rows1[0].last_seen_at).toISOString(), at(500), 'Alice last_seen_at = broadcast ended_at');
eq([rows1[1].display_name, rows1[1].is_admin, rows1[1].total_seconds, rows1[1].active_joined_at], ['Bob', false, 380, null], 'Bob reconciled at close: 120 + 60 + 200 = 380s, no longer active');
eq(new Date(rows1[1].first_joined_at).toISOString(), at(10), 'Bob first_joined_at preserved');
eq(new Date(rows1[1].last_seen_at).toISOString(), at(500), 'Bob last_seen_at = broadcast ended_at');

// 3. Second broadcast in the same room is kept completely apart.
const b2 = randomUUID();
await openBroadcast(b2, 'main', at(1000));
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Bob',$2) ok`, [seat(bobMem, 1), at(1010)])).ok, true, 'Bob joins broadcast 2');
eq((await one(`select public.chat_stage_broadcast_close($1,$2,$3) ok`, [b2, 'The live video in LB has ended.', at(1100)])).ok, true, 'broadcast 2 closed');
eq((await all(`select account_id,total_seconds from chat_stage_attendees where notice_id=$1`, [b2])), [{ account_id: bob, total_seconds: 90 }], 'broadcast 2 has only Bob (90s)');
eq((await all(`select account_id from chat_stage_attendees where notice_id=$1`, [b1])).length, 2, 'broadcast 1 untouched');

// 4. Public webinar guest (sign-up name as display_name, is_admin = false).
const guestPerson = (await one(`insert into member_people(email,name) values('casey-guest@example.test','Casey Webinar Guest') returning id`)).id;
await db.query(`insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,'public-webinar','admin')`, [guestPerson]);
const guestAcct = (await one(`insert into chat_accounts default values returning id`)).id;
await db.query(`update member_people set chat_account_id=$1, linked_at=now() where id=$2`, [guestAcct, guestPerson]);
const guestMem = (await one(`select (public.longboard_chat_link_member($1,'Casey Webinar Guest',null))->>'id' as id`, [guestAcct])).id;
const bPub = randomUUID();
await openBroadcast(bPub, 'public-webinar', at(2000));
eq((await one(`select public.chat_stage_attendee_join('public-webinar',$1,null,$2) ok`, [seat(guestMem, 1), at(2015)])).ok, true, 'public-webinar guest joins');
eq((await one(`select public.chat_stage_broadcast_close($1,$2,$3) ok`, [bPub, 'The live video in Public Webinar has ended.', at(2135)])).ok, true, 'public-webinar closed');
const pubRow = await one(`select display_name,is_admin,total_seconds,active_joined_at from chat_stage_attendees where notice_id=$1`, [bPub]);
eq([pubRow.display_name, pubRow.is_admin, pubRow.total_seconds, pubRow.active_joined_at], ['Casey Webinar Guest', false, 120, null], 'public-webinar guest recorded with sign-up name and 120s');

// 5. Linked-profile merge (#444): moves non-colliding attendance rows and combines colliding
//    broadcast rows (earliest first_joined_at, latest last_seen_at, summed seconds, admin if
//    either, surviving account's display_name), and unmerge restores them cleanly.
await db.exec('reset role');
const ssAcct = (await one(`insert into chat_accounts default values returning id`)).id;
const ssSubj = randomUUID();
await db.query(`insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,'mastermind')`, [ssSubj, ssAcct]);
const ssMem = (await one(`select (public.longboard_chat_link_member($1,'ShortScout Bob',null))->>'id' as id`, [ssAcct])).id;
await db.query(`insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$3)`, [bob, ssAcct, ssSubj]);

// Broadcast bMergeShared: BOTH bob (12:05-12:15, 600s, non-admin) and ssAcct (12:00-12:20, 1200s, admin flag) attended.
const bMergeShared = randomUUID();
await openBroadcast(bMergeShared, 'main', at(3000));
await db.query(
  `insert into chat_stage_attendees(notice_id,account_id,display_name,is_admin,first_joined_at,last_seen_at,total_seconds,active_seats,active_joined_at)
   values ($1,$2,'Bob',false,$3,$4,600,'{}'::text[],null),
          ($1,$5,'ShortScout Bob',true,$6,$7,1200,'{}'::text[],null)`,
  [bMergeShared, bob, at(3300), at(3900), ssAcct, at(3000), at(4200)],
);
await one(`select public.chat_stage_broadcast_close($1,$2,$3) ok`, [bMergeShared, 'The live video in LB has ended.', at(4300)]);

// Broadcast bMergeOnlySs: ONLY ssAcct attended (300s).
const bMergeOnlySs = randomUUID();
await openBroadcast(bMergeOnlySs, 'main', at(5000));
await db.query(
  `insert into chat_stage_attendees(notice_id,account_id,display_name,is_admin,first_joined_at,last_seen_at,total_seconds,active_seats,active_joined_at)
   values ($1,$2,'ShortScout Bob',false,$3,$4,300,'{}'::text[],null)`,
  [bMergeOnlySs, ssAcct, at(5010), at(5310)],
);
await one(`select public.chat_stage_broadcast_close($1,$2,$3) ok`, [bMergeOnlySs, 'The live video in LB has ended.', at(5400)]);

// Verify chat_merge_account_columns classifies chat_stage_attendees.account_id as 'move'.
const mergeCol = await one(`select action from public.chat_merge_account_columns() where table_name='public.chat_stage_attendees'::regclass and column_name='account_id'`);
eq(mergeCol?.action, 'move', 'chat_stage_attendees.account_id classified as move');

const mergeRes = (await one(`select public.chat_merge_next_linked_profile() r`)).r;
ok(mergeRes && mergeRes.mergeId, 'linked profile merge succeeded with chat_stage_attendees');
eq((await all(`select notice_id from chat_stage_attendees where account_id=$1`, [ssAcct])).length, 0, 'merged-away account has zero remaining attendance rows');

const combinedShared = await one(`select display_name,is_admin,first_joined_at,last_seen_at,total_seconds from chat_stage_attendees where notice_id=$1 and account_id=$2`, [bMergeShared, bob]);
eq(combinedShared.display_name, 'Bob', 'combined row keeps surviving account display_name');
eq(combinedShared.is_admin, true, 'combined row has is_admin=true when either was admin');
eq(new Date(combinedShared.first_joined_at).toISOString(), at(3000), 'combined row takes earliest first_joined_at');
eq(new Date(combinedShared.last_seen_at).toISOString(), at(4200), 'combined row takes latest last_seen_at');
eq(combinedShared.total_seconds, 1800, 'combined row sums total_seconds (600 + 1200)');

const movedOnlySs = await one(`select account_id,total_seconds from chat_stage_attendees where notice_id=$1`, [bMergeOnlySs]);
eq([movedOnlySs.account_id, movedOnlySs.total_seconds], [bob, 300], 'non-colliding ShortScout attendance row moved to surviving account');

// Unmerge restores both accounts' original rows verbatim.
const unmerged = (await one(`select public.chat_unmerge_linked_profile($1) r`, [mergeRes.mergeId])).r;
ok(unmerged && unmerged.restored > 0, 'unmerge restored attendance rows');
const bobRestored = await one(`select display_name,is_admin,first_joined_at,last_seen_at,total_seconds from chat_stage_attendees where notice_id=$1 and account_id=$2`, [bMergeShared, bob]);
eq([bobRestored.display_name, bobRestored.is_admin, bobRestored.total_seconds], ['Bob', false, 600], 'unmerge restores surviving row values');
eq([new Date(bobRestored.first_joined_at).toISOString(), new Date(bobRestored.last_seen_at).toISOString()], [at(3300), at(3900)], 'unmerge restores surviving timestamps');
const ssRestoredShared = await one(`select total_seconds,is_admin from chat_stage_attendees where notice_id=$1 and account_id=$2`, [bMergeShared, ssAcct]);
eq([ssRestoredShared.total_seconds, ssRestoredShared.is_admin], [1200, true], 'unmerge restores ShortScout colliding row');
const ssRestoredOnly = await one(`select account_id,total_seconds from chat_stage_attendees where notice_id=$1`, [bMergeOnlySs]);
eq([ssRestoredOnly.account_id, ssRestoredOnly.total_seconds], [ssAcct, 300], 'unmerge restores ShortScout non-colliding row');
ok(ssMem, 'ShortScout member row present');

// 6. Account deletion cascades cleanly to chat_stage_attendees.
const delAcct = (await one(`insert into chat_accounts default values returning id`)).id;
await db.query(
  `insert into chat_stage_attendees(notice_id,account_id,display_name,is_admin,first_joined_at,last_seen_at,total_seconds)
   values ($1,$2,'Temp Viewer',false,$3,$4,45)`,
  [b1, delAcct, at(10), at(55)],
);
await db.query(`delete from chat_accounts where id=$1`, [delAcct]);
eq((await all(`select 1 from chat_stage_attendees where account_id=$1`, [delAcct])).length, 0, 'deleting chat_accounts cascades cleanly to chat_stage_attendees');

// 7. Rollback and re-apply cleanly (also verifies MD5 guards on replaced merge functions!).
await db.exec(down + '\n-- rollback');
eq((await one(`select to_regclass('public.chat_stage_attendees')::text t`)).t, null, 'rollback drops chat_stage_attendees');
eq((await one(`select to_regproc('public.chat_stage_attendee_join')::text p`)).p, null, 'rollback drops attendee functions');
await db.exec(up + '\n-- reapply');
eq((await one(`select to_regclass('public.chat_stage_attendees')::text t`)).t, 'chat_stage_attendees', 're-apply recreates chat_stage_attendees');

console.log(`chat-stage-attendees-database: ${checks} checks passed`);
process.exit(0);
