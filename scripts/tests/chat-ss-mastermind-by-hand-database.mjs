// #580 Hand-given SS Mastermind database check (20261210120000_chat_ss_mastermind_by_hand.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. Active 'ss-mastermind' entitlement (account-matched and email-matched) gives every room
//     and predicate the exact same answer as a verified ShortScout mastermind account, and
//     nothing more (no main, lb-announcements, lb-recordings, admins);
//  2. Downstream functions (room members/count/names, inbox, announcement bell, DMs) agree;
//  3. Bots never get SS Mastermind even if given an 'ss-mastermind' entitlement;
//  4. Expired, future-start, and revoked 'ss-mastermind' entitlements return the exact same
//     answers as a non-member;
//  5. ShortScout tables (chat_shortscout_authorization, chat_shortscout_membership_links,
//     chat_provider_identities) are untouched;
//  6. Rollback drops chat_account_has_ss_mastermind and restores all 5 replaced functions to
//     their exact pre-migration MD5s;
//  7. Pre-flight guards reject drift on each of the 5 functions (and pre-existing predicate)
//     without partial writes;
//  8. Re-apply reproduces exact post-migration MD5s and restores behavior.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-ss-mastermind-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261210120000_chat_ss_mastermind_by_hand';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
// #597 (IC gets Gainers) updated the room access functions after #580: roll it back first so this test checks #580 in its own chain position.
await db.exec(await readFile(`${root}supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261216120000_chat_ic_gets_gainers_reader.down.sql`, 'utf8'));

const ALL_ROOMS = [
  'main', 'social', 'shortscout', 'lb-announcements', 'lb-recordings',
  'ss-announcements', 'ss-recordings', 'gainers', 'whats-new', 'developers',
  'lb-review', 'club', 'runner-watch', 'admins', 'ai-insights', 'webinars',
  'club-recordings', 'rockwell', 'rockwell-announcements', 'public-webinar',
  'ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news', 'options-alerts',
];

const FNS = [
  ['chat_account_has_rockwell', 'b63f588797d2942bca0e14bcc6f31cb7'],
  ['chat_account_has_ic', '0d3e89a6a037c918478447d3bb7eee2b'],
  ['chat_account_has_room', 'ef05a161f0b30d13007ff11832db70a6'],
  ['chat_account_room_recipient_eligible', '225bc495f014aec0f7364e68f1b0730f'],
  ['chat_account_rooms', '36ee85517bfb7154cd89f2d2edd8be5d'],
];

const md5Of = async (fn) =>
  (await one(
    `select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`,
    [fn],
  ))?.h ?? null;

const snapshotFns = async () =>
  Object.fromEntries(
    await Promise.all([
      ...FNS.map(async ([fn]) => [fn, await md5Of(fn)]),
      ['chat_account_has_ss_mastermind', await md5Of('chat_account_has_ss_mastermind')],
    ]),
  );

const shortscoutTablesSnapshot = async () => ({
  auth: await all(`select subject, decision, membership_level from public.chat_shortscout_authorization order by subject`),
  links: await all(`select lb_account_id, source_account_id, subject, revoked_at from public.chat_shortscout_membership_links order by lb_account_id, subject`),
  identities: await all(`select provider, subject, account_id, membership_level from public.chat_provider_identities order by provider, subject`),
});

const afterUp = await snapshotFns();
ok(afterUp.chat_account_has_ss_mastermind, 'chat_account_has_ss_mastermind exists after migration');
const ssBefore = await shortscoutTablesSnapshot();

// Seed synthetic accounts.
const [alice, bob] = people.map((p) => p.id);
const verifiedSS = (await one(`select m.user_id account from longboard_chat_members m where m.display_name='Scout Tester'`)).account;
ok(verifiedSS, 'fixture has verified ShortScout mastermind account');

// Non-boardroom Longboard user (mallory has no boardroom tag; remove any just in case).
const lbHand = people[2].id;
const lbHandEmail = (await one(`select email from profiles where id=$1`, [lbHand])).email;
await db.query(`delete from user_tags where user_id=$1`, [lbHand]);
await db.query(`update profiles set role='user' where id=$1`, [lbHand]);

// Hand-given only account (no Longboard profile, no ShortScout identity/link).
const handOnly = '00000000-0000-4000-8000-000000058001';
await db.query(`insert into chat_accounts(id) values($1)`, [handOnly]);
const handOnlyPerson = (await one(
  `insert into member_people(email, name, chat_account_id) values('hand-only@example.test', 'Hand Only', $1) returning id`,
  [handOnly],
)).id;
const handOnlyGrant = (await one(
  `insert into member_entitlements(person_id, entitlement_key, granted_by, ends_at) values($1, 'ss-mastermind', 'admin', now() + interval '30 days') returning id`,
  [handOnlyPerson],
)).id;
await db.query(`select public.longboard_chat_link_member($1, 'Hand Only', null)`, [handOnly]);

