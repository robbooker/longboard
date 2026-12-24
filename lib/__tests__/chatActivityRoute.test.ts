import {beforeEach,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const mocks=vi.hoisted(()=>({auth:vi.fn(),rpc:vi.fn(),from:vi.fn(),origin:vi.fn()}));
vi.mock('@/lib/chatAuth',()=>({requireChatUser:mocks.auth}));
vi.mock('@/lib/chatAdmin',()=>({createChatAdminClient:()=>({rpc:mocks.rpc,from:mocks.from}),requestOriginAllowed:mocks.origin}));
import {GET,POST} from '@/app/api/chat/activity/route';
import {activityMayUseRecent,forgetRecentActivity,resetBellCountersForTests} from '@/lib/chatReads/activity';
import {forgetLiveBroadcastsForTests} from '@/lib/chatGoLiveAlertsServer';
const id='10000000-0000-4000-8000-000000000001';
const req=(body?:unknown)=>new NextRequest('https://example.test/api/chat/activity',body===undefined?{}:{method:'POST',body:JSON.stringify(body)});
const table={select:vi.fn(),eq:vi.fn(),maybeSingle:vi.fn(),upsert:vi.fn()};
beforeEach(()=>{vi.restoreAllMocks();forgetRecentActivity(id);vi.clearAllMocks();mocks.origin.mockReturnValue(true);mocks.auth.mockResolvedValue({ok:true,user:{id},access:{longboard:true,boardroom:true,shortscout:false,admin:false}});mocks.rpc.mockResolvedValue({data:{mentionCount:2,dmCount:1},error:null});table.select.mockReturnValue(table);table.eq.mockReturnValue(table);table.maybeSingle.mockResolvedValue({data:null,error:null});table.upsert.mockResolvedValue({error:null});mocks.from.mockReturnValue(table);});
it('requires authentication and rejects foreign origins',async()=>{
 mocks.auth.mockResolvedValue({ok:false,status:401,error:'unauthorized'});
 expect((await GET(req())).status).toBe(401);expect((await POST(req({kind:'all'}))).status).toBe(401);
 mocks.origin.mockReturnValue(false);expect((await POST(req({kind:'all'}))).status).toBe(403);expect(mocks.rpc).not.toHaveBeenCalled();
});
it('derives the account and room access from the session',async()=>{
 const response=await GET(req());expect(response.headers.get('cache-control')).toContain('no-store');
 expect(mocks.rpc).toHaveBeenCalledWith('chat_activity_inbox',{actor:id,rooms:['main','social','lb-announcements','gainers','lb-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','rockwell','rockwell-announcements','ic-webinar','options-alerts','public-webinar']});
 await POST(req({kind:'all',actor:'forged',rooms:['shortscout'],mentionThrough:4,dmThrough:9}));
 expect(mocks.rpc).toHaveBeenLastCalledWith('read_chat_activity',{actor:id,rooms:['main','social','lb-announcements','gainers','lb-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','rockwell','rockwell-announcements','ic-webinar','options-alerts','public-webinar'],mention_through:4,mention_id:null,dm_through:9,dm_conversation:null});
});
it('validates room access and snapshot cursors before writes',async()=>{
 expect((await POST(req({kind:'room',room:'shortscout',mentionThrough:1}))).status).toBe(403);
 for(const mentionThrough of [-1,1.2,'1',null,Number.MAX_SAFE_INTEGER+1])expect((await POST(req({kind:'all',mentionThrough,dmThrough:0}))).status).toBe(400);
 expect((await POST(req({kind:'mention',id:'bad',mentionThrough:1}))).status).toBe(400);expect(mocks.rpc).not.toHaveBeenCalled();
});
it('keeps read actions scoped to their type and selected item',async()=>{
 await POST(req({kind:'dm',id,dmThrough:3,mentionThrough:100}));expect(mocks.rpc).toHaveBeenLastCalledWith('read_chat_activity',{actor:id,rooms:['main','social','lb-announcements','gainers','lb-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','rockwell','rockwell-announcements','ic-webinar','options-alerts','public-webinar'],mention_through:0,mention_id:null,dm_through:3,dm_conversation:id});
 mocks.rpc.mockClear();await POST(req({kind:'room',room:'social',mentionThrough:2,dmThrough:99,roomThrough:8}));expect(mocks.rpc).toHaveBeenCalledTimes(1);expect(mocks.rpc).toHaveBeenCalledWith('read_chat_room',{actor:id,room:'social',through_seq:8});
});
it('acknowledges exact visible targets with independent observed event boundaries',async()=>{
 expect((await POST(req({kind:'visible',actor:'forged',scope:{kind:'room',room:'main'},messageIds:[id],mentionThrough:11,reactionThrough:3}))).status).toBe(200);
 expect(mocks.rpc).toHaveBeenLastCalledWith('read_visible_chat_notifications',{actor:id,p_room:'main',p_conversation:null,p_message_ids:[id],p_mention_through:11,p_reaction_through:3});
 expect((await POST(req({kind:'visible',scope:{kind:'dm',conversationId:id},messageIds:[id],mentionThrough:0,reactionThrough:4}))).status).toBe(200);
 expect(mocks.rpc).toHaveBeenLastCalledWith('read_visible_chat_notifications',{actor:id,p_room:null,p_conversation:id,p_message_ids:[id],p_mention_through:0,p_reaction_through:4});
});
it('rejects invalid, unbounded, duplicate and cross-scope visible snapshots',async()=>{
 const body={kind:'visible',scope:{kind:'room',room:'main'},messageIds:[id],mentionThrough:2,reactionThrough:3};
 for(const patch of [{messageIds:[]},{messageIds:[id,id]},{messageIds:Array(101).fill(id)},{messageIds:['wrong']},{mentionThrough:null},{reactionThrough:-1},{reactionThrough:1.5},{scope:{kind:'room',room:'main',conversationId:id}},{scope:{kind:'dm',conversationId:id}},{scope:{kind:'dm',conversationId:'bad'},mentionThrough:0}])expect((await POST(req({...body,...patch}))).status).toBe(400);
 expect((await POST(req({...body,scope:{kind:'room',room:'shortscout'}}))).status).toBe(403);
 expect(mocks.rpc).not.toHaveBeenCalled();
});
it('does not acknowledge a visible read if scope is revoked or the database fails',async()=>{
 const body={kind:'visible',scope:{kind:'dm',conversationId:id},messageIds:[id],mentionThrough:0,reactionThrough:3};
 mocks.rpc.mockResolvedValue({error:{message:'conversation_unavailable'}});expect((await POST(req(body))).status).toBe(403);
 mocks.rpc.mockResolvedValue({error:{message:'failure'}});expect((await POST(req(body))).status).toBe(503);
});
it('reports database failures without pretending a read succeeded',async()=>{
 mocks.rpc.mockResolvedValue({error:{message:'failure'}});expect((await GET(req())).status).toBe(503);expect((await POST(req({kind:'all',mentionThrough:1,dmThrough:1}))).status).toBe(503);
});
it('acknowledges reaction events separately without moving room or DM message cursors',async()=>{
 await POST(req({kind:'reaction',id,reactionThrough:44,dmThrough:900,mentionThrough:800}));
 expect(mocks.rpc).toHaveBeenLastCalledWith('read_chat_activity_notifications',{actor:id,rooms:['main','social','lb-announcements','gainers','lb-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','rockwell','rockwell-announcements','ic-webinar','options-alerts','public-webinar'],mention_through:0,mention_id:null,dm_through:0,dm_conversation:null,reaction_through:44,reaction_id:id});
});
it('includes the independent reaction snapshot in explicit all-read and rejects forged cursors',async()=>{
 await POST(req({kind:'all',mentionThrough:5,dmThrough:6,reactionThrough:7}));
 expect(mocks.rpc).toHaveBeenLastCalledWith('read_chat_activity_notifications',expect.objectContaining({mention_through:5,dm_through:6,reaction_through:7,reaction_id:null}));
 mocks.rpc.mockClear();
 for(const reactionThrough of [-1,1.5,'3',Number.MAX_SAFE_INTEGER+1])expect((await POST(req({kind:'reaction',id,reactionThrough}))).status).toBe(400);
 expect(mocks.rpc).not.toHaveBeenCalled();
});
it('#498: serves the closed bell\'s timer reads (and old windows) a recent bell for 10 s, never after a mark-read',async()=>{
 let now=Date.now()+1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
 const get=(query?:string)=>GET(new NextRequest(`https://example.test/api/chat/activity${query?`?${query}`:''}`));
 expect((await get()).status).toBe(200);expect(mocks.rpc).toHaveBeenCalledTimes(2);
 now+=9000;expect(await (await get()).json()).toEqual(expect.objectContaining({mentionCount:2}));expect(mocks.rpc).toHaveBeenCalledTimes(2);
 // A current window's timer read (why present) now shares it too.
 await get('view=a&why=timer&lists=0');expect(mocks.rpc).toHaveBeenCalledTimes(2);
 now+=1001;await get('view=a&why=timer&lists=0');expect(mocks.rpc).toHaveBeenCalledTimes(4);
 now+=1;await get('view=b&why=timer&lists=0');expect(mocks.rpc).toHaveBeenCalledTimes(4);
 now+=1;await POST(req({kind:'all',mentionThrough:1,dmThrough:1}));expect(mocks.rpc).toHaveBeenCalledTimes(5);
 now+=1;await get('view=a&why=timer&lists=0');expect(mocks.rpc).toHaveBeenCalledTimes(7);
});
it('#498: reads prompted by a change, a returning tab, a first read or the open bell always go to the database',async()=>{
 let now=Date.now()+1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
 const get=(query:string)=>GET(new NextRequest(`https://example.test/api/chat/activity?view=a&${query}`));
 await get('why=timer&lists=0');expect(mocks.rpc).toHaveBeenCalledTimes(2);
 const fresh=['why=signal:activity&lists=0','why=signal:activity%2Binbox&lists=0','why=again:signal:activity&lists=0','why=signal:stream-sync&lists=0','why=visible&lists=0','why=online&lists=0','why=foreground&lists=0','why=start&lists=0','why=direct&lists=0','why=lists&lists=1','why=timer&lists=1','lists=1'];
 for(const query of fresh){mocks.rpc.mockClear();now+=1;await get(query);expect(mocks.rpc,query).toHaveBeenCalledTimes(2);}
 expect(activityMayUseRecent(new URLSearchParams('why=timer&lists=0'))).toBe(true);
 expect(activityMayUseRecent(new URLSearchParams('why=again:timer'))).toBe(true);
 expect(activityMayUseRecent(new URLSearchParams(''))).toBe(true);
 expect(activityMayUseRecent(new URLSearchParams('lists=1'))).toBe(false);
 expect(activityMayUseRecent(new URLSearchParams('why=timer-ish'))).toBe(false);
 // #669: a hidden tab's slow numbers read is a routine re-check; it never asks for the lists.
 expect(activityMayUseRecent(new URLSearchParams('why=hidden-tab&lists=0'))).toBe(true);
 expect(activityMayUseRecent(new URLSearchParams('why=hidden-tab&lists=1'))).toBe(false);
 expect(activityMayUseRecent(new URLSearchParams('why=hidden-tabs'))).toBe(false);
});
it('does not keep a bell read that was in flight during a mark-read',async()=>{
 let now=Date.now()+1000;vi.spyOn(Date,'now').mockImplementation(()=>now);
 let release!:()=>void;const gate=new Promise<void>((r)=>{release=r;});
 mocks.rpc.mockImplementation(async(name:string)=>{if(name==='chat_activity_inbox')await gate;return {data:{mentionCount:2},error:null};});
 const stale=GET(req());now+=5;await POST(req({kind:'all',mentionThrough:1,dmThrough:1}));release();await stale;
 mocks.rpc.mockClear();now+=5;await GET(req());expect(mocks.rpc).toHaveBeenCalledTimes(2);
});
it('returns default toastPreferences on GET when no row exists or the table read fails, and saved values when present',async()=>{
 // A public-webinar-only guest has no Superstar Shorts: the same two columns and the same payload as before.
 mocks.auth.mockResolvedValue({ok:true,user:{id},access:{longboard:false,shortscout:false,admin:false,member:['public-webinar']}});
 const defaultBody=await (await GET(req())).json();
 expect(defaultBody.toastPreferences).toEqual({mentions:false,webinar:true});
 expect(mocks.from).toHaveBeenCalledWith('chat_toast_preferences');
 expect(mocks.from.mock.calls.filter(([name])=>name==='chat_toast_preferences')).toHaveLength(1);
 expect(table.select).toHaveBeenCalledWith('mentions,webinar');

 forgetRecentActivity(id);
 table.maybeSingle.mockResolvedValueOnce({data:{mentions:true,webinar:false,superstar:false},error:null});
 const savedBody=await (await GET(req())).json();
 expect(savedBody.toastPreferences).toEqual({mentions:true,webinar:false});
 expect(JSON.stringify(savedBody)).not.toContain('superstar');

 forgetRecentActivity(id);
 table.maybeSingle.mockResolvedValueOnce({data:null,error:{message:'relation does not exist'}});
 const fallbackRes=await GET(req());
 expect(fallbackRes.status).toBe(200);
 expect((await fallbackRes.json()).toastPreferences).toEqual({mentions:false,webinar:true});
 expect(table.maybeSingle).toHaveBeenCalledTimes(3);
});
it('reads the superstar pop-up choice (on by default) for every member who can open Superstar Shorts, in the same single read',async()=>{
 resetBellCountersForTests();
 // The default sign-in here is an ordinary member, not an admin.
 const defaultBody=await (await GET(req())).json();
 // This member can also open the Stock Club room, so the Stock Club choice (off by default) comes too.
 expect(defaultBody.toastPreferences).toEqual({mentions:false,webinar:true,superstar:true,club:false});
 expect(mocks.from.mock.calls.filter(([name])=>name==='chat_toast_preferences')).toHaveLength(1);
 expect(table.select).toHaveBeenCalledWith('mentions,webinar,superstar,club');

 forgetRecentActivity(id);
 table.maybeSingle.mockResolvedValueOnce({data:{mentions:true,webinar:false,superstar:false,club:true},error:null});
 expect((await (await GET(req())).json()).toastPreferences).toEqual({mentions:true,webinar:false,superstar:false,club:true});

 // Before the migration: the missing column costs one extra read once, then none for a minute.
 forgetRecentActivity(id);
 table.maybeSingle.mockClear();table.select.mockClear();
 table.maybeSingle
  .mockResolvedValueOnce({data:null,error:{code:'42703',message:'column chat_toast_preferences.superstar does not exist'}})
  .mockResolvedValueOnce({data:{mentions:true,webinar:false},error:null});
 expect((await (await GET(req())).json()).toastPreferences).toEqual({mentions:true,webinar:false,superstar:true,club:false});
 expect(table.maybeSingle).toHaveBeenCalledTimes(2);
 expect(table.select).toHaveBeenLastCalledWith('mentions,webinar,club');
 forgetRecentActivity(id);
 table.maybeSingle.mockClear();table.select.mockClear();
 expect((await (await GET(req())).json()).toastPreferences).toEqual({mentions:false,webinar:true,superstar:true,club:false});
 expect(table.maybeSingle).toHaveBeenCalledTimes(1);
 expect(table.select).toHaveBeenCalledWith('mentions,webinar,club');
 resetBellCountersForTests();
});
it('reads the Stock Club pop-up choice only for accounts with the Stock Club room, and survives its column not being there yet',async()=>{
 resetBellCountersForTests();
 // Before 20270130120000_chat_toast_club.sql is applied: one extra read once, then none for a minute; the choice is the default (off).
 table.maybeSingle
  .mockResolvedValueOnce({data:null,error:{code:'42703',message:'column chat_toast_preferences.club does not exist'}})
  .mockResolvedValueOnce({data:{mentions:true,webinar:false,superstar:false},error:null});
 expect((await (await GET(req())).json()).toastPreferences).toEqual({mentions:true,webinar:false,superstar:false,club:false});
 expect(table.maybeSingle).toHaveBeenCalledTimes(2);
 expect(table.select).toHaveBeenLastCalledWith('mentions,webinar,superstar');
 forgetRecentActivity(id);
 table.maybeSingle.mockClear();table.select.mockClear();
 await GET(req());
 expect(table.maybeSingle).toHaveBeenCalledTimes(1);
 expect(table.select).toHaveBeenCalledWith('mentions,webinar,superstar');
 resetBellCountersForTests();

 // Both new columns missing: two extra reads once, never more.
 forgetRecentActivity(id);
 table.maybeSingle.mockClear();table.select.mockClear();
 table.maybeSingle
  .mockResolvedValueOnce({data:null,error:{code:'42703',message:'column chat_toast_preferences.superstar does not exist'}})
  .mockResolvedValueOnce({data:null,error:{code:'42703',message:'column chat_toast_preferences.club does not exist'}})
  .mockResolvedValueOnce({data:{mentions:true,webinar:true},error:null});
 expect((await (await GET(req())).json()).toastPreferences).toEqual({mentions:true,webinar:true,superstar:true,club:false});
 expect(table.maybeSingle).toHaveBeenCalledTimes(3);
 resetBellCountersForTests();

 // A member with Superstar Shorts but without the Stock Club room: the choice is neither read nor sent, even when saved on.
 forgetRecentActivity(id);
 table.maybeSingle.mockClear();table.select.mockClear();
 mocks.auth.mockResolvedValue({ok:true,user:{id},access:{longboard:false,shortscout:false,admin:false,member:['reader']}});
 table.maybeSingle.mockResolvedValueOnce({data:{mentions:false,webinar:true,superstar:true,club:true},error:null});
 const body=await (await GET(req())).json();
 expect(body.toastPreferences).toEqual({mentions:false,webinar:true,superstar:true});
 expect(table.select).toHaveBeenCalledWith('mentions,webinar,superstar');
 expect(JSON.stringify(body)).not.toContain('club');
 // And saving it is refused.
 table.upsert.mockClear();
 expect((await POST(req({kind:'toastPreferences',club:true}))).status).toBe(403);
 expect((await POST(req({kind:'toastPreferences',mentions:true,club:true}))).status).toBe(403);
 expect(table.upsert).not.toHaveBeenCalled();
 resetBellCountersForTests();
});
it('saves the Stock Club pop-up choice for a member who can open the Stock Club room',async()=>{
 expect((await POST(req({kind:'toastPreferences',club:true}))).status).toBe(200);
 expect(table.upsert).toHaveBeenCalledWith(
  expect.objectContaining({account_id:id,club:true,updated_at:expect.any(String)}),
  {onConflict:'account_id'},
 );
 expect((await POST(req({kind:'toastPreferences',club:'on'}))).status).toBe(400);
});
it('upserts valid toastPreferences patches, restricts superstar to accounts with the page, and rejects invalid patches with 400',async()=>{
 const res=await POST(req({kind:'toastPreferences',mentions:true}));
 expect(res.status).toBe(200);
 expect(mocks.from).toHaveBeenCalledWith('chat_toast_preferences');
 expect(table.upsert).toHaveBeenCalledWith(
  expect.objectContaining({account_id:id,mentions:true,updated_at:expect.any(String)}),
  {onConflict:'account_id'},
 );
 expect(table.upsert.mock.calls[0][0]).not.toHaveProperty('webinar');

 // A public-webinar-only guest cannot change the superstar pop-up alert preference.
 table.upsert.mockClear();
 mocks.auth.mockResolvedValueOnce({ok:true,user:{id},access:{longboard:false,shortscout:false,admin:false,member:['public-webinar']}});
 expect((await POST(req({kind:'toastPreferences',superstar:false}))).status).toBe(403);
 expect(table.upsert).not.toHaveBeenCalled();

 // An ordinary member can change the superstar pop-up alert preference.
 const adminRes=await POST(req({kind:'toastPreferences',superstar:false}));
 expect(adminRes.status).toBe(200);
 expect(table.upsert).toHaveBeenCalledWith(
  expect.objectContaining({account_id:id,superstar:false,updated_at:expect.any(String)}),
  {onConflict:'account_id'},
 );

 table.upsert.mockClear();
 for(const bad of [
  {kind:'toastPreferences'},
  {kind:'toastPreferences',mentions:'true'},
  {kind:'toastPreferences',webinar:1},
  {kind:'toastPreferences',superstar:'no'},
  {kind:'toastPreferences',unknown:true},
  {kind:'toastPreferences',mentions:true,account_id:'forged'},
 ]){
  expect((await POST(req(bad))).status,JSON.stringify(bad)).toBe(400);
 }
 expect(table.upsert).not.toHaveBeenCalled();

 table.upsert.mockResolvedValueOnce({error:{message:'db error'}});
 expect((await POST(req({kind:'toastPreferences',webinar:false}))).status).toBe(503);
});
it('#668: sends the open broadcasts in the account\'s own rooms with the bell, and nothing for any other room',async()=>{
 const A='20000000-0000-4000-8000-00000000000a',B='20000000-0000-4000-8000-00000000000b';
 // One is live in LB (this account has it) and one in SS (this account does not: shortscout is false).
 const broadcasts={select:()=>broadcasts,is:()=>broadcasts,gt:()=>broadcasts,order:()=>broadcasts,limit:()=>broadcasts,abortSignal:()=>Promise.resolve({data:[{notice_id:A,room_slug:'main'},{notice_id:B,room_slug:'shortscout'}],error:null})};
 mocks.from.mockImplementation((name:string)=>name==='chat_stage_broadcasts'?broadcasts:table);
 forgetLiveBroadcastsForTests();const body=await (await GET(req())).json();
 expect(body.live).toEqual([{id:A,room:'main'}]);
 expect(JSON.stringify(body)).not.toContain(B);
 // With SS access the same read lists both.
 forgetRecentActivity(id);mocks.auth.mockResolvedValue({ok:true,user:{id},access:{longboard:true,boardroom:true,shortscout:true,admin:false}});
 forgetLiveBroadcastsForTests();
 expect((await (await GET(req())).json()).live).toEqual([{id:A,room:'main'},{id:B,room:'shortscout'}]);
});
it('Go Live host: the bell carries the host\'s chat display name, and no account id or anything else about them',async()=>{
 const A='20000000-0000-4000-8000-00000000000a',B='20000000-0000-4000-8000-00000000000b',HOST='77a2d10f-0000-4000-8000-0000000000aa';
 const broadcasts={select:()=>broadcasts,is:()=>broadcasts,gt:()=>broadcasts,order:()=>broadcasts,limit:()=>broadcasts,abortSignal:()=>Promise.resolve({data:[{notice_id:A,room_slug:'main',host_user_id:HOST},{notice_id:B,room_slug:'social',host_user_id:null}],error:null})};
 const members={select:()=>members,in:()=>members,limit:()=>members,abortSignal:()=>Promise.resolve({data:[{user_id:HOST,display_name:'Rob Booker',email:'rob@example.test'}],error:null})};
 mocks.from.mockImplementation((name:string)=>name==='chat_stage_broadcasts'?broadcasts:name==='longboard_chat_members'?members:table);
 forgetLiveBroadcastsForTests();forgetRecentActivity(id);const body=await (await GET(req())).json();
 expect(body.live).toEqual([{id:A,room:'main',host:'Rob Booker'},{id:B,room:'social'}]);
 expect(JSON.stringify(body)).not.toMatch(/77a2d10f|example\.test/);
});
it('#668: the numbers-only answer (the closed bell, lists=0) carries `live` too',async()=>{
 const A='20000000-0000-4000-8000-00000000000a';forgetLiveBroadcastsForTests();
 const broadcasts={select:()=>broadcasts,is:()=>broadcasts,gt:()=>broadcasts,order:()=>broadcasts,limit:()=>broadcasts,abortSignal:()=>Promise.resolve({data:[{notice_id:A,room_slug:'main'}],error:null})};
 mocks.from.mockImplementation((name:string)=>name==='chat_stage_broadcasts'?broadcasts:table);
 vi.stubEnv('CHAT_BELL_COUNTERS','all');resetBellCountersForTests();
 try{
  const body=await (await GET(new NextRequest('https://example.test/api/chat/activity?why=signal:activity&lists=0'))).json();
  expect(mocks.rpc).toHaveBeenCalledWith('chat_activity_counts',expect.anything());
  expect(body.lists).toBe(false);expect(body.live).toEqual([{id:A,room:'main'}]);
 }finally{vi.unstubAllEnvs();resetBellCountersForTests();}
});
it('#668: leaves `live` out, and still answers, when the broadcasts cannot be read',async()=>{
 forgetLiveBroadcastsForTests();
 const response=await GET(req());expect(response.status).toBe(200);expect('live' in await response.json()).toBe(false);
});
