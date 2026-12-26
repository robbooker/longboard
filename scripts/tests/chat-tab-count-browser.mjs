// #669 Tag Notifications (localhost:3669, database 127.0.0.1:54869). Synthetic members only: Alice is
// a chat admin, Bob and Mallory are members. Bob's tab is the one watched. The fixture has no live
// transport, so the test nudges the bell's read (as chat-toasts-browser.mjs does); a broadcast is
// opened with the database's own function (as chat-go-live-alerts-browser.mjs does), no LiveKit.
//  - nothing waiting: the plain title and the app's own icon;
//  - the tab is hidden (document.hidden) and nothing nudges it: a DM arrives and the title becomes "(1) ..." with the
//    dotted icon, from the hidden tab's own numbers-only read (why=hidden-tab, lists=0; the wait is pinned short);
//    a personal tag and a webinar going live add one each, still hidden; so does a webinar in the hidden tab's own
//    room, and the hidden tab writes no "seen" for it; shown again, that one is seen and the rest still count.
//    (Without the bell counters, the plain run, the server refuses the hidden read with 503 and the count waits.)
//  - a post that tags Bob by name: +1; an untagged post, an "@everyone" post and an announcement
//    (a bell entry for everyone) change nothing;
//  - a webinar goes live in a room he can open and is not looking at: +1;
//  - going to the tagged post's room (no reload) keeps the count on the new title and reading the
//    post lowers it; closing the Go Live alert lowers it; reading the DM clears it: plain title and
//    the app's own icon again;
//  - Quad view: a Go Live alert there puts the count on its title too, and closing it takes it off.
import assert from 'node:assert/strict';
import {randomUUID} from 'node:crypto';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3669',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54869';
for(const url of [base,fixture])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const scale=Number(process.env.CHAT_TIMING_SCALE||1);
// The bell-counters variant runs with CHAT_BELL_COUNTERS=all (as production does). Without the counters a hidden tab's
// read is refused by the server (it never runs the heavy inbox read), so there the count only catches up when the tab is shown.
const counters=process.env.CHAT_BELL_COUNTERS_EXPECTED==='1';
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
const sql=(text,args=[])=>control('sql',{sql:text,args});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const LIVE=(name,room)=>`🔴 ${name} is live now. Watch live: https://chat.robbooker.com/chat?room=${room}&stage=1`;
const ENDED=name=>`The live video in ${name} has ended. The recording will follow.`;
const ROOMS={social:['Social','30000000-0000-4000-8000-000000000005'],club:['Booker Stock Club','30000000-0000-4000-8000-000000000002'],rockwell:['Rockwell Webinar','30000000-0000-4000-8000-000000000004']};
const goesLive=async room=>{const [name,id]=ROOMS[room];
 const [{r}]=await sql('select public.chat_stage_broadcast_open($1::uuid,$2,$3,now(),$4) r',[id,room,LIVE(name,room),ENDED(name)]);
 assert.equal(r.posted,true,`${room}: the broadcast is on record`);};

await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email in ('bob@example.test','mallory@example.test')");
const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
const errors=[];
const newPage=async()=>{const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(60000*scale);
 page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1440,height:900});return page;};
const api=(page,path,body)=>page.evaluate(async({path,body})=>{const r=await fetch(path,body?{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)}:undefined);return {status:r.status,data:await r.json()};},{path,body});
// The send limiter allows one message every moment or so; retry instead of sleeping before each post.
const post=async(page,room,body)=>{for(const end=Date.now()+15000*scale;;){const r=await api(page,'/api/chat',{action:'send',room,body,clientId:randomUUID()});
 if(r.status===429&&Date.now()<end){await sleep(300);continue;}assert.equal(r.status,200,JSON.stringify(r));return r.data.message.id;}};
const nudge=page=>page.evaluate(()=>window.dispatchEvent(new Event('chat-activity-refresh')));
const tab=page=>page.evaluate(()=>({title:document.title,icons:[...document.querySelectorAll('link[rel~="icon"]')].map(l=>({href:l.getAttribute('href'),type:l.getAttribute('type'),kept:l.dataset.tabCountIcon??l.dataset.tabCountOwn??null}))}));
// Waits until the tab's title is exactly `title`, nudging the bell read.
const titled=async(page,title,what)=>{for(let waited=0;;waited+=400){const now=(await tab(page)).title;if(now===title)return;
 assert(waited<30000*scale,`timed out: ${what} (title: ${JSON.stringify(now)}, wanted ${JSON.stringify(title)})`);await nudge(page);await sleep(400);}};