// Email-matched Longboard non-boardroom account (no chat_account_id on member_people).
const lbHandPerson = (await one(
  `insert into member_people(email, name) values($1, 'LB Hand') returning id`,
  [lbHandEmail.toLowerCase()],
)).id;
await db.query(
  `insert into member_entitlements(person_id, entitlement_key, granted_by, ends_at) values($1, 'ss-mastermind', 'admin', now() + interval '30 days')`,
  [lbHandPerson],
);

// Plain non-member (no profile, no ShortScout, no entitlements).
const plainNonMember = '00000000-0000-4000-8000-000000058002';
await db.query(`insert into chat_accounts(id) values($1)`, [plainNonMember]);

// Bot account also given an ss-mastermind entitlement (must NEVER unlock SS).
const botAccount = '00000000-0000-4000-8000-000000058003';
await db.query(`insert into chat_accounts(id) values($1)`, [botAccount]);
await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['gainers'])`, [botAccount]);
const botPerson = (await one(
  `insert into member_people(email, name, chat_account_id) values('bot-ss@example.test', 'Bot SS', $1) returning id`,
  [botAccount],
)).id;
await db.query(
  `insert into member_entitlements(person_id, entitlement_key, granted_by, ends_at) values($1, 'ss-mastermind', 'admin', now() + interval '30 days')`,
  [botPerson],
);

const evalAccount = async (account) => {
  const byRoom = {};
  const byRecipient = {};
  for (const room of ALL_ROOMS) {
    byRoom[room] = (await one(`select public.chat_account_has_room($1,$2) ok`, [account, room])).ok;
    byRecipient[room] = (await one(`select public.chat_account_room_recipient_eligible($1,$2) ok`, [account, room])).ok;
  }
  const list = (await one(`select public.chat_account_rooms($1,$2) rooms`, [account, ALL_ROOMS])).rooms;
  const predicates = await one(`
    select
      public.chat_account_has_ss_mastermind($1, false) as ss,
      public.chat_account_has_ss_mastermind($1, true) as ss_rec,
      public.chat_account_has_rockwell($1, false) as rw,
      public.chat_account_has_rockwell($1, true) as rw_rec,
      public.chat_account_has_ic($1, false) as ic,
      public.chat_account_has_ic($1, true) as ic_rec,
      public.chat_account_has_public_webinar($1, false) as pw,
      public.chat_account_has_public_webinar($1, true) as pw_rec,
      public.chat_account_has_non_public_membership($1) as non_pub
  `, [account]);
  return { byRoom, byRecipient, list, predicates };
};

// 1. Hand-given only matches verified ShortScout mastermind across every room & predicate.
const verifiedRes = await evalAccount(verifiedSS);
const handOnlyRes = await evalAccount(handOnly);
eq(handOnlyRes.byRoom, verifiedRes.byRoom, 'hand-given only chat_account_has_room matches verified mastermind on all 25 rooms');
eq(handOnlyRes.byRecipient, verifiedRes.byRecipient, 'hand-given only chat_account_room_recipient_eligible matches verified mastermind on all 25 rooms');
eq(handOnlyRes.list, verifiedRes.list, 'hand-given only chat_account_rooms matches verified mastermind');
eq(handOnlyRes.predicates, verifiedRes.predicates, 'hand-given only predicates match verified mastermind');
for (const forbidden of ['main', 'lb-announcements', 'lb-recordings', 'admins']) {
  eq(handOnlyRes.byRoom[forbidden], false, `hand-given only does NOT get ${forbidden}`);
}
for (const ssRoom of ['shortscout', 'ss-announcements', 'ss-recordings', 'ai-insights', 'rockwell', 'rockwell-announcements', 'options-alerts', 'ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news', 'social', 'public-webinar']) {
  eq(handOnlyRes.byRoom[ssRoom], true, `hand-given only gets ${ssRoom}`);
}

// Email-matched Longboard non-boardroom account also matches verified mastermind (no boardroom/admin).
const lbHandRes = await evalAccount(lbHand);
eq(lbHandRes.byRoom, verifiedRes.byRoom, 'email-matched LB + ss-mastermind matches verified mastermind on all 25 rooms');
eq(lbHandRes.byRecipient, verifiedRes.byRecipient, 'email-matched LB + ss-mastermind recipient eligibility matches verified mastermind');
eq(lbHandRes.list, verifiedRes.list, 'email-matched LB + ss-mastermind chat_account_rooms matches verified mastermind');
eq(lbHandRes.predicates, verifiedRes.predicates, 'email-matched LB + ss-mastermind predicates match verified mastermind');

// 2. Downstream functions agree (room members, count, names, inbox, announcement bell, DM directory).
const handOnlyMemberId = (await one(`select id from longboard_chat_members where user_id=$1`, [handOnly])).id;
const lbHandMemberId = (await one(`select id from longboard_chat_members where user_id=$1`, [lbHand])).id;

const ssMembers = await all(`select id from public.longboard_chat_room_members($1, 'shortscout', null, '')`, [handOnly]);
ok(ssMembers.some((r) => r.id === handOnlyMemberId), 'hand-given account appears in shortscout room members');
ok(ssMembers.some((r) => r.id === lbHandMemberId), 'email-matched account appears in shortscout room members');
const aiMembers = await all(`select id from public.longboard_chat_room_members_ordered($1, 'ai-insights', '', '{}', null, null, null)`, [handOnly]);
ok(aiMembers.some((r) => r.id === handOnlyMemberId), 'hand-given account appears in ai-insights ordered members');
const ssCount = Number((await one(`select public.longboard_chat_room_member_count($1, 'shortscout') n`, [handOnly])).n);
ok(ssCount >= 3, 'shortscout member count includes hand-given and verified members');
const ssNames = await all(`select id from public.longboard_chat_room_member_names($1, 'shortscout', $2)`, [handOnly, [handOnlyMemberId, lbHandMemberId]]);
eq(ssNames.length, 2, 'shortscout member names resolves both hand-given members');

const dmDir = await all(`select id from public.longboard_chat_dm_directory($1, 'Al')`, [handOnly]);
ok(Array.isArray(dmDir), 'hand-given account can open DM directory');

const inbox = (await one(`select public.chat_activity_inbox($1, $2) r`, [handOnly, ALL_ROOMS])).r;
ok(inbox && typeof inbox === 'object', 'chat_activity_inbox succeeds for hand-given account');

// Admin announcement in ss-announcements notifies handOnly & lbHand.
await db.query(`update profiles set role='admin' where id=$1`, [alice]);
const aliceMemberId = (await one(`select id from longboard_chat_members where user_id=$1`, [alice])).id;
const annId = randomUUID();
await db.query(
  `insert into longboard_chat_messages(id, room_slug, member_id, guest_id, author_label, body) values($1, 'ss-announcements', $2, $2, 'Alice', 'SS notice')`,
  [annId, aliceMemberId],
);
const notified = (await all(`select account_id from chat_room_mentions where message_id=$1`, [annId])).map((r) => r.account_id);
ok(notified.includes(handOnly), 'ss-announcements bell reaches hand-given account');
ok(notified.includes(lbHand), 'ss-announcements bell reaches email-matched account');
ok(!notified.includes(bob), 'ss-announcements bell does NOT reach non-SS LB member');
ok(!notified.includes(botAccount), 'ss-announcements bell does NOT reach bot account');

// 3. Bots NEVER get SS Mastermind.
const botRes = await evalAccount(botAccount);
eq(botRes.predicates.ss, false, 'bot never gets chat_account_has_ss_mastermind (actor)');
eq(botRes.predicates.ss_rec, false, 'bot never gets chat_account_has_ss_mastermind (recipient)');
eq(botRes.predicates.rw, false, 'bot never gets chat_account_has_rockwell');
eq(botRes.predicates.ic, false, 'bot never gets chat_account_has_ic');
eq(botRes.byRoom.shortscout, false, 'bot never gets shortscout room');
eq(botRes.list, ['gainers'], 'bot only gets its listed room');

// 4. Expired, future-start, and revoked entitlements answer identically to plainNonMember.
const nonMemberRes = await evalAccount(plainNonMember);

// 4a. Expired.
await db.query(`update member_entitlements set ends_at = now() - interval '1 second' where id=$1`, [handOnlyGrant]);
const expiredRes = await evalAccount(handOnly);
eq(expiredRes, nonMemberRes, 'expired ss-mastermind answers identically to non-member');

// 4b. Future starts_at.
await db.query(`update member_entitlements set starts_at = now() + interval '1 hour', ends_at = now() + interval '30 days' where id=$1`, [handOnlyGrant]);
const futureRes = await evalAccount(handOnly);
eq(futureRes, nonMemberRes, 'not-yet-started ss-mastermind answers identically to non-member');

// 4c. Restored then revoked.
await db.query(`update member_entitlements set starts_at = now() - interval '1 minute', ends_at = now() + interval '30 days' where id=$1`, [handOnlyGrant]);
eq((await one(`select public.chat_account_has_room($1, 'shortscout') ok`, [handOnly])).ok, true, 'restored ss-mastermind regains shortscout');
await db.query(`update member_entitlements set revoked_at = now(), revoked_by = 'admin' where id=$1`, [handOnlyGrant]);
const revokedRes = await evalAccount(handOnly);
eq(revokedRes, nonMemberRes, 'revoked ss-mastermind answers identically to non-member');

// 5. ShortScout tables untouched.
eq(await shortscoutTablesSnapshot(), ssBefore, 'ShortScout authorization, links, and identities tables untouched');

// 6. Rollback drops predicate and restores every replaced function to exact pre-migration MD5.
await db.exec(down + '\n-- first down');
eq(await md5Of('chat_account_has_ss_mastermind'), null, 'rollback dropped chat_account_has_ss_mastermind');
for (const [fn, expectedMd5] of FNS) {
  eq(await md5Of(fn), expectedMd5, `rollback restored exact MD5 for ${fn}`);
}
eq((await one(`select public.chat_account_has_room($1, 'shortscout') ok`, [lbHand])).ok, false, 'after rollback hand-given grant no longer opens shortscout');
eq((await one(`select public.chat_account_has_room($1, 'shortscout') ok`, [verifiedSS])).ok, true, 'after rollback verified mastermind still opens shortscout');

// 7. Pre-flight MD5 guards reject drift on every replaced function without partial writes.
const stubs = {
  chat_account_has_rockwell: `create or replace function public.chat_account_has_rockwell(p_account uuid, p_recipient boolean default false) returns boolean language sql stable set search_path='' as $f$ select false $f$;`,
  chat_account_has_ic: `create or replace function public.chat_account_has_ic(p_account uuid, p_recipient boolean default false) returns boolean language sql stable set search_path='' as $f$ select false $f$;`,
  chat_account_has_room: `create or replace function public.chat_account_has_room(p_account uuid, p_room text) returns boolean language plpgsql stable set search_path='' as $f$ begin return false; end $f$;`,
  chat_account_room_recipient_eligible: `create or replace function public.chat_account_room_recipient_eligible(p_account uuid, p_room text) returns boolean language sql stable set search_path='' as $f$ select false $f$;`,
  chat_account_rooms: `create or replace function public.chat_account_rooms(p_account uuid, p_rooms text[]) returns text[] language plpgsql stable set search_path='' as $f$ begin return '{}'::text[]; end $f$;`,
};
for (const [fn] of FNS) {
  await db.exec(stubs[fn]);
  await rejects(
    db.exec(`begin;${up}\n-- guard ${fn}\n;commit;`),
    new RegExp(`20261210120000_chat_ss_mastermind_by_hand: ${fn} is not the expected definition`),
    `MD5 guard refuses drifted ${fn}`,
  );
  await db.exec('rollback').catch(() => {});
  eq(await md5Of('chat_account_has_ss_mastermind'), null, `guard failure on ${fn} left no partial predicate`);
  await db.exec(down + `\n-- restore after ${fn}`);
}
// Pre-existing predicate guard.
await db.exec(`create function public.chat_account_has_ss_mastermind(p_account uuid, p_recipient boolean default false) returns boolean language sql stable set search_path='' as $f$ select false $f$;`);
await rejects(
  db.exec(`begin;${up}\n-- guard existing predicate\n;commit;`),
  /chat_account_has_ss_mastermind already exists/,
  'pre-flight guard refuses pre-existing chat_account_has_ss_mastermind',
);
await db.exec('rollback').catch(() => {});
await db.exec(`drop function public.chat_account_has_ss_mastermind(uuid,boolean);`);

// 8. Re-apply reproduces exact post-migration MD5s and restores behavior.
await db.exec(up + '\n-- re-apply');
eq(await snapshotFns(), afterUp, 're-apply reproduces exact post-migration MD5s for all functions');
eq((await one(`select public.chat_account_has_room($1, 'shortscout') ok`, [lbHand])).ok, true, 'after re-apply email-matched ss-mastermind opens shortscout');
eq((await one(`select public.chat_account_has_room($1, 'main') ok`, [lbHand])).ok, false, 'after re-apply email-matched ss-mastermind still does not open main');

console.log(`PASS #580 SS Mastermind by hand database (${checks} checks).`);
process.exit(0);
