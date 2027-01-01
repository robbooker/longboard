import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.slice(0,source.indexOf('function user(p)'))+`\nexport {db,people};`;
const target=new URL(`.master-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db,people;try{({db,people}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
const migration='20270305120000_member_master_list';
const up=await readFile(root+'supabase/migrations/'+migration+'.sql','utf8');
const down=await readFile(root+'supabase/rollbacks/'+migration+'.down.sql','utf8');
const rows=async(sql,args=[])=>(await db.query(sql,args)).rows;
const [a,b,c]=people.map(p=>p.id);
await db.exec(down);
await db.exec(`
 insert into chat_accounts(id) values('00000000-0000-4000-8000-000000000098');
 update profiles set email='  BOARD@EXAMPLE.TEST ' where id='${b}';
 insert into member_people(email,name,chat_account_id) values('alice@example.test','Keep','${a}');
 insert into member_product_lists values('ss-mastermind','board@example.test'),('ss-mastermind','solo@example.test');
 insert into user_tags values ('${c}','boardroom-cohort-1');
 insert into chat_bot_accounts(account_id,allowed_rooms) values('${c}',array['developers']);
 insert into user_tags values(gen_random_uuid(),'boardroom-cohort-1');
`);
const publicDoor=async()=>{
 await db.exec('begin');
 try {
  return await rows(`select addr, member_open_public_door_session(addr,null,'public-webinar',null,
   repeat(n,64),now()+interval '1 hour') - 'account' result
   from (values ('alice@example.test','1'),('board@example.test','2'),('solo@example.test','3')) t(addr,n) order by addr`);
 } finally { await db.exec('rollback'); }
};
const contexts=async()=>Promise.all(people.slice(0,2).map(p=>one("select chat_longboard_request_context($1,$2) ctx",[p.id,p.session])));
const snapshot=async()=>rows(`select p.id, member_email_entitlements(addr),member_account_entitlements(p.id),
 member_open_chat_session(addr,repeat('a',64),now()+interval '1 day') session,
 chat_account_has_non_public_membership(p.id),chat_account_can_bring_ai(p.id),
 chat_account_rooms(p.id,rooms),chat_personal_ai_account_rooms(p.id,rooms,false) ai,
 chat_personal_ai_account_rooms(p.id,rooms,true) plain,array(select chat_account_has_room(p.id,r) from unnest(rooms) r) allowed,
 array(select chat_account_room_recipient_eligible(p.id,r) from unnest(rooms) r) recipients,
 array(select member_account_has_entitlement(p.id,k) from unnest(array['ss-mastermind','longboard-boardroom','reader','gainers','club-room','ic','public-webinar','rockwell','bsc-inner-circle','mgmt-team']) k) keys,
 array[chat_account_has_ic(p.id),chat_account_has_ic(p.id,true),chat_account_has_rockwell(p.id),chat_account_has_rockwell(p.id,true),
 chat_account_has_ss_mastermind(p.id),chat_account_has_ss_mastermind(p.id,true),chat_account_has_public_webinar(p.id),chat_account_has_public_webinar(p.id,true)] checks
 from (values ('${a}'::uuid,'alice@example.test'),('${b}','board@example.test'),('00000000-0000-4000-8000-000000000098','solo@example.test')) p(id,addr)
 cross join (select array['main','social','shortscout','ss-recordings','ss-announcements','lb-announcements','lb-recordings','club','club-recordings','gainers','public-webinar','webinars','rockwell','ic-chat','ic-webinar','bsc-inner-circle','ic-announcements','short-selling-news','sol-alerts','rockwell-announcements','mgmt','admins','developers','whats-new','runner-watch','ai-insights','lb-review','options-alerts'] rooms) q order by p.id`);
const badges=()=>rows('select * from chat_member_memberships(array(select id from longboard_chat_members)) order by member_id');
await db.exec("insert into profiles values(gen_random_uuid(),'broken','user'); insert into user_tags select id,'boardroom-cohort-1' from profiles where email='broken'");
const beforeDoor=await publicDoor();
const beforeContexts=await contexts();
const beforeBadges=await badges();
const before=await snapshot();
await db.exec(up+'\n-- reapply');
const load=async(args='')=>(await one('select member_load_master_list('+args+') r')).r;
const counts=()=>one('select (select count(*) from member_people) people,(select count(*) from member_person_products) tags,(select count(*) from chat_member_manager_log) logs');
const initial=await counts();
await db.exec('set role service_role');
assert.deepEqual(await rows("select * from member_directory_products"),[]);
const dry=await load();
assert.deepEqual(await counts(),initial);
assert.deepEqual(dry,{boardroom:2,mastermind:2,both:1,already_in_directory:1,people_to_add:2,tags_to_add:4,skipped:3,bots:1,invalid_email:1,missing_profile:1});
assert.deepEqual(await load('false'),dry);
assert.deepEqual(await snapshot(),before);
assert.deepEqual(await badges(),beforeBadges);
assert.deepEqual(await contexts(),beforeContexts);
assert.deepEqual(await publicDoor(),beforeDoor);
for(const mode of ['admin','first']){
 const claims=await rows("select member_welcome_claim(id,$1) claim from member_people where directory_created",[mode]);
 assert.deepEqual(claims,[{claim:null},{claim:null}]);
}
assert.equal((await one("select relrowsecurity ok from pg_class where relname='member_person_products'")).ok,true);
assert.equal((await rows("select * from member_search_product('ss-mastermind','board',0)")).length,1);
assert.equal((await rows('select * from member_directory_products')).length,4);
assert.deepEqual(await rows("select email,product_key from member_directory_products join member_people on id=person_id where email='board@example.test' order by product_key"),[
 {email:'board@example.test',product_key:'longboard-boardroom'},{email:'board@example.test',product_key:'ss-mastermind'}]);
assert.deepEqual(await rows("select * from member_product_entitlements where product_key in ('longboard-boardroom','ss-mastermind')"),[]);
assert.equal((await rows("select * from chat_member_manager_log where actor_user_id is null and actor_email='System'")).length,6);
assert.deepEqual(await one("select name,chat_account_id from member_people where email='alice@example.test'"),{name:'Keep',chat_account_id:a});
assert.equal((await one("select name from member_people where email='board@example.test'")).name,null,'a chat nickname is not a name');
const loaded=await counts();
assert.equal((await load('false')).tags_to_add,0);
assert.deepEqual(await counts(),loaded);
assert.deepEqual((await one('select member_welcome_claim_retries(50) r')).r,[]);
for(const sql of ['club_monday_reminder_audience()','member_update_club_candidates()','member_purchases','member_entitlements','member_welcome_tokens','webinar_registrations'])
 assert.deepEqual(await rows('select * from '+sql),[],sql);
// An independent manual tag survives an expiring or revoked room grant.
const solo=(await one("select id from member_people where email='solo@example.test'")).id;
const hasSS=async id=>!!await one("select 1 from member_directory_products where person_id=$1 and product_key='ss-mastermind'",[id]);
const manual=add=>one("select member_set_product('solo@example.test','ss-mastermind',$1,$2,'manager@example.test')",[add,a]);
await manual(false);
assert.ok(!await hasSS(solo));
await db.query("insert into member_entitlements(person_id,entitlement_key,granted_by,ends_at) values($1,'ss-mastermind','admin',now()+interval '1 day')",[solo]);
assert.ok(await hasSS(solo));
await db.query("update member_entitlements set ends_at=now()-interval '1 day' where person_id=$1",[solo]);
assert.ok(!await hasSS(solo));
await db.query("update member_entitlements set ends_at=null where person_id=$1",[solo]);
assert.ok(await hasSS(solo));
await db.query("update member_entitlements set revoked_at=now(),revoked_by='admin' where person_id=$1",[solo]);
assert.ok(!await hasSS(solo));
await manual(true);
assert.ok(await hasSS(solo));
assert.deepEqual((await one("select member_email_entitlements('solo@example.test') keys")).keys,[]);
assert.equal((await rows('select from chat_member_manager_log where actor_user_id=$1',[a])).length,2);
// All legacy products still filter, expired and revoked grants do not.
for(const [key,product] of [['club-room','booker-stock-club'],['ic','ic'],['rockwell','rockwell'],['public-webinar','public-webinar'],['bsc-inner-circle','bsc-inner-circle']]){
 await db.query("insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,$2,'admin')",[solo,key]);
 const search=()=>rows("select id from member_search_product($1,'solo',0)",[product]);
 assert.deepEqual(await search(),[{id:solo}]);
 await db.query("update member_entitlements set ends_at=now()-interval '1 second' where person_id=$1 and entitlement_key=$2",[solo,key]);
 assert.deepEqual(await search(),[]);
}
await db.exec('reset role');
// Linked account with a different checkout email, plus direct and bridged ShortScout.
const scout='00000000-0000-4000-8000-000000000099';
const linked=(await one("insert into member_people(email,chat_account_id) values('linked@example.test',$1) returning id",[b])).id;
assert.ok(await one("select 1 from member_directory_products where person_id=$1 and product_key='longboard-boardroom'",[linked]));
const direct=(await one("insert into member_people(email,chat_account_id) values('direct@example.test',$1) returning id",[scout])).id;
await db.query("insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)",[b,scout]);
assert.ok(await hasSS(direct) && await hasSS(linked));
// The load also finds a connected Mastermind member who is on no list.
await db.exec("delete from member_product_lists where email='board@example.test';select member_set_product('board@example.test','ss-mastermind',false,null,null)");
assert.equal((await load()).tags_to_add,1);
await db.query("update chat_shortscout_membership_links set revoked_at=now() where lb_account_id=$1",[b]);
assert.ok(!await hasSS(linked));
await db.query("update chat_shortscout_authorization set decision='deny',membership_level=null where subject=$1",[scout]);
assert.ok(!await hasSS(direct));
for(const role of ['anon','authenticated']){
 for(const table of ['member_person_products','member_directory_products','member_boardroom_sources'])
  assert.equal((await one("select has_table_privilege($1,$2,'select,insert,update,delete') ok",[role,table])).ok,false);
 for(const fn of ['member_load_master_list(boolean)','member_set_product(text,text,boolean,uuid,text,text)','member_search_product(text,text,integer)','member_sync_boardroom()'])
  assert.equal((await one("select has_function_privilege($1,$2,'execute') ok",[role,fn])).ok,false);
}
const tagged=async()=>!!await one("select from member_person_products t join member_people p on p.id=t.person_id where email='board@example.test' and product_key='longboard-boardroom'");
await db.exec(`insert into user_tags values('${b}','boardroom-cohort-1');delete from user_tags where user_id='${b}' and tag='boardroom-cohort-2'`);
assert.ok(await tagged());
await db.exec(`delete from user_tags where user_id='${b}'`);
assert.ok(!await tagged());
await db.exec(`insert into user_tags values('${b}','boardroom-cohort-2')`);
assert.ok(await tagged());
await db.exec(`alter table member_person_products rename to unavailable;delete from user_tags where user_id='${b}';alter table unavailable rename to member_person_products`);
assert.equal((await rows('select from user_tags where user_id=$1',[b])).length,0);
assert.ok(await tagged());
await db.exec(down+'\n-- after load');
await db.exec(up+'\n-- after load');
assert.equal((await load()).people_to_add,0);
assert.equal((await one("select member_welcome_claim(id,'admin') r from member_people where email='board@example.test'")).r,null);
await db.close();
console.log('Master list passed');
