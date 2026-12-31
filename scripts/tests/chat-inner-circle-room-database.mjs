// The BSC Inner Circle room database check (supabase/migrations/20270226120000_chat_inner_circle_room.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. Only an active 'bsc-inner-circle' entitlement, or being an admin, opens the room: has_room,
//     recipient-eligible and chat_account_rooms agree. A revoked or ended grant closes it again, and a
//     bot opens it only when its allowed_rooms lists it.
//  2. Nobody's other rooms changed.
//  3. It works as a conversation room: a post, a tag that rings only people who can open it, a phone
//     push, the roster, search text, a member's own bot; no live-video notice is copied in or out.
//  4. Rollback refuses while there are messages, then restores the exact earlier definitions; the
//     fingerprints refuse a changed function; applying again gives the same definitions.
import assert from 'node:assert/strict';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-inner-circle-room-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }
const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const all = async (sql, args = []) => (await db.query(sql, args)).rows;
const NAME = '20270226120000_chat_inner_circle_room', ROOM = 'bsc-inner-circle';
const up = await readFile(`${root}supabase/migrations/${NAME}.sql`, 'utf8');
const down = await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`, 'utf8');

const rooms = (await all('select room_slug r from longboard_chat_room_state order by id')).map((x) => x.r);
assert.equal(rooms.at(-1), ROOM);
const account = async (n, keys) => {
  const id = `00000000-0000-4000-8000-00000009820${n}`;
  await db.query('insert into chat_accounts(id) values($1)', [id]);
  await db.query('insert into member_people(email,name,chat_account_id) values($1,$2,$3)', [`room-${n}@example.test`, `Person ${n}`, id]);
  for (const key of keys) await db.query("insert into member_entitlements(person_id,entitlement_key,granted_by) select id,$2,'admin' from member_people where chat_account_id=$1", [id, key]);
  await db.query('select longboard_chat_link_member($1,$2,null)', [id, `Person ${n}`]);
  return id;
};
const CLUB = ['club-room', 'gainers', 'reader'];
const ivy = await account(1, [...CLUB, ROOM]), cal = await account(2, CLUB), sam = await account(3, ['ic']), rocky = await account(4, ['rockwell']);
const scout = (await one("select user_id from longboard_chat_members where display_name='Scout Tester'")).user_id;
const [alice, bob] = people;
await db.query("update profiles set role='admin' where id=$1", [alice.id]);

const opens = async (id) => {
  const has = (await one('select chat_account_has_room($1,$2) yes', [id, ROOM])).yes;
  assert.equal((await one('select chat_account_room_recipient_eligible($1,$2) yes', [id, ROOM])).yes, has);
  assert.equal((await one('select chat_account_rooms($1,array[$2]) r', [id, ROOM])).r.length === 1, has);
  return has;
};
const everyone = { ivy, cal, sam, rocky, scout, alice: alice.id, bob: bob.id };
const who = async () => { const out = []; for (const [name, id] of Object.entries(everyone)) if (await opens(id)) out.push(name); return out; };

// 1. Who can open it.
assert.deepEqual(await who(), ['ivy', 'alice']);
const grant = "update member_entitlements set %s where entitlement_key='bsc-inner-circle'";
await db.exec(grant.replace('%s', "starts_at=now()-interval '2 days',ends_at=now()-interval '1 day'"));
assert.equal(await opens(ivy), false, 'an ended membership closes it');
await db.exec(grant.replace('%s', "ends_at=null,revoked_at=now(),revoked_by='admin'"));
assert.equal(await opens(ivy), false, 'a revoked one too');
await db.exec(grant.replace('%s', 'revoked_at=null,revoked_by=null'));
assert.equal(await opens(ivy), true);
const bot = await one("select account_id,allowed_rooms from chat_bot_accounts limit 1");
if (bot) {
  assert.equal(await opens(bot.account_id), false);
  await db.query('update chat_bot_accounts set allowed_rooms=allowed_rooms||$2::text where account_id=$1', [bot.account_id, ROOM]);
  assert.equal(await opens(bot.account_id), true);
  await db.query('update chat_bot_accounts set allowed_rooms=$2 where account_id=$1', [bot.account_id, bot.allowed_rooms]);
}

// 3. A conversation room.
const guest = async (id) => (await one('select id,display_name from longboard_chat_members where user_id=$1', [id]));
for (const id of [ivy, cal]) await db.query("insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth,preview_mode) values($1,$2,'k','a','message')", [id, `https://web.push.apple.com/${id}`]);
const say = async (id, body) => {
  const m = await guest(id);
  return (await one('insert into longboard_chat_messages(room_slug,guest_id,member_id,author_label,body) values($1,$2,$2,$3,$4) returning id', [ROOM, m.id, m.display_name, body])).id;
};
const tagged = await say(alice.id, `Welcome @${(await guest(ivy)).display_name} and @${(await guest(cal)).display_name}`);
assert.deepEqual((await all('select account_id a from chat_room_mentions where message_id=$1', [tagged])).map((r) => r.a), [ivy], 'a tag rings only someone who can open the room');
assert.equal((await one("select count(*)::int n from chat_push_jobs j join chat_room_mentions n on n.id=j.source_id where n.room_slug=$1", [ROOM])).n, 1);
await say(ivy, 'Thank you');
assert.deepEqual((await one('select chat_room_unread($1,$2::text[]) r', [ivy, [ROOM]])).r.roomMessageCounts, { [ROOM]: 1 });
assert.equal((await one('select count(*)::int n from longboard_chat_embeddings e join longboard_chat_messages m on m.id=e.message_id where m.room_slug=$1', [ROOM])).n, 2, 'both posts are queued for search');
const policy = (await one("select qual from pg_policies where tablename='longboard_chat_messages' and policyname='members read chat messages'")).qual;
assert(!policy.includes(ROOM), 'no browser reads the room directly');

