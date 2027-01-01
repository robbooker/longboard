// Actual shared badge + actual room row and CSS; non-badge row services are stubbed.
import {build} from 'esbuild';import puppeteer from 'puppeteer';import {createServer} from 'node:http';import {resolve} from 'node:path';import assert from 'node:assert/strict';
const root=process.cwd();
const source=`import React from 'react';import{createRoot}from'react-dom/client';import Row from './components/chat/RoomMessageRow';import{MemberPictureProvider}from'./components/chat/MemberPictureView';
const combos=[['club'],['ic'],['club','mastermind','boardroom','club','founding','triple'],[],undefined,['UNKNOWN'],['bot','club'],['inner'],['LB','SS']];
const base={room:'social',memberId:'self',guestId:'self',themeReady:true,isAdmin:false,roomPaused:false,readOnlyAnnouncement:false,replyCount:0,replyOpen:false,reactionsActive:false,mentionNames:[],onPrivateMessage:()=>window.clicked=true,onReply:()=>{},onEdited:()=>{},onDeleted:()=>{}};
function App(){return <MemberPictureProvider><main>{combos.map((memberships,i)=><section key={i} data-case={i}><Row {...base} continued={i===7} message={{id:String(i),member_id:'other',guest_id:'other',author_label:'A longer member name',body:'Message text',created_at:'2026-09-21T12:00:00Z',memberships}}/></section>)}<div data-bot><Row {...base} message={{id:'bot',member_id:null,guest_id:null,bot_slug:'buddy',author_label:'Buddy',body:'Bot',created_at:'2026-09-21T12:00:00Z',memberships:['mastermind']}}/></div></main></MemberPictureProvider>};createRoot(document.getElementById('root')).render(<App/>);`;
const bundle=await build({stdin:{contents:source,loader:'tsx',resolveDir:root},bundle:true,write:false,outdir:resolve(root,'.badges-fixture'),jsx:'automatic',alias:{'@':root},loader:{'.module.css':'local-css'},define:{'process.env.NODE_ENV':'"development"'},plugins:[{name:'row-service-stubs',setup(b){b.onResolve({filter:/^\.\/(MessageActions|MessageReactions|ChatAttachments|BuddyStatus|ChatMessageBody)$/},a=>({path:a.path,namespace:'stub'}));b.onLoad({filter:/.*/,namespace:'stub'},()=>({contents:'export default function Stub(){return null};export function ChatAttachments(){return null};export function openRowReactionPicker(){}',loader:'js'}));}}]});
const js=bundle.outputFiles.find(f=>f.path.endsWith('.js')).contents,css=bundle.outputFiles.find(f=>f.path.endsWith('.css')).contents;
const server=createServer((req,res)=>{res.setHeader('Content-Type',req.url==='/bundle.js'?'text/javascript':req.url==='/bundle.css'?'text/css':'text/html');res.end(req.url==='/bundle.js'?js:req.url==='/bundle.css'?css:'<meta name="viewport" content="width=device-width,initial-scale=1"><link rel="stylesheet" href="/bundle.css"><style>body{margin:0}main{padding:12px;--chat-text:#eee;--chat-muted:#aaa;--chat-panel:#123;--chat-border:#567;background:#123}button{color:inherit}</style><div id="root"></div><script src="/bundle.js"></script>');});await new Promise(r=>server.listen(0,'127.0.0.1',r));
const browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox','--enable-unsafe-swiftshader']});const p=await browser.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
try{for(const width of [320,360,390,1100]){await p.setViewport({width,height:844,hasTouch:width<500});await p.goto(`http://127.0.0.1:${server.address().port}`);await p.waitForSelector('[data-membership]');
 for(const [n,want] of [[0,['club']],[1,['ic']],[2,['mastermind']],[3,[]],[4,[]],[5,[]],[6,['bot']],[7,[]],[8,[]]])
   assert.deepEqual(await p.$$eval(`[data-case="${n}"] [data-membership]`,els=>els.map(e=>e.dataset.membership)),want);
 assert.equal(await p.$$eval('[data-bot] [data-membership]',e=>e.length),0);
 const info=await p.$eval('[data-case="2"] button[title]',e=>({text:e.textContent,title:e.title}));
 assert.equal(info.text,'A longer member name');
 assert.equal(info.title,'View A longer member name’s profile picture');
 const badge='[data-case="2"] [data-membership]',card='dialog[data-member-badges][open]';
 assert.equal(await p.$eval(badge,b=>b.getAttribute('aria-label')),'A longer member name: ShortScout Mastermind');
 assert.equal(await p.$eval(badge+' path',e=>e.getAttribute('fill')),'#7a2358');
 const [withBadge,without]=await p.$$eval('[data-case="2"] article,[data-case="3"] article',els=>els.map(e=>{
   const r=e.getBoundingClientRect(),t=e.querySelector('time').getBoundingClientRect();
   return [r.height,t.left,t.top-r.top];
 }));
 assert.deepEqual(withBadge,without,'badge keeps row height and time position');
 const box=await (await p.$(badge)).boundingBox();assert.ok(box.width>=40&&box.height>=40);
 if(width<500){
   await p.touchscreen.touchStart(box.x+20,box.y+20);
   await p.touchscreen.touchMove(box.x+20,box.y-30);
   await p.touchscreen.touchEnd();
   assert.equal(await p.$(card),null);
   // A tap while the swipe is still gliding only stops it, as on any phone.
   await new Promise(r=>setTimeout(r,500));
   await p.tap(badge);
 }else{await p.focus(badge);await p.keyboard.press('Enter');}
 await p.waitForSelector(card);
 assert.equal(await p.$eval(card+' h3',e=>e.textContent),'ShortScout Mastermind');
 assert.equal(await p.$eval(card+' p',e=>e.textContent),'A member of the ShortScout Mastermind.');
 assert.deepEqual(await p.$$eval(card+' [aria-pressed]',els=>els.map(e=>e.getAttribute('aria-label'))),
 ['ShortScout Mastermind','Longboard Boardroom','Booker Stock Club','Founding Member','Triple Threat']);
 if(width===1100){
   const pin=await p.waitForSelector(card+' canvas',{visible:true});
   const {x,y,width:w,height:h}=await pin.boundingBox();
   await p.mouse.move(x+w/2,y+h/2);
   await p.mouse.down(); // Hold the opening turn still for both pictures.
   const before=await pin.screenshot();
   await p.mouse.move(x+w/2+56,y+h/2+16,{steps:5});
   assert.notDeepEqual(await pin.screenshot(),before,'drag rotates the pin');
   await p.mouse.up();
 }
 await p.click(card+' [aria-label="Founding Member"]');
 await p.waitForFunction(()=>document.querySelector('dialog[open] h3')?.textContent==='Founding Member');
 await p.keyboard.press('Escape');await p.waitForSelector(card,{hidden:true});
 await p.waitForFunction(sel=>document.activeElement===document.querySelector(sel),{},badge);
 if(width===1100){
   await p.waitForSelector('dialog[data-member-badges] canvas',{hidden:true});
   await p.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 }
 await p.click(badge);await p.waitForSelector(card);
 if(width===1100){
   await p.waitForSelector(card+' svg[width="160"]',{visible:true});
   await p.evaluate(()=>new Promise(resolve=>requestAnimationFrame(()=>requestAnimationFrame(resolve))));
   assert.equal(await p.$(card+' canvas'),null,'reduced motion keeps the flat badge');
 }
 await p.mouse.click(2,2);await p.waitForSelector(card,{hidden:true});
 await p.waitForFunction(sel=>document.activeElement===document.querySelector(sel),{},badge);
 assert.ok(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),'no page horizontal overflow');await p.click('[data-case="2"] button[title]');await p.waitForSelector('dialog[data-member-picture-view][open]');assert.equal(await p.$eval('dialog[data-member-picture-view] h2',e=>e.textContent),'A longer member name');
 assert.equal(await p.evaluate(()=>window.clicked),undefined,'the name alone no longer starts a message');await p.evaluate(()=>[...document.querySelectorAll('dialog[data-member-picture-view] button')].find(b=>b.textContent==='Message privately').click());assert.equal(await p.evaluate(()=>window.clicked),true);
 // A bot's name and tile open the view too, with no way to message it.
 await p.click('[data-bot] button[data-picture-view]');await p.waitForSelector('dialog[data-member-picture-view][open]');assert.deepEqual(await p.$$eval('dialog[data-member-picture-view] button',b=>b.map(e=>e.textContent||e.getAttribute('aria-label'))),['Close']);assert.equal(await p.$eval('dialog[data-member-picture-view] [data-avatar]',e=>e.dataset.avatar),'initials');await p.keyboard.press('Escape');await p.waitForSelector('dialog[data-member-picture-view]',{hidden:true});
}assert.deepEqual(errors,[]);console.log('PASS actual room row/shared badge browser: one top badge, ordered card, focus, scrolling, bot suppression, placement, colors, the name opens the picture view (Message privately inside; a bot has none), no overflow at 320/360/390/1100.');}finally{await browser.close();server.close();}
