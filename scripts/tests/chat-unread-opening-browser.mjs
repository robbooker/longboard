import {build} from 'esbuild';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join,resolve} from 'node:path';
import {createServer} from 'node:http';
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
const output=await mkdtemp(join(tmpdir(),'chat-opening-'));
const mocks={
 'next/link':`import React from 'react';export default function Link({children,scroll,...props}){return <a {...props}>{children}</a>}`,
 'next/dynamic':`export default ()=>()=>null`,
 '@/lib/supabase/client':`const channel={on(){return this},subscribe(){return this},presenceState(){return{}},track(){}};const client={channel:()=>channel,removeChannel(){},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}};export const createClient=()=>client;`,
};
await build({entryPoints:['scripts/tests/unread-opening/entry.tsx'],outdir:output,bundle:true,jsx:'automatic',format:'iife',define:{'process.env.NODE_ENV':'"test"','process.env':'{}'},loader:{'.woff2':'dataurl'},plugins:[{name:'fixture',setup(b){b.onResolve({filter:/^(next\/link|next\/dynamic|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));b.onLoad({filter:/.*/,namespace:'mock'},a=>({contents:mocks[a.path],loader:'tsx',resolveDir:resolve('scripts/tests')}));}}]});
const member='10000000-0000-4000-8000-000000000001',other='10000000-0000-4000-8000-000000000002',conversation='20000000-0000-4000-8000-000000000001';
const id=n=>`30000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const dmMessages=Array.from({length:160},(_,i)=>({id:id(i+1),seq:i+1,sender_id:i+1===80?other:member,body:`Message ${i+1} ${'Content '.repeat(8)}`,created_at:'2026-09-21T12:00:00Z',memberships:[]}));
const roomMessages=dmMessages.slice(0,80).map((m,i)=>({...m,unread_seq:i+1,room_slug:'main',guest_id:member,member_id:member,author_label:'Alice',reply_to_id:null,bot_slug:null,body:`Room ${i+1} ${'Content '.repeat(8)}`}));
// B1 (room switch): SOCIAL has 120 messages; its newest page is the last 80 (41-120), as the server sends it.
const sid=n=>`31000000-0000-4000-8000-${String(n).padStart(12,'0')}`;
const socialMessages=Array.from({length:120},(_,i)=>({id:sid(i+1),unread_seq:i+1,room_slug:'social',guest_id:other,member_id:other,author_label:'Bob',reply_to_id:null,bot_slug:null,body:`Social ${i+1} ${'Content '.repeat(8)}`,created_at:'2026-09-21T12:00:00Z',memberships:[]}));
const socialWindow=rows=>({messages:rows,reactions:[],hasMore:rows.length>0&&rows[0].unread_seq>1,hasNewer:rows.length>0&&rows.at(-1).unread_seq<120,range:rows.length?`${rows[0].unread_seq},${rows.at(-1).unread_seq}`:null});
const server=createServer(async(req,res)=>{const file=req.url==='/entry.js'?'entry.js':req.url==='/entry.css'?'entry.css':null;res.setHeader('Content-Type',file?.endsWith('.js')?'text/javascript':file?'text/css':'text/html');res.end(file?await readFile(join(output,file)):'<html><head><link rel="stylesheet" href="/entry.css"/></head><body><div id="root"></div><script src="/entry.js"></script></body></html>');});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const port=server.address().port;
const browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
const pause=ms=>new Promise(r=>setTimeout(r,ms));
try{
 for(const mode of ['dm','room'])for(const width of [1440,390]){
  const page=await browser.newPage();await page.setViewport({width,height:900});const errors=[];page.on('pageerror',e=>{errors.push(e.message);console.error(e.stack)});
  let anchor=id(mode==='dm'?80:40),delay=0,openingFinished=false,newRequested=false;const reads=[],sent=[];
  let socialAnchor=null,historyDelay=0,mainDelay=0,socialSwitch=false;const historyReads=[],gone=new Set();
  await page.evaluateOnNewDocument(f=>{window.fixture=f;},{mode,roomMessages});
  await page.setRequestInterception(true);
  page.on('request',async request=>{
   const url=new URL(request.url());if(!url.pathname.startsWith('/api/'))return request.continue();
   const respond=(body,status=200)=>request.respond({status,contentType:'application/json',body:JSON.stringify(body)});
   if(url.pathname==='/api/chat/updates'){const paths=JSON.parse(request.postData()).paths;const results=await page.evaluate(async paths=>Promise.all(paths.map(async path=>{const response=await fetch(path);return {path,status:response.status,data:await response.json()};})),paths);return respond({results});}
   if(socialSwitch&&url.pathname==='/api/chat/opening'&&url.searchParams.get('room')==='social'){await pause(delay);return respond({messageId:socialAnchor,unreadMessageId:socialAnchor,parentId:null,readThrough:socialAnchor?Number(socialAnchor.slice(-12)):0,latestThrough:socialAnchor?120:0});}
   if(url.pathname==='/api/chat/opening'){openingFinished=false;await pause(delay);openingFinished=true;return respond({messageId:anchor,readThrough:80});}
   if(url.pathname==='/api/chat/inbox'){
    if(request.method()==='POST'){const body=JSON.parse(request.postData());if(body.action==='request'||body.action==='send'){newRequested=true;const message={...dmMessages[0],id:id(500+sent.length),seq:500+sent.length,body:body.body,client_id:body.clientId};sent.push(message);return respond({conversationId:'20000000-0000-4000-8000-000000000002',message});}if(body.action==='read')reads.push({...body,openingFinished});return respond({ok:true});}
    if(!url.searchParams.has('conversation'))return respond({conversations:[{id:conversation,status:'accepted',incoming:false,otherId:other,otherName:'Bob',blockedByMe:false,unavailable:false,lastBody:'Hello',updatedAt:'2026-09-21T12:00:00Z',unread:1},...(newRequested?[{id:'20000000-0000-4000-8000-000000000002',status:'accepted',incoming:false,otherId:'10000000-0000-4000-8000-000000000003',otherName:'Carol',blockedByMe:false,unavailable:false,lastBody:'New request',updatedAt:'2026-09-21T12:00:00Z',unread:0}]:[])]});
    if(url.searchParams.get('conversation')==='20000000-0000-4000-8000-000000000002')return respond({messages:sent,hasMore:false,hasNewer:false});
    if(url.searchParams.has('around'))return respond({messages:dmMessages.slice(54,105),hasMore:true,hasNewer:true});
    if(url.searchParams.has('after')){const start=Number(url.searchParams.get('after'));return respond({messages:dmMessages.slice(start,start+50),hasNewer:start+50<160});}
    if(url.searchParams.has('ids'))return respond({messages:dmMessages.filter(m=>url.searchParams.get('ids').split(',').includes(m.id))});
    return respond({messages:dmMessages.slice(-50),hasMore:true});
   }
   if(url.pathname==='/api/chat/history'){const q=url.searchParams;historyReads.push({room:q.get('room'),around:q.get('around'),range:q.get('range'),anchor:q.get('anchor')});}
   if(socialSwitch&&url.pathname==='/api/chat/history'&&url.searchParams.get('room')==='social'){
    const q=url.searchParams,around=q.get('around'),range=q.get('range');
    if(around){const at=socialMessages.findIndex(m=>m.id===around);if(at<0||gone.has(around))return respond({error:'anchor_not_found'},404);
     // The server's window: up to 40 older, the message, then newer ones up to 80 rows in all (lib/chatReads/window.ts).
     const left=socialMessages.slice(Math.max(0,at-40),at),right=socialMessages.slice(at+1,at+1+80-left.length-1);return respond(socialWindow([...left,socialMessages[at],...right]));}
    if(range){const [first,last]=range.split(',').map(Number);return respond(socialWindow(socialMessages.filter(m=>m.unread_seq>=first&&m.unread_seq<=last&&!gone.has(m.id))));}
    await pause(historyDelay);return respond({messages:socialMessages.slice(-80).filter(m=>!gone.has(m.id)),reactions:[],hasMore:true});
   }
   if(url.pathname==='/api/chat/history'&&url.searchParams.get('room')==='main'&&!url.searchParams.has('around'))await pause(mainDelay);
   if(url.pathname==='/api/chat/history')return respond({messages:roomMessages.map(m=>({...m,room_slug:url.searchParams.get('room')})),reactions:[]});
   if(url.pathname==='/api/chat/pins')return respond({pins:[]});
   if(url.pathname==='/api/chat/favorite')return respond({favorite:null});
   if(url.pathname==='/api/chat/message-reactions')return respond({messages:{}});
   if(url.pathname==='/api/chat/room')return respond({room:{isOpen:true}});
   if(url.pathname==='/api/chat/activity'){if(request.method()==='POST')reads.push(JSON.parse(request.postData()));return respond({roomCounts:{},roomThrough:{main:0,social:0},roomMessageCounts:{main:1},roomMessageThrough:{main:160},dmCount:0,dmThrough:0,mentionCount:0,mentionThrough:0,dms:[],items:[],mentions:[],replies:[],replyCount:0});}
   if(url.pathname==='/api/chat/bootstrap')return respond({accountId:'account',room:url.searchParams.get('room'),member:{id:member,display_name:'Alice',accepts_requests:true},roomState:{isOpen:true},messages:roomMessages,reactions:[],counts:{}});
   return respond({counts:{},reactions:[],conversations:[],messages:[],members:[],items:[]});
  });
  await page.goto(`http://127.0.0.1:${port}/`);
  if(mode==='room'){
   await page.waitForSelector(`#chat-message-${id(40)}`);await pause(300);
   const distance=await page.$eval(`#chat-message-${id(40)}`,n=>n.getBoundingClientRect().top-n.parentElement.getBoundingClientRect().top);
   assert.ok(Math.abs(distance)<5,`Room unread target ${width}: ${distance}`);
   // B1: 40 messages follow the first unread one, more than a page around it returns (39): that page is read, as before.
   assert.ok(historyReads.some(r=>r.around===id(40)),'more newer messages than a page around the first unread returns: history?around as before');
   assert.ok(reads.every(r=>!r.roomThrough||r.roomThrough<=80),'room prematurely marked newer history read');
   // A normal room switch and return ignores the stale cached scroll snapshot.
   anchor=null;
   /* #663: Community starts folded here (no open-start switch on this page): open it, as a member does, to reach Social. */ await page.evaluate(()=>document.querySelector('[data-sidebar-fold="community"][aria-expanded="false"]')?.click());await page.waitForSelector('a[href="/chat?room=social"]');
   await page.evaluate(()=>document.querySelector('a[href="/chat?room=social"]').click());await pause(150);
   await page.evaluate(()=>document.querySelector('a[href="/chat?room=main"]').click());await pause(250);
   assert.ok(await page.$eval(`#chat-message-${id(80)}`,n=>{const p=n.parentElement;return p.scrollHeight-p.scrollTop-p.clientHeight<5;}),'cached room reopen latest');assert.ok(reads.every(r=>!r.roomThrough||r.roomThrough<=80),'activity ahead of loaded room history was marked read');
   // B1: a room switch reads the page around the landing message only when the newest page does not hold it.
   const socialList=()=>page.evaluateHandle(()=>[...document.querySelectorAll('[role="log"]')].find(n=>n.querySelector('[id^="chat-message-31000000"]')&&n.getBoundingClientRect().width>0));
   const landing=async n=>{const log=await socialList();return page.evaluate((log,id)=>{const row=document.getElementById(`chat-message-${id}`);if(!log||!row)return null;const rows=[...log.querySelectorAll('[id^="chat-message-31000000"]')].map(r=>Number(r.id.slice(-12)));return {top:Math.round(row.getBoundingClientRect().top-log.getBoundingClientRect().top),fromBottom:Math.round(log.scrollHeight-log.scrollTop-log.clientHeight),unreadStart:row.hasAttribute('data-unread-start'),first:rows[0],last:rows.at(-1),rows:rows.length};},log,sid(n));};
   const atBottom=async()=>{const log=await socialList();return page.evaluate(log=>log?Math.round(log.scrollHeight-log.scrollTop-log.clientHeight):null,log);};
   const toSocial=async()=>{historyReads.length=0;await page.evaluate(()=>document.querySelector('a[href="/chat?room=social"]').click());};
   const toMain=async()=>{socialAnchor=null;delay=0;historyDelay=0;await page.evaluate(()=>document.querySelector('a[href="/chat?room=main"]').click());await page.waitForFunction(id=>{const row=document.getElementById(`chat-message-${id}`);return row&&row.getBoundingClientRect().width>0;},{},id(80));await pause(250);};
   const arounds=()=>historyReads.filter(r=>r.room==='social'&&r.around).map(r=>r.around);
   const shown=n=>page.waitForFunction(id=>{const row=document.getElementById(`chat-message-${id}`);return row&&row.getBoundingClientRect().width>0&&!row.closest('[data-positioning]');},{},sid(n));
   const landings={};socialSwitch=true; // from here SOCIAL answers with its own 120 messages
   // (a) Target in the newest page, which answers before the landing spot, with no more newer messages (30) than a
   // page around it returns (39): one request, no page around it.
   socialAnchor=sid(90);delay=250;await toSocial();await shown(90);await pause(400);
   landings.inPage=await landing(90);
   assert.deepEqual(arounds(),[],'landing message already loaded: no history?around');
   assert.ok(Math.abs(landings.inPage.top)<5&&landings.inPage.unreadStart,`opens at the first unread, already loaded ${width}: ${JSON.stringify(landings.inPage)}`);
   assert.deepEqual([landings.inPage.first,landings.inPage.last],[41,120],'the newest page stays as it is');
   await toMain();
   // (a2) Target in the newest page with more newer messages (50) than a page around it returns: that page is read,
   // and the room lands as it always has (messages 30-109, "Newer messages" below them).
   socialAnchor=sid(70);delay=250;await toSocial();await shown(70);await pause(400);
   landings.manyNewer=await landing(70);
   assert.deepEqual(arounds(),[sid(70)],'more newer messages than the page around returns: history?around as before');
   assert.ok(Math.abs(landings.manyNewer.top)<5&&landings.manyNewer.unreadStart,`opens at the first unread, read around ${width}: ${JSON.stringify(landings.manyNewer)}`);
   assert.deepEqual([landings.manyNewer.first,landings.manyNewer.last],[30,109],'the page around the message, as before');
   await toMain();
   // (a3) Few messages after the first unread one (20): on a tall list they do not fill the screen, so the row cannot
   // reach the top. The rows from it down are the same with or without the page around it, so it sits where it did.
   socialAnchor=sid(100);delay=250;await toSocial();await shown(100);await pause(400);
   landings.fewNewer=await landing(100);
   assert.deepEqual(arounds(),[],'few newer messages, already loaded: no history?around');
   assert.ok(landings.fewNewer.unreadStart&&landings.fewNewer.last===120,`opens at the first unread near the end ${width}: ${JSON.stringify(landings.fewNewer)}`);
   await toMain();
   // (b) Unread older than the loaded window (target not in the list): the page around it is read, once.
   socialAnchor=sid(20);delay=250;await toSocial();await shown(20);await pause(400);
   landings.older=await landing(20);
   assert.deepEqual(arounds(),[sid(20)],'landing message not loaded: one history?around');
   assert.ok(Math.abs(landings.older.top)<5&&landings.older.unreadStart,`opens at an older first unread ${width}: ${JSON.stringify(landings.older)}`);
   assert.deepEqual([landings.older.first,landings.older.last],[1,80],'the page around the older message');
   await toMain();
   // (c) No unread: no page around anything; the room opens at its newest message.
   socialAnchor=null;delay=250;await toSocial();await shown(120);await pause(400);
   assert.deepEqual(arounds(),[],'no unread: no history?around');assert.ok(await atBottom()<5,`no unread opens at the newest message ${width}`);
   await toMain();
   // (d) A room shown from the copy this page kept (LB) can show before its newest page answers, so a landing spot
   // that answers first does not wait for that page: the page around the message is read, as before.
   socialAnchor=null;await toSocial();await shown(120);await pause(250);
   anchor=id(45);delay=0;mainDelay=400;historyReads.length=0;await page.evaluate(()=>document.querySelector('a[href="/chat?room=main"]').click());
   await page.waitForFunction(id=>{const row=document.getElementById(`chat-message-${id}`);return row&&row.hasAttribute('data-unread-start')&&row.getBoundingClientRect().width>0&&!row.closest('[data-positioning]');},{},id(45));
   assert.equal(await page.$('[data-skeleton]'),null,'a kept room shows its messages while its newest page is still on the way');
   await pause(700);
   assert.deepEqual(historyReads.filter(r=>r.room==='main'&&r.around).map(r=>r.around),[id(45)],'newest page not here yet in a kept room: history?around as before');
   const kept=await page.$eval(`#chat-message-${id(45)}`,n=>Math.round(n.getBoundingClientRect().top-n.parentElement.getBoundingClientRect().top));
   assert.ok(Math.abs(kept)<5,`kept room opens at its first unread ${width}: ${kept}`);
   anchor=null;mainDelay=0;
   // (e) The landing message is deleted between the two reads, and the list hears of it: the page around it is
   // asked for and answers "gone", as before (a notice, and the room at its newest message).
   socialAnchor=sid(100);delay=500;await toSocial();
   await page.waitForFunction(id=>!!document.getElementById(`chat-message-${id}`),{},sid(100));
   gone.add(sid(100));await page.evaluate(row=>window.dispatchEvent(new CustomEvent('chat-room-event',{detail:{eventType:'UPDATE',new:{...row,removed:true,body:'Message deleted',revision:2},old:{}}})),socialMessages[99]);
   await shown(120);await pause(700);
   assert.deepEqual(arounds(),[sid(100)],'landing message deleted meanwhile: history?around asked, as before');
   assert.ok(await atBottom()<5,`a deleted landing message opens the room at its newest message ${width}`);
   assert.ok(await page.evaluate(()=>document.body.textContent.includes('Could not load your unread conversation.')),'and says so, as before');
   gone.clear();await toMain();anchor=null;
   // (f) A room not opened before on this page shows nothing until its newest page answers, so a landing spot that
   // answers first waits for that page: it holds the message, and no page around it is read.
   const fresh=async()=>{await page.goto(`http://127.0.0.1:${port}/`);await page.waitForSelector(`#chat-message-${id(80)}`);await page.evaluate(()=>document.querySelector('[data-sidebar-fold="community"][aria-expanded="false"]')?.click());await page.waitForSelector('a[href="/chat?room=social"]');await pause(300);};
   anchor=null;await fresh();
   socialAnchor=sid(90);delay=0;historyDelay=500;await toSocial();await pause(250);
   assert.ok(await page.$('[data-skeleton]'),'a room not opened before shows no messages until its newest page answers');
   await shown(90);await pause(400);landings.firstVisit=await landing(90);
   assert.deepEqual(arounds(),[],'first visit, landing message in the newest page: no history?around');
   assert.deepEqual(landings.firstVisit,landings.inPage,'first visit lands exactly as a room whose page was already here');
   // (g) The same, with an unread older than the newest page: the page around it is read, once.
   await fresh();
   socialAnchor=sid(20);delay=0;historyDelay=500;await toSocial();await shown(20);await pause(400);landings.firstVisitOlder=await landing(20);
   assert.deepEqual(arounds(),[sid(20)],'first visit, landing message older than the newest page: one history?around');
   assert.deepEqual(landings.firstVisitOlder,landings.older,'first visit lands at an older first unread exactly as before');
   socialAnchor=null;delay=0;historyDelay=0;
   console.log(`landings ${width}: ${JSON.stringify(landings)}`);
   // A notification deep link takes precedence over automatic opening.
   await page.goto(`http://127.0.0.1:${port}/#chat-message-${id(10)}`);await page.waitForSelector(`#chat-message-${id(10)}`);await pause(200);
   const visible=await page.$eval(`#chat-message-${id(10)}`,n=>{const b=n.getBoundingClientRect(),p=n.parentElement.getBoundingClientRect();return b.bottom>p.top&&b.top<p.bottom;});assert.ok(visible,'explicit room deep link');
   assert.deepEqual(errors,[]);await page.close();console.log(`PASS room ${width}: oldest unread, read boundary, cached reopen, room switch with and without the page around its landing message, explicit deep link`);continue;
  }
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent.includes('Bob')));
  const clickText=async text=>page.evaluate(t=>{const b=Array.from(document.querySelectorAll('button')).find(b=>b.textContent.includes(t));if(!b)throw Error('No button '+t);b.click();},text);
  await clickText('Bob');await page.waitForSelector(`[data-message-id="${id(80)}"]`);await pause(100);
  const top=await page.$eval(`[data-message-id="${id(80)}"]`,n=>n.getBoundingClientRect().top-n.parentElement.getBoundingClientRect().top);
  assert.ok(Math.abs(top)<5,`DM unread target ${width}: ${top}`);
  assert.ok(reads.every(r=>r.openingFinished!==false),'read before snapshot');assert.ok(reads.filter(r=>r.clientId).every(r=>Number(r.clientId.split('-').at(-1))<106),'unseen newer read');
  await clickText('Load newer messages');await page.waitForSelector(`[data-message-id="${id(155)}"]`);await clickText('Load newer messages');await page.waitForSelector(`[data-message-id="${id(160)}"]`);
  const seqs=await page.$$eval('[data-message-id]',nodes=>nodes.map(n=>Number(n.dataset.messageId.split('-').at(-1))));assert.deepEqual(seqs,Array.from({length:106},(_,i)=>55+i));
  // Cached scroll must not win on reopening a read conversation.
  await page.$eval('[data-message-id]',n=>{n.parentElement.scrollTop=0;});await page.$eval('[aria-label="Private conversation"]',n=>n.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));await page.waitForFunction(()=>!document.querySelector('[aria-label="Private conversation"]'));anchor=null;await clickText('Bob');await pause(150);
  assert.ok(await page.$eval('[data-message-id]',n=>{const p=n.parentElement;return p.scrollHeight-p.scrollTop-p.clientHeight<5;}),'cached DM reopen latest');
  // Slow opening must not move a user who has already scrolled.
  await page.$eval('[aria-label="Private conversation"]',n=>n.dispatchEvent(new KeyboardEvent('keydown',{key:'Escape',bubbles:true})));await page.waitForFunction(()=>!document.querySelector('[aria-label="Private conversation"]'));anchor=id(80);delay=200;await clickText('Bob');await page.$eval('[data-message-id]',n=>{n.parentElement.dispatchEvent(new WheelEvent('wheel',{bubbles:true}));n.parentElement.scrollTop=0;});await pause(300);
  assert.ok(await page.$eval('[data-message-id]',n=>n.parentElement.scrollTop<5),'user input cancels delayed opening');
  // A newly sent request selects its new conversation before the ACK is merged.
  // That ACK must not invalidate the still-running opening snapshot.
  anchor=null;delay=100;await clickText('New request');await page.waitForFunction(()=>document.querySelector('#dm-body')?.getAttribute('placeholder')==='Introduce yourself…');
  await page.type('#dm-body','Hello Carol');await page.keyboard.press('Enter');
  await page.waitForSelector(`[data-message-id="${id(500)}"]`);
  await page.waitForFunction(()=>document.querySelector('[aria-label="Private conversation"] [aria-busy]')?.getAttribute('aria-busy')==='false');
  await page.waitForSelector('#dm-body');await page.type('#dm-body','Conversation is usable');
  await page.waitForFunction(()=>Array.from(document.querySelectorAll('button')).some(b=>b.textContent==='Send message'&&!b.disabled));
  await page.keyboard.press('Enter');await page.waitForSelector(`[data-message-id="${id(501)}"]`);assert.equal(sent.length,2,'new request must remain usable after ACK');
  assert.deepEqual(errors,[]);await page.close();console.log(`PASS DM ${width}: snapshot before read, oldest unread, gap paging, cached reopen, user scroll, new-request ACK`);
 }
}finally{await browser.close();await new Promise(r=>server.close(r));await rm(output,{recursive:true,force:true});}