// 4. Rollback, a changed function, and applying again.
const defs = async () => Object.fromEntries((await all(`select proname k, md5(pg_get_functiondef(p.oid)) h from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.prokind='f'
 union all select conname, md5(pg_get_constraintdef(oid)) from pg_constraint where connamespace='public'::regnamespace and contype='c'`)).map((r) => [r.k, r.h]));
const matrix = async () => { const out = {}; for (const [name, id] of Object.entries(everyone)) { out[name] = []; for (const r of rooms.slice(0, -1)) if ((await one('select chat_account_has_room($1,$2) yes', [id, r])).yes) out[name].push(r); } return out; };
const after = await defs(), roomsAfter = await matrix();
await assert.rejects(db.exec(down), /inner_circle_room_has_messages/);
await db.exec('rollback');
await db.query('delete from longboard_chat_messages where room_slug=$1', [ROOM]);
await db.exec('-- once more\n' + down);
const before = await defs();
const changed = Object.keys(after).filter((k) => after[k] !== before[k]).sort();
const listed = [...new Set([...up.matchAll(/^  \('([a-z_]+)','[0-9a-f]{32}'/gm)].map((m) => m[1]))].sort();
assert.deepEqual(changed, listed, 'only the definitions in the file changed');
assert.deepEqual(await matrix(), roomsAfter, "nobody's other rooms changed");
assert.equal((await one('select chat_account_has_room($1,$2) yes', [alice.id, ROOM])).yes, false);
await assert.rejects(db.query('insert into longboard_chat_room_state(id,room_slug) values(28,$1)', [ROOM]), /room_slug_check/);
const fingerprint = up.match(/'chat_ai_writable','([0-9a-f]{32})'/)[1];
await assert.rejects(db.exec(up.replace(fingerprint, '0'.repeat(32))), /unexpected definition for chat_ai_writable/);
await db.exec('rollback');
assert.deepEqual(await defs(), before, 'a refusal changes nothing');
await db.exec('-- again\n' + up);
assert.deepEqual(await defs(), after);
assert.deepEqual(await who(), ['ivy', 'alice']);

// Live video: its own notice stays in the room, and the Webinars notice is not copied in.
await db.query("insert into chat_stage_broadcasts(room_slug,started_at,last_live_at,notice_id) values($1,now(),now(),gen_random_uuid())", [ROOM]).catch((e) => { throw Error(`broadcast: ${e.message}`); });
const copy = async (from, to) => {
  const { notice_id } = await one('select notice_id from chat_stage_broadcasts where room_slug=$1', [from]);
  return (await one("select chat_stage_broadcast_copy_post($1,array[$2],array[gen_random_uuid()],'Live now') r", [notice_id, to])).r.rooms;
};
await db.query("insert into chat_stage_broadcasts(room_slug,started_at,last_live_at,notice_id) values('webinars',now(),now(),gen_random_uuid())");
assert.deepEqual(await copy(ROOM, 'club'), []);
assert.deepEqual(await copy('webinars', ROOM), []);
await db.close();
console.log('PASS BSC Inner Circle room database');
