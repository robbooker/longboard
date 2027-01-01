// #541 database check: the two Rockwell rooms (20261129120000_chat_rockwell_rooms.sql). Runs on the
// full migration chain from the mobile fixture. Synthetic data only.
//  1. the migration rolls back (every changed function, check and the policy exactly as they were)
//     and re-applies; a changed function stops it before anything is made; every existing room's
//     access answers are the same with and without it;
//  2. who can open the rooms (one rule, public.chat_account_has_rockwell, the same answer for both
//     rooms and from all three access functions): a member with the LB chat (the 'main' room's own
//     rule), a ShortScout mastermind member, a member granted the 'rockwell' entitlement, an admin;
//     not a Longboard profile outside the Boardroom, a ShortScout member of another paid tier, a
//     Booker Stock Club buyer, a buyer of something else,
//     an unknown account, someone whose grant was taken back or has ended, or a bot account;
//  3. Rockwell: chat is open (post, reply, react, edit, delete your own); an ordinary post writes no
//     bell entry and no phone push; an @name and a reply do, unless the room is muted; search finds
//     a post; nothing of it is found from another room's search;
//  4. Rockwell Announcements: admins post and reply, members read and react and cannot post, edit or
//     reply; a new post writes a bell entry for each member of the room and for nobody else, and no
//     phone push; "Mentions only" quiets it;
//  5. the live notice: posted in Rockwell; its one silent copy goes to Rockwell Announcements and
//     the database refuses every other room, whatever is asked; bell entries and phone pushes only
//     for people who can open the room; the end and the recording reach the copy; a Webinars
//     broadcast is never copied into either Rockwell room; no other room holds a word of it;
//  6. the rollback with rows: the rooms go with everything in them; grants are kept and work again
//     when the migration is re-applied.
import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.slice(0,source.indexOf('function user(p)'))+`\nexport {db,people};`;
const target=new URL(`.chat-rockwell-rooms-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db,people;try{({db,people}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
const all=async(sql,args=[])=>(await db.query(sql,args)).rows;
let checks=0;
const eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;};
const ok=(v,m)=>{assert.ok(v,m);checks++;};
const rejects=async(p,re,m)=>{await assert.rejects(p,re,m);checks++;};
const NAME='20261129120000_chat_rockwell_rooms';
const up=await readFile(`${root}supabase/migrations/${NAME}.sql`,'utf8');
const down=await readFile(`${root}supabase/rollbacks/${NAME}.down.sql`,'utf8');
// The Mgmt chat room (20270124120000) redefines the room functions and room-slug checks later; it comes off first.
// Restore the personal AI room reader before checking the earlier room migrations.
await db.exec(await readFile(`${root}supabase/rollbacks/20270304120000_chat_short_seller_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270226120000_chat_inner_circle_room.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270218120000_chat_sol_alerts.down.sql`, 'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20270124120000_chat_mgmt_room.down.sql`, 'utf8'));
// #580 (SS Mastermind by hand), #572 (Rob Booker Bot), #569 (Options push), #567 (Options Guy Alerts), #550 (IC Short Sellers) and #549 (Public Webinar) changed functions and checks after this migration: roll them back first.
await db.exec(await readFile(`${root}supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261227120000_chat_club_pick_push.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261216120000_chat_ic_gets_gainers_reader.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261210120000_chat_ss_mastermind_by_hand.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261208120000_chat_rob_booker_bot.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261206120000_chat_options_push.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261203120000_chat_options_alerts.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261201120000_chat_ic_short_sellers.down.sql`,'utf8'));
await db.exec(await readFile(`${root}supabase/rollbacks/20261130120000_chat_public_webinar.down.sql`,'utf8'));
const [alice,bob,mallory]=people.map(p=>p.id);
const memberOf=async who=>(await one('select id from longboard_chat_members where user_id=$1',[who])).id;
const scout=(await one(`select m.user_id account from longboard_chat_members m where m.display_name='Scout Tester'`)).account;
const R='rockwell',A='rockwell-announcements',BOTH=[R,A];
const ROOMS=['main','social','shortscout','lb-announcements','ss-announcements','gainers','lb-recordings','ss-recordings','club-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','ai-insights','admins'];
const FUNCTIONS=['chat_account_has_room','chat_account_room_recipient_eligible','chat_account_rooms','longboard_chat_room_member_count','longboard_chat_room_member_names','longboard_chat_room_members','longboard_chat_room_members_ordered','queue_chat_push','search_longboard_chat','search_longboard_chat_semantic','queue_longboard_chat_embedding','claim_longboard_chat_embeddings','notify_chat_announcement','enforce_chat_announcement_writer','change_chat_message','record_chat_room_mentions','chat_activity_counts','chat_activity_inbox','chat_stage_broadcast_copy_post'];
const CHECKS=['longboard_chat_room_slug_check','chat_room_reads_room_slug_check','chat_favorites_room_slug_check','chat_conversation_pins_room_slug_check','chat_room_notification_levels_room_slug_check','chat_login_requests_return_room_check','chat_attachments_room_slug_check','chat_room_mentions_room_slug_check','chat_room_summary_cache_room_slug_check','chat_summary_deliveries_room_slug_check'];
const has=async(account,room)=>(await one('select public.chat_account_has_room($1,$2) ok',[account,room])).ok;
const eligible=async(account,room)=>(await one('select public.chat_account_room_recipient_eligible($1,$2) ok',[account,room])).ok;
const listed=async(account,rooms)=>(await one('select public.chat_account_rooms($1,$2::text[]) r',[account,rooms])).r;
const both=async(account,room)=>[await has(account,room),await eligible(account,room),(await listed(account,[room])).includes(room)];
const rule=async account=>{const r=await one('select public.chat_account_has_rockwell($1) acting,public.chat_account_has_rockwell($1,true) told',[account]);return [r.acting,r.told];};
const state=async()=>({
 functions:Object.fromEntries((await all(`select p.proname,pg_get_functiondef(p.oid) d from pg_proc p join pg_namespace n on n.oid=p.pronamespace where n.nspname='public' and p.proname=any($1) order by 1`,[[...FUNCTIONS,'chat_account_has_rockwell']])).map(r=>[r.proname,r.d])),
 checks:Object.fromEntries((await all(`select conname,pg_get_constraintdef(oid) d from pg_constraint where connamespace='public'::regnamespace and conname=any($1) order by 1`,[CHECKS])).map(r=>[r.conname,r.d])),
 policy:(await one(`select qual from pg_policies where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages'`)).qual,
 room:(await one(`select count(*)::int n from longboard_chat_room_state where (room_slug='rockwell' and id=18) or (room_slug='rockwell-announcements' and id=19)`)).n,
 product:(await all(`select p.key,p.name,e.entitlement_key from member_products p left join member_product_entitlements e on e.product_key=p.key where p.key='rockwell'`)),
});
// Every existing room's answers for the fixture's people (the admin, two members, an SS member).
const access=async()=>{const out={};for(const who of [alice,bob,mallory,scout])for(const room of ROOMS)out[`${who}:${room}`]=await both(who,room);
 for(const who of [alice,bob,scout])out[`${who}:list`]=await listed(who,ROOMS);return out;};

