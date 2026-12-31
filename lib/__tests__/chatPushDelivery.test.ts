import {beforeEach,describe,it,expect,vi} from 'vitest';
const mocks=vi.hoisted(()=>({rpc:vi.fn(),send:vi.fn()}));
vi.mock('@/lib/chatAdmin',()=>({createChatAdminClient:()=>({rpc:mocks.rpc})}));
vi.mock('web-push',()=>({default:{sendNotification:mocks.send}}));
import {processChatPushJobs,drainChatPushJobs,PUSH_LANES,PUSH_JOBS_PER_RUN,PUSH_KICK_MAX_ROUNDS,PUSH_KICK_MAX_MS} from '../chatPush';
import {stageNoticeId,STAGE_NOTICE_SLOT_MS} from '../chatStageNotify';
const subscription={endpoint:'https://web.push.apple.com/device',keys:{p256dh:Buffer.concat([Buffer.from([4]),Buffer.alloc(64,1)]).toString('base64url'),auth:Buffer.alloc(16,1).toString('base64url')}};
beforeEach(()=>{vi.clearAllMocks();process.env.CHAT_PUSH_PUBLIC_KEY='public';process.env.CHAT_PUSH_PRIVATE_KEY='private';process.env.CHAT_PUSH_SUBJECT='mailto:owner@example.test';mocks.send.mockResolvedValue({});});
function configure(prepared:unknown,error:unknown=null){let claimed=false;mocks.rpc.mockImplementation(async(name:string)=>name==='claim_chat_push_job'?{data:claimed?null:(claimed=true,{id:'job',url:'/chat',subscription}),error:null}:name==='prepare_chat_push_job'?{data:prepared,error}:{data:null,error:null});}
describe('push delivery revalidation',()=>{
 it('uses freshly prepared privacy level, never the claimed snapshot',async()=>{configure({subscription,url:'/chat?dm=current',preview:'off',sender:'private',body:'secret'});await processChatPushJobs();const calls=mocks.rpc.mock.calls.map(c=>c[0]);expect(calls[0]).toBe('claim_chat_push_job');expect(calls.filter(c=>c!=='claim_chat_push_job')).toEqual(['prepare_chat_push_job','finish_chat_push_job']);const payload=JSON.parse(mocks.send.mock.calls[0][1]);expect(payload.title).toBe('Rob Booker Chat');expect(payload.body).toBe('You have a new chat notification.');expect(payload.url).toBe('/chat?dm=current');expect(JSON.stringify(payload)).not.toContain('private');});
 it('uses sender-only and unknown privacy independently of any private preparation fields',async()=>{for(const preview of ['sender','invalid']){mocks.send.mockClear();configure({subscription,url:'/chat',preview,sender:'Luke',body:'secret text',kind:'dm',hasAttachments:true});await processChatPushJobs();expect(JSON.parse(mocks.send.mock.calls[0][1])).toMatchObject({title:preview==='sender'?'DM - Luke':'Rob Booker Chat',body:'You have a new chat notification.'});}});
 it('discards revoked access without sending',async()=>{configure(null);await processChatPushJobs();expect(mocks.send).not.toHaveBeenCalled();expect(mocks.rpc.mock.calls.find(c=>c[0]==='finish_chat_push_job')?.[1].outcome).toBe('discard');});
 it('does not send when current authorization lookup fails',async()=>{configure(null,{message:'failure'});await processChatPushJobs();expect(mocks.send).not.toHaveBeenCalled();expect(mocks.rpc.mock.calls.find(c=>c[0]==='finish_chat_push_job')?.[1].outcome).toBe('retry');});
 it('sends bounded explicit preview only after prepare succeeds',async()=>{configure({subscription,url:'/chat',preview:'message',sender:'Luke',body:'Hello',kind:'room',room:'social',category:'reply'});await processChatPushJobs();expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({title:'Social reply - Luke',body:'Hello',url:'/chat',tag:'chat-job'});expect(mocks.send.mock.calls[0][2]).toMatchObject({TTL:300,urgency:'normal',timeout:8000});});
 it('GAINERS-PUSH: sends a Gainers post with its ticker even when previews are off',async()=>{configure({subscription,url:'/chat?room=gainers',preview:'off',kind:'gainers',body:'🚨 BRZE (+52.60%) 🕒 Pre-Market\n💵 Price: $45.76'});await processChatPushJobs();expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({title:'Gainers',body:'BRZE +52.60% · Pre-Market',url:'/chat?room=gainers',tag:'chat-job'});});
 it('#503: a room\'s "live now" notice says the room is live and opens the stage link, whatever the preview setting; other room alerts are unchanged',async()=>{
  const notice=stageNoticeId('main',Math.floor(Date.now()/STAGE_NOTICE_SLOT_MS));
  for(const prepared of [{preview:'off'},{preview:'sender',sender:'Longboard Bot'},{preview:'message',sender:'Longboard Bot',body:'🔴 LB is live now. Watch live: https://chat.example.test/chat?room=main&stage=1'}]){
   mocks.send.mockClear();configure({subscription,url:`/chat?room=main&thread=${notice}`,kind:'room',room:'main',category:'mention',...prepared});await processChatPushJobs();
   expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({title:'LB is live now',body:'Live video has started. Tap to watch.',url:'/chat?room=main&stage=1',tag:'chat-job'});}
  mocks.send.mockClear();configure({subscription,url:'/chat?room=main&thread=0b0e7a52-8d0e-4d5e-9d39-0c1f7c1f2a11',kind:'room',room:'main',category:'mention',preview:'message',sender:'Luke',body:'Hi @Bob'});await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({title:'LB mention - Luke',body:'Hi @Bob',url:'/chat?room=main&thread=0b0e7a52-8d0e-4d5e-9d39-0c1f7c1f2a11',tag:'chat-job'});
  // A DM whose address happened to look like one is still a DM.
  mocks.send.mockClear();configure({subscription,url:`/chat?room=main&thread=${notice}`,kind:'dm',preview:'off'});await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toMatchObject({title:'Rob Booker Chat',url:`/chat?room=main&thread=${notice}`});
 });
 it('adds short icon key "club" for Booker Stock Club room pushes and omits icon for other sources',async()=>{
  const clubNotice=stageNoticeId('club',Math.floor(Date.now()/STAGE_NOTICE_SLOT_MS));
  // Live notice in club carries icon:"club" across all preview settings, including preview:"off" where prepare_chat_push_job omits room.
  for(const prepared of [
   {preview:'off'},
   {preview:'sender',room:'club',sender:'Longboard Bot'},
   {preview:'message',room:'club',sender:'Longboard Bot',body:'🔴 Booker Stock Club is live now.'},
  ]){
   mocks.send.mockClear();
   configure({subscription,url:`/chat?room=club&thread=${clubNotice}`,kind:'room',category:'mention',...prepared});
   await processChatPushJobs();
   expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
    title:'Booker Stock Club is live now',
    body:'Live video has started. Tap to watch.',
    url:'/chat?room=club&stage=1',
    tag:'chat-job',
    icon:'club',
   });
  }
  // Regular club room alert (explicit room or preview:"off" room URL) carries icon:"club" without changing text, tag or url.
  const msgId='0b0e7a52-8d0e-4d5e-9d39-0c1f7c1f2a77';
  const clubUrl=`/chat?room=club&thread=${msgId}`;
  mocks.send.mockClear();
  configure({subscription,url:clubUrl,kind:'room',room:'club',category:'mention',preview:'message',sender:'Luke',body:'Hi @Bob'});
  await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
   title:'Chat - Luke',
   body:'Hi @Bob',
   url:clubUrl,
   tag:'chat-job',
   icon:'club',
  });
  mocks.send.mockClear();
  configure({subscription,url:clubUrl,kind:'room',preview:'off'});
  await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
   title:'Rob Booker Chat',
   body:'You have a new chat notification.',
   url:clubUrl,
   tag:'chat-job',
   icon:'club',
  });
  // Non-club rooms (including club-recordings) and DMs never carry icon:"club".
  for(const nonClub of [
   {url:`/chat?room=club-recordings&thread=${msgId}`,kind:'room',room:'club-recordings',preview:'off'},
   {url:`/chat?room=club&thread=${msgId}`,kind:'dm',room:'club',preview:'off'},
  ]){
   mocks.send.mockClear();
   configure({subscription,...nonClub});
   await processChatPushJobs();
   const sent=JSON.parse(mocks.send.mock.calls[0][1]);
   expect('icon' in sent).toBe(false);
  }
 });
 it('#569: delivers an options-alerts push with title "The Options Guy Alerts", alert text body, and room message target',async()=>{
  const msgId='0b0e7a52-8d0e-4d5e-9d39-0c1f7c1f2a99';
  const url=`/chat?room=options-alerts&thread=${msgId}`;
  configure({subscription,url,kind:'room',room:'options-alerts',category:'mention',preview:'message',sender:'The Options Guy',body:'BUY AAPL 240C @ 2.10\nTarget 3.50'});
  await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
   title:'The Options Guy Alerts',
   body:'BUY AAPL 240C @ 2.10\nTarget 3.50',
   url,
   tag:'chat-job',
  });
  mocks.send.mockClear();
  configure({subscription,url,kind:'room',room:'options-alerts',category:'mention',preview:'off'});
  await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
   title:'Rob Booker Chat',
   body:'You have a new chat notification.',
   url,
   tag:'chat-job',
  });
 });
 it('club_pick: delivers "Booker Stock Club", formatted pick body, club icon, message URL, and per-pick tag regardless of preview mode',async()=>{
  const pickId='0b0e7a52-8d0e-4d5e-9d39-0c1f7c1f2b11';
  const url=`/chat?room=club&thread=${pickId}`;
  for(const preview of ['off','sender','message']){
   mocks.send.mockClear();
   configure({subscription,url,kind:'club_pick',preview,sourceId:pickId,pick:{ticker:'ACME',price:4.5,changePct:52}});
   await processChatPushJobs();
   expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
    title:'Booker Stock Club',
    body:'ACME $4.50 · up 52%',
    url,
    tag:`club-pick-${pickId}`,
    icon:'club',
   });
  }
  // Missing price falls back to "New stock: <TICKER>", still using the club icon and per-pick tag.
  mocks.send.mockClear();
  configure({subscription,url,kind:'club_pick',preview:'off',sourceId:pickId,pick:{ticker:'ACME',price:null,changePct:52}});
  await processChatPushJobs();
  expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
   title:'Booker Stock Club',
   body:'New stock: ACME',
   url,
   tag:`club-pick-${pickId}`,
   icon:'club',
  });
 });
 it('GAINERS-PUSH: delivers in parallel lanes, each job once, within the per-run cap',async()=>{
  let next=0,active=0,peak=0;const total=PUSH_JOBS_PER_RUN+30;const prepared=new Map<string,number>();
  mocks.rpc.mockImplementation(async(name:string,args:{job_id?:string})=>{
   if(name==='claim_chat_push_job')return {data:next<total?{id:`job-${next++}`,url:'/chat',subscription}:null,error:null};
   if(name==='prepare_chat_push_job'){prepared.set(args.job_id!,(prepared.get(args.job_id!)??0)+1);return {data:{subscription,url:'/chat?room=gainers',kind:'gainers',body:'🚨 ABC (+1%)'},error:null};}
   return {data:null,error:null};});
  mocks.send.mockImplementation(async()=>{active++;peak=Math.max(peak,active);await new Promise(r=>setTimeout(r,2));active--;return {};});
  const result=await processChatPushJobs();
  expect(result.processed).toBe(PUSH_JOBS_PER_RUN);expect(mocks.send).toHaveBeenCalledTimes(PUSH_JOBS_PER_RUN);
  expect([...prepared.values()].every(n=>n===1)).toBe(true);expect(peak).toBeGreaterThan(1);expect(peak).toBeLessThanOrEqual(PUSH_LANES);
 });
 it('GAINERS-PUSH: a failing lane still lets the others finish their jobs before reporting the error',async()=>{
  let next=0;mocks.rpc.mockImplementation(async(name:string)=>name==='claim_chat_push_job'?(next++===3?{data:null,error:{message:'down'}}:{data:next<10?{id:`job-${next}`,url:'/chat',subscription}:null,error:null}):name==='prepare_chat_push_job'?{data:{subscription,url:'/chat',kind:'dm',preview:'off'},error:null}:{data:null,error:null});
  await expect(processChatPushJobs()).rejects.toThrow('push_claim_failed');
  expect(mocks.rpc.mock.calls.filter(c=>c[0]==='finish_chat_push_job').length).toBe(mocks.rpc.mock.calls.filter(c=>c[0]==='prepare_chat_push_job').length);
 });
 it('drainChatPushJobs: loops until fewer than a full batch remain, capping at 5 rounds or 20s and swallowing errors',async()=>{
  // Stops once a round processes fewer than PUSH_JOBS_PER_RUN jobs.
  const counts=[PUSH_JOBS_PER_RUN,PUSH_JOBS_PER_RUN,42];
  let idx=0;
  const r1=await drainChatPushJobs(async()=>({processed:counts[idx++]??0}));
  expect(r1).toEqual({rounds:3,processed:PUSH_JOBS_PER_RUN*2+42});
  // Caps at PUSH_KICK_MAX_ROUNDS (5) when queue stays full.
  const r2=await drainChatPushJobs(async()=>({processed:PUSH_JOBS_PER_RUN}));
  expect(r2).toEqual({rounds:PUSH_KICK_MAX_ROUNDS,processed:PUSH_JOBS_PER_RUN*PUSH_KICK_MAX_ROUNDS});
  // Caps at PUSH_KICK_MAX_MS (20s) even if fewer than 5 rounds ran.
  let clock=1_000;
  const r3=await drainChatPushJobs(async()=>{clock+=12_000;return {processed:PUSH_JOBS_PER_RUN};},()=>clock);
  expect(r3).toEqual({rounds:2,processed:PUSH_JOBS_PER_RUN*2});
  expect(PUSH_KICK_MAX_MS).toBe(20_000);
  // Swallows errors and logs without personal data.
  const infoSpy=vi.spyOn(console,'info').mockImplementation(()=>{});
  try{
   const r4=await drainChatPushJobs(async()=>{throw new Error('secret endpoint https://web.push.apple.com/private');});
   expect(r4).toEqual({rounds:1,processed:0});
   expect(infoSpy).toHaveBeenCalledWith('[chat-push] kick-failed');
   expect(JSON.stringify(infoSpy.mock.calls)).not.toContain('secret');
  }finally{infoSpy.mockRestore();}
 });
});

describe("chart delivery", () => {
  const chart = { account: "member", symbol: "DFLI", price: 4.25 };
  it("opens the alert chart and uses the pop-up rounding even with previews off", async () => {
    for (const [price, shown] of [[4.25, "4.25"], [0.12346, "0.1235"], [12, "12.00"]]) {
      mocks.send.mockClear();
      configure({ subscription, kind: "chart", preview: "off", chart: { ...chart, price }, access: { longboard: true } });
      await processChatPushJobs();
      expect(JSON.parse(mocks.send.mock.calls[0][1])).toEqual({
        title: "Chart alert", body: `DFLI reached $${shown}`, url: "/chat?page=live-chart:DFLI:2", tag: "chat-job",
      });
    }
  });
  it("discards lost, missing and bot access", async () => {
    for (const access of [undefined, { longboard: false }, { longboard: true, botRooms: [] }]) {
      mocks.rpc.mockClear();
      configure({ subscription, kind: "chart", chart, access });
      await processChatPushJobs();
      expect(mocks.send).not.toHaveBeenCalled();
      expect(mocks.rpc.mock.calls.find(c => c[0] === "finish_chat_push_job")?.[1].outcome).toBe("discard");
    }
  });
});
