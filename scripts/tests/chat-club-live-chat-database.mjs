// #562 database check: members chat in Booker Stock Club while a webinar is live in the room, and
// only then. Runs on the full migration chain from the mobile fixture. Synthetic data only.
//  - the migration rolls back (old guard, no chat_club_live) and re-applies cleanly;
//  - no broadcast: a member cannot post (as since #386);
//  - a live club broadcast: members post, reply to each other and edit their own posts, in words
//    only (no files); no reply under a stock-pick card; an agent still never posts; a card never changes;
//  - a broadcast in another room, one whose end was never seen (not seen live for 15 minutes), and
//    an ended one do not open the club;
//  - after the webinar a member cannot post or edit, can still delete their own post, and an admin
//    can remove a member's post (a card is never moderated: the app looks first).
import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.slice(0,source.indexOf('function user(p)'))+`\nexport {db,people};`;
const target=new URL(`.chat-club-live-chat-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db,people;try{({db,people}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
const file=async path=>readFile(`${root}/supabase/${path}`,'utf8');
const migration={up:await file('migrations/20261202120000_chat_club_live_chat.sql'),down:await file('rollbacks/20261202120000_chat_club_live_chat.down.sql')};
const [alice,bob,mallory]=people.map(p=>p.id);
const memberOf=async who=>(await one('select id from longboard_chat_members where user_id=$1',[who])).id;
const [bobMember,malloryMember]=[await memberOf(bob),await memberOf(mallory)];
await db.query(`update profiles set role='admin' where id=$1`,[alice]);
// The send rate limit (1.5 seconds, 30 in 10 minutes) is not what this checks: move earlier posts back.
const send=async(who,body,reply=null,files=[])=>(await db.query(`update longboard_chat_messages set created_at=created_at-interval '1 hour' where guest_id=(select id from longboard_chat_members where user_id=$1) and created_at>now()-interval '1 hour'`,[who]),one(`select send_chat_room_message($1,'club',$2,$3,$4::uuid[],$5) r`,[who,body,reply,files,crypto.randomUUID()]).then(x=>x.r));
const change=(who,id,action,body=null,expected=null,moderator=false)=>one(`select change_chat_message($1,$2,'club',$3,$4,$5,$6,null) r`,[who,id,action,body,expected,moderator]).then(x=>x.r);
const live=async()=>(await one('select public.chat_club_live() v')).v;
const guard=async()=>(await one(`select pg_get_functiondef('public.enforce_chat_club_post'::regproc) d`)).d;
const hasHelper=async()=>(await one(`select count(*)::int n from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname='chat_club_live'`)).n===1;

// #572 (Rob Booker Bot rename) updates enforce_chat_club_post after this migration: roll it back first.
await db.exec(await file('rollbacks/20261208120000_chat_rob_booker_bot.down.sql'));

// 1. The migration rolls back and re-applies.
const applied=await guard();
assert.match(applied,/#562/);assert.equal(await hasHelper(),true);
await db.exec(migration.down);
assert.doesNotMatch(await guard(),/#562/);assert.equal(await hasHelper(),false);
// (The fixture skips SQL it has already run word for word, so a re-run is marked.)
await db.exec(migration.up+'\n-- again');
assert.equal(await guard(),applied,'re-applies cleanly');assert.equal(await hasHelper(),true);
// Only the service role may ask.
const grants=(await db.query(`select grantee from information_schema.routine_privileges where routine_schema='public' and routine_name='chat_club_live' and privilege_type='EXECUTE'`)).rows.map(r=>r.grantee);
assert(grants.includes('service_role'),'the service role asks');
assert(!grants.some(g=>['PUBLIC','anon','authenticated'].includes(g)),`nobody else does: ${grants}`);

// 2. No broadcast: the club is read-only for members.
assert.equal(await live(),false);
await assert.rejects(send(bob,'too early'),/club_read_only/,'a member cannot post with no webinar');

// 3. A broadcast in another room does not open the club.
const other=crypto.randomUUID();
await db.query(`insert into chat_stage_broadcasts(notice_id,room_slug,started_at,last_live_at) values($1,'webinars',now(),now())`,[other]);
assert.equal(await live(),false);
await assert.rejects(send(bob,'wrong room'),/club_read_only/);

// 4. A live club broadcast: members chat, in words.
const notice=crypto.randomUUID();
await db.query(`insert into chat_stage_broadcasts(notice_id,room_slug,started_at,last_live_at) values($1,'club',now(),now())`,[notice]);
assert.equal(await live(),true);
const post=await send(bob,'Good morning from Bob');
assert.equal(post.status,'sent',JSON.stringify(post));
assert.deepEqual([post.message.room_slug,post.message.member_id,post.message.bot_slug],['club',bobMember,null]);
const reply=await send(mallory,'Morning Bob!',post.message.id);
assert.equal(reply.status,'sent',JSON.stringify(reply));
assert.equal(reply.message.member_id,malloryMember);
const edited=await change(bob,post.message.id,'edit','Good morning from Bob (edited)',post.message.body);
assert.equal(edited.body,'Good morning from Bob (edited)');
await assert.rejects(change(mallory,post.message.id,'edit','not mine',edited.body),/message_forbidden/,"never someone else's post");
// Words only: a member's file is refused.
const photo=(await one(`insert into chat_attachments(member_id,room_slug,filename,mime_type,byte_size,status,upload_path,object_path,sha256) values($1,'club','chart.png','image/png',1000,'ready','u/chart.png','o/chart.png',repeat('a',64)) returning id`,[bobMember])).id;
await assert.rejects(send(bob,'',null,[photo]),/club_read_only/,"a member's file is refused");
await assert.rejects(send(bob,'with a chart',null,[photo]),/club_read_only/);
// The cards are as they were; agents still never post.
const card=(await one(`select post_chat_club_pick('2026-11-30','ZZZZ','auto','#1 stock of the day: ZZZZ','{"ticker":"ZZZZ"}'::jsonb) r`)).r;
assert.equal(card.posted,true,'the stock-pick bot still posts');
await assert.rejects(send(bob,'reply to a card',card.messageId),/club_read_only/,'no replies under a stock-pick card');
await assert.rejects(db.query(`update longboard_chat_messages set body='edited card' where id=$1`,[card.messageId]),/club_read_only/,'a card never changes');
await assert.rejects(db.query(`insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body,bot_slug) values($1,$1,'club','Bob','as a bot','club')`,[bobMember]),/club_read_only/,'never a bot-stamped post from a person');
await db.query(`update chat_agent_settings set post_rooms=array_append(post_rooms,'club'),read_rooms=array_append(read_rooms,'club')`);
const agent=(await one(`insert into chat_agents(owner_id,name,post_rooms,read_rooms) values($1,'ClubBot','{club}','{club}') returning id`,[bob])).id;
await assert.rejects(one(`select send_chat_agent_message($1,'club','agent post',null,'{}'::uuid[],$2) r`,[agent,crypto.randomUUID()]),/club_read_only/,"a member's agent cannot post, live or not");
// An admin posts as always.
assert.equal((await send(alice,'Welcome everyone')).status,'sent');

// 5. Its end was never seen (not seen live for 15 minutes): the club closes by itself.
await db.query(`update chat_stage_broadcasts set last_live_at=now()-interval '16 minutes' where notice_id=$1`,[notice]);
assert.equal(await live(),false);
await assert.rejects(send(bob,'stale'),/club_read_only/);
await db.query(`update chat_stage_broadcasts set last_live_at=now()-interval '14 minutes' where notice_id=$1`,[notice]);
assert.equal(await live(),true);

// 6. The webinar ends: read-only for members again.
await db.query(`update chat_stage_broadcasts set ended_at=now() where notice_id=$1`,[notice]);
assert.equal(await live(),false);
await assert.rejects(send(bob,'after the webinar'),/club_read_only/,'a member cannot post once it ends');
await assert.rejects(send(mallory,'late reply',post.message.id),/club_read_only/,'or reply');
await assert.rejects(change(bob,post.message.id,'edit','late edit',edited.body),/club_read_only/,'or edit');
assert.equal((await send(alice,'Thanks for coming')).status,'sent','an admin still posts');
// A member can still take their own post down; an admin can remove a member's post, never a card.
const gone=await change(mallory,reply.message.id,'delete');
assert.ok((await one('select deleted_at from longboard_chat_messages where id=$1',[reply.message.id])).deleted_at,`a member deletes their own post: ${JSON.stringify(gone)}`);
await assert.rejects(change(mallory,post.message.id,'delete',null,null,true),/message_forbidden/,'a member is never a moderator');
await change(alice,post.message.id,'delete',null,null,true);
// (A post with no replies left under it is removed outright; with replies it is marked deleted.)
const removed=await one('select deleted_at from longboard_chat_messages where id=$1',[post.message.id]);
assert.ok(!removed||removed.deleted_at,"an admin removes a member's post");
// (A stock-pick card: the app never asks to moderate one, app/api/chat/message/route.ts. Without
// the moderator's hat an admin is refused here, as since #457.)
await assert.rejects(change(alice,card.messageId,'delete'),/message_forbidden|club_read_only/,'an admin never removes a stock-pick card');
assert.equal((await one('select deleted_at from longboard_chat_messages where id=$1',[card.messageId])).deleted_at,null);

// 7. The rollback leaves the members' posts in place and puts the old guard back.
await db.exec(migration.down+'\n-- again');
assert.doesNotMatch(await guard(),/#562/);
await assert.rejects(send(bob,'after rollback'),/club_read_only/);
await db.exec(migration.up+'\n-- once more');
assert.equal(await guard(),applied);
console.log('chat-club-live-chat-database: ok');
