// #568 Public Webinar database check (20261204120000_chat_public_webinar_live_chat.sql).
// Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  1. migration rolls back cleanly (trigger & functions dropped) and re-applies cleanly;
//     service_role-only EXECUTE grants on chat_public_webinar_live and enforce_chat_public_webinar_post;
//  2. no broadcast: member and public-only guest are refused with public_webinar_closed; admin posts;
//  3. broadcast in another room (webinars, club): chat_public_webinar_live() is false, posts refused;
//  4. live broadcast in public-webinar: member and guest post, reply, edit; real member attaches files;
//     bot account and agent still refused;
//  5. stale broadcast (16 minutes -> false, 14 minutes -> true);
//  6. ended broadcast: new posts, replies, edits refused; deleting one's own post is ALWAYS allowed;
//     un-deleting refused; admin still posts and moderates;
//  7. Longboard Bot live notice open & rewrite still works cleanly (live -> ended -> recording);
//  8. cross-room move and cross-room reply targeting public-webinar refused; club guard untouched;
//  9. final rollback leaves posts in place and re-applies cleanly.
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + `\nexport {db,people};`;
const target = new URL(`.chat-public-webinar-live-chat-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const one = async (sql, args = []) => (await db.query(sql, args)).rows[0];
const file = async (path) => readFile(`${root}/supabase/${path}`, 'utf8');
const sha256 = (s) => createHash('sha256').update(s).digest('hex');

const migration = {
  up: await file('migrations/20261204120000_chat_public_webinar_live_chat.sql'),
  down: await file('rollbacks/20261204120000_chat_public_webinar_live_chat.down.sql'),
};

const [alice, bob, mallory] = people.map((p) => p.id);
const memberOf = async (who) => (await one('select id from longboard_chat_members where user_id=$1', [who])).id;
const [bobMember, malloryMember] = [await memberOf(bob), await memberOf(mallory)];
await db.query(`update profiles set role='admin' where id=$1`, [alice]);
await db.query(`update profiles set role='user' where id=any($1::uuid[])`, [[bob, mallory]]);

// Create a public-webinar-only guest via the open door RPC + chat member row.
const pubRes = (await one(`select public.member_open_public_door_session($1,$2,$3,$4,$5,now()+interval '1 day') r`, [
  'guest568@example.test', 'Casey Guest', 'public-webinar', 'Public webinar sign-up', sha256('sess-568'),
])).r;
assert.equal(pubRes.status, 'ok');
const guestAcct = pubRes.account;
const guestMember = (await one(`insert into longboard_chat_guests(display_name,token_hash) values('Casey Guest',$1) returning id`, [sha256(`guest-${guestAcct}`)])).id;
await db.query(`insert into longboard_chat_members(id,user_id,display_name) values($1,$2,'Casey Guest')`, [guestMember, guestAcct]);

// Create a bot account explicitly listing public-webinar.
const botAcct = (await one(`insert into chat_accounts default values returning id`)).id;
await db.query(`insert into chat_bot_accounts(account_id,allowed_rooms) values($1,array['public-webinar'])`, [botAcct]);
const botMember = (await one(`insert into longboard_chat_guests(display_name,token_hash) values('Bot568',$1) returning id`, [sha256(`bot-${botAcct}`)])).id;
await db.query(`insert into longboard_chat_members(id,user_id,display_name) values($1,$2,'Bot568')`, [botMember, botAcct]);

// Age recent human posts before each send so the send rate limit does not interfere.
const send = async (who, body, reply = null, files = []) => {
  await db.query(
    `update longboard_chat_messages set created_at=created_at-interval '1 hour' where guest_id=(select id from longboard_chat_members where user_id=$1) and created_at>now()-interval '1 hour'`,
    [who],
  );
  return (await one(`select send_chat_room_message($1,'public-webinar',$2,$3,$4::uuid[],$5) r`, [who, body, reply, files, randomUUID()])).r;
};
const change = async (who, id, action, body = null, expected = null, moderator = false) =>
  (await one(`select change_chat_message($1,$2,'public-webinar',$3,$4,$5,$6,null) r`, [who, id, action, body, expected, moderator])).r;
const live = async () => (await one('select public.chat_public_webinar_live() v')).v;
const hasFn = async (name) =>
  (await one(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=$1`, [name])).n === 1;
