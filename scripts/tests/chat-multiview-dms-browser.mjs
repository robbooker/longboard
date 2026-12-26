// #660 Unread DMs in multi-view: the actual React components and transport with synthetic,
// in-memory API responses. Never connects to production services or sends member messages.
//
// Checks, in Quad and Six (Dual is Quad with two panes), with the single chat's real page for /chat: the Unread DMs button appears in the
// toolbar when a DM arrives, with the DM list's own total, and counts down as conversations are
// read; "Direct messages" is offered right after the rooms and may be on more than one card; the
// card lists the conversations with unread marked; clicking a person opens the conversation in
// that card only, a reply sends, and the back button returns to the list; two cards hold two
// different conversations; one conversation is never open twice; the button, with a Direct
// messages card, stays in the view and puts a card on its list, and with none opens the single
// chat's DM list (also when something unread is in a conversation no card lists, and with the
// navigation opened at 900px wide); the room summaries thread is listed, counted and cleared in a
// card; a gone or blocked conversation is not listed; the choice is saved and old saved layouts still load; a phone gets the compact
// button and the same card.
//
// Usage: node scripts/tests/chat-multiview-dms-browser.mjs [--shots <dir>]
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import puppeteer from 'puppeteer';
const args=process.argv.slice(2),shots=args.includes('--shots')?args[args.indexOf('--shots')+1]:null;
const root=new URL('../../',import.meta.url).pathname,dir=await mkdtemp(join(tmpdir(),'multiview-dms-test-'));
const member={id:'11111111-1111-4111-8111-111111111111',display_name:'Alice',accepts_requests:true};
const conversations=['Bob','Carol','Dave','Erin','Gone','Blocked'].map((name,i)=>({id:`22222222-2222-4222-8222-22222222222${i}`,otherId:`33333333-3333-4333-8333-33333333333${i}`,otherName:name,status:'accepted',incoming:false,blockedByMe:false,unavailable:false,unread:0,lastBody:`Hello from ${name}`,updatedAt:new Date().toISOString()}));
const [bob,carol,dave,erin,gone,blocked]=conversations;
// A conversation that is gone (its unread is never counted) and one this member blocked: neither is listed in a card.
Object.assign(gone,{unavailable:true,unread:5});blocked.blockedByMe=true;
// The room summaries thread: a system row with unread of its own, which the button counts.
const summaryName='@Buddy · Room summaries',summary={id:'room-summaries',system:true,status:'accepted',incoming:false,otherId:'room-summaries',otherName:summaryName,blockedByMe:false,unavailable:false,unread:0,lastBody:'Summary of main',updatedAt:new Date().toISOString()};
conversations.push(summary);
// What a Direct messages card lists, with each row's unread count.
const listed=(unread={})=>['Bob','Carol','Dave','Erin',summaryName].map(n=>[n,unread[n]??'']);
const roomState={isOpen:true,notice:null,pausedAt:null,updatedAt:new Date().toISOString()};
const rooms=['main','social','shortscout','gainers'];
let saved=null;
const messages=Object.fromEntries(rooms.map(room=>[room,[{id:randomUUID(),room_slug:room,member_id:bob.otherId,guest_id:null,author_label:'Bob',body:`Welcome to ${room}`,created_at:new Date(Date.now()-60000).toISOString(),unread_seq:1}]]));
const dms=Object.fromEntries(conversations.map(c=>[c.id,[{id:randomUUID(),seq:1,sender_id:c.otherId,body:c.system?'Summary of main':`Hello from ${c.otherName}`,created_at:new Date().toISOString()}]]));
// A DM arrives from someone: one more message in their conversation, one more unread.
const arrive=(c,text)=>{dms[c.id].push({id:randomUUID(),seq:dms[c.id].length+1,sender_id:c.otherId,body:text,created_at:new Date().toISOString()});c.unread++;c.lastBody=text;};
const writes=[];
const activity={mentions:[],dms:[],mentionCount:0,dmCount:0,mentionThrough:0,dmThrough:0,roomCounts:{},roomThrough:{},roomMessageCounts:{},roomMessageThrough:{}};
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import QuadChat from './components/chat/QuadChat';import SixChat from './components/chat/SixChat';import PublicChat from './components/chat/PublicChat';const single=location.pathname==='/chat';const Shell=single?PublicChat:location.pathname==='/chat/six'?SixChat:QuadChat;createRoot(document.getElementById('root')).render(<Shell accountId="test-account" bootstrap={${JSON.stringify({accountId:'test-account',room:'main',member,roomState,messages:[],reactions:[],counts:{},featureChannel:false})}} allowedRooms={${JSON.stringify(rooms)}} serverSession={false} room="main" popout={!single} fontVariableClass="" appVersion="test"/>);`,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',jsx:'automatic',outfile:join(dir,'bundle.js'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-platform',setup(b){
 b.onResolve({filter:/^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({loader:'tsx',resolveDir:root,contents:a.path==='next/dynamic'?`import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={<p>Loading…</p>}><C {...props}/></React.Suspense>;}`:a.path==='next/navigation'?`export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;`:a.path.includes('supabase')?`export function createClient(){const channel={on(){return this},subscribe(cb){cb?.('SUBSCRIBED');return this},track:async()=>{},presenceState:()=>({})};return {channel:()=>channel,removeChannel:()=>{},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}`:`import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,...props}){return React.createElement(${a.path==='next/link'?"'a'":"'img'"},props,children);}`}));
}}]});
function read(path){const u=new URL(path,'http://localhost');const room=u.searchParams.get('room')||'main';
 if(u.pathname==='/api/chat/quad-options')return {accountId:'test-account',rooms,conversations,gainersTable:false,apps:[],stageVideo:false,dms:true};
 if(u.pathname==='/api/chat/history')return {messages:messages[room]||[],reactions:[],hasMore:false};
 if(u.pathname==='/api/chat/thread-counts')return {counts:{}};
 if(u.pathname==='/api/chat/opening')return {messageId:null,readThrough:0};
 if(u.pathname==='/api/chat/inbox'){const id=u.searchParams.get('conversation');return id?{messages:dms[id]||[],hasMore:false}:{conversations};}
 if(u.pathname==='/api/chat/activity')return activity;
 if(u.pathname==='/api/chat')return roomState;
 if(u.pathname==='/api/chat/app-version')return {version:'test'};
 if(u.pathname==='/api/chat/pins')return {pins:[]};
 return {};
}
// The server's layout check for this member (the real rules are unit-tested in chatCards.test.ts).
const allowed=c=>c===null||(c.type==='room'&&rooms.includes(c.source))||(c.type==='dm'&&conversations.some(d=>d.id===c.source))||(c.type==='dms'&&c.source==='');
const server=createServer(async(req,res)=>{
 const send=(data,status=200)=>{res.writeHead(status,{'Content-Type':'application/json'});res.end(JSON.stringify(data));};
 if(req.url.startsWith('/chat/quad')||req.url.startsWith('/chat/six')||req.url==='/chat'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>');}
 if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('Content-Type',req.url.endsWith('css')?'text/css':'text/javascript');return res.end(await readFile(join(dir,req.url.slice(1))));}
 if(req.url==='/chat-sw.js'){res.setHeader('Content-Type','text/javascript');return res.end('');}
 if(req.url.startsWith('/api/chat/card-layout')){
  if(req.method==='GET')return send({layout:saved?saved.map(c=>allowed(c)?c:null):null,saved:!!saved});
  let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');writes.push({path:'/api/chat/card-layout',body});
  saved=body.layout.map(c=>allowed(c)?c:null);return send({layout:saved,saved:true});
 }
 if(req.method!=='POST')return send(read(req.url));
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');
 if(req.url==='/api/chat/updates')return send({results:body.paths.map(path=>({path,status:200,data:read(path)}))});
 if(req.url==='/api/chat/message-reactions')return send({messages:{}});
 writes.push({path:req.url,body});
 if(req.url==='/api/chat/inbox'&&body.action==='send'){const message={id:randomUUID(),sender_id:member.id,body:body.body,seq:dms[body.target].length+1,client_id:body.clientId,created_at:new Date().toISOString()};dms[body.target].push(message);return send({message});}
 // Reading a conversation clears its unread count, as the real inbox does.
 if(req.url==='/api/chat/inbox'&&body.action==='read'){const c=conversations.find(c=>c.id===body.target);if(c)c.unread=0;return send({});}
 if(req.url==='/api/chat/dm-sound-preferences'||req.url==='/api/chat/sidebar-folds')return send({});
 return send({});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
let browser;
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const pane=i=>`section[aria-label^="Pane ${i}:"]`,card=i=>`section[data-card="${i}"]`;
const button='header [data-unread-dms]';
try{
 browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log('pageerror:',e.message);});p.on('console',m=>{if(m.type()==='error')console.log('console:',m.text());});
 const shot=async name=>{if(shots)await p.screenshot({path:join(shots,`${name}.png`)});};
 const refresh=()=>p.evaluate(()=>window.dispatchEvent(new Event('chat-inbox-refresh')));
 const unread=label=>p.waitForFunction((s,label)=>label?document.querySelector(s)?.getAttribute('aria-label')===label:!document.querySelector(s),{timeout:20000},button,label);
 const notice=()=>p.evaluate(()=>document.querySelector('p[role="status"]')?.textContent??'');
 // The list in a card: each person and their unread count ('' for none).
 const rows=scope=>p.$$eval(`${scope} [data-dm-card="list"] button`,bs=>bs.map(b=>[b.querySelector('[class*="itemText"]').textContent,b.querySelector('[class*="badge"]')?.textContent.trim()??'']));
 const state=scope=>p.$eval(scope,e=>e.querySelector('[data-dm-card]')?.dataset.dmCard??'');
 const openPerson=async(scope,name)=>{const row=await p.evaluateHandle((s,n)=>[...document.querySelectorAll(`${s} [data-dm-card="list"] button`)].find(b=>b.textContent.includes(n)),scope,name);await row.asElement().click();};
 const openIn=async(scope,name)=>{await openPerson(scope,name);await p.waitForFunction((s,n)=>document.querySelector(`${s} [data-dm-card="conversation"]`)?.textContent.includes(`Hello from ${n}`),{timeout:20000},scope,name);};
 // The single chat's DM list: showing, with its heading inside the window.
 const dmList='aside[aria-label="Private conversations"]';
 const dmListInView=()=>p.waitForFunction(l=>{const a=document.querySelector(l);if(!a||!a.checkVisibility({visibilityProperty:true}))return false;const h=a.querySelector('h2').getBoundingClientRect();return h.height>0&&h.top>=0&&h.bottom<=innerHeight&&h.left>=0&&h.right<=innerWidth;},{timeout:20000,polling:100},dmList);
 const back=async scope=>{await p.click(`${scope} [data-dm-card-back]`);await p.waitForSelector(`${scope} [data-dm-card="list"]`);};

 // ---- Quad ----
 await p.setViewport({width:1440,height:1000});
 // A layout saved before this change still loads as it was.
 await p.goto(base+'/chat/quad');await p.waitForSelector('select');
 await p.evaluate(dm=>localStorage.setItem('rb-chat-quad-v1:test-account',JSON.stringify(['room:main','room:social',`dm:${dm}`,'room:gainers'])),carol.id);
 await p.reload();await p.waitForSelector('select');
 assert.deepEqual(await p.$$eval('section[aria-label^="Pane "] select',s=>s.map(e=>e.value)),['room:main','room:social',`dm:${carol.id}`,'room:gainers'],'an older saved layout is kept');
 await p.waitForFunction(s=>document.querySelector(s)?.textContent.includes('Welcome to main'),{},pane(1));
 // Nothing unread: no button.
 assert.equal(await p.$(button),null,'no button with no unread DMs');
 // "Direct messages" is offered right after the rooms.
 const offered=await p.$$eval(`${pane(2)} select option`,o=>o.map(e=>e.textContent.trim()));
 assert.ok(offered.indexOf('Direct messages')>0&&offered.indexOf('Direct messages')<offered.indexOf('Bob'),'after the rooms, before the single conversations');

 // DMs arrive: the button shows the total without opening notifications.
 arrive(bob,'Bob one');arrive(bob,'Bob two');arrive(dave,'Dave one');await refresh();
 await unread('3 unread DMs');
 assert.equal(await p.$eval(button,b=>b.dataset.unreadDms),'3');
 assert.ok(await p.$eval(button,b=>b.checkVisibility({visibilityProperty:true})&&b.innerText.includes('3 unread DMs')),'the full button on a computer');
 assert.equal(await p.$eval(button,b=>getComputedStyle(b).backgroundColor),'rgb(217, 45, 32)','the same red button as the single chat');
 await shot('quad-button');

 // No Direct messages card yet: the button opens the single chat's DM list.
 await Promise.all([p.waitForNavigation(),p.click(button)]);
 assert.equal(new URL(p.url()).pathname,'/chat');
 await dmListInView();
 await p.waitForFunction(()=>location.hash==='');
 assert.ok(await p.$eval(dmList,a=>a.textContent.includes('Bob')&&a.textContent.includes('Dave')),'the single chat with its DM list');
 await p.goto(base+'/chat/quad');await p.waitForSelector('select');await unread('3 unread DMs');

 // Two panes set to Direct messages (card stacks: anything may be on more than one pane).
 await p.select(`${pane(2)} select`,'dms');await p.waitForSelector(`${pane(2)} [data-dm-card="list"]`);
 await p.select(`${pane(4)} select`,'dms');await p.waitForSelector(`${pane(4)} [data-dm-card="list"]`);
 assert.equal(await p.$eval(`${pane(1)} select option[value="dms"]`,o=>o.disabled),false,'Direct messages stays available');
 assert.equal(await p.$eval(`${pane(2)} select option[value="room:main"]`,o=>o.disabled),false,'card stacks: a room may be on more than one pane');
 assert.deepEqual(await p.evaluate(()=>JSON.parse(localStorage.getItem('rb-chat-quad-v1:test-account'))),['room:main','dms',`dm:${carol.id}`,'dms'],'saved the way pane choices are saved');
 // The list, with unread marked as in the DM list.
 assert.deepEqual(await rows(pane(2)),listed({Bob:'2',Dave:'1'}));
 assert.deepEqual(await rows(pane(4)),listed({Bob:'2',Dave:'1'}));
 await shot('quad-list');

 // Clicking a person opens the conversation in that card only.
 await openIn(pane(2),'Bob');
 assert.equal(await p.$eval(`${pane(2)} [data-dm-card="conversation"] strong`,e=>e.textContent),'Bob');
 assert.equal(await state(pane(4)),'list','the other Direct messages card is unchanged');
 assert.ok(await p.$eval(pane(1),e=>e.textContent.includes('Welcome to main')),'the room card is unchanged');
 assert.ok(await p.$eval(pane(3),e=>e.textContent.includes('Hello from Carol')),'the single conversation card is unchanged');
 // While a Direct messages card has Bob open, the pickers treat him as in use (no second live copy).
 assert.equal(await p.$eval(`${pane(1)} select option[value="dm:${bob.id}"]`,o=>o.disabled),true,'Bob cannot be put on a pane of his own while a card has him open');
 assert.equal(await p.$eval(`${pane(1)} select option[value="dm:${dave.id}"]`,o=>o.disabled),false);
 // Reading it lowers the count.
 await unread('1 unread DM');
 assert.ok(writes.some(w=>w.path==='/api/chat/inbox'&&w.body.action==='read'&&w.body.target===bob.id),'read through the DM pane');
 assert.deepEqual(await rows(pane(4)),listed({Dave:'1'}),'the other card\'s list follows');
 // A reply sends from the card.
 const box=`${pane(2)} textarea[placeholder="Write a private message…"]`;
 await p.waitForSelector(box,{visible:true});await p.type(box,'Reply from the card');await p.$eval(box,e=>e.form.requestSubmit());
 await p.waitForFunction(s=>[...document.querySelectorAll(`${s} article`)].some(e=>e.textContent.includes('Reply from the card')),{},pane(2));
 assert.deepEqual(writes.filter(w=>w.path==='/api/chat/inbox'&&w.body.action==='send').map(w=>w.body.target),[bob.id]);
 await p.waitForFunction(()=>window.dispatchEvent(new Event('chat-before-refresh',{cancelable:true})),{timeout:15000});
 await shot('quad-conversation');

 // One conversation is never open twice: the card that has it comes forward instead.
 await openPerson(pane(4),'Bob');
 await p.waitForFunction(()=>document.querySelector('p[role="status"]')?.textContent.includes('already open on card 2'));
 assert.equal(await state(pane(4)),'list');
 await openPerson(pane(4),'Carol');
 await p.waitForFunction(()=>document.querySelector('p[role="status"]')?.textContent.includes('already open on card 3'));
 assert.equal(await state(pane(4)),'list','a conversation on its own card is not opened a second time');

 // Two Direct messages cards, two different conversations.
 await openIn(pane(4),'Dave');
 assert.equal(await p.$eval(`${pane(2)} [data-dm-card="conversation"] strong`,e=>e.textContent),'Bob');
 assert.equal(await p.$eval(`${pane(4)} [data-dm-card="conversation"] strong`,e=>e.textContent),'Dave');
 await unread(null);
 await shot('quad-two-conversations');

 // Back returns that card to the list; the other keeps its conversation.
 await back(pane(4));
 assert.deepEqual(await rows(pane(4)),listed(),'the gone and the blocked conversation are not listed');
 assert.equal(await state(pane(2)),'conversation');

 assert.equal(await p.$eval(`${pane(1)} select option[value="dm:${dave.id}"]`,o=>o.disabled),false,'free again once the card is back on its list');

 // A room summary arrives: the button counts it, and the card lists it, opens it and clears it.
 dms[summary.id].push({id:randomUUID(),seq:2,sender_id:summary.id,body:'Summary of social',created_at:new Date().toISOString()});summary.unread=1;summary.lastBody='Summary of social';await refresh();
 await unread('1 unread DM');
 await p.waitForFunction((s,n)=>[...document.querySelectorAll(`${s} [data-dm-card="list"] button`)].some(b=>b.textContent.includes(n)&&b.querySelector('[class*="badge"]')),{},pane(4),summaryName);
 assert.deepEqual(await rows(pane(4)),listed({[summaryName]:'1'}));
 await openPerson(pane(4),summaryName);
 await p.waitForFunction(s=>document.querySelector(`${s} [data-dm-card="conversation"]`)?.textContent.includes('Summary of social'),{timeout:20000},pane(4));
 assert.equal(await p.$eval(`${pane(4)} [data-dm-card="conversation"] strong`,e=>e.textContent),summaryName);
 await unread(null);
 assert.ok(writes.some(w=>w.path==='/api/chat/inbox'&&w.body.action==='read'&&w.body.target===summary.id),'the summaries thread is read in the card');
 await back(pane(4));
 assert.deepEqual(await rows(pane(4)),listed());

 // The button with Direct messages cards: stays in Quad. A card already on its list comes forward...
 // (Erin has no card of her own, so nothing on screen reads her message.)
 arrive(erin,'Erin one');await refresh();await unread('1 unread DM');
 await p.waitForFunction(s=>[...document.querySelectorAll(`${s} [data-dm-card="list"] button`)].some(b=>b.textContent.includes('Erin')&&b.querySelector('[class*="badge"]')),{},pane(4));
 await p.click(button);await pause(300);
 assert.equal(new URL(p.url()).pathname,'/chat/quad');
 assert.equal(await state(pane(4)),'list');assert.equal(await state(pane(2)),'conversation','a card with a conversation open is left alone while another shows the list');
 // ...and with every card on a conversation, one goes back to its list.
 await openIn(pane(4),'Dave');
 await p.click(button);await p.waitForSelector(`${pane(4)} [data-dm-card="list"]`);
 assert.equal(new URL(p.url()).pathname,'/chat/quad');
 assert.equal(await state(pane(2)),'conversation','the other card keeps its conversation');
 assert.equal(await notice(),'');

 // Something unread that no card lists (a blocked conversation): the button opens the single chat's
 // DM list instead, where it can be reached. In a window too narrow for the sidebar (900px) that
 // means the navigation opens with the DM list in view, as the single chat's own button does.
 blocked.unread=1;await refresh();await unread('2 unread DMs');
 assert.deepEqual(await rows(pane(4)),listed({Erin:'1'}),'still not listed in the card');
 await p.setViewport({width:900,height:800});await pause(200);
 await Promise.all([p.waitForNavigation(),p.click(button)]);
 assert.equal(new URL(p.url()).pathname,'/chat');
 await dmListInView();
 await p.waitForFunction(()=>location.hash==='');
 assert.ok(await p.$eval(dmList,a=>a.textContent.includes('Blocked')),'the conversation the card could not show is here');
 // #663: the list was folded when the page opened (the start for everyone; this page has no open-start switch),
 // and arriving opened it: the choice saved is "open", which is only written when it was folded.
 assert.equal(await p.$eval(`${dmList} h2 button`,b=>b.getAttribute('aria-expanded')),'true','the folded list opened on arrival');
 assert.ok(JSON.parse(await p.evaluate(()=>Object.entries(localStorage).find(([k])=>k.startsWith('longboard-chat-sidebar-folds:v2:'))?.[1]??'{}')).open?.includes('dms'),'it started folded and the arrival opened it');
 if(shots)await p.screenshot({path:join(shots,'single-900-arrival.png')});
 // Arriving by the address alone does the same, once.
 await p.goto(base+'/chat/quad');await p.waitForSelector('select');await p.goto(base+'/chat#dms');
 await dmListInView();await p.waitForFunction(()=>location.hash==='');
 blocked.unread=0;await p.setViewport({width:1440,height:1000});

 // A reload keeps the choice; a Direct messages card opens on its list.
 await p.goto(base+'/chat/quad');await p.waitForSelector(`${pane(4)} [data-dm-card="list"]`);
 assert.deepEqual(await p.$$eval('section[aria-label^="Pane "] select',s=>s.map(e=>e.value)),['room:main','dms',`dm:${carol.id}`,'dms']);
 assert.equal(await state(pane(2)),'list');

 // ---- A phone (one pane at a time) ----
 await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await p.reload();await p.waitForSelector('nav[aria-label="Choose visible conversation"] button');
 await unread('1 unread DM');
 assert.equal(await p.$eval(button,b=>b.dataset.shape),'phone','the compact button on a phone');
 assert.equal(await p.$eval(button,b=>getComputedStyle(b).backgroundColor),'rgb(217, 45, 32)');
 assert.ok(await p.$eval(button,b=>b.checkVisibility({visibilityProperty:true})&&b.getBoundingClientRect().right<=innerWidth));
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no sideways scroll');
 // The button brings a Direct messages pane forward.
 await p.tap(button);await p.waitForFunction(s=>!document.querySelector(s).hidden,{},pane(2));
 assert.equal(await p.$$eval('section[aria-label^="Pane "]:not([hidden])',e=>e.length),1);
 await openIn(pane(2),'Dave');
 assert.ok(await p.$eval(`${pane(2)} [data-dm-card-back]`,b=>b.getBoundingClientRect().height>=44),'a full-size back button on a phone');
 await shot('phone-conversation');
 await p.tap(`${pane(2)} [data-dm-card-back]`);await p.waitForSelector(`${pane(2)} [data-dm-card="list"]`);
 await shot('phone-list');

 // ---- Six ----
 await p.setViewport({width:1920,height:1080});
 await p.goto(base+'/chat/six');await p.waitForSelector(card(6));await p.waitForFunction(()=>!document.body.textContent.includes('Loading your cards'));
 // A first Six starts from Quad's panes, Direct messages included.
 assert.deepEqual(await p.$$eval('section[data-card]',s=>s.slice(0,4).map(e=>e.dataset.cardType)),['room','dms','dm','dms']);
 await unread('1 unread DM');
 assert.ok(await p.$eval(button,b=>b.innerText.includes('1 unread DM')&&getComputedStyle(b).backgroundColor==='rgb(217, 45, 32)'),'the same red button in Six');
 // The picker offers Direct messages next to Room, with nothing more to choose.
 await p.click(`${card(5)} button[aria-label$="card 5"]`);await p.waitForSelector(`${card(5)} [data-card-picker]`);
 assert.deepEqual(await p.$$eval(`${card(5)} [data-card-picker] input[type=radio]`,r=>r.map(e=>e.value)),['room','dms','dm']);
 await p.click(`${card(5)} [data-card-picker] input[value="dms"]`);
 assert.equal(await p.$(`${card(5)} [data-card-picker] select`),null,'Direct messages has nothing to choose');
 assert.ok(await p.$eval(`${card(5)} [data-card-picker]`,e=>e.textContent.includes('Direct messages')));
 await shot('six-picker');
 await p.click(`${card(5)} [data-card-picker] button[type=submit]`);await p.waitForSelector(`${card(5)} [data-dm-card="list"]`);
 assert.deepEqual(writes.filter(w=>w.path==='/api/chat/card-layout').at(-1).body.layout.map(c=>c&&c.type).slice(0,5),['room','dms','dm','dms','dms'],'saved with the layout, on more than one card');
 assert.deepEqual(await rows(card(5)),listed({Erin:'1'}));
 // Open, reply, back, all in the one card; the others stay as they were.
 await openIn(card(2),'Bob');await openIn(card(5),'Dave');
 assert.equal(await state(card(4)),'list');
 // The Six picker treats a conversation open in a Direct messages card as in use there.
 await p.click(`${card(6)} button[aria-label="Change card 6"]`);await p.waitForSelector(`${card(6)} [data-card-picker]`);
 await p.click(`${card(6)} [data-card-picker] input[value="dm"]`);
 assert.deepEqual(await p.$$eval(`${card(6)} [data-card-picker] option:disabled`,o=>o.map(e=>e.value)),[bob.id,dave.id].sort(),'Bob and Dave are open in Direct messages cards; Carol, who has a card of her own, may have another (card stacks)');
 assert.equal(await p.$eval(`${card(6)} [data-card-picker] select`,e=>e.value),carol.id,'the first one free is offered (Bob is open in a Direct messages card; Carol is not)');
 await p.keyboard.press('Escape');await p.waitForSelector(`${card(6)} [data-card-picker]`,{hidden:true});
 assert.equal(await p.$eval(`${card(2)} [data-dm-card="conversation"] strong`,e=>e.textContent),'Bob');
 assert.equal(await p.$eval(`${card(5)} [data-dm-card="conversation"] strong`,e=>e.textContent),'Dave');
 const sixBox=`${card(5)} textarea[placeholder="Write a private message…"]`;
 await p.waitForSelector(sixBox,{visible:true});await p.type(sixBox,'Six card reply');await p.$eval(sixBox,e=>e.form.requestSubmit());
 await p.waitForFunction(s=>[...document.querySelectorAll(`${s} article`)].some(e=>e.textContent.includes('Six card reply')),{},card(5));
 assert.equal(writes.filter(w=>w.path==='/api/chat/inbox'&&w.body.action==='send').at(-1).body.target,dave.id);
 await shot('six-cards');
 // The button: card 4 is on its list, so nothing is closed and Six stays open.
 await p.click(button);await pause(300);
 assert.equal(new URL(p.url()).pathname,'/chat/six');
 assert.deepEqual([await state(card(2)),await state(card(4)),await state(card(5))],['conversation','list','conversation']);
 await back(card(5));assert.equal(await state(card(2)),'conversation');
 // Reading the last unread conversation in a card clears the button.
 await openIn(card(4),'Erin');await unread(null);await back(card(4));
 // A reload keeps the cards (the server's copy).
 await p.evaluate(()=>window.dispatchEvent(new Event('chat-before-refresh',{cancelable:true})));
 await p.reload();await p.waitForSelector(`${card(5)} [data-dm-card="list"]`);
 assert.deepEqual(await p.$$eval('section[data-card]',s=>s.slice(0,5).map(e=>e.dataset.cardType)),['room','dms','dm','dms','dms']);
 assert.deepEqual(errors,[]);
 console.log('PASS multi-view DMs: the Unread DMs button in Quad, Six and on a phone with the list total, counting down as DMs are read; Direct messages offered after the rooms, on more than one card; list with unread marked; open, reply and back inside one card; two cards with two conversations; no conversation open twice; the button keeps the view and shows a list, or opens the single chat with no such card; choices saved, older layouts kept.');
}catch(e){console.error(e);process.exitCode=1;if(shots&&browser){const open=(await browser.pages()).at(-1);await open?.screenshot({path:join(shots,'failure.png')}).catch(()=>{});console.log('at failure:',await open?.evaluate(()=>({url:location.href,nav:document.querySelector('[data-nav-open]')?.dataset.navOpen,w:innerWidth})).catch(()=>null));}}finally{server.closeAllConnections();await browser?.close();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