// 1. The migration rolls back and re-applies.
const applied=await state(),accessWith=await access();
eq(applied.room,2,'room 18 is Rockwell, 19 its announcement room');
eq(applied.product,[{key:'rockwell',name:'Rockwell',entitlement_key:'rockwell'}],'the key an admin grants is in the grant menu');
eq((await all(`select stripe_id from member_product_stripe_ids where product_key='rockwell'`)).length,0,'nothing sells it');
eq(Object.keys(applied.functions).length,FUNCTIONS.length+1);
for(const name of CHECKS)ok(applied.checks[name].includes("'rockwell'::text"),`${name} accepts Rockwell`);
for(const name of CHECKS)eq(applied.checks[name].includes("'rockwell-announcements'::text"),!name.includes('summary'),`${name}: the announcement room`);
for(const name of FUNCTIONS.slice(0,12))ok(applied.functions[name].includes("'rockwell'"),`${name} knows Rockwell`);
for(const name of [...FUNCTIONS.slice(0,7),...FUNCTIONS.slice(12,18)])ok(applied.functions[name].includes("'rockwell-announcements'"),`${name} knows the announcement room`);
for(const name of FUNCTIONS.slice(7,12))ok(!applied.functions[name].includes('rockwell-announcements'),`${name}: an announcement room sends nothing to phones and is not searched`);
for(const name of FUNCTIONS.slice(0,3))ok(applied.functions[name].includes('public.chat_account_has_rockwell(p_account'),`${name} asks the one rule`);
// The rule is in the one function and nowhere else: no room function names the entitlement or repeats the rule.
for(const name of FUNCTIONS)ok(!/'rockwell'\)\s*$/m.test(applied.functions[name].split('\n').filter(line=>line.includes('member_account_has_entitlement')).join('\n')),`${name} does not repeat the rule`);
ok(applied.functions.chat_account_has_rockwell.includes(`member_account_has_entitlement(p_account,'rockwell')`),'the rule reads the entitlement');
ok(!/rockwell/.test((await one(`select pg_get_functiondef('public.chat_agent_rooms'::regproc) d`)).d),'agents are not offered either room');
ok(!/rockwell/.test(applied.policy.split(' OR ').slice(1).join(' OR ')),'the direct-read policy names the rooms for admins only');
ok(/'rockwell'::text, 'rockwell-announcements'::text\]\)\)\) OR/.test(applied.policy),'(and does name them for admins)');
await db.exec(down);
const before=await state();
eq(before.room,0);eq(before.product,[]);eq(before.functions.chat_account_has_rockwell,undefined);
for(const name of CHECKS)ok(!/rockwell/.test(before.checks[name]),`${name} as before`);
for(const name of FUNCTIONS)ok(!/rockwell|#541/.test(before.functions[name]),`${name} as before`);
ok(!/rockwell/.test(before.policy),'the policy as before');
eq(await has(bob,R),false,'without the migration there is no such room');
eq(await access(),accessWith,'every existing room answers the same with and without the migration');
// The migration's own check accepts what the rollback left: exactly the definitions it was written against.
await db.exec(up+'\n-- again');
eq(await state(),applied,'re-applies cleanly');
// A function that is not the expected one stops the migration before anything is made.
await db.exec(down+'\n-- twice');
const pushBefore=(await state()).functions.queue_chat_push;
await db.exec(`create or replace function public.queue_chat_push() returns trigger language plpgsql set search_path to '' as $f$ begin return new; end $f$`);
await rejects(db.exec(`begin;${up}\n-- on a changed function\n;commit;`),/queue_chat_push is not the expected definition/);
await db.exec('rollback').catch(()=>{});
eq([(await state()).room,(await state()).product.length,(await state()).functions.chat_account_has_rockwell],[0,0,undefined],'nothing was left behind');
await db.exec(pushBefore);
await db.exec(up+'\n-- and back');
eq(await state(),applied);
// Applying it twice is refused, not half done.
await rejects(db.exec(`begin;${up}\n-- twice over\n;commit;`),/is not the expected definition|already exists/);
await db.exec('rollback').catch(()=>{});
eq(await state(),applied);
// Service role only.
for(const role of ['anon','authenticated'])
 eq((await one(`select has_function_privilege($1,'public.chat_account_has_rockwell(uuid,boolean)','execute') f`,[role])).f,false,`${role} cannot ask the rule`);
eq((await one(`select has_function_privilege('service_role','public.chat_account_has_rockwell(uuid,boolean)','execute') f`)).f,true);

// 2. Who can open the rooms.
const account=async()=>{const id=crypto.randomUUID();await db.query('insert into chat_accounts(id) values($1)',[id]);return id;};
const buyer=async(email,keys)=>{const id=await account();
 const person=(await one(`insert into member_people(email,chat_account_id) values($1,$2) returning id`,[email,id])).id;
 for(const key of keys)await db.query(`insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,$2,'admin')`,[person,key]);
 return {account:id,person};};
const tier=async level=>{const id=await account();await db.query(`insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$1,$2)`,[id,level]);return id;};
const profile=async(email,tags=[])=>{const id=crypto.randomUUID();await db.query('insert into auth.users values($1)',[id]);await db.query(`insert into profiles values($1,$2,'user')`,[id,email]);
 await db.query('insert into chat_accounts(id,longboard_user_id) values($1,$1) on conflict(id) do update set longboard_user_id=excluded.longboard_user_id',[id]);
 for(const tag of tags)await db.query('insert into user_tags(user_id,tag) values($1,$2)',[id,tag]);return id;};
const grantee=await buyer('rockwell-only@example.test',['rockwell']);
const clubOnly=await buyer('club-only@example.test',['club-room']);
const gainersBuyer=await buyer('gainers-buyer@example.test',['gainers','reader','club-room']);
const readerOnly=await buyer('reader-only@example.test',['reader']);
const monthly=await tier('monthly'),annual=await tier('annual'),lifetime=await tier('lifetime'),lapsed=await account();
const plain=await profile('plain-profile@example.test');
// The LB chat is the 'main' room's own rule. A chat account of another id tied to a Longboard profile
// in the Boardroom (a linked sign-in) has it; one tied to a profile outside the Boardroom does not;
// nor does a profile with the tag whose chat account row is not tied back to it (as for 'main').
const tied=crypto.randomUUID(),tiedTo=await profile('tied-profile@example.test',['boardroom-cohort-2']);
await db.query('update chat_accounts set longboard_user_id=null where id=$1',[tiedTo]);
await db.query('insert into chat_accounts(id,longboard_user_id) values($1,$2)',[tied,tiedTo]);
const tiedOutside=crypto.randomUUID(),tiedOutsideTo=await profile('tied-outside@example.test',['boardroom-cohort-3']);
await db.query('update chat_accounts set longboard_user_id=null where id=$1',[tiedOutsideTo]);
await db.query('insert into chat_accounts(id,longboard_user_id) values($1,$2)',[tiedOutside,tiedOutsideTo]);
const YES=[true,true,true],NO=[false,false,false];
// (Mallory's tag is cohort 3: a Longboard profile outside the Boardroom, with no LB room.)
eq([await has(bob,'main'),await has(mallory,'main'),await has(plain,'main')],[true,false,false],'(Bob is in the Boardroom; Mallory and a plain profile are not)');
eq([await has(scout,'shortscout'),await has(monthly,'shortscout')],[true,false],'(only the mastermind has the SS room)');
const people2=[
 [bob,YES,'a Longboard member in the Boardroom'],
 [tied,YES,'a chat account tied to a Longboard profile in the Boardroom'],
 [mallory,NO,'a Longboard profile outside the Boardroom (cohort 3)'],
 [plain,NO,'a Longboard profile with no cohort tag at all'],
 [tiedOutside,NO,'a chat account tied to a Longboard profile outside the Boardroom'],
 [tiedTo,NO,'a tagged profile whose own chat account row is not tied to it (the LB room says no too)'],
 [scout,YES,'a ShortScout mastermind member'],
 [grantee.account,YES,'a member granted the rockwell entitlement and nothing else'],
 [alice,YES,'an admin'],
 [monthly,NO,'a ShortScout monthly member'],[annual,NO,'a ShortScout annual member'],[lifetime,NO,'a ShortScout lifetime member'],
 [clubOnly.account,NO,'a Booker Stock Club buyer (club-room)'],
 [gainersBuyer.account,NO,'a Booker Stock Club buyer (gainers, reader, club-room)'],
 [readerOnly.account,NO,'a buyer of something else'],
 [lapsed,NO,'a chat account with no membership at all'],
 [crypto.randomUUID(),NO,'an unknown account'],
 [null,NO,'nobody (signed out)'],
];
for(const [who,answer,name] of people2){
 for(const room of BOTH)eq(await both(who,room),answer,`${name}: ${room}`);
 if(who)eq((await listed(who,[...ROOMS,...BOTH])).filter(room=>BOTH.includes(room)),answer[0]?BOTH:[],`${name}: both or neither in the list`);
 // The rule itself (it is asked after the admin and bot rules, so an admin is not its business).
 if(who!==alice)eq(await rule(who),[answer[0],answer[0]],`${name}: the rule`);
}
// Everyone refused above who is a member of something still has Webinars: Rockwell is narrower.
for(const who of [mallory,plain,monthly,annual,lifetime,clubOnly.account,gainersBuyer.account])eq(await has(who,'webinars'),true,'(they have Webinars)');
// The LB side is the LB room's answer, account by account, from both access functions.
for(const who of [bob,mallory,plain,tied,tiedOutside,tiedTo,lapsed,clubOnly.account])
 eq(await both(who,R),[await has(who,'main'),await eligible(who,'main'),(await listed(who,['main'])).includes('main')],'without the SS chat or a grant, Rockwell is exactly the LB room');
// A profile outside the Boardroom gets the rooms the day it gets the tag, and loses them with it.
await db.query(`insert into user_tags(user_id,tag) values($1,'boardroom-cohort-1')`,[plain]);
eq([await both(plain,R),await both(plain,A),await both(plain,'main')],[YES,YES,YES],'with the cohort tag');
await db.query(`delete from user_tags where user_id=$1`,[plain]);
eq([await both(plain,R),await both(plain,A),await both(plain,'main')],[NO,NO,NO],'and without it again');
// A grant opens the rooms for a profile outside the Boardroom (by its Longboard email, the #384 rule).
const outsideGrant=(await one(`insert into member_people(email) values('plain-profile@example.test') returning id`)).id;
await db.query(`insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,'rockwell','admin')`,[outsideGrant]);
eq([await both(plain,R),await both(plain,'main')],[YES,NO],'a granted profile outside the Boardroom has Rockwell and still no LB room');
await db.query(`update member_entitlements set revoked_at=now(),revoked_by='admin' where person_id=$1`,[outsideGrant]);
eq(await both(plain,R),NO,'taken back');
// The SS room's own rule: the mastermind, whichever way the membership is read.
eq(await rule(scout),[true,true]);
await db.query(`update chat_provider_identities set membership_level='annual' where account_id=$1`,[scout]);
await db.query(`update chat_shortscout_authorization set membership_level='annual' where subject=$1`,[scout]);
eq([await both(scout,R),await both(scout,'shortscout')],[NO,NO],'a mastermind who drops to another tier loses Rockwell with the SS room');
await db.query(`update chat_provider_identities set membership_level='mastermind' where account_id=$1`,[scout]);
await db.query(`update chat_shortscout_authorization set membership_level='mastermind' where subject=$1`,[scout]);
eq([await both(scout,R),await both(scout,'shortscout')],[YES,YES],'and has both again as a mastermind');
// A tier member who is granted the entitlement has the rooms; the grant alone decides.
const person=(await one(`insert into member_people(email,chat_account_id) values('monthly-granted@example.test',$1) returning id`,[monthly])).id;
const grant=(await one(`insert into member_entitlements(person_id,entitlement_key,granted_by,note) values($1,'rockwell','admin','Rockwell team') returning id`,[person])).id;
for(const room of BOTH)eq(await both(monthly,room),YES,'a monthly member who is granted the entitlement');
// Taken back: gone at once.
await db.query(`update member_entitlements set revoked_at=now(),revoked_by='admin' where id=$1`,[grant]);
for(const room of BOTH)eq(await both(monthly,room),NO,'taken back');
// A grant with an end date stops on that date; one that has not started does not count yet.
const ending=await buyer('rockwell-ending@example.test',[]);
await db.query(`insert into member_entitlements(person_id,entitlement_key,granted_by,starts_at,ends_at) values($1,'rockwell','admin',now()-interval '2 days',now()+interval '1 day')`,[ending.person]);
eq(await both(ending.account,R),YES,'a grant that has not ended');
await db.query(`update member_entitlements set ends_at=now()-interval '1 hour' where person_id=$1`,[ending.person]);
eq(await both(ending.account,R),NO,'a grant that has ended');
await db.query(`update member_entitlements set ends_at=null,starts_at=now()+interval '1 day' where person_id=$1`,[ending.person]);
eq(await both(ending.account,R),NO,'a grant that has not started');
// A grant by email reaches a Longboard member through their Longboard email (the #384 rule); it changes nothing for them here.
// A bot account has only the rooms its own list names (the existing rule); none lists Rockwell, whatever its owner holds.
const bot=await profile('bot-rockwell@bot.longboard.invalid',['boardroom-cohort-1']);
for(const room of BOTH)eq(await both(bot,room),YES,'(as a plain profile it would have it)');
await db.query(`insert into chat_bot_accounts(account_id,allowed_rooms) values($1,'{developers,social}')`,[bot]);
for(const room of BOTH)eq(await both(bot,room),NO,'a bot account that does not list the room');
eq(await both(bot,'social'),YES,'(it keeps its own rooms)');
// The members list and count accept the rooms, and list only people who have them.
const link=async(who,name)=>(await one('select longboard_chat_link_member($1,$2,null) m',[who,name])).m.id;
const granteeMember=await link(grantee.account,'Rockwell Grantee'),monthlyMember=await link(monthly,'Monthly Scout'),clubMember=await link(clubOnly.account,'Club Only Buyer');
const bobMember=await memberOf(bob),malloryMember=await memberOf(mallory),aliceMember=await memberOf(alice);
for(const room of BOTH){
 const names=(await all(`select display_name from longboard_chat_room_members($1,$2)`,[bob,room])).map(r=>r.display_name);
 for(const name of ['Bob','Alice','Scout Tester','Rockwell Grantee'])ok(names.includes(name),`${room}: ${name} is in the member list`);
 for(const name of ['Mallory','Monthly Scout','Club Only Buyer'])ok(!names.includes(name),`${room}: ${name} is not`);
 eq(Number((await one(`select longboard_chat_room_member_count($1,$2) n`,[bob,room])).n),names.length,`${room}: the member count is the list`);
 ok((await all(`select * from longboard_chat_room_members_ordered($1,$2)`,[grantee.account,room])).length===names.length,`${room}: the ordered member list`);
 await rejects(db.query(`select longboard_chat_room_member_count($1,$2)`,[monthly,room]),/room_access_required/,`${room}: someone without the room cannot count its members`);
 await rejects(db.query(`select * from longboard_chat_room_members($1,$2)`,[clubOnly.account,room]),/room_access_required/);
}

// 3. Rockwell: chat is open.
// The send rate limit (1.5 seconds, 30 in 10 minutes) is not what this checks: move earlier posts back.
const send=async(who,room,body,reply=null)=>{
 await db.query(`update longboard_chat_messages set created_at=created_at-interval '1 hour' where guest_id=(select id from longboard_chat_members where user_id=$1) and created_at>now()-interval '1 hour'`,[who]);
 return (await one(`select send_chat_room_message($1,$2,$3,$4,'{}'::uuid[],$5) r`,[who,room,body,reply,crypto.randomUUID()])).r;};
const change=(who,id,room,action,body=null,expected=null)=>one(`select change_chat_message($1,$2,$3,$4,$5,$6,false,null) r`,[who,id,room,action,body,expected]).then(x=>x.r);
const react=(who,room,id)=>one(`select set_chat_message_reaction($1,$2,null,$3,'like',true) r`,[who,room,id]).then(x=>x.r);
const bellsOf=async id=>(await all('select account_id,category from chat_room_mentions where message_id=$1 order by account_id',[id]));
const pushedOf=async id=>(await all(`select s.account_id from chat_push_jobs j join chat_room_mentions n on n.id=j.source_id join chat_push_subscriptions s on s.id=j.subscription_id where j.kind='room' and n.message_id=$1 order by 1`,[id])).map(r=>r.account_id);
await db.query(`insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth) values($1,'https://push.example.test/bob','p','a'),($2,'https://push.example.test/grantee','p','a'),($3,'https://push.example.test/monthly','p','a'),($4,'https://push.example.test/club','p','a'),($5,'https://push.example.test/scout','p','a')`,[bob,grantee.account,monthly,clubOnly.account,scout]);
const posts={};
const chatters=[[grantee.account,granteeMember,'a granted member'],[bob,bobMember,'a Longboard member'],[scout,await memberOf(scout),'a ShortScout member']];
for(const [who,member,name] of chatters){
 const sent=await send(who,R,`Hello from ${name}`);
 eq(sent.status,'sent',`${name} posts: ${JSON.stringify(sent).slice(0,200)}`);
 eq([sent.message.room_slug,sent.message.member_id,sent.message.guest_id,sent.message.bot_slug],[R,member,member,null],`${name}'s post is their own`);
 posts[who]=sent.message;
 eq(await bellsOf(sent.message.id),[],`${name}'s ordinary post writes no bell entry`);
}
eq((await one(`select count(*)::int n from chat_push_jobs j join chat_room_mentions n on n.id=j.source_id where j.kind='room' and n.room_slug='rockwell'`)).n,0,'no phone is told about ordinary posts');
eq(posts[grantee.account].author_label,'Rockwell Grantee','the granted member posts under the name they chose');
for(const [who,,name] of chatters){
 const other=who===bob?posts[grantee.account]:posts[bob];
 const reply=await send(who,R,`A reply from ${name}`,other.id);
 eq(reply.status,'sent',`${name} replies`);eq(reply.message.reply_to_id,other.id);
 const liked=await react(who,R,other.id);
 ok(liked&&!liked.error,`${name} reacts: ${JSON.stringify(liked).slice(0,160)}`);
 const mine=posts[who];
 const edited=await change(who,mine.id,R,'edit',`${mine.body} (edited)`,mine.body);
 eq(edited.body,`${mine.body} (edited)`,`${name} edits their own post`);
 await rejects(change(who,other.id,R,'edit','not mine',other.body),/./,`${name} cannot edit someone else's post`);
 const extra=await send(who,R,`Delete me, ${name}`);
 await change(who,extra.message.id,R,'delete');
 ok((await one('select deleted_at from longboard_chat_messages where id=$1',[extra.message.id])).deleted_at,`${name} deletes their own post`);
}
// Someone without the room cannot change anything in it. (Who may post is the server's check before
// the send function is called: lib/chatAccess.ts, lib/__tests__/chatRockwellRooms.test.ts.)
await rejects(change(monthly,posts[bob].id,R,'delete'),/room_forbidden/,'someone without the room cannot delete there');
// A reply tells the person replied to (bell entry, and their phone); an @name does too.
const replyToGrantee=await send(bob,R,'Welcome to Rockwell!',posts[grantee.account].id);
eq((await bellsOf(replyToGrantee.message.id)).filter(r=>r.account_id===grantee.account).map(r=>r.category),['reply'],'a reply writes the bell entry');
eq(await pushedOf(replyToGrantee.message.id),[grantee.account],'and reaches their phone');
const mention=await send(grantee.account,R,'@Bob thanks for the welcome');
eq((await bellsOf(mention.message.id)).map(r=>[r.account_id,r.category]),[[bob,'mention']],'an @name writes the bell entry');
eq(await pushedOf(mention.message.id),[bob],'and reaches their phone');
// An @name of someone who cannot open the room tells them nothing.
const outside=await send(bob,R,'@Monthly Scout are you here?');
eq(await bellsOf(outside.message.id),[],'an @name of someone without the room writes nothing');
// Muted: the bell entry is written, the phone is left alone.
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'rockwell','muted')`,[bob]);
const muted=await send(grantee.account,R,'@Bob one more');
eq(await pushedOf(muted.message.id),[],'a muted room sends nothing to the phone');
await db.query(`delete from chat_room_notification_levels where account_id=$1 and room_slug='rockwell'`,[bob]);
// Search and embeddings, as in Webinars; nothing of it from another room's search.
ok((await all(`select id from search_longboard_chat('welcome','rockwell')`)).some(r=>r.id===replyToGrantee.message.id),'search finds a Rockwell post');
for(const scope of ['all','lb-social','ss-social','social','main','webinars'])
 ok(!(await all(`select id,room_slug from search_longboard_chat('rockwell',$1)`,[scope])).some(r=>r.room_slug==='rockwell'),`the ${scope} search never returns a Rockwell post`);
eq((await one('select count(*)::int n from longboard_chat_embeddings where message_id=$1',[replyToGrantee.message.id])).n,1,'and it is queued for the meaning search');
// A read marker, a favorite's room, a notification level and a summary take the slug.
await db.query(`insert into chat_room_reads(account_id,room_slug,through_seq) values($1,'rockwell',1) on conflict(account_id,room_slug) do update set through_seq=1`,[bob]);checks++;
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'rockwell-announcements','all')`,[bob]);checks++;
await db.query(`delete from chat_room_notification_levels where account_id=$1 and room_slug='rockwell-announcements'`,[bob]);

