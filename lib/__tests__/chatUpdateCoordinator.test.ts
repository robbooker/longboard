import {afterEach,beforeEach,expect,it,vi} from 'vitest';
import {ChatUpdateCoordinator} from '../chatUpdateCoordinator';
let active=true;
const controllers:ChatUpdateCoordinator[]=[];
const reply=(paths:string[])=>Response.json({results:paths.map(path=>({path,status:200,data:{path}}))});
function setup(pollingRoom=false){
 const transport=vi.fn(async (_url:unknown,init?:RequestInit)=>reply(JSON.parse(init!.body as string).paths));
 const c=new ChatUpdateCoordinator({fetch:transport as typeof fetch,active:()=>active,now:()=>Date.now()},pollingRoom);
 controllers.push(c);c.start();return {c,transport};
}
const advance=(ms:number)=>vi.advanceTimersByTimeAsync(ms);
beforeEach(()=>{vi.useFakeTimers();vi.setSystemTime(0);active=true;});
afterEach(()=>{controllers.forEach(c=>c.stop());controllers.length=0;vi.useRealTimers();});
it('batches distinct resources and deduplicates concurrent readers without sharing consumed bodies',async()=>{
 const {c,transport}=setup();
 const a=c.read('/api/chat/activity'),b=c.read('/api/chat/inbox'),duplicate=c.read('/api/chat/activity');
 await advance(25);
 expect(transport).toHaveBeenCalledTimes(1);
 expect(await (await a).json()).toEqual(await(await duplicate).json());
 expect(await(await b).json()).toEqual({path:'/api/chat/inbox'});
});
it('uses at most six idle HTTP batches per minute when realtime is healthy, including a later-opened thread',async()=>{
 const {c,transport}=setup();c.setHealthy(true);
 for(const [path,topic] of [['/api/chat/activity','activity'],['/api/chat/inbox','inbox'],['/api/chat?room=social','status'],['/api/chat/history?room=social','room']] as const)c.watch(()=>c.read(path),[topic],true);
 await advance(25);transport.mockClear();
 await advance(3000);
 c.watch(()=>c.read('/api/chat/thread?room=social&messageId=1'),['room'],true);
 await advance(25);transport.mockClear();
 await advance(60000);
 expect(transport.mock.calls.length).toBeLessThanOrEqual(6);
});
it('retains fast fallback for cookie-only/unauthorized realtime rooms even on a healthy socket',async()=>{
 const {c,transport}=setup(true);c.setHealthy(true);
 c.watch(()=>c.read('/api/chat/history?room=shortscout'),['history'],true,60000);
 c.watch(()=>c.read('/api/chat/inbox'),['inbox']);
 await advance(25);transport.mockClear();await advance(10000);
 expect(transport).toHaveBeenCalledTimes(5);
 expect(transport.mock.calls.filter(([,init])=>(init?.body as string).includes('/api/chat/inbox'))).toHaveLength(1);
});
it('coalesces event bursts and performs exactly one follow-up when invalidated during a slow request',async()=>{
 const {c,transport}=setup();c.setHealthy(true);
 let release!:(response:Response)=>void;
 transport.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 c.watch(()=>c.read('/api/chat/activity'),['activity'],true);
 await advance(25);
 for(let i=0;i<20;i++)c.invalidate('activity');
 await advance(500);expect(transport).toHaveBeenCalledTimes(1);
 release(reply(['/api/chat/activity']));await advance(100);
 expect(transport).toHaveBeenCalledTimes(2);
});
it('does not turn a slow request into continuous catch-up polling',async()=>{
 const {c,transport}=setup();
 let release!:(response:Response)=>void;
 transport.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 c.watch(()=>c.read('/api/chat/activity'),['activity'],true);
 await advance(9000);expect(transport).toHaveBeenCalledTimes(1);
 release(reply(['/api/chat/activity']));await advance(300);
 expect(transport).toHaveBeenCalledTimes(1);
 await advance(1000);expect(transport).toHaveBeenCalledTimes(2);
});
it('pauses all hidden/offline reads and batches one reconciliation when foregrounded',async()=>{
 const {c,transport}=setup();c.watch(()=>c.read('/api/chat/activity'),['activity'],true);
 await advance(25);transport.mockClear();active=false;
 c.invalidate('activity');await advance(60000);expect(transport).not.toHaveBeenCalled();
 const queued=c.read('/api/chat/inbox');await advance(100);expect(transport).not.toHaveBeenCalled();
 active=true;c.foreground();await advance(25);await queued;
 expect(transport).toHaveBeenCalledTimes(1);
});
it('removes a hidden room watcher while other resources stay active',async()=>{
 const {c,transport}=setup();const stop=c.watch(()=>c.read('/api/chat/history?room=social'),['room'],true);
 c.watch(()=>c.read('/api/chat/inbox'),['inbox']);await advance(25);stop();transport.mockClear();
 await advance(10000);expect(transport).toHaveBeenCalledTimes(1);
 expect(transport.mock.calls[0][1]?.body).not.toContain('history');
});
it('recovers immediately on realtime disconnect and reconnect',async()=>{
 const {c,transport}=setup();c.setHealthy(true);c.watch(()=>c.read('/api/chat/activity'),['activity'],true);
 await advance(25);transport.mockClear();c.setHealthy(false);await advance(25);expect(transport).toHaveBeenCalledTimes(1);
 await advance(2100);expect(transport).toHaveBeenCalledTimes(2);
 c.setHealthy(true);await advance(25);expect(transport).toHaveBeenCalledTimes(3);
});
it('clears aborted work across Strict Mode stop/start and settles each reader',async()=>{
 const {c,transport}=setup();const old=c.read('/api/chat/activity');const rejected=expect(old).rejects.toMatchObject({name:'ChatReadCancelled',message:''});
 c.stop();await rejected;c.start();const next=c.read('/api/chat/activity');await advance(25);expect((await next).ok).toBe(true);expect(transport).toHaveBeenCalledTimes(1);
});
it('bounds batches and isolates resource errors',async()=>{
 const {c,transport}=setup();const reads=Array.from({length:12},(_,i)=>c.read(`/api/chat/inbox?conversation=${i}`));await advance(50);await Promise.all(reads);
 expect(transport).toHaveBeenCalledTimes(2);expect(JSON.parse(transport.mock.calls[0][1]!.body as string).paths).toHaveLength(8);
 transport.mockResolvedValueOnce(Response.json({error:'unauthenticated'},{status:401}));const next=c.read('/api/chat/activity');await advance(25);expect((await next).status).toBe(401);
});
it('notifies the shell when authoritative session access is revoked',async()=>{
 const unauthorized=vi.fn();
 const c=new ChatUpdateCoordinator({fetch:vi.fn(async()=>Response.json({error:'unauthenticated'},{status:401})) as typeof fetch,active:()=>true,now:()=>Date.now(),unauthorized});controllers.push(c);c.start();
 const pending=c.read('/api/chat/activity');await advance(25);expect((await pending).status).toBe(401);expect(unauthorized).toHaveBeenCalledTimes(1);
});
it('retries after a failed transport instead of retaining a rejected in-flight read',async()=>{
 const {c,transport}=setup();transport.mockRejectedValueOnce(new Error('offline'));
 const first=c.read('/api/chat/activity');const failed=expect(first).rejects.toMatchObject({name:'ChatReadUnavailable',message:'Chat updates interrupted. Reconnecting automatically…'});await advance(25);await failed;
 const retry=c.read('/api/chat/activity');await advance(25);expect((await retry).ok).toBe(true);expect(transport).toHaveBeenCalledTimes(2);
});
it('reconciles healthy room history only once per minute while batching the ten-second metadata checks',async()=>{
 const {c,transport}=setup();c.setHealthy(true);
 c.watch(()=>c.read('/api/chat/history?room=social'),['history'],true,60000);
 c.watch(()=>c.read('/api/chat/activity'),['activity'],true);
 await advance(25);transport.mockClear();await advance(60000);
 expect(transport).toHaveBeenCalledTimes(6);
 expect(transport.mock.calls.filter(([,init])=>(init?.body as string).includes('/api/chat/history'))).toHaveLength(1);
});

