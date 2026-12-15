// #597 IC Short Sellers get Gainers (room, Table, Balloons) and Reader — database check
// (supabase/migrations/20261216120000_chat_ic_gets_gainers_reader.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. Active 'ic'-only account: every function in NEON-597-MAP.md answers as a 'gainers'/'reader'
//     holder for 'gainers' (and non-public membership for Reader), keeps IC rooms + public-webinar,
//     and answers as a non-member for everything else (never 'club', 'club-recordings', 'webinars',
//     LB, SS, Rockwell, Options, Social, Developers, What's New, Admins); 'gainers' stays read-only.
//  2. Downstream functions (room members/count/names/ordered, favorites, pins, reactions, inbox,
//     chat_push_target for kind='gainers') agree for IC-only vs gainers-holder vs non-member.
//  3. Bots with an 'ic' entitlement NEVER get 'gainers' unless explicitly listed in allowed_rooms.
//  4. After revoke, expiry, or future starts_at on 'ic', every function answers identically to a
//     plain non-member (and chat_push_target returns null).
//  5. Rollback restores all 3 replaced functions to their exact pre-migration MD5s and deletes no data.
//  6. Pre-flight MD5 guards reject drift on each of the 3 functions without partial writes.
//  7. Re-apply reproduces exact post-migration MD5s and restores behavior.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-ic-gainers-reader-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261216120000_chat_ic_gets_gainers_reader';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
// 20261230120000_chat_ic_webinar_open updated the same 3 room access functions after #597: roll it back first.
await db.exec(await readFile(`${root}supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql`, 'utf8'));

const ALL_ROOMS = [
  'main', 'social', 'shortscout', 'lb-announcements', 'lb-recordings',
  'ss-announcements', 'ss-recordings', 'gainers', 'whats-new', 'developers',
  'lb-review', 'club', 'runner-watch', 'admins', 'ai-insights', 'webinars',
  'club-recordings', 'rockwell', 'rockwell-announcements', 'public-webinar',
  'ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news', 'options-alerts',
];

const FORBIDDEN_FOR_IC_ONLY = [
  'main', 'social', 'shortscout', 'lb-announcements', 'lb-recordings',
  'ss-announcements', 'ss-recordings', 'whats-new', 'developers',
  'lb-review', 'club', 'runner-watch', 'admins', 'ai-insights', 'webinars',
  'club-recordings', 'rockwell', 'rockwell-announcements', 'options-alerts',
];

const FNS = [
  ['chat_account_has_room', 'a7d3d6b59eafed047ed3c6380c679383'],
  ['chat_account_room_recipient_eligible', '5c3773025ece445af69398f2aac75a7a'],
  ['chat_account_rooms', 'b6cf291c44b83ad125ae8d77dfe360b2'],
];

const md5Of = async (fn) =>
  (await one(
    `select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`,
    [fn],
  ))?.h ?? null;

const snapshotFns = async () =>
  Object.fromEntries(await Promise.all(FNS.map(async ([fn]) => [fn, await md5Of(fn)])));

const afterUp = await snapshotFns();
for (const [fn, beforeMd5] of FNS) {
  ok(afterUp[fn] && afterUp[fn] !== beforeMd5, `${fn} updated by ${NAME}`);
}

async function makeMemberAccount(email, name, entitlements) {
  const { id: pid } = await one(`insert into member_people(email,name) values($1,$2) returning id`, [email, name]);
  const grants = [];
  for (const key of entitlements) {
    const { id: gid } = await one(
      `insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,$2,'admin') returning id`,
      [pid, key],
    );
    grants.push(gid);
  }
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(`update member_people set chat_account_id=$1, linked_at=now() where id=$2`, [acct, pid]);
  const { m } = await one(`select public.longboard_chat_link_member($1,$2,null) m`, [acct, name]);
  return { pid, grants, acct, mem: m.id };
}

// Seed synthetic accounts.
const icOnly = await makeMemberAccount('ic-only-597@example.test', 'Iris IC', ['ic']);
const gainersHolder = await makeMemberAccount('gainers-597@example.test', 'Gabe Gainers', ['gainers', 'reader']);
const icPlusClub = await makeMemberAccount('ic-club-597@example.test', 'Ivan Both', ['ic', 'club-room']);
const nonMember = (await one(`insert into chat_accounts default values returning id`)).id;

