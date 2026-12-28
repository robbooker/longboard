import {beforeEach,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
const mocks=vi.hoisted(()=>({auth:vi.fn(),origin:vi.fn(),rpc:vi.fn(),from:vi.fn(),find:vi.fn(),findLocation:vi.fn(),room:vi.fn(),summaries:vi.fn()}));
vi.mock('@/lib/chatAuth',async(original)=>({...(await original<typeof import('@/lib/chatAuth')>()),requireChatUser:mocks.auth}));
vi.mock('@/lib/chatAdmin',()=>({requestOriginAllowed:mocks.origin,createChatAdminClient:()=>({rpc:mocks.rpc,from:mocks.from}),readPublicRoomState:mocks.room}));
vi.mock('@/lib/chatMembers',()=>({findChatMember:mocks.find,findChatMemberForSession:async(db:unknown,id:string)=>({member:await mocks.find(db,id),cached:false}),findChatMemberLocationForSession:async(db:unknown,id:string)=>({location:await mocks.findLocation(db,id),cached:false}),CHAT_UUID:/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i}));
vi.mock('@/lib/chatRoomSummary',()=>({SUMMARY_THREAD:'room-summaries',summaryConversation:mocks.summaries}));
import {POST} from '@/app/api/chat/updates/route';
import {forgetRecentActivity} from '@/lib/chatReads/activity';
const actor='10000000-0000-4000-8000-000000000001',conversation='20000000-0000-4000-8000-000000000001';
function query(data:unknown=null,error:unknown=null){
 const result={data,error};const q:Record<string,unknown>={};
 for(const method of ['select','eq','in','or','is','order','limit','lt'])q[method]=vi.fn(()=>q);
 q.maybeSingle=vi.fn(async()=>result);q.then=(resolve:(x:unknown)=>unknown)=>Promise.resolve(result).then(resolve);return q;
}
const req=(paths:unknown)=>new NextRequest('https://longboard.test/api/chat/updates',{method:'POST',body:JSON.stringify({paths})});
beforeEach(()=>{vi.clearAllMocks();forgetRecentActivity(actor);mocks.auth.mockResolvedValue({ok:true,user:{id:actor,role:'user'},access:{longboard:true,boardroom:false,shortscout:false,admin:false},serverSession:false});mocks.origin.mockReturnValue(true);mocks.find.mockResolvedValue({id:actor});mocks.findLocation.mockResolvedValue({});mocks.rpc.mockResolvedValue({data:{},error:null});mocks.from.mockImplementation(()=>query());mocks.room.mockResolvedValue({isOpen:true});mocks.summaries.mockResolvedValue(null);});
it('requires a same-origin request and a verified session before database reads',async()=>{
 mocks.origin.mockReturnValue(false);expect((await POST(req(['/api/chat/activity']))).status).toBe(403);expect(mocks.auth).not.toHaveBeenCalled();
 mocks.origin.mockReturnValue(true);mocks.auth.mockResolvedValue({ok:false,status:401,error:'unauthenticated'});
 expect((await POST(req(['/api/chat/activity']))).status).toBe(401);expect(mocks.rpc).not.toHaveBeenCalled();expect(mocks.from).not.toHaveBeenCalled();
});
it('resolves identity once for multiple resources and ignores caller-supplied actors/rooms',async()=>{
 const response=await POST(req(['/api/chat/activity?actor=forged&rooms=main','/api/chat?room=social']));
 expect(response.status).toBe(200);expect(response.headers.get('cache-control')).toContain('private, no-store');expect(mocks.auth).toHaveBeenCalledTimes(1);
 expect(mocks.rpc).toHaveBeenCalledWith('chat_activity_inbox',{actor,rooms:['social','gainers','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','ic-webinar','public-webinar']});expect((await response.json()).results).toHaveLength(2);
});
it('retains room access checks for status, history, counts and threads',async()=>{
 const response=await POST(req(['/api/chat?room=main','/api/chat/history?room=main',`/api/chat/thread-counts?room=main&ids=${conversation}`,`/api/chat/thread?room=main&messageId=${conversation}`]));
 expect((await response.json()).results.map((r:{status:number})=>r.status)).toEqual([403,403,403,403]);expect(mocks.from).not.toHaveBeenCalled();expect(mocks.room).not.toHaveBeenCalled();
});
it('retains private conversation participant checks and never reads foreign messages',async()=>{
 const q=query(null);mocks.from.mockReturnValue(q);
 const response=await POST(req([`/api/chat/inbox?conversation=${conversation}&actor=forged`]));
 expect((await response.json()).results[0].status).toBe(404);
 expect(q.or).toHaveBeenCalledWith(`requester_id.eq.${actor},recipient_id.eq.${actor}`);expect(mocks.find).toHaveBeenCalledWith(expect.anything(),actor);
 expect(mocks.from).not.toHaveBeenCalledWith('longboard_chat_direct_messages');
});
it('does not equate ordinary chat membership with private feature access',async()=>{
 const response=await POST(req(['/api/chat/features/notifications']));expect((await response.json()).results[0].status).toBe(404);
 expect(mocks.from).toHaveBeenCalledWith('chat_feature_members');expect(mocks.from).not.toHaveBeenCalledWith('chat_feature_notifications');expect(mocks.auth).toHaveBeenCalledTimes(1);
});
it('uses the verified cookie-only account and authoritative entitlements',async()=>{
 mocks.auth.mockResolvedValue({ok:true,user:{id:actor},access:{longboard:false,shortscout:true,admin:false},serverSession:true});
 const response=await POST(req(['/api/chat/activity','/api/chat?room=shortscout']));expect((await response.json()).results.every((r:{status:number})=>r.status===200)).toBe(true);
 expect(mocks.rpc).toHaveBeenCalledWith('chat_activity_inbox',{actor,rooms:['social','shortscout','ss-announcements','gainers','ss-recordings','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','ai-insights','rockwell','rockwell-announcements','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts','sol-alerts','public-webinar']});
});
it('contains resource failures without dropping successful sibling updates',async()=>{
 mocks.rpc.mockResolvedValue({error:{message:'temporary'}});const response=await POST(req(['/api/chat/activity','/api/chat?room=social']));
 expect((await response.json()).results.map((r:{status:number})=>r.status)).toEqual([503,200]);
});
it('rejects arbitrary routes, remote URLs, duplicate work and oversized batches',async()=>{
 for(const paths of [null,[],Array(9).fill('/api/chat/activity'),['/api/chat/activity','/api/chat/activity'],['https://evil.test/api/chat'],['/api/chat/admin'],['/api/chat/updates'],['/api/chat/features'],[{},'/api/chat/activity'],['//evil.test/api/chat'],['/api/chat#fragment']])expect((await POST(req(paths))).status).toBe(400);
 expect((await POST(req(['/api/chat?'+ 'x'.repeat(40000)]))).status).toBe(413);expect(mocks.auth).not.toHaveBeenCalled();
});
it('keeps resource validation and read-only behavior',async()=>{
 const response=await POST(req(['/api/chat/thread-counts?room=social&ids=invalid','/api/chat/inbox?conversation=invalid','/api/chat/thread?room=social&messageId=invalid','/api/chat?room=invalid']));
 expect((await response.json()).results.map((r:{status:number})=>r.status)).toEqual([400,400,400,400]);expect(mocks.rpc).not.toHaveBeenCalled();expect(mocks.from).not.toHaveBeenCalled();
});
it('returns current permissions with the existing batch and requires a live LB principal for link intent',async()=>{
 let response=await POST(req(['/api/chat/activity']));expect((await response.json()).access).toEqual({accountId:actor,rooms:['social','gainers','whats-new','developers','lb-review','runner-watch','club','webinars','club-recordings','ic-webinar','public-webinar'],canLinkShortScout:true,hasShortScoutSignIn:false});
 mocks.auth.mockResolvedValue({ok:true,user:{id:actor},access:{longboard:true,shortscout:false,shortscoutMember:true,admin:false},serverSession:true,shortScoutLevel:'monthly'});
 response=await POST(req(['/api/chat/activity']));const body=await response.json();expect(body.access.canLinkShortScout).toBe(false);expect(body.access.hasShortScoutSignIn).toBe(true);
 // #580: hand-given ss-mastermind without a real ShortScout connection still allows connecting ShortScout.
 mocks.auth.mockResolvedValue({ok:true,user:{id:actor},access:{longboard:true,shortscout:true,shortscoutMember:true,admin:false,member:['ss-mastermind']},serverSession:false,shortScoutLevel:null});
 response=await POST(req(['/api/chat/activity']));const handBody=await response.json();expect(handBody.access.canLinkShortScout).toBe(true);expect(handBody.access.hasShortScoutSignIn).toBe(false);
});
it('includes only the verified current member in bounded optional identity metadata',async()=>{const member={id:conversation,display_name:'Current name',accepts_requests:true,name_revision:4};mocks.find.mockResolvedValue(member);const response=await POST(req(['/api/chat/activity?actor=forged']));expect((await response.json()).access.member).toEqual(member);expect(mocks.find).toHaveBeenCalledWith(expect.anything(),actor);});
it('CHAT-API: a token reads in a batch only what it could read directly',async()=>{
 mocks.auth.mockResolvedValue({ok:true,user:{id:actor,role:'user'},access:{longboard:true,boardroom:false,shortscout:false,admin:false},serverSession:false,apiToken:true});
 const response=await POST(req(['/api/chat/features/notifications','/api/chat?room=social']));
 const results=(await response.json()).results;
 expect(results[0]).toEqual({path:'/api/chat/features/notifications',status:403,data:{error:'not_available_with_api_token'}});
 expect(results[1].status).not.toBe(403);
});
it('#351: reads a fresh event head before the batch\'s other reads, and says so',async()=>{
 const prior=process.env.CHAT_EVENT_STREAM;process.env.CHAT_EVENT_STREAM='all';
 try{
  const order:string[]=[];let finish!:()=>void;const held=new Promise<void>(r=>{finish=r;});
  mocks.rpc.mockImplementation(async()=>{order.push('head-start');await held;order.push('head-end');return {data:{head:7,rows:[],deleted:[]},error:null};});
  mocks.room.mockImplementation(async()=>{order.push('status');return {isOpen:true};});
  const pending=POST(req(['/api/chat?room=social','/api/chat/events?room=social']));
  await new Promise(r=>setTimeout(r,20));
  expect(order).toEqual(['head-start']);// The status read waits for the head.
  finish();const body=await (await pending).json();
  expect(order).toEqual(['head-start','head-end','status']);expect(body.headsFirst).toBe(true);
  expect(body.results.map((r:{path:string})=>r.path)).toEqual(['/api/chat?room=social','/api/chat/events?room=social']);
 }finally{if(prior===undefined)delete process.env.CHAT_EVENT_STREAM;else process.env.CHAT_EVENT_STREAM=prior;}
});
it('#351: a catch-up from a cursor does not hold the batch\'s other reads',async()=>{
 const prior=process.env.CHAT_EVENT_STREAM;process.env.CHAT_EVENT_STREAM='all';
 try{
  const order:string[]=[];let finish!:()=>void;const held=new Promise<void>(r=>{finish=r;});
  mocks.rpc.mockImplementation(async()=>{await held;return {data:{head:7,rows:[],deleted:[]},error:null};});
  mocks.room.mockImplementation(async()=>{order.push('status');return {isOpen:true};});
  const pending=POST(req(['/api/chat?room=social','/api/chat/events?room=social&after=3']));
  await new Promise(r=>setTimeout(r,20));expect(order).toEqual(['status']);finish();await pending;
 }finally{if(prior===undefined)delete process.env.CHAT_EVENT_STREAM;else process.env.CHAT_EVENT_STREAM=prior;}
});
it('#619: attaches private location only for browser sessions, never for API tokens, agent tokens, or bots',async()=>{
 const member={id:conversation,display_name:'Alice',accepts_requests:true,name_revision:1};
 const location={place_id:'tx:austin',place_name:'Austin, TX',time_zone:'America/Chicago',show_city:true,profile_revision:2};
 mocks.find.mockResolvedValue(member);
 mocks.findLocation.mockResolvedValue(location);

 const browserRes=await POST(req(['/api/chat?room=social']));
 expect((await browserRes.json()).access.member).toEqual({...member,...location});
 expect(mocks.findLocation).toHaveBeenCalledTimes(1);

 for(const authOverride of [
  {ok:true,user:{id:actor,role:'user'},access:{longboard:true,boardroom:false,shortscout:false,admin:false},serverSession:false,apiToken:true},
  {ok:true,user:{id:actor,role:'user'},access:{longboard:true,boardroom:false,shortscout:false,admin:false},serverSession:false,agent:{id:'ag1',name:'Agent',ownerId:actor,readRooms:['social'],postRooms:[],dm:false,react:false,thread:false,perMinute:1,perDay:1,maxTurns:1}},
  {ok:true,user:{id:actor,role:'user'},access:{longboard:false,boardroom:false,shortscout:false,admin:false,botRooms:['social']},serverSession:false},
 ]){
  mocks.findLocation.mockClear();
  mocks.auth.mockResolvedValue(authOverride);
  const res=await POST(req(['/api/chat?room=social']));
  const body=await res.json();
  expect(mocks.findLocation).not.toHaveBeenCalled();
  expect(body.access.member).toEqual(member);
  for(const key of ['place_id','place_name','time_zone','show_city','profile_revision']){
   expect(body.access.member[key]).toBeUndefined();
  }
 }
});
