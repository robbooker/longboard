// SWITCH-FAST: a room switch asks the server once, not twice, and lands exactly where it did.
//
// The real PublicChat in Chromium with scripted server answers (as chat-unread-opening). Every case
// runs twice on a fresh page: once against a server whose switch for the one-request answer is OFF
// (it answers /api/chat/opening with the landing spot alone, so the page asks for the messages
// around it itself: the two requests of before), and once with it ON. The test requires
//   - the same landing both ways: the landing row's distance from the top of the list, the list's
//     distance from its end, the rows loaded, the "unread starts here" mark and the notice shown;
//   - the same read marker both ways: the furthest message the page tells the server was read
//     (POST /api/chat/activity) in each case, and never past what the member was shown;
//   - one request on the way to the landing where there were two;
//   - a landing that does not wait for the bell or any other read (they answer slowly in one case);
//   - a room with nothing kept showing its messages on that one answer.
// The cases run in parts, each a manifest entry of its own at each width (chat-room-switch-fast-cases.mjs).
// Cases, at 1440 and 390 px wide: first visit with nothing unread; a kept room with nothing unread;
// unread inside the newest page; unread older than the newest page; unread in a reply; a landing
// message deleted meanwhile; a room kept only by the device (after a reload); first visits with
// unread messages inside and older than the newest page; and replies that arrived while away
// (below).
//
// Replies while away: the rows a kept room holds grow when their new reply counts come back, and
// the list is put at its landing spot on the rows as they are then. With two requests the counts
// (asked for as the room is shown) were back before the second request's page. With one, the page
// can come back first, so the one answer carries the counts of its messages and they are drawn with
// it. The case picks a first unread message whose tail fits the screen only while the counts are
// missing: put at its spot on rows without them, the list would count as "at the newest message",
// follow the end, and lose the first unread message as the rows grow.
import {build} from 'esbuild';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import {AWAY,CASES,EARLY,PARTS,STALE,WIDTHS as WIDTH_NAMES} from './chat-room-switch-fast-cases.mjs';
const scale=Number(process.env.CHAT_TIMING_SCALE)||1;
const output=await mkdtemp(join(tmpdir(),'chat-switch-fast-'));
const mocks={
 'next/link':`import React from 'react';export default function Link({children,scroll,...props}){return <a {...props}>{children}</a>}`,
 'next/dynamic':`export default ()=>()=>null`,
 '@/lib/supabase/client':`const channel={on(){return this},subscribe(){return this},presenceState(){return{}},track(){}};const client={channel:()=>channel,removeChannel(){},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};export const createClient=()=>client;`,
};
await build({entryPoints:['scripts/tests/unread-opening/entry.tsx'],outdir:output,bundle:true,jsx:'automatic',format:'iife',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},loader:{'.woff2':'dataurl'},plugins:[{name:'fixture',setup(b){b.onResolve({filter:/^(next\/link|next\/dynamic|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],loader:'tsx',resolveDir:resolve('scripts/tests')}));}}]});
const member='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002';
const id=n=>`30000000-0000-4000-8000-${String(n).padStart(12,'0')}`,sid=n=>`31000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const row=(room,make,author,label,word)=>(_,i)=>({id:make(i+1),unread_seq:i+1,room_slug:room,guest_id:author,member_id:author,author_label:label,reply_to_id:null,bot_slug:null,body:`${word} ${i+1} ${'Content '.repeat(8)}`,created_at:'2026-09-21T12:00:00Z',memberships:[]});
// LB (main): 80 of the member's own messages. SOCIAL: 120 of Bob's; its newest page is the last 80 (41-120).
const roomMessages=Array.from({length:80},row('main',id,member,'Alice','Room'));
const social=Array.from({length:120},row('social',sid,other,'Bob','Social'));
const reply=sid(500); // Bob's reply to SOCIAL message 60; replies are not rows of the room's list
const windowOf=rows=>({messages:rows,reactions:[],hasMore:rows.length>0&&rows[0].unread_seq>1,hasNewer:rows.length>0&&rows.at(-1).unread_seq<120,range:rows.length?`${rows[0].unread_seq},${rows.at(-1).unread_seq}`:null});
// The server's page around a message: up to 40 older, the message, then newer ones up to 80 rows (lib/chatReads/window.ts).
const around=target=>{const at=social.findIndex(m=>m.id===target);const left=social.slice(Math.max(0,at-40),at);return windowOf([...left,social[at],...social.slice(at+1,at+80-left.length)]);};
const server=createServer(async(req,res)=>{const file=req.url==='/entry.js'?'entry.js':req.url==='/entry.css'?'entry.css':null;res.setHeader('Content-Type',file?.endsWith('.js')?'text/javascript':file?'text/css':'text/html');res.end(file?await readFile(join(output,file)):'<html><head><link rel="stylesheet" href="/entry.css"/></head><body><div id="root"></div><script src="/entry.js"></script></body></html>');});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
const browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
const pause=ms=>new Promise(r=>setTimeout(r,ms*scale));
const NOTICE='Could not load your unread conversation.';

/** One page against a server with the one-request switch on or off; returns each case's landing and requests. */
async function run(width,oneRequest,part){
 const page=await browser.newPage();await page.setViewport({width,height:900});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack)});
 // The scripted server's state: where SOCIAL opens, what is deleted, how slowly it answers.
 const s={landing:null,unread:null,parent:null,gone:new Set(),openingDelay:0,aroundDelay:0,batchDelay:0,replies:false,bell:0,activityReads:0,fast:false,drawn:null};
 // How many of SOCIAL's rows are drawn right now (a kept room draws one screen of them for its first frame).
 const drawn=()=>page.evaluate(()=>{const log=[...document.querySelectorAll('[role="log"]')].find(n=>n.querySelector('[id^="chat-message-31000000"]')&&n.getBoundingClientRect().width>0);return log?log.querySelectorAll('[id^="chat-message-31000000"]').length:0;}).catch(()=>-1);
 const readPosts=[]; // what the page told the server was read: {room, through}
 const requests=[]; // every chat read: {path, query, batched}
 const countsOf=(room,all)=>{const ids=all.filter(i=>s.replies&&room==='social'&&i.startsWith('31000000')&&Number(i.slice(-12))>=60&&Number(i.slice(-12))<=120);return {counts:Object.fromEntries(ids.map(i=>[i,1])),threads:Object.fromEntries(ids.map(i=>[i,{last:'2026-09-21T12:30:00Z',people:[{key:other,name:'Bob',member:other}]}]))};};
 const answer=async(url,batched)=>{
  const q=url.searchParams,room=q.get('room');
  if(url.pathname==='/api/chat/opening'||url.pathname==='/api/chat/history')requests.push({path:url.pathname,room,around:q.get('around'),range:q.get('range'),page:q.get('page'),batched});
  if(url.pathname==='/api/chat/opening'){
   if(!batched)await pause(s.openingDelay);
   const spot=room==='social'&&s.landing?{messageId:s.landing,unreadMessageId:s.unread??s.landing,parentId:s.parent,readThrough:s.unread?121:Number(s.landing.slice(-12)),latestThrough:s.unread?121:120}
    :{messageId:null,unreadMessageId:null,parentId:null,readThrough:0,latestThrough:0};
   // Switch off: the landing spot alone, whatever was asked (app/api/chat/opening/route.ts). On: lib/chatRoomSwitch.ts.
   if(!oneRequest||q.get('page')!=='1')return {body:spot};
   if(!spot.messageId)return {body:{...spot,combined:true}};
   if(s.gone.has(spot.messageId))return {body:{...spot,combined:true,pageError:404}};
   if(s.fast)s.drawn=await drawn();
   const page=around(spot.messageId);return {body:{...spot,combined:true,page,replies:countsOf(room,page.messages.map(m=>m.id))}};
  }
  if(url.pathname==='/api/chat/history'){
   if(room!=='social')return {body:{messages:roomMessages,reactions:[]}};
   if(q.get('around'))await pause(s.aroundDelay);
   if(q.get('around')&&s.fast&&!batched)s.drawn=await drawn();
   if(q.get('around'))return s.gone.has(q.get('around'))?{status:404,body:{error:'anchor_not_found'}}:{body:around(q.get('around'))};
   if(q.get('range')){const [first,last]=q.get('range').split(',').map(Number);return {body:windowOf(social.filter(m=>m.unread_seq>=first&&m.unread_seq<=last&&!s.gone.has(m.id)))};}
   return {body:{messages:social.slice(-80).filter(m=>!s.gone.has(m.id)),reactions:[],hasMore:true}};
  }
  // Replies while away: every SOCIAL message from 60 on has one reply, by Bob.
  if(url.pathname==='/api/chat/thread-counts')return {body:countsOf(room,(q.get('ids')??'').split(','))};
  if(url.pathname==='/api/chat')return {body:{isOpen:true}};
  if(url.pathname==='/api/chat/pins')return {body:{pins:[]}};
  if(url.pathname==='/api/chat/favorite')return {body:{favorite:null}};
  if(url.pathname==='/api/chat/message-reactions')return {body:{messages:{}}};
  if(url.pathname==='/api/chat/activity'){s.activityReads++;return {body:{roomCounts:{social:s.bell},roomThrough:{main:0,social:0},roomMessageCounts:{main:0,social:s.bell},roomMessageThrough:{main:80,social:120},dmCount:0,dmThrough:0,mentionCount:0,mentionThrough:0,dms:[],items:[],mentions:[],replies:[],replyCount:0}};}
  return {body:{counts:{},threads:{},reactions:[],conversations:[],messages:[],members:[],items:[]}};
 };
 await page.evaluateOnNewDocument(f=>{window.fixture=f;},{mode:'room',roomMessages});
 await page.setRequestInterception(true);
 page.on('request',async request=>{
  const url=new URL(request.url());if(!url.pathname.startsWith('/api/'))return request.continue();
  const respond=({status=200,body})=>request.respond({status,contentType:'application/json',body:JSON.stringify(body)}).catch(()=>{});
  if(url.pathname==='/api/chat/activity'&&request.method()==='POST'){const body=JSON.parse(request.postData()||'{}');if(body.kind==='room'&&body.roomThrough)readPosts.push({room:body.room,through:body.roomThrough});}
  if(url.pathname==='/api/chat/updates'){
   const paths=JSON.parse(request.postData()).paths;await pause(s.batchDelay);
   const results=[];for(const path of paths){const made=await answer(new URL(path,url.origin),true);results.push({path,status:made.status??200,data:made.body});}
   return respond({body:{results}});
  }
  return respond(await answer(url,false));
 });
 const link=room=>`a[href="/chat?room=${room}"]`;
 const list=()=>page.evaluateHandle(()=>[...document.querySelectorAll('[role="log"]')].find(n=>n.querySelector('[id^="chat-message-31000000"]')&&n.getBoundingClientRect().width>0)??null);
 const landingOf=async n=>{const log=await list();return page.evaluate((log,target,notice)=>{const row=document.getElementById(`chat-message-${target}`);if(!log||!row)return null;const rows=[...log.querySelectorAll('[id^="chat-message-31000000"]')].map(r=>Number(r.id.slice(-12)));const box=row.getBoundingClientRect(),pane=log.getBoundingClientRect();return {top:Math.round(box.top-pane.top),fromBottom:Math.round(log.scrollHeight-log.scrollTop-log.clientHeight),inView:box.bottom>pane.top&&box.top<pane.bottom,unreadStart:row.hasAttribute('data-unread-start'),first:rows[0],last:rows.at(-1),rows:rows.length,positioning:log.hasAttribute('data-positioning'),skeleton:!!log.querySelector('[data-skeleton]'),notice:document.body.textContent.includes(notice)};},log,sid(n),NOTICE);};
 // The landing once it has stopped changing (the scroll owner settles, late reads reconcile).
 const settled=async n=>{let last='',same=0,value=null;for(let i=0;i<60&&same<4;i++){await pause(150);value=await landingOf(n);const now=JSON.stringify(value);same=value&&!value.positioning&&!value.skeleton&&now===last?same+1:0;last=now;}assert.ok(same>=4,`SOCIAL did not settle at message ${n} (${width}px, one request ${oneRequest}): ${last}`);return value;};
 // The bell's counts for SOCIAL, as the page holds them when the room is chosen.
 const bell=async count=>{s.bell=count;const before=s.activityReads;await page.evaluate(()=>window.dispatchEvent(new Event('online')));for(let i=0;i<60&&s.activityReads===before;i++)await pause(50);assert.ok(s.activityReads>before,'the bell was read again');await pause(300);};
 const open=async()=>{await page.goto(`http://127.0.0.1:${port}/`);await page.waitForSelector(`#chat-message-${id(80)}`);/* #663: Community starts folded on this page. */await page.evaluate(()=>document.querySelector('[data-sidebar-fold="community"][aria-expanded="false"]')?.click());await page.waitForSelector(link('social'));await pause(400);};
 const toMain=async()=>{Object.assign(s,{landing:null,unread:null,parent:null,openingDelay:0,aroundDelay:0,batchDelay:0});s.gone.clear();await page.evaluate(sel=>document.querySelector(sel).click(),link('main'));await page.waitForFunction(target=>{const row=document.getElementById(`chat-message-${target}`);return row&&row.getBoundingClientRect().width>0&&!row.closest('[data-positioning]');},{},id(80));await pause(400);};
 const toSocial=async()=>{const mark=requests.length,readMark=readPosts.length,at=Date.now();await page.evaluate(sel=>document.querySelector(sel).click(),link('social'));return {mark,readMark,at};};
 const reads=(mark,readMark=0)=>{const made=requests.slice(mark).filter(r=>r.room==='social');return {readThrough:Math.max(0,...readPosts.slice(readMark).filter(r=>r.room==='social').map(r=>r.through)),opening:made.filter(r=>r.path==='/api/chat/opening').length,around:made.filter(r=>r.path==='/api/chat/history'&&r.around&&!r.batched).length,askedForPage:made.filter(r=>r.path==='/api/chat/opening').every(r=>r.page==='1')};};
 const out={};
 // One case: SOCIAL opens at `landing` (null: nothing unread); `n` is the row the landing is measured on.
 const visit=async(name,n,spot,{count,slowHistory=false,timed=false,fast=false}={})=>{
  Object.assign(s,{landing:null,unread:null,parent:null,...spot,fast,drawn:null,openingDelay:fast?0:150,batchDelay:slowHistory?900:timed?1500:0});
  if(count!==undefined)await bell(count);
  // `fast`: the answer is there before the browser's next frame (a busy device): frames asked for in the next 300 ms run 300 ms late.
  if(fast)await page.evaluate(ms=>{const raf=window.requestAnimationFrame.bind(window),caf=window.cancelAnimationFrame.bind(window),dead=new Set();let n=1e9;window.requestAnimationFrame=cb=>{const id=++n;raf(()=>setTimeout(()=>{if(!dead.has(id))cb(performance.now());},ms));return id;};window.cancelAnimationFrame=id=>{dead.add(id);caf(id);};setTimeout(()=>{window.requestAnimationFrame=raf;},ms);},300*scale);
  const {mark,readMark,at}=await toSocial();
  let showing=null,landedIn=null;
  if(timed){
   // When the list first stands at the landing message, from the click.
   await page.waitForFunction(target=>{const row=document.getElementById(`chat-message-${target}`);const log=row?.closest('[role="log"]');return !!log&&log.getBoundingClientRect().width>0&&!log.hasAttribute('data-positioning')&&row.hasAttribute('data-unread-start')&&Math.abs(row.getBoundingClientRect().top-log.getBoundingClientRect().top)<5;},{polling:20},sid(n));
   landedIn=Date.now()-at;
  }
  if(slowHistory){
   // The landing spot (and, with one request, its page) has answered; the room's own history read has not.
   await pause(550);const log=await list();showing=await page.evaluate(log=>!!log&&!log.hasAttribute('data-positioning')&&!log.querySelector('[data-skeleton]'),log);
  }
  const landing=await settled(n);await pause(timed?2100:900);
  out[name]={landing,reads:reads(mark,readMark),...(slowHistory?{showing}:{}),...(timed?{landedIn}:{}),...(fast?{drawn:s.drawn}:{})};
  s.fast=false;await toMain();
 };
 // A kept room: SOCIAL was just shown at its newest messages on this page (its copy is whole and recent).
 const keep=async()=>{Object.assign(s,{landing:null,unread:null,parent:null,openingDelay:0,batchDelay:0});await bell(0);await toSocial();await settled(120);await toMain();};
 await open();
 if(part==='first'){
 await visit('first visit, nothing unread',120,{},{count:0});
 await visit('kept, nothing unread',120,{},{count:0});
 await visit('kept, unread in the newest page',90,{landing:sid(90)},{count:31});
 }
 if(part==='bell'){
 await keep();
 // The bell has not heard of the unread messages: the room is on screen at its newest message while its landing spot is looked up.
 await visit('kept, unread in the newest page, bell not yet updated',95,{landing:sid(95)},{count:0});
 await keep();
 // The same, the answer coming at once: a kept room with nothing on the bell draws only its last screen of rows for
 // its first frame, and the first unread message is further up than that.
 await visit(EARLY,60,{landing:sid(60)},{count:0,fast:true});
 await keep();
 // Every batched read (the bell, the inbox, this room's own reads) answers slowly; the landing must not wait for any of them.
 await visit('kept, unread in the newest page, slow bell',90,{landing:sid(90)},{count:31,timed:true});
 }
 if(part==='kept'){
 await keep();
 await visit('kept, unread older than the newest page',20,{landing:sid(20)},{count:101});
 await keep();
 await visit('kept, unread in a reply',60,{landing:sid(60),unread:reply,parent:sid(60)},{count:1});
 await keep();
 s.gone.add(sid(100));
 await visit('kept, landing message deleted',120,{landing:sid(100)},{count:21});
 }
 if(part==='away'){
 await keep();
 // Replies while away. First, how far each row's top is from the end of the list without and with
 // the reply counts, to pick the first unread message whose tail fits the screen only without them.
 const tails=async()=>{const log=await list();return page.evaluate(log=>({height:log.clientHeight,after:Object.fromEntries([...log.querySelectorAll('[id^="chat-message-31000000"]')].map(r=>[Number(r.id.slice(-12)),Math.round(log.scrollHeight-(r.getBoundingClientRect().top-log.getBoundingClientRect().top+log.scrollTop))]))}),log);};
 const shown=async replies=>{s.replies=replies;Object.assign(s,{landing:null,unread:null,parent:null,openingDelay:0,batchDelay:0});await bell(0);const {mark,readMark}=await toSocial();await settled(120);await pause(600);const t=await tails();const read=reads(mark,readMark).readThrough;await toMain();return {...t,read};};
 const plain=await shown(false),counted=await shown(true);
 let first=0,room=0;for(let n=61;n<=120;n++){const slack=Math.min(plain.height-plain.after[n],counted.after[n]-plain.height);if(slack>room){room=slack;first=n;}}
 assert.ok(room>=30,`a first unread message whose tail fits the screen only without the reply counts (${width}px): ${room}px to spare at ${first}; screen ${plain.height}, tails ${plain.after[first]} and ${counted.after[first]}`);
 await shown(false);
 // SOCIAL is kept without reply counts; the replies arrive while the member is in LB. The landing
 // spot answers after 100 ms, the counts after 250 ms, the second request (switch off) 250 ms after the first.
 // Twice: the bell knows of the unread messages, and it does not yet (it still says none, so the
 // room is on screen at its newest message while its landing spot is looked up).
 for(const [name,count] of [['kept, replies arrived while away',121-first],['kept, replies arrived while away, bell not yet updated',0]]){
  Object.assign(s,{landing:sid(first),replies:true});await bell(count);
  Object.assign(s,{openingDelay:100,aroundDelay:250,batchDelay:250});
  const {mark,readMark}=await toSocial();const landing=await settled(first);await pause(900);out[name]={landing,reads:reads(mark,readMark),first};
  // Back at its newest message (nothing unread now), the room reports that message read: it stood above it a moment
  // ago and had reported only the first unread one. Its other rows are drawn after its first screen of them, and the
  // list is put back at its end after that; the read must not depend on which the page looks at first. (It also sets
  // what the next case starts from: a marker the page has already sent is not sent again.)
  s.replies=false;await toMain();const back=await shown(false);
  assert.equal(back.read,120,`${name} at ${width}px (one request ${oneRequest}): shown again at its newest message, the room reports it read`);
 }
 }
 if(part==='device'){
 await keep();
 // Only the device's copy: the page is loaded again, and SOCIAL is drawn from what the device kept.
 await open();
 await visit('kept by the device, unread in the newest page',90,{landing:sid(90)},{count:31});
 // Nothing kept at all: the device's copy is cleared and the page loaded again.
 const forget=async()=>{await page.evaluate(async()=>{for(const d of await indexedDB.databases())await new Promise(r=>{const q=indexedDB.deleteDatabase(d.name);q.onsuccess=q.onerror=q.onblocked=()=>r();});});await open();};
 await forget();
 await visit('first visit, unread in the newest page',90,{landing:sid(90)},{count:31,slowHistory:true});
 await forget();
 await visit('first visit, unread older than the newest page',20,{landing:sid(20)},{count:101,slowHistory:true});
 }
 assert.deepEqual(Object.keys(out).sort(),[...PARTS[part]].sort(),`part ${part} makes exactly its cases`);
 assert.deepEqual(errors,[]);await page.close();
 return out;
}

