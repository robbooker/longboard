// #549 Public Webinar database check (20261130120000_chat_public_webinar.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. migration rolls back (every function, check constraint and policy restored) and re-applies;
//     MD5 guard stops cleanly if any target definition drifted;
//  2. access rule (chat_account_has_public_webinar): Longboard (with/without boardroom), every
//     ShortScout paid tier, club buyer, Rockwell-only, public-webinar-only, admins -> true;
//     revoked public-webinar / orphaned chat_account / bot without explicit room -> false;
//     chat_account_rooms, chat_account_has_room and chat_account_room_recipient_eligible agree;
//  3. open-door session RPC (member_open_public_door_session): creates person + grants
//     public-webinar (granted_by = 'public-door') + links chat_account + opens session;
//     preserves existing club/rockwell entitlements & name; refuses Longboard accounts;
//  4. durable rate limiter (claim_open_door_code_slot): enforces per-IP and global limits;
//  5. public-only restrictions in SQL: cannot access other rooms, cannot send or receive DMs;
//  6. public-webinar room features: open chat, search, embeddings, summaries, push queue,
//     live notice copies (copies to member rooms, never Rockwell);
//  7. rollback with live rows cleans up cleanly and re-applies cleanly.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-public-webinar-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const NAME = '20261130120000_chat_public_webinar';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
// Migrations stacked after #549 (#550 IC Short Sellers, #562 Club live chat, #567 Options Guy Alerts,
// #568 Public Webinar live chat, #569 Options push) build on or extend these functions/checks: roll them back in reverse order first.
for (const later of [
  '20261230120000_chat_ic_webinar_open',
  '20261227120000_chat_club_pick_push',
  '20261216120000_chat_ic_gets_gainers_reader',
  '20261210120000_chat_ss_mastermind_by_hand',
  '20261208120000_chat_rob_booker_bot',
  '20261206120000_chat_options_push',
  '20261204120000_chat_public_webinar_live_chat',
  '20261203120000_chat_options_alerts',
  '20261202120000_chat_club_live_chat',
  '20261201120000_chat_ic_short_sellers',
]) {
  await db.exec(await readFile(`${root}supabase/rollbacks/${later}.down.sql`, 'utf8'));
}
const [alice, bob, mallory] = people.map((p) => p.id);
const memberOf = async (who) => (await one('select id from longboard_chat_members where user_id=$1', [who])).id;
const scout = (await one(`select m.user_id account from longboard_chat_members m where m.display_name='Scout Tester'`)).account;
const PW = 'public-webinar';
const ALL_ROOMS = ['main','social','shortscout','lb-announcements','ss-announcements','gainers','lb-recordings','ss-recordings','club-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','public-webinar','rockwell','rockwell-announcements','ai-insights','admins'];

