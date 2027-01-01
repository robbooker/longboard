import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.replace(/^console.log.*$/gm,"");
source=source.slice(0,source.indexOf('function user(p)'))+`\nexport {db,people,scoutMember,scoutId};`;
const target=new URL(`.badge-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db,people,scoutMember,scoutId;try{({db,people,scoutMember,scoutId}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
const rows=async(sql,args=[])=>(await db.query(sql,args)).rows;
const migration='20270307120000_chat_member_badges';
const [a,b,c]=people;
const badge=async who=>(await one('select badges from chat_member_badges($1)',[[who.member.id]])).badges;
for(const role of ['anon','authenticated']){
 await db.exec('set role '+role);
 await assert.rejects(badge(a),/permission denied/);
 await db.exec('reset role');
}
await db.exec(`
 insert into member_people(id,email) select id,lower(btrim(email)) from profiles;
 insert into member_people(email,chat_account_id) values('second@example.test','${a.id}');
 insert into member_entitlements(person_id,entitlement_key,granted_by)
 select id,'public-webinar','admin' from member_people;
 insert into member_entitlements(person_id,entitlement_key,granted_by,ends_at,revoked_at,revoked_by,starts_at)
 values ('${a.id}','ic','admin',now(),null,null,now()-interval '1 day'),
 ('${a.id}','rockwell','admin',null,now(),'admin',now()),
 ('${a.id}','bsc-inner-circle','admin',null,null,null,now()+interval '1 day');
 insert into chat_bot_accounts(account_id,allowed_rooms) values('${c.id}',array['developers']);
 insert into member_person_products(person_id,product_key) values('${c.id}','ss-mastermind');
`);
assert.deepEqual(await badge(c),['bot']);
const scout={member:scoutMember};
assert.deepEqual(await badge(scout),[],'no directory record');
// A ShortScout-only member has no Longboard profile and no chat_account_id: only the ShortScout id ties them to the directory.
await db.query("insert into member_people(email,shortscout_id) select 'scout-only@example.test',subject from chat_provider_identities where account_id=$1 and provider='shortscout'",[scoutId]);
await db.exec("insert into member_person_products(person_id,product_key) select id,'ss-mastermind' from member_people where email='scout-only@example.test'");
assert.deepEqual(await badge(scout),['mastermind'],'by ShortScout id');
await db.exec("delete from member_person_products where person_id=(select id from member_people where email='scout-only@example.test');delete from member_people where email='scout-only@example.test'");
await db.query("insert into member_people(email,chat_account_id) values('direct@example.test',$1)",[scoutId]);
assert.deepEqual(await badge(scout),['mastermind']);
await db.query('insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$2)',[b.id,scoutId]);
assert.deepEqual(await badge(b),['mastermind']);
await db.query('update chat_shortscout_membership_links set revoked_at=now() where lb_account_id=$1',[b.id]);
assert.deepEqual(await badge(b),[]);
assert.deepEqual(await badge(scout),['mastermind']);
assert.deepEqual(await badge(a),[]);
assert.deepEqual(await rows('select * from chat_member_badges($1)',[Array(201).fill(a.member.id)]),[]);
await db.exec(`
 insert into member_purchases(person_id,product_key,kind,status,livemode,created_at,refunded)
 select '${a.id}','booker-stock-club','one_time','paid',live,stamp::timestamptz,refund from
 (values(true,'2027-01-01 06:00:00+00',false),(true,'2026-10-01',true),(false,'2026-11-01',false)) v(live,stamp,refund);
 insert into member_entitlements(person_id,entitlement_key,granted_by)
 select id,'club-room','admin' from member_people where chat_account_id='${a.id}';
`);
assert.deepEqual(await badge(a),['club']);
await db.exec(`insert into member_purchases(person_id,product_key,kind,status,livemode,created_at)
 values('${a.id}','booker-stock-club','one_time','paid',true,'2027-01-01 05:59:59+00');
 insert into member_person_products(person_id,product_key) values('${a.id}','longboard-boardroom');`);
assert.deepEqual(await badge(a),['boardroom','club','founding']);
await db.exec("update member_purchases set status='past_due',refunded_amount=1 where not refunded and livemode and created_at<'2027-01-01 06:00:00+00'");
assert.deepEqual(await badge(a),['boardroom','club','founding'],'a failed card or a part refund keeps it');
await db.exec(`insert into chat_provider_identities(provider,subject,account_id,membership_level,verified_at)
 values('shortscout','${a.id}','${a.id}','mastermind',now());`);
assert.deepEqual(await badge(a),['mastermind','boardroom','club','founding','triple']);
await db.exec(`insert into member_entitlements(person_id,entitlement_key,granted_by)
 select '${a.id}',k,'admin' from unnest(array['ic','rockwell','bsc-inner-circle','ic']) k;`);
assert.deepEqual(await badge(a),['mastermind','boardroom','inner','ic','rockwell','club','founding','triple']);
await db.exec("update member_entitlements set revoked_at=now(),revoked_by='admin' where entitlement_key='club-room'");
assert.deepEqual(await badge(a),['mastermind','boardroom','inner','ic','rockwell','triple']);
await db.exec("update chat_shortscout_authorization set decision='deny',membership_level=null");
assert.deepEqual(await badge(a),['boardroom','inner','ic','rockwell','triple']);
assert.deepEqual(await badge(b),[]);
await db.exec(`
 create temporary table seed as select gen_random_uuid() id, n from generate_series(1,2000-(select count(*)::int from member_people)) n;
 insert into auth.users(id) select id from seed;
 insert into profiles select id,'seed'||n||'@example.test','admin' from seed;
 insert into member_people(id,email) select id,email from profiles join seed using(id);
 insert into member_entitlements(person_id,entitlement_key,granted_by) select id,'ic','admin' from seed;
 select longboard_chat_link_member(id,'Seed '||n,null) from seed where n<=200;
 analyze member_people; analyze profiles; analyze member_entitlements; analyze longboard_chat_members;
`);
assert.equal((await one('select count(*) n from member_people')).n,2000);
const ids=(await rows('select m.id from longboard_chat_members m join seed s on s.id=m.user_id')).map(m=>m.id);
assert.equal(ids.length,200);
await db.exec('set role service_role');
const start=performance.now();
const result=await rows('select * from chat_member_badges($1)',[ids]);
console.log('200 IDs / 2,000 synthetic people (PGlite): '+(performance.now()-start).toFixed(1)+' ms');
assert.equal(result.length,200);
for(const r of result)assert.deepEqual(r.badges,['ic']);
await db.exec('reset role');
await db.exec(await readFile(root+'supabase/rollbacks/'+migration+'.down.sql','utf8'));
assert.equal((await one("select to_regprocedure('chat_member_badges(uuid[])') f")).f,null);
await db.exec(await readFile(root+'supabase/migrations/'+migration+'.sql','utf8')+'\n-- reapply');
assert.deepEqual(await badge(a),['boardroom','inner','ic','rockwell','triple']);
console.log('PASS directory levels, linked people, bots, expiry, revocation, founding, triple, permissions, batch limit, rollback and reapply');
await db.close();
