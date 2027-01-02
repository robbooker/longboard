// Run the mobile fixture up to (but excluding) the HTTP server. Synthetic rows only.
import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
import {createHash,randomUUID} from 'node:crypto';

const fixture=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
const target=new URL(`.chat-code-db-${process.pid}.mjs`,import.meta.url);
const end=fixture.indexOf('function user(p)');
assert(end>0);
await writeFile(target,fixture.slice(0,end).replace(/^console[.]log.*$/gm,'')+'export {db,people};');
let db,people;
try { ({db,people}=await import(target.href)); } finally { await unlink(target); }
const q=async(sql,args=[])=>(await db.query(sql,args)).rows;
const one=async(...args)=>(await q(...args))[0];
const value=async(sql,args)=>(await one('select '+sql+' as result',args)).result;
const hash=()=>createHash('sha256').update(randomUUID()).digest('hex');
const eq=assert.deepStrictEqual;
const rollback=await readFile(new URL('../../supabase/rollbacks/20270308120000_chat_join_code_account.down.sql',import.meta.url),'utf8');
const code=randomUUID(),source=randomUUID(),subject=randomUUID(),email='code-pair@example.test';
const join=()=>value('chat_join_code_account($1,$2)',[code,source]);
const closed=()=>value("member_closed_session($1,'{rockwell}')",[email]);
const provider=()=>value('member_open_provider_session($1)',[email]);
const context=token=>value('chat_session_request_context($1)',[token]);
const temporary=async fn=>{
 await db.exec('begin');
 try { await fn(); } finally { await db.exec('rollback'); }
};

await q('select count(*) from public.chat_merge_account_columns()');
await q('insert into chat_accounts(id) values($1),($2)',[code,source]);
const person=(await one('insert into member_people(email,chat_account_id,shortscout_id) values($1,$2,$3) returning id',[email,code,subject])).id;
await q("insert into member_entitlements(person_id,entitlement_key,granted_by) values($1,'rockwell','admin')",[person]);
await q("insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,'monthly')",[subject,source]);
const live=hash();
await q("insert into chat_sessions(token_hash,account_id,expires_at) values($1,$2,now()+interval '1 day')",[live,source]);
// Compare every stored public row. The two audit tables are retained by design.
const tables=(await q("select tablename from pg_tables where schemaname='public' order by 1")).map(r=>r.tablename);
async function snapshot(audit=false){
 const result={};
 for(const t of tables){
  if(!audit && ['chat_profile_merges','chat_profile_merge_log'].includes(t)) continue;
  result[t]=(await q(`select to_jsonb(x)::text j from public."${t}" x`)).map(r=>r.j).sort();
 }
 return result;
}
for(const mode of ['adopt','attach']) await temporary(async()=>{
 const profile=(await value("longboard_chat_link_member($1,'Solo Pilot',null)",[mode==='adopt'?source:code])).id;
 const original=await snapshot();
 const joined=await join();
 eq(joined.mode,mode);
 eq(await q('select id,user_id from longboard_chat_members where user_id in ($1,$2)',[code,source]),[{id:profile,user_id:code}]);
 await db.exec('savepoint sessions');
 const a=hash(),b=hash();
 eq((await value("member_closed_session($1,'{rockwell}',$2,$3)",[email,await closed(),a])).status,'ok');
 eq((await value('member_open_provider_session($1,$2,$3)',[email,await provider(),b])).status,'ok');
 eq([(await context(a)).account,(await context(b)).account],[code,code]);
 await db.exec('rollback to sessions');
 await value('chat_unmerge_linked_profile($1)',[joined.mergeId]);
 eq(await snapshot(),original);
});
const kept=(await value("longboard_chat_link_member($1,'Code Pilot',null)",[code])).id;
const retired=(await value("longboard_chat_link_member($1,'Scout Pilot',null)",[source])).id;
await q("update longboard_chat_members set avatar_path='00000000-0000-4000-8000-000000000123' where id=$1",[retired]);
const msg=(await one("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Scout Pilot','hello','social') returning id",[retired])).id;
await q('insert into longboard_chat_reactions(message_id,guest_id,active) values($1,$2,true)',[msg,retired]);
const conv=(await one("insert into longboard_chat_conversations(requester_id,recipient_id,status) values($1,$2,'accepted') returning id",[retired,people[0].member.id])).id;
await q("insert into longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values($1,$2,$3,'hello')",[conv,retired,randomUUID()]);
await q("insert into chat_room_reads(account_id,room_slug,through_seq) values($1,'social',7) on conflict(account_id,room_slug) do update set through_seq=7",[source]);
await q("insert into chat_conversation_pins(account_id,room_slug) values($1,'social')",[source]);
await q("insert into chat_push_subscriptions(account_id,endpoint,p256dh,auth) values($1,'https://push.example.test/pilot','fixture','fixture')",[source]);
await q("insert into chat_room_notification_levels(account_id,room_slug,level) values($1,'social','muted')",[source]);