const SLOW=1500*scale; // how slowly the batched reads answer in the slow-bell case
const UNREAD=[...AWAY,'kept, unread in the newest page','kept, unread in the newest page, bell not yet updated',EARLY,'kept, unread in the newest page, slow bell','kept, unread older than the newest page','kept, unread in a reply','kept, landing message deleted','kept by the device, unread in the newest page','first visit, unread in the newest page','first visit, unread older than the newest page'];
// --width=1440 or --width=390 runs that width alone and --part=<name> that part alone (the manifest runs each
// part at each width as its own entry); with neither, everything is run. Every case and check is made at each width.
const arg=name=>process.argv.find(a=>a.startsWith(`--${name}=`))?.slice(name.length+3);
const WIDTHS=arg('width')?[Number(arg('width'))]:Object.values(WIDTH_NAMES);
assert.ok(WIDTHS.every(width=>Object.values(WIDTH_NAMES).includes(width)),`unknown width ${arg('width')}`);
const RUN=arg('part')?[arg('part')]:Object.keys(PARTS);
assert.ok(RUN.every(part=>PARTS[part]),`unknown part ${arg('part')}`);
const NONE=['first visit, nothing unread','kept, nothing unread'];
// Every case is in exactly one part, and every case gets the checks made of all of them.
assert.equal(new Set(CASES).size,CASES.length);assert.deepEqual([...NONE,...UNREAD].sort(),[...CASES].sort());
try{
 for(const width of WIDTHS)for(const part of RUN){
  const two=await run(width,false,part),one=await run(width,true,part);
  // The cases among `names` that this part made (a name that is no case at all stops the test).
  const of=names=>{for(const name of names)assert.ok(CASES.includes(name),`unknown case ${name}`);return names.filter(name=>name in one);};
  console.log(`landings ${width} ${part}: ${JSON.stringify(Object.fromEntries(Object.entries(one).map(([name,v])=>[name,{top:v.landing.top,fromBottom:v.landing.fromBottom,rows:`${v.landing.first}-${v.landing.last}`,read:v.reads.readThrough,readTwo:two[name].reads.readThrough}])))}`);
  for(const name of of([...NONE,...UNREAD])){
   const before=two[name],now=one[name],at=`${name} at ${width}px`;
   // 1. The landing is the same with one request as with two.
   assert.deepEqual(now.landing,before.landing,`${at}: same landing with one request as with two`);
   // 2. Requests on the way to the landing.
   assert.ok(now.reads.askedForPage,`${at}: the landing-spot request asks for its page`);
   assert.equal(before.reads.opening,1,`${at}: one landing-spot request (switch off)`);
   assert.equal(now.reads.opening,1,`${at}: one landing-spot request`);
   assert.equal(before.reads.around,UNREAD.includes(name)?1:0,`${at}: with the switch off the page around the landing message is asked for, as before`);
   assert.equal(now.reads.around,0,`${at}: no second request for the page around the landing message`);
   // 2b. The read marker: the same furthest message reported read both ways.
   // (Where the bell had not heard of the unread messages the room stands at its newest message while its landing spot is
   // looked up; with two requests whether that got reported as read depended on timing. With one it never is: checked below.)
   if(name!==STALE&&name!==EARLY)assert.equal(now.reads.readThrough,before.reads.readThrough,`${at}: the same read marker with one request as with two`);
   else assert.ok(now.reads.readThrough<=before.reads.readThrough,`${at}: nothing more is reported read with one request than with two`);
  }
  // Switch off: once an answer has come without a page (here: LB's, as the page loaded), the browser asks the old way (no page=1, no list of messages).
  for(const name of of(['first visit, nothing unread','kept, nothing unread','kept, unread in the newest page','kept, unread in a reply']))assert.equal(two[name].reads.askedForPage,false,`${name} at ${width}px: with the switch off the later requests are the old ones`);
  // 3. Where each case lands (the same both ways, checked above).
  for(const name of of(NONE))assert.ok(one[name].landing.fromBottom<5&&!one[name].landing.notice,`${name} at ${width}px opens at the newest message: ${JSON.stringify(one[name].landing)}`);
  for(const _ of of([STALE])){const l=one[STALE].landing;assert.ok(Math.abs(l.top)<5&&l.unreadStart&&!l.notice,`${STALE} at ${width}px opens at the first unread message: ${JSON.stringify(l)}`);assert.deepEqual([l.first,l.last],[55,120],'the page around message 95');
   // Its read marker: the landing message, and nothing from where the list stood before the jump.
   assert.equal(one[STALE].reads.readThrough,95,`${STALE} at ${width}px: the first unread message is reported read, nothing past it`);}
  for(const name of of(['kept, unread in the newest page','kept, unread in the newest page, slow bell','kept by the device, unread in the newest page','first visit, unread in the newest page'])){
   const l=one[name].landing;assert.ok(Math.abs(l.top)<5&&l.unreadStart&&!l.notice,`${name} at ${width}px opens at the first unread message: ${JSON.stringify(l)}`);
   assert.deepEqual([l.first,l.last],[50,120],`${name} at ${width}px: the page around message 90`);
  }
  for(const _ of of([EARLY])){
   // The case tests what it is for only if the answer came while the room still drew its first screen of rows:
   // fewer than the 80 of its page, both ways. (A machine too slow or too fast for that fails here, it does not pass.)
   for(const [way,v] of [['two requests',two[EARLY]],['one request',one[EARLY]]])assert.ok(v.drawn>0&&v.drawn<80,`${EARLY} at ${width}px, ${way}: the page of the landing was answered while only the first rows were drawn (${v.drawn} of 80)`);
   console.log(`early answer ${width}: ${one[EARLY].drawn} rows drawn when the page came with one request, ${two[EARLY].drawn} with two`);
   const l=one[EARLY].landing;assert.ok(Math.abs(l.top)<5&&l.unreadStart&&!l.notice,`${EARLY} at ${width}px opens at the first unread message: ${JSON.stringify(l)}`);assert.deepEqual([l.first,l.last],[20,99],'the page around message 60');
   assert.equal(one[EARLY].reads.readThrough,60,`${EARLY} at ${width}px: the first unread message is reported read, nothing past it`);}
  for(const name of of(['kept, unread older than the newest page','first visit, unread older than the newest page'])){
   const l=one[name].landing;assert.ok(Math.abs(l.top)<5&&l.unreadStart&&!l.notice,`${name} at ${width}px opens at the first unread message: ${JSON.stringify(l)}`);
   assert.deepEqual([l.first,l.last],[1,80],`${name} at ${width}px: the page around message 20`);
  }
  for(const _ of of(['kept, unread in a reply'])){const l=one['kept, unread in a reply'].landing;assert.ok(l.inView&&!l.unreadStart&&!l.notice,`an unread reply at ${width}px opens the room at the message it answers: ${JSON.stringify(l)}`);assert.deepEqual([l.first,l.last],[20,99],'the page around message 60');}
  for(const _ of of(['kept, landing message deleted'])){const l=one['kept, landing message deleted'].landing;assert.ok(l.notice&&l.fromBottom<5,`a deleted landing message at ${width}px: the notice, and the room at its newest message: ${JSON.stringify(l)}`);}
  for(const name of of(AWAY)){const {landing:l,first}=one[name];assert.equal(first,two[name].first);assert.equal(one[name].reads.readThrough,first,`${name} at ${width}px: the first unread message is reported read, nothing past it`);assert.ok(Math.abs(l.top)<5&&l.unreadStart&&l.fromBottom>5&&!l.notice,`${name} at ${width}px: the room opens at the first unread message (${first}), not at its end: ${JSON.stringify(l)}`);}
  // 4. Nothing past the screen is reported read: where the room opens above its newest message, the
  // marker stays short of it (both ways; the two are equal, checked above).
  // (Not where the landing message is gone. Where the bell had not heard of the unread messages: with one request only, see above.)
  for(const name of of(UNREAD).filter(n=>n!=='kept, landing message deleted'))for(const way of name===STALE||name===EARLY?[one]:[two,one])assert.ok(way[name].reads.readThrough<120,`${name} at ${width}px: the newest message is not reported read while the room stands above it (reported ${way[name].reads.readThrough})`);
  // 5. The landing waits for no other read: with every batched read answering after ${SLOW} ms it is
  // there in the time of the one request (150 ms) plus drawing.
  for(const name of of(['kept, unread in the newest page, slow bell'])){assert.ok(one[name].landedIn<SLOW-500*scale,`${name} at ${width}px: landed in ${one[name].landedIn} ms, not held by reads that take ${SLOW} ms`);console.log(`slow bell ${width}: landed in ${one[name].landedIn} ms with one request, ${two[name].landedIn} ms with two; batched reads answer after ${SLOW} ms`);}
  // 6. A room with nothing kept: with two requests it showed placeholder rows until its own history
  // read answered (slow here); with one it shows its messages on that answer.
  for(const name of of(['first visit, unread in the newest page','first visit, unread older than the newest page'])){
   assert.equal(two[name].showing,false,`${name} at ${width}px: with the switch off the room waits for its history read, as before`);
   assert.equal(one[name].showing,true,`${name} at ${width}px: with one request the room shows its messages on that answer`);
  }
  console.log(`PASS room switch ${width} ${part}: same landing with one request as with two in ${Object.keys(one).length} cases (${Object.keys(one).join('; ')}); one request where there were two`);
 }
}finally{await browser.close();await new Promise(r=>server.close(r));await rm(output,{recursive:true,force:true});}
