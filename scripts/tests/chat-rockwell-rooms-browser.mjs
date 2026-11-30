// #541 The Rockwell Team rooms: Rockwell Webinar (live video with open chat) and Rockwell
// Announcements (admins post; trade ideas and the webinars' recordings), under their own "Rockwell
// Team" heading in the sidebar (localhost:3541, database 127.0.0.1:54741).
// Nothing real is reached and no real key exists here:
//  - the server's LiveKit calls go to this test's own stand-in on 127.0.0.1:54633 (the manifest's
//    `livekit` preset points LIVEKIT_URL at it); LiveKit's webhooks are sent by the test, signed
//    with the manifest's made-up key and secret; the player's connection is a stand-in too;
//  - Ably is a hub in this test (127.0.0.1:54841, as chat-webinars-room-browser.mjs): the server's
//    publishes reach the pages through it, so "without a reload" is the real signal path.
// Synthetic members and messages only. "Rockwell Host" (Alice) is a chat admin; "Sample Member"
// (Bob) and "Second Member" (Mallory) are Longboard members in the Boardroom (they have the LB
// chat), so they have the rooms; "Other Tier" is a ShortScout member of another paid tier in the
// database, who does not, and neither does a Longboard profile outside the Boardroom.
//  1. signed out, /chat?room=rockwell&stage=1 goes to /chat/login?room=rockwell; signed in with
//     nothing live, the same link shows the room, with its composer; the sidebar has a "Rockwell
//     Team" heading directly below Announcements, with "Webinar" and "Announcements" under it; the
//     heading folds like the others and stays folded after a reload;
//  2. the broadcast goes live: "Rockwell Webinar is live now" appears without a reload; the member
//     posts, replies, reacts and edits; the stage link opens the stage, with the chat beside the
//     video; a phone has the room, and its room list has the same heading and rows;
//  3. the notice is in Rockwell Webinar and Rockwell Announcements and in no other room (Social,
//     open on a page that is never reloaded, gets nothing); bell entries only for people who can
//     open the room, one each; the copy wrote none;
//  4. the end: both notices say it ended, without a reload;
//  5. Rockwell Announcements: a member cannot post; an admin's trade idea gets no player and
//     changes no notice; an admin's recording link gets a player card and becomes "Watch the
//     recording" on both notices.
// CHAT_SHOT_DIR saves rockwell-sidebar.png, rockwell-room-desktop.png, rockwell-live-desktop.png,
// rockwell-live-stage.png, rockwell-live-phone.png, rockwell-live-phone-viewing-room.png,
// rockwell-sidebar-phone.png, rockwell-announcements.png and rockwell-announcements-phone.png.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import { MsgPack as msgpack } from '@ably/pubsub-device/msgpack';
import {AccessToken} from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3541',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54741',STUB='http://127.0.0.1:54633';
for(const url of [base,fixture,STUB])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const shots=process.env.CHAT_SHOT_DIR,scale=Number(process.env.CHAT_TIMING_SCALE||1);
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),text=await r.text();assert.equal(r.status,200,text);const j=JSON.parse(text);return j.rows??j;};
const sql=(text,args=[])=>control('sql',{sql:text,args});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(check,what,ms=30000)=>{for(let waited=0;;waited+=200){const value=await check();if(value)return value;assert(waited<ms*scale,`timed out: ${what}`);await sleep(200);}};
// For "nothing happens": the check must hold for the whole stretch (it is looked at every 200ms).
const stays=async(check,what,ms=2000)=>{for(let waited=0;waited<ms;waited+=200){assert(await check(),`did not stay so: ${what}`);await sleep(200);}};
const ALICE='00000000-0000-4000-8000-000000000001',BOB='00000000-0000-4000-8000-000000000002',MALLORY='00000000-0000-4000-8000-000000000003';
const ADMINS_ONLY='Only admins can post in announcement and recording channels.';
// The 20 seconds a stopped broadcast is given to come back (lib/chatStageNotify.ts STAGE_DROP_GRACE_MS).
const GRACE_MS=20_000;

// The stand-in LiveKit: Twirp over JSON, as livekit-server-sdk speaks it. One ingress per room, and
// the people in the Rockwell video room: identity -> {name, attributes}.
const lk={rooms:new Map(),people:new Map(),calls:[]};
const ns=ms=>String(BigInt(ms)*1000000n);
const info=(room,i)=>({ingress_id:i.id,name:room,stream_key:i.key,url:'rtmps://fake-livekit.example.test/x',input_type:'RTMP_INPUT',room_name:room,participant_identity:'stage-broadcast',reusable:true,
 state:{status:i.publishing?'ENDPOINT_PUBLISHING':'ENDPOINT_INACTIVE',room_id:'RM_fake',...(i.startedAt?{started_at:ns(i.startedAt)}:{}),...(i.endedAt?{ended_at:ns(i.endedAt)}:{})}});
