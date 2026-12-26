// #542 The admins' chat-only window (localhost:3542, database 127.0.0.1:54742). No real LiveKit is
// reached and no real key exists here: the server's LiveKit calls go to this test's own stand-in
// on 127.0.0.1:54633 (the manifest's `livekit` preset points LIVEKIT_URL at it), and LiveKit's
// webhook is sent by the test, signed with the manifest's made-up key and secret.
// Synthetic members and messages only. Alice is a chat admin ("Webinar Host"), Bob a member.
//  - the admin has the "Chat only" button in the room header (in a wide window; a narrower window's
//    header is as it was); pressing it opens the room's chat in a window of its own
//    (/chat/popout?room=rockwell) and pressing it again opens no second one;
//  - that window shows only the chat: the room's name, the messages and the message box. No
//    sidebar, no room header or menu, no bell, no video;
//  - a message a member posts in the room appears in the window by itself, with the list still at
//    the newest message; the admin posts from the window and the member sees it; the admin's
//    message menu there has "Delete as admin", and a reply opens inside the window;
//  - it fits from 320px to 700px wide with no sideways scroll, in the light and dark themes;
//  - the LIVE mark shows while the room's live video is on, and the stage's top bar has
//    "Pop out chat" for the admin;
//  - a member has no button, in the room, its menu or on the live stage, and the address sends
//    them to the normal room; an unknown room, no room and a signed-out visitor are sent on too.
// CHAT_SHOT_DIR saves 1-chat-only-button-in-the-room-header.png, 2-chat-only-window-light.png,
// 3-chat-only-window-dark.png, 4-pop-out-chat-on-the-stage.png and 5-chat-only-window-live.png.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import {AccessToken} from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3542',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54742',STUB=process.env.CHAT_LIVEKIT_STUB||'http://127.0.0.1:54633';
for(const url of [base,fixture,STUB])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const shots=process.env.CHAT_SHOT_DIR,scale=Number(process.env.CHAT_TIMING_SCALE||1);
const sql=async(text,args=[])=>{const r=await fetch(fixture+'/test/sql',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({sql:text,args})}),body=await r.text();assert.equal(r.status,200,body);const j=JSON.parse(body);return j.rows??j;};
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(check,what,ms=30000)=>{for(let waited=0;;waited+=200){const value=await check();if(value)return value;assert(waited<ms*scale,`timed out: ${what}`);await sleep(200);}};
const stays=async(check,what,ms=2000)=>{for(let waited=0;waited<ms;waited+=200){assert(await check(),`did not stay so: ${what}`);await sleep(200);}};

// The stand-in LiveKit: Twirp over JSON, as livekit-server-sdk speaks it. One ingress per room.
const lk={rooms:new Map()};
const ns=ms=>String(BigInt(ms)*1000000n);
const info=(room,i)=>({ingress_id:i.id,name:room,stream_key:i.key,url:'rtmps://fake-livekit.example.test/x',input_type:'RTMP_INPUT',room_name:room,participant_identity:'stage-broadcast',reusable:true,
 state:{status:i.publishing?'ENDPOINT_PUBLISHING':'ENDPOINT_INACTIVE',room_id:'RM_fake',...(i.startedAt?{started_at:ns(i.startedAt)}:{}),...(i.endedAt?{ended_at:ns(i.endedAt)}:{})}});
const stub=http.createServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'):{};
 const send=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 const call=req.url.replace('/twirp/livekit.',''),room=body.room_name??body.roomName??body.room;
 if(call==='Ingress/ListIngress')return send({items:[...lk.rooms].filter(([name])=>!room||name===room).map(([name,i])=>info(name,i))});
 if(call==='Ingress/CreateIngress'){const i={id:`IN_fake_${lk.rooms.size+1}`,key:`FAKE-STREAM-KEY-for-tests-only-${lk.rooms.size+1}`,publishing:false};lk.rooms.set(room,i);return send(info(room,i));}
 if(call==='RoomService/ListRooms')return send({rooms:[]});
 if(call==='RoomService/ListParticipants')return send({participants:[]});
 if(call==='RoomService/DeleteRoom')return send({});
 return send({code:'unimplemented',msg:call},501);
});
await new Promise(r=>stub.listen(Number(new URL(STUB).port),'127.0.0.1',r));
const WEBHOOK_KEY='APIsyntheticNeverReal',WEBHOOK_SECRET='synthetic-livekit-secret-never-a-production-secret';
const webhook=async(event,room)=>{const body=JSON.stringify({event,id:`EV_popout_${Date.now()}`,room:{name:`chat-${room}`}}),signer=new AccessToken(WEBHOOK_KEY,WEBHOOK_SECRET);
 signer.sha256=createHash('sha256').update(body).digest('base64');
 const r=await fetch(base+'/api/chat/stage/livekit-webhook',{method:'POST',headers:{'content-type':'application/webhook+json',authorization:await signer.toJwt()},body});assert.equal(r.status,200,`webhook ${event}`);};

