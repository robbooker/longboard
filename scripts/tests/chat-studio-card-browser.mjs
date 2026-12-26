// A Six view "Live video" card during a Studio broadcast (the in-app Studio, not StreamYard), for a MEMBER.
// The actual React components (SixChat, LiveVideoCard, StudioCardVideo, StudioStagePicture) with
// synthetic, in-memory API responses, as chat-video-card does. No real LiveKit is reached: the card's
// connection is a stand-in (StudioCardVideo.tsx lets a test supply one outside a production build)
// that hands the card a drawn test picture as the host's screen and camera tracks. The stand-in
// server applies the same rule as the real routes (unit-tested in chatStageRoutes): a room is
// reported as Studio-live, and given a watch token, only when the Studio is open to members there
// and the member can read the room. Never connects to production services.
//
// Alice is a member (not an admin). She can read LB, SS and Gainers. The Studio is open to members
// in LB and not in SS.
//  - not live: both video cards say so, with no token and no connection;
//  - the Studio goes live in LB and in SS: LB's card plays the Studio picture by itself (a playing
//    <video>, LIVE label, the room's name), with one watch token (role watch, seat 2) and one
//    connection; SS's card stays on "isn't live right now" and asks for no token; LB's chat card
//    gets the LIVE Watch button;
//  - sound is off until "Tap for sound"; mute and unmute work; "Open full view" links to the watch page;
//  - the picture is 16:9, inside the card, for screen + corner camera, side by side and camera only;
//  - a dropped connection reconnects by itself with a fresh token, keeping the sound choice;
//  - the Studio stops: the card finds out itself (no signal needed), goes back to "isn't live right
//    now" and closes its connection; it plays again when the Studio returns;
//  - removing the card closes the connection;
//  - on a phone the card plays, fits without sideways scroll, and a card left hidden behind another
//    lets go of its connection after the grace and reconnects when shown.
//  - the host turns the camera off (the bug: a black box the size of the camera stayed on the
//    picture). This part runs the card's REAL connection code (studioWatchSessionIn in
//    studioLiveKit.ts) on a stand-in room that holds livekit-client's real participant, publications
//    and tracks, so the library itself says, in its own order, that a track has gone: camera off
//    with a screen share on leaves the screen filling the picture exactly as if the camera had
//    never been on (corner and side by side, unpublished and muted, computer and phone), camera
//    off with no screen share leaves the "waiting" message and no <video>, and the camera turned
//    back on shows again; the same for the screen share turned off beside a camera.
// CHAT_SHOT_DIR saves six-studio-card-camera-off.png, six-studio-card-camera-off-phone.png, six-studio-card.png, six-studio-card-sound.png, six-studio-card-side.png,
// six-studio-card-idle.png and six-studio-card-phone.png.
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import puppeteer from 'puppeteer';
const shots=process.env.CHAT_SHOT_DIR,scale=Number(process.env.CHAT_TIMING_SCALE||1);
const root=new URL('../../',import.meta.url).pathname,dir=await mkdtemp(join(tmpdir(),'studio-card-test-'));
const member={id:'11111111-1111-4111-8111-111111111111',display_name:'Alice',accepts_requests:true};
const roomState={isOpen:true,notice:null,pausedAt:null,updatedAt:new Date().toISOString()};
// What Alice can read, where the Studio is open to members (CHAT_STUDIO_MEMBER_ROOMS on the real server), and where the host is broadcasting.
const rooms=['main','shortscout','gainers'],studioOpen=['main'],studioLive={main:false,shortscout:false};
const messages=Object.fromEntries(rooms.map(room=>[room,[{id:randomUUID(),room_slug:room,member_id:'33333333-3333-4333-8333-333333333330',guest_id:null,author_label:'Bob',body:`Welcome to ${room}`,created_at:new Date(Date.now()-60000).toISOString(),unread_seq:1}]]));
const activity={mentions:[],dms:[],mentionCount:0,dmCount:0,mentionThrough:0,dmThrough:0,roomCounts:{},roomThrough:{},roomMessageCounts:{},roomMessageThrough:{}};
const statusReads=[],tokens=[],stageTokens=[],writes=[];
let saved=null;
// Not an admin: no isAdmin prop.
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import SixChat from './components/chat/SixChat';import {studioWatchSessionIn} from './components/chat/studio/studioLiveKit';import {RemoteParticipant,RoomEvent,ParticipantEvent} from 'livekit-client';import {ParticipantInfo,TrackInfo,TrackType,TrackSource} from '@livekit/protocol';import {studioStateToAttributes} from './lib/studio';window.__studioReal={studioWatchSessionIn,RemoteParticipant,RoomEvent,ParticipantEvent,ParticipantInfo,TrackInfo,TrackType,TrackSource,studioStateToAttributes};createRoot(document.getElementById('root')).render(<SixChat accountId="test-account" bootstrap={${JSON.stringify({accountId:'test-account',room:'main',member,roomState,messages:[],reactions:[],counts:{},featureChannel:false})}} allowedRooms={${JSON.stringify(rooms)}} serverSession={false} room="main" popout fontVariableClass="" appVersion="test"/>);`,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',jsx:'automatic',outfile:join(dir,'bundle.js'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-platform',setup(b){
 b.onResolve({filter:/^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({loader:'tsx',resolveDir:root,contents:a.path==='next/dynamic'?`import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={null}><C {...props}/></React.Suspense>;}`:a.path==='next/navigation'?`export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;`:a.path.includes('supabase')?`export function createClient(){const channel={on(){return this},subscribe(cb){cb?.('SUBSCRIBED');return this},track:async()=>{},presenceState:()=>({})};return {channel:()=>channel,removeChannel:()=>{},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}`:`import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,...props}){return React.createElement(${a.path==='next/link'?"'a'":"'img'"},props,children);}`}));
}}]});
function read(path){const u=new URL(path,'http://localhost');const room=u.searchParams.get('room')||'main';
 if(u.pathname==='/api/chat/quad-options')return {accountId:'test-account',rooms,conversations:[],gainersTable:false,apps:[],stageVideo:true};
 if(u.pathname==='/api/chat/history')return {messages:messages[room]||[],reactions:[],hasMore:false};
 if(u.pathname==='/api/chat/thread-counts')return {counts:{}};
 if(u.pathname==='/api/chat/opening')return {messageId:null,readThrough:0};
 if(u.pathname==='/api/chat/inbox')return {conversations:[]};
 if(u.pathname==='/api/chat/activity')return activity;
 if(u.pathname==='/api/chat')return roomState;
 if(u.pathname==='/api/chat/app-version')return {version:'test'};
 if(u.pathname==='/api/chat/pins')return {pins:[]};
 return {};
}
const allowed=c=>c===null||((c.type==='room'||c.type==='video')&&rooms.includes(c.source));
// The real rule (app/api/chat/stage/status and app/api/chat/studio/token): open to members there, readable, and live.
const studioFor=room=>rooms.includes(room)&&studioOpen.includes(room)&&studioLive[room]===true;
const server=createServer(async(req,res)=>{
 const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 if(/^\/chat\/six/.test(req.url)){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>');}
 if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('Content-Type',req.url.endsWith('css')?'text/css':'text/javascript');return res.end(await readFile(join(dir,req.url.slice(1))));}
 if(req.url==='/chat-sw.js'){res.setHeader('Content-Type','text/javascript');return res.end('');}
 // StreamYard is not broadcasting anywhere in this test: every room rests at "waiting". Studio rooms ride along as `studio`.
 if(req.url.startsWith('/api/chat/stage/status')){const asked=(new URL(req.url,'http://localhost').searchParams.get('rooms')??'').split(',').filter(Boolean);statusReads.push(...asked);
  const live=asked.filter(studioFor);
  return send({states:Object.fromEntries(asked.filter(room=>rooms.includes(room)).map(room=>[room,'waiting'])),video:true,...(live.length?{studio:live}:{})});}
 if(req.url.startsWith('/api/chat/card-layout')){
  if(req.method==='GET')return send({layout:saved?saved.map(c=>allowed(c)?c:null):null,saved:!!saved,widths:null});
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');writes.push({path:'/api/chat/card-layout',body});
  saved=body.layout.map(c=>allowed(c)?c:null);return send({layout:saved,saved:true});
 }
 if(req.method!=='POST')return send(read(req.url));
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');
 if(req.url==='/api/chat/updates')return send({results:body.paths.map(path=>({path,status:200,data:read(path)}))});
 if(req.url==='/api/chat/message-reactions')return send({messages:{}});
 if(req.url==='/api/chat/stage/token'){stageTokens.push(body.room);return send({error:'not_live',state:'waiting'},409);}
 if(req.url==='/api/chat/studio/token'){tokens.push({room:body.room,role:body.role,seat:body.seat});
  if(!rooms.includes(body.room)||!studioOpen.includes(body.room))return send({error:'not_found'},404);
  return studioLive[body.room]?send({url:'ws://127.0.0.1:1/never-reached',token:`fake-watch-token-${tokens.length}`}):send({error:'not_live'},409);}
 writes.push({path:req.url,body});
 return send({});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;

// The page's stand-in for the Studio's LiveKit connection (see studioCardConnect in StudioCardVideo.tsx).
const fakeStudio=()=>{
 window.__chatVideoCardHiddenMsForTests=4000;
 const fake=window.__studioFake={connects:[],open:0,closed:0,audioStarted:0,volume:null,adaptive:null,sessions:[]};
 const picture=(title,w,h,a,b)=>{const canvas=document.createElement('canvas');canvas.width=w;canvas.height=h;const ctx=canvas.getContext('2d');let tick=0;
  const draw=()=>{tick++;const g=ctx.createLinearGradient(0,0,w,h);g.addColorStop(0,a);g.addColorStop(1,b);ctx.fillStyle=g;ctx.fillRect(0,0,w,h);
   ctx.fillStyle='rgba(255,255,255,.14)';ctx.fillRect((tick*9)%w,0,w/14,h);ctx.strokeStyle='#fff';ctx.lineWidth=6;ctx.strokeRect(3,3,w-6,h-6);
   ctx.fillStyle='#fff';ctx.textAlign='center';ctx.font=`700 ${Math.round(h/11)}px sans-serif`;ctx.fillText(title,w/2,h/2);};
  draw();const timer=setInterval(draw,100);const stream=canvas.captureStream(10);
  return {stream,stop:()=>clearInterval(timer),track:{attach:el=>{el.srcObject=stream;void el.play().catch(()=>{});return el;},detach:el=>{el.srcObject=null;return el;}}};};
 // The camera-off part (/chat/six?studio=real): the card's real session code, on a room that is a
 // stand-in only for the network. The host is livekit-client's own RemoteParticipant, told what the
 // host publishes the way the server tells it (participant updates, and a media track per
 // subscription), and its events are passed on as the library's Room passes them on. So a track
 // going away is announced by the library, in the library's order.
 const realStudio=opts=>{
  const {studioWatchSessionIn,RemoteParticipant,RoomEvent,ParticipantEvent,ParticipantInfo,TrackInfo,TrackType,TrackSource,studioStateToAttributes}=window.__studioReal;
  fake.connects.push({url:opts.url,token:opts.token});fake.open++;
  const handlers=new Map();let closed=false,version=0,made=0,layout='screen-corner';
  const room={on(event,fn){handlers.set(event,[...(handlers.get(event)??[]),fn]);return room;},emit(event,...args){for(const fn of handlers.get(event)??[])fn(...args);},
   localParticipant:{identity:'studio-watch-alice',name:'Alice',attributes:{}},remoteParticipants:new Map(),canPlaybackAudio:true,state:'connected',
   connect:async()=>{},startAudio:async()=>{},disconnect:async()=>{if(closed)return;closed=true;fake.open--;fake.closed++;for(const t of published.values())t.stop();}};
  const published=new Map(),startedAt=Date.now();
  const info=()=>new ParticipantInfo({sid:'PA_host',identity:'studio-host',name:'Rob Booker',version:++version,attributes:studioStateToAttributes({live:true,startedAt,layout,name:'Rob Booker'}),
   tracks:[...published.values()].map(t=>new TrackInfo({sid:t.sid,type:TrackType.VIDEO,source:t.source,name:t.name,muted:t.muted,mimeType:'video/vp8'}))});
  const host=RemoteParticipant.fromParticipantInfo({},info());room.remoteParticipants.set('studio-host',host);
  host.on(ParticipantEvent.TrackSubscribed,(track,pub)=>room.emit(RoomEvent.TrackSubscribed,track,pub,host))
   .on(ParticipantEvent.TrackUnpublished,pub=>room.emit(RoomEvent.TrackUnpublished,pub,host))
   .on(ParticipantEvent.TrackUnsubscribed,(track,pub)=>room.emit(RoomEvent.TrackUnsubscribed,track,pub,host))
   .on(ParticipantEvent.TrackMuted,pub=>room.emit(RoomEvent.TrackMuted,pub,host))
   .on(ParticipantEvent.TrackUnmuted,pub=>room.emit(RoomEvent.TrackUnmuted,pub,host))
   .on(ParticipantEvent.AttributesChanged,changed=>room.emit(RoomEvent.ParticipantAttributesChanged,changed,host));
  host.updateInfo(info());
  // The test's own handles on the host: what Rob's Studio page does to the room.
  window.__studioHost={
   // Camera on / Share screen: the track is published, and this viewer is subscribed to it.
   on:name=>{const pic=name==='camera'?picture('TEST CAMERA',640,480,'#4a2a1f','#1f4a3b'):picture('TEST SCREEN SHARE',1280,720,'#16324f','#3b1f4a'),sid=`TR_${name}${++made}`;
    published.set(name,{sid,name,source:name==='camera'?TrackSource.CAMERA:TrackSource.SCREEN_SHARE,muted:false,stop:pic.stop});
    host.updateInfo(info());host.addSubscribedMediaTrack(pic.stream.getVideoTracks()[0],sid,pic.stream);},
   // Camera off / Stop sharing: the Studio unpublishes the track (stopCameraInternal in studioLiveKit.ts).
   off:name=>{const t=published.get(name);published.delete(name);host.updateInfo(info());t.stop();},
   // A camera that is muted and not unpublished (LiveKit's setCameraEnabled(false)).
   mute:(name,muted)=>{published.get(name).muted=muted;host.updateInfo(info());},
   layout:next=>{layout=next;host.updateInfo(info());},
  };
  return studioWatchSessionIn(room,opts);
 };
 window.__chatStudioWatchForTests=async({url,token,micAudioEl,screenAudioEl,initialVolume,adaptiveStream,signal,callbacks})=>{
  if(new URLSearchParams(location.search).get('studio')==='real')return realStudio({url,token,micAudioEl,screenAudioEl,initialVolume,adaptiveStream,signal,callbacks});
  fake.connects.push({url,token});fake.open++;fake.volume=initialVolume;fake.adaptive=adaptiveStream;
  const screen=picture('TEST SCREEN SHARE',1280,720,'#16324f','#3b1f4a'),camera=picture('TEST CAMERA',640,480,'#4a2a1f','#1f4a3b');
  let done=false,layout='screen-corner',live=true;
  const end=()=>{if(done)return;done=true;fake.open--;fake.closed++;screen.stop();camera.stop();};
  signal?.addEventListener('abort',end,{once:true});
  const snap=()=>callbacks.onHostSnapshot({hostPresent:true,broadcast:{live,startedAt:live?Date.now():null,layout,name:live?'Rob Booker':''},cameraTrack:live?camera.track:null,screenTrack:live?screen.track:null});
  callbacks.onConnectionState('connecting');
  await new Promise(r=>setTimeout(r,50));
  if(signal?.aborted){end();throw new Error('closed');}
  // As LiveKit's attach does: an audio element is unmuted when a track is put on it. The card must hold its own mute.
  for(const el of [micAudioEl,screenAudioEl])if(el)el.muted=false;
  callbacks.onConnectionState('connected');callbacks.onAudioPlaybackBlocked(false);snap();
  const session={
   setVolume:v=>{fake.volume=v;},startAudio:async()=>{fake.audioStarted++;},disconnect:async()=>{end();},
   // The test's own handles on the broadcast.
   layout:next=>{layout=next;snap();},
   hostStops:()=>{live=false;snap();},
   drop:reason=>{end();callbacks.onHostSnapshot({hostPresent:false,broadcast:{live:false,startedAt:null,layout:'screen-corner',name:''},cameraTrack:null,screenTrack:null});callbacks.onConnectionState('disconnected');callbacks.onDisconnectedUnexpected(reason);},
  };
  fake.sessions.push(session);
  return session;
 };
};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const T={timeout:30000*scale};
let browser;
try{
 browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log('pageerror:',e.message);});
 await p.evaluateOnNewDocument(fakeStudio);
 const shot=async name=>{if(shots){await sleep(500);await p.screenshot({path:`${shots}/${name}.png`});}};
 const fake=()=>p.evaluate(()=>{const f=window.__studioFake;return {connects:f.connects.length,open:f.open,closed:f.closed,audioStarted:f.audioStarted,volume:f.volume};});
 const signal=room=>p.evaluate(r=>window.dispatchEvent(new CustomEvent('chat-stage-event',{detail:{room:r}})),room);
 const card=i=>`section[data-card="${i}"]`;
 const off=room=>`[data-card-live-video="${room}"] [data-card-live-video-off]`;
 const live='[data-card-live-video="main"][data-card-live-video-source="studio"] [data-studio-card-video="main"][data-studio-card-live]';
 const noSideScroll=async()=>assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false,'no sideways scroll');
 const notLive=async(sel,room,label)=>{await p.waitForSelector(`${sel} ${off(room)}`,{visible:true,...T});
  await p.waitForFunction((s,l)=>document.querySelector(s)?.textContent.includes(`# ${l} isn’t live right now`),T,`${sel} ${off(room)}`,label);
  assert.equal(await p.$(`${sel} video`),null,'no picture');assert.equal(await p.$(`${sel} [data-studio-card-video]`),null,'no Studio player');};
 // The Studio picture is really playing in the card: every <video> has frames and its clock moves.
 const playing=async(sel,count,where)=>{
  await p.waitForSelector(`${sel} ${live}`,{visible:true,...T});
  await p.waitForFunction((s,n)=>{const v=[...document.querySelectorAll(s+' [data-studio-live] video')];return v.length===n&&v.every(e=>e.videoWidth>0&&!e.paused&&e.readyState>=2&&e.currentTime>0);},T,sel,count);
  const before=await p.$$eval(`${sel} [data-studio-live] video`,v=>v.map(e=>e.currentTime));await sleep(700);
  const m=await p.evaluate(s=>{const r=e=>{const b=e.getBoundingClientRect();return {x:b.left,y:b.top,w:b.width,h:b.height,right:b.right,bottom:b.bottom};};
   const box=document.querySelector(s+' [data-card-live-video]'),player=box.querySelector('[data-studio-card-video]'),area=player.querySelector('[data-studio-live]');
   return {body:r(box.parentElement),box:r(box),player:r(player),area:r(area),composition:area.dataset.studioComposition,controls:r(player.lastElementChild),
    videos:[...area.querySelectorAll('video')].map(e=>({...r(e),label:e.getAttribute('aria-label'),at:e.currentTime,muted:e.muted,shown:e.checkVisibility(),picture:[e.videoWidth,e.videoHeight]})),
    name:area.querySelector('[data-studio-name-strip]')?.textContent??null};},sel);
  const at=`${where}: ${JSON.stringify(m)}`,near=(a,b,by=1)=>Math.abs(a-b)<=by;
  m.videos.forEach((v,i)=>assert(v.at>before[i],`the picture is moving: ${at}`));
  assert(m.videos.every(v=>v.muted&&v.shown),`every picture is shown, and silent itself (sound comes from the audio elements): ${at}`);
  assert(near(m.box.w,m.body.w)&&near(m.box.h,m.body.h)&&near(m.player.w,m.box.w)&&near(m.player.h,m.box.h),`the player covers the card's body: ${at}`);
  assert(near(m.area.w,m.area.h*16/9,2),`the picture's box is 16:9: ${at}`);
  assert(m.area.x>=m.box.x-0.5&&m.area.right<=m.box.right+0.5&&m.area.y>=m.box.y-0.5&&m.controls.bottom<=m.box.bottom+0.5,`the picture and its controls are inside the card: ${at}`);
  assert(near(m.controls.y,m.area.bottom)&&near(m.controls.w,m.area.w)&&near(m.controls.x,m.area.x),`the controls sit under the picture, the same width: ${at}`);
  assert(near(m.area.w,m.box.w)||near(m.area.h+m.controls.h,m.box.h),`the picture is as large as fits: ${at}`);
  assert(m.videos.every(v=>v.x>=m.area.x-0.5&&v.right<=m.area.right+0.5&&v.y>=m.area.y-0.5&&v.bottom<=m.area.bottom+0.5),`every picture is inside the 16:9 box: ${at}`);
  // Nothing in the control bar is cut off or pushed out of the card.
  const bar=await p.$$eval(`${sel} [data-studio-card-video] > :last-child > :is(button,a,input)`,list=>list.filter(e=>e.checkVisibility()).map(e=>{const b=e.getBoundingClientRect();return [Math.round(b.left),Math.round(b.right)];}));
  assert(bar.every(([l,r])=>l>=m.controls.x-0.5&&r<=m.controls.right+0.5),`the controls fit in their bar: ${JSON.stringify(bar)} in ${at}`);
  assert(bar.every(([l],i)=>i===0||l>=bar[i-1][1]-0.5),`and do not overlap: ${JSON.stringify(bar)}`);
  return m;};
 const audio=sel=>p.$$eval(`${sel} [data-studio-card-video] audio`,list=>list.map(e=>[e.muted,e.volume]));

 // ---- Six, on a computer: a member's LB chat, LB's live video and SS's live video ----
 saved=[{type:'room',source:'main'},{type:'video',source:'main'},{type:'video',source:'shortscout'},null,null,null];
 await p.setViewport({width:1920,height:1080});await p.goto(base+'/chat/six');await p.waitForSelector(card(6));await p.waitForFunction(()=>!document.body.textContent.includes('Loading your cards'),T);
 // The card picker offers the Live video card whether or not anything is live (this is how the video gets into a card).
 await p.click(`${card(4)} button[aria-label="Choose card 4"]`);await p.waitForSelector(`${card(4)} [data-card-picker]`);
 await p.click(`${card(4)} [data-card-picker] input[value="video"]`);
 assert.deepEqual(await p.$$eval(`${card(4)} [data-card-picker] select option`,o=>o.map(e=>[e.value,e.textContent.trim().replace(/\s+/g,' '),e.disabled])),[['main','LB live video',false],['shortscout','SS live video',false],['gainers','Gainers live video',false]],'the picker offers each readable room\'s live video (card stacks: one already on a card may be on another too)');
 await p.keyboard.press('Escape');await p.waitForSelector(`${card(4)} [data-card-picker]`,{hidden:true});
 await notLive(card(2),'main','LB');await notLive(card(3),'shortscout','SS');
 assert.equal(await p.$(`${card(1)} [data-stage-watch-live]`),null,'no LIVE button on the chat card while nothing is live');
 await sleep(1500);
 assert.deepEqual(tokens,[],'no Studio token while nothing is live');assert.deepEqual(await fake(),{connects:0,open:0,closed:0,audioStarted:0,volume:null},'and no connection');
 await shot('six-studio-card-idle');
 console.log('PASS not live: both video cards say so; no token, no connection');

 // The host goes live from the Studio in both rooms. Members may watch the Studio in LB only.
 studioLive.main=true;studioLive.shortscout=true;await signal('main');await signal('shortscout');
 let m=await playing(card(2),2,'Six card, screen + corner camera');
 assert.equal(m.composition,'screen-corner');assert.deepEqual(m.videos.map(v=>v.label),['Shared screen','Host camera']);assert.deepEqual(m.videos[0].picture,[1280,720]);
 assert(m.videos[1].w<m.videos[0].w/2,'the camera is the small corner picture');assert.equal(m.name,'Rob Booker');
 assert.deepEqual(tokens,[{room:'main',role:'watch',seat:2}],'one watch token, for LB, on the card\'s own seat');
 assert.deepEqual(await fake().then(f=>[f.connects,f.open]),[1,1],'one connection');
 assert.deepEqual(await p.evaluate(()=>window.__studioFake.adaptive),{pixelDensity:1,pauseVideoInBackground:true},'the card asks for a picture sized to the card, paused when not on screen');
 assert.match(await p.$eval(`${card(2)} [data-studio-card-video]`,e=>e.querySelector(':scope > div').innerText.replace(/\s+/g,' ').trim()),/^LIVE # LB$/,'a LIVE label with the room\'s name');
 assert.deepEqual(await p.evaluate(s=>['textarea','[role="log"]','article'].filter(q=>document.querySelector(s+' [data-card-live-video]').querySelector(q)),card(2)),[],'the card holds only the video');
 // The room where the Studio is not open to members: idle, and nothing asked.
 await sleep(1200);
 await notLive(card(3),'shortscout','SS');
 assert(statusReads.filter(r=>r==='shortscout').length>=2,'SS was asked about again when its signal arrived');
 assert.deepEqual(tokens.map(t=>t.room),['main'],'no token is asked for the room where the Studio is not open to members');
 assert.deepEqual(stageTokens,[],'and no StreamYard viewer token either');
 // LB's chat card says the room is live.
 assert.equal(await p.$eval(`${card(1)} [data-stage-watch-live="main"]`,e=>e.getAttribute('href')),'/chat?room=main&stage=1','the chat card gets the LIVE Watch button');
 assert.equal(await p.$(`${card(3)} [data-stage-watch-live]`),null);
 // Sound: off until tapped.
 assert.equal((await fake()).volume,0,'it starts with the sound off');
 assert((await audio(card(2))).every(([muted])=>muted),'both audio elements are held muted, though the connection unmuted them');
 assert.match(await p.$eval(`${card(2)} [data-studio-card-sound]`,e=>e.textContent),/Tap for sound/);
 const link=await p.$eval(`${card(2)} a[data-studio-card-full-view]`,e=>[e.getAttribute('href'),e.target,e.textContent.trim(),e.checkVisibility()]);
 assert.deepEqual(link,['/chat/studio/watch?room=main','_blank','Open full view',true]);
 await noSideScroll();await shot('six-studio-card');
 await p.click(`${card(2)} [data-studio-card-sound]`);
 await p.waitForFunction(()=>window.__studioFake.volume===1&&window.__studioFake.audioStarted===1,T);
 assert.equal(await p.$(`${card(2)} [data-studio-card-sound]`),null,'the prompt goes once sound is on');
 assert.deepEqual(await audio(card(2)),[[false,1],[false,1]],'both audio elements play');
 await p.click(`${card(2)} button[aria-label="Mute"]`);await p.waitForFunction(()=>window.__studioFake.volume===0,T);
 assert((await audio(card(2))).every(([muted])=>muted));assert.equal(await p.$(`${card(2)} [data-studio-card-sound]`),null,'muting by choice does not bring the prompt back');
 await p.click(`${card(2)} button[aria-label="Unmute"]`);await p.waitForFunction(()=>window.__studioFake.volume===1,T);
 assert(await p.$eval(`${card(2)} input[aria-label="Volume"]`,e=>e.checkVisibility()&&!e.disabled),'a volume slider');
 await p.click(`${card(2)} button[aria-label="Full screen"]`);
 await p.waitForFunction(()=>document.fullscreenElement?.matches('[data-studio-live]'),T);
 await p.evaluate(()=>document.exitFullscreen());await p.waitForFunction(()=>!document.fullscreenElement,T);
 await shot('six-studio-card-sound');
 console.log('PASS live: a member\'s LB card plays the Studio picture (one token, one connection, sound after a tap); the SS card, where the Studio is not open to members, stays idle and asks for no token');

 // The host's other layouts fit the card too.
 await p.evaluate(()=>window.__studioFake.sessions.at(-1).layout('side'));
 m=await playing(card(2),2,'Six card, side by side');assert.equal(m.composition,'side');
 assert(m.videos[0].right<=m.videos[1].x+1,'screen and camera are side by side');await shot('six-studio-card-side');
 await p.evaluate(()=>window.__studioFake.sessions.at(-1).layout('camera'));
 m=await playing(card(2),1,'Six card, camera only');assert.equal(m.composition,'camera-only');assert.deepEqual(m.videos.map(v=>v.label),['Host camera']);
 await p.evaluate(()=>window.__studioFake.sessions.at(-1).layout('screen-corner'));await playing(card(2),2,'Six card, back to screen + corner');
 assert.deepEqual(await fake().then(f=>[f.connects,f.open]),[1,1],'a layout change never reconnects');
 console.log('PASS layouts: screen + corner camera, side by side and camera only all fit the card at 16:9');

 // The connection drops (a network blip): the card says so and reconnects by itself with a fresh token.
 await p.evaluate(()=>window.__studioFake.sessions.at(-1).drop('failed'));
 await p.waitForFunction(s=>/Reconnecting/.test(document.querySelector(s+' [data-studio-card-video]')?.textContent??''),T,card(2));
 await playing(card(2),2,'Six card, reconnected');
 assert.deepEqual(await fake().then(f=>[f.connects,f.open,f.closed,f.volume]),[2,1,1,1],'one new connection, the old one gone, the sound choice kept');
 assert.deepEqual(tokens.map(t=>t.room),['main','main'],'with one fresh token');
 assert.equal(await p.$(`${card(2)} [data-studio-card-sound]`),null,'and no new sound prompt');
 console.log('PASS a dropped connection reconnects by itself with a fresh token');

 // The host stops the broadcast. No signal is sent to the page: the card notices and asks for itself.
 const readsBeforeStop=statusReads.length;
 studioLive.main=false;await p.evaluate(()=>window.__studioFake.sessions.at(-1).hostStops());
 await notLive(card(2),'main','LB');
 await p.waitForFunction(()=>window.__studioFake.open===0,T);
 assert.deepEqual(await fake().then(f=>[f.connects,f.open,f.closed]),[2,0,2],'the connection is closed when the Studio stops');
 assert(statusReads.length>readsBeforeStop,'the card asked the status itself');
 await p.waitForSelector(`${card(1)} [data-stage-watch-live]`,{hidden:true,...T});
 await sleep(1500);assert.equal(tokens.length,2,'no token is asked for after it stops');
 // It comes back: the card plays again by itself, still with the member's sound choice.
 studioLive.main=true;await signal('main');await playing(card(2),2,'Six card, Studio back');
 assert.deepEqual(await fake().then(f=>[f.connects,f.open,f.volume]),[3,1,1]);
 console.log('PASS stopped: back to "isn\'t live right now" with the connection closed; playing again when the Studio returns');

 // Removing the card closes its connection.
 await p.click(`${card(2)} button[aria-label="Remove card 2"]`);
 await p.waitForFunction(()=>window.__studioFake.open===0,T);
 assert.equal(await p.$('[data-studio-card-video]'),null);assert.deepEqual(await fake().then(f=>[f.connects,f.open,f.closed]),[3,0,3],'removing the card closes the connection');
 console.log('PASS removing the card closes the connection');

 // ---- Six on a phone: one card at a time ----
 saved=[{type:'room',source:'main'},{type:'video',source:'main'},{type:'video',source:'shortscout'},null,null,null];
 await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await p.goto(base+'/chat/six');
 const tab=i=>`nav[aria-label="Choose visible card"] button:nth-child(${i})`;
 await p.waitForSelector(tab(2),{visible:true,...T});await p.click(tab(2));
 m=await playing(card(2),2,'Six on a phone');assert(m.box.w<=390&&m.area.w>330,`the picture uses the phone's width: ${JSON.stringify(m.area)}`);
 assert.equal((await fake()).volume,0,'a new page starts with the sound off');
 assert.match(await p.$eval(`${card(2)} [data-studio-card-sound]`,e=>e.textContent),/Tap for sound/);
 assert(await p.$eval(`${card(2)} a[data-studio-card-full-view]`,e=>e.checkVisibility()),'Open full view is there on a phone');
 await noSideScroll();await shot('six-studio-card-phone');
 const phoneTokens=tokens.length;
 // The SS card on the phone: idle, nothing asked.
 await p.click(tab(3));await notLive(card(3),'shortscout','SS');
 // LB's video card is now hidden behind it: it lets go of the connection after the grace, and takes it up again when shown.
 await p.waitForFunction(()=>window.__studioFake.open===0,T);
 assert.equal(tokens.length,phoneTokens,'a hidden card asks for no token');
 await p.click(tab(2));await playing(card(2),2,'Six on a phone, shown again');
 assert.deepEqual(await fake().then(f=>[f.connects,f.open]),[2,1],'shown again, it reconnects once');
 assert(tokens.every(t=>t.room==='main'&&t.role==='watch'&&t.seat===2),`every token was a watch token for LB: ${JSON.stringify(tokens)}`);
 console.log('PASS phone: the card plays, fits, lets go of a hidden card\'s connection and reconnects when shown');
 // ---- The host turns the camera off: the card's real connection code, on livekit-client's real participant ----
 // (the report: "what remains for the viewers is a black box the size of the camera")
 const host=(action,...args)=>p.evaluate((a,rest)=>window.__studioHost[a](...rest),action,args);
 // Everything drawn in the picture's box: each element, what it is and where. Two pictures that
 // look the same have the same list; a leftover camera box is an extra entry.
 const drawn=sel=>p.evaluate(s=>{const area=document.querySelector(s+' [data-studio-card-video] [data-studio-composition]'),a=area.getBoundingClientRect();
  return {composition:area.dataset.studioComposition,box:[Math.round(a.width),Math.round(a.height)],
   parts:[...area.querySelectorAll('*')].filter(e=>e.checkVisibility()&&!e.closest('[data-studio-card-sound]')).map(e=>{const b=e.getBoundingClientRect();
    return [e.tagName.toLowerCase(),e.getAttribute('aria-label')??(e.matches('[data-studio-name-strip]')?'name':e.matches('[data-studio-card-placeholder]')?'placeholder':''),Math.round(b.left-a.left),Math.round(b.top-a.top),Math.round(b.width),Math.round(b.height)];})};},sel);
 const composed=(sel,composition,videos)=>p.waitForFunction((s,c,n)=>{const area=document.querySelector(s+' [data-studio-card-video] [data-studio-composition]');return area?.dataset.studioComposition===c&&area.querySelectorAll('video').length===n;},T,sel,composition,videos);
 const cameraOff=async(where,phone)=>{
  const sel=card(2),label=e=>e[1],videosOf=d=>d.parts.filter(e=>e[0]==='video');
  // Live with nothing on yet: the "waiting" message and no <video>. This is what "neither" looks like.
  await p.waitForSelector(`${sel} ${live}`,{visible:true,...T});await composed(sel,'empty',0);
  const neither=await drawn(sel);
  assert.deepEqual(videosOf(neither),[],`${where}: nothing to show yet, no <video>`);
  assert.match(await p.$eval(`${sel} [data-studio-card-placeholder]`,e=>e.textContent),/Waiting for host camera or screen share/);
  // Screen share only, the camera never on: what the picture must go back to when the camera is turned off.
  await host('on','screen');let m=await playing(sel,1,`${where}, screen only`);assert.equal(m.composition,'screen-only');
  const screenOnly=await drawn(sel);
  assert.deepEqual(videosOf(screenOnly).map(label),['Shared screen']);
  assert.deepEqual(videosOf(screenOnly)[0].slice(2),[0,0,...screenOnly.box],`${where}: the screen share fills the picture's box: ${JSON.stringify(screenOnly)}`);
  // Camera on: the corner picture.
  await host('on','camera');m=await playing(sel,2,`${where}, screen + corner camera`);assert.equal(m.composition,'screen-corner');
  assert.deepEqual(m.videos.map(v=>v.label),['Shared screen','Host camera']);
  const corner=await drawn(sel);assert(corner.parts.length>screenOnly.parts.length,'the camera adds its box to the picture');
  // Camera off: no camera box, no camera <video>; the picture is the screen-only picture again.
  await host('off','camera');await composed(sel,'screen-only',1);await playing(sel,1,`${where}, camera turned off`);
  assert.deepEqual(await drawn(sel),screenOnly,`${where}: with the camera turned off the picture is exactly the screen-only picture (no box left where the camera was)`);
  assert.equal(await p.$(`${sel} video[aria-label="Host camera"]`),null,`${where}: no camera <video> is left`);
  await shot(phone?'six-studio-card-camera-off-phone':'six-studio-card-camera-off');
  // Camera on again: it shows again, playing.
  await host('on','camera');m=await playing(sel,2,`${where}, camera on again`);assert.equal(m.composition,'screen-corner');
  assert.deepEqual(await drawn(sel),corner,`${where}: the camera is back where it was`);
  // A camera that is muted and not unpublished is not shown either, and shows again when unmuted.
  await host('mute','camera',true);await composed(sel,'screen-only',1);
  assert.deepEqual(await drawn(sel),screenOnly,`${where}: a muted camera leaves no box either`);
  await host('mute','camera',false);m=await playing(sel,2,`${where}, camera unmuted`);assert.equal(m.composition,'screen-corner');
  // Side by side: the camera's half goes too.
  await host('layout','side');m=await playing(sel,2,`${where}, side by side`);assert.equal(m.composition,'side');
  await host('off','camera');await composed(sel,'screen-only',1);
  assert.deepEqual(await drawn(sel),screenOnly,`${where}: side by side with the camera turned off is the screen-only picture, not a black half`);
  await host('on','camera');m=await playing(sel,2,`${where}, side by side, camera on again`);assert.equal(m.composition,'side');
  await host('layout','screen-corner');await composed(sel,'screen-corner',2);
  // The screen share turned off beside a camera: the camera fills the picture, with no dead screen under it.
  await host('off','screen');await composed(sel,'camera-only',1);m=await playing(sel,1,`${where}, camera only`);
  assert.deepEqual(m.videos.map(v=>v.label),['Host camera']);
  const cameraOnly=await drawn(sel);
  assert.deepEqual(videosOf(cameraOnly)[0].slice(2),[0,0,...cameraOnly.box],`${where}: the camera fills the picture's box`);
  // Camera off with no screen share: the "waiting" state, as before anything was on. No <video>, no box.
  await host('off','camera');await composed(sel,'empty',0);
  assert.deepEqual(await drawn(sel),neither,`${where}: camera off with no screen share is the waiting picture, with no <video>`);
  // And on again from nothing.
  await host('on','camera');await composed(sel,'camera-only',1);await playing(sel,1,`${where}, camera on from nothing`);
  assert.deepEqual(await drawn(sel),cameraOnly);
  assert.deepEqual(await fake().then(f=>[f.connects,f.open]),[1,1],`${where}: none of it reconnects`);
 };
 saved=[{type:'room',source:'main'},{type:'video',source:'main'},null,null,null,null];
 await p.setViewport({width:1920,height:1080});await p.goto(base+'/chat/six?studio=real');
 await cameraOff('Six card',false);
 await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await p.goto(base+'/chat/six?studio=real');
 await p.waitForSelector(tab(2),{visible:true,...T});await p.click(tab(2));
 await cameraOff('Six on a phone',true);await noSideScroll();
 console.log('PASS camera off: no camera box is left (unpublished or muted; corner and side by side; computer and phone), the screen share fills the picture as if the camera had never been on, and the camera shows again when turned back on');
 assert.deepEqual(errors,[]);console.log('chat-studio-card-browser: all checks passed');
}catch(e){console.error(e);process.exitCode=1;}finally{server.closeAllConnections();await browser?.close();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
