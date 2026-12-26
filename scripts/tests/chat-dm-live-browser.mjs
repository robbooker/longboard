// Live DMs for every sign-in (lib/chatRealtimeDm.ts) over a faked Ably, on the shared synthetic
// fixture (localhost:3791, database 127.0.0.1:54991). The Next server runs with
// CHAT_ABLY_API_KEY=fake.key:secret CHAT_ABLY_ROLLOUT=all and chat-event-stream-preload.mjs, which
// sends its Ably REST publishes to the hub here on 127.0.0.1:54597; the hub hands them to the
// pages' faked Ably sockets and, as Ably does, refuses an attach the token gives no right to.
//
// Three members: Scout (a ShortScout cookie sign-in, the kind that could not hear DMs live before),
// Alice (a Longboard sign-in) and Bob (a Longboard sign-in in no conversation with Scout).
//
// Every window's timers are pinned to one phase, so the slow safety checks (30 s and 60 s) fall on
// known clock boundaries; each measurement starts just after a boundary and must finish long
// before the next one, so only the live signal can explain the arrival.
//
// Checks: each token names exactly the member's own DM signal channel; a brand-new conversation
// (begun after every token was issued) reaches Scout without a new token; while live, Scout's
// windows do not poll (no DM list, DM or DM-reaction reads in 12 s, where they used to read every
// 10 s and 5 s); a DM, a reaction to it and an edit reach Scout within a few seconds; Scout's
// unread DMs button shows; what is published holds no text, names or message ids; Bob receives
// nothing, re-reads nothing and is refused when he tries to attach to Scout's or Alice's channel;
// with Ably down Scout falls back to the 10 s poll and still gets the DM, and catches up on return.
import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';
import assert from 'node:assert/strict';
import {createServer} from 'node:http';
import {writeFileSync,rmSync} from 'node:fs';
import { MsgPack as msgpack } from '@ably/pubsub-device/msgpack';
const base='http://localhost:3791';
const SCALE=Number(process.env.CHAT_TIMING_SCALE)||1;
// The old poll intervals this change replaces while live, and the budget a live arrival gets.
const OLD_LIST_POLL=10000,OLD_REACTION_POLL=5000,CYCLE=30000;
const LIVE_BUDGET=Math.min(4000*SCALE,9000);
const SCOUT_COOKIE='s'.repeat(43);
// The bell reads at most once per 5 s on signals (as for rooms), so what hangs off the bell gets longer.
const BELL_BUDGET=LIVE_BUDGET+5000;
// chat-dm-live-preload.mjs: while this file holds "off", the server runs with CHAT_DM_LIVE=off.
const SWITCH='/tmp/chat-dm-live-switch-54597';
rmSync(SWITCH,{force:true});
const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
const errors=[];
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
async function waitFor(check,timeout,what){const end=Date.now()+timeout;while(Date.now()<end){if(await check())return;await sleep(50);}throw Error(`Timed out: ${what}`);}
const step=what=>console.log(`STEP ${what}`);
// Start a measurement just after a safety-check boundary, with `room` ms clear before the next one.
async function clearOfTimers(room){for(;;){const at=Date.now()%CYCLE;if(at>=1500&&at+room<=CYCLE-2000)return;await sleep(200);}}

