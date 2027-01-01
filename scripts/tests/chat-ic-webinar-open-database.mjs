// IC Short Sellers Webinar open to Longboard members (+ Boardroom, Mastermind, IC) database check
// (supabase/migrations/20261230120000_chat_ic_webinar_open.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. Longboard-only (non-Boardroom) and Longboard Boardroom accounts can open, post, read roster/pins,
//     favorite, and receive notifications/push in 'ic-webinar', and CANNOT open 'ic-chat',
//     'ic-announcements', or 'short-selling-news'.
//  2. IC-only and ShortScout Mastermind (verified & by-hand) accounts remain unchanged (all 4 IC rooms).
//  3. Accounts with nothing, ShortScout non-mastermind, Club-only, Rockwell-only, and Public-webinar-only
//     cannot open 'ic-webinar' and are not recipient-eligible.
//  4. Bots stay restricted to explicit allowed_rooms only (even with a Longboard profile or 'ic' entitlement).
//  5. Admins remain unchanged (all rooms).
//  6. chat_webinar_series and chat_webinar_dates accept 'ic-webinar'.
//  7. Rollback restores exact pre-migration MD5s for all 3 functions, the RLS policy, and both
//     webinar schedule checks, revoking Longboard-only access to 'ic-webinar' without deleting data.
//  8. Pre-flight MD5 guards refuse drift on each guarded object without partial writes.
//  9. Re-apply reproduces exact post-migration MD5s and restores behavior.
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-ic-webinar-open-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

const NAME = '20261230120000_chat_ic_webinar_open';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');
// The Mgmt chat room (20270124120000) redefines the room functions and room-slug checks later; it comes off first.
// Restore the personal AI room reader before checking the earlier room migrations.
await db.exec(await readFile(`${root}supabase/rollbacks/20270304120000_chat_short_seller_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270226120000_chat_inner_circle_room.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270218120000_chat_sol_alerts.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270124120000_chat_mgmt_room.down.sql`, 'utf8'));

const ALL_ROOMS = [
  'main', 'social', 'shortscout', 'lb-announcements', 'lb-recordings',
  'ss-announcements', 'ss-recordings', 'gainers', 'whats-new', 'developers',
  'lb-review', 'club', 'runner-watch', 'admins', 'ai-insights', 'webinars',
  'club-recordings', 'rockwell', 'rockwell-announcements', 'public-webinar',
  'ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news', 'options-alerts',
];

const FNS = [
  ['chat_account_has_room', '3a2c63d18f6c34ffb941b7667601fc4d'],
  ['chat_account_room_recipient_eligible', '327bad4ff8947adc840f9279f4d871dd'],
  ['chat_account_rooms', '8c27c1cb3b09442321a267419b79b9dc'],
];
const BEFORE_POLICY_MD5 = '4ef553ac42971dabed1ee912e7ac4ada';
const BEFORE_CHECK_MD5 = 'da0b0081b1a5c8b284130b6bd802eb6e';

const md5OfFn = async (fn) =>
  (await one(
    `select md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`,
    [fn],
  ))?.h ?? null;

const md5OfPolicy = async () =>
  (await one(
    `select md5(qual) h from pg_policies where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages'`,
  ))?.h ?? null;

const md5OfCheck = async (tbl, name) =>
  (await one(
    `select md5(pg_get_constraintdef(c.oid)) h from pg_constraint c where c.conrelid=('public.'||$1)::regclass and c.conname=$2`,
    [tbl, name],
  ))?.h ?? null;

const snapshot = async () => ({
  fns: Object.fromEntries(await Promise.all(FNS.map(async ([fn]) => [fn, await md5OfFn(fn)]))),
  policy: await md5OfPolicy(),
  seriesCheck: await md5OfCheck('chat_webinar_series', 'chat_webinar_series_room_slug_check'),
  datesCheck: await md5OfCheck('chat_webinar_dates', 'chat_webinar_dates_room_slug_check'),
});

const afterUp = await snapshot();
for (const [fn, beforeMd5] of FNS) {
  ok(afterUp.fns[fn] && afterUp.fns[fn] !== beforeMd5, `${fn} updated by ${NAME}`);
}
ok(afterUp.policy && afterUp.policy !== BEFORE_POLICY_MD5, 'RLS policy updated by migration');
ok(afterUp.seriesCheck && afterUp.seriesCheck !== BEFORE_CHECK_MD5, 'chat_webinar_series check updated');
ok(afterUp.datesCheck && afterUp.datesCheck !== BEFORE_CHECK_MD5, 'chat_webinar_dates check updated');

