// #668 Go Live alerts (localhost:3668, database 127.0.0.1:54868). Synthetic members only: Alice is a
// chat admin (she has the Admins room), Bob a member (he does not). No LiveKit is reached or needed:
// a broadcast is opened and closed with the database's own functions (chat_stage_broadcast_open and
// _close, what the server calls when LiveKit reports a broadcast), and the page learns of it the way
// it does in production, from its bell read. The fixture has no live transport, so the test nudges
// that read (as chat-toasts-browser.mjs does).
//  - a webinar in a room the member cannot open (Admins): Bob's bell read does not carry it and he
//    gets no alert; Alice, in another room, gets the red alert at the top, in the pop-up alerts' stack;
//  - a second webinar (Booker Stock Club): Bob gets his alert; Alice has two, stacked, first on top;
//  - the X on Alice's top alert closes only that one, and a reload does not bring it back;
//  - a webinar in the room on screen raises no alert (Alice in LB when LB goes live);
//  - Bob clicks the Stock Club alert: the room's stage opens in its own tab, that alert goes, LB's stays;
//  - LB's webinar ends: its alert goes by itself;
//  - Quad view: a webinar in a room on no pane raises the alert there too, and its X closes it.
// CHAT_SHOT_DIR saves go-live-alert.png (two alerts stacked) and go-live-alert-quad.png.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3668',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54868';
for(const url of [base,fixture])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const shots=process.env.CHAT_SHOT_DIR,scale=Number(process.env.CHAT_TIMING_SCALE||1);
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
const sql=(text,args=[])=>control('sql',{sql:text,args});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));

const LIVE=(name,room)=>`🔴 ${name} is live now. Watch live: https://chat.robbooker.com/chat?room=${room}&stage=1`;
const ENDED=name=>`The live video in ${name} has ended. The recording will follow.`;
const ROOMS={admins:['Admins','30000000-0000-4000-8000-000000000001'],club:['Booker Stock Club','30000000-0000-4000-8000-000000000002'],main:['LB','30000000-0000-4000-8000-000000000003'],rockwell:['Rockwell Webinar','30000000-0000-4000-8000-000000000004']};
const goesLive=async room=>{const [name,id]=ROOMS[room];
 const [{r}]=await sql('select public.chat_stage_broadcast_open($1::uuid,$2,$3,now(),$4) r',[id,room,LIVE(name,room),ENDED(name)]);
 assert.equal(r.posted,true,`${room}: the broadcast is on record`);};
const ends=async room=>{const [name,id]=ROOMS[room];const [{r}]=await sql('select public.chat_stage_broadcast_close($1::uuid,$2,now()) r',[id,ENDED(name)]);assert.equal(r,true,`${room}: the broadcast is closed`);};

await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");
const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
const errors=[];
const newPage=async()=>{const context=await browser.createBrowserContext(),page=await context.newPage();page.setDefaultTimeout(60000*scale);
 page.on('pageerror',e=>errors.push(e.message));await page.setViewport({width:1440,height:900});return page;};
const shot=async(page,name)=>{if(!shots)return;await page.addStyleTag({content:'nextjs-portal{display:none!important}'});await page.screenshot({path:`${shots}/${name}.png`});};
const alerts=page=>page.$$eval('[data-go-live-alert]',els=>els.map(e=>e.getAttribute('data-go-live-alert')));
const nudge=page=>page.evaluate(()=>window.dispatchEvent(new Event('chat-activity-refresh')));
// Waits until the alerts on screen are exactly `rooms`, in that order, nudging the bell read.
const shows=async(page,rooms,what)=>{for(let waited=0;;waited+=400){const now=await alerts(page);if(JSON.stringify(now)===JSON.stringify(rooms))return;
 assert(waited<30000*scale,`timed out: ${what} (on screen: ${JSON.stringify(now)})`);await nudge(page);await sleep(400);}};