const ROOM='rockwell',LABEL='Rockwell Webinar',COMPOSER=`textarea[aria-label="Message ${LABEL}"]`,POPOUT=`/chat/popout?room=${ROOM}`;
const LAST='Ready when you are.';
const BUTTON=`[data-chat-only-popout="${ROOM}"]`,WINDOW=`[data-chat-only="${ROOM}"]`;
// Alice is the admin, Bob a member. Neutral chat names for the pictures.
await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");
await sql(`update longboard_chat_members m set display_name=n.name from (values('alice@example.test','Webinar Host'),('bob@example.test','Sample Member'),('mallory@example.test','Dana Rivers')) n(email,name),profiles p where p.email=n.email and m.user_id=p.id`);
const [alice]=await sql(`select p.id,m.id member from profiles p join longboard_chat_members m on m.user_id=p.id where p.email='alice@example.test'`);
const [bob]=await sql(`select p.id,m.id member from profiles p join longboard_chat_members m on m.user_id=p.id where p.email='bob@example.test'`);
const [dana]=await sql(`select p.id,m.id member from profiles p join longboard_chat_members m on m.user_id=p.id where p.email='mallory@example.test'`);
await sql(`insert into user_tags(user_id,tag) values($1,'boardroom-cohort-1') on conflict do nothing`,[dana.id]);

const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
const errors=[];
// Every window's page errors count, the chat-only windows' too.
browser.on('targetcreated',async t=>{const w=await t.page().catch(()=>null);w?.on('pageerror',e=>{errors.push(`${w.url()}: ${e.message}`);console.log('pageerror:',w.url(),e.message);});});
const visible=(page,selector)=>page.evaluate(s=>[...document.querySelectorAll(s)].some(e=>e.checkVisibility()),selector);
const shown=(page,selector)=>page.evaluateHandle(s=>[...document.querySelectorAll(s)].find(e=>e.checkVisibility())??null,selector);
const sees=(page,text,timeout=45000)=>page.waitForFunction(t=>[...document.querySelectorAll('article')].some(a=>a.checkVisibility()&&a.innerText.includes(t)&&!a.dataset.pending),{timeout:timeout*scale},text);
const sideways=page=>page.evaluate(()=>document.documentElement.scrollWidth-document.documentElement.clientWidth);
const shot=async(page,name)=>{if(!shots)return;await sleep(600);await page.evaluate(()=>{document.querySelectorAll('nextjs-portal').forEach(e=>e.remove());document.activeElement?.blur();});await page.screenshot({path:`${shots}/${name}.png`});};
const person=async(email,theme='light',viewport={width:1440,height:900})=>{const context=await browser.createBrowserContext(),page=await context.newPage();
 await page.setViewport(viewport);
 await context.setCookie({name:'longboard-chat-theme',value:theme,domain:'localhost',path:'/'});
 if(email){await signIn(page,base,email,{composer:COMPOSER,next:`/chat?room=${ROOM}`});await page.evaluate(theme=>localStorage.setItem('longboard-public-chat-theme-v1',theme),theme);}
 return {context,page};};
const popups=context=>context.pages().then(pages=>pages.filter(p=>p.url().includes('/chat/popout')));
// Where an address ends up, and what the server first answered for it.
const lands=async(page,path)=>{const response=await page.goto(base+path,{waitUntil:'domcontentloaded'}),chain=response.request().redirectChain();
 return {first:chain[0]?.response()?.status()??response.status(),to:chain[0]?.response()?.headers().location??null,url:new URL(page.url())};};