const hasTrigger = async () =>
  (await one(`select count(*)::int n from pg_trigger where tgname='chat_public_webinar_post_guard' and not tgisinternal`)).n === 1;

let checks = 0;
const eq = (a, b, m) => { assert.deepEqual(a, b, m); checks++; };
const ok = (v, m) => { assert.ok(v, m); checks++; };
const rejects = async (p, re, m) => { await assert.rejects(p, re, m); checks++; };

// 1. Rollback, re-apply, and grants.
eq(await hasFn('chat_public_webinar_live'), true, 'chat_public_webinar_live exists');
eq(await hasFn('enforce_chat_public_webinar_post'), true, 'enforce_chat_public_webinar_post exists');
eq(await hasTrigger(), true, 'trigger exists');
const clubGuardBefore = (await one(`select pg_get_functiondef('public.enforce_chat_club_post'::regproc) d`)).d;
const clubLiveBefore = (await one(`select pg_get_functiondef('public.chat_club_live'::regproc) d`)).d;

await db.exec(migration.down);
eq(await hasFn('chat_public_webinar_live'), false, 'rollback drops chat_public_webinar_live');
eq(await hasFn('enforce_chat_public_webinar_post'), false, 'rollback drops enforce_chat_public_webinar_post');
eq(await hasTrigger(), false, 'rollback drops trigger');

await db.exec(migration.up + '\n-- reapply');
eq(await hasFn('chat_public_webinar_live'), true, 're-apply creates chat_public_webinar_live');
eq(await hasFn('enforce_chat_public_webinar_post'), true, 're-apply creates enforce_chat_public_webinar_post');
eq(await hasTrigger(), true, 're-apply creates trigger');
eq((await one(`select pg_get_functiondef('public.enforce_chat_club_post'::regproc) d`)).d, clubGuardBefore, 'club guard untouched');
eq((await one(`select pg_get_functiondef('public.chat_club_live'::regproc) d`)).d, clubLiveBefore, 'chat_club_live untouched');

for (const fn of ['chat_public_webinar_live', 'enforce_chat_public_webinar_post']) {
  const grants = (await db.query(
    `select grantee from information_schema.routine_privileges where routine_schema='public' and routine_name=$1 and privilege_type='EXECUTE'`,
    [fn],
  )).rows.map((r) => r.grantee);
  ok(grants.includes('service_role'), `${fn}: service_role has EXECUTE`);
  ok(!grants.some((g) => ['PUBLIC', 'anon', 'authenticated'].includes(g)), `${fn}: nobody else has EXECUTE (${grants})`);
}

// 2. No broadcast: member and guest refused; admin still posts.
eq(await live(), false, 'no broadcast -> not live');
await rejects(send(bob, 'too early member'), /public_webinar_closed/, 'member refused with no broadcast');
await rejects(send(guestAcct, 'too early guest'), /public_webinar_closed/, 'guest refused with no broadcast');
const adminPre = await send(alice, 'Welcome everyone! Webinar starts at 7 PM.');
eq(adminPre.status, 'sent', 'admin posts before webinar');
await rejects(send(guestAcct, 'early reply', adminPre.message.id), /public_webinar_closed/, 'guest reply refused before webinar');

// 3. Another room's broadcast does not open Public Webinar.
const otherWebinar = randomUUID();
const otherClub = randomUUID();
await db.query(`insert into chat_stage_broadcasts(notice_id,room_slug,started_at,last_live_at) values($1,'webinars',now(),now())`, [otherWebinar]);
await db.query(`insert into chat_stage_broadcasts(notice_id,room_slug,started_at,last_live_at) values($1,'club',now(),now())`, [otherClub]);
eq(await live(), false, 'webinars + club broadcasts do not open public-webinar');
await rejects(send(bob, 'wrong room member'), /public_webinar_closed/, 'member refused on other room broadcast');
await rejects(send(guestAcct, 'wrong room guest'), /public_webinar_closed/, 'guest refused on other room broadcast');

