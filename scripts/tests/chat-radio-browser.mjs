// #415 Trader Radio: the actual PublicChat and QuadChat in Chromium, with synthetic, in-memory API
// responses and a made-up clip of silence. Never reaches TraderRadio, a database or production.
//
// Checks: no radio control outside the Gainers room while it is off, and no radio request before
// play is pressed; the Gainers header has the play button; a member the listen route refuses is
// told why and nothing plays; with the relay silent it says "No squawks right now", with it live
// "Listening for the next squawk"; play turns into pause, with a volume slider; pause puts the play
// button back; a fresh squawk is named while it plays ("Playing ABCD") and the radio goes back to
// listening after it; membership is asked once per press of play; in the Quad view the Gainers
// pane carries the control, and with the radio on and no Gainers pane the toolbar shows the
// "Trader Radio playing" marker, whose pause turns it off.
//
// Usage: node scripts/tests/chat-radio-browser.mjs [--shots <dir>]
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import puppeteer from 'puppeteer';
const args=process.argv.slice(2),shots=args.includes('--shots')?args[args.indexOf('--shots')+1]:null;
const root=new URL('../../',import.meta.url).pathname,dir=await mkdtemp(join(tmpdir(),'radio-test-'));
const member={id:'11111111-1111-4111-8111-111111111111',display_name:'Alice',accepts_requests:true};
const roomState={isOpen:true,notice:null,pausedAt:null,updatedAt:new Date().toISOString()};
const rooms=['main','social','shortscout','gainers'];
const messages=Object.fromEntries(rooms.map(room=>[room,[{id:randomUUID(),room_slug:room,member_id:null,guest_id:null,author_label:'Bob',body:`Welcome to ${room}`,created_at:new Date(Date.now()-60000).toISOString(),unread_seq:1}]]));
const activity={mentions:[],dms:[],mentionCount:0,dmCount:0,mentionThrough:0,dmThrough:0,roomCounts:{},roomThrough:{},roomMessageCounts:{},roomMessageThrough:{}};
// One second of silence (8-bit mono WAV): the clip every squawk in this test plays.
const clip=(()=>{const n=8000,b=Buffer.alloc(44+n,128);b.write('RIFF',0);b.writeUInt32LE(36+n,4);b.write('WAVEfmt ',8);b.writeUInt32LE(16,16);b.writeUInt16LE(1,20);b.writeUInt16LE(1,22);b.writeUInt32LE(8000,24);b.writeUInt32LE(8000,28);b.writeUInt16LE(1,32);b.writeUInt16LE(8,34);b.write('data',36);b.writeUInt32LE(n,40);return b;})();
// What the radio routes answer: set by each step. `seen` counts the requests the page made.
const radio={denied:false,live:true,events:[],clipMs:0},seen={listen:0,playout:0,clip:0};
const KEY='/api/chat/radio/playout/synthetic-listening-key';
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import QuadChat from './components/chat/QuadChat';import PublicChat from './components/chat/PublicChat';const single=location.pathname==='/chat';const room=new URLSearchParams(location.search).get('room')||'main';const Shell=single?PublicChat:QuadChat;createRoot(document.getElementById('root')).render(<Shell accountId="test-account" bootstrap={{...${JSON.stringify({accountId:'test-account',member,roomState,messages:[],reactions:[],counts:{},featureChannel:false})},room}} allowedRooms={${JSON.stringify(rooms)}} serverSession={false} room={room} popout={!single} fontVariableClass="" appVersion="test"/>);`,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',jsx:'automatic',outfile:join(dir,'bundle.js'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-platform',setup(b){
 b.onResolve({filter:/^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({loader:'tsx',resolveDir:root,contents:a.path==='next/dynamic'?`import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={<p>Loading…</p>}><C {...props}/></React.Suspense>;}`:a.path==='next/navigation'?`export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;`:a.path.includes('supabase')?`export function createClient(){const channel={on(){return this},subscribe(cb){cb?.('SUBSCRIBED');return this},track:async()=>{},presenceState:()=>({})};return {channel:()=>channel,removeChannel:()=>{},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}`:`import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,...props}){return React.createElement(${a.path==='next/link'?"'a'":"'img'"},props,children);}`}));
}}]});
function read(path){const u=new URL(path,'http://localhost');const room=u.searchParams.get('room')||'main';
 if(u.pathname==='/api/chat/quad-options')return {accountId:'test-account',rooms,conversations:[],gainersTable:false,apps:[],stageVideo:false,dms:true};
 if(u.pathname==='/api/chat/history')return {messages:messages[room]||[],reactions:[],hasMore:false};
 if(u.pathname==='/api/chat/thread-counts')return {counts:{}};
 if(u.pathname==='/api/chat/opening')return {messageId:null,readThrough:0};
 if(u.pathname==='/api/chat/inbox')return u.searchParams.get('conversation')?{messages:[],hasMore:false}:{conversations:[]};
 if(u.pathname==='/api/chat/activity')return activity;
 if(u.pathname==='/api/chat')return roomState;
 if(u.pathname==='/api/chat/app-version')return {version:'test'};
 if(u.pathname==='/api/chat/pins')return {pins:[]};
 return {};
}
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const server=createServer(async(req,res)=>{
 const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 const u=new URL(req.url,'http://localhost');
 if(u.pathname==='/chat'||u.pathname==='/chat/quad'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>');}
 if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('Content-Type',req.url.endsWith('css')?'text/css':'text/javascript');return res.end(await readFile(join(dir,req.url.slice(1))));}
 if(req.url==='/chat-sw.js'){res.setHeader('Content-Type','text/javascript');return res.end('');}
 // The three radio routes: the membership check, the shared playout, and a clip.
 if(u.pathname==='/api/chat/radio/listen'){seen.listen++;return radio.denied?send({error:'room_access_required'},403):send({playout:KEY,refreshInMs:600000});}
 if(u.pathname===KEY){seen.playout++;return send({live:radio.live,generatedAt:new Date().toISOString(),events:radio.events});}
 if(u.pathname.startsWith('/api/chat/radio/audio/')){seen.clip++;await pause(radio.clipMs);res.writeHead(200,{'Content-Type':'audio/wav','Content-Length':clip.length});return res.end(clip);}
 if(u.pathname==='/api/chat/card-layout'&&req.method==='GET')return send({layout:null,saved:false});
 if(req.method!=='POST')return send(read(req.url));
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');
 if(req.url==='/api/chat/updates')return send({results:body.paths.map(path=>({path,status:200,data:read(path)}))});
 if(req.url==='/api/chat/message-reactions')return send({messages:{}});
 return send({});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
 // Sound is allowed without a tap, so the test never depends on Chromium's autoplay rules.
 browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log('pageerror:',e.message);});
 await p.setViewport({width:1440,height:1000});
 const shot=async name=>{if(shots)await p.screenshot({path:join(shots,`${name}.png`)});};
 const control=shape=>`[role="group"][aria-label="Trader Radio"][data-shape="${shape}"]`;
 const on=shape=>p.$eval(control(shape),e=>e.dataset.on);
 const words=(shape,text)=>p.waitForFunction((s,t)=>document.querySelector(`${s} [role="status"]`)?.textContent===t,{timeout:30000},control(shape),text);
 const play=shape=>p.click(`${control(shape)} button[aria-label="Play Trader Radio"]`);
 const stop=shape=>p.click(`${control(shape)} button[aria-label="Pause Trader Radio"]`);

 // ---- Another room, radio off: no control, no request ----
 await p.goto(base+'/chat?room=main');await p.waitForFunction(()=>document.body.textContent.includes('Welcome to main'),{timeout:30000});
 assert.equal(await p.$('[aria-label="Trader Radio"]'),null,'no radio control outside Gainers while it is off');

 // ---- The Gainers room ----
 await p.goto(base+'/chat?room=gainers');await p.waitForFunction(()=>document.body.textContent.includes('Welcome to gainers'),{timeout:30000});
 const header=control('header');await p.waitForSelector(`${header} button[aria-label="Play Trader Radio"]`,{visible:true});
 assert.equal(await on('header'),'false');
 assert.equal(await p.$eval(`${header} button`,b=>b.textContent.trim()),'Trader Radio');
 assert.deepEqual(seen,{listen:0,playout:0,clip:0},'off, the radio asks for nothing');
 await shot('radio-off');

 // A member the listen route refuses: told why, nothing plays.
 radio.denied=true;await play('header');
 await words('header','Trader Radio is for members with the Gainers room.');
 assert.equal(await on('header'),'false');assert.deepEqual(seen,{listen:1,playout:0,clip:0});
 radio.denied=false;

 // The relay is silent: on, with nothing to play.
 radio.live=false;await play('header');
 await words('header','No squawks right now');
 assert.equal(await on('header'),'true');
 await p.waitForSelector(`${header} button[aria-label="Pause Trader Radio"]`,{visible:true});
 assert.ok(await p.$(`${header} input[aria-label="Trader Radio volume"]`),'the volume slider while it plays');
 assert.deepEqual(seen,{listen:2,playout:1,clip:0},'membership asked once, then the shared playout');
 // Pause: the play button is back.
 await stop('header');await p.waitForSelector(`${header} button[aria-label="Play Trader Radio"]`);
 assert.equal(await on('header'),'false');assert.equal(await p.$(`${header} [role="status"]`),null);

 // The relay is live with nothing new: listening.
 radio.live=true;await play('header');
 await words('header','Listening for the next squawk');
 await stop('header');await p.waitForSelector(`${header} button[aria-label="Play Trader Radio"]`);

 // A squawk from a minute ago: named while it plays, then back to listening.
 radio.events=[{at:new Date(Date.now()-60000).toISOString(),type:'alert',line:'ABCD is up 40 percent',symbol:'ABCD',sourceId:'synthetic-1',audioUrl:'/api/chat/radio/audio/synthetic-signature/audio-cache/abcd.wav'}];
 radio.clipMs=1200;await play('header');
 await words('header','Playing ABCD');
 await shot('radio-playing');
 await words('header','Listening for the next squawk');
 assert.equal(seen.clip,1,'the clip is fetched once');assert.equal(seen.listen,4,'membership is asked once per press of play');
 assert.equal(await on('header'),'true');
 await stop('header');await p.waitForSelector(`${header} button[aria-label="Play Trader Radio"]`);

 // ---- Quad: the Gainers pane carries the control; elsewhere, a marker while it plays ----
 radio.events=[];radio.clipMs=0;
 await p.evaluate(()=>localStorage.setItem('rb-chat-quad-v1:test-account',JSON.stringify(['room:main','room:social','room:shortscout','room:gainers'])));
 await p.goto(base+'/chat/quad');await p.waitForSelector('section[aria-label^="Pane 4:"] select');
 const pane=`section[aria-label^="Pane 4:"] ${control('pane')}`;
 await p.waitForSelector(`${pane} button[aria-label="Play Trader Radio"]`,{visible:true});
 assert.equal(await p.$(control('pill')),null,'no toolbar marker while the Gainers pane is on screen');
 assert.equal(await p.$$eval('[aria-label="Trader Radio"]',e=>e.length),1,'one control, on the Gainers pane');
 await p.click(`${pane} button[aria-label="Play Trader Radio"]`);
 await p.waitForSelector(`${pane} button[aria-label="Pause Trader Radio"]`);
 // The Gainers pane goes away while the radio is on: the toolbar says it is playing, with a pause.
 await p.select('section[aria-label^="Pane 4:"] select','dms');
 await p.waitForSelector(`${control('pill')} button[aria-label="Pause Trader Radio"]`,{visible:true});
 assert.equal(await p.$eval(`${control('pill')} [role="status"]`,e=>e.textContent),'Trader Radio playing');
 assert.equal(await p.$(control('pane')),null);
 await shot('radio-quad-marker');
 await stop('pill');await p.waitForSelector(control('pill'),{hidden:true});
 assert.equal(await p.$('[aria-label="Trader Radio"]'),null,'paused, with no Gainers pane: no control at all');
 assert.deepEqual(errors,[]);
 console.log('PASS Trader Radio: no control or request while off outside Gainers; play in the Gainers header; a refused member is told why; silent relay and live relay wording; pause and the volume slider; a squawk named while it plays, then listening; membership asked once per play; the Quad pane control and the toolbar marker with its pause.');
}catch(e){console.error(e);process.exitCode=1;if(shots&&browser){const open=(await browser.pages()).at(-1);await open?.screenshot({path:join(shots,'failure.png')}).catch(()=>{});}}finally{server.closeAllConnections();await browser?.close();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
