// Live video in the private Mgmt chat room ('mgmt'): the database side. No migration belongs to this
// check: it proves the functions and rules already on production (chat_stage_broadcasts and its
// functions, chat_stage_attendees, queue_chat_push, the room access functions of
// 20270124120000_chat_mgmt_room.sql) keep a test broadcast there inside the room.
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. A broadcast opens in 'mgmt': its "live now" notice is one message, in that room and no other.
//  2. Its bell entries go only to people who can open the room (the 'mgmt-team' grant). An admin
//     WITHOUT the grant, a Boardroom member, an ordinary member and every bot get none; the host
//     (skipped) gets none. Only those bell entries queue a phone push.
//  3. Nothing else says the room is live: the Stock Club and Public Webinar "live" switches stay off.
//  4. Attendance is recorded for someone watching, and read back only from the room's own rows.
//  5. Ending it rewrites the same message in the same room and takes the bell entries back.
//  6. The room cannot be given a webinar schedule (both schedule tables refuse the slug).
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-mgmt-stage-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db;
try { ({ db } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

let seq = 66000;
async function makeLongboardAccount(email, name, { role = 'user', boardroom = false } = {}) {
  const id = `00000000-0000-4000-8000-0000000${++seq}`;
  await db.query(`insert into auth.users(id) values($1)`, [id]);
  await db.query(`insert into public.profiles(id, email, role) values($1, $2, 'user')`, [id, email]);
  await db.query(`insert into public.chat_accounts(id, longboard_user_id) values($1, $1)`, [id]);
  if (boardroom) await db.query(`insert into public.user_tags(user_id, tag) values($1, 'boardroom-cohort-1')`, [id]);
  const { m } = await one(`select public.longboard_chat_link_member($1, $2, null) m`, [id, name]);
  if (role === 'admin') await db.query(`update public.profiles set role='admin' where id=$1`, [id]);
  return { acct: id, mem: m.id, email };
}
async function grant(email, key) {
  const { id: pid } = await one(
    `insert into member_people(email) values($1) on conflict (email) do update set updated_at=now() returning id`,
    [email],
  );
  await db.query(`insert into member_entitlements(person_id, entitlement_key, granted_by) values($1, $2, 'admin')`, [pid, key]);
}
async function makeBot(email, name, rooms) {
  const bot = await makeLongboardAccount(email, name);
  await db.query(`insert into chat_bot_accounts(account_id, allowed_rooms, can_dm) values($1, $2, true)`, [bot.acct, rooms]);
  return bot;
}
const subscribe = (who, tag) =>
  db.query(`insert into chat_push_subscriptions(account_id, endpoint, p256dh, auth) values($1, $2, 'k', 'a')`, [who.acct, `https://push.example.test/${tag}`]);
const pushJobs = async (who) =>
  (await one(`select count(*)::int n from chat_push_jobs j join chat_push_subscriptions s on s.id=j.subscription_id where s.account_id=$1 and j.kind='room'`, [who.acct])).n;

const rob = await makeLongboardAccount('owner-st@example.test', 'Owen Owner', { role: 'admin', boardroom: true });
const liz = await makeLongboardAccount('liz-st@example.test', 'Lena Mgmt', { role: 'admin' });
const otherAdmin = await makeLongboardAccount('admin-st@example.test', 'Ada Admin', { role: 'admin', boardroom: true });
const boardroom = await makeLongboardAccount('board-st@example.test', 'Ben Boardroom', { boardroom: true });
const plain = await makeLongboardAccount('plain-st@example.test', 'Lana Longboard');
const bot = await makeBot('mgmt-bot-st@bot.example.invalid', 'Mgmt Bot', ['mgmt']);
await grant(rob.email, 'mgmt-team');
await grant(liz.email, 'mgmt-team');
for (const [who, tag] of [[rob, 'rob'], [liz, 'liz'], [otherAdmin, 'ada'], [boardroom, 'ben'], [plain, 'lana'], [bot, 'bot']]) await subscribe(who, `mgmt-stage-${tag}`);

const messagesBefore = (await one(`select count(*)::int n from longboard_chat_messages`)).n;
const mentionsBefore = (await one(`select count(*)::int n from chat_room_mentions`)).n;
const jobsBefore = Object.fromEntries(await Promise.all([rob, liz, otherAdmin, boardroom, plain, bot].map(async (who) => [who.acct, await pushJobs(who)])));

// 1. The broadcast opens: one message, in the room.
const notice = randomUUID();
const LIVE = 'Mgmt chat is live now.';
const ENDED = 'The live video in Mgmt chat has ended.';
const opened = (await one(`select public.chat_stage_broadcast_open($1,'mgmt',$2,now(),$3) r`, [notice, LIVE, ENDED])).r;
eq(opened.posted, true, 'the broadcast opens in the room');
eq(await all(`select room_slug, bot_slug, body from longboard_chat_messages where id=$1`, [notice]), [{ room_slug: 'mgmt', bot_slug: 'longboard', body: LIVE }], 'the notice is a Longboard Bot post in the room');
eq((await one(`select count(*)::int n from longboard_chat_messages`)).n, messagesBefore + 1, 'exactly one message was written anywhere');
eq(await all(`select room_slug from chat_stage_broadcasts where ended_at is null`), [{ room_slug: 'mgmt' }], 'one open broadcast, in the room');
eq((await one(`select count(*)::int n from chat_stage_broadcast_copies where notice_id=$1`, [notice])).n, 0, 'the notice has no copies');

// 2. Bell entries and phone pushes: only people who can open the room, never the host.
const told = (await one(`select public.chat_stage_broadcast_notify($1,$2,500) r`, [notice, rob.acct])).r;
eq(told.done, true, 'the bell entries are written in one page');
const rung = (await all(`select account_id, room_slug from chat_room_mentions where message_id=$1`, [notice]));
eq(rung, [{ account_id: liz.acct, room_slug: 'mgmt' }], 'the only bell entry is for the other holder of the grant');
eq((await one(`select count(*)::int n from chat_room_mentions`)).n, mentionsBefore + 1, 'no bell entry was written for anyone else, in any room');
eq(await pushJobs(liz), jobsBefore[liz.acct] + 1, 'her phone is told');
for (const [who, label] of [[rob, 'the host'], [otherAdmin, 'an admin without the grant'], [boardroom, 'a Boardroom member'], [plain, 'an ordinary member'], [bot, 'the room\'s bot']])
  eq(await pushJobs(who), jobsBefore[who.acct], `${label}: no phone push`);
// Asked again (a retry, another server): nothing new.
eq((await one(`select public.chat_stage_broadcast_notify($1,null,500) r`, [notice])).r, { done: true, added: 0 }, 'a second call adds nothing');

// 3. Nothing else reads as live.
eq((await one(`select public.chat_club_live() v`)).v, false, 'Booker Stock Club is not live');
eq((await one(`select public.chat_public_webinar_live() v`)).v, false, 'Public Webinar is not live');

// 4. Attendance: recorded for a watcher, kept with the room's broadcast.
const seat = (memId, n) => `${memId}#${n.toString(16).padStart(8, '0')}`;
eq((await one(`select public.chat_stage_attendee_join('mgmt',$1,'Lena Mgmt',now()) v`, [seat(liz.mem, 1)])).v, true, 'a watcher in the room is recorded');
eq(await all(`select a.account_id, b.room_slug from chat_stage_attendees a join chat_stage_broadcasts b on b.notice_id=a.notice_id`), [{ account_id: liz.acct, room_slug: 'mgmt' }], 'attendance belongs to the room\'s broadcast');
eq((await one(`select public.chat_stage_attendee_join('main',$1,'Lena Mgmt',now()) v`, [seat(liz.mem, 1)])).v, false, 'no other room has a broadcast to attend');

// 5. Ending: the same message, the same room, the bell entries taken back.
eq((await one(`select public.chat_stage_broadcast_close($1,$2,now()) v`, [notice, ENDED])).v, true, 'the broadcast closes');
eq(await all(`select room_slug, body from longboard_chat_messages where id=$1`, [notice]), [{ room_slug: 'mgmt', body: ENDED }], 'the ended notice is the same message, still in the room');
eq((await one(`select count(*)::int n from longboard_chat_messages`)).n, messagesBefore + 1, 'ending wrote no message anywhere else');
eq((await one(`select count(*)::int n from chat_room_mentions where message_id=$1`, [notice])).n, 0, 'the bell entries are taken back');
eq((await one(`select count(*)::int n from chat_stage_broadcasts where ended_at is null`)).n, 0, 'no broadcast is left open');
// A recording link goes onto that notice, in that room.
eq((await one(`select public.chat_stage_broadcast_recording($1,'mgmt','https://youtu.be/dQw4w9WgXcQ',$2,'admin',false) v`, [notice, `${ENDED} Watch the recording: https://youtu.be/dQw4w9WgXcQ`])).v, true, 'a recording link is added to the notice');
eq((await one(`select public.chat_stage_broadcast_recording($1,'main','https://youtu.be/dQw4w9WgXcQ','x','admin',false) v`, [notice])).v, false, 'the notice cannot be reached through another room');
eq((await one(`select count(*)::int n from longboard_chat_messages`)).n, messagesBefore + 1, 'the recording wrote no message anywhere else');

// 6. No webinar schedule for the room.
await rejects(
  db.query(`insert into chat_webinar_series(room_slug,title,weekdays,start_time,duration_minutes,starts_on) values('mgmt','Private test','{1}','07:00',30,'2026-12-21')`),
  /chat_webinar_series_room_slug_check/,
  'a series cannot be scheduled in the room',
);
await rejects(
  db.query(`insert into chat_webinar_dates(room_slug,kind,on_date,start_time,duration_minutes,title) values('mgmt','extra','2026-12-22','19:00',30,'Private test')`),
  /chat_webinar_dates_room_slug_check/,
  'a one-off date cannot be scheduled in the room',
);

console.log(`chat-mgmt-stage-database: ${checks} checks passed`);
process.exit(0);