// 4. Live broadcast in public-webinar (opened via chat_stage_broadcast_open, testing Longboard Bot notice too).
const noticeId = randomUUID();
const opened = (await one(
  `select public.chat_stage_broadcast_open($1,'public-webinar','🔴 Public Webinar is live now.',now(),'The live video in Public Webinar has ended.') r`,
  [noticeId],
)).r;
eq(opened.posted, true, 'Longboard Bot posts live notice');
eq(await live(), true, 'open public-webinar broadcast -> live');

const guestPost = await send(guestAcct, 'Hello from Casey Guest!');
eq(guestPost.status, 'sent', 'guest posts while live');
eq([guestPost.message.room_slug, guestPost.message.member_id, guestPost.message.bot_slug], ['public-webinar', guestMember, null], 'guest post fields');

const memberReply = await send(bob, 'Welcome Casey!', guestPost.message.id);
eq(memberReply.status, 'sent', 'member replies while live');
eq(memberReply.message.member_id, bobMember, 'member reply author');

const guestReply = await send(guestAcct, 'Thanks Bob!', adminPre.message.id);
eq(guestReply.status, 'sent', 'guest replies while live');

const edited = await change(guestAcct, guestPost.message.id, 'edit', 'Hello from Casey Guest! (edited)', guestPost.message.body);
eq(edited.body, 'Hello from Casey Guest! (edited)', 'guest edits own post while live');
await rejects(change(mallory, guestPost.message.id, 'edit', 'not mine', edited.body), /message_forbidden/, 'cannot edit someone else');

// Unlike club, real members keep attachments while live.
const photo = (await one(
  `insert into chat_attachments(member_id,room_slug,filename,mime_type,byte_size,status,upload_path,object_path,sha256) values($1,'public-webinar','chart.png','image/png',1000,'ready','u/chart568.png','o/chart568.png',repeat('b',64)) returning id`,
  [bobMember],
)).id;
const memberWithFile = await send(bob, 'Here is the chart', null, [photo]);
eq(memberWithFile.status, 'sent', 'real member sends attachment while live');

// Bot account & agent refused even while live.
await rejects(send(botAcct, 'bot post while live'), /public_webinar_closed/, 'bot account refused even while live');
const agent = (await one(`insert into chat_agents(owner_id,name,post_rooms,read_rooms) values($1,'PubBot','{developers}','{developers}') returning id`, [bob])).id;
await rejects(
  db.exec(`begin; select set_config('chat.agent_id', '${agent}', true); insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body) values('${bobMember}','${bobMember}','public-webinar','Bob','agent post'); commit;`),
  /public_webinar_closed/,
  'agent-stamped post refused even while live',
);
await db.exec('rollback').catch(() => {});
await rejects(
  db.query(`insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,bot_slug) values($1,$1,'public-webinar','Bob','as bot','longboard')`, [bobMember]),
  /public_webinar_closed/,
  'person cannot forge bot_slug',
);

// 5. Stale broadcast (16 minutes -> false, 14 minutes -> true).
await db.query(`update chat_stage_broadcasts set last_live_at=now()-interval '16 minutes' where notice_id=$1`, [noticeId]);
eq(await live(), false, '16-minute stale broadcast -> false');
await rejects(send(guestAcct, 'stale guest'), /public_webinar_closed/, 'guest refused when stale');
await rejects(send(bob, 'stale member'), /public_webinar_closed/, 'member refused when stale');

await db.query(`update chat_stage_broadcasts set last_live_at=now()-interval '14 minutes' where notice_id=$1`, [noticeId]);
eq(await live(), true, '14-minute broadcast -> still live');