// The window is only the chat: these parts of the full chat are nowhere in it.
const NOT_THERE=['nav[aria-label="Chat rooms"]','#chat-room-navigation','button[aria-label="Chat settings"]','button[aria-label="Search chat"]','[data-stage-root]','video','[data-chat-only-popout]','[data-stage-watch-live]','button[aria-label^="Notifications"]'];
const onlyChat=async(page,what)=>{
 for(const selector of NOT_THERE)assert.equal(await page.$(selector),null,`${what}: no ${selector}`);
 assert.equal(await page.$$eval('header',h=>h.filter(e=>e.checkVisibility()).length),1,`${what}: one slim header`);
 assert.equal(await page.$eval(`${WINDOW} h1`,e=>e.textContent.replace(/\s+/g,' ').trim()),`# ${LABEL}`,`${what}: the room's name`);
 assert(await visible(page,COMPOSER),`${what}: the message box`);
 assert(await visible(page,`[role="log"][aria-label="${LABEL} messages"]`),`${what}: the message list`);
 assert(await sideways(page)<=0,`${what}: no sideways scroll`);};
const atNewest=page=>page.evaluate(label=>{const log=[...document.querySelectorAll(`[role="log"][aria-label="${label} messages"]`)].find(e=>e.checkVisibility());return !!log&&log.scrollHeight-log.scrollTop-log.clientHeight<48;},LABEL);
try{
 // A room of its own for this test (a second run on the same fixture starts the same way).
 await sql('delete from longboard_chat_messages where room_slug=$1',[ROOM]);
 // Earlier messages, enough that the list scrolls. Made-up names only.
 const LINES=['Good morning from Austin!','Is the replay going to be posted afterwards?','Can you show the 2-minute chart again?','Thanks, that answered my question.','Audio is clear on my end.','What time does the Q&A start?','Great session so far.','Could you zoom in a little on the levels?','Following along from my phone.','That makes sense now, thank you.'];
 const WRITERS=[[bob.member,'Sample Member'],[dana.member,'Dana Rivers'],[bob.member,'Sample Member'],[dana.member,'Dana Rivers'],[alice.member,'Webinar Host']];
 for(let i=1;i<=30;i++){const [member,name]=i===30?WRITERS[1]:WRITERS[i%WRITERS.length];
  await sql(`insert into longboard_chat_messages(room_slug,guest_id,member_id,author_label,body,created_at) values($1,$2,$2,$3,$4,now()-make_interval(secs=>$5))`,[ROOM,member,name,i===30?LAST:LINES[i%LINES.length],(40-i)*45]);}

 // 1. The admin's button, in the room header.
 const a=await person('alice@example.test');
 await sees(a.page,LAST);
 await a.page.waitForSelector(BUTTON,{visible:true,timeout:30000*scale});
 assert.deepEqual(await a.page.$eval(BUTTON,e=>[e.tagName,e.textContent.trim(),e.getAttribute('aria-label'),!!e.closest('header')]),['BUTTON','Chat only','Pop out chat only',true]);
 // A narrower window's header is as it was (no room for one more control); a wide one has the button.
 await a.page.setViewport({width:800,height:900});
 await until(async()=>!(await visible(a.page,BUTTON)),'no Chat only button in an 800px window');
 await a.page.setViewport({width:1440,height:900});
 await until(()=>visible(a.page,BUTTON),'the Chat only button is back in a wide window');
 // Read up to the newest message, as an admin about to present would be.
 await (await shown(a.page,'button[aria-label="Skip to Most Recent Message"]')).click();
 await until(()=>atNewest(a.page),'the room is at its newest message');
 // Wait for the room's read marker to persist on the server before opening the pop-out window
 // (Skip to Most Recent Message confirms through /api/chat/history?latest=1 and POST /api/chat/activity;
 // opening /chat/popout before that write lands reads through_seq=0 and opens at the first unread message).
 const [{max_seq:latestSeq}]=await sql('select max(unread_seq) max_seq from longboard_chat_messages where room_slug=$1',[ROOM]);
 await until(async()=>Number((await sql('select through_seq from chat_room_reads where account_id=$1 and room_slug=$2',[alice.id,ROOM]))[0]?.through_seq??0)>=Number(latestSeq),'the room\'s read marker reaches the newest message');
 await shot(a.page,'1-chat-only-button-in-the-room-header');
 console.log('PASS the admin has the Chat only button in the room header');

 // 2. Pressing it opens the room's chat in a window of its own; pressing again opens no second one.
 assert.deepEqual(await popups(a.context),[]);
 await a.page.click(BUTTON);
 const w=await until(async()=>(await popups(a.context))[0],'the chat-only window opens',60000);
 await w.waitForSelector(WINDOW,{visible:true,timeout:90000*scale});
 await w.waitForSelector(COMPOSER,{visible:true,timeout:90000*scale});
 assert.equal(new URL(w.url()).pathname+new URL(w.url()).search,POPOUT);
 assert.equal(await w.evaluate(()=>window.opener),null,'the window has no handle on the page that opened it');
 // #669: the main window's title starts with what is waiting for Alice: exactly two things in this fixture, neither read
 // by this test (one unread DM, and one unread post that tags her by name, "@Alice please check SOCIAL" in Social).
 // The chat-only window keeps a plain title: pop-out windows carry no count.
 await a.page.waitForFunction(t=>document.title===t,{timeout:30000*scale},`(2) BOOKER · ${LABEL}`);
 await w.waitForFunction(t=>document.title===t,{timeout:30000*scale},`BOOKER · ${LABEL} chat`);
 await sees(w,LAST);
 await onlyChat(w,'the chat-only window');
 await w.evaluate(()=>{window.__popout542='kept';});
 await a.page.click(BUTTON);
 await stays(async()=>(await popups(a.context)).length===1,'pressing again opens no second window');
 assert.equal(await w.evaluate(()=>window.__popout542),'kept','and does not load the first again');
 console.log('PASS the button opens one chat-only window: the room name, the messages and the message box, nothing else');

 // 3. Live: a member's message arrives by itself and the list stays at the newest message.
 const b=await person('bob@example.test');
 await sees(b.page,LAST);
 await (await shown(b.page,'button[aria-label="Skip to Most Recent Message"]')).click();
 await until(()=>atNewest(b.page),'the member is at the newest message');
 await until(()=>atNewest(w),'the window rests at the newest message');
 const fromMember='A question from the audience: will the slides be shared?';
 await b.page.type(COMPOSER,fromMember);await b.page.keyboard.press('Enter');
 await sees(w,fromMember);
 await until(()=>atNewest(w),'the window followed the new message');
 assert(await w.evaluate(t=>{const row=[...document.querySelectorAll('article')].find(a=>a.checkVisibility()&&a.innerText.includes(t)),log=row?.closest('[role="log"]');
  if(!row||!log)return false;const r=row.getBoundingClientRect(),l=log.getBoundingClientRect();return r.bottom<=l.bottom+4&&r.top>=l.top-4;},fromMember),'the new message is on screen without touching the window');
 // The admin posts from the window; the member sees it.
 const fromAdmin='Yes, the slides go out with the recording.';
 await w.type(COMPOSER,fromAdmin);await w.keyboard.press('Enter');
 await sees(w,fromAdmin);
 // The member's own page (the full chat, not under test here) is loaded again rather than waited on.
 await b.page.reload({waitUntil:'domcontentloaded'});await sees(b.page,fromAdmin);
 const [saved]=await sql('select member_id,room_slug,author_label from longboard_chat_messages where body=$1',[fromAdmin]);
 assert.deepEqual([saved.member_id,saved.room_slug,saved.author_label],[alice.member,ROOM,'Webinar Host']);
 await until(()=>atNewest(w),'the window is at the newest message after sending');
 console.log('PASS a member\'s message appears live in the window, which stays at the newest; the admin posts from it');
 // 4. The room's own tools work in the window: the admin's message menu, and replies open inside it.
 const row=text=>w.evaluateHandle(t=>[...document.querySelectorAll('article')].find(a=>a.checkVisibility()&&a.innerText.includes(t))??null,text);
 const memberRow=await row(fromMember);
 await (await memberRow.$('summary[aria-label^="Actions for message by"]')).click();
 await w.waitForFunction(t=>[...document.querySelectorAll('article')].some(a=>a.innerText.includes(t)&&[...a.querySelectorAll('details[open] button')].some(b=>b.checkVisibility()&&b.textContent.trim()==='Delete as admin')),{timeout:15000*scale},fromMember);
 await w.keyboard.press('Escape');
 await w.evaluate(t=>[...document.querySelectorAll('article')].find(a=>a.checkVisibility()&&a.innerText.includes(t)&&[...a.querySelectorAll('button')].some(b=>/^\W*Reply$/.test(b.textContent.trim())))?.querySelector('details[open]')?.removeAttribute('open'),fromMember);
 const replyButton=await w.evaluateHandle(t=>[...([...document.querySelectorAll('article')].find(a=>a.checkVisibility()&&a.innerText.includes(t))?.querySelectorAll('button')??[])].find(b=>b.checkVisibility()&&/Reply$/.test(b.textContent.trim()))??null,fromMember);
 await replyButton.click();
 const REPLY='textarea[aria-label^="Reply"]';
 await w.waitForSelector(REPLY,{visible:true,timeout:30000*scale});
 assert(await sideways(w)<=0,'the open reply fits the window');
 const reply='Thank you for asking.';
 // The send rate limit: 1.5 seconds between one person's posts.
 await sleep(1700);
 await w.type(REPLY,reply);await w.keyboard.press('Enter');
 await until(async()=>(await sql('select reply_to_id from longboard_chat_messages where body=$1',[reply]))[0]?.reply_to_id,'the reply is saved under the member\'s message');
 console.log('PASS the admin\'s message menu and replies work inside the window');
 await (await shown(w,'button[aria-label="Close replies"]')).click();
 await w.waitForFunction(s=>[...document.querySelectorAll(s)].some(e=>e.checkVisibility()),{timeout:15000*scale},COMPOSER);

 // 5. A narrow, tall window: it fits from 320px to 700px wide, and the pictures are of 420 x 800.
 for(const viewport of [{width:320,height:640},{width:700,height:480},{width:420,height:800}]){
  await w.setViewport(viewport);
  await until(()=>atNewest(w),`${viewport.width}px: still at the newest message`);
  await onlyChat(w,`${viewport.width}px wide`);
  assert(await w.evaluate(()=>{const b=document.querySelector('header button[aria-label="Skip to Most Recent Message"]')?.getBoundingClientRect();return !!b&&b.right<=innerWidth&&b.left>=0;}),`${viewport.width}px wide: Latest is on screen`);
 }
 await shot(w,'2-chat-only-window-light');
 {
  const dark=await person('alice@example.test','dark');
  await dark.page.setViewport({width:420,height:800});
  await dark.page.goto(base+POPOUT,{waitUntil:'domcontentloaded'});
  await dark.page.waitForSelector(`${WINDOW}[data-theme="dark"]`,{visible:true,timeout:90000*scale});
  await sees(dark.page,fromAdmin);
  await until(()=>atNewest(dark.page),'the dark window is at the newest message');
  await onlyChat(dark.page,'the dark window');
  await shot(dark.page,'3-chat-only-window-dark');
  await dark.context.close();
 }
 console.log('PASS the window fits 320px to 700px wide, light and dark');

 // 6. The stage's top bar has the admin's "Pop out chat"; the LIVE mark shows while the room is live.
 assert.equal(await w.$('[data-chat-only-live]'),null,'no LIVE mark while the room is not live');
 const api=(page,path,payload)=>page.evaluate(async(p,b)=>{const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return r.status;},path,payload);
 assert.equal(await api(a.page,'/api/chat/stage/live',{room:ROOM,action:'open'}),200,'the admin sets the room up for live video');
 await a.page.goto(`${base}/chat?room=${ROOM}&stage=1`,{waitUntil:'domcontentloaded'});
 const STAGE_BUTTON=`[data-stage-root="${ROOM}"] header ${BUTTON}`;
 await a.page.waitForSelector(STAGE_BUTTON,{visible:true,timeout:90000*scale});
 assert.equal(await a.page.$eval(STAGE_BUTTON,e=>e.textContent.trim()),'Pop out chat');
 await shot(a.page,'4-pop-out-chat-on-the-stage');
 // From the stage it brings the same window forward (or opens it): still one.
 await a.page.click(STAGE_BUTTON);
 await stays(async()=>(await popups(a.context)).length===1,'the stage\'s button opens no second window');
 {const i=lk.rooms.get(`chat-${ROOM}`);assert(i,'the room has its stream key');Object.assign(i,{publishing:true,startedAt:Date.now()-1500,endedAt:0});await webhook('ingress_started',ROOM);}
 await w.reload({waitUntil:'domcontentloaded'});
 await w.waitForSelector('[data-chat-only-live]',{visible:true,timeout:60000*scale});
 assert.equal(await w.$eval('[data-chat-only-live]',e=>e.textContent.trim()),'LIVE');
 assert.equal(await w.$('video'),null,'the window never shows the video');
 await until(()=>atNewest(w),'the live window is at the newest message');
 await shot(w,'5-chat-only-window-live');
 console.log('PASS the stage has Pop out chat for the admin, and the window shows LIVE while the room is live');

 // 7. A member: no button anywhere, and the address is never the chat-only window.
 await b.page.reload({waitUntil:'domcontentloaded'});
 await b.page.waitForSelector(COMPOSER,{visible:true,timeout:90000*scale});
 await b.page.waitForSelector('[data-stage-watch-live]',{visible:true,timeout:60000*scale});
 assert.equal(await b.page.$('[data-chat-only-popout]'),null,'a member has no Chat only button in the room header');
 await b.page.waitForFunction(()=>{const m=[...document.querySelectorAll('button[aria-label="Chat settings"]')].find(e=>e.checkVisibility());return m&&Object.keys(m).some(k=>k.startsWith('__reactProps$'));},{timeout:60000*scale});
 await (await shown(b.page,'button[aria-label="Chat settings"]')).click();
 await b.page.waitForSelector('#chat-settings-panel',{visible:true});
 const items=await b.page.$$eval('#chat-settings-panel :is(button,a)',list=>list.filter(e=>e.checkVisibility()).map(e=>e.textContent.trim()));
 assert(items.includes('Pop out chat'),`the member's own pop-out (the whole chat) is still there: ${items.join(' | ')}`);
 assert(!items.some(t=>/chat only/i.test(t)),`no chat-only item in a member's menu: ${items.join(' | ')}`);
 await b.page.keyboard.press('Escape');
 // The live stage, as a member watches it: no "Pop out chat" in its top bar.
 await b.page.goto(`${base}/chat?room=${ROOM}&stage=1`,{waitUntil:'domcontentloaded'});
 await b.page.waitForSelector(`[data-stage-root="${ROOM}"] [data-stage-exit]`,{visible:true,timeout:90000*scale});
 assert.equal(await b.page.$('[data-chat-only-popout]'),null,'a member has no Pop out chat on the stage');
 {
  const went=await lands(b.page,POPOUT);
  assert.deepEqual([went.first,went.to,went.url.pathname,went.url.searchParams.get('room')],[307,`/chat?room=${ROOM}`,'/chat',ROOM],'a member is sent to the normal room');
  await b.page.waitForSelector(COMPOSER,{visible:true,timeout:90000*scale});
  assert.equal(await b.page.$('[data-chat-only]'),null);
  assert(await visible(b.page,'button[aria-label="Chat settings"]'),'the member is in the full chat');
  // A room the member cannot open: sent on to the normal chat, which keeps them out of it.
  const admins=await lands(b.page,'/chat/popout?room=admins');
  assert.deepEqual([admins.first,admins.to,admins.url.pathname],[307,'/chat?room=admins','/chat']);
  assert.notEqual(admins.url.searchParams.get('room'),'admins');
  assert.equal(await b.page.$('[data-chat-only]'),null);
 }
 // The admin: an unknown room, or none, is the normal chat.
 for(const path of ['/chat/popout?room=no-such-room','/chat/popout',`/chat/popout?room=${ROOM}&room=social`]){
  const went=await lands(a.page,path);
  assert.deepEqual([went.first,went.to,went.url.pathname],[307,'/chat','/chat'],path);
  assert.equal(await a.page.$('[data-chat-only]'),null,path);
 }
 // Signed out: the chat sign-in.
 {
  const out=await person(null);
  const went=await lands(out.page,POPOUT);
  assert.deepEqual([went.first,went.to],[307,`/chat/login?room=${ROOM}`]);
  assert.match(went.url.pathname,/login/);
  assert.equal(await out.page.$('[data-chat-only]'),null);
  await out.context.close();
 }
 console.log('PASS a member has no button and is sent to the normal room; unknown rooms and signed-out visitors are sent on');

 assert.deepEqual(errors,[],errors.join('\n'));
 console.log('chat-admin-popout browser test passed');
}finally{await browser.close();stub.close();}