// --- Fake Ably realtime (as chat-event-stream-browser.mjs) plus the server's REST publishes. ---
const conns=new Map();let serial=0,scoutDown=false;const published=[],delivered=[],denied=[];
const decode=token=>JSON.parse(Buffer.from(token.replace(/^fake\./,''),'base64url').toString());
function deliver(conn,frame){void conn.page.evaluate((id,f)=>window.__ablyFakeDeliver(id,f),conn.id,JSON.stringify(frame)).catch(()=>{});}
function connected(conn){deliver(conn,{action:4,connectionId:`c${conn.key}:${++serial}`,connectionDetails:{clientId:conn.clientId,connectionKey:`k${conn.key}:${serial}`,maxMessageSize:65536,maxFrameSize:524288,maxInboundRate:250,connectionStateTtl:120000,maxIdleInterval:0,serverId:'fake'}});}
function grant(conn,token){const t=decode(token);conn.clientId=t.clientId;conn.capability=JSON.parse(t.capability);}
function frame(page,who,id,kind,data){
 const key=`${who}:${id}`;
 if(kind==='open'){
  if(scoutDown&&who==='scout')return void page.evaluate(id=>window.__ablyFakeDrop(id),id).catch(()=>{});
  const conn={page,who,id,key,channels:new Set()};grant(conn,new URL(data).searchParams.get('access_token'));conns.set(key,conn);connected(conn);return;
 }
 const conn=conns.get(key);if(!conn)return;
 if(kind==='close'){conns.delete(key);return;}
 const m=JSON.parse(data),can=op=>conn.capability[m.channel]?.includes(op);
 if(m.action===0)return deliver(conn,{action:0});
 if(m.action===17){grant(conn,m.auth.accessToken);conn.reauthorized=(conn.reauthorized||0)+1;return connected(conn);}
 // Ably's rule: an attach needs "subscribe" on that exact channel in the connection's token.
 if(m.action===10){if(!can('subscribe')){denied.push({who,channel:m.channel,code:40160});return deliver(conn,{action:9,channel:m.channel,error:{code:40160,statusCode:401,message:'Channel denied'}});}conn.channels.add(m.channel);return deliver(conn,{action:11,channel:m.channel,flags:(can('publish')?131072:0)|262144});}
 if(m.action===12){conn.channels.delete(m.channel);return deliver(conn,{action:13,channel:m.channel});}
 if(m.action===7)return deliver(conn,{action:8});
 if(m.action===15)return deliver(conn,can('publish')?{action:1,msgSerial:m.msgSerial,count:m.messages.length}:{action:2,msgSerial:m.msgSerial,count:m.messages.length,error:{code:40160,statusCode:401,message:'Publish denied'}});
}
async function fakeAbly(page,who){
 await page.exposeFunction('__ablyFake',(id,kind,data)=>frame(page,who,id,kind,data));
 await page.evaluateOnNewDocument(()=>{
  const Real=window.WebSocket,open=new Map();let n=0;
  window.__ablyFakeDeliver=(id,f)=>open.get(id)?.onmessage?.({data:f});
  window.__ablyFakeDrop=only=>{for(const s of [...open.values()]){if(only!==undefined&&s.id!==only)continue;s.readyState=3;open.delete(s.id);window.__ablyFake(s.id,'close','');s.onclose?.({code:1006,wasClean:false});}};
  // Ask Ably, on this window's own connection and token, to attach a channel (as a tampered page could).
  window.__ablyFakeAttach=channel=>{for(const s of open.values())window.__ablyFake(s.id,'frame',JSON.stringify({action:10,channel}));};
  class Fake{
   static CONNECTING=0;static OPEN=1;static CLOSING=2;static CLOSED=3;
   constructor(url,protocols){
    if(!String(url).includes('ably'))return new Real(url,protocols);
    this.url=String(url);this.readyState=0;this.id=++n;this.binaryType='blob';open.set(this.id,this);
    setTimeout(()=>{this.readyState=1;this.onopen?.({});window.__ablyFake(this.id,'open',this.url);},0);
   }
   send(data){window.__ablyFake(this.id,'frame',String(data));}
   close(){if(this.readyState===3)return;this.readyState=3;open.delete(this.id);window.__ablyFake(this.id,'close','');setTimeout(()=>this.onclose?.({code:1000,wasClean:true}),0);}
  }
  window.WebSocket=Fake;
 });
 await page.setRequestInterception(true);
 page.on('request',request=>{
  if(!request.url().includes('/requestToken'))return void request.continue();
  const cors={'Access-Control-Allow-Origin':'*','Access-Control-Allow-Headers':'*','Access-Control-Allow-Methods':'POST,OPTIONS'};
  if(request.method()==='OPTIONS')return void request.respond({status:204,headers:cors});
  const body=JSON.parse(request.postData()),token='fake.'+Buffer.from(JSON.stringify({clientId:body.clientId,capability:body.capability})).toString('base64url');
  void request.respond({status:200,contentType:'application/json',headers:cors,body:JSON.stringify({token,keyName:body.keyName,issued:Date.now(),expires:Date.now()+3600e3,capability:body.capability,clientId:body.clientId})});
 });
}
// The server's REST publishes (redirected here by the preload).
const hub=createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
 const match=req.url.match(/^\/channels\/([^/]+)\/messages/);
 if(req.method!=='POST'||!match){res.writeHead(404);return res.end();}
 const channel=decodeURIComponent(match[1]),raw=Buffer.concat(chunks);
 const body=String(req.headers['content-type']).includes('msgpack')?msgpack.decode(raw):JSON.parse(raw.toString());
 const messages=(Array.isArray(body)?body:[body]).map(x=>({...x,data:typeof x.data==='string'||Buffer.isBuffer(x.data)?String(x.data):JSON.stringify(x.data),encoding:typeof x.data==='string'||Buffer.isBuffer(x.data)?x.encoding:'json',id:`s${++serial}:0`,timestamp:Date.now()}));
 const at=Date.now();
 for(const x of messages)published.push({channel,at,name:x.name,data:JSON.parse(x.data),raw:x.data});
 res.writeHead(201,{'content-type':'application/json'});res.end('{}');
 for(const conn of conns.values())if(conn.channels.has(channel)){delivered.push({who:conn.who,channel,at});deliver(conn,{action:15,channel,id:`p${serial}`,connectionId:'server',timestamp:at,messages});}
});}).listen(54597,'127.0.0.1');