// For "no change": several fresh bell reads land, and the title is still `title`.
const stays=async(page,title,what)=>{for(let i=0;i<6;i++){await nudge(page);await sleep(500);assert.equal((await tab(page)).title,title,`did not stay so: ${what}`);}};
const activity=page=>page.evaluate(async()=>(await fetch('/api/chat/activity?why=test&lists=1')).json());
// The dot: every icon link carries a picture made here (the app's own icon with the red dot), and remembers the icon it stands in for.
const dotted=async(page,what)=>{await page.waitForFunction(()=>{const l=[...document.querySelectorAll('link[rel~="icon"]')];return l.length>0&&l.every(x=>x.getAttribute('href').startsWith('data:image/'));},{polling:200});
 const {icons}=await tab(page);for(const icon of icons){assert(icon.kept&&!icon.kept.startsWith('data:'),`${what}: the plain icon is remembered (${icon.kept})`);
  if(icon.href.startsWith('data:image/svg+xml,'))assert(decodeURIComponent(icon.href).includes('<circle')&&decodeURIComponent(icon.href).includes('#d92d20'),`${what}: the red dot is drawn`);
  else{assert(icon.href.startsWith('data:image/png;base64,'),`${what}: a picture`);
   // The dot's centre is the app's red.
   const rgb=await page.evaluate(src=>new Promise(done=>{const i=new Image();i.onload=()=>{const c=document.createElement('canvas');c.width=c.height=64;const p=c.getContext('2d');p.drawImage(i,0,0);done([...p.getImageData(47,17,1,1).data].slice(0,3));};i.src=src;}),icon.href);
   assert.deepEqual(rgb,[217,45,32],`${what}: the red dot is drawn`);}}};
const plainIcons=async(page,own,what)=>{for(let waited=0;;waited+=200){const now=(await tab(page)).icons;if(JSON.stringify(now)===JSON.stringify(own))return;
 assert(waited<10000*scale,`${what}: the icon links are not back as they were (${JSON.stringify(now).slice(0,300)}, wanted ${JSON.stringify(own)})`);await sleep(200);}};
