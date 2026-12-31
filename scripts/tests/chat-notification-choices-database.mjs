import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { readFile, writeFile, unlink } from 'node:fs/promises';

const root = new URL('../../', import.meta.url).pathname;
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.slice(0, source.indexOf('function user(p)')) + '\nexport { db, people };';
const target = new URL(`.chat-notification-choices-db-${process.pid}.mjs`, import.meta.url);
await writeFile(target, source);
let db, people;
try { ({ db, people } = await import(target.href)); } finally { await unlink(target); }

const name = '20270302120000_chat_notification_choices';
const up = await readFile(root+'supabase/migrations/'+name+'.sql','utf8');
const down = await readFile(root+'supabase/rollbacks/'+name+'.down.sql','utf8');
const query = async (sql, args=[]) => (await db.query(sql,args)).rows;
const one = async (...args) => (await query(...args))[0];
let checks = 0;
const eq = (actual, expected, label) => { assert.deepEqual(actual, expected, label); checks++; };
const [sender, recipient] = people;
const account = recipient.id;
await db.exec(down);
await db.exec('delete from chat_push_jobs; delete from chat_push_subscriptions');
await query("insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth,gainers) values($1,'phone','k','a',true),($1,'older','k','a',false)",[account]);
await db.exec(up+'\n-- apply over legacy rows');
await db.exec(up+'\n-- repeat');
const prefs = () => query('select endpoint,dm,room,club_pick,gainers,chart from chat_push_subscriptions order by endpoint');
eq(await prefs(),['older','phone'].map(endpoint=>({endpoint,dm:true,room:true,club_pick:true,gainers:endpoint==='phone',chart:false})), 'legacy choices');
for (const fn of ['chat_push_signin_open','filter_chat_push_job','set_chat_push_choice','queue_chat_chart_push','save_chat_push_subscription','claim_chat_push_job','prepare_chat_push_job']) {
  eq(await one(`select proconfig,has_function_privilege('anon',oid,'execute') a,has_function_privilege('authenticated',oid,'execute') b,has_function_privilege('service_role',oid,'execute') c from pg_proc where proname=$1`,[fn]),
    {proconfig:['search_path=""'],a:false,b:false,c:true},fn);
}
const toggle = async (kind,on,actor=account) => (await one(kind==='gainers'
  ? "select set_chat_push_gainers($1,'phone',$2) ok"
  : "select set_chat_push_choice($1,'phone',$2,$3) ok",
  kind==='gainers'?[actor,on]:[actor,kind,on])).ok;
await db.exec("delete from chat_push_subscriptions where endpoint='older'");
const worker = randomUUID(), alert = randomUUID();
const claim = async () => (await one('select claim_chat_push_job($1) j',[worker])).j;
const prepare = async job => (await one('select prepare_chat_push_job($1,$2) j',[job.id,worker])).j;
const fire = (armed) => query("select queue_chat_chart_push($1,$2,$3,'time','DFLI',4.25)",[account,alert,armed]);
const conversation = (await one("update longboard_chat_conversations set status='accepted' where requester_id in ($1,$2) and recipient_id in ($1,$2) returning id",[sender.member.id,recipient.member.id])).id;
const pick = (await one("select post_chat_club_pick('2026-12-10','ACME','auto','ACME pick',$1::jsonb) r",[JSON.stringify({ticker:'ACME',name:'Acme',day:'2026-12-10',at:'2026-12-10T14:00:00Z',source:'auto',price:4.5,changePct:52.6})])).r.messageId;
let seq=7000;
const producers = {
  dm:()=>query("insert into longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values($1,$2,gen_random_uuid(),'hello')",[conversation,sender.member.id]),
  room:()=>query("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Tester',$2,'social')",[sender.member.id,'@Bob hello '+seq++]),
  club_pick:()=>query('select queue_chat_club_pick_push($1)',[pick]),
  gainers:()=>query("select ingest_chat_gainers_alert('-100123',$1,now(),'🚨 TEST (+25.00%) 🕒 Pre-Market')",[seq++]),
  chart:()=>fire('first'),
};
await db.exec('set role service_role');
for (const [kind,produce] of Object.entries(producers)) {
  eq(await toggle(kind,true,sender.id),false,kind+' another account’s device');
  eq(await toggle(kind,false),true);
  await produce();
  eq(await query('select kind from chat_push_jobs'),[],kind+' disabled');
  await toggle(kind,true);
  await produce();
  eq(await query('select kind from chat_push_jobs'),[{kind}],kind+' enabled');
  await toggle(kind,false);
  eq(await claim(),null,kind+' disabled before claim');
  await db.exec('delete from chat_push_jobs');
  await toggle(kind,true);
  await produce();
  const job=await claim();
  eq((await prepare(job)).kind,kind);
  await toggle(kind,false);
  eq(await prepare(job),null,kind+' disabled before prepare');
  await db.exec('delete from chat_push_jobs');
}
await toggle('chart',true);
await db.exec("update chat_push_subscriptions set updated_at=now()-interval '5 seconds'");
await query("insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth,updated_at) values($1,'older','k','a',now()-interval '1 day')",[account]);
await query("select save_chat_push_subscription($1,'computer','k','a')",[account]);
eq((await prefs())[0],{endpoint:'computer',dm:false,room:false,club_pick:false,gainers:false,chart:true},'copies latest');
await fire('one'); await fire('one'); await fire('two');
eq(await query('select count(*)::int n,count(distinct source_id)::int fires from chat_push_jobs group by subscription_id'),[{n:2,fires:2},{n:2,fires:2}]);
const job=await claim();
const data=await prepare(job);
eq(data.chart,{account,symbol:'DFLI',price:4.25});
eq(data.access.longboard,true);
await db.exec('reset role');
for (const [change,back] of [["banned_until=now()+interval '1 day'",'banned_until=null'],['deleted_at=now()','deleted_at=null']]) {
  await query(`update auth.users set ${change} where id=$1`,[account]);
  eq(await prepare(job),null,'suspended or deleted sign-in');
  await query(`update auth.users set ${back} where id=$1`,[account]);
}
eq((await prepare(job)).kind,'chart','suspension over');
await query('update chat_accounts set longboard_user_id=null where id=$1',[account]);
eq((await prepare(job)).access.longboard,false,'lost profile is visible at send time');
await db.exec(down+'\n-- roll back pending jobs');
eq(await query("select kind from chat_push_jobs where kind='chart'"),[]);
await db.exec(up+'\n-- reapply');
await db.close();
console.log('PASS',checks,'notification choice checks');