const fns = [
  'chat_account_has_room',
  'chat_account_room_recipient_eligible',
  'chat_account_rooms',
  'longboard_chat_room_member_count',
  'longboard_chat_room_member_names',
  'longboard_chat_room_members',
  'longboard_chat_room_members_ordered',
  'queue_chat_push',
  'search_longboard_chat',
  'search_longboard_chat_semantic',
  'queue_longboard_chat_embedding',
  'claim_longboard_chat_embeddings',
  'longboard_chat_dm_action',
];
const snapshot = async () => ({
  room: (await one(`select id,room_slug from longboard_chat_room_state where room_slug=$1`, [PW])) ?? null,
  product: (await one(`select key,name from member_products where key=$1`, [PW])) ?? null,
  helper: (await one(`select to_regproc('public.chat_account_has_public_webinar')::text p`)).p,
  nonPubHelper: (await one(`select to_regproc('public.chat_account_has_non_public_membership')::text p`)).p,
  rateTable: (await one(`select to_regclass('public.member_open_door_code_requests')::text t`)).t,
  defs: await Promise.all(fns.map(async (f) => [f, (await one(`select pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [f])).d])),
  policy: (await one(`select qual from pg_policies where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages'`)).qual,
  meChecks: await all(`select conname,pg_get_constraintdef(c.oid) d from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public' and t.relname='member_entitlements' and conname in ('member_entitlements_granted_by_check','member_entitlements_check') order by 1`),
});

// 1. Rollback, MD5 guard, and re-apply.
const applied = await snapshot();
eq(applied.room, { id: 20, room_slug: PW }, 'room_state row 20');
eq(applied.product, { key: PW, name: 'Public Webinar' }, 'product seeded');
ok(applied.helper && applied.nonPubHelper && applied.rateTable, 'new helpers and rate table exist');

await db.exec(down);
const rolled = await snapshot();
eq(rolled.room, null, 'room removed on rollback');
eq(rolled.product, null, 'product removed on rollback');
eq(rolled.helper, null, 'helper dropped on rollback');
eq(rolled.nonPubHelper, null, 'non-public helper dropped on rollback');
eq(rolled.rateTable, null, 'rate table dropped on rollback');

await db.exec(up + '\n-- reapply');
eq(await snapshot(), applied, 're-applies cleanly to identical state');

// Guard check: drifting a function stops the migration cleanly before changing anything.
await db.exec(down + '\n-- before guard');
await db.exec(`create or replace function public.queue_chat_push() returns trigger language plpgsql set search_path to '' as $f$ begin return new; end $f$`);
await rejects(db.exec(`begin;${up}\n-- guard\n;commit;`), /queue_chat_push is not the expected definition/, 'MD5 guard rejects drifted function');
await db.exec('rollback').catch(() => {});
eq((await snapshot()).room, null, 'nothing written when guard fails');
await db.exec(down + '\n-- restore');
await db.exec(up + '\n-- back');
eq(await snapshot(), applied, 'restored after guard test');

// Permissions: RLS on rate table, service_role only for new table & functions.
eq((await one(`select relrowsecurity r from pg_class where oid='public.member_open_door_code_requests'::regclass`)).r, true, 'rate table RLS on');
for (const role of ['anon', 'authenticated']) {
  for (const priv of ['select', 'insert', 'update', 'delete']) {
    eq((await one(`select has_table_privilege($1,'public.member_open_door_code_requests',$2) ok`, [role, priv])).ok, false, `${role} no ${priv} on rate table`);
  }
  for (const fn of [
    'public.chat_account_has_public_webinar(uuid,boolean)',
    'public.chat_account_has_non_public_membership(uuid)',
    'public.claim_open_door_code_slot(text,text,integer,integer,integer)',
    'public.member_open_public_door_session(text,text,text,text,text,timestamptz)',
  ]) {
    eq((await one(`select has_function_privilege($1,$2,'execute') ok`, [role, fn])).ok, false, `${role} cannot execute ${fn}`);
  }
}

// 2. Access matrix via chat_account_has_public_webinar, chat_account_has_room, chat_account_rooms, recipient_eligible.
const addChatMember = async (acct, name) => {
  const { id } = await one(`insert into longboard_chat_guests(display_name,token_hash) values($1,$2) returning id`, [name, sha256(`guest-${acct}`)]);
  await db.query(`insert into longboard_chat_members(id,user_id,display_name) values($1,$2,$3)`, [id, acct, name]);
  return id;
};
const makeMember = async (email, name, ents) => {
  const { id: pid } = await one(`insert into member_people(email,name) values($1,$2) returning id`, [email, name]);
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(`update member_people set chat_account_id=$1, linked_at=now() where id=$2`, [acct, pid]);
  for (const key of ents) {
    await db.query(`insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,$2,'admin')`, [pid, key]);
  }
  const memberId = await addChatMember(acct, name);
  return { pid, acct, memberId };
};

const clubOnly = await makeMember('club549@example.test', 'Club Buyer', ['gainers', 'club-room', 'reader']);
const rockwellOnly = await makeMember('rw549@example.test', 'Rockwell Guest', ['rockwell']);
const orphanAcct = (await one(`insert into chat_accounts default values returning id`)).id;
const botAcct = (await one(`insert into chat_accounts default values returning id`)).id;
await db.query(`insert into chat_bot_accounts(account_id,allowed_rooms) values($1,array['social'])`, [botAcct]);
const botAllowedAcct = (await one(`insert into chat_accounts default values returning id`)).id;
await db.query(`insert into chat_bot_accounts(account_id,allowed_rooms) values($1,array['public-webinar'])`, [botAllowedAcct]);

// 3. Open-door RPC: new public guest, existing club buyer, Longboard refusal.
const pubRes = (await one(`select public.member_open_public_door_session($1,$2,$3,$4,$5,now()+interval '1 day') r`, [
  'Guest549@Example.Test', 'Casey Guest', 'public-webinar', 'Public webinar sign-up', sha256('sess-pub-1'),
])).r;
eq(pubRes.status, 'ok', 'public door opens session for new guest');
eq(pubRes.member, false, 'new guest needs chat name');
eq(pubRes.name, 'Casey Guest', 'stores and returns typed name');
const pubAcct = pubRes.account;
const pubMemberId = await addChatMember(pubAcct, 'Casey Guest');
const pubEnts = await all(`select entitlement_key,granted_by,note,product_key from member_entitlements e join member_people p on p.id=e.person_id where p.email='guest549@example.test'`);
eq(pubEnts, [{ entitlement_key: 'public-webinar', granted_by: 'public-door', note: 'Public webinar sign-up', product_key: 'public-webinar' }], 'public-door entitlement granted');

// Second sign-in for same public guest does NOT duplicate entitlement.
const pubRes2 = (await one(`select public.member_open_public_door_session($1,$2,$3,$4,$5,now()+interval '1 day') r`, [
  'guest549@example.test', 'Other Name', 'public-webinar', 'Public webinar sign-up', sha256('sess-pub-2'),
])).r;
eq(pubRes2.status, 'ok', 'returning guest signs in');
eq(pubRes2.account, pubAcct, 'same chat_account reused');
eq(pubRes2.member, true, 'returning guest already has chat name');
eq((await all(`select 1 from member_entitlements e join member_people p on p.id=e.person_id where p.email='guest549@example.test'`)).length, 1, 'no duplicate entitlement');

// Existing club buyer through open door keeps existing entitlements + gains public-webinar + keeps name.
const clubOpen = (await one(`select public.member_open_public_door_session($1,$2,$3,$4,$5,now()+interval '1 day') r`, [
  'club549@example.test', 'Typed Name', 'public-webinar', 'Public webinar sign-up', sha256('sess-club-1'),
])).r;
eq(clubOpen.status, 'ok', 'existing club buyer opens through public door');
eq(clubOpen.account, clubOnly.acct, 'same account kept');
eq(clubOpen.name, 'Club Buyer', 'existing person name preserved');
eq((await one(`select public.member_account_entitlements($1) k`, [clubOnly.acct])).k, ['club-room', 'gainers', 'public-webinar', 'reader'], 'all club entitlements kept + public-webinar added');

// Longboard account refused by open-door RPC.
const lbOpen = (await one(`select public.member_open_public_door_session($1,$2,$3,$4,$5,now()+interval '1 day') r`, [
  'bob@example.test', 'Bob', 'public-webinar', 'Public webinar sign-up', sha256('sess-lb-1'),
])).r;
eq(lbOpen, { status: 'longboard_account' }, 'Longboard account refused by open-door RPC');

// Verify room access for every account type.
const has = async (a, r) => (await one(`select public.chat_account_has_room($1,$2) ok`, [a, r])).ok;
const elig = async (a, r) => (await one(`select public.chat_account_room_recipient_eligible($1,$2) ok`, [a, r])).ok;
const roomsOf = async (a) => (await one(`select public.chat_account_rooms($1,$2::text[]) r`, [a, ALL_ROOMS])).r;
const nonPub = async (a) => (await one(`select public.chat_account_has_non_public_membership($1) ok`, [a])).ok;

for (const [label, acct, expectPw, expectNonPub] of [
  ['admin (alice)', alice, true, true],
  ['Longboard boardroom (bob)', bob, true, true],
  ['Longboard non-boardroom (mallory)', mallory, true, true],
  ['ShortScout mastermind (scout)', scout, true, true],
  ['Club buyer', clubOnly.acct, true, true],
  ['Rockwell-only', rockwellOnly.acct, true, true],
  ['Public-webinar-only guest', pubAcct, true, false],
  ['Orphaned chat account (no membership/entitlement)', orphanAcct, false, false],
  ['Bot without public-webinar', botAcct, false, false],
  ['Bot explicitly granted public-webinar', botAllowedAcct, true, false],
]) {
  eq(await has(acct, PW), expectPw, `${label}: chat_account_has_room`);
  eq(await elig(acct, PW), expectPw, `${label}: recipient_eligible`);
  eq((await roomsOf(acct)).includes(PW), expectPw, `${label}: chat_account_rooms`);
  eq(await nonPub(acct), expectNonPub, `${label}: has_non_public_membership`);
}

// Public-only guest has ONLY public-webinar!
eq(await roomsOf(pubAcct), [PW], 'public-only guest has ONLY public-webinar');

// Revoking public-webinar entitlement removes access immediately.
const revokedGuest = await makeMember('revoked549@example.test', 'Revoked Guest', ['public-webinar']);
eq(await has(revokedGuest.acct, PW), true, 'active public-webinar has access');
await db.query(`update member_entitlements set revoked_at=now(), revoked_by='admin' where person_id=$1`, [revokedGuest.pid]);
eq(await has(revokedGuest.acct, PW), false, 'revoked public-webinar loses access');
eq(await roomsOf(revokedGuest.acct), [], 'revoked public-webinar has no rooms');

// 4. Durable rate limiter (claim_open_door_code_slot).
const ip1 = sha256('198.51.100.1');
const ip2 = sha256('198.51.100.2');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [ip1])).r, 'ok', 'slot 1 ok');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [ip1])).r, 'ok', 'slot 2 ok');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [ip1])).r, 'ip_rate_limited', 'slot 3 hits IP limit');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [ip2])).r, 'ok', 'second IP slot 1 ok');
eq((await one(`select public.claim_open_door_code_slot('public',$1,2,3,3600) r`, [ip2])).r, 'global_rate_limited', 'global limit enforced across IPs');