await q("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Fixture','@Scout Pilot hello','social')",[people[0].member.id]);
assert(await one('select 1 from chat_activity_counters where account_id=$1',[source]));
const before=await snapshot();
for(const pair of [[null,source],[code,null],[source,code]]){
 await assert.rejects(()=>value('chat_join_code_account($1,$2)',pair),/join_identity_mismatch/);
}
await temporary(async()=>{
 const other=randomUUID(),sub=randomUUID();
 await q('insert into chat_accounts(id) values($1)',[other]);
 await q("insert into member_people(email,shortscout_id) values('other@example.test',$1)",[sub]);
 await q("insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$2,'monthly')",[sub,other]);
 await assert.rejects(()=>value('chat_join_code_account($1,$2)',[code,other]),/join_identity_mismatch/);
});
await temporary(async()=>{
 // A different owner isolates the AI code check from the agent ownership check.
 const agent=await one("insert into chat_agents(owner_id,name) values($1,'Code Helper') returning id",[code]);
 await q("insert into chat_ai_clients(client_id,kind,name,redirect_uris) values('fixture-client','dcr','Fixture','{https://example.test}')");
 await q(`insert into chat_ai_codes(hash,client_id,account_id,agent_id,redirect_uri,challenge,resource)
  values($1,'fixture-client',$2,$3,'https://example.test',repeat('c',43),'https://chat.robbooker.com/api/ai/mcp')`,[hash(),source,agent.id]);
 await assert.rejects(join,/join_source_owns_bot/);
});
for(const [sql,args,error] of [
 ["insert into chat_agents(owner_id,name) values($1,'Idle Helper')",[source],/join_source_owns_bot/],
 ["insert into member_people(email,chat_account_id) values('directory@example.test',$1)",[source],/join_identity_mismatch/],
 ["insert into chat_bot_accounts(account_id,allowed_rooms) values($1,'{social}')",[source],/merge_bot_account/],
 ["insert into profiles(id,email,role) values($1,$2,'admin')",[randomUUID(),email],/join_privileged/],
 ["insert into chat_member_managers(user_id) values($1)",[code],/join_privileged/],
 ["update chat_accounts set longboard_user_id=$1 where id=$1",[code],/join_privileged/],
 ["insert into profiles(id,email,role) values($1,$2,'user')",[randomUUID(),email],/join_privileged/],
 ["update member_people set shortscout_id=$1 where id=$2",[randomUUID(),person],/join_identity_mismatch/],
 ["insert into chat_shortscout_membership_links(lb_account_id,source_account_id,subject) values($1,$2,$3)",[code,source,subject],/join_already_linked/],
]){
 await temporary(async()=>{
  await q('insert into auth.users(id) values($1)',[code]);
  await q(sql,args);
  await assert.rejects(join,error);
 });
}
eq(await snapshot(),before);
const definition=await value("pg_get_functiondef('chat_account_has_room(uuid,text)'::regprocedure)");
const rooms=[...definition.match(/p_room not in \(([^)]+)\)/i)[1].matchAll(/'([^']+)'/g)].map(m=>m[1]);
const access=async account=>(await q('select room from unnest($1::text[]) room where chat_account_has_room($2,room) order by room',[rooms,account])).map(r=>r.room);
const purchased=await access(code),scout=await access(source);
assert(purchased.includes('rockwell')&&!scout.includes('rockwell'));
assert(scout.includes('social')&&!purchased.includes('social'));
eq([(await closed()).account,(await provider()).account],[code,source]);
for(const role of ['anon','authenticated','service_role']){
 eq(await value("has_function_privilege($1,'chat_join_code_account(uuid,uuid)','execute')",[role]),false);
}
await temporary(async()=>{
 await q("update chat_provider_identities set membership_level='mastermind' where account_id=$1",[source]);
 await q("update chat_shortscout_authorization set membership_level='mastermind' where subject=$1",[subject]);
 const mastermind=await access(source);
 assert(mastermind.includes('shortscout'));
 await join();
 eq(await access(code),[...new Set([...purchased,...mastermind])].sort());
 const deny=()=>q("update chat_shortscout_authorization set decision='deny',membership_level=null where subject=$1",[subject]);
 await deny();
 eq(await access(code),purchased);
 await q("update member_entitlements set ends_at=now()-interval '1 hour' where person_id=$1",[person]);
 eq(await access(code),[]);
 await q("update chat_shortscout_authorization set decision='allow',membership_level='mastermind' where subject=$1",[subject]);
 eq(await access(code),mastermind);
});
const result=await join();
eq(result.mode,'merge');
const joined=await snapshot(true);
await assert.rejects(join,/join_already_linked/);
eq(await snapshot(true),joined);
await assert.rejects(()=>db.exec(rollback),/undo active code joins/);
eq(await access(code),[...new Set([...purchased,...scout])].sort());
const combined=await value('chat_account_rooms($1,$2)',[code,rooms]);
eq(combined.sort(),await access(code));
for(const room of ['main','admins','mgmt','shortscout']) assert(!combined.includes(room));
eq(await q('select id,display_name,avatar_path from longboard_chat_members where user_id in ($1,$2)',[code,source]),
 [{id:kept,display_name:'Scout Pilot',avatar_path:'00000000-0000-4000-8000-000000000123'}]);