// --- Reads each page makes (resources inside the batched /api/chat/updates count one each). ---
const reads=new Map();
function track(page,who){
 reads.set(who,[]);
 page.on('request',request=>{
  const url=new URL(request.url());if(!url.pathname.startsWith('/api/chat'))return;
  const log=reads.get(who),at=Date.now();
  if(url.pathname==='/api/chat/message-reactions'){let body={};try{body=JSON.parse(request.postData());}catch{}return void log.push({at,path:url.pathname,action:body.action,kind:body.kind});}
  if(url.pathname!=='/api/chat/updates')return void log.push({at,path:url.pathname+url.search,method:request.method()});
  try{for(const path of JSON.parse(request.postData()).paths)log.push({at,path,method:'GET'});}catch{}
 });
}
const since=(who,t,pattern)=>reads.get(who).filter(r=>r.at>=t&&pattern.test(r.path));
// The DM list and an open DM's messages (GET), and DM reaction reads.
const inboxReads=(who,t)=>since(who,t,/^\/api\/chat\/inbox/).filter(r=>r.method==='GET');
const dmReactionReads=(who,t)=>since(who,t,/^\/api\/chat\/message-reactions/).filter(r=>r.action==='read'&&r.kind==='dm');
// Bell reads a DM signal asked for (the reason travels in the path).
const signalledBell=(who,t)=>since(who,t,/^\/api\/chat\/activity\?.*why=[^&]*signal[^&]*inbox/);

const DM_SIGNALS='private:chat:room:inbox.';
const dmList='aside[aria-label="Private conversations"]',dm='section[aria-label="Private conversation"]';
async function open(who,width,signin){
 const context=await browser.createBrowserContext(),page=await context.newPage();
 await page.setViewport({width,height:900});page.on('pageerror',e=>errors.push(`${who}: ${e.stack}`));
 // One timer phase for every window: the 30 s and 60 s safety checks fall on the clock's :00 and :30.
 await page.evaluateOnNewDocument(()=>{try{sessionStorage.setItem('longboard-chat-update-phase','0');}catch{}});
 await fakeAbly(page,who);track(page,who);
 await signin(page);
 await waitFor(()=>[...conns.values()].some(c=>c.page===page&&[...c.channels].some(n=>n.startsWith(DM_SIGNALS))),30000*SCALE,`${who}'s DM signal channel`);
 return page;
}
const api=(page,path,body)=>page.evaluate(async(path,body)=>{const r=await fetch(path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:{cache:'no-store'});return {status:r.status,data:await r.json().catch(()=>null)};},path,body);
const ok=async(page,path,body)=>{const r=await api(page,path,body);assert.equal(r.status,200,`${path} ${JSON.stringify(body)} -> ${JSON.stringify(r.data)}`);return r.data;};
const rights=async page=>{const t=await ok(page,'/api/chat/realtime-token');return {clientId:t.clientId,member:t.clientId.slice('chat:m:'.length),capability:JSON.parse(t.capability)};};
const dmNames=capability=>Object.keys(capability).filter(n=>n.startsWith(DM_SIGNALS));
const attached=page=>[...conns.values()].filter(c=>c.page===page).flatMap(c=>[...c.channels]);
const inDm=(page,text,timeout)=>page.waitForFunction((scope,t)=>[...document.querySelectorAll(scope)].some(e=>e.checkVisibility()&&e.textContent.includes(t)),{timeout},dm,text);
const dmSignals=()=>published.filter(p=>p.channel.startsWith(DM_SIGNALS));