// 4. Rockwell Announcements: admins post.
const YT='https://www.youtube.com/watch?v=dQw4w9WgXcQ';
const idea=await send(alice,A,'Trade idea: long ABCD over 4.20, stop 3.95.');
eq(idea.status,'sent','an admin posts a trade idea');
const told4=(await bellsOf(idea.message.id)).map(r=>r.account_id);
for(const who of [bob,scout,grantee.account,tied])ok(told4.includes(who),'a new announcement writes each member of the room a bell entry');
for(const who of [mallory,plain,tiedOutside,monthly,clubOnly.account,gainersBuyer.account,readerOnly.account,bot,lapsed])ok(!told4.includes(who),'and nobody who cannot open the room');
eq(await pushedOf(idea.message.id),[],'and no phone push, as in LB and SS Announcements');
for(const [who,,name] of chatters){
 await rejects(send(who,A,`Can I post? ${name}`),/announcement_admin_only/,`${name} cannot post in the announcement room`);
 await rejects(send(who,A,'a reply',idea.message.id),/announcement_admin_only/,`${name} cannot reply there`);
 await rejects(change(who,idea.message.id,A,'edit','mine now',idea.message.body),/message_forbidden/,`${name} cannot edit an announcement`);
 const liked=await react(who,A,idea.message.id);
 ok(liked&&!liked.error,`${name} reacts to an announcement`);
}
const fixed=await change(alice,idea.message.id,A,'edit','Trade idea: long ABCD over 4.25, stop 3.95.',idea.message.body);
eq(fixed.body,'Trade idea: long ABCD over 4.25, stop 3.95.','an admin edits an announcement');
const adminReply=await send(alice,A,'Update: stop moved to 4.05.',idea.message.id);
eq([adminReply.status,adminReply.message.reply_to_id],['sent',idea.message.id],'an admin replies under an announcement, as in LB and SS Announcements');
// An @name there sends nothing to a phone either.
const named=await send(alice,A,'@Bob the recording is up');
eq(await pushedOf(named.message.id),[],'no phone push for an @name there');
// "Mentions only" quiets the room's bell count, as for the other announcement rooms.
const bellCount=async who=>(await one('select chat_activity_counts($1,$2::text[]) r',[who,[A]])).r.roomCounts?.[A]??0;
const inboxCount=async who=>(await one('select chat_activity_inbox($1,$2::text[]) r',[who,[A]])).r.roomCounts?.[A]??0;
ok(await bellCount(bob)>0,'the announcements’ bell entries count');ok(await inboxCount(bob)>0,'in the open bell too');
await db.query(`insert into chat_room_notification_levels(account_id,room_slug,level) values($1,$2,'mentions')`,[bob,A]);
eq([await bellCount(bob),await inboxCount(bob)],[0,0],'"Mentions only" quiets them');
await db.query(`delete from chat_room_notification_levels where account_id=$1 and room_slug=$2`,[bob,A]);
// The bell of someone without the room shows nothing of it, even if asked for by name.
eq((await one('select chat_activity_inbox($1,$2::text[]) r',[monthly,[A,R,'social']])).r.mentions.filter(m=>BOTH.includes(m.room)),[],'nothing in the bell of someone without the rooms');