// For "no alert": several fresh bell reads land, and the alerts are still exactly `rooms`.
const stays=async(page,rooms,what)=>{for(let i=0;i<6;i++){await nudge(page);await sleep(500);assert.deepEqual(await alerts(page),rooms,`did not stay so: ${what}`);}};
const live=page=>page.evaluate(async()=>(await (await fetch('/api/chat/activity?why=test')).json()).live);
const room=async(page,slug,name)=>{await page.goto(`${base}/chat?room=${slug}`);await page.waitForSelector(`textarea[aria-label="Message ${name}"]`,{visible:true});await page.waitForSelector('[role="status"][data-chat-toasts]');};
try{
 const a=await newPage(),b=await newPage();
 await signIn(a,base,'alice@example.test',{composer:'textarea[aria-label="Message Social"]',next:'/chat?room=social',timeout:90000*scale});
 await signIn(b,base,'bob@example.test',{composer:'textarea[aria-label="Message Social"]',next:'/chat?room=social',timeout:90000*scale});
 for(const page of [a,b])await page.waitForSelector('[role="status"][data-chat-toasts]');
 assert.deepEqual(await live(a),[],'nothing is live yet (Alice)');assert.deepEqual(await live(b),[],'nothing is live yet (Bob)');
 await stays(b,[],'no alert while nothing is live');

 // A webinar in Admins: Alice can open the room, Bob cannot.
 await goesLive('admins');
 await shows(a,['admins'],'Alice, in Social, gets the alert for Admins');
 assert.deepEqual(await live(a),[{id:ROOMS.admins[1],room:'admins'}]);
 assert.deepEqual(await live(b),[],'the server sends Bob nothing about a room he cannot open');
 assert(!JSON.stringify(await b.evaluate(async()=>(await fetch('/api/chat/activity?why=test&lists=1')).json())).includes(ROOMS.admins[1]),'Bob\'s bell read never carries the Admins broadcast');
 await stays(b,[],'no alert for a room Bob cannot open');
 const card=await a.$eval('[data-go-live-alert="admins"]',e=>({text:e.innerText.replace(/\s+/g,' ').trim(),inStack:!!e.closest('[data-chat-toasts]'),href:e.querySelector('a').getAttribute('href'),close:e.querySelector('button').getAttribute('aria-label'),
  background:getComputedStyle(e).backgroundColor,top:e.getBoundingClientRect().top,right:innerWidth-e.getBoundingClientRect().right}));
 assert.match(card.text,/^LIVE Admins is live now Watch live/,'it says which room is live');
 assert(card.inStack,'it sits in the pop-up alerts\' own stack');
 assert.equal(card.background,'rgb(217, 45, 32)','it is red (the Unread DMs button\'s red)');
 assert(card.top<200&&card.right<60,`it is at the top right of the screen (${card.top}, ${card.right})`);
 assert.equal(card.href,'/chat?room=admins&stage=1');assert.equal(card.close,'Close the Admins live alert');
 console.log('PASS access: the admin gets the alert; the member without the room gets no alert and no data');

 // A second webinar, in a room both can open: Bob gets his, Alice has two stacked.
 await goesLive('club');
 await shows(b,['club'],'Bob, in Social, gets the alert for Booker Stock Club');
 await shows(a,['admins','club'],'Alice has two alerts, the first to start on top');
 const tops=await a.$$eval('[data-go-live-alert]',els=>els.map(e=>{const r=e.getBoundingClientRect();return [r.top,r.bottom];}));
 assert(tops[0][1]<=tops[1][0],`the two alerts do not cover each other: ${JSON.stringify(tops)}`);
 // It stays: no timer takes it away (the short pop-ups go after 6 seconds).
 await sleep(7000);assert.deepEqual(await alerts(a),['admins','club'],'the alerts stay until closed');
 await shot(a,'go-live-alert');

 // The X on the top one closes only that one; a reload does not bring it back.
 await a.click('[data-go-live-alert="admins"] button');
 await shows(a,['club'],'closing the top alert leaves the other');
 await stays(a,['club'],'the closed alert does not return while its webinar is still live');
 await room(a,'main','LB');
 await shows(a,['club'],'after a reload: the closed alert stays closed, the open one is shown again');
 console.log('PASS two live at once stack; each X closes only its own; a closed alert stays closed after a reload');

 // A webinar in the room on screen raises no alert (Alice is in LB); Bob, in Social, gets it.
 await goesLive('main');
 await shows(b,['club','main'],'Bob has two alerts');
 assert.deepEqual((await live(a)).map(x=>x.room),['admins','club','main'],'Alice\'s read lists LB');
 await stays(a,['club'],'no alert for the room Alice is looking at');
 console.log('PASS no alert for the room on screen');

 // Clicking goes to the webinar (the room's stage, in its own tab) and clears only that alert.
 const opened=browser.waitForTarget(t=>t.url().includes('/chat?room=club&stage=1'),{timeout:30000*scale});
 await b.click('[data-go-live-alert="club"] a');
 const stage=await (await opened).page();
 assert.equal(new URL((await opened).url()).pathname+new URL((await opened).url()).search,'/chat?room=club&stage=1','the Stock Club stage opened');
 await stage?.close().catch(()=>{});
 await shows(b,['main'],'the clicked alert goes, the other stays');
 await stays(b,['main'],'the clicked alert does not return');
 console.log('PASS clicking opens the webinar and clears only that alert');

 // The webinar ends: its alert goes by itself.
 await ends('main');
 await shows(b,[],'the alert goes when the webinar ends');
 assert.deepEqual((await live(b)).map(x=>x.room),['club'],'only the Stock Club is still live for Bob');
 console.log('PASS the alert disappears when the broadcast ends');

 // A multi-view screen: the alert shows there too, for a room on no pane, and its X closes it.
 await b.goto(`${base}/chat/quad`);
 await b.waitForSelector('[data-go-live-alerts]');
 await b.waitForFunction(()=>document.querySelectorAll('textarea[aria-label^="Message "]').length>=2);
 const panes=await b.$$eval('main[data-chat-view][data-room]',els=>els.map(e=>e.getAttribute('data-room')));
 assert(!panes.includes('rockwell'),`Rockwell Webinar is on no pane: ${panes}`);
 await stays(b,[],'in Quad view: nothing for the Stock Club alert Bob already clicked');
 await goesLive('rockwell');
 await shows(b,['rockwell'],'the alert shows in Quad view');
 const quad=await b.$eval('[data-go-live-alert="rockwell"]',e=>({text:e.innerText.replace(/\s+/g,' ').trim(),background:getComputedStyle(e).backgroundColor,top:e.getBoundingClientRect().top,bottom:e.getBoundingClientRect().bottom,middle:(e.getBoundingClientRect().left+e.getBoundingClientRect().right)/2-innerWidth/2}));
 assert.match(quad.text,/^LIVE Rockwell Webinar is live now/);assert.equal(quad.background,'rgb(217, 45, 32)');
 const paneTop=await b.$eval('main[data-chat-view][data-room]',e=>e.closest('section')?.getBoundingClientRect().top??e.getBoundingClientRect().top);
 assert(quad.top<20&&Math.abs(quad.middle)<2,`at the top centre of Quad view (${quad.top}, ${quad.middle})`);
 assert(quad.bottom<=paneTop+1,`one alert covers no pane (${quad.bottom} <= ${paneTop})`);
 await shot(b,'go-live-alert-quad');
 await b.click('[data-go-live-alert="rockwell"] button');
 await shows(b,[],'the X closes it in Quad view');
 await stays(b,[],'and it stays closed');
 console.log('PASS the alert shows in a multi-view screen');

 assert.deepEqual(errors,[]);
 console.log('PASS Go Live alerts');
}finally{await browser.close();}
