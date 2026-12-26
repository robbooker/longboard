// Clarity ("Make clearer" in the Liz <-> Rob DM): the actual PublicChat and DM screen in Chromium,
// with synthetic, in-memory API responses. Never reaches a model, a database or production.
//
// Checks: a DM the server does not offer Clarity for (404) has no Dictate or Make clearer in its
// + menu; the DM it is offered for has both, Make clearer greyed out until there is a draft; a
// message sent earlier shows "My original" with what was first written, to its sender only;
// Make clearer shows "Reviewing…" and "Cancel review" above the composer, then the review panel
// (intent, the note that something needs clarifying, the suggestion, why it changed); Regenerate
// asks again; "Send suggestion" sends the suggestion with the original beside it; "Send my
// original" sends the draft as written; a failed review shows its error and leaves the draft
// alone; a cancelled review never opens; nothing is ever sent without a click on a send button.
//
// Usage: node scripts/tests/chat-clarity-browser.mjs [--shots <dir>]
import {build} from 'esbuild';
import {createServer} from 'node:http';
import {mkdtemp,readFile,rm} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import puppeteer from 'puppeteer';
const args=process.argv.slice(2),shots=args.includes('--shots')?args[args.indexOf('--shots')+1]:null;
const root=new URL('../../',import.meta.url).pathname,dir=await mkdtemp(join(tmpdir(),'clarity-test-'));
const member={id:'11111111-1111-4111-8111-111111111111',display_name:'Alice',accepts_requests:true};
const conversations=['Bob','Liz'].map((name,i)=>({id:`22222222-2222-4222-8222-22222222222${i}`,otherId:`33333333-3333-4333-8333-33333333333${i}`,otherName:name,status:'accepted',incoming:false,blockedByMe:false,unavailable:false,unread:0,lastBody:`Hello from ${name}`,updatedAt:new Date().toISOString()}));
const [bob,liz]=conversations;
const roomState={isOpen:true,notice:null,pausedAt:null,updatedAt:new Date().toISOString()};
const rooms=['main','social'];
const dms=Object.fromEntries(conversations.map(c=>[c.id,[{id:randomUUID(),seq:1,sender_id:c.otherId,body:`Hello from ${c.otherName}`,created_at:new Date(Date.now()-120000).toISOString()}]]));
// A message Alice sent Liz earlier through a review: only Alice is ever handed its original.
const earlier={id:randomUUID(),seq:2,sender_id:member.id,body:'Please send me the March report by Friday.',created_at:new Date(Date.now()-60000).toISOString()};
dms[liz.id].push(earlier);
const originals=[{message_id:earlier.id,original_body:'report??',suggested_body:earlier.body,intent:'Ask for the March report.',why_changed:'Says which report and by when.',ambiguity_note:null,used_suggestion:true,created_at:earlier.created_at}];
const activity={mentions:[],dms:[],mentionCount:0,dmCount:0,mentionThrough:0,dmThrough:0,roomCounts:{},roomThrough:{},roomMessageCounts:{},roomMessageThrough:{}};
const clarityReads=[],transforms=[],sends=[];
// The review answers slowly enough for "Reviewing…" to be seen; `failNext` makes one review fail.
let reviewMs=2000,failNext=false;
await build({stdin:{contents:`import React from 'react';import {createRoot} from 'react-dom/client';import PublicChat from './components/chat/PublicChat';createRoot(document.getElementById('root')).render(<PublicChat accountId="test-account" bootstrap={${JSON.stringify({accountId:'test-account',room:'main',member,roomState,messages:[],reactions:[],counts:{},featureChannel:false})}} allowedRooms={${JSON.stringify(rooms)}} serverSession={false} room="main" popout={false} fontVariableClass="" appVersion="test"/>);`,resolveDir:root,loader:'tsx'},bundle:true,platform:'browser',jsx:'automatic',outfile:join(dir,'bundle.js'),define:{'process.env.NODE_ENV':'"development"','process.env':'{}'},plugins:[{name:'test-platform',setup(b){
 b.onResolve({filter:/^(next\/(link|image|dynamic|navigation)|@\/lib\/supabase\/client)$/},a=>({path:a.path,namespace:'mock'}));
 b.onLoad({filter:/.*/,namespace:'mock'},a=>({loader:'tsx',resolveDir:root,contents:a.path==='next/dynamic'?`import React from 'react';export default function dynamic(load){const C=React.lazy(load);return props=><React.Suspense fallback={<p>Loading…</p>}><C {...props}/></React.Suspense>;}`:a.path==='next/navigation'?`export const useRouter=()=>({push:url=>location.href=url,refresh:()=>{}});export const useSearchParams=()=>new URLSearchParams(location.search);export const usePathname=()=>location.pathname;`:a.path.includes('supabase')?`export function createClient(){const channel={on(){return this},subscribe(cb){cb?.('SUBSCRIBED');return this},track:async()=>{},presenceState:()=>({})};return {channel:()=>channel,removeChannel:()=>{},auth:{onAuthStateChange:()=>({data:{subscription:{unsubscribe(){}}}})}}}`:`import React from 'react';export default function Component({children,unoptimized,fill,priority,scroll,...props}){return React.createElement(${a.path==='next/link'?"'a'":"'img'"},props,children);}`}));
}}]});
function read(path){const u=new URL(path,'http://localhost');
 if(u.pathname==='/api/chat/history')return {messages:[],reactions:[],hasMore:false};
 if(u.pathname==='/api/chat/thread-counts')return {counts:{}};
 if(u.pathname==='/api/chat/opening')return {messageId:null,readThrough:0};
 if(u.pathname==='/api/chat/inbox'){const id=u.searchParams.get('conversation');return id?{messages:dms[id]||[],hasMore:false}:{conversations};}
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
 if(u.pathname==='/chat'){res.setHeader('Content-Type','text/html');return res.end('<!doctype html><meta name="viewport" content="width=device-width,initial-scale=1"><style>*{box-sizing:border-box}body{margin:0}</style><link rel="stylesheet" href="/bundle.css"><div id="root"></div><script src="/bundle.js"></script>');}
 if(['/bundle.js','/bundle.css'].includes(req.url)){res.setHeader('Content-Type',req.url.endsWith('css')?'text/css':'text/javascript');return res.end(await readFile(join(dir,req.url.slice(1))));}
 if(req.url==='/chat-sw.js'){res.setHeader('Content-Type','text/javascript');return res.end('');}
 // Whether Clarity is offered in this DM: the server's answer, 404 for every DM but Liz's.
 if(u.pathname==='/api/chat/clarity'){const id=u.searchParams.get('conversation');clarityReads.push(id);return id===liz.id?send({enabled:true,sender:'Rob',recipient:'Liz',originals}):send({enabled:false},404);}
 if(req.method!=='POST')return send(read(req.url));
 let raw='';for await(const chunk of req)raw+=chunk;const body=JSON.parse(raw||'{}');
 if(req.url==='/api/chat/updates')return send({results:body.paths.map(path=>({path,status:200,data:read(path)}))});
 if(req.url==='/api/chat/message-reactions')return send({messages:{}});
 if(req.url==='/api/chat/clarity/transform'){
  transforms.push(body);const fail=failNext;failNext=false;await pause(reviewMs);
  if(fail)return send({error:'The review is busy. Try again.'},503);
  return send({result:{intent:'Ask Liz for the report.',suggestedMessage:`Clear v${body.variant}: ${body.draft}`,whyChanged:'Says what is needed.',ambiguityDetected:body.variant===0,ambiguityNote:body.variant===0?'Which report?':null}});
 }
 if(req.url==='/api/chat/inbox'&&body.action==='send'){sends.push(body);const message={id:randomUUID(),sender_id:member.id,body:body.body,seq:dms[body.target].length+1,client_id:body.clientId,created_at:new Date().toISOString()};dms[body.target].push(message);if(body.clarity)originals.unshift({message_id:message.id,original_body:body.clarity.original,suggested_body:body.clarity.suggested,intent:body.clarity.intent,why_changed:body.clarity.whyChanged,ambiguity_note:body.clarity.ambiguityNote,used_suggestion:body.clarity.usedSuggestion,created_at:message.created_at});return send({message});}
 return send({});
});
await new Promise(r=>server.listen(0,'127.0.0.1',r));const base=`http://127.0.0.1:${server.address().port}`;
let browser;
try{
 browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
 const p=await browser.newPage(),errors=[];p.on('pageerror',e=>{errors.push(e.message);console.log('pageerror:',e.message);});
 await p.setViewport({width:1440,height:1000});
 const shot=async name=>{if(shots)await p.screenshot({path:join(shots,`${name}.png`)});};
 const until=async(check,what)=>{for(let i=0;i<200;i++){if(check())return;await pause(50);}assert.fail(`timed out waiting for ${what}`);};
 const box='textarea[placeholder="Write a private message…"]',review='section[aria-label="Review before sending"]',menu='[aria-label="Message additions"]';
 const openDm=async c=>{const before=clarityReads.length;await p.goto(`${base}/chat?dm=${c.id}`);await p.waitForFunction(n=>document.querySelector('h1')?.textContent===n,{timeout:30000},c.otherName);await p.waitForSelector(box,{visible:true});await until(()=>clarityReads.slice(before).includes(c.id),`the Clarity question for ${c.otherName}`);};
 // The + menu's rows: [label, disabled].
 const openMenu=async()=>{await p.click('button[aria-label="Add to message"]');await p.waitForSelector(menu);};
 const menuRows=()=>p.$$eval(`${menu} button`,bs=>bs.map(b=>[b.textContent.trim(),b.disabled]));
 const closeMenu=async()=>{await p.click('button[aria-label="Add to message"]');await p.waitForSelector(menu,{hidden:true});};
 const pick=async label=>{const row=await p.evaluateHandle((m,l)=>[...document.querySelectorAll(`${m} button`)].find(b=>b.textContent.includes(l)),menu,label);await row.asElement().click();};
 const clickIn=async(scope,label)=>{const b=await p.evaluateHandle((s,l)=>[...document.querySelectorAll(`${s} button`)].find(b=>b.textContent.trim()===l),scope,label);await b.asElement().click();};
 const hasButton=label=>p.evaluate(l=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()===l),label);
 const type=async text=>{await p.click(box);await p.type(box,text);};
 const makeClearer=async()=>{await openMenu();await p.waitForFunction(m=>[...document.querySelectorAll(`${m} button`)].some(b=>b.textContent.includes('Make clearer')&&!b.disabled),{},menu);await pick('Make clearer');};

 // ---- A DM without Clarity: nothing of it shows ----
 await openDm(bob);
 await openMenu();
 assert.deepEqual((await menuRows()).map(r=>r[0]).filter(l=>/Dictate|Make clearer/.test(l)),[],'no Clarity rows in a DM it is not offered for');
 await closeMenu();
 assert.equal(await hasButton('My original'),false);

 // ---- The DM it is offered for ----
 await openDm(liz);
 await p.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='My original'));
 await openMenu();
 await p.waitForFunction(m=>[...document.querySelectorAll(`${m} button`)].some(b=>b.textContent.includes('Make clearer')),{},menu);
 const rows=await menuRows();
 assert.deepEqual(rows.filter(r=>/Dictate|Make clearer/.test(r[0])),[['Dictate',false],['✨ Make clearer',true]],'Dictate, and Make clearer greyed out with no draft');
 await closeMenu();
 // Nothing of Clarity's sits above the composer until a review or a dictation is under way.
 assert.equal(await p.$(review),null);assert.equal(await hasButton('Cancel review'),false);
 // What was first written, shown to its sender.
 await clickIn('article','My original');
 await p.waitForFunction(()=>document.body.textContent.includes('ONLY YOU CAN SEE THIS'));
 assert.ok(await p.evaluate(()=>document.body.textContent.includes('report??')&&document.body.textContent.includes('Says which report and by when.')),'the original and why it changed');
 await clickIn('article','Hide my original');
 await p.waitForFunction(()=>!document.body.textContent.includes('ONLY YOU CAN SEE THIS'));

 // ---- Make clearer: Reviewing…, then the review panel ----
 await type('send me report');
 await makeClearer();
 await p.waitForFunction(()=>[...document.querySelectorAll('[role="status"]')].some(e=>e.textContent.trim()==='Reviewing…'));
 assert.equal(await hasButton('Cancel review'),true,'a running review can be cancelled');
 await p.waitForSelector(review);
 assert.deepEqual(transforms.at(-1),{conversationId:liz.id,draft:'send me report',variant:0});
 assert.equal(await p.$eval(`${review} textarea`,e=>e.value),'Clear v0: send me report');
 const panel=await p.$eval(review,e=>e.textContent);
 for(const part of ['REVIEW BEFORE SENDING','Ask Liz for the report.','Needs clarifying: Which report?','Says what is needed.'])assert.ok(panel.includes(part),`the review shows "${part}"`);
 assert.equal(await p.evaluate(()=>[...document.querySelectorAll('[role="status"]')].some(e=>e.textContent.trim()==='Reviewing…')),false);
 assert.equal(await p.$eval(box,e=>e.value),'send me report','the draft is left as written');
 assert.equal(sends.length,0,'a review sends nothing by itself');
 await shot('clarity-review');
 // Regenerate asks for another version.
 await clickIn(review,'Regenerate');
 await p.waitForFunction(r=>document.querySelector(`${r} textarea`)?.value==='Clear v1: send me report',{},review);
 assert.equal(transforms.at(-1).variant,1);
 assert.equal(await p.$eval(review,e=>e.textContent.includes('Needs clarifying')),false);
 // Send suggestion: the suggestion goes, with the original beside it.
 await clickIn(review,'Send suggestion');
 await until(()=>sends.length===1,'the suggestion to be sent');
 assert.equal(sends[0].target,liz.id);assert.equal(sends[0].body,'Clear v1: send me report');
 assert.deepEqual(sends[0].clarity,{original:'send me report',suggested:'Clear v1: send me report',intent:'Ask Liz for the report.',whyChanged:'Says what is needed.',ambiguityNote:null,usedSuggestion:true});
 await p.waitForSelector(review,{hidden:true});
 await p.waitForFunction(()=>[...document.querySelectorAll('article')].some(e=>e.textContent.includes('Clear v1: send me report')));
 await p.waitForFunction(b=>document.querySelector(b)?.value==='',{},box);

 // ---- A failed review: its error, the draft untouched, no panel ----
 await type('second draft');failNext=true;
 await makeClearer();
 await p.waitForFunction(()=>[...document.querySelectorAll('p')].some(e=>e.textContent==='The review is busy. Try again.'));
 assert.equal(await p.$(review),null);assert.equal(await p.$eval(box,e=>e.value),'second draft');

 // ---- A cancelled review never opens ----
 const asked=transforms.length;
 await makeClearer();
 await p.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Cancel review'));
 await clickIn('form','Cancel review');
 await p.waitForFunction(()=>![...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Cancel review'));
 await until(()=>transforms.length===asked+1,'the cancelled review to be asked');await pause(reviewMs+400);
 assert.equal(await p.$(review),null,'the late answer of a cancelled review is dropped');
 assert.equal(await p.evaluate(()=>[...document.querySelectorAll('p')].some(e=>e.textContent==='The review is busy. Try again.')),false,'the earlier error is cleared');

 // ---- Send my original ----
 await makeClearer();await p.waitForSelector(review);
 await clickIn(review,'Send my original');
 await until(()=>sends.length===2,'the original to be sent');
 assert.equal(sends[1].body,'second draft');
 assert.equal(sends[1].clarity.usedSuggestion,false);assert.equal(sends[1].clarity.original,'second draft');assert.equal(sends[1].clarity.suggested,'Clear v0: second draft');
 await p.waitForSelector(review,{hidden:true});
 assert.deepEqual(errors,[]);
 console.log('PASS Clarity in the DM screen: hidden where the server does not offer it; Dictate and Make clearer in the + menu; My original for the sender; Reviewing and Cancel review above the composer; the review panel, Regenerate, Send suggestion and Send my original with the original beside each; a failed review and a cancelled review leave the draft alone; nothing sent without a click.');
}catch(e){console.error(e);process.exitCode=1;if(shots&&browser){const open=(await browser.pages()).at(-1);await open?.screenshot({path:join(shots,'failure.png')}).catch(()=>{});}}finally{server.closeAllConnections();await browser?.close();await new Promise(r=>server.close(r));await rm(dir,{recursive:true,force:true});}