try{
 step('Three members sign in; each token names exactly its own DM signal channel');
 const alice=await open('alice',1440,page=>signIn(page,base,'alice@example.test'));
 const bob=await open('bob',1440,page=>signIn(page,base,'bob@example.test'));
 // Scout: a ShortScout cookie session (the shared fixture's "Scout Tester"), no Supabase sign-in.
 const scout=await open('scout',1440,async page=>{
  await page.setCookie({name:'lb-chat-session',value:SCOUT_COOKIE,url:base,httpOnly:true,sameSite:'Lax'});
  await page.goto(`${base}/chat`);
  await page.waitForSelector('textarea[aria-label^="Message "]',{visible:true,timeout:90000});
 });
 const A=await rights(alice),B=await rights(bob),S=await rights(scout);
 for(const [name,r] of [['Alice',A],['Bob',B],['Scout',S]]){
  assert.match(r.clientId,/^chat:m:[0-9a-f-]{36}$/,`${name} is a member`);
  assert.deepEqual(dmNames(r.capability),[DM_SIGNALS+r.member],`${name}'s token names only ${name}'s own DM signal channel`);
  assert.deepEqual(r.capability[DM_SIGNALS+r.member],['subscribe'],'subscribe only: a browser can never publish a DM signal');
  assert.equal(Object.keys(r.capability).some(n=>n.includes('*')),false,'no pattern in the token');
 }
 assert.equal(new Set([A.member,B.member,S.member]).size,3);
 for(const [page,r] of [[alice,A],[bob,B],[scout,S]])assert.ok(attached(page).includes(DM_SIGNALS+r.member),'attached to its own DM signal channel');
 // A cookie session has no Supabase sign-in in the browser at all: Ably is its only live path.
 assert.equal(await scout.evaluate(()=>Object.keys(localStorage).some(k=>/^sb-.*-auth-token$/.test(k))),false,'Scout has no Supabase browser session');

 step('A brand-new conversation reaches Scout without a new token');
 const tokensBefore=since('scout',0,/^\/api\/chat\/realtime-token/).length;
 await clearOfTimers(BELL_BUDGET+1000);
 let t0=Date.now();
 const hello=`Hello Scout ${t0}`;
 const request=await ok(alice,'/api/chat/inbox',{action:'request',target:S.member,body:hello,clientId:crypto.randomUUID()});
 const conversation=request.conversationId;
 assert.match(conversation,/^[0-9a-f-]{36}$/);
 await waitFor(()=>signalledBell('scout',t0).length>0,BELL_BUDGET,'Scout\'s bell re-read on the DM signal');
 await scout.waitForFunction((scope,name)=>[...document.querySelectorAll(scope)].some(e=>e.textContent.includes(name)),{timeout:LIVE_BUDGET},dmList,'Alice');
 console.log(`new conversation reached Scout ${Date.now()-t0} ms after the request (the old poll: up to ${OLD_LIST_POLL} ms)`);
 assert.equal(since('scout',0,/^\/api\/chat\/realtime-token/).length,tokensBefore,'no new token was needed for the new conversation');
 // Accept it if it is still a request (an admin's first DM may already be open).
 const accepted=await api(scout,'/api/chat/inbox',{action:'accept',target:conversation});
 assert.ok([200,409].includes(accepted.status),JSON.stringify(accepted));

 step('Scout opens the DM; while live, Scout\'s windows do not poll');
 await scout.evaluate(id=>window.dispatchEvent(new CustomEvent('chat-open-dm',{detail:id})),conversation);
 await scout.waitForSelector('#dm-body',{visible:true});
 await inDm(scout,hello,15000*SCALE);
 await sleep(1500);
 await clearOfTimers(13000+LIVE_BUDGET);
 const quiet=Date.now();
 await sleep(12000);
 assert.equal(inboxReads('scout',quiet).length,0,`no DM list or DM read in 12 s while live (it was one every ${OLD_LIST_POLL/1000} s)`);
 assert.equal(dmReactionReads('scout',quiet).length,0,`no DM reaction read in 12 s while live (it was one every ${OLD_REACTION_POLL/1000} s)`);

 step('A DM reaches Scout at once');
 t0=Date.now();
 const text=`Live DM ${t0}`;
 const sent=await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:text,clientId:crypto.randomUUID()});
 await inDm(scout,text,LIVE_BUDGET);
 const dmMs=Date.now()-t0;
 console.log(`DM on Scout's screen ${dmMs} ms after it was sent (the old poll: up to ${OLD_LIST_POLL} ms)`);
 assert.ok(dmMs<LIVE_BUDGET&&dmMs<OLD_LIST_POLL);

 step('A reaction to it reaches Scout at once');
 await clearOfTimers(LIVE_BUDGET+1000);
 t0=Date.now();
 await ok(alice,'/api/chat/message-reactions',{action:'set',kind:'dm',conversationId:conversation,messageId:sent.message.id,emoji:'heart',active:true});
 await scout.waitForFunction((scope,id)=>[...document.querySelectorAll(`${scope} [data-reaction-message="${id}"] [aria-label]`)].some(e=>/reaction, 1\./.test(e.getAttribute('aria-label'))),{timeout:LIVE_BUDGET},dm,sent.message.id);
 const reactionMs=Date.now()-t0;
 console.log(`reaction on Scout's screen ${reactionMs} ms after it was set (the old poll: up to ${OLD_REACTION_POLL} ms)`);
 assert.ok(reactionMs<LIVE_BUDGET&&reactionMs<OLD_REACTION_POLL);

 step('An edit reaches Scout at once');
 await clearOfTimers(LIVE_BUDGET+1000);
 t0=Date.now();
 const edited=`Edited DM ${t0}`;
 await ok(alice,'/api/chat/inbox',{action:'edit',target:conversation,messageId:sent.message.id,expectedRevision:sent.message.revision??0,body:edited});
 await inDm(scout,edited,LIVE_BUDGET);
 console.log(`edit on Scout's screen ${Date.now()-t0} ms after it was made`);

 step('With the DM closed, the unread DMs button shows at once');
 await scout.goto(`${base}/chat`);
 await scout.waitForSelector('textarea[aria-label^="Message "]',{visible:true,timeout:60000});
 await waitFor(()=>[...conns.values()].filter(c=>c.page===scout).some(c=>c.channels.has(DM_SIGNALS+S.member)),30000*SCALE,'Scout live again after the reload');
 for(const [key,c] of conns)if(c.page===scout&&!c.channels.size)conns.delete(key);
 await sleep(2500);
 const unreadBefore=await scout.$$eval('[data-unread-dms]',els=>els.filter(e=>e.checkVisibility()).map(e=>e.textContent).join('|'));
 await clearOfTimers(BELL_BUDGET+1000);
 t0=Date.now();
 const unreadText=`Unread DM ${t0}`;
 await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:unreadText,clientId:crypto.randomUUID()});
 await scout.waitForFunction(before=>{const now=[...document.querySelectorAll('[data-unread-dms]')].filter(e=>e.checkVisibility()).map(e=>e.textContent).join('|');return now&&now!==before;},{timeout:BELL_BUDGET},unreadBefore);
 console.log(`unread DMs button updated ${Date.now()-t0} ms after the DM`);
 assert.ok(signalledBell('scout',t0).length>0,'the bell re-read because of the DM signal');

 step('What was published: no text, no names, no message ids; only to the two members');
 const signals=dmSignals();
 assert.ok(signals.length>=8,`signals published: ${signals.length}`);
 for(const s of signals){
  assert.equal(s.name,'dm');
  assert.deepEqual(Object.keys(s.data).sort(),['change','conversationId','kind']);
  assert.equal(s.data.kind,'dm');assert.equal(s.data.conversationId,conversation);
  assert.ok(['message','edit','delete','reaction','read','conversation'].includes(s.data.change),s.data.change);
  assert.ok([DM_SIGNALS+A.member,DM_SIGNALS+S.member].includes(s.channel),`published only to Alice or Scout, not ${s.channel}`);
 }
 const everything=JSON.stringify(published.filter(p=>p.channel.startsWith(DM_SIGNALS)).map(p=>p.raw));
 for(const secret of [hello,text,edited,unreadText,'Alice','Scout','heart',sent.message.id])assert.equal(everything.includes(secret),false,`a DM signal holds "${secret}"`);
 for(const change of ['message','reaction','edit'])assert.ok(signals.some(s=>s.data.change===change&&s.channel===DM_SIGNALS+S.member),`Scout was told of a ${change}`);
 // A read is the reader's own business: only Scout's own windows hear that Scout read.
 const readSignals=signals.filter(s=>s.data.change==='read');
 assert.ok(readSignals.length>=1,'Scout reading the DM told Scout\'s own windows');
 assert.ok(readSignals.every(s=>s.channel===DM_SIGNALS+S.member),'Alice is never told that Scout read');

 step('Bob, in no conversation with them, receives nothing and cannot subscribe');
 assert.equal(delivered.filter(d=>d.who==='bob'&&d.channel.startsWith(DM_SIGNALS)).length,0,'no DM signal was delivered to Bob');
 assert.equal(published.some(p=>p.channel===DM_SIGNALS+B.member),false,'nothing was published to Bob\'s channel');
 assert.equal(signalledBell('bob',0).length,0,'Bob\'s bell never re-read for a DM signal');
 assert.equal(Object.keys(B.capability).some(n=>n.includes(S.member)||n.includes(A.member)||n.includes(conversation)),false,'Bob\'s token names nothing of Scout, Alice or their conversation');
 for(const target of [DM_SIGNALS+S.member,DM_SIGNALS+A.member,`private:chat:room:dm.${conversation}.typing`,`${DM_SIGNALS}*`]){
  const before=denied.length;
  await bob.evaluate(channel=>window.__ablyFakeAttach(channel),target);
  await waitFor(()=>denied.slice(before).some(d=>d.who==='bob'&&d.channel===target&&d.code===40160),5000,`Bob's attach to ${target} refused`);
  assert.equal(attached(bob).includes(target),false);
 }
 // Even after trying, a DM between Alice and Scout reaches no connection of Bob's.
 await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:`Not for Bob ${Date.now()}`,clientId:crypto.randomUUID()});
 await sleep(1500);
 assert.equal(delivered.filter(d=>d.who==='bob'&&d.channel.startsWith(DM_SIGNALS)).length,0,'still nothing delivered to Bob');
 assert.equal(await bob.evaluate(()=>document.body.textContent.includes('Not for Bob')),false);

 step('Ably down: Scout falls back to the 10 s poll and still gets the DM; back up, it relaxes again');
 await scout.evaluate(id=>window.dispatchEvent(new CustomEvent('chat-open-dm',{detail:id})),conversation);
 await scout.waitForSelector('#dm-body',{visible:true});
 await inDm(scout,unreadText,15000*SCALE);
 scoutDown=true;
 await scout.evaluate(()=>window.__ablyFakeDrop());
 await sleep(1500);
 t0=Date.now();
 const downText=`Sent while Scout was offline from Ably ${t0}`;
 await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:downText,clientId:crypto.randomUUID()});
 await inDm(scout,downText,(OLD_LIST_POLL+5000)*SCALE);
 console.log(`with Ably down the DM arrived by the fallback poll after ${Date.now()-t0} ms`);
 const polled=Date.now();
 await sleep(OLD_LIST_POLL+2500);
 assert.ok(inboxReads('scout',polled).length>=1,'the DM readers poll again while Ably is down');
 scoutDown=false;
 await waitFor(()=>[...conns.values()].some(c=>c.page===scout&&c.channels.has(DM_SIGNALS+S.member)),60000*SCALE,'Scout reconnected');
 await sleep(2500);
 await clearOfTimers(LIVE_BUDGET+1000);
 t0=Date.now();
 const backText=`Live again ${t0}`;
 await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:backText,clientId:crypto.randomUUID()});
 await inDm(scout,backText,LIVE_BUDGET);
 console.log(`after reconnecting, a DM arrived in ${Date.now()-t0} ms`);

 step('The switch goes off on the server: an already-open window is back on the fast poll within one read');
 // Scout's window stays as it is: same token, DM signal channel still attached.
 const updatesBy=(who,t)=>since(who,t,/^\/api\/chat\/(activity|inbox)/).filter(r=>r.method==='GET');
 await clearOfTimers(4000);
 writeFileSync(SWITCH,'off');
 await sleep(1000);
 const offAt=Date.now();
 const offText=`Sent with the switch off ${offAt}`;
 const offSend=await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:offText,clientId:crypto.randomUUID()});
 assert.equal(offSend.dmSignal,undefined,'with the switch off the server promises no signal');
 await sleep(1500);
 assert.equal(dmSignals().filter(s=>s.at>=offAt).length,0,'with the switch off nothing is published');
 assert.ok(attached(scout).includes(DM_SIGNALS+S.member),'Scout\'s channel is still attached (attached proves nothing)');
 // The window learns at its next read, whatever that read is (here at the latest the bell's 30 s check).
 await waitFor(()=>updatesBy('scout',offAt).length>0,(CYCLE+3000)*SCALE,'Scout\'s next read after the switch went off');
 const learned=updatesBy('scout',offAt)[0].at;
 // From that read on, the 10 s poll: the DM arrives, and the list keeps being read.
 await inDm(scout,offText,(OLD_LIST_POLL+3000)*SCALE);
 console.log(`switch off: Scout's next read came ${learned-offAt} ms later, and the DM was on screen ${Date.now()-learned} ms after that read (fast poll: ${OLD_LIST_POLL} ms)`);
 const pollFrom=Date.now();
 await sleep(2*OLD_LIST_POLL+2500);
 assert.ok(inboxReads('scout',pollFrom).length>=2,`the DM readers poll every ${OLD_LIST_POLL/1000} s with the switch off (reads: ${inboxReads('scout',pollFrom).length})`);
 assert.ok(dmReactionReads('scout',pollFrom).length>=3,`DM reactions poll every ${OLD_REACTION_POLL/1000} s with the switch off (reads: ${dmReactionReads('scout',pollFrom).length})`);
 // Back on: learned the same way, and live again.
 rmSync(SWITCH,{force:true});
 await sleep(1000);
 const onAt=Date.now();
 await waitFor(()=>updatesBy('scout',onAt).length>0,(OLD_LIST_POLL+3000)*SCALE,'Scout\'s next read after the switch came back');
 await sleep(2500);
 await clearOfTimers(13000+LIVE_BUDGET);
 const relaxed=Date.now();
 await sleep(12000);
 assert.equal(inboxReads('scout',relaxed).length,0,'relaxed again once the server publishes again');
 t0=Date.now();
 const onText=`Switch back on ${t0}`;
 const onSend=await ok(alice,'/api/chat/inbox',{action:'send',target:conversation,body:onText,clientId:crypto.randomUUID()});
 assert.deepEqual(onSend.dmSignal,{conversationId:conversation,change:'message'});
 await inDm(scout,onText,LIVE_BUDGET);

 step('A repeat request to an existing conversation publishes nothing');
 {
  // The shared fixture already holds a conversation between Bob and Alice: asking again writes nothing.
  const others=()=>dmSignals().filter(s=>s.data.conversationId!==conversation||s.channel===DM_SIGNALS+B.member);
  const before=others().length,askedAt=Date.now();
  for(let i=0;i<3;i++){
   const again=await ok(bob,'/api/chat/inbox',{action:'request',target:A.member,body:`Are you there ${i} ${Date.now()}`,clientId:crypto.randomUUID()});
   assert.equal(again.dmSignal,undefined,'a repeat request promises no signal');
  }
  await sleep(2000);
  assert.equal(others().length,before,'a repeat request published nothing');
  assert.equal(delivered.filter(d=>d.who==='alice'&&d.at>=askedAt).length,0,'Alice\'s windows were not made to read again');
 }

 step('Declined: the requester learns nothing');
 const bobRequest=await ok(bob,'/api/chat/inbox',{action:'request',target:S.member,body:`Hello from Bob ${Date.now()}`,clientId:crypto.randomUUID()});
 const bobConversation=bobRequest.conversationId;
 assert.deepEqual(bobRequest.dmSignal,{conversationId:bobConversation,change:'message'});
 await waitFor(()=>dmSignals().some(s=>s.channel===DM_SIGNALS+S.member&&s.data.conversationId===bobConversation),LIVE_BUDGET,'Scout was told of Bob\'s request');
 await sleep(1500);
 await clearOfTimers(6000);
 const declinedAt=Date.now();
 await ok(scout,'/api/chat/inbox',{action:'decline',target:bobConversation});
 await sleep(3000);
 const afterDecline=dmSignals().filter(s=>s.at>=declinedAt&&s.data.conversationId===bobConversation);
 assert.ok(afterDecline.length>=1&&afterDecline.every(s=>s.channel===DM_SIGNALS+S.member&&s.data.change==='conversation'),'the decline was signalled to Scout\'s own windows only');
 assert.equal(delivered.filter(d=>d.who==='bob'&&d.at>=declinedAt&&d.channel.startsWith(DM_SIGNALS)).length,0,'nothing was delivered to Bob when he was declined');
 assert.equal(signalledBell('bob',declinedAt).length,0,'Bob\'s bell did not re-read at the decline');
 assert.equal(inboxReads('bob',declinedAt).length,0,'Bob\'s DM list did not re-read at the decline');

 step('Blocked: the blocked member\'s window hears nothing at the block, nor of anything the blocker does after');
 const mine=await ok(scout,'/api/chat/inbox',{action:'send',target:conversation,body:`Scout's own message ${Date.now()}`,clientId:crypto.randomUUID()});
 await waitFor(()=>delivered.some(d=>d.who==='alice'&&d.at>=t0&&d.channel===DM_SIGNALS+A.member),LIVE_BUDGET,'Alice heard of Scout\'s message before the block');
 await sleep(1500);
 await clearOfTimers(9000);
 const blockedAt=Date.now();
 await ok(scout,'/api/chat/inbox',{action:'block',target:conversation});
 await sleep(1500);
 // What the blocker does next (whatever the database allows of it) reaches only the blocker.
 const later=[
  await api(scout,'/api/chat/inbox',{action:'read',target:conversation,clientId:mine.message.id}),
  await api(scout,'/api/chat/message-reactions',{action:'set',kind:'dm',conversationId:conversation,messageId:mine.message.id,emoji:'heart',active:true}),
  await api(scout,'/api/chat/inbox',{action:'edit',target:conversation,messageId:mine.message.id,expectedRevision:mine.message.revision??0,body:'Edited after the block'}),
 ];
 console.log(`after the block the database answered read ${later[0].status}, reaction ${later[1].status}, edit ${later[2].status}`);
 await sleep(3000);
 const afterBlock=dmSignals().filter(s=>s.at>=blockedAt);
 assert.ok(afterBlock.length>=1,'the block was signalled to the blocker\'s own windows');
 assert.ok(afterBlock.every(s=>s.channel===DM_SIGNALS+S.member),`after the block every signal went to Scout only (${afterBlock.map(s=>s.channel===DM_SIGNALS+A.member?'ALICE:'+s.data.change:s.data.change).join(',')})`);
 assert.equal(delivered.filter(d=>d.who==='alice'&&d.at>=blockedAt&&d.channel.startsWith(DM_SIGNALS)).length,0,'nothing was delivered to Alice at or after the block');
 assert.equal(signalledBell('alice',blockedAt).length,0,'Alice\'s bell did not re-read at or after the block');
 assert.equal(inboxReads('alice',blockedAt).length,0,'Alice\'s DM list did not re-read at or after the block');

 assert.deepEqual(errors,[]);
 console.log(`Live DM browser checks passed: DM ${dmMs} ms, reaction ${reactionMs} ms, ${dmSignals().length} content-free signals, none to Bob.`);
}finally{rmSync(SWITCH,{force:true});hub.close();await browser.close();}