// 6. Ended broadcast + Longboard Bot notice rewrite.
await db.query(`update chat_stage_broadcasts set ended_at=now() where notice_id=$1`, [noticeId]);
await db.query(`select public.chat_stage_notice_rewrite($1,'The live video in Public Webinar has ended. The recording will follow.')`, [noticeId]);
eq(
  (await one(`select body from longboard_chat_messages where id=$1`, [noticeId])).body,
  'The live video in Public Webinar has ended. The recording will follow.',
  'Longboard Bot notice rewrite works after broadcast ends',
);
await db.query(`select public.chat_stage_notice_rewrite($1,'The live video in Public Webinar has ended. Watch the recording: https://youtu.be/dQw4w9WgXcQ')`, [noticeId]);
eq(
  (await one(`select body from longboard_chat_messages where id=$1`, [noticeId])).body,
  'The live video in Public Webinar has ended. Watch the recording: https://youtu.be/dQw4w9WgXcQ',
  'Longboard Bot notice recording rewrite works',
);

eq(await live(), false, 'ended broadcast -> false');
await rejects(send(guestAcct, 'after webinar guest'), /public_webinar_closed/, 'guest refused after end');
await rejects(send(bob, 'after webinar member'), /public_webinar_closed/, 'member refused after end');
await rejects(send(guestAcct, 'late reply', guestPost.message.id), /public_webinar_closed/, 'reply refused after end');
await rejects(change(guestAcct, guestPost.message.id, 'edit', 'late edit', edited.body), /public_webinar_closed/, 'edit refused after end');

// Admin always posts and edits after end.
const adminPost = await send(alice, 'Thanks everyone for joining!');
eq(adminPost.status, 'sent', 'admin posts after end');
const adminEdited = await change(alice, adminPost.message.id, 'edit', 'Thanks everyone for joining! See you next time.', adminPost.message.body);
eq(adminEdited.body, 'Thanks everyone for joining! See you next time.', 'admin edits after end');

// Deleting one's own post is ALWAYS allowed (even after the webinar ends); un-deleting is refused.
const delRes = await change(bob, memberReply.message.id, 'delete');
ok(delRes.deletedId === memberReply.message.id, 'member deletes own reply after webinar');
const delGuest = await change(guestAcct, guestReply.message.id, 'delete');
ok(delGuest.deletedId === guestReply.message.id, 'guest deletes own reply after webinar');
await rejects(
  db.query(`update longboard_chat_messages set deleted_at=null, body='restored' where id=$1`, [guestReply.message.id]),
  /public_webinar_closed/,
  'un-deleting after webinar is refused',
);
await rejects(change(mallory, guestPost.message.id, 'delete', null, null, true), /message_forbidden/, 'non-admin cannot moderate');

// 7. Cross-room move and cross-room reply targeting public-webinar refused.
const socialPost = (await one(
  `select send_chat_room_message($1,'social','Social message',null,'{}'::uuid[],$2) r`,
  [bob, randomUUID()],
)).r;
eq(socialPost.status, 'sent', 'social room unaffected');
await rejects(
  db.query(`update longboard_chat_messages set room_slug='public-webinar' where id=$1`, [socialPost.message.id]),
  /public_webinar_closed/,
  'cannot move post into public-webinar',
);
await rejects(
  db.query(`update longboard_chat_messages set room_slug='social' where id=$1`, [guestPost.message.id]),
  /public_webinar_closed/,
  'cannot move post out of public-webinar',
);
await rejects(
  db.query(`insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,reply_to_id) values($1,$1,'social','Bob','cross-room reply',$2)`, [bobMember, guestPost.message.id]),
  /public_webinar_closed/,
  'cannot reply to public-webinar post from another room',
);

// 8. Final rollback leaves posts in place, restores open posting, and re-applies cleanly.
await db.exec(migration.down + '\n-- final down');
eq(await hasTrigger(), false, 'final rollback removes trigger');
eq((await one(`select body from longboard_chat_messages where id=$1`, [guestPost.message.id])).body, 'Hello from Casey Guest! (edited)', 'posts remain after rollback');
eq((await send(guestAcct, 'open again after rollback')).status, 'sent', 'rollback restores pre-#568 open posting');
await db.exec(migration.up + '\n-- final up');
eq(await hasTrigger(), true, 'final re-apply restores trigger');
await rejects(send(guestAcct, 'closed again after reapply'), /public_webinar_closed/, 're-apply enforces closed again');

console.log(`chat-public-webinar-live-chat-database: ${checks} checks passed`);