// 5. The live notice.
const id=n=>`5${String(n).padStart(7,'0')}-4100-4000-8000-000000000000`;
const LIVE=(name,room)=>`🔴 ${name} is live now. Watch live: https://chat.example.test/chat?room=${room}&stage=1`;
const ENDED=name=>`The live video in ${name} has ended. The recording will follow.`;
const RECORDED=name=>`The live video in ${name} has ended. Watch the recording: ${YT}`;
const open=async(notice,room,name)=>(await one(`select chat_stage_broadcast_open($1,$2,$3,now(),$4) r`,[notice,room,LIVE(name,room),ENDED(name)])).r;
const close=async(notice,name)=>(await one(`select chat_stage_broadcast_close($1,$2,now()) r`,[notice,ENDED(name)])).r;
const message=mid=>one('select * from longboard_chat_messages where id=$1',[mid]);
const copy=async(notice,rooms,body,ids)=>(await one('select chat_stage_broadcast_copy_post($1,$2::text[],$3::uuid[],$4) r',[notice,rooms,ids,body])).r.rooms;
const copies=async notice=>(await all('select c.room_slug,c.message_id,m.body,m.bot_slug,m.author_label,m.revision from chat_stage_broadcast_copies c join longboard_chat_messages m on m.id=c.message_id where c.notice_id=$1 order by c.room_slug',[notice]));
const everywhere=async text=>(await all(`select room_slug,count(*)::int n from longboard_chat_messages where body like $1 group by 1 order by 1`,[`%${text}%`]));
const mentionsBefore=(await one('select count(*)::int n from chat_room_mentions')).n,jobsBefore=(await one('select count(*)::int n from chat_push_jobs')).n;
const r1=id(1);
eq(await open(r1,R,'Rockwell Webinar'),{posted:true,closed:0},'Rockwell goes live');
eq([(await message(r1)).room_slug,(await message(r1)).body,(await message(r1)).bot_slug],[R,LIVE('Rockwell Webinar',R),'longboard'],'the notice is a Longboard Bot post in Rockwell');
// Asked for every room there is (a caller gone wrong): the database posts the one allowed copy.
const EVERY=[...ROOMS,R,A];
const posted=await copy(r1,EVERY,LIVE('Rockwell Webinar',R),EVERY.map((_,i)=>id(100+i)));
eq(posted,[A],'the one copy goes to Rockwell Announcements; every other room is refused');
eq((await copies(r1)).map(r=>[r.room_slug,r.body,r.bot_slug,r.author_label,r.revision]),[[A,LIVE('Rockwell Webinar',R),'longboard','Longboard Bot',0]],'a Longboard Bot post with the notice’s words');
for(const [i,room] of EVERY.entries())if(room!==A)eq(await message(id(100+i)),undefined,`nothing was posted in ${room}`);
eq(await everywhere('Rockwell Webinar is live now'),[{room_slug:R,n:1},{room_slug:A,n:1}],'the notice is in the two Rockwell rooms and nowhere else');
// Silent: the copy writes no bell entry and no phone job (every other post in that room writes one per member).
eq((await one('select count(*)::int n from chat_room_mentions')).n,mentionsBefore,'no bell entry for the copy');
eq((await one('select count(*)::int n from chat_push_jobs')).n,jobsBefore,'no phone push for the copy');
eq(await copy(r1,[A],LIVE('Rockwell Webinar',R),[id(150)]),[],'asked again: nothing new');
// The room's own notice tells each person who can open the room once, and nobody else.
const told=(await one('select chat_stage_broadcast_notify($1,$2,500) r',[r1,alice])).r;
eq(told.done,true);
const bells=(await bellsOf(r1)).map(r=>r.account_id);
for(const who of [bob,scout,grantee.account])ok(bells.includes(who),'someone who can open Rockwell has the bell entry');
for(const who of [mallory,monthly,clubOnly.account,gainersBuyer.account,readerOnly.account,lapsed,bot])ok(!bells.includes(who),'someone who cannot open Rockwell is not told');
ok(!bells.includes(alice),'the admin who went live is not told');
eq(await pushedOf(r1),[bob,grantee.account,scout].sort(),'each subscribed member of the room gets one phone push; subscribers without the room get none');
eq((await one('select count(*)::int n from chat_room_mentions where account_id=$1 and message_id=any($2)',[bob,[r1,...(await copies(r1)).map(r=>r.message_id)]])).n,1,'one bell entry in total for a member');
eq((await one('select chat_stage_broadcast_notify($1,$2,500) r',[r1,alice])).r.added,0,'telling again adds nothing');
// "Mentions only" or "Muted" on Rockwell: no bell entry for the live notice (the existing rule for live notices).
// The end reaches the copy; the alerts are taken back.
eq(await close(r1,'Rockwell Webinar'),true);
eq((await message(r1)).body,ENDED('Rockwell Webinar'));
eq((await copies(r1)).map(r=>[r.body,r.revision]),[[ENDED('Rockwell Webinar'),1]],'the copy says it ended');
eq(await bellsOf(r1),[],'the notice’s alerts are taken back');
// The recording, as the app sets it from a link posted in Rockwell Announcements: on Rockwell's notice and its copy.
eq((await one(`select chat_stage_broadcast_recording($1,'rockwell',$2,$3,'post',true) r`,[r1,YT,RECORDED('Rockwell Webinar')])).r,true,'the recording goes onto the Rockwell notice');
eq((await message(r1)).body,RECORDED('Rockwell Webinar'));
eq((await copies(r1)).map(r=>r.body),[RECORDED('Rockwell Webinar')],'and the copy links it');
eq((await one(`select chat_stage_broadcast_recording($1,'rockwell',$2,$3,'post',true) r`,[r1,YT,RECORDED('Rockwell Webinar')])).r,false,'a second link does not replace the first');
eq((await one(`select chat_stage_broadcast_recording($1,'rockwell-announcements',$2,$3,'admin',false) r`,[(await copies(r1))[0].message_id,YT,RECORDED('Rockwell Webinar')])).r,false,'the copy has no recording of its own');
eq(await everywhere('The live video in Rockwell Webinar'),[{room_slug:R,n:1},{room_slug:A,n:1}],'the ended notice is in the two Rockwell rooms and nowhere else');
// A Webinars broadcast: its every-room copies never reach a Rockwell room, whatever is asked.
const w1=id(2);
eq((await open(w1,'webinars','Webinars')).posted,true,'a webinar goes live in Webinars');
const asked=['social','club','lb-announcements',R,A];
eq((await copy(w1,asked,LIVE('Webinars','webinars'),asked.map((_,i)=>id(200+i)))).sort(),['club','lb-announcements','social'],'the Webinars notice is copied into the rooms asked for, except the Rockwell rooms');
eq(await message(id(203)),undefined,'nothing in Rockwell');eq(await message(id(204)),undefined,'nothing in Rockwell Announcements');
eq((await copies(w1)).map(r=>r.room_slug),['club','lb-announcements','social']);
eq((await everywhere('Webinars is live now')).filter(r=>BOTH.includes(r.room_slug)),[],'no Rockwell room holds the Webinars notice');
eq(await close(w1,'Webinars'),true);
// Another room's broadcast (LB) asked to copy into Rockwell Announcements: refused as well.
const m1=id(3);
eq((await open(m1,'main','LB')).posted,true);
eq(await copy(m1,[A,R],LIVE('LB','main'),[id(301),id(302)]),[],'no other room’s broadcast is copied into a Rockwell room');
eq(await close(m1,'LB'),true);
// A later Rockwell webinar has its own notice and its own copy; a paused announcement room goes without.
await db.query(`update chat_stage_broadcasts set created_at=now()-interval '2 hours' where notice_id=$1`,[r1]);
const r2=id(4);
eq((await open(r2,R,'Rockwell Webinar')).posted,true,'a later Rockwell webinar');
await db.query(`update longboard_chat_room_state set is_open=false,paused_at=now(),paused_by=$2 where room_slug=$1`,[A,alice]);
eq(await copy(r2,[A],LIVE('Rockwell Webinar',R),[id(401)]),[],'a paused announcement room goes without');
await db.query(`update longboard_chat_room_state set is_open=true,paused_at=null,paused_by=null,pause_reason=null where room_slug=$1`,[A]);
eq(await copy(r2,[A],LIVE('Rockwell Webinar',R),[id(401)]),[A],'and gets its copy when it is open again');
eq((await copies(r1)).map(r=>r.body),[RECORDED('Rockwell Webinar')],'the earlier webinar’s copy still links its recording');
eq(await close(r2,'Rockwell Webinar'),true);
eq((await copies(r2)).map(r=>r.body),[ENDED('Rockwell Webinar')]);
// Bad calls are refused as before.
await rejects(copy(r2,[],LIVE('Rockwell Webinar',R),[]),/invalid_stage_notice/);