async function makeLongboardAccount(id, email, name, { role = 'user', boardroom = false } = {}) {
  await db.query(`insert into auth.users(id) values($1)`, [id]);
  await db.query(`insert into public.profiles(id, email, role) values($1, $2, $3)`, [id, email, role]);
  await db.query(`insert into public.chat_accounts(id, longboard_user_id) values($1, $1)`, [id]);
  if (boardroom) {
    await db.query(`insert into public.user_tags(user_id, tag) values($1, 'boardroom-cohort-1')`, [id]);
  }
  const { m } = await one(`select public.longboard_chat_link_member($1, $2, null) m`, [id, name]);
  return { acct: id, mem: m.id };
}

async function makeMemberAccount(email, name, entitlements) {
  const { id: pid } = await one(`insert into member_people(email, name) values($1, $2) returning id`, [email, name]);
  for (const key of entitlements) {
    await db.query(
      `insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`,
      [pid, key],
    );
  }
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(`update member_people set chat_account_id=$1, linked_at=now() where id=$2`, [acct, pid]);
  const { m } = await one(`select public.longboard_chat_link_member($1, $2, null) m`, [acct, name]);
  return { pid, acct, mem: m.id };
}

async function makeShortScoutAccount(level, name) {
  const { id: acct } = await one(`insert into chat_accounts default values returning id`);
  await db.query(
    `insert into chat_provider_identities(provider, subject, account_id, membership_level, verified_at) values('shortscout', $1, $2, $3, now())`,
    [randomUUID(), acct, level],
  );
  const { m } = await one(`select public.longboard_chat_link_member($1, $2, null) m`, [acct, name]);
  return { acct, mem: m.id };
}

// Seed synthetic accounts covering every group.
const lbPlain = await makeLongboardAccount('00000000-0000-4000-8000-000000063001', 'lb-plain@example.test', 'Lana Longboard');
const lbBoardroom = await makeLongboardAccount('00000000-0000-4000-8000-000000063002', 'lb-board@example.test', 'Ben Boardroom', { boardroom: true });
const lbAdmin = await makeLongboardAccount('00000000-0000-4000-8000-000000063003', 'lb-admin@example.test', 'Ada Admin', { role: 'admin' });
const icOnly = await makeMemberAccount('ic-630@example.test', 'Iris IC', ['ic']);
const ssMastermind = await makeShortScoutAccount('mastermind', 'Sam Mastermind');
const ssMastermindByHand = await makeMemberAccount('ss-hand-630@example.test', 'Hank Mastermind', ['ss-mastermind']);
const ssMonthly = await makeShortScoutAccount('monthly', 'Mona Monthly');
const clubOnly = await makeMemberAccount('club-630@example.test', 'Carl Club', ['gainers', 'club-room']);
const rockwellOnly = await makeMemberAccount('rw-630@example.test', 'Rita Rockwell', ['rockwell']);
const publicOnly = await makeMemberAccount('pub-630@example.test', 'Pat Public', ['public-webinar']);
const nobody = (await one(`insert into chat_accounts default values returning id`)).id;

// Bots: one without ic-webinar (even with a Longboard profile & 'ic' entitlement!), one with explicit ic-webinar.
const botNoWebinar = '00000000-0000-4000-8000-000000063010';
await db.query(`insert into auth.users(id) values($1)`, [botNoWebinar]);
await db.query(`insert into public.profiles(id, email, role) values($1, 'bot-no@example.test', 'user')`, [botNoWebinar]);
await db.query(`insert into chat_accounts(id, longboard_user_id) values($1, $1)`, [botNoWebinar]);
await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['short-selling-news'])`, [botNoWebinar]);
const botPerson = (await one(`insert into member_people(email, name, chat_account_id) values('bot-no@example.test', 'Bot No', $1) returning id`, [botNoWebinar])).id;
await db.query(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, 'ic', 'admin')`, [botPerson]);