const person=([identity,p])=>({sid:'PA_'+identity.slice(-8),identity,name:p.name,attributes:p.attributes});
const stub=http.createServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);
 const send=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json','access-control-allow-origin':'*'});res.end(JSON.stringify(value));};
 const url=new URL(req.url,STUB),live=lk.rooms.get('chat-rockwell');
 // The page's stand-in player: join, leave, and "what is the room like now".
 if(url.pathname==='/test/join'){const tab=url.searchParams.get('tab');lk.people.set(url.searchParams.get('identity'),{name:url.searchParams.get('name'),joinedAt:Date.now(),attributes:tab?{tab}:{}});return send({});}
 if(url.pathname==='/test/leave'){lk.people.delete(url.searchParams.get('identity'));return send({});}
 if(url.pathname==='/test/state')return send({started:!!live,publishing:!!live?.publishing,
  hands:[...lk.people].filter(([,p])=>p.attributes.hand).map(([identity,p])=>({identity,name:p.name,hand:p.attributes.hand}))});
 const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'):{};
 const call=req.url.replace('/twirp/livekit.',''),room=body.room_name??body.roomName??body.room;lk.calls.push(`${call} ${room??''}`.trim());
 assert.match(req.headers.authorization??'',/^Bearer [\w-]+\.[\w-]+\.[\w-]+$/,'the server signs its LiveKit calls');
 if(call==='Ingress/ListIngress')return send({items:[...lk.rooms].filter(([name])=>!room||name===room).map(([name,i])=>info(name,i))});
 if(call==='Ingress/CreateIngress'){const i={id:`IN_fake_${lk.rooms.size+1}`,key:`FAKE-STREAM-KEY-for-tests-only-${lk.rooms.size+1}`,publishing:false};lk.rooms.set(room,i);return send(info(room,i));}
 if(call==='RoomService/ListRooms')return send({rooms:[]});
 // #522: the room is closed half a minute after a broadcast stops.
 if(call==='RoomService/DeleteRoom'){if(room==='chat-rockwell')lk.people.clear();return send({});}
 if(call==='RoomService/GetParticipant'){const found=room==='chat-rockwell'?lk.people.get(body.identity):null;
  return found?send({...person([body.identity,found]),joined_at_ms:String(found.joinedAt)}):send({code:'not_found',msg:'participant does not exist'},404);}
 if(call==='RoomService/ListParticipants')return room==='chat-rockwell'&&live?send({participants:[...lk.people].map(person)}):send({code:'not_found',msg:'requested room does not exist'},404);
 if(call==='RoomService/UpdateParticipant'){const found=room==='chat-rockwell'?lk.people.get(body.identity):null;
  if(!found)return send({code:'not_found',msg:'participant does not exist'},404);
  // As LiveKit does: an attribute set to "" is removed.
  for(const [key,value] of Object.entries(body.attributes??{})){if(value)found.attributes[key]=value;else delete found.attributes[key];}
  return send(person([body.identity,found]));}
 return send({code:'unimplemented',msg:call},501);
});
await new Promise(r=>stub.listen(54633,'127.0.0.1',r));
const WEBHOOK_KEY='APIsyntheticNeverReal',WEBHOOK_SECRET='synthetic-livekit-secret-never-a-production-secret';
let webhookNumber=0;
const webhook=async(event,room)=>{const body=JSON.stringify({event,id:`EV_rockwell_${++webhookNumber}`,room:{name:`chat-${room}`}}),signer=new AccessToken(WEBHOOK_KEY,WEBHOOK_SECRET);
 signer.sha256=createHash('sha256').update(body).digest('base64');
 const r=await fetch(base+'/api/chat/stage/livekit-webhook',{method:'POST',headers:{'content-type':'application/webhook+json',authorization:await signer.toJwt()},body});assert.equal(r.status,200,`webhook ${event}`);};
const starts=async room=>{const i=lk.rooms.get(`chat-${room}`);assert(i,`${room} has its key`);Object.assign(i,{publishing:true,startedAt:Date.now()-1500,endedAt:0});await webhook('ingress_started',room);};
const stops=async room=>{Object.assign(lk.rooms.get(`chat-${room}`),{publishing:false,endedAt:Date.now()});await webhook('ingress_ended',room);};
const raisedIn=()=>[...lk.people].filter(([,p])=>p.attributes.hand).map(([identity])=>identity).sort();

// The page's stand-in for the LiveKit connection (see components/chat/stage/stageFeed.ts).
const fakeFeed=stubUrl=>{
 window.__stageFeed={identities:[]};
 window.__chatStageFeedForTests=async({token,video,events})=>{
  const claims=JSON.parse(atob(token.split('.')[1].replace(/-/g,'+').replace(/_/g,'/'))),identity=claims.sub;
  window.__stageFeed.identities.push(identity);
  const tell=path=>fetch(`${stubUrl}/test/${path}?identity=${encodeURIComponent(identity)}&name=${encodeURIComponent(claims.name??'')}&tab=${encodeURIComponent(claims.attributes?.tab??'')}`,{keepalive:true}).catch(()=>{});
  await tell('join');
  const canvas=document.createElement('canvas');canvas.width=1280;canvas.height=720;const ctx=canvas.getContext('2d');let tick=0;
  const draw=()=>{tick++;const g=ctx.createLinearGradient(0,0,1280,720);g.addColorStop(0,'#16324f');g.addColorStop(1,'#3b1f4a');ctx.fillStyle=g;ctx.fillRect(0,0,1280,720);
   ctx.fillStyle='rgba(255,255,255,.14)';ctx.fillRect((tick*9)%1280,0,90,720);ctx.fillStyle='#fff';ctx.textAlign='center';ctx.font='700 64px sans-serif';ctx.fillText('TEST VIDEO',640,340);
   ctx.font='400 30px sans-serif';ctx.fillText('A drawn picture standing in for the webinar',640,400);};
  draw();const drawing=setInterval(draw,100),stream=canvas.captureStream(10);
  let on=false,closed=false,told='[]';
  events.connection('connected');events.audioBlocked(false);events.viewers(3);
  const poll=setInterval(async()=>{
   const state=await fetch(stubUrl+'/test/state').then(r=>r.json()).catch(()=>null);if(closed||!state)return;
   if(!state.started){events.hands?.([]);events.video(false);events.connection('ended');clearInterval(poll);return;}
   if(state.publishing&&!on){on=true;video.srcObject=stream;void video.play().catch(()=>{});events.video(true);}
   else if(!state.publishing&&on){on=false;video.srcObject=null;events.video(false);}
   const hands=JSON.stringify(state.hands);if(hands!==told){told=hands;events.hands?.(state.hands);}
  },200);
  return {startAudio:async()=>{},setVolume:()=>{},close:()=>{closed=true;clearInterval(poll);clearInterval(drawing);void tell('leave');}};
 };
};