eq((await context(live)).account,code);
eq((await one('select member_id,guest_id from longboard_chat_messages where id=$1',[msg])),{member_id:kept,guest_id:kept});
eq((await one('select guest_id from longboard_chat_reactions where message_id=$1',[msg])).guest_id,kept);
eq((await one('select sender_id from longboard_chat_direct_messages where conversation_id=$1',[conv])).sender_id,kept);
for(const [table,condition] of [['chat_room_reads','through_seq=7'],['chat_conversation_pins',"room_slug='social'"],
 ['chat_push_subscriptions',"endpoint='https://push.example.test/pilot'"],['chat_room_notification_levels',"level='muted'"]]){
 eq(await q(`select account_id from ${table} where account_id in ($1,$2) and ${condition}`,[code,source]),[{account_id:code}]);
}

// Roll back subsequent sign-ins and access changes separately. Undo owns only the merge.
await temporary(async()=>{
 await db.exec('set local role service_role');
 const offer=await closed(),token=hash();
 // oneSignIn deduplicates these offers by account.
 eq([offer.account,(await provider()).account],[code,code]);
 eq(await value("member_closed_session($1,'{rockwell}',$2,$3)",[email,offer,token]),{status:'ok',account:code,member:true});
 const ctx=await context(token);
 eq([ctx.account,ctx.longboard,ctx.role,ctx.boardroom,ctx.member,ctx.shortscout.decision],[code,false,null,false,['rockwell'],'allow']);
 const state=hash(),proof=hash(),challenge='c'.repeat(43);
 await q("insert into chat_login_requests(state_hash,challenge,return_room,subject,membership_level,code_hash) values($1,$2,'social',$3,'monthly',$4)",[state,challenge,subject,proof]);
 eq((await value('consume_chat_login($1,$2,$3,null,$4)',[state,proof,challenge,hash()])).accountId,code);
 await db.exec('reset role');
 await q("update chat_shortscout_authorization set valid_until=now()-interval '1 hour' where subject=$1",[subject]);
 eq((await context(token)).shortscout.mode,'absent');
 eq(await access(code),purchased);
 await q("update chat_shortscout_authorization set decision='deny',membership_level=null where subject=$1",[subject]);
 eq((await context(token)).shortscout.mode,'absent');
 eq(await access(code),purchased);
 eq((await closed()).account,code);
 await q('delete from chat_shortscout_authorization where subject=$1',[subject]);
 eq(await access(code),purchased);
 eq((await context(token)).shortscout.mode,'absent');
 eq(await value("chat_account_room_recipient_eligible($1,'social')",[code]),false);
});
await temporary(async()=>{
 await q("update member_entitlements set ends_at=now()-interval '1 hour' where person_id=$1",[person]);
 eq((await closed()).status,'no_access');
 const offer=await provider(),token=hash();
 eq(offer.account,code);
 eq(await value('member_open_provider_session($1,$2,$3)',[email,offer,token]),{status:'ok',member:true});
 eq((await context(token)).account,code);
 eq(await access(code),scout);
});
await value('chat_unmerge_linked_profile($1)',[result.mergeId]);
const after=await snapshot();
for(const t of Object.keys(before)) assert(JSON.stringify(before[t])===JSON.stringify(after[t]),'undo changed '+t);
await db.exec(rollback+'\n-- retry after undo');
eq(await value("to_regprocedure('chat_join_code_account(uuid,uuid)')"),null);
eq([(await closed()).account,(await provider()).account],[code,source]);
const unjoined=async()=>[await value('chat_shortscout_binding($1)',[source]),await access(source)];
const baseline=await unjoined();
assert(baseline[0] && baseline[1].length);
const oldClosed=await value("pg_get_functiondef('member_closed_session(text,text[],jsonb,text)'::regprocedure)");
const up=await readFile(new URL('../../supabase/migrations/20270308120000_chat_join_code_account.sql',import.meta.url),'utf8');
await db.exec(up+'\n-- reapply');
eq(await unjoined(),baseline);
await temporary(async()=>{
 await db.exec(oldClosed);
 await assert.rejects(join,/join_patches_missing/);
});
await q("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Scout Pilot','back again','social')",[retired]);
const again=await join();
eq(again.mode,'merge');
assert.notEqual(again.mergeId,result.mergeId);
eq((await provider()).account,code);
await value('chat_unmerge_linked_profile($1)',[again.mergeId]);
await db.exec(rollback+'\n-- second rollback');
await db.exec('drop table chat_member_managers cascade');
await db.exec(up+'\n-- deferred manager table');
eq(await value("to_regprocedure('chat_join_code_account(uuid,uuid)')"),null);
await db.close();
console.log('PASS join code account, access, history, refusals, undo and rollback');