it('switches healthy socket room reconciliation to fast fallback and back without remounting',async()=>{
 const {c,transport}=setup();c.setHealthy(true);
 c.watch(()=>c.read('/api/chat/history?room=shortscout'),['history'],true,60000);
 await advance(25);transport.mockClear();await advance(4000);expect(transport).not.toHaveBeenCalled();
 c.setPollingRoom(true);await advance(25);transport.mockClear();await advance(4000);expect(transport).toHaveBeenCalledTimes(2);
 c.setPollingRoom(false);await advance(25);transport.mockClear();await advance(4000);expect(transport).not.toHaveBeenCalled();
});

it('classifies the 15-second abort as a retryable timeout and recovers on the next read',async()=>{
 const {c,transport}=setup();
 transport.mockImplementationOnce((_url,init)=>new Promise((_resolve,reject)=>init!.signal!.addEventListener('abort',()=>reject(new DOMException('signal is aborted without reason','AbortError')))));
 const first=c.read('/api/chat/history?room=main');const failed=expect(first).rejects.toMatchObject({name:'ChatReadTimeout'});
 await advance(15025);await failed;
 const next=c.read('/api/chat/history?room=main');await advance(25);expect((await next).ok).toBe(true);
});
it('classifies an in-flight session disposal as intentional, never timeout or a stale success',async()=>{
 const {c,transport}=setup();let release!:(response:Response)=>void;
 transport.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const first=c.read('/api/chat/history?room=main');const cancelled=expect(first).rejects.toMatchObject({name:'ChatReadCancelled'});
 await advance(25);c.stop();await cancelled;c.start();
 const next=c.read('/api/chat/history?room=social');release(reply(['/api/chat/history?room=main']));await advance(25);
 expect((await next).ok).toBe(true);
});
it('splits Quad room/thread reconciliation by the endpoint byte budget without losing reads',async()=>{
 const {c,transport}=setup();
 const ids=Array.from({length:200},(_,i)=>`00000000-0000-4000-8000-${String(i).padStart(12,'0')}`);
 const paths=['main','social','shortscout','lb-announcements'].flatMap(room=>[
  `/api/chat/history?room=${room}&ids=${ids.slice(0,80).join(',')}`,
  `/api/chat/thread?room=${room}&messageId=${ids[0]}&ids=${ids.join(',')}`,
 ]);
 const reads=paths.map(path=>c.read(path));await advance(100);expect((await Promise.all(reads)).every(response=>response.ok)).toBe(true);
 const batches=transport.mock.calls.map(([,init])=>init!.body as string);
 expect(batches.length).toBeGreaterThan(1);
 for(const batch of batches){expect(new TextEncoder().encode(batch).byteLength).toBeLessThanOrEqual(32768);expect(JSON.parse(batch).paths.length).toBeLessThanOrEqual(8);}
 expect(batches.flatMap(body=>JSON.parse(body).paths)).toEqual(paths);
});
it('updates room access from existing batches, ignores older replies and preserves old-server compatibility',async()=>{
 const access=vi.fn(),responses:Array<(r:Response)=>void>=[];
 const transport=vi.fn(()=>new Promise<Response>(resolve=>responses.push(resolve)));
 const c=new ChatUpdateCoordinator({fetch:transport,active:()=>true,now:()=>Date.now(),access});controllers.push(c);c.start();
 const first=c.read('/api/chat/activity');await advance(25);const second=c.read('/api/chat/inbox');await advance(25);
 const value={accountId:'account',rooms:['social'],canLinkShortScout:true};
 responses[1](Response.json({access:value,results:[{path:'/api/chat/inbox',status:200,data:{}}]}));await second;expect(access).toHaveBeenCalledWith(value);
 responses[0](Response.json({access:{...value,rooms:['social','shortscout']},results:[{path:'/api/chat/activity',status:200,data:{}}]}));await first;await advance(0);expect(access).toHaveBeenCalledTimes(1);
 const third=c.read('/api/chat/activity');await advance(25);responses[2](reply(['/api/chat/activity']));await third;expect(access).toHaveBeenCalledTimes(1);expect(transport).toHaveBeenCalledTimes(3);
});
it('does not publish permissions from a stopped identity or a malformed reply',async()=>{
 const access=vi.fn();let release!:(r:Response)=>void;
 const c=new ChatUpdateCoordinator({fetch:()=>new Promise<Response>(resolve=>release=resolve),active:()=>true,now:()=>Date.now(),access});controllers.push(c);c.start();
 const pending=c.read('/api/chat/activity').catch(()=>{});await advance(25);c.stop();
 release(Response.json({access:{accountId:'old',rooms:['shortscout'],canLinkShortScout:false},results:[]}));await pending;await advance(25);expect(access).not.toHaveBeenCalled();
});
it('discards a delayed pinned-count snapshot when a new account reads the same activity path',async()=>{
 const {c,transport}=setup();let release!:(response:Response)=>void;
 transport.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const old=c.read('/api/chat/activity');const cancelled=expect(old).rejects.toMatchObject({name:'ChatReadCancelled'});
 await advance(25);c.stop();await cancelled;c.start();
 transport.mockResolvedValueOnce(Response.json({results:[{path:'/api/chat/activity',status:200,data:{pinnedDmUnread:{}}}]}));
 const current=c.read('/api/chat/activity');await advance(25);
 release(Response.json({results:[{path:'/api/chat/activity',status:200,data:{pinnedDmUnread:{'old-private-conversation':9}}}]}));
 expect(await(await current).json()).toEqual({pinnedDmUnread:{}});await advance(0);
});
it('fences held pre-rename responses while preserving healthy reconciliation cadence',async()=>{
 const {c,transport}=setup();c.setHealthy(true);let release!:(response:Response)=>void;
 transport.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const seen:string[]=[];c.watch(async()=>{const response=await c.read('/api/chat/activity');seen.push((await response.json()).name??'new');},['activity'],true);
 await advance(25);c.refreshIdentity();await advance(25);release(Response.json({results:[{path:'/api/chat/activity',status:200,data:{name:'old'}}]}));await advance(25);
 expect(seen).toEqual(['new']);transport.mockClear();await advance(60000);expect(transport).toHaveBeenCalledTimes(6);
});

