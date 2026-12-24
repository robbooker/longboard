// Production UI with current synthetic SQL, native Chromium touch/scroll and real send routes.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
const base=process.env.CHAT_TEST_URL||'http://localhost:3372',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54572';
for(const url of [base,fixture])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});assert.equal(r.status,200);return r.json();};
const sql=(sql,args=[])=>control('sql',{sql,args});
const {people:[alice,bob]}=await control('identity');await sql("update longboard_chat_conversations set status='accepted'");
await sql("delete from longboard_chat_messages where body like 'Keyboard %' or body='Nested keyboard reply'");
await sql("delete from longboard_chat_direct_messages where body like 'Keyboard %'");
const [conversation]=await sql('select * from longboard_chat_conversations where requester_id=$1 or recipient_id=$1',[alice.member.id]);
const roots=[];for(let i=0;i<35;i++)roots.push((await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Bob',$2,'main') returning *",[bob.member.id,'Keyboard history '+i]))[0]);
const [child]=await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug,reply_to_id) values($1,$1,'Bob','Nested keyboard reply','main',$2) returning *",[bob.member.id,roots.at(-1).id]);
for(let i=0;i<20;i++)await sql("insert into longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values($1,$2,gen_random_uuid(),$3)",[conversation.id,bob.member.id,'Keyboard private history '+i]);
const browser=await puppeteer.launch({headless:true,executablePath:'/usr/bin/chromium',args:['--no-sandbox']}),context=await browser.createBrowserContext(),p=await context.newPage(),errors=[];p.on('pageerror',e=>errors.push(e.message));
const room='textarea[aria-label="Message LB"]',thread='[aria-label="Comment replies"] textarea[data-chat-composer]',dm='[aria-label="Private conversation"] textarea[data-chat-composer]';
const pause=ms=>new Promise(r=>setTimeout(r,ms));
const ready=async s=>{await p.waitForSelector(s,{visible:true});await p.waitForFunction(s=>Object.keys(document.querySelector(s)).some(k=>k.startsWith('__reactProps$')),{},s);};
const set=async(s,value)=>{await p.focus(s);await p.$eval(s,(e,value)=>{Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value').set.call(e,value);e.dispatchEvent(new Event('input',{bubbles:true}));},value);};
const focused=s=>p.$eval(s,e=>document.activeElement===e);
// aimed() runs once the aim is settled, before the finger comes down.
// The helper scrolls its target into view, also after the phone is turned, so a touch says nothing
// about where the page left the list. What the page must keep when the phone turns (the newest
// message in view; a reader of older messages left alone) is read by stand() and turn() below,
// before any helper scroll. Each helper scroll is logged.
const touch=async(s,dx=0,dy=0,{aimed}={})=>{
 const node=await p.$(s);assert(node,s);await node.evaluate(e=>e.scrollIntoView({block:'nearest'}));
 // #488: aim once the element has stopped moving and the point reaches it. A late re-read or the room
 // following its newest message can move the list between measuring and touching, and the touch could
 // then start on the row's reply button (a control, so no dismissal).
 // #666: two ways a touch aimed at a message used to land on a control (no dismissal there):
 // 1. Chromium gives a touch that comes down within a pixel of a button to the button. The "N new
 //    messages" pill lies over the top half of the last message, and the old aim (the middle of the
 //    text) was half a pixel under it: the first tap of this test always went to the pill. So the aim
 //    is a point whose surroundings (3 px each way) all belong to the target.
 // 2. The aim is taken in the page and the finger comes down in a second call, so the page can move
 //    in between (a reply link drawn under the message lifts it by the link's height). A person puts
 //    the finger on what they see: the page says what the touch really landed on, and a touch that
 //    missed is lifted and aimed again.
 const cdp=await p.createCDPSession();let x,y;
 for(let tries=0;;tries++){
  let again;({x,y,again}=await node.evaluate(async e=>{let again=0;const own=(x,y)=>[-3,0,3].every(dx=>[-3,0,3].every(dy=>e.contains(document.elementFromPoint(x+dx,y+dy))));let last='';for(let i=0;i<120;i++){const r=e.getBoundingClientRect(),y=r.y+Math.min(r.height/2,25),x=[Math.min(r.width/2,100),12,r.width-12,r.width/2].map(dx=>r.x+dx).find(x=>own(x,y))??r.x+Math.min(r.width/2,100),at=`${x},${y}`;if(at===last&&own(x,y)){window.keyboardTouchLanded=null;window.addEventListener('touchstart',event=>{window.keyboardTouchLanded=e.contains(event.target)||String(event.target.outerHTML).slice(0,160);},{capture:true,once:true,passive:true});return {x,y,again};}/* Turning the phone lays the page out again after the first look: bring the target back into view, as a person scrolls to what they mean to touch. */if(!own(x,y)){e.scrollIntoView({block:'nearest'});again++;}last=at;await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);}const r=e.getBoundingClientRect();throw Error(`the touch target kept moving or was covered: it stands at ${Math.round(r.x)},${Math.round(r.y)} ${Math.round(r.width)}x${Math.round(r.height)} in a ${innerWidth}x${innerHeight} page, under ${String(document.elementFromPoint(r.x+Math.min(r.width/2,100),r.y+Math.min(r.height/2,25))?.outerHTML).slice(0,120)}`);}));if(again)console.log(`touch on ${s}: the target was covered or out of view after the first look (${again} more scroll${again>1?'s':''} into view)`);if(aimed)await aimed();
  await cdp.send('Input.dispatchTouchEvent',{type:'touchStart',touchPoints:[{x,y}]});
  const landed=await p.evaluate(async()=>{for(let i=0;window.keyboardTouchLanded===null&&i<60;i++)await new Promise(requestAnimationFrame);return window.keyboardTouchLanded;});if(landed===true)break;
  await cdp.send('Input.dispatchTouchEvent',{type:'touchCancel',touchPoints:[]});console.log(`touch on ${s} came down on ${landed??'nothing (no touch seen)'}; aiming again`);assert(tries<5,`the touch kept landing beside ${s}: ${landed}`);
 }
 if(dx||dy)for(let i=1;i<=6;i++){await cdp.send('Input.dispatchTouchEvent',{type:'touchMove',touchPoints:[{x:x+dx*i/6,y:y+dy*i/6}]});await pause(20);}
 await cdp.send('Input.dispatchTouchEvent',{type:'touchEnd',touchPoints:[]});await cdp.detach();await pause(100);
};
// Turning the phone. stand() only reads where the list of the row `s` stands (no scrolling into view):
// how far it is from its end, whether any of the newest message shows, and which row is the first wholly in view.
// settled() waits until the list stands the same at two looks in a row (after a turn: at its new width).
// rested() is for "the reader was not moved": the list's own layout watcher is made to run once more
// (it runs on visibilitychange), and the list must then stand the same for 20 looks in a row (40
// frames), so a pull that comes a few frames after the turn is caught and not waited out.
const stand=(s,row=null)=>p.$eval(s,(e,row)=>{const pane=e.closest('article').parentElement,edge=pane.getBoundingClientRect(),all=[...pane.querySelectorAll(':scope>article')],seen=a=>{const r=a.getBoundingClientRect();return r.top<edge.bottom-1&&r.bottom>edge.top+1;};return {width:pane.clientWidth,gap:pane.scrollHeight-pane.scrollTop-pane.clientHeight,newest:seen(all.at(-1)),first:Math.max(all.findIndex(a=>seen(a)&&a.getBoundingClientRect().top>=edge.top-1),all.findIndex(seen)),kept:row===null?null:seen(all[row])};},row);
const settled=async(s,width=null,row=null,looks=1)=>{await p.evaluate(async(s,width,looks)=>{let last='',same=0;for(let i=0;i<240+looks;i++){const pane=document.querySelector(s)?.closest('article').parentElement,at=pane&&`${pane.clientWidth},${pane.clientHeight},${pane.scrollTop},${pane.scrollHeight}`;same=pane&&pane.clientWidth!==width&&at===last?same+1:0;if(same>=looks)return;last=at;await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);}throw Error('the list did not come to rest'+(width===null?'':' at a new width after the phone was turned'));},s,width,looks);return stand(s,row);};
const rested=async(s,width=null,row=null)=>{await settled(s,width);const before=await stand(s);await p.evaluate(()=>document.dispatchEvent(new Event('visibilitychange')));const after=await settled(s,width,row,20);return {...after,moved:Math.abs(after.gap-before.gap)>1};};
const turn=async(viewport,s,row=null,rest=false)=>{const {width}=await stand(s);await p.setViewport({...viewport,isMobile:true,hasTouch:true});return (rest?rested:settled)(s,width,row);};
const portrait={width:390,height:844},landscape={width:844,height:390};
const content=()=>`#chat-message-${roots.at(-1).id} p`;
const hold=async predicate=>{
 let held,release;await p.setRequestInterception(true);
 const listener=async request=>{if(!held&&predicate(request)){held=request;const response=await fetch(request.url(),{method:request.method(),headers:request.headers(),body:request.postData()});assert(response.ok,'Actual send route succeeded');const body=await response.text();await new Promise(r=>{release=r;});await request.respond({status:response.status,contentType:'application/json',body}).catch(()=>{});}else await request.continue().catch(()=>{});};p.on('request',listener);
 // held: the tap sent the request; release: the real send route answered (scaled: the route itself takes
 // seconds on a shared CI runner, which overran the fixed 6 s and failed here).
 return {ready:async()=>{const budget=300*(Number(process.env.CHAT_TIMING_SCALE)||1);for(let i=0;!release&&i<budget;i++)await pause(20);assert(held,'Expected the tap to send the message');assert(release,'Expected held real send response');},finish:async()=>{const response=p.waitForResponse(r=>r.request()===held);release();await response;await pause(180);p.off('request',listener);await p.setRequestInterception(false);}};
};
// #488: reread makes the room read its history again while the send's answer is still held, the way
// the room's own 2-second check sometimes did on CI. The saved copy then arrived before the answer,
// and the room showed the message twice until the answer came (the pending copy then went, and a
// reader near the bottom was moved).
const sendRace=async(input,target,path,body,swipe=false,reread=false)=>{
 await set(input,body);const gate=await hold(r=>new URL(r.url()).pathname===path&&r.method()==='POST'&&r.postData()?.includes(body));
 const submit=await p.$eval(input,async e=>{const b=e.form.querySelector('button:not([type]),button[type=submit]');b.scrollIntoView({block:'nearest'});/* The composer redraws for the new text: aim once the button is enabled and has stopped moving. */let last='';for(;;){const r=b.getBoundingClientRect(),at=`${r.x},${r.y},${r.width},${r.height}`;if(at===last&&!b.disabled)return {x:r.x+r.width/2,y:r.y+r.height/2};last=at;await new Promise(requestAnimationFrame);await new Promise(requestAnimationFrame);}});await p.touchscreen.tap(submit.x,submit.y);await gate.ready();await touch(target,0,swipe?65:0);assert.equal(await focused(input),false,'deliberate dismissal before ACK');
 if(reread){// The room's reads go out batched in /api/chat/updates; wait for what the reader sees: the saved copy.
  await p.evaluate(()=>window.dispatchEvent(new Event('chat-room-refresh')));
  await p.waitForFunction(body=>[...document.querySelectorAll('[role="log"] article:not([data-pending])')].some(a=>a.textContent.includes(body)),{timeout:30000},body);await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
  const copies=await p.$$eval('[role="log"] article',(rows,body)=>rows.filter(a=>a.textContent.includes(body)).map(a=>a.dataset.pending?'pending':'saved'),body);assert.deepEqual(copies,['saved'],'a re-read that lands before the send is answered shows the message once');}
 await pause(350);const measure=e=>{const pane=e.closest('article').parentElement;return {top:pane.scrollTop,height:pane.scrollHeight,client:pane.clientHeight,anchor:e.closest('article').getBoundingClientRect().top,url:location.href};};const before=await p.$eval(target,measure);await gate.finish();const after=await p.$eval(target,measure);console.log('ACK scroll',body,{before,after});assert(Math.abs(after.anchor-before.anchor)<2,'late ACK preserves the visible message anchor across layout changes');assert.equal(await focused(input),false,'late ACK must not refocus');assert.equal(await p.$eval(target,e=>location.href),before.url);assert.equal(await p.$eval(input,e=>e.value),'');
};
try{
 console.log('Browser '+await browser.version());await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
 // The dev-server badge sits over the phone composer's + button; production has none.
 await p.evaluateOnNewDocument(()=>document.addEventListener('DOMContentLoaded',()=>{const s=document.createElement('style');s.textContent='nextjs-portal{display:none!important}';document.head.append(s);}));
 // UI-PHONE-NAV: plain /chat opens a phone on the room list; a room link opens that conversation.
 await p.goto(base+'/login?next=%2Fchat%3Froom%3Dmain');await ready('#li-email');await p.reload({waitUntil:'networkidle0'});await p.type('#li-email',alice.email);await p.type('#li-password','demo-only');await p.click('button[type=submit]');await ready(room);
 await p.evaluate(()=>{window.keyboardTouchDefaults=[];document.addEventListener('touchend',e=>window.keyboardTouchDefaults.push(e.defaultPrevented));});
 for(const viewport of [{width:390,height:844},{width:844,height:390}]){
  await p.setViewport({...viewport,isMobile:true,hasTouch:true});await set(room,'Orientation draft');await touch(content());assert.equal(await focused(room),false);assert.equal(await p.$eval(room,e=>e.value),'Orientation draft');
  await p.focus(room);await touch(content(),0,65);assert.equal(await focused(room),false);
  await p.focus(room);await touch(content(),0,-65);assert.equal(await focused(room),true,'upward history swipe keeps composer focus');
  // A rightward swipe on a message now opens its replies (HOVER-ACTIONS), so check a leftward one.
  await p.focus(room);await touch(content(),-65,0);assert.equal(await focused(room),true,'horizontal gesture keeps composer focus');
 }
 await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
 await sendRace(room,content(),'/api/chat','Keyboard room held success',true);
 const sent=await sql('select body from longboard_chat_messages where member_id=$1 and body=$2',[alice.member.id,'Keyboard room held success']);assert.equal(sent.length,1);
 // The swipe that put the keyboard away left the room a little above its end, the newest message still in view: turning the phone keeps it in view, both ways.
 let at=await settled(content());assert(at.newest&&at.gap>2,`before turning, the room stands a little above its end with the newest message in view (${JSON.stringify(at)})`);
 at=await turn(landscape,content());assert(at.newest,`the room keeps the newest message in view when the phone is turned (${JSON.stringify(at)})`);
 at=await turn(portrait,content());assert(at.newest,`the room keeps the newest message in view when the phone is turned back (${JSON.stringify(at)})`);
 // At the very end (an upward swipe takes the room there): it is at the very end after each turn.
 await touch(content(),0,-120);at=await settled(content());assert(at.gap<=2,`the upward swipe reaches the end of the room (${JSON.stringify(at)})`);
 at=await turn(landscape,content());assert(at.gap<=2&&at.newest,`a room at its newest message is still there when the phone is turned (${JSON.stringify(at)})`);
 at=await turn(portrait,content());assert(at.gap<=2&&at.newest,`a room at its newest message is still there when the phone is turned back (${JSON.stringify(at)})`);
 // Messages that arrive while nobody looks after the list (the replies are open over it), then a turn, then back: the reader, a little above the end before, is where they were, and no message they have not seen is passed over.
 {await touch(content(),0,65);const near=await settled(content());assert(near.newest&&near.gap>2,`the downward swipe leaves the room a little above its end (${JSON.stringify(near)})`);
  await p.$eval(`#chat-message-${roots.at(-1).id} button[data-has-replies]`,e=>e.click());await ready(thread);
  const arrived=[];for(let i=0;i<12;i++)arrived.push((await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Bob',$2,'main') returning *",[bob.member.id,'Keyboard arrival '+i]))[0]);
  await p.evaluate(()=>window.dispatchEvent(new Event('chat-room-refresh')));await p.waitForFunction(id=>!!document.getElementById('chat-message-'+id),{timeout:40000},arrived.at(-1).id);
  await p.setViewport({...landscape,isMobile:true,hasTouch:true});await p.click('[aria-label="Close replies"]');await ready(room);
  at=await rested(content(),near.width,near.first);const passed=await p.$eval(`#chat-message-${arrived[0].id}`,e=>e.getBoundingClientRect().bottom<=e.parentElement.getBoundingClientRect().top+1);
  assert(!at.newest&&at.first<=near.first&&!passed,`messages that came while the replies covered the room are not passed over when the phone was turned meanwhile (${JSON.stringify({near,at,passed})})`);
  // The reader is now up among older messages (twelve unseen ones below): not pulled to the end by a turn, and the first row they saw is still in view.
  const up=at;at=await turn(portrait,content(),up.first,true);assert(!at.newest&&at.gap>150&&at.kept,`a reader of older messages in the room is not pulled to the end when the phone is turned, and keeps their place (${JSON.stringify({up,at})})`);
  at=await turn(landscape,content(),up.first,true);assert(!at.newest&&at.gap>150&&at.kept,`a reader of older messages in the room is not pulled to the end when the phone is turned again, and keeps their place (${JSON.stringify({up,at})})`);
  await p.setViewport({...portrait,isMobile:true,hasTouch:true});await settled(content(),at.width);}
 await set(room,'Room preserved draft');await touch('[aria-label="Add to message"]');await p.waitForSelector('[aria-label="Message additions"]',{visible:true});assert.equal(await p.$eval(room,e=>e.value),'Room preserved draft');await p.keyboard.press('Escape');await p.focus(room);await touch(room,0,35);assert.equal(await focused(room),true,'textarea scrolling is excluded');
 // Native touch scroll moves history while the downward gesture dismisses focus.
 const feed=`#chat-message-${roots.at(-1).id}`;await p.$eval(feed,e=>{e.parentElement.scrollTop=e.parentElement.scrollHeight/2;});await p.focus(room);
 // #666: the finger used to come down 80 px into the list, on whatever was there: a name or a reply
 // button when the list stood a few pixels differently (a control: no dismissal). It now comes down on
 // the text of a message well inside the list, aimed like every other touch here.
 const box=await p.$eval(feed,e=>{const pane=e.parentElement,edge=pane.getBoundingClientRect(),row=[...pane.querySelectorAll('article[id^="chat-message-"]')].find(a=>{const r=a.querySelector('p')?.getBoundingClientRect();return r&&r.top>edge.top+60&&r.bottom<edge.bottom-80;});return {row:row.id};});
 // The list's position is taken once the helper has placed its aim, with the finger still up, so only the finger's own drag can account for the scroll.
 let top=null;await touch(`#${box.row} p`,0,60,{aimed:async()=>{top=await p.$eval(feed,e=>e.parentElement.scrollTop);}});assert.equal(await focused(room),false);assert(top!==null&&await p.$eval(feed,(e,before)=>e.parentElement.scrollTop<before,top),'native downward history scrolling still occurs');
 // A member's sends are 1.5 s apart at least (chat_send_message's burst rule): wait out the first one.
 const [{created_at:lastSent}]=await sql('select max(created_at) as created_at from longboard_chat_messages where member_id=$1',[alice.member.id]);while(Date.now()-new Date(lastSent).getTime()<1700)await pause(50);
 await sendRace(room,content(),'/api/chat','Keyboard room reread success',true,true);
 assert.equal((await sql('select body from longboard_chat_messages where member_id=$1 and body=$2',[alice.member.id,'Keyboard room reread success'])).length,1);await set(room,'Room preserved draft');
 console.log('PASS room portrait/landscape tap/downward dismissal, upward/horizontal/input preservation, native scrolling, real send and held ACK, one copy after a re-read before the ACK.');
 await p.$eval(feed,e=>e.scrollIntoView({block:'nearest'}));await p.click(feed+' button[data-has-replies]');await ready(thread);
 // #301: replies are one level, so the reply is sent in the original message's conversation.
 assert.equal(await p.$eval('[aria-label="Original comment"]',e=>e.getAttribute('data-thread-message-id')),roots.at(-1).id);
 await set(thread,'Nested retained draft');await touch('[aria-label="Original comment"] p');assert.equal(await focused(thread),false);assert.equal(await p.$eval(thread,e=>e.value),'Nested retained draft');
 await sendRace(thread,'[aria-label="Original comment"] p','/api/chat','Keyboard nested held success');assert.equal((await sql('select id from longboard_chat_messages where member_id=$1 and reply_to_id=$2 and body=$3',[alice.member.id,roots.at(-1).id,'Keyboard nested held success'])).length,1);await p.click('[aria-label="Close replies"]');await ready(room);assert.equal(await p.$eval(room,e=>e.value),'Room preserved draft');
 console.log('PASS replies tap and held ACK, persisted reply send, room draft preserved.');
 // UI-PHONE-NAV: on a phone, back returns to the room/DM list.
 await p.click('[aria-label="Back to all chats"]');await p.waitForFunction(()=>!document.querySelector('nav[aria-label="Chat rooms"]').inert);await p.waitForFunction(()=>[...document.querySelectorAll('[aria-label="Private conversations"] button')].some(e=>e.textContent.includes('Bob')));for(const button of await p.$$('[aria-label="Private conversations"] button'))if(await button.evaluate(e=>e.textContent.includes('Bob'))){await button.click();break;}await ready(dm);
 const dmBody='[aria-label="Private conversation"] article:last-child [class*="messageBody"]';await ready(dmBody);await set(dm,'Private retained draft');await touch(dmBody);assert.equal(await focused(dm),false);assert.equal(await p.$eval(dm,e=>e.value),'Private retained draft');
 await sendRace(dm,dmBody,'/api/chat/inbox','Keyboard DM held success',true);assert.equal((await sql('select body from longboard_chat_direct_messages where sender_id=$1 and body=$2',[alice.member.id,'Keyboard DM held success'])).length,1);
 await set(dm,'Private final draft');await p.screenshot({path:'/tmp/chat-mobile-keyboard-portrait.png'});
 // Turning the phone (the owner's rule: a conversation on its newest message is still on it afterwards).
 // 1. As the test stands here: the swipe that put the keyboard away left the list a little above its end, the newest message still in view. It is in view after turning. This is read before touch() below scrolls anything into view.
 at=await settled(dmBody);assert(at.newest&&at.gap>2,`before turning, the conversation stands a little above its end with the newest message in view (${JSON.stringify(at)})`);
 at=await turn(landscape,dmBody);assert(at.newest,`the conversation keeps the newest message in view when the phone is turned (${JSON.stringify(at)})`);
 await touch(dmBody);assert.equal(await focused(dm),false);assert.equal(await p.$eval(dm,e=>e.value),'Private final draft');await p.screenshot({path:'/tmp/chat-mobile-keyboard-landscape.png'});
 at=await turn(portrait,dmBody);assert(at.newest,`the conversation keeps the newest message in view when the phone is turned back (${JSON.stringify(at)})`);
 // 2. At the very end (an upward swipe takes the list there): it is at the very end after each turn.
 await touch(dmBody,0,-120);at=await settled(dmBody);assert(at.gap<=2,`the upward swipe reaches the end of the conversation (${JSON.stringify(at)})`);
 at=await turn(landscape,dmBody);assert(at.gap<=2&&at.newest,`a conversation at its newest message is still there when the phone is turned (${JSON.stringify(at)})`);
 at=await turn(portrait,dmBody);assert(at.gap<=2&&at.newest,`a conversation at its newest message is still there when the phone is turned back (${JSON.stringify(at)})`);
 // 3. Messages sent while the reader is back on the list of chats, then a turn (lying down, the phone shows the conversation beside the list again, without a tap): no message they have not seen is passed over.
 // The conversation takes these messages in only once it is on screen again (it takes none in while it is closed or the page is hidden), so unlike the room's case above this one passes without the stale-note guards too; those are held for the conversation by the unit tests.
 {await touch(dmBody,0,65);const near=await settled(dmBody);assert(near.newest&&near.gap>2,`the downward swipe leaves the conversation a little above its end (${JSON.stringify(near)})`);
  await p.click('[aria-label="Back to all chats"]');await p.waitForFunction(()=>!document.querySelector('nav[aria-label="Chat rooms"]').inert);
  for(let i=0;i<12;i++)await sql("insert into longboard_chat_direct_messages(conversation_id,sender_id,client_id,body) values($1,$2,gen_random_uuid(),$3)",[conversation.id,bob.member.id,'Keyboard private arrival '+i]);
  await p.setViewport({...landscape,isMobile:true,hasTouch:true});await ready(dm);await p.waitForFunction(()=>[...document.querySelectorAll('[aria-label="Private conversation"] article')].some(a=>a.textContent.includes('Keyboard private arrival 11')),{timeout:40000});
  at=await rested(dmBody,near.width);const passed=await p.$eval(dmBody,e=>{const pane=e.closest('article').parentElement,first=[...pane.querySelectorAll(':scope>article')].find(a=>a.textContent.includes('Keyboard private arrival 0'));return first.getBoundingClientRect().bottom<=pane.getBoundingClientRect().top+1;});
  assert(!at.newest&&!passed,`messages that came while the conversation was closed are not passed over when the phone was turned meanwhile (${JSON.stringify({near,at,passed})})`);
  await p.setViewport({...portrait,isMobile:true,hasTouch:true});await ready(dm);await ready(dmBody);await settled(dmBody,at.width);}
 // 4. A reader who went up to older messages is not pulled to the end, and the first row they saw is still in view.
 const upper=await p.$eval(dmBody,e=>{const pane=e.closest('article').parentElement,edge=pane.getBoundingClientRect();return [...pane.querySelectorAll(':scope>article')].findIndex(a=>{const r=a.querySelector('[class*="messageBody"]')?.getBoundingClientRect();return r&&r.top>edge.top+60;})+1;});
 await touch(`[aria-label="Private conversation"] article:nth-of-type(${upper}) [class*="messageBody"]`,0,300);const up=await settled(dmBody);assert(!up.newest&&up.gap>150,`the downward swipe takes the reader up to older messages (${JSON.stringify(up)})`);
 at=await turn(landscape,dmBody,up.first,true);assert(!at.newest&&at.gap>150&&at.kept,`a reader of older messages is not pulled to the end when the phone is turned, and keeps their place (${JSON.stringify({up,at})})`);
 at=await turn(portrait,dmBody,up.first,true);assert(!at.newest&&at.gap>150&&at.kept,`a reader of older messages is not pulled to the end when the phone is turned back, and keeps their place (${JSON.stringify({up,at})})`);
 console.log('PASS mobile portaled DM tap/swipe/held ACK, exact send persistence and draft/orientation preservation.');
 assert(await p.evaluate(()=>window.keyboardTouchDefaults.every(value=>value===false)),'native touch defaults remain unprevented');
 // A wide touch layout exercises simultaneous Quad panes, while mouse clicks stay native.
 await p.setViewport({width:1440,height:1000,hasTouch:true});await p.goto(base+'/chat/quad');await p.waitForSelector('select');await p.select('select','dm:'+conversation.id);await ready(dm);await ready(dmBody);await set(dm,'Quad DM retained');
 await p.$eval(dm,e=>{window.otherPaneBlurCalls=0;const blur=e.blur;e.blur=function(){window.otherPaneBlurCalls++;return blur.call(this);};});await touch('[data-pane="true"][data-room="social"] article p');assert.equal(await p.evaluate(()=>window.otherPaneBlurCalls),0,'other Quad watcher does not call blur on this composer');await p.focus(dm);await touch('[aria-label="Private conversation"] article:last-child [class*="messageBody"]');assert.equal(await focused(dm),false);
 const social='[data-pane="true"][data-room="social"] textarea[data-chat-composer]';await ready(social);await set(social,'Quad room draft');await touch('[data-pane="true"][data-room="social"] article p');assert.equal(await focused(social),false);assert.equal(await p.$eval(social,e=>e.value),'Quad room draft');await p.screenshot({path:'/tmp/chat-mobile-keyboard-quad.png'});
 const selectors=await p.$$('select');await selectors[1].select('room:main');await ready('[data-pane="true"] '+room);await ready(feed+' button[data-has-replies]');await p.click(feed+' button[data-has-replies]');await ready(thread);await set(thread,'Quad reply retained');await touch('[aria-label="Original comment"] p',0,65);assert.equal(await focused(thread),false);assert.equal(await p.$eval(thread,e=>e.value),'Quad reply retained');await p.click('[aria-label="Close replies"]');
 await p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});await p.click('[aria-label="Choose visible conversation"] button:first-child');await ready(dm);await ready(dmBody);await set(dm,'Quad mobile draft');await touch(dmBody);assert.equal(await focused(dm),false);assert.equal(await p.$eval(dm,e=>e.value),'Quad mobile draft');await p.screenshot({path:'/tmp/chat-mobile-keyboard-quad-mobile.png'});
 assert.deepEqual(errors,[]);console.log('PASS Quad pane ownership/DM portal, room/reply dismissal and mobile pane selection, no browser runtime errors.');
}catch(error){console.error('Runtime errors',errors);console.error('Page',p.url(),await p.evaluate(()=>document.body.innerText));await p.screenshot({path:'/tmp/chat-mobile-keyboard-failure.png'}).catch(()=>{});throw error;}finally{await browser.close();}