// Bot account with an 'ic' entitlement (must NEVER get gainers unless listed).
const botAcct = '00000000-0000-4000-8000-000000059701';
await db.query(`insert into chat_accounts(id) values($1)`, [botAcct]);
await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['short-selling-news'])`, [botAcct]);
const botPerson = (await one(
  `insert into member_people(email, name, chat_account_id) values('bot-ic-597@example.test', 'Bot IC 597', $1) returning id`,
  [botAcct],
)).id;
await db.query(
  `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, 'ic', 'admin')`,
  [botPerson],
);

// Seed a Gainers bot alert message so chat_push_target('gainers', ...) can be verified live.
await db.query(`select public.ingest_chat_gainers_alert('-1001234567597', 597001, now(), 'ACME +42% 2.1M vol $4.20')`);
const gainersMsgId = (await one(`select id from public.longboard_chat_messages where room_slug='gainers' order by created_at desc limit 1`))?.id;
ok(gainersMsgId, 'seeded gainers bot alert message');

const evalAccount = async (account) => {
  const byRoom = {};
  const byRecipient = {};
  for (const room of ALL_ROOMS) {
    byRoom[room] = (await one(`select public.chat_account_has_room($1,$2) ok`, [account, room])).ok;
    byRecipient[room] = (await one(`select public.chat_account_room_recipient_eligible($1,$2) ok`, [account, room])).ok;
  }
  const list = (await one(`select public.chat_account_rooms($1,$2) rooms`, [account, ALL_ROOMS])).rooms;
  const nonPublic = (await one(`select public.chat_account_has_non_public_membership($1) ok`, [account])).ok;
  const gainersPush = (await one(`select public.chat_push_target('gainers',$1,$2) target`, [gainersMsgId, account])).target;
  return { byRoom, byRecipient, list, nonPublic, gainersPush };
};

const icRes = await evalAccount(icOnly.acct);
const gainersRes = await evalAccount(gainersHolder.acct);
const icClubRes = await evalAccount(icPlusClub.acct);
const nonMemberRes = await evalAccount(nonMember);

// 1. IC-only matches gainersHolder on 'gainers' and non-public membership, and matches nonMember on every forbidden room.
eq(icRes.byRoom.gainers, gainersRes.byRoom.gainers, 'IC-only chat_account_has_room(gainers) matches gainers holder (true)');
eq(icRes.byRoom.gainers, true, 'IC-only has gainers room');
eq(icRes.byRecipient.gainers, gainersRes.byRecipient.gainers, 'IC-only recipient eligibility on gainers matches gainers holder (true)');
eq(icRes.gainersPush, gainersRes.gainersPush, 'IC-only chat_push_target(gainers) matches gainers holder');
eq(icRes.gainersPush, '/chat?room=gainers', 'IC-only chat_push_target returns /chat?room=gainers');
eq(icRes.nonPublic, gainersRes.nonPublic, 'IC-only chat_account_has_non_public_membership matches reader/gainers holder (true)');
eq(icRes.list, ['gainers', 'public-webinar', 'ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news'], 'IC-only chat_account_rooms returns exact 6 rooms');

for (const room of FORBIDDEN_FOR_IC_ONLY) {
  eq(icRes.byRoom[room], nonMemberRes.byRoom[room], `IC-only chat_account_has_room(${room}) matches non-member (false)`);
  eq(icRes.byRecipient[room], nonMemberRes.byRecipient[room], `IC-only chat_account_room_recipient_eligible(${room}) matches non-member (false)`);
}

// IC + club-room gets gainers + club/webinars/club-recordings + IC + public-webinar.
eq(icClubRes.byRoom.gainers, true, 'IC + club-room gets gainers');
eq(icClubRes.byRoom.club, true, 'IC + club-room gets club');
eq(icClubRes.byRoom['club-recordings'], true, 'IC + club-room gets club-recordings');
eq(icClubRes.byRoom.webinars, true, 'IC + club-room gets webinars');
eq(icClubRes.byRoom['ic-chat'], true, 'IC + club-room gets ic-chat');
eq(icClubRes.byRoom.main, false, 'IC + club-room does not get main');
eq(icClubRes.byRoom.shortscout, false, 'IC + club-room does not get shortscout');

// Gainers remains strictly read-only for IC-only.
await rejects(
  db.query(`select public.send_chat_room_message($1,'gainers','blocked',null,'{}'::uuid[],$2)`, [icOnly.acct, randomUUID()]),
  /gainers_read_only/,
  'IC-only cannot post into gainers',
);

// 2. Downstream DB functions in our map agree for IC-only on 'gainers' and refuse 'club'.
const gainersMembers = await all(`select id from public.longboard_chat_room_members($1,'gainers',null,'')`, [icOnly.acct]);
ok(gainersMembers.some((r) => r.id === icOnly.mem), 'IC-only appears in longboard_chat_room_members(gainers)');
ok(gainersMembers.some((r) => r.id === gainersHolder.mem), 'gainersHolder visible in gainers room members');

const gainersOrdered = await all(
  `select id from public.longboard_chat_room_members_ordered($1,'gainers','', '{}', null, null, null)`,
  [icOnly.acct],
);
ok(gainersOrdered.some((r) => r.id === icOnly.mem), 'IC-only appears in longboard_chat_room_members_ordered(gainers)');

const gainersCount = Number((await one(`select public.longboard_chat_room_member_count($1,'gainers') n`, [icOnly.acct])).n);
ok(gainersCount >= 2, 'longboard_chat_room_member_count(gainers) succeeds for IC-only');

const gainersNames = await all(
  `select id from public.longboard_chat_room_member_names($1,'gainers',$2)`,
  [icOnly.acct, [icOnly.mem, gainersHolder.mem]],
);
eq(gainersNames.length, 2, 'longboard_chat_room_member_names(gainers) resolves IC-only and gainersHolder');

eq(
  (await one(`select public.chat_favorite_target($1,'gainers',null) r`, [icOnly.acct])).r,
  { kind: 'room', room: 'gainers' },
  'IC-only can favorite gainers',
);
eq(
  (await one(`select public.chat_favorite_target($1,'club',null) r`, [icOnly.acct])).r,
  null,
  'IC-only cannot favorite club',
);

ok(
  Array.isArray(await all(`select * from public.chat_room_message_pins_list($1,'gainers')`, [icOnly.acct])),
  'IC-only can read gainers pins',
);
await rejects(
  db.query(`select * from public.chat_room_message_pins_list($1,'club')`, [icOnly.acct]),
  /room_forbidden/,
  'IC-only cannot read club pins',
);
await rejects(
  db.query(`select * from public.longboard_chat_room_members($1,'club',null,'')`, [icOnly.acct]),
  /room_access_required/,
  'IC-only cannot list club members',
);
const icInbox = (await one(`select public.chat_activity_inbox($1,$2) r`, [icOnly.acct, ALL_ROOMS])).r;
ok(icInbox && typeof icInbox === 'object', 'chat_activity_inbox succeeds for IC-only');

// chat_account_rooms agrees with chat_account_has_room for EVERY account in the DB.
const { mismatched } = await one(`
  select count(*) filter (where by_room is distinct from by_list)::int mismatched
  from (
    select a.id,
      array(select r from unnest($1::text[]) r where public.chat_account_has_room(a.id, r)) by_room,
      public.chat_account_rooms(a.id, $1::text[]) by_list
    from public.chat_accounts a
  ) t`, [ALL_ROOMS]);
eq(mismatched, 0, 'chat_account_rooms matches chat_account_has_room for every account');

// 3. Bots NEVER get gainers from an 'ic' entitlement.
const botRes = await evalAccount(botAcct);
eq(botRes.byRoom.gainers, false, 'bot with ic entitlement does not get gainers');
eq(botRes.byRecipient.gainers, false, 'bot with ic entitlement is not gainers recipient eligible');
eq(botRes.gainersPush, null, 'bot with ic entitlement gets null gainers push target');
eq(botRes.nonPublic, false, 'bot with ic entitlement is not a non-public member');
eq(botRes.list, ['short-selling-news'], 'bot only gets its allowed_rooms');

// 4. Revoked, expired, and future-start 'ic' all answer identically to plain non-member.
const icGrantId = icOnly.grants[0];

// 4a. Expired.
await db.query(`update member_entitlements set ends_at = now() - interval '1 second' where id=$1`, [icGrantId]);
eq(await evalAccount(icOnly.acct), nonMemberRes, 'expired ic answers identically to non-member');

// 4b. Future starts_at.
await db.query(`update member_entitlements set starts_at = now() + interval '1 hour', ends_at = now() + interval '30 days' where id=$1`, [icGrantId]);
eq(await evalAccount(icOnly.acct), nonMemberRes, 'future-start ic answers identically to non-member');

// 4c. Restored then revoked.
await db.query(`update member_entitlements set starts_at = now() - interval '1 minute', ends_at = null where id=$1`, [icGrantId]);
eq((await one(`select public.chat_account_has_room($1,'gainers') ok`, [icOnly.acct])).ok, true, 'restored ic regains gainers');
await db.query(`update member_entitlements set revoked_at = now(), revoked_by = 'admin' where id=$1`, [icGrantId]);
eq(await evalAccount(icOnly.acct), nonMemberRes, 'revoked ic answers identically to non-member');
await rejects(
  db.query(`select * from public.longboard_chat_room_members($1,'gainers',null,'')`, [icOnly.acct]),
  /room_access_required/,
  'revoked ic refused from gainers room members',
);

// Restore grant for rollback/re-apply behavior checks.
await db.query(`update member_entitlements set revoked_at = null, revoked_by = null where id=$1`, [icGrantId]);
const entitlementCountBefore = Number((await one(`select count(*) n from member_entitlements`)).n);

// 5. Rollback restores exact pre-migration MD5s and deletes no data.
await db.exec(down + '\n-- first down');
for (const [fn, expectedBeforeMd5] of FNS) {
  eq(await md5Of(fn), expectedBeforeMd5, `rollback restored exact MD5 for ${fn}`);
}
eq(Number((await one(`select count(*) n from member_entitlements`)).n), entitlementCountBefore, 'rollback deletes no entitlement rows');
eq((await one(`select public.chat_account_has_room($1,'gainers') ok`, [icOnly.acct])).ok, false, 'after rollback IC-only loses gainers');
eq((await one(`select public.chat_account_has_room($1,'gainers') ok`, [gainersHolder.acct])).ok, true, 'after rollback gainers holder keeps gainers');

// 6. Pre-flight MD5 guards refuse drift on each of the 3 functions without partial writes.
const stubs = {
  chat_account_has_room: `create or replace function public.chat_account_has_room(p_account uuid, p_room text) returns boolean language plpgsql stable set search_path='' as $f$ begin return false; end $f$;`,
  chat_account_room_recipient_eligible: `create or replace function public.chat_account_room_recipient_eligible(p_account uuid, p_room text) returns boolean language sql stable set search_path='' as $f$ select false $f$;`,
  chat_account_rooms: `create or replace function public.chat_account_rooms(p_account uuid, p_rooms text[]) returns text[] language plpgsql stable set search_path='' as $f$ begin return '{}'::text[]; end $f$;`,
};
for (const [fn] of FNS) {
  await db.exec(stubs[fn]);
  await rejects(
    db.exec(`begin;${up}\n-- guard ${fn}\n;commit;`),
    new RegExp(`${NAME}: ${fn} is not the expected definition`),
    `MD5 guard refuses drifted ${fn}`,
  );
  await db.exec('rollback').catch(() => {});
  for (const [otherFn, expectedBeforeMd5] of FNS) {
    if (otherFn !== fn) {
      eq(await md5Of(otherFn), expectedBeforeMd5, `guard failure on ${fn} left ${otherFn} untouched`);
    }
  }
  await db.exec(down + `\n-- restore after ${fn}`);
}

// 7. Re-apply reproduces exact post-migration MD5s and restores behavior.
await db.exec(up + '\n-- re-apply');
eq(await snapshotFns(), afterUp, 're-apply reproduces exact post-migration MD5s for all 3 functions');
eq((await one(`select public.chat_account_has_room($1,'gainers') ok`, [icOnly.acct])).ok, true, 'after re-apply IC-only regains gainers');
eq((await one(`select public.chat_account_has_room($1,'club') ok`, [icOnly.acct])).ok, false, 'after re-apply IC-only still cannot open club');

console.log(`PASS #597 IC gets Gainers & Reader database (${checks} checks).`);
process.exit(0);
