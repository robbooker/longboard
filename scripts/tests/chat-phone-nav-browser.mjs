// UI-PHONE-NAV: on a phone the room and DM list is the home screen; a conversation opens over it
// with back, a centered title and one info sheet. Run against chat-mobile-fixture.mjs (see
// docs/chat-mobile-replies.md): `node scripts/tests/chat-mobile-fixture.mjs`, then a dev server on 3204.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
const base=process.env.CHAT_TEST_URL||'http://localhost:3204';
const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
 const nav='nav[aria-label="Chat rooms"]',room='section[aria-label="Rob Booker Chat"]',composer='textarea[aria-label="Message LB"]';
 const back='button[aria-label="Back to all chats"]',info='button[aria-label="Room info"]';
 const pause=ms=>new Promise(r=>setTimeout(r,ms));
 // "Showing" means visible and not covered: the list and the conversation swap visibility.
 const shows=selector=>page.waitForFunction(s=>{const e=document.querySelector(s);if(!e)return false;const r=e.getBoundingClientRect();return getComputedStyle(e).visibility==='visible'&&r.width>0&&r.left>=0&&r.left<innerWidth/2;},{timeout:15000},selector);
 // The list and its top bar are in the server's drawing, and no row moves when the page's script arrives
 // (chat-phone-list-steady measures that); the conversation under the list turns inert once the script has
 // run, which is when a tap is answered.
 const listShows=async()=>{await shows(nav);await page.waitForSelector(`${nav} h1`);await page.waitForFunction(r=>document.querySelector(r).inert,{},room);};
 const conversationShows=async()=>{await shows(room);await page.waitForFunction(n=>document.querySelector(n).inert&&getComputedStyle(document.querySelector(n)).visibility==='hidden',{},nav);};
 // #666: after the swipe back, the tap on the Direct messages heading sometimes left it folded (the wait
 // for Bob then ran out). That heading is at the foot of the list: it is the one tap here that has to
 // scroll the list a long way first, and page.tap scrolled, took the middle of the button and touched
 // at once. Measured: when the list moves by 30 px while the finger is down, the click goes to what is
 // under the finger by then and the heading stays as it was; when it moves between the aim and the
 // touch, the finger comes down beside the heading (the same wait runs out).
 // So: scroll, wait until the target has stood still for two frames, then touch. The page says what
 // the finger came down on: on something else, the finger is lifted without a tap and aimed again, as
 // a person looks before pressing. And the tap must bring its click to the target, or the test stops
 // here and says where the click went (a tap that lands and does nothing is a fault to look at, and
 // this says which one, where the old helper left a 30-second wait and no clue).
 const tap=async selector=>{
  await page.waitForSelector(selector,{visible:true});const target=await page.$(selector),touch=await page.createCDPSession();
  try{
   for(let tries=0;;tries++){
    await target.scrollIntoView();
    await target.evaluate(async e=>{const at=()=>{const r=e.getBoundingClientRect();return `${r.x},${r.y},${r.width},${r.height}`;};for(let last='',i=0;i<120;i++){const now=at();if(now===last)return;last=now;await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);}throw Error('the tap target kept moving');});
    const {x,y}=await target.clickablePoint();
    await target.evaluate(e=>{const seen=window.phoneNavTap={landed:null,clicked:null,top:e.getBoundingClientRect().top};addEventListener('touchstart',event=>{seen.landed=e.contains(event.target)||String(event.target.outerHTML).slice(0,160);},{capture:true,once:true,passive:true});addEventListener('click',event=>{seen.clicked=e.contains(event.target)||`${String(event.target.outerHTML).slice(0,160)} (the target moved ${Math.round(e.getBoundingClientRect().top-seen.top)} px while the finger was down)`;},{capture:true,once:true});});
    await touch.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
    const landed=await page.evaluate(async()=>{for(let i=0;window.phoneNavTap.landed===null&&i<60;i++)await new Promise(requestAnimationFrame);return window.phoneNavTap.landed;});
    if(landed===true)break;
    await touch.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});console.log(`tap on ${selector} came down on ${landed}; aiming again`);
    assert.ok(tries<5,`the tap on ${selector} kept coming down on something else: ${landed}`);
   }
   await touch.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});
   const clicked=await page.evaluate(async()=>{for(let i=0;window.phoneNavTap.clicked===null&&i<120;i++)await new Promise(requestAnimationFrame);return window.phoneNavTap.clicked;});
   assert.equal(clicked,true,`the tap came down on ${selector} and its click went to: ${clicked??'nothing (no click at all)'}`);
  }finally{await touch.detach().catch(()=>{});}
 };
 const reactReady=s=>page.waitForFunction(s=>{const e=document.querySelector(s);return e&&Object.keys(e).some(k=>k.startsWith('__reactProps'));},{},s);

 await page.goto(`${base}/login?next=%2Fchat`);await page.waitForSelector('#li-email');await page.reload({waitUntil:'networkidle0'});
 await page.type('#li-email','alice@example.test');await page.type('#li-password','demo-only');await page.click('button[type="submit"]');
 await page.waitForSelector(composer);await reactReady(composer);
 // A pinned message for the info sheet (Alice is a chat admin in this fixture).
 const pinned=await page.evaluate(async()=>{const r=await fetch('/api/chat/message-pins',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({room:'main',messageId:'20000000-0000-4000-8000-000000000001',action:'pin'})});return r.status;});
 assert.equal(pinned,200,'pin the fixture message');
 await page.goto(`${base}/chat`);await reactReady(composer);

 // 1. Plain /chat on a phone opens the list: big title, bell and ••• at the top, Search, groups.
 await listShows();
 assert.equal(await page.$eval(`${nav} h1`,e=>e.textContent),'Chat');
 assert.ok(await page.$(`${nav} button[aria-label^="Chat notifications"]`),'bell on the list');
 assert.ok(await page.$(`${nav} button[aria-label="Chat settings"]`),'••• menu on the list');
 assert.deepEqual(await page.$$eval(nav+' input[role="combobox"]',es=>es.filter(e=>e.checkVisibility()).map(e=>e.placeholder)),['Find a room or ask a question'],'one Find box');
 const headings=await page.$$eval(`${nav} [class*="navHeading"]`,h=>h.map(e=>e.textContent));assert.ok(headings.includes('LB Boardroom'),headings.join());
 assert.ok(await page.$(`${nav} aside[aria-label="Private conversations"]`),'DMs are on the list');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await page.screenshot({path:'/tmp/phone-nav-list.png'});

 // The Calendar of Events row arrives with the page list and moves the rows under it down one place: a tap
 // aimed just before that landed on the LB heading and folded it. Wait for the row before aiming.
 await page.waitForSelector(`${nav} a[href^="/chat?page=calendar"]`,{visible:true});
 // 2. Open LB: back chevron, centered title with the online count, one info button; no Latest or Search.
 await tap(`${nav} a[href="/chat?room=main"]`);await conversationShows();
 const header=await page.$eval(`${room} header`,h=>({title:h.querySelector('h1').parentElement.textContent/* #453: not the Unread DMs button's number */,buttons:[...h.querySelectorAll('button')].map(b=>b.getAttribute('aria-label')||b.textContent.trim())}));
 assert.match(header.title,/^Rob Booker Chat/);assert.match(header.title,/online|Connecting/);
 assert.deepEqual(header.buttons.filter(b=>/Latest|Search chat|Chat settings|Chat notifications|Open room navigation/.test(b)),[],header.buttons.join(' | '));
 assert.ok(header.buttons.includes('Back to all chats')&&header.buttons.includes('Room info'),header.buttons.join(' | '));
 const centered=await page.$eval(`${room} header h1`,e=>{const r=e.getBoundingClientRect();return Math.abs(r.left+r.width/2-innerWidth/2);});assert.ok(centered<4,'title is centered: '+centered);
 const historyAtRoom=await page.evaluate(()=>history.length);

 // 3. Type a draft and scroll up, go back: the list shows the draft; reopening keeps draft and scroll.
 await page.focus(composer);await page.type(composer,'Phone draft for LB');
 const list=`${room} [role="log"]`;
 // Scroll up with the finger, as a person does: a scroll with no gesture behind it is a layout
 // change to the room, which keeps following the newest message.
 // The room positions itself at the newest message as it opens ([data-positioning]); a drag made while it
 // still did so was undone, and both CI attempts of 39269777720 ended at the newest message. Wait for it to
 // settle, then drag until the room is well away from the newest message (a fling stops between drags).
 await page.waitForSelector(`${list}:not([data-positioning])`,{timeout:15000}).catch(()=>{});
 // "Earlier messages" sits above the rows and arrives with the room's first history answer. Landing after the
 // position below was recorded it added its 59px to scrollTop, though every row stayed exactly where it was.
 await page.waitForFunction(l=>[...document.querySelectorAll(`${l} > button`)].some(b=>b.textContent==='Earlier messages'),{timeout:15000},list);
 const away=()=>page.$eval(list,e=>e.scrollTop>0&&e.scrollHeight-e.scrollTop-e.clientHeight>200);
 const drag=await page.createCDPSession();
 // #331: grouped rows are short, so stop after two drags once away: more could reach the top of the list and load an earlier page.
 for(let n=0;n<8&&(n<2||!await away());n++){
  await drag.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:200,y:250}]});
  for(let i=1;i<=10;i++){await drag.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:200,y:250+35*i}]});await pause(16);}
  await drag.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await pause(150);
  // Wait for any fling to stop.
  for(let last=-1,i=0;i<40;i++){const top=await page.$eval(list,e=>e.scrollTop);if(top===last)break;last=top;await pause(150);}
 }
 await drag.detach();
 const scrolled=await page.$eval(list,e=>e.scrollTop);assert.ok(scrolled>0&&await page.$eval(list,e=>e.scrollHeight-e.scrollTop-e.clientHeight)>200,'scrolled up, away from the newest message: '+await page.$eval(list,e=>JSON.stringify([e.scrollTop,e.scrollHeight,e.clientHeight])));
 await tap(back);await listShows();
 await page.waitForFunction(n=>document.querySelector(`${n} a[href="/chat?room=main"]`)?.textContent.includes('Draft: Phone draft for LB'),{},nav);
 await page.screenshot({path:'/tmp/phone-nav-list-draft.png'});
 await tap(`${nav} a[href="/chat?room=main"]`);await conversationShows();
 assert.equal(await page.$eval(composer,e=>e.value),'Phone draft for LB');
 assert.ok(Math.abs(await page.$eval(list,e=>e.scrollTop)-scrolled)<=2,'scroll kept');
 assert.equal(await page.evaluate(()=>history.length),historyAtRoom,'reopening replaces, never stacks, the conversation entry');

 // 4. Another room and back again: LB's draft survives the room switch.
 await tap(back);await listShows();
 // #663: this test runs with the real start (groups folded). LB is open because its room is the one
 // on screen; Community is folded until its heading is tapped.
 assert.equal(await page.$eval(`${nav} [data-sidebar-fold="lb"]`,e=>e.getAttribute('aria-expanded')),'true','LB is open: it holds the room on screen');
 assert.equal(await page.$(`${nav} a[href="/chat?room=social"]`),null,'Community starts folded on the phone list');
 await tap(`${nav} [data-sidebar-fold="community"]`);
 await tap(`${nav} a[href="/chat?room=social"]`);await page.waitForSelector('textarea[aria-label="Message Social"]',{visible:true});await conversationShows();
 assert.equal(new URL(page.url()).searchParams.get('room'),'social','room URLs are unchanged');
 await tap(back);await listShows();
 assert.ok(await page.$eval(`${nav} a[href="/chat?room=main"]`,e=>e.textContent.includes('Draft: Phone draft for LB')));
 await tap(`${nav} a[href="/chat?room=main"]`);await page.waitForSelector(composer);await conversationShows();await reactReady(composer);
 assert.equal(await page.$eval(composer,e=>e.value),'Phone draft for LB');

 // 5. The info sheet: favorite, pin, search, pinned messages and members; Escape closes it.
 await tap(info);const sheet='[role="dialog"][aria-label="Room info"]';await page.waitForSelector(sheet,{visible:true});
 await page.waitForFunction(s=>document.querySelector(s).textContent.includes('Reaction tooltip verification message'),{timeout:15000},sheet);
 const contents=await page.$eval(sheet,e=>e.textContent);
 for(const text of ['Pinned','Reaction tooltip verification message','Members','Member List','Search in LB'])assert.ok(contents.includes(text),`${text} in: ${contents}`);
 await page.waitForFunction(s=>/Favorite LB|Remove LB favorite/.test(document.querySelector(s).textContent),{},sheet);
 assert.equal(await page.$eval(room,e=>e.inert),true,'the conversation is inert behind the sheet');
 await page.screenshot({path:'/tmp/phone-nav-sheet.png'});
 await page.keyboard.press('Escape');await page.waitForSelector(sheet,{hidden:true});
 assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('aria-label')),'Room info');
 // The title opens it too, and the scrim closes it.
 await tap(`${room} header h1`);await page.waitForSelector(sheet,{visible:true});
 await page.touchscreen.tap(195,60);await page.waitForSelector(sheet,{hidden:true});
 // Search in room opens search as its own screen; back returns to the list.
 await tap(info);await page.waitForSelector(sheet,{visible:true});
 await page.evaluate(s=>[...document.querySelectorAll(`${s} button`)].find(b=>b.textContent.includes('Search in LB')).click(),sheet);
 await page.waitForFunction(()=>document.querySelector('section[aria-label="Rob Booker Chat"] header h1')?.textContent.startsWith('Search'));
 await tap(back);await listShows();
 await tap(`${nav} a[href="/chat?room=main"]`);await conversationShows();
 await page.waitForFunction(()=>document.querySelector('section[aria-label="Rob Booker Chat"] header h1')?.textContent.startsWith('Rob Booker Chat'));

 // 6. Browser (or Android) back from a conversation returns to the list; forward reopens it.
 await page.goBack();await listShows();
 await page.goForward();await conversationShows();
 assert.equal(await page.$eval(composer,e=>e.value),'Phone draft for LB');

 // 7. Swipe in from the left edge goes back.
 // A quick swipe is also a flick to the browser. Left to the browser, the flick started a fling (one
 // that scrolled nothing) and the next touch went to stopping that fling: a tap on the list after the
 // swipe back was a touchstart and a touchend on its target and no click at all. Measured here with
 // this swipe: no click for a tap 90 to 700 ms after the finger lifted, a click from 900 ms on; always
 // a click after a slow swipe. That is where the tap on the Direct messages heading below went
 // ("its click went to: nothing", both tries of run 51534725291). The page now keeps the swipe's
 // moves from the browser, so no fling starts.
 // The browser reads the speed from the times of the touches, not from when they reach it. Sent
 // unstamped, these moves were a flick on a quick machine and a slow drag on a busy one (40 ms without
 // a move reads as a finger that stopped), which is why this failed only now and then. So each touch
 // carries its time, 16 ms apart, and the swipe is a flick every time.
 // And kept true: a tap on the list's title, where it will stand once the list is in, sent as the
 // finger lifts, is a click on that title.
 const title=await page.$eval(nav,n=>{const list=n.getBoundingClientRect(),r=n.querySelector('h1').getBoundingClientRect();return {x:r.left-list.left+r.width/2,y:r.top+r.height/2};});
 await page.evaluate(n=>{const heading=document.querySelector(`${n} h1`),seen=window.phoneNavFlick={touches:[],clicked:null,lifted:null,gap:null,stop:new AbortController()},o={capture:true,passive:true,signal:seen.stop.signal};addEventListener('touchend',()=>{seen.lifted??=performance.now();},o);addEventListener('touchstart',event=>{if(seen.lifted!==null)seen.gap??=Math.round(performance.now()-seen.lifted);seen.touches.push(String(event.target.outerHTML).slice(0,80));},o);addEventListener('click',event=>{seen.clicked=event.target===heading||String(event.target.outerHTML).slice(0,80);},{capture:true,once:true,signal:seen.stop.signal});},nav);
 const cdp=await page.createCDPSession(),swipeAt=Date.now()/1000;
 await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x:6,y:420}],timestamp:swipeAt});
 for(let i=1;i<=8;i++){await pause(16);await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:6+30*i,y:422}],timestamp:swipeAt+.016*i});}
 // The fling runs on the real clock (a tap held back 1500 ms clicked, whatever time it carried), so the
 // finger comes down with the lift: both go to the browser together, not one after the other's answer,
 // and a slow runner cannot put the touch past the fling (measured: 1 ms after the lift). It stays down
 // until the list takes touches (it is inert until the page has gone back), then lifts: the click belongs
 // to what is under the finger by then, the title. A finger held down 900 ms still clicked.
 await pause(16);
 await Promise.all([cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[],timestamp:swipeAt+.016*9}),cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[title]})]);
 await page.waitForFunction(n=>!document.querySelector(n).inert,{},nav);
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();
 const flick=await page.evaluate(async()=>{const seen=window.phoneNavFlick;for(let i=0;seen.clicked===null&&i<120;i++)await new Promise(requestAnimationFrame);seen.stop.abort();return {touches:seen.touches,clicked:seen.clicked,gap:seen.gap};});
 assert.equal(flick.clicked,true,`a tap on the list's title ${flick.gap} ms after the finger lifts from a quick swipe back must click the title; its click went to: ${flick.clicked??'nothing (no click at all)'}; the touches came down on: ${flick.touches.join(' then ')}`);
 await listShows();

 // 8. A DM from the list: same header and back.
 // #663: Direct messages starts folded too; its heading opens the list.
 assert.equal(await page.$eval(`${nav} [data-sidebar-fold="dms"]`,e=>e.getAttribute('aria-expanded')),'false','Direct messages starts folded');
 await tap(`${nav} [data-sidebar-fold="dms"]`);
 await page.waitForFunction(n=>[...document.querySelectorAll(`${n} aside[aria-label="Private conversations"] button`)].some(b=>b.textContent.includes('Bob')),{},nav);
 await page.evaluate(n=>[...document.querySelectorAll(`${n} aside[aria-label="Private conversations"] button`)].find(b=>b.textContent.includes('Bob')).click(),nav);
 await page.waitForSelector('section[aria-label="Private conversation"]',{visible:true});await conversationShows();
 assert.match(await page.$eval(`${room} header h1`,e=>e.textContent),/^Bob/);
 await tap('button[aria-label="Conversation info"]');await page.waitForSelector('[role="dialog"][aria-label="Conversation info"] [data-dm-settings]',{visible:true});
 await page.screenshot({path:'/tmp/phone-nav-dm-sheet.png'});
 await page.keyboard.press('Escape');await page.waitForSelector('[role="dialog"][aria-label="Conversation info"]',{hidden:true});
 assert.equal(await page.$(`${nav} [data-dm-settings]`),null,'DM settings live in the sheet on a phone');
 await tap(back);await listShows();

 // 9. A deep link (or notification) to a DM opens it, with back to the list underneath.
 const conversation=await page.evaluate(async()=>(await (await fetch('/api/chat/inbox')).json()).conversations.find(c=>c.otherName==='Bob').id);
 await page.goto(`${base}/chat?room=main&dm=${conversation}`);
 await page.waitForSelector('section[aria-label="Private conversation"]',{visible:true});await conversationShows();
 assert.match(await page.$eval(`${room} header h1`,e=>e.textContent),/^Bob/);
 assert.equal(new URL(page.url()).searchParams.get('dm'),conversation,'the DM link is unchanged');
 await page.screenshot({path:'/tmp/phone-nav-dm.png'});
 await tap(back);await listShows();
 // A deep link to a room opens that room; browser back also reaches the list.
 await page.goto(`${base}/chat?room=social`);await page.waitForSelector('textarea[aria-label="Message Social"]');await conversationShows();
 await page.goBack();await listShows();
 // Reduced motion: no slide.
 await page.emulateMediaFeatures([{name:'prefers-reduced-motion',value:'reduce'}]);
 assert.equal(await page.$eval(nav,e=>getComputedStyle(e).transitionDuration.split(',').every(d=>d.trim()==='0s')),true);
 assert.deepEqual(errors,[]);
 console.log('PASS phone list first, open/back, draft on the list and kept, scroll kept, info sheet (pins, members, Esc, scrim, search), browser back/forward, edge swipe, DM sheet, DM and room deep links with back to the list, reduced motion, no page errors');
}finally{await browser.close();}