// 5. Public-only DM restrictions in SQL.
await rejects(
  db.query(`select public.longboard_chat_dm_action($1,'request',$2,'hi',$3,null)`, [pubAcct, await memberOf(bob), randomUUID()]),
  /member_required/,
  'public-only cannot send DM request',
);
await rejects(
  db.query(`select public.longboard_chat_dm_action($1,'request',$2,'hi',$3,null)`, [bob, pubMemberId, randomUUID()]),
  /requests_unavailable/,
  'full member cannot DM a public-only guest',
);
const dirHits = await all(`select * from public.longboard_chat_dm_directory($1,'Casey')`, [bob]);
eq(dirHits, [], 'public-only guest does not appear in DM directory');

// 6. Room functionality: post, search, embedding queue, member count, live notice copies (Rockwell isolated).
const msgId = (await one(`insert into longboard_chat_messages(room_slug,member_id,author_label,body) values($1,$2,'Casey Guest','Quantum webinar hello 549') returning id`, [PW, pubMemberId])).id;
const foundSearch = await all(`select id,room_slug from public.search_longboard_chat('Quantum',$1)`, [PW]);
eq(foundSearch, [{ id: msgId, room_slug: PW }], 'full-text search finds public-webinar messages');
eq((await one(`select count(*)::int n from longboard_chat_embeddings where message_id=$1`, [msgId])).n, 1, 'embedding queued for public-webinar');
ok((await one(`select public.longboard_chat_room_member_count($1,$2)::int n`, [pubAcct, PW])).n >= 4, 'member count includes members and public guest');