try{
 const a=await newPage(),b=await newPage(),m=await newPage();
 // The hidden tab's read comes about once a minute; the test pins a short wait (it can only be shortened, lib/chatHiddenBell.ts).
 await m.evaluateOnNewDocument(()=>{try{sessionStorage.setItem('longboard-chat-hidden-bell-ms','1500');}catch{}});
 await signIn(a,base,'alice@example.test',{composer:'textarea[aria-label="Message Social"]',next:'/chat?room=social',timeout:90000*scale});
 await signIn(b,base,'mallory@example.test',{composer:'textarea[aria-label="Message Social"]',next:'/chat?room=social',timeout:90000*scale});
 await signIn(m,base,'bob@example.test',{composer:'textarea[aria-label="Message Social"]',next:'/chat?room=social',timeout:90000*scale});
 await m.bringToFront();
 await m.waitForSelector('[role="status"][data-chat-toasts]');

 // Nothing waiting: the plain title and the app's own icon.
 const SOCIAL='BOOKER · Social';
 await titled(m,SOCIAL,'the plain title with nothing waiting');
 await stays(m,SOCIAL,'no count with nothing waiting');
 const own=(await tab(m)).icons;
 assert(own.every(i=>!i.href.startsWith('data:')&&i.kept===null),`no dot with nothing waiting: ${JSON.stringify(own)}`);

 // The tab goes to the background (document.hidden, as the browser reports it for a tab that is not showing).
 // From here until it is shown again the test never nudges a read: only the hidden tab's own slow read can move the count.
 const asked=[],answered=[];m.on('request',r=>{const u=new URL(r.url());if(u.pathname==='/api/chat/activity'&&r.method()==='GET')asked.push(u.search);});
 m.on('response',r=>{const u=new URL(r.url());if(u.pathname==='/api/chat/activity'&&u.searchParams.get('why')==='hidden-tab')answered.push(r.status());});
 const show=hidden=>m.evaluate(hidden=>{Object.defineProperty(document,'hidden',{configurable:true,get:()=>hidden});Object.defineProperty(document,'visibilityState',{configurable:true,get:()=>hidden?'hidden':'visible'});document.dispatchEvent(new Event('visibilitychange'));},hidden);
 const hiddenTitle=(title,what)=>m.waitForFunction(t=>document.title===t,{polling:200,timeout:30000*scale},title).catch(async()=>assert.fail(`timed out, tab hidden: ${what} (title: ${JSON.stringify((await tab(m)).title)}, wanted ${JSON.stringify(title)}; reads: ${JSON.stringify(asked)})`));
 await sleep(1500);// reads begun while showing have landed
 await show(true);asked.length=0;
 assert.equal(await m.evaluate(()=>document.hidden&&document.visibilityState==='hidden'),true,'the tab is hidden');

 // While the tab is hidden: a DM arrives, a post tags Bob by name, and a webinar goes live in a room he can open.
 const bob=(await api(b,'/api/chat/dm-members?q=Bob')).data.members[0];
 const sent=await api(b,'/api/chat/inbox',{action:'request',target:bob.id,body:'Hi Bob, a test message.',clientId:randomUUID()});
 assert.equal(sent.status,200,JSON.stringify(sent));
 const dismissals=()=>m.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('longboard-go-live-dismissed-v1')).flatMap(k=>JSON.parse(localStorage.getItem(k)||'[]')));
 if(counters){
  // The count and the dot, without showing the tab or reloading it.
  await hiddenTitle(`(1) ${SOCIAL}`,'a DM puts (1) on the title');
  await dotted(m,'with a DM waiting, tab hidden');
  console.log('PASS hidden tab, a DM: "(1) ..." and the dotted icon, without showing or reloading the tab');
  await post(a,'main','@Bob have a look at this chart');
  await hiddenTitle(`(2) ${SOCIAL}`,'a post that tags him by name adds one');
  await goesLive('club');
  await hiddenTitle(`(3) ${SOCIAL}`,'a Go Live alert adds one');
  // A webinar in the hidden tab's own room (Social): nobody is looking at a hidden tab, so it counts too,
  // and the hidden tab writes no "seen" for it (that would close the alert in the member's other tabs).
  await goesLive('social');
  await hiddenTitle(`(4) ${SOCIAL}`,'a webinar in the hidden tab\'s own room adds one');
  await sleep(4000);// two more hidden reads
  assert.deepEqual(await dismissals(),[],'a hidden tab remembers nothing as seen or closed');
  assert.equal((await tab(m)).title,`(4) ${SOCIAL}`,'and it still counts');
  assert(answered.length>=4&&answered.every(status=>status===200),`the hidden tab's reads were answered: ${answered}`);
  console.log(`PASS hidden tab: a personal tag, a webinar going live, and a webinar in the tab's own room add one each; nothing is remembered as seen (${asked.length} numbers-only reads, no other bell read)`);
 }else{
  await post(a,'main','@Bob have a look at this chart');
  await goesLive('club');
  // No counters here: the server refuses the hidden tab's read (503, no heavy read in its place) and the count waits.
  for(let waited=0;answered.length<2;waited+=300){assert(waited<40000*scale,`the hidden tab asked at least twice: ${JSON.stringify(asked)}`);await sleep(300);}
  assert(answered.every(status=>status===503),`without the counters a hidden tab's read is refused: ${answered}`);
  assert.equal((await tab(m)).title,SOCIAL,'the count waits until the tab is shown');
  console.log(`PASS hidden tab without the counters: its read is refused (${answered.join()}), nothing heavier runs, the count waits`);
 }
 // Every read the hidden tab made was its own numbers-only one.
 assert(asked.length>=2,`the hidden tab asked for the bell's numbers: ${JSON.stringify(asked)}`);
 for(const search of asked){const q=new URLSearchParams(search);assert.equal(q.get('why'),'hidden-tab',`a hidden tab reads only as hidden-tab: ${search}`);assert.equal(q.get('lists'),'0',`a hidden tab never asks for the lists: ${search}`);}

 // The tab is shown again: the usual reads take over and the count is the same.
 // Social is on screen again, so its webinar is seen now (the usual rule): that alert goes and is remembered.
 await show(false);
 await titled(m,`(3) ${SOCIAL}`,'the count once the tab is shown: the DM, the tag and the Stock Club webinar');
 if(counters)assert.deepEqual(await dismissals(),[ROOMS.social[1]],'shown: the webinar in the room on screen is remembered as seen');
 await m.waitForFunction(()=>document.querySelector('[data-unread-dms]')?.dataset.unreadDms==='1',{polling:200});
 assert.deepEqual(await m.$$eval('[data-go-live-alert]',els=>els.map(e=>e.getAttribute('data-go-live-alert'))),['club'],'the alert counted is the one on screen');
 const hiddenReads=asked.filter(x=>x.includes('why=hidden-tab')).length;await sleep(4000);
 assert.equal(asked.filter(x=>x.includes('why=hidden-tab')).length,hiddenReads,'no hidden-tab read once the tab is shown');

 // An untagged post, an "@everyone" post, and an announcement (a bell entry for everyone): no change.
 await post(a,'main','An ordinary message with no tag');
 await post(a,'main','@everyone and @here the market is open');
 const before=(await activity(m)).mentionCount;
 await post(a,'lb-announcements','@everyone webinar at three today');
 const after=await activity(m);
 if(after.mentionCount>before)console.log('the announcement wrote Bob a bell entry (for everyone); it must not count');
 else console.log('note: the announcement room is not open to Bob in this fixture; the rule for it is unit tested');
 assert(Object.values(after.roomMessageCounts??{}).some(n=>n>0),'ordinary unread room messages are there, and do not count');
 await stays(m,`(3) ${SOCIAL}`,'untagged, @everyone and announcement posts do not change the count');
 console.log('PASS untagged, @everyone and announcement posts add nothing');

 // Go to the tagged post's room without a reload: the count stays on the new title, and seeing the post lowers it.
 await m.evaluate(()=>{const link=[...document.querySelectorAll('nav[aria-label="Chat rooms"] a')].find(l=>new URL(l.href).searchParams.get('room')==='main');if(!link)throw new Error('no LB link in the room list');link.click();});
 await m.waitForSelector('textarea[aria-label="Message LB"]',{visible:true});
 const LB='BOOKER · LB';
 await m.waitForFunction(t=>/^\(\d+\) /.test(document.title)&&document.title.endsWith(t),{polling:100},LB);
 assert(!/^\(\d+\) \(/.test((await tab(m)).title),'never two counts');
 await titled(m,`(2) ${LB}`,'seeing the tagged post takes one off');
 await dotted(m,'still waiting after the room change');
 // The X on the Go Live alert takes one off.
 await m.click('[data-go-live-alert="club"] button');
 await titled(m,`(1) ${LB}`,'closing the Go Live alert takes one off');
 // Reading the DM clears it: the plain title and the app's own icon.
 await m.evaluate(()=>{const s=document.querySelector('[data-unread-dms]');s?.click();});
 const list='aside[aria-label="Private conversations"]';
 await m.waitForFunction(l=>[...document.querySelectorAll(`${l} button`)].some(x=>x.textContent.includes('Mallory')&&x.checkVisibility()),{polling:200},list);
 await m.evaluate(l=>[...document.querySelectorAll(`${l} button`)].find(x=>x.textContent.includes('Mallory')&&x.checkVisibility()).click(),list);
 await m.waitForFunction(()=>!/^\(/.test(document.title),{polling:200});
 await stays(m,(await tab(m)).title,'nothing waiting: no count');
 assert(!(await tab(m)).title.startsWith('('),'the title is plain again');
 await plainIcons(m,own,'with nothing waiting');
 console.log('PASS seeing the post, closing the alert and reading the DM each take one off; at zero the title and icon are plain');

 // Quad view: the count is on its title too.
 await m.goto(`${base}/chat/quad`);
 await m.waitForSelector('[data-go-live-alerts]');
 await m.waitForFunction(()=>document.querySelectorAll('textarea[aria-label^="Message "]').length>=2);
 const QUAD='BOOKER · Quad View';
 await stays(m,QUAD,'Quad view, nothing waiting');
 const panes=await m.$$eval('main[data-chat-view][data-room]',els=>els.map(e=>e.getAttribute('data-room')));
 assert(!panes.includes('rockwell'),`Rockwell Webinar is on no pane: ${panes}`);
 await goesLive('rockwell');
 await titled(m,`(1) ${QUAD}`,'a Go Live alert in Quad view');
 await dotted(m,'Quad view');
 await m.click('[data-go-live-alert="rockwell"] button');
 await titled(m,QUAD,'closing it in Quad view');
 await plainIcons(m,own,'Quad view');
 console.log('PASS the count shows on a multi-view screen');

 assert.deepEqual(errors,[]);
 console.log('PASS the browser tab count');
}finally{await browser.close();}
