// Synthetic chat screens, served only on loopback like chat-multiview-theme-browser.
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import puppeteer from 'puppeteer';

export async function layoutFixture(test) {
const root=decodeURIComponent(new URL('../../',import.meta.url).pathname),dir=await mkdtemp(join(tmpdir(),'juniper-'));
let live=null;
const people=['Maya Chen','Eli Brooks','Jules Rivera','Noah Woods','Priya Shah','Sam Lee'].map((name,i)=>({name,id:`33333333-3333-4333-8333-33333333333${i}`}));
const presence=Object.fromEntries(people.map(({id})=>[id,[{guestId:id}]]));
const member={id:'11111111-1111-4111-8111-111111111111',display_name:'Alice',accepts_requests:true};
const conversations=people.slice(0,2).map(({name,id},i)=>({id:`22222222-2222-4222-8222-22222222222${i}`,otherId:id,otherName:name,status:'accepted',incoming:false,blockedByMe:false,unavailable:false,unread:1,lastBody:'See you in the webinar!',updatedAt:new Date().toISOString()}));
const roomState={isOpen:true,notice:null,pausedAt:null,updatedAt:new Date().toISOString()};
const rooms=['main','social','shortscout','gainers','club','ai-insights','developers','lb-review','runner-watch','lb-announcements','lb-recordings','ss-announcements','ss-recordings','rockwell'];
let gainersTable=true,layoutStatus=200,saved=[{type:'room',source:'gainers'},{type:'room',source:'main'},{type:'dm',source:'22222222-2222-4222-8222-222222222220'},{type:'dm',source:'22222222-2222-4222-8222-222222222221'},{type:'gainers-table',source:''},{type:'room',source:'shortscout'}];
const minutesAgo=m=>new Date(Date.now()-m*60000).toISOString();
const morning=[
 [0,'Morning everyone! Who else is watching $ABCD?',17],
 [1,'I have it on the second screen. Volume just crossed 18 million.',15],
 [2,'The premarket high is $3.50 on my chart.',12],
 [2,'I marked yesterday’s close too.',11.8],
 [3,'Is the webinar in SS this morning?',10],
 [4,'Yes, it just started. The charts are up now.',9],
 [null,'Morning recap · $ABCD leads the gainers at $3.42, up 48.7%.',7],
 [5,'Thanks Priya! Just joined.',5],
 [0,'That last candle got very close to $3.50.',3],
 [1,'I’ll post my chart after the open.',1],
];
const messages=Object.fromEntries(rooms.map(room=>[room,morning.map(([who,body,minutes],i)=>({
 id:randomUUID(),room_slug:room,member_id:people[who]?.id??null,guest_id:null,
 author_label:people[who]?.name??'Buddy',...(who===null?{bot_slug:'buddy',memberships:['bot']}:{}),
 body:room==='shortscout'&&i===9?'Audio sounds great. Thanks for sharing the charts!':body,
 created_at:minutesAgo(minutes),unread_seq:i+1,
}))]));
const counts=Object.fromEntries(Object.values(messages).map(rows=>[rows[4].id,3]));
const reactions=Object.fromEntries(Object.values(messages).map(rows=>[rows[5].id,[{emoji:'heart',count:2,mine:false,names:['Sam Lee','Noah Woods']}]]));
const dms=Object.fromEntries(conversations.map(c=>[c.id,[
 {id:randomUUID(),seq:1,sender_id:c.otherId,body:`Hello from ${c.otherName}`,created_at:new Date(Date.now()-300000).toISOString()},
 {id:randomUUID(),seq:2,sender_id:member.id,body:'Thanks! I shorted some at 1.08',created_at:new Date(Date.now()-200000).toISOString()},
 {id:randomUUID(),seq:3,sender_id:c.otherId,body:'Nice. I should have made that more clear in the webinar!',created_at:new Date(Date.now()-100000).toISOString()},
]]));
const table={day:'2026-11-08',rows:[
 {sym:'ABCD',lastAlertAt:minutesAgo(3),alerts:2,country:'United States',countryChecked:true,cashUsd:12500000,cashMonthsLeft:8,cashFlowPositive:false,cashChecked:true,instOwnPct:4.2,instOwnChecked:true,notFound:false,quote:{price:3.42,changePct:48.7,volume:18250000}},
 {sym:'WXYZ',lastAlertAt:minutesAgo(11),alerts:1,country:'China',countryChecked:true,cashUsd:null,cashMonthsLeft:null,cashFlowPositive:true,cashChecked:true,instOwnPct:0.8,instOwnChecked:true,notFound:false,quote:{price:1.07,changePct:22.1,volume:6400000}},
 {sym:'QRST',lastAlertAt:minutesAgo(26),alerts:3,country:null,countryChecked:false,cashUsd:null,cashMonthsLeft:null,cashFlowPositive:false,cashChecked:false,instOwnPct:null,instOwnChecked:false,notFound:false,quote:{price:7.9,changePct:16.4,volume:2100000}},
]};
for(const [sym,price,changePct] of [['KITE',12.82,21.3],['ZINC',0.81,18.5],['NOVA',5.7,15.2],['RILL',2.14,13.8],['TIDE',6.13,11.9]]){
 table.rows.push({...table.rows[0],sym,lastAlertAt:minutesAgo(table.rows.length+6),quote:{price,changePct,volume:Math.round(price*800000)}});
}
const writes=[];
const activity={mentions:[],dms:[],mentionCount:0,dmCount:0,mentionThrough:0,dmThrough:0,roomCounts:{},roomThrough:{},roomMessageCounts:{'lb-review':3,main:0},roomMessageThrough:{}};
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import PublicChat from './components/chat/PublicChat';import SixChat from './components/chat/SixChat';import QuadChat from './components/chat/QuadChat';
import ChatTextSizeScope from './components/chat/ChatTextSizeScope';
import {CHAT_ROOMS} from './lib/publicChat';
const dual=location.pathname==='/chat/dual';
const many=new URLSearchParams(location.search).has('many');
const Shell=location.pathname==='/chat/six'?SixChat:dual||location.pathname==='/chat/quad'?QuadChat:PublicChat;
createRoot(document.getElementById('root')).render(<ChatTextSizeScope><Shell dual={dual} initialTheme={localStorage.getItem("longboard-public-chat-theme-v1")} isAdmin={many} studioHost={many} studioMemberRooms={["main"]} accountId="test-account" bootstrap={${JSON.stringify({accountId:'test-account',room:'main',member,roomState,messages:messages.main,reactions:[],counts,featureChannel:false})}} allowedRooms={many?CHAT_ROOMS.filter(r=>r.slug!=="webinars").map(r=>r.slug):${JSON.stringify(rooms)}} serverSession={false} room="main" popout={false} stageVideo fontVariableClass="" appVersion="test"/></ChatTextSizeScope>);`,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',jsx:'automatic',outfile:join(dir,'bundle.js'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-platform',setup(b){
 b.onResolve({filter:/^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({loader:'tsx',resolveDir:root,contents:a.path==='next/dynamic'?`import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={null}><C {...props}/></React.Suspense>;}`:a.path==='next/navigation'?`export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;`:a.path.includes('supabase')?`export function createClient(){return {channel(){let sync;return {on(type,filter,fn){if(type==='presence'&&filter.event==='sync')sync=fn;return this},subscribe(cb){cb?.('SUBSCRIBED');queueMicrotask(()=>sync?.());return this},track:async()=>{},presenceState:()=>(${JSON.stringify(presence)})}},removeChannel:async()=>{},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}`:`import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,...props}){return React.createElement(${a.path==='next/link'?"'a'":"'img'"},props,children);}`}));
}}]});
function read(path,multi=false){const u=new URL(path,'http://localhost');const room=u.searchParams.get('room')||'main';

 if(u.pathname==='/api/chat/stage/status'){
 const status=slug=>slug===live?'live':'off';
 const batch=u.searchParams.get('rooms');
 return batch?{video:true,states:Object.fromEntries(batch.split(',').map(r=>[r,status(r)]))}:{video:true,state:status(room)};
 }
 if(u.pathname==='/api/chat/quad-options')return {accountId:'test-account',rooms,conversations,gainersTable};
 if(u.pathname==='/api/chat/history')return {messages:messages[room]||[],reactions:[],hasMore:false};
 if(u.pathname==='/api/chat/thread-counts')return {counts};
 if(u.pathname==='/api/chat/opening'){
 const rows=messages[room]||[];
 return {combined:true,messageId:multi?rows.at(-1)?.id:null,readThrough:rows.length,replies:counts,page:{messages:rows,reactions:[],hasMore:false,hasNewer:false}};
 }
 if(u.pathname==='/api/chat/inbox'){const id=u.searchParams.get('conversation');return id?{messages:dms[id]||[],hasMore:false}:{conversations};}
 if(u.pathname==='/api/chat/activity')return activity;
 if(u.pathname==='/api/chat')return roomState;
 if(u.pathname==='/api/chat/app-version')return {version:'test'};
 if(u.pathname==='/api/chat/pins')return {pins:[]};
 if(u.pathname==='/api/chat/gainers/table')return table;
 return {};
}
// The server's check, as the real route does it for this member (unit-tested in chatCardLayoutRoute.test.ts).
const allowed=c=>c===null||(c.type==='room'&&rooms.includes(c.source))||(c.type==='dm'&&conversations.some(d=>d.id===c.source))||(c.type==='gainers-table'&&c.source===''&&gainersTable);

const server=createServer(async(req,res)=>{
 const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 if(/^\/chat(?:\?|$|\/(?:six|dual|quad))/.test(req.url)){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>');}
 if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('Content-Type',req.url.endsWith('css')?'text/css':'text/javascript');return res.end(await readFile(join(dir,req.url.slice(1))));}
 if(['/fonts/inter/Inter-var-latin.woff2','/fonts/figtree/Figtree-var-latin.woff2','/fonts/roboto/Roboto-var-latin.woff2','/fonts/roboto/RobotoMono-var-latin.woff2'].includes(req.url)){res.setHeader('Content-Type','font/woff2');return res.end(await readFile(join(root,'public',req.url)));}
 if(req.url==='/chat-sw.js'){res.setHeader('Content-Type','text/javascript');return res.end('');}
 if(req.url.startsWith('/api/chat/card-layout')){
  if(layoutStatus!==200)return send({error:'layout_unavailable'},layoutStatus);
  if(req.method==='GET')return send({layout:saved?saved.map(c=>allowed(c)?c:null):null,saved:!!saved});
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');writes.push({path:'/api/chat/card-layout',body});
  saved=body.layout.map(c=>allowed(c)?c:null);return send({layout:saved,saved:true});
 }
 if(req.method!=='POST')return send(read(req.url,/\/chat\/(dual|quad|six)/.test(req.headers.referer||'')));
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');
 if(req.url==='/api/chat/updates')return send({results:body.paths.map(path=>({path,status:200,data:read(path)}))});
 if(req.url==='/api/chat/message-reactions')return send({messages:reactions});
 writes.push({path:req.url,body});
 if(req.url==='/api/chat'&&body.body){const message={id:randomUUID(),room_slug:body.room,member_id:member.id,guest_id:member.id,author_label:'Alice',body:body.body,created_at:new Date().toISOString(),client_id:body.clientId};messages[body.room].push(message);return send({message});}
 return send({});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
let browser;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try {
 browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
 const errors=[];
 const open=async(width,theme='juniper')=>{
 const page=await browser.newPage();
 page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width,height:width===390?844:width===1200?700:1000,isMobile:width===390,hasTouch:width===390});
 await page.evaluateOnNewDocument(t=>localStorage.setItem('longboard-public-chat-theme-v1',t),theme);
 return page;
 };
 const visible=async(p,selector)=>p.waitForSelector(selector,{visible:true});
 await test({open, base, visible, errors, rooms, pause, setLive(value){live=value;}, resetCards(){saved=rooms.slice(0,6).map(source=>({type:"room", source}));}});
}finally{
 await browser?.close();
 server.close();
 await rm(dir,{recursive:true,force:true});
}
}