it('relaxes an optional reconcile only while a live connection is healthy and the room is not polled',async()=>{
 const {c}=setup();const load=vi.fn(async()=>undefined);
 c.watch(load,['reactions'],false,5000,30000);
 await advance(25);load.mockClear();
 await advance(30000);expect(load).toHaveBeenCalledTimes(6);
 c.setHealthy(true);await advance(25);load.mockClear();
 await advance(60000);expect(load.mock.calls.length).toBeLessThanOrEqual(2);
 c.setPollingRoom(true);await advance(25);load.mockClear();
 await advance(30000);expect(load.mock.calls.length).toBeGreaterThanOrEqual(5);
});

it('throttles background invalidations to one per gap, keeping a trailing run',async()=>{
 const {c}=setup();c.setHealthy(true);const load=vi.fn(async()=>undefined);
 c.watch(load,['activity'],true,10000,30000);
 await advance(150);load.mockClear();
 for(let i=0;i<20;i++){c.invalidateAtMost('activity',5000);await advance(200);}
 // 4 s of constant events: one immediate run, then the trailing run once the gap ends.
 expect(load).toHaveBeenCalledTimes(1);
 await advance(1200);expect(load).toHaveBeenCalledTimes(2);
 await advance(10000);expect(load).toHaveBeenCalledTimes(2);
 c.invalidate('activity');await advance(150);expect(load).toHaveBeenCalledTimes(3);
});
it('spreads the first run after a background signal by the window\'s phase',async()=>{
 const runs=(phase:number)=>{const at:number[]=[];const c=new ChatUpdateCoordinator({fetch:vi.fn() as unknown as typeof fetch,active:()=>true,now:()=>Date.now(),phase});controllers.push(c);c.start();c.setHealthy(true);
  c.watch(async why=>{if(why.startsWith('signal'))at.push(Date.now());},['activity'],false,60000);return {c,at};};
 const early=runs(0),late=runs(0.5);
 await advance(5);const start=Date.now();
 early.c.invalidateAtMost('activity',5000);late.c.invalidateAtMost('activity',5000);
 await advance(1000);expect(early.at.length).toBe(1);expect(late.at.length).toBe(0);
 await advance(1000);expect(late.at.length).toBe(1);
 expect(late.at[0]-start).toBeGreaterThanOrEqual(1500);
 // Later signals stay throttled to one run per gap.
 late.c.invalidateAtMost('activity',5000);await advance(10000);expect(late.at.length).toBe(2);
});
it('tells each watch why it ran, for diagnostics only',async()=>{
 const {c}=setup();c.setHealthy(true);
 const reasons:string[]=[];c.watch(async why=>{reasons.push(why);},['activity'],false,10000,30000);
 await advance(5);c.invalidate('activity','inbox');await advance(150);
 c.foreground('visible');await advance(5);c.setHealthy(false);await advance(5);await advance(10000);
 expect(reasons).toEqual(['start','signal:activity+inbox','visible','offline','timer']);
});
it('spreads windows across the timer cycle by their phase, keeping one window\'s watches together',async()=>{
 vi.setSystemTime(1000);
 const times=(phase:number)=>{const at:number[]=[];const c=new ChatUpdateCoordinator({fetch:vi.fn() as unknown as typeof fetch,active:()=>true,now:()=>Date.now(),phase});controllers.push(c);c.start();
  const watch=(tag:string)=>c.watch(async why=>{if(why==='timer')at.push(Date.now()%10000+(tag==='b'?0.5:0));},['activity'],false,10000);watch('a');watch('b');return at;};
 const aligned=times(0),shifted=times(0.5);
 await advance(30000);
 expect(aligned.map(Math.floor)).toEqual([0,0,0,0,0,0]);
 expect(shifted.map(Math.floor)).toEqual([5000,5000,5000,5000,5000,5000]);
});