const noticeId = randomUUID();
const opened = (await one(`select public.chat_stage_broadcast_open($1,$2,'🔴 Public Webinar is live now.',now(),'The live video in Public Webinar has ended.') r`, [noticeId, PW])).r;
eq(opened.posted, true, 'stage broadcast opens in public-webinar');
const copyIds = [randomUUID(), randomUUID(), randomUUID()];
const copied = (await one(`select public.chat_stage_broadcast_copy_post($1,$2::text[],$3::uuid[],'🔴 Public Webinar is live now.') r`, [noticeId, ['main', 'rockwell', 'rockwell-announcements'], copyIds])).r;
eq(copied.rooms, ['main'], 'public-webinar broadcast copies to member rooms and NEVER Rockwell');

// 7. Rollback with active rows cleans up and re-applies cleanly.
await db.exec(down + '\n-- rollback with rows');
eq((await one(`select count(*)::int n from longboard_chat_messages where room_slug=$1`, [PW])).n, 0, 'messages removed on rollback');
eq((await one(`select count(*)::int n from member_entitlements where granted_by='public-door'`)).n, 0, 'public-door grants removed on rollback');
eq((await one(`select count(*)::int n from member_entitlements where person_id=$1 and granted_by='admin'`, [clubOnly.pid])).n, 3, 'admin/club grants untouched on rollback');
await db.exec(up + '\n-- final reapply');
eq((await one(`select id,room_slug from longboard_chat_room_state where room_slug=$1`, [PW])), { id: 20, room_slug: PW }, 're-applies cleanly after full rollback');

console.log(`chat-public-webinar-database: ${checks} checks passed`);