const botWithWebinar = '00000000-0000-4000-8000-000000063011';
await db.query(`insert into chat_accounts(id) values($1)`, [botWithWebinar]);
await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms) values($1, array['ic-webinar'])`, [botWithWebinar]);

const checkIcRooms = async (account, label, expected) => {
  for (const room of ['ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news']) {
    const want = expected[room];
    eq((await one(`select public.chat_account_has_room($1, $2) ok`, [account, room])).ok, want, `${label}: chat_account_has_room(${room}) === ${want}`);
    eq((await one(`select public.chat_account_room_recipient_eligible($1, $2) ok`, [account, room])).ok, want, `${label}: chat_account_room_recipient_eligible(${room}) === ${want}`);
  }
  const allowed = (await one(`select public.chat_account_rooms($1, $2) rooms`, [account, ALL_ROOMS])).rooms;
  for (const room of ['ic-chat', 'ic-webinar', 'ic-announcements', 'short-selling-news']) {
    eq(allowed.includes(room), expected[room], `${label}: chat_account_rooms includes ${room} === ${expected[room]}`);
  }
};

// 1. Longboard-only and Boardroom: ONLY ic-webinar among the four IC rooms.
await checkIcRooms(lbPlain.acct, 'Longboard-only', {
  'ic-chat': false,
  'ic-webinar': true,
  'ic-announcements': false,
  'short-selling-news': false,
});
await checkIcRooms(lbBoardroom.acct, 'Longboard Boardroom', {
  'ic-chat': false,
  'ic-webinar': true,
  'ic-announcements': false,
  'short-selling-news': false,
});

// 2. IC-only and ShortScout Mastermind (verified & by-hand): all 4 IC rooms unchanged.
for (const [acct, label] of [
  [icOnly.acct, 'IC-only'],
  [ssMastermind.acct, 'SS Mastermind'],
  [ssMastermindByHand.acct, 'SS Mastermind by hand'],
  [lbAdmin.acct, 'Admin'],
]) {
  await checkIcRooms(acct, label, {
    'ic-chat': true,
    'ic-webinar': true,
    'ic-announcements': true,
    'short-selling-news': true,
  });
}

// 3. Uninvited groups: NONE of the four IC rooms (including ic-webinar).
for (const [acct, label] of [
  [ssMonthly.acct, 'SS Monthly'],
  [clubOnly.acct, 'Club-only'],
  [rockwellOnly.acct, 'Rockwell-only'],
  [publicOnly.acct, 'Public-webinar-only'],
  [nobody, 'No membership/entitlement'],
]) {
  await checkIcRooms(acct, label, {
    'ic-chat': false,
    'ic-webinar': false,
    'ic-announcements': false,
    'short-selling-news': false,
  });
}

// 4. Bots: explicit allowed_rooms only.
await checkIcRooms(botNoWebinar, 'Bot without ic-webinar', {
  'ic-chat': false,
  'ic-webinar': false,
  'ic-announcements': false,
  'short-selling-news': true,
});
await checkIcRooms(botWithWebinar, 'Bot with ic-webinar', {
  'ic-chat': false,
  'ic-webinar': true,
  'ic-announcements': false,
  'short-selling-news': false,
});

// 5. Posting, roster, pins, favorites, and push/notifications in ic-webinar for Longboard-only.
const lbMsg = (await one(
  `select public.send_chat_room_message($1, 'ic-webinar', 'Excited for Thursday webinar!', null, '{}'::uuid[], $2) r`,
  [lbPlain.acct, randomUUID()],
)).r;
eq(lbMsg?.status, 'sent', 'Longboard-only can post in ic-webinar');
ok(lbMsg?.message?.id, 'Longboard-only ic-webinar post returned message id');

for (const denied of ['ic-chat', 'ic-announcements', 'short-selling-news']) {
  await rejects(
    db.query(`select * from public.longboard_chat_room_members($1, $2, null, '')`, [lbPlain.acct, denied]),
    /room_access_required/,
    `Longboard-only cannot list members of ${denied}`,
  );
  await rejects(
    db.query(`select * from public.chat_room_message_pins_list($1, $2)`, [lbPlain.acct, denied]),
    /room_forbidden/,
    `Longboard-only cannot read pins of ${denied}`,
  );
  eq(
    (await one(`select public.chat_favorite_target($1, $2, null) r`, [lbPlain.acct, denied])).r,
    null,
    `Longboard-only cannot favorite ${denied}`,
  );
}

const icWebMembers = await all(`select id from public.longboard_chat_room_members($1, 'ic-webinar', null, '')`, [lbPlain.acct]);
ok(icWebMembers.some((r) => r.id === lbPlain.mem), 'Longboard-only appears in ic-webinar room members');
ok(icWebMembers.some((r) => r.id === lbBoardroom.mem), 'Longboard Boardroom appears in ic-webinar room members');
ok(icWebMembers.some((r) => r.id === icOnly.mem), 'IC-only appears in ic-webinar room members');
ok(icWebMembers.some((r) => r.id === ssMastermind.mem), 'SS Mastermind appears in ic-webinar room members');
ok(!icWebMembers.some((r) => r.id === clubOnly.mem), 'Club-only does NOT appear in ic-webinar room members');
ok(!icWebMembers.some((r) => r.id === publicOnly.mem), 'Public-webinar-only does NOT appear in ic-webinar room members');

eq(
  (await one(`select public.chat_favorite_target($1, 'ic-webinar', null) r`, [lbPlain.acct])).r,
  { kind: 'room', room: 'ic-webinar' },
  'Longboard-only can favorite ic-webinar',
);
eq(
  (await one(`select public.chat_favorite_target($1, 'ic-chat', null) r`, [lbPlain.acct])).r,
  null,
  'Longboard-only cannot favorite ic-chat',
);
ok(
  Array.isArray(await all(`select * from public.chat_room_message_pins_list($1, 'ic-webinar')`, [lbPlain.acct])),
  'Longboard-only can read ic-webinar pins',
);

// Push/mention notification eligibility for Longboard-only vs uninvited in ic-webinar.
await db.query(`update longboard_chat_messages set created_at=created_at-interval '10 seconds' where created_at>now()-interval '5 seconds'`);
const icMsg = (await one(
  `select public.send_chat_room_message($1, 'ic-webinar', 'Welcome @Lana Longboard and @Carl Club!', null, '{}'::uuid[], $2) r`,
  [icOnly.acct, randomUUID()],
)).r;
eq(icMsg?.status, 'sent', 'IC-only can post mention in ic-webinar');
const icMsgId = icMsg.message.id;
const notifRows = await all(
  `select id, account_id, room_slug from public.chat_room_mentions where message_id=$1`,
  [icMsgId],
);
ok(notifRows.some((r) => r.account_id === lbPlain.acct && r.room_slug === 'ic-webinar'), 'Longboard-only receives mention notification in ic-webinar');
ok(!notifRows.some((r) => r.account_id === clubOnly.acct), 'Uninvited club-only member receives NO mention notification in ic-webinar');
const lbNotifId = notifRows.find((r) => r.account_id === lbPlain.acct).id;
eq(
  (await one(`select public.chat_push_target('room', $1, $2) t`, [lbNotifId, lbPlain.acct])).t,
  `/chat?room=ic-webinar&thread=${icMsgId}`,
  'Longboard-only gets push target for ic-webinar notification',
);
eq(
  (await one(`select public.chat_push_target('room', $1, $2) t`, [lbNotifId, clubOnly.acct])).t,
  null,
  'Uninvited club-only member gets null push target for ic-webinar',
);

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

// 6. chat_webinar_series and chat_webinar_dates accept 'ic-webinar'.
const { id: seriesId } = await one(
  `insert into public.chat_webinar_series(room_slug, title, weekdays, start_time, duration_minutes, starts_on)
   values('ic-webinar', 'IC Short Sellers Webinar', array[4]::smallint[], '07:15:00', 60, '2026-12-17')
   returning id`,
);
ok(seriesId, 'chat_webinar_series accepts ic-webinar');
const { id: dateId } = await one(
  `insert into public.chat_webinar_dates(room_slug, kind, on_date, start_time, duration_minutes, title)
   values('ic-webinar', 'extra', '2026-12-24', '07:15:00', 60, 'Holiday IC Short Sellers Webinar')
   returning id`,
);
ok(dateId, 'chat_webinar_dates accepts ic-webinar');
// Clean synthetic schedule rows before testing rollback constraint tightening.
await db.query(`delete from public.chat_webinar_dates where id=$1`, [dateId]);
await db.query(`delete from public.chat_webinar_series where id=$1`, [seriesId]);

// 7. Rollback restores exact pre-migration MD5s and old rule, deleting no data.
const msgCountBefore = Number((await one(`select count(*) n from public.longboard_chat_messages`)).n);
await db.exec(down + '\n-- first down');
for (const [fn, expectedBeforeMd5] of FNS) {
  eq(await md5OfFn(fn), expectedBeforeMd5, `rollback restored exact MD5 for ${fn}`);
}
eq(await md5OfPolicy(), BEFORE_POLICY_MD5, 'rollback restored exact MD5 for RLS policy');
eq(await md5OfCheck('chat_webinar_series', 'chat_webinar_series_room_slug_check'), BEFORE_CHECK_MD5, 'rollback restored chat_webinar_series check');
eq(await md5OfCheck('chat_webinar_dates', 'chat_webinar_dates_room_slug_check'), BEFORE_CHECK_MD5, 'rollback restored chat_webinar_dates check');
eq(Number((await one(`select count(*) n from public.longboard_chat_messages`)).n), msgCountBefore, 'rollback deletes no message rows');

eq((await one(`select public.chat_account_has_room($1, 'ic-webinar') ok`, [lbPlain.acct])).ok, false, 'after rollback Longboard-only loses ic-webinar');
eq((await one(`select public.chat_account_room_recipient_eligible($1, 'ic-webinar') ok`, [lbPlain.acct])).ok, false, 'after rollback Longboard-only loses ic-webinar recipient eligibility');
eq((await one(`select public.chat_account_has_room($1, 'ic-webinar') ok`, [lbBoardroom.acct])).ok, false, 'after rollback Boardroom loses ic-webinar');
eq((await one(`select public.chat_account_has_room($1, 'ic-webinar') ok`, [icOnly.acct])).ok, true, 'after rollback IC-only keeps ic-webinar');
eq((await one(`select public.chat_account_has_room($1, 'ic-webinar') ok`, [ssMastermind.acct])).ok, true, 'after rollback SS Mastermind keeps ic-webinar');

// 8. Pre-flight MD5 guards refuse drift on each guarded object without partial writes.
const driftTests = [
  ['chat_account_has_room', `create or replace function public.chat_account_has_room(p_account uuid, p_room text) returns boolean language plpgsql stable set search_path='' as $f$ begin return false; end $f$;`],
  ['chat_account_room_recipient_eligible', `create or replace function public.chat_account_room_recipient_eligible(p_account uuid, p_room text) returns boolean language sql stable set search_path='' as $f$ select false $f$;`],
  ['chat_account_rooms', `create or replace function public.chat_account_rooms(p_account uuid, p_rooms text[]) returns text[] language plpgsql stable set search_path='' as $f$ begin return '{}'::text[]; end $f$;`],
  ['policy "members read chat messages"', `drop policy "members read chat messages" on public.longboard_chat_messages; create policy "members read chat messages" on public.longboard_chat_messages for select to authenticated using (false);`],
  ['chat_webinar_series_room_slug_check', `alter table public.chat_webinar_series drop constraint chat_webinar_series_room_slug_check, add constraint chat_webinar_series_room_slug_check check (room_slug in ('main'));`],
  ['chat_webinar_dates_room_slug_check', `alter table public.chat_webinar_dates drop constraint chat_webinar_dates_room_slug_check, add constraint chat_webinar_dates_room_slug_check check (room_slug in ('main'));`],
];
for (const [label, driftSql] of driftTests) {
  await db.exec(driftSql);
  await rejects(
    db.exec(`begin;${up}\n-- guard ${label}\n;commit;`),
    new RegExp(`${NAME}: ${label.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} is not the expected definition`),
    `MD5 guard refuses drifted ${label}`,
  );
  await db.exec('rollback').catch(() => {});
  await db.exec(down + `\n-- restore after ${label}`);
}

// 9. Re-apply reproduces exact post-migration MD5s and restores behavior.
await db.exec(up + '\n-- re-apply');
eq(await snapshot(), afterUp, 're-apply reproduces exact post-migration MD5s for every object');
eq((await one(`select public.chat_account_has_room($1, 'ic-webinar') ok`, [lbPlain.acct])).ok, true, 'after re-apply Longboard-only regains ic-webinar');
eq((await one(`select public.chat_account_has_room($1, 'ic-chat') ok`, [lbPlain.acct])).ok, false, 'after re-apply Longboard-only still cannot open ic-chat');

console.log(`PASS ic-webinar open database (${checks} checks).`);
process.exit(0);