it('relaxes DM watches only while the DM channel is live, whatever carries room events',async()=>{
 const {c}=setup();const dm=vi.fn(async()=>undefined),room=vi.fn(async()=>undefined);
 c.watch(dm,['inbox'],false,10000,60000,'direct');c.watch(room,['room'],true,10000,60000);
 // Ably alone (a ShortScout cookie session): rooms relax, DMs keep the 10-second check.
 c.setHealthy(true);await advance(25);dm.mockClear();room.mockClear();
 await advance(60000);expect(dm.mock.calls.length).toBeGreaterThanOrEqual(6);expect(room.mock.calls.length).toBeLessThanOrEqual(1);
 // The DM channel subscribing reconciles the gap once, then relaxes.
 c.setDirectLive(true);await advance(25);expect(dm.mock.calls.at(-1)).toEqual(['live']);dm.mockClear();
 await advance(60000);expect(dm.mock.calls.length).toBeLessThanOrEqual(1);
 // Losing it reconciles at once and returns to 10 seconds.
 c.setDirectLive(false);await advance(25);expect(dm.mock.calls.at(-1)).toEqual(['offline']);dm.mockClear();
 await advance(30000);expect(dm.mock.calls.length).toBeGreaterThanOrEqual(3);
 // Room health never relaxes DMs on its own.
 c.setHealthy(false);c.setHealthy(true);dm.mockClear();await advance(30000);expect(dm.mock.calls.length).toBeGreaterThanOrEqual(3);
});
it('never passes raw transport text such as an AbortError to readers',async()=>{
 const {c,transport}=setup();transport.mockRejectedValueOnce(new DOMException('signal is aborted without reason','AbortError'));
 const reads=[c.read('/api/chat/history?room=main'),c.read('/api/chat/inbox')].map(r=>r.catch(e=>e));await advance(25);
 for(const e of await Promise.all(reads)){expect(e.name).toBe('ChatReadUnavailable');expect(e.message).not.toContain('signal is aborted');}
});
// #351: a stream room switch reads each reader once when its read runs after the fresh head.
const HEAD='/api/chat/events?room=social';
function ordered(status:(path:string)=>number=()=>200,headsFirst=true){
 const sent:string[][]=[];
 const transport=vi.fn(async (_url:unknown,init?:RequestInit)=>{const paths=JSON.parse(init!.body as string).paths as string[];sent.push(paths);return Response.json({headsFirst,results:paths.map(path=>({path,status:status(path),data:{path}}))});});
 const c=new ChatUpdateCoordinator({fetch:transport as typeof fetch,active:()=>active,now:()=>Date.now()});
 controllers.push(c);c.start();c.setHealthy(true);return {c,sent};
}
const reader=(c:ChatUpdateCoordinator,path:string,room='social')=>{const load=vi.fn(()=>c.read(path));c.watch(load,['history'],false,60000,undefined,'rooms',room);return load;};
it('does not read a reader again when its read shared the batch of the fresh head',async()=>{
 const {c,sent}=ordered();const pending=c.read(HEAD);const load=reader(c,'/api/chat/history?room=social');
 await advance(25);await pending;
 c.reconcileStreamRoom('social',['history'],true);await advance(150);
 expect(load).toHaveBeenCalledTimes(1);expect(sent).toEqual([[HEAD,'/api/chat/history?room=social']]);
});
it('reads again when the read went before the head, failed, or the server does not order heads',async()=>{
 // In an earlier batch: it may predate the head.
 const early=ordered();const a=reader(early.c,'/api/chat/history?room=social');await advance(25);
 const p=early.c.read(HEAD);await advance(25);await p;early.c.reconcileStreamRoom('social',['history'],true);await advance(25);
 expect(a).toHaveBeenCalledTimes(2);
 // A failed read carries nothing.
 const failed=ordered(path=>path.includes('history')?503:200);const q=failed.c.read(HEAD);const b=reader(failed.c,'/api/chat/history?room=social');await advance(25);await q;
 failed.c.reconcileStreamRoom('social',['history'],true);await advance(25);expect(b).toHaveBeenCalledTimes(2);
 // An older server runs the batch side by side (a deploy in progress).
 const old=ordered(()=>200,false);const r=old.c.read(HEAD);const d=reader(old.c,'/api/chat/history?room=social');await advance(25);await r;
 old.c.reconcileStreamRoom('social',['history'],true);await advance(150);expect(d).toHaveBeenCalledTimes(2);
});
it('reads again after an incomplete catch-up, for a reader that joined a sent read, and for another room',async()=>{
 const incomplete=ordered();const p=incomplete.c.read(HEAD);const a=reader(incomplete.c,'/api/chat/history?room=social');await advance(25);await p;
 incomplete.c.reconcileStreamRoom('social',['history'],false);await advance(150);expect(a).toHaveBeenCalledTimes(2);
 // Joined: sent in the head's batch for someone else, joined after it went.
 let answer!:(r:Response)=>void;let calls=0;
 const slow=new ChatUpdateCoordinator({fetch:(async(_u:unknown,init?:RequestInit)=>{const list=JSON.parse(init!.body as string).paths as string[];if(++calls===1)await new Promise<Response>(r=>{answer=r;});return Response.json({headsFirst:true,results:list.map(path=>({path,status:200,data:{}}))});}) as typeof fetch,active:()=>active,now:()=>Date.now()});
 controllers.push(slow);slow.start();slow.setHealthy(true);
 const h=slow.read(HEAD),first=slow.read('/api/chat/history?room=social');await advance(25);
 const late=reader(slow,'/api/chat/history?room=social');await advance(25);
 answer(new Response());await h;await first;slow.reconcileStreamRoom('social',['history'],true);await advance(25);
 expect(late).toHaveBeenCalledTimes(2);
 // A reader of another room is not this head's to skip.
 const other=ordered();const q=other.c.read(HEAD);const b=reader(other.c,'/api/chat/history?room=main','main');await advance(25);await q;
 other.c.reconcileStreamRoom('social',['history'],true);await advance(25);expect(b).toHaveBeenCalledTimes(2);
});
it('SWITCH-FAST: answered() waits for the reads asked so far (not later ones), for their readers, and no longer than its limit',async()=>{
 const {c,transport}=setup();
 let release!:(response:Response)=>void;
 transport.mockImplementationOnce(()=>new Promise(resolve=>{release=resolve;}));
 const order:string[]=[];
 void c.read('/api/chat/thread-counts?room=main&ids=a').then(r=>r.json()).then(()=>order.push('reader'));
 void c.answered(800).then(()=>order.push('answered'));
 await advance(25);expect(transport).toHaveBeenCalledTimes(1);
 // A read asked after answered() was called is not waited for.
 void c.read('/api/chat/inbox').then(r=>r.json()).then(()=>order.push('later'));
 await advance(300);expect(order).toEqual(['later']);
 release(reply(['/api/chat/thread-counts?room=main&ids=a']));await advance(5);
 expect(order).toEqual(['later','reader','answered']);
 // Nothing asked: one turn. A failed read counts as answered. A read that never comes back: the limit.
 let done=false;void c.answered(800).then(()=>{done=true;});await advance(1);expect(done).toBe(true);
 transport.mockImplementationOnce(async()=>{throw new Error('offline');});
 void c.read('/api/chat/activity').catch(()=>order.push('failed'));
 done=false;void c.answered(800).then(()=>{done=true;});await advance(30);expect(order.at(-1)).toBe('failed');expect(done).toBe(true);
 transport.mockImplementationOnce(()=>new Promise(()=>{}));
 void c.read('/api/chat/pins').catch(()=>undefined);
 done=false;void c.answered(800).then(()=>{done=true;});await advance(799);expect(done).toBe(false);await advance(2);expect(done).toBe(true);
});