// 6. The rollback with rows: the rooms go with everything in them; the grants are kept.
const grantsBefore=(await one(`select count(*)::int n from member_entitlements where entitlement_key='rockwell'`)).n;
ok(grantsBefore>=3);
const socialBefore=(await one(`select count(*)::int n from longboard_chat_messages where room_slug='social'`)).n;
await db.exec(down+'\n-- with rows');
eq((await one(`select count(*)::int n from longboard_chat_messages where room_slug in ('rockwell','rockwell-announcements')`)).n,0,'the rooms’ messages are gone');
eq((await one(`select count(*)::int n from chat_room_mentions where room_slug in ('rockwell','rockwell-announcements')`)).n,0);
eq((await one(`select count(*)::int n from longboard_chat_room_state where room_slug in ('rockwell','rockwell-announcements')`)).n,0);
eq((await one(`select count(*)::int n from chat_stage_broadcasts where room_slug='rockwell'`)).n,0);
eq((await one(`select count(*)::int n from chat_stage_broadcast_copies where room_slug='rockwell-announcements'`)).n,0);
eq((await one(`select count(*)::int n from longboard_chat_messages where room_slug='social'`)).n,socialBefore,'nothing in another room is touched');
eq((await one(`select count(*)::int n from member_entitlements where entitlement_key='rockwell'`)).n,grantsBefore,'the grants are kept');
eq(await has(grantee.account,R),false,'and open nothing while the rule is gone');
eq((await state()).functions,before.functions,'every function is back exactly as it was');
eq((await state()).checks,before.checks);eq((await state()).policy,before.policy);eq((await state()).product,[]);
eq(await access(),accessWith,'every existing room answers as before');
await db.exec(up+'\n-- once more');
eq(await state(),applied,'and the migration applies again');
for(const room of BOTH)eq(await both(grantee.account,room),YES,'a grant made before works again');
console.log(`chat-rockwell-rooms-database: ${checks} checks passed`);
process.exit(0);