// --- Fake Ably realtime (as chat-polls-browser.mjs) plus the server's REST publishes. ---
const conns=new Map();let serial=0;const published=[];
const decode=token=>JSON.parse(Buffer.from(token.replace(/^fake\./,''),'base64url').toString());
function deliver(conn,frame){void conn.page.evaluate((id,f)=>window.__ablyFakeDeliver(id,f),conn.id,JSON.stringify(frame)).catch(()=>{});}
function connected(conn){deliver(conn,{action:4,connectionId:`c${conn.key}:${++serial}`,connectionDetails:{clientId:conn.clientId,connectionKey:`k${conn.key}:${serial}`,maxMessageSize:65536,maxFrameSize:524288,maxInboundRate:250,connectionStateTtl:120000,maxIdleInterval:0,serverId:'fake'}});}
function grant(conn,token){const t=decode(token);conn.clientId=t.clientId;conn.capability=JSON.parse(t.capability);}
function frame(page,who,id,kind,data){
 const key=`${who}:${id}`;
 if(kind==='open'){const conn={page,who,id,key,channels:new Set()};grant(conn,new URL(data).searchParams.get('access_token'));conns.set(key,conn);connected(conn);return;}
 const conn=conns.get(key);if(!conn)return;
 if(kind==='close'){conns.delete(key);return;}
 const m=JSON.parse(data),can=op=>conn.capability[m.channel]?.includes(op);
 if(m.action===0)return deliver(conn,{action:0});
 if(m.action===17){grant(conn,m.auth.accessToken);return connected(conn);}
 if(m.action===10){if(!can('subscribe'))return deliver(conn,{action:9,channel:m.channel,error:{code:40160,statusCode:401,message:'Channel denied'}});conn.channels.add(m.channel);return deliver(conn,{action:11,channel:m.channel,flags:(can('publish')?131072:0)|262144});}
 if(m.action===12){conn.channels.delete(m.channel);return deliver(conn,{action:13,channel:m.channel});}
 if(m.action===7)return deliver(conn,{action:8});
 if(m.action===15)return deliver(conn,{action:1,msgSerial:m.msgSerial,count:m.messages.length});
}
async function fakeAbly(page,who){
 await page.exposeFunction('__ablyFake',(id,kind,data)=>frame(page,who,id,kind,data));
 await page.evaluateOnNewDocument(()=>{
  const Real=window.WebSocket,open=new Map();let n=0;
  window.__ablyFakeDeliver=(id,f)=>open.get(id)?.onmessage?.({data:f});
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
const hub=http.createServer((req,res)=>{const chunks=[];req.on('data',c=>chunks.push(c));req.on('end',()=>{
 const match=req.url.match(/^\/channels\/([^/]+)\/messages/);
 if(req.method!=='POST'||!match){res.writeHead(404);return res.end();}
 const channel=decodeURIComponent(match[1]),raw=Buffer.concat(chunks);
 const body=String(req.headers['content-type']).includes('msgpack')?msgpack.decode(raw):JSON.parse(raw.toString());
 const messages=(Array.isArray(body)?body:[body]).map(x=>({...x,data:typeof x.data==='string'||Buffer.isBuffer(x.data)?String(x.data):JSON.stringify(x.data),encoding:typeof x.data==='string'||Buffer.isBuffer(x.data)?x.encoding:'json',id:`s${++serial}:0`,timestamp:Date.now()}));
 const at=Date.now();
 for(const x of messages)published.push({channel,at,name:x.name,data:JSON.parse(x.data)});
 res.writeHead(201,{'content-type':'application/json'});res.end('{}');
 for(const conn of conns.values())if(conn.channels.has(channel))deliver(conn,{action:15,channel,id:`p${serial}`,connectionId:'server',timestamp:at,messages});
});});
await new Promise(r=>hub.listen(54841,'127.0.0.1',r));
const channelOf=room=>`private:chat:room:${room}`;
const attached=(who,room)=>until(()=>[...conns.values()].some(c=>c.who===who&&c.channels.has(channelOf(room))),`${who} joined ${room}'s Ably channel`);

await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email in ('bob@example.test','mallory@example.test')");
// Neutral chat names for the pictures.
await sql(`update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Rockwell Host'),('bob@example.test','Sample Member'),('mallory@example.test','Second Member')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`);
const members=Object.fromEntries((await sql('select user_id,id from longboard_chat_members where user_id=any($1::uuid[])',[[ALICE,BOB,MALLORY]])).map(r=>[r.user_id,r.id]));
// The fixture's Mallory is outside the Boardroom (cohort 3): no LB chat, so no Rockwell rooms. In the Boardroom she has them.
assert.deepEqual((await sql(`select chat_account_has_room($1,'main') lb,chat_account_has_room($1,'rockwell') r,chat_account_has_room($1,'rockwell-announcements') a,chat_account_has_room($1,'webinars') w`,[MALLORY]))[0],{lb:false,r:false,a:false,w:true},'a Longboard profile outside the Boardroom has Webinars and not the Rockwell rooms');
await sql(`update user_tags set tag='boardroom-cohort-2' where user_id=$1`,[MALLORY]);
assert.deepEqual((await sql(`select chat_account_has_room($1,'main') lb,chat_account_has_room($1,'rockwell') r,chat_account_has_room($1,'rockwell-announcements') a`,[MALLORY]))[0],{lb:true,r:true,a:true},'with the LB chat she has both');
// Someone without the rooms: a ShortScout member of another paid tier, with a chat name.
const OTHER='00000000-0000-4000-8000-000000000541';
await sql('insert into chat_accounts(id) values($1)',[OTHER]);
await sql(`insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$1,'annual')`,[OTHER]);
await sql(`select longboard_chat_link_member($1,'Other Tier',null)`,[OTHER]);
assert.deepEqual((await sql(`select chat_account_has_room($1,'rockwell') r,chat_account_has_room($1,'rockwell-announcements') a,chat_account_has_room($1,'webinars') w`,[OTHER]))[0],{r:false,a:false,w:true},'another paid tier has Webinars and not the Rockwell rooms');
const HOST_POST='Welcome to the Rockwell Team room! Tuesday\'s webinar starts at 10 AM Central. Say hello below.';
const hostPost=(await sql(`select send_chat_room_message($1,'rockwell',$2,null,'{}'::uuid[],$3) r`,[ALICE,HOST_POST,'00000000-0000-4000-8000-000000541001']))[0].r;
assert.equal(hostPost.status,'sent',JSON.stringify(hostPost));
const hostPostId=hostPost.message.id;
const rowsOf=room=>sql(`select id,member_id,bot_slug,body,reply_to_id,deleted_at from longboard_chat_messages where room_slug=$1 and not removed order by created_at,unread_seq`,[room]);
const LIVE_RE=/Rockwell Webinar is live now/,ENDED_TEXT='The live video in Rockwell Webinar has ended. The recording will follow.';
const SY='https://streamyard.com/ecvw755fxizy';
const R='rockwell',A='rockwell-announcements';
// Every notice of a Rockwell broadcast, wherever it is.
const notices=()=>sql(`select room_slug,id,body from longboard_chat_messages where bot_slug='longboard' and (body like '%Rockwell Webinar%') order by room_slug`);

const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
const COMPOSER='textarea[aria-label="Message Rockwell Webinar"]';
const DESKTOP={width:1440,height:900},PHONE={width:390,height:844,isMobile:true,hasTouch:true};
const seen=(page,selector)=>page.evaluate(s=>[...document.querySelectorAll(s)].some(e=>e.checkVisibility({visibilityProperty:true})),selector);
const shown=(page,selector)=>page.evaluateHandle(s=>[...document.querySelectorAll(s)].find(e=>e.checkVisibility({visibilityProperty:true}))??null,selector);
const ready=page=>page.waitForFunction(()=>{const b=[...document.querySelectorAll('button[aria-label="Chat settings"]')].find(e=>e.checkVisibility());return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000*scale});
const footer=page=>page.evaluate(()=>{const strong=[...document.querySelectorAll('strong')].find(e=>e.checkVisibility()&&e.textContent==='Read-only');return strong?.parentElement?.innerText.replace(/\s+/g,' ')??null;});
const rowWith=(page,text)=>page.evaluate(text=>{const a=[...document.querySelectorAll('article[id^="chat-message-"]')].find(e=>e.checkVisibility()&&e.innerText.includes(text));
 if(!a)return null;return {actions:[...a.querySelectorAll('details button')].some(b=>/^(Edit|Delete)$/.test(b.textContent.trim())),players:[...a.querySelectorAll('[data-recording-video]')].map(c=>c.dataset.recordingVideo)};},text);
const waitRow=(page,text)=>page.waitForFunction(text=>[...document.querySelectorAll('article[id^="chat-message-"]:not([data-pending])')].some(a=>a.checkVisibility()&&a.innerText.includes(text)),{timeout:30000*scale},text);
const sideways=page=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
// The pictures leave out the Next.js dev-mode badge (not part of the app).
const shot=async(page,name)=>{if(!shots)return;await sleep(600);await page.evaluate(()=>document.querySelectorAll('nextjs-portal').forEach(e=>e.remove()));await page.screenshot({path:`${shots}/${name}.png`});};
const api=(page,path,payload)=>page.evaluate(async(p,b)=>{const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});const body=await r.json().catch(()=>null);return [r.status,body?.error??'ok'];},path,payload);
// The send rate limit is 1.5 seconds between one member's posts: every send here waits it out first.
const sendApi=async(page,room,body)=>{await sleep(1700);return api(page,'/api/chat',{room,action:'send',clientId:crypto.randomUUID(),...body});};
const change=(page,room,body)=>api(page,'/api/chat/message',{room,...body});
const react=(page,room,messageId,active=true)=>api(page,'/api/chat',{room,action:'react',messageId,active});
const typeAndSend=async(page,selector,text,tap=false)=>{const field=await shown(page,selector);assert(field.asElement(),`nothing on screen for ${selector}`);
 for(let i=0;;i++){await (tap?field.asElement().tap():field.asElement().click());await sleep(150);if(await field.asElement().evaluate(e=>document.activeElement===e))break;assert(i<20,'the composer never took the focus');}
 await page.keyboard.type(text);await page.keyboard.press('Enter');};
const mark=page=>page.evaluate(()=>{window.__notReloaded=true;});
const unreloaded=page=>page.evaluate(()=>window.__notReloaded===true);
const newPage=async(who,viewport=DESKTOP)=>{const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 page.on('dialog',d=>{errors.push(`a browser dialog opened: ${d.message()}`);void d.dismiss().catch(()=>{});});
 await fakeAbly(page,who);
 await page.setViewport(viewport);await page.evaluateOnNewDocument(fakeFeed,STUB);return {who,context,page,errors};};
const noticeRow=(page,re)=>page.evaluate(source=>{const a=[...document.querySelectorAll('article[id^="chat-message-"]')].find(e=>e.checkVisibility()&&new RegExp(source).test(e.innerText));
 if(!a)return null;const link=a.querySelector('[data-stage-notice-watch]');return {text:a.innerText.replace(/\s+/g,' '),href:link?.getAttribute('href')??null,label:link?.textContent??null,players:[...a.querySelectorAll('[data-recording-video]')].map(c=>c.dataset.recordingVideo)};},re.source);
const waitNotice=(page,re,ms=60000)=>page.waitForFunction(source=>[...document.querySelectorAll('article[id^="chat-message-"]')].some(e=>e.checkVisibility()&&new RegExp(source).test(e.innerText)),{timeout:ms*scale},re.source);
const openRoom=async(person,room,wait)=>{const page=person.page;
 if(!page.url().startsWith(base))await signIn(page,base,`${person.who.split('-')[0]}@example.test`);
 await page.goto(`${base}/chat?room=${room}`,{waitUntil:'domcontentloaded'});
 await ready(page);await attached(person.who,room);if(wait)await wait(page);await mark(page);};
// The sidebar as a list: each heading (its fold name) and each room row under it, top to bottom.
const sidebar=page=>page.evaluate(()=>{const nav=[...document.querySelectorAll('#chat-room-navigation')].find(e=>e.checkVisibility());if(!nav)return null;
 return [...nav.querySelectorAll('[data-sidebar-fold],a[href*="room="]')].filter(e=>e.checkVisibility()).map(e=>e.matches('[data-sidebar-fold]')
  ?{heading:e.getAttribute('data-sidebar-fold'),text:(e.querySelector('[class*="name"]')?.textContent??'').trim(),expanded:e.getAttribute('aria-expanded')}
  :{room:new URL(e.href).searchParams.get('room'),text:(e.querySelector('[data-initials]')?.nextElementSibling?.firstChild?.textContent??'').trim(),locked:e.dataset.locked??null});});
// What the Rockwell Team part of a sidebar list reads, and what stands right above its heading.
const teamOf=list=>{const at=list.findIndex(x=>x.heading==='rockwell');if(at<0)return null;const rows=[];for(let i=at+1;i<list.length&&!list[i].heading;i++)rows.push([list[i].room,list[i].text,list[i].locked]);
 const above=list.slice(0,at).reverse().find(x=>x.heading)?.heading??null,below=list.slice(at+1).find(x=>x.heading)?.heading??null;return {heading:list[at].text,expanded:list[at].expanded,rows,above,below};};

try{
 // 1. Signed out: the stage link goes through the chat's sign-in, for this room.
 {const out=await newPage('nobody');
  await out.page.goto(`${base}/chat?room=rockwell&stage=1`,{waitUntil:'domcontentloaded'});
  await out.page.waitForFunction(()=>location.pathname==='/chat/login',{timeout:60000*scale});
  assert.equal(new URL(out.page.url()).searchParams.get('room'),'rockwell','signed out: /chat/login?room=rockwell');
  await out.context.close();}
 const alice=await newPage('alice'),bob=await newPage('bob'),bobSocial=await newPage('bob-social');
 const a=alice.page,b=bob.page,c=bobSocial.page;
 await openRoom(alice,R,page=>waitRow(page,'Say hello below'));
 // The host sets the room up once (its own stream address and key). Nothing is posted for that.
 assert.deepEqual(await api(a,'/api/chat/stage/live',{room:R,action:'open'}),[200,'ok']);
 assert.equal((await api(a,'/api/chat/stage/live',{room:A,action:'open'}))[0]>=400,true,'the announcement room offers no live video');
 assert.equal((await notices()).length,0,'setting the room up announces nothing');
 // Nothing live: the stage link is just the room, with its composer.
 await signIn(b,base,'bob@example.test');
 await b.goto(`${base}/chat?room=rockwell&stage=1`,{waitUntil:'domcontentloaded'});
 await ready(b);await attached('bob',R);await waitRow(b,'Say hello below');await mark(b);
 await b.waitForFunction(s=>[...document.querySelectorAll(s)].some(e=>e.checkVisibility()),{timeout:45000*scale},COMPOSER);
 assert.equal(await b.$('[data-stage-root]'),null,'no stage while nothing is live: the link shows the room');
 assert.equal(await footer(b),null,'the room is not read-only');
 assert.equal(await b.evaluate(()=>[...document.querySelectorAll('h1,h2')].some(e=>e.checkVisibility()&&e.textContent.trim()==='Rockwell Webinar')),true,'the room\'s title is its full name');
 // The sidebar: "Rockwell Team" directly below Announcements, directly above The Options Guy (before Recordings); Webinar, then Announcements.
 const desktopList=await sidebar(b),team=teamOf(desktopList);
 assert(team,'the sidebar has a Rockwell Team heading');
 assert.equal(team.heading,'Rockwell Team');assert.equal(team.expanded,'true');
 assert.deepEqual(team.rows,[[R,'Webinar',null],[A,'Announcements',null]],'Webinar, then Announcements, neither locked');
 assert.deepEqual([team.above,team.below],['announcements','options'],'directly below Announcements, above The Options Guy');
 {const headings=desktopList.filter(x=>x.heading).map(x=>x.heading),ann=headings.indexOf('announcements');
  assert.deepEqual(headings.slice(ann,ann+4),['announcements','rockwell','options','recordings'],'exact group order: Announcements, Rockwell Team, The Options Guy, Recordings');}
 // The rooms are nowhere else in the list (not under Rooms, not under Announcements).
 {const list=await sidebar(b),rows=list.filter(x=>x.room===R||x.room===A);assert.equal(rows.length,2,'each room has one row');
  const underAnnouncements=[];for(let i=list.findIndex(x=>x.heading==='announcements')+1;i<list.length&&!list[i].heading;i++)underAnnouncements.push(list[i].room);
  assert.deepEqual(underAnnouncements,['lb-announcements'],'Announcements keeps its own rooms only (Sample Member has LB\'s)');}
 if(shots){await sleep(600);await b.evaluate(()=>document.querySelectorAll('nextjs-portal').forEach(e=>e.remove()));await (await b.$('nav[aria-label="Chat rooms"]')).screenshot({path:`${shots}/rockwell-sidebar.png`});await shot(b,'rockwell-room-desktop');}
 // The heading folds like the others, and the choice is kept on this device.
 const FOLD='#chat-room-navigation [data-sidebar-fold="rockwell"]';
 await (await shown(b,FOLD)).asElement().click();
 await b.waitForFunction(sel=>[...document.querySelectorAll(sel)].find(e=>e.checkVisibility())?.getAttribute('aria-expanded')==='false',{},FOLD);
 assert.deepEqual(teamOf(await sidebar(b)).rows,[],'folded: only the heading');
 await b.reload({waitUntil:'domcontentloaded'});await ready(b);await attached('bob',R);
 await b.waitForFunction(sel=>[...document.querySelectorAll(sel)].some(e=>e.checkVisibility()),{timeout:45000*scale},FOLD);
 assert.equal(teamOf(await sidebar(b)).expanded,'false','still folded after a reload');
 await (await shown(b,FOLD)).asElement().click();
 await b.waitForFunction(sel=>[...document.querySelectorAll(sel)].find(e=>e.checkVisibility())?.getAttribute('aria-expanded')==='true',{},FOLD);
 assert.equal(teamOf(await sidebar(b)).rows.length,2,'and open again');
 await waitRow(b,'Say hello below');await mark(b);
 await openRoom(bobSocial,'social');
 console.log('PASS at rest: signed out goes to /chat/login?room=rockwell; the stage link shows the room; Rockwell Team sits below Announcements with Webinar and Announcements, and folds');

 // 2. The broadcast goes live.
 await starts(R);
 await waitNotice(b,LIVE_RE);
 assert.equal(await unreloaded(b),true,'the member\'s page was not reloaded');
 {const n=await noticeRow(b,LIVE_RE);assert.equal(n.href,'/chat?room=rockwell&stage=1');assert.equal(n.label,'Watch live');assert.match(n.text,/Live Video/);assert.match(n.text,/Rockwell Webinar is live now\. Watch live$/);}
 const FIRST='Good morning from the Rockwell webinar! Audio is clear.';
 await typeAndSend(b,COMPOSER,FIRST);
 await waitRow(b,FIRST);
 const first=(await rowsOf(R)).find(r=>r.body===FIRST);
 assert(first,'the member\'s post is saved');assert.deepEqual([first.member_id,first.bot_slug],[members[BOB],null],'as the member\'s own post');
 await waitRow(a,FIRST);
 assert.equal((await rowWith(b,FIRST)).actions,true,'the member can change their own post');
 assert.deepEqual(await sendApi(b,R,{body:'Looking forward to it. Thanks for hosting!',replyTo:hostPostId}),[200,'ok'],'a member replies in a thread');
 assert.deepEqual(await react(b,R,hostPostId),[200,'ok'],'and reacts');
 assert.deepEqual(await change(b,R,{messageId:first.id,action:'edit',body:FIRST+' (And the slides are sharp.)',expectedBody:FIRST}),[200,'ok'],'and edits their own post');
 assert.deepEqual(await change(b,R,{messageId:hostPostId,action:'delete'}),[403,'message_forbidden'],'never someone else\'s');
 await waitRow(b,'slides are sharp');
 await b.evaluate(()=>document.activeElement?.blur());
 assert(await sideways(b)<=0,'no sideways scroll');
 await shot(b,'rockwell-live-desktop');
 // The stage link now opens the stage: the video, and the room's chat beside it.
 const bobStage=await newPage('bob-stage');const s=bobStage.page;
 await signIn(s,base,'bob@example.test');
 await s.goto(`${base}/chat?room=rockwell&stage=1`);
 await s.waitForSelector('[data-stage-root]',{timeout:60000*scale});
 await s.waitForFunction(()=>document.querySelector('[data-stage-video]')?.dataset.stageVideoState==='live',{timeout:45000*scale});
 await s.waitForSelector('[data-stage-hand]',{timeout:30000*scale});
 await s.waitForFunction(sel=>[...document.querySelectorAll(sel)].some(e=>e.checkVisibility()),{timeout:45000*scale},COMPOSER);
 const STAGE_POST='Posting from beside the video.';
 await sleep(1700);
 await typeAndSend(s,COMPOSER,STAGE_POST);
 await waitRow(s,STAGE_POST);
 await s.waitForFunction(()=>document.querySelector('[data-stage-video-feed]')?.videoWidth>0,{timeout:30000*scale});
 await s.evaluate(()=>document.activeElement?.blur());
 await shot(s,'rockwell-live-stage');
 console.log('PASS live: the notice arrives without a reload; a member posts, replies, reacts, edits; the stage link opens the stage with the chat beside it');

 // A phone: the room with its composer; its room list has the same heading and rows.
 const mallory=await newPage('mallory',PHONE);const m=mallory.page;
 await signIn(m,base,'mallory@example.test');
 await m.goto(`${base}/chat?room=rockwell`,{waitUntil:'domcontentloaded'});
 await m.waitForFunction(sel=>[...document.querySelectorAll(sel)].some(e=>e.checkVisibility({visibilityProperty:true})),{timeout:90000*scale},COMPOSER);
 await waitRow(m,'slides are sharp');
 assert(await sideways(m)<=0,'phone: no sideways scroll');
 await shot(m,'rockwell-live-phone');
 const PHONE_POST='Watching on my phone. Great session!';
 await typeAndSend(m,COMPOSER,PHONE_POST,true);
 await waitRow(m,PHONE_POST);
 assert((await rowsOf(R)).some(r=>r.body===PHONE_POST&&r.member_id===members[MALLORY]),'the phone\'s post is saved');
 // The phone's viewing room: the video, with Raise hand.
 await m.goto(`${base}/chat?room=rockwell&stage=1`);
 const ROOT='[data-stage-root][data-stage-phone]';
 await m.waitForSelector(ROOT,{timeout:60000*scale});
 await m.waitForFunction(r=>document.querySelector(r)?.dataset.stageVideoState==='live',{timeout:45000*scale},ROOT);
 await m.waitForFunction(()=>[...document.querySelectorAll('[data-stage-hand]')].some(e=>e.checkVisibility()),{timeout:30000*scale});
 await m.waitForFunction(()=>document.querySelector('[data-stage-video-feed]')?.videoWidth>0,{timeout:30000*scale});
 assert(await sideways(m)<=0,'phone viewing room: no sideways scroll');
 await shot(m,'rockwell-live-phone-viewing-room');
 await m.goto(`${base}/chat?room=rockwell`,{waitUntil:'domcontentloaded'});
 await m.waitForFunction(sel=>[...document.querySelectorAll(sel)].some(e=>e.checkVisibility({visibilityProperty:true})),{timeout:90000*scale},COMPOSER);
 // The phone's room list (Back, at the top of a room, opens it).
 await m.waitForFunction(()=>[...document.querySelectorAll('button[aria-label="Back to all chats"]')].some(e=>e.checkVisibility({visibilityProperty:true})),{timeout:60000*scale});
 await sleep(500);
 await (await shown(m,'button[aria-label="Back to all chats"]')).asElement().tap();
 await m.waitForFunction(sel=>[...document.querySelectorAll(sel)].some(e=>e.checkVisibility({visibilityProperty:true})),{timeout:90000*scale},FOLD);
 const phoneList=await sidebar(m),phoneTeam=teamOf(phoneList);
 assert.equal(phoneTeam.heading,'Rockwell Team');
 assert.deepEqual(phoneTeam.rows.map(r=>r.slice(0,2)),[[R,'Webinar'],[A,'Announcements']],'a phone\'s room list has the same heading and rows');
 assert.deepEqual([phoneTeam.above,phoneTeam.below],['announcements','options'],'directly below Announcements, above The Options Guy on a phone too');
 {const headings=phoneList.filter(x=>x.heading).map(x=>x.heading),ann=headings.indexOf('announcements');
  assert.deepEqual(headings.slice(ann,ann+4),['announcements','rockwell','options','recordings'],'exact phone group order: Announcements, Rockwell Team, The Options Guy, Recordings');}
 await (await shown(m,FOLD)).asElement().evaluate(e=>e.scrollIntoView({block:'center'}));
 assert(await sideways(m)<=0,'phone room list: no sideways scroll');
 await shot(m,'rockwell-sidebar-phone');
 console.log('PASS a phone: the room has its composer; the room list has Rockwell Team with Webinar and Announcements');

 // 3. The notice is in the two Rockwell rooms and nowhere else.
 let all=await until(async()=>{const rows=await notices();return rows.length===2&&rows;},'one notice in Rockwell Webinar and one copy in Rockwell Announcements');
 assert.deepEqual(all.map(r=>r.room_slug),[R,A]);
 assert(all.every(r=>LIVE_RE.test(r.body)&&r.body.endsWith('/chat?room=rockwell&stage=1')),'each with the link to the webinar');
 const noticeId=all.find(r=>r.room_slug===R).id,copyId=all.find(r=>r.room_slug===A).id;
 await until(async()=>(await sql('select count(*)::int n from chat_room_mentions where message_id=$1 and account_id=$2',[noticeId,BOB]))[0].n===1,'Sample Member has the room notice\'s bell entry');
 await until(async()=>(await sql('select notified_at is not null done from chat_stage_broadcasts where notice_id=$1',[noticeId]))[0].done,'everyone has been told');
 assert.equal((await sql('select count(*)::int n from chat_room_mentions where message_id=$1',[copyId]))[0].n,0,'no bell entry for the copy');
 for(const who of [BOB,MALLORY])assert.equal((await sql('select count(*)::int n from chat_room_mentions where account_id=$1 and message_id=any($2::uuid[])',[who,[noticeId,copyId]]))[0].n,1,'one bell entry in all for a member');
 assert.equal((await sql('select count(*)::int n from chat_room_mentions where account_id=$1 and room_slug=any($2::text[])',[OTHER,[R,A]]))[0].n,0,'someone without the rooms is told nothing');
 // Social, open all this time on a page that was not reloaded: nothing arrived.
 await stays(async()=>(await noticeRow(c,/Rockwell/))===null&&(await notices()).length===2,'no word of Rockwell in Social, and no further notice anywhere',4000);
 assert.equal(await unreloaded(c),true);
 assert.equal((await sql(`select count(*)::int n from longboard_chat_messages where body ilike '%rockwell%' and room_slug<>all($1::text[])`,[[R,A]]))[0].n,0,'no other room holds a word of it');
 // The member's bell names the room in full.
 console.log('PASS the notice: Rockwell Webinar and Rockwell Announcements only; one bell entry per member of the room; nothing for anyone else');

 // 4. A short drop posts nothing again. Then the end reaches both notices.
 await stops(R);await sleep(1500);await starts(R);
 await stays(async()=>(await notices()).length===2&&(await notices()).every(r=>LIVE_RE.test(r.body)),'a short drop: the same notices, still live',5000);
 await stops(R);
 await until(async()=>{const rows=await notices();return rows.length===2&&rows.every(r=>r.body===ENDED_TEXT);},'both notices say the webinar ended',(GRACE_MS+60000));
 await waitNotice(b,/The live video in Rockwell Webinar has ended\. The recording will follow\./,(GRACE_MS+60000));
 assert.equal(await unreloaded(b),true,'Rockwell Webinar was not reloaded');
 assert.equal((await sql('select count(*)::int n from chat_room_mentions where message_id=$1',[noticeId]))[0].n,0,'the bell entries are taken back');
 assert.deepEqual(await sendApi(b,R,{body:'Thank you, that was great!'}),[200,'ok'],'chat stays open after the webinar');
 console.log('PASS a short drop repeats nothing; the end reaches the room\'s notice and its copy, without a reload');

 // 5. Rockwell Announcements: admins post; a trade idea is left alone; a recording gets a player.
 assert.deepEqual(await sendApi(b,A,{body:'My own trade idea'}),[403,ADMINS_ONLY],'a member cannot post in the announcement room');
 const IDEA='Trade idea: ABCD\nLong over 4.20 with a stop at 3.95. First target 4.80, then the daily 200 SMA near 5.30.';
 assert.deepEqual(await sendApi(a,A,{body:IDEA}),[200,'ok'],'an admin posts a trade idea');
 await stays(async()=>(await notices()).every(r=>r.body===ENDED_TEXT),'a trade idea changes no notice',3000);
 const RECORDING=`12/1/26 | ROCKWELL WEBINAR: ${SY}`;
 assert.deepEqual(await sendApi(a,A,{body:RECORDING}),[200,'ok'],'an admin posts the recording');
 const RECORDED=`The live video in Rockwell Webinar has ended. Watch the recording: ${SY}`;
 await until(async()=>{const rows=await notices();return rows.filter(r=>r.body===RECORDED).length===2;},'the Rockwell notice and its copy link the recording');
 await waitNotice(b,/Watch the recording/);
 assert.deepEqual((await noticeRow(b,/Watch the recording/)).players,['streamyard'],'the ended notice in Rockwell Webinar has the player card');
 // An admin has the recording control on the room's own notice.
 await a.waitForSelector('[data-stage-recording-control]',{visible:true,timeout:30000*scale});
 // The announcement room, as a member sees it.
 await openRoom(bob,A,page=>waitRow(page,'ROCKWELL WEBINAR'));
 assert.equal(await seen(b,'textarea[aria-label^="Message "]'),false,'no composer for a member in the announcement room');
 assert.deepEqual((await rowWith(b,'ROCKWELL WEBINAR')).players,['streamyard'],'the recording post has a player card');
 assert.deepEqual((await rowWith(b,'Trade idea: ABCD')).players,[],'the trade idea has none');
 assert.equal(await b.evaluate(()=>[...document.querySelectorAll('h1,h2')].some(e=>e.checkVisibility()&&e.textContent.trim()==='Rockwell Announcements')),true,'the room\'s title is its full name');
 assert.deepEqual(await react(b,A,(await rowsOf(A)).find(r=>r.body===IDEA).id),[200,'ok'],'a member reacts to an announcement');
 // The copy of the notice in this room has the notice's own card ("Watch the recording"), once.
 assert.deepEqual(await b.evaluate(()=>[...document.querySelectorAll('article[id^="chat-message-"]')].filter(e=>e.checkVisibility()&&/Watch the recording/.test(e.innerText)).map(e=>[...e.querySelectorAll('[data-recording-video] button')].map(x=>x.getAttribute('aria-label')))),[['Play StreamYard video: Watch the recording']]);
 // To the newest post for the picture: the trade idea and the recording.
 const toNewest=async page=>{await page.evaluate(()=>{[...document.querySelectorAll('button')].find(e=>e.checkVisibility()&&/new messages?/.test(e.textContent))?.click();});await sleep(700);
  await page.evaluate(()=>{const list=[...document.querySelectorAll('article[id^="chat-message-"]')].filter(e=>e.checkVisibility());list.at(-1)?.scrollIntoView({block:'end'});});};
 await toNewest(b);
 await b.evaluate(()=>document.activeElement?.blur());
 assert(await sideways(b)<=0,'no sideways scroll');
 await shot(b,'rockwell-announcements');
 await m.goto(`${base}/chat?room=${A}`,{waitUntil:'domcontentloaded'});
 await waitRow(m,'ROCKWELL WEBINAR');
 await m.waitForFunction(()=>[...document.querySelectorAll('[data-recording-video="streamyard"]')].some(e=>e.checkVisibility()),{timeout:30000*scale});
 await toNewest(m);
 assert(await sideways(m)<=0,'phone: no sideways scroll in the announcement room');
 await shot(m,'rockwell-announcements-phone');
 console.log('PASS Rockwell Announcements: members read and react; a trade idea is left alone; the recording gets a player and is linked from both notices');

 for(const person of [alice,bob,bobSocial,bobStage,mallory])assert.deepEqual(person.errors,[],`${person.who}: no page errors`);
 console.log('PASS chat-rockwell-rooms');
}finally{await browser.close();stub.close();hub.close();}
