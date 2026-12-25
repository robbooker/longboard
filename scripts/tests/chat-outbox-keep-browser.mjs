// OUTBOX-KEEP: a message that could not be sent is never lost. Signed out (401): every waiting message
// stays on the device across a reload, is not sent or shown for another member, and goes once the same
// member is back. A refused message stays "Not sent" across a reload. A paused room (423) and the DM
// route's catch-all 409 wait. A lost answer ends as delivered once; an answer that says the client id is
// already taken is not "Not sent". One message never has two requests out, and cannot be deleted in flight.
// Signed-out mode ends by itself once the member is back (one attempt on focus, never a timer). A page that
// is not the chat's own answer (403 HTML) waits. Nothing waiting is dropped at the 50 cap or after 24 hours.
// A DM whose conversation has closed says so. A held first message holds the next one back.
// Run against the isolated chat-mobile-fixture.mjs with `next dev --port 3479`.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
const base='http://localhost:3479';
const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
try{
 await browser.defaultBrowserContext().overridePermissions(base,['clipboard-read','clipboard-write','clipboard-sanitized-write']);
 const page=await browser.newPage();await page.setViewport({width:390,height:844});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 // next dev reloads the page when a hot update can't be fetched; keep its update socket closed. Also count
 // every time the DM outbox takes its lock (one per delivery run), to show a skipped DM does not spin.
 await page.evaluateOnNewDocument(()=>{const Real=window.WebSocket;window.WebSocket=new Proxy(Real,{construct(T,args){if(String(args[0]).includes('/_next/webpack-hmr')){const fake=new EventTarget();Object.assign(fake,{readyState:0,send(){},close(){},url:String(args[0])});return fake;}return Reflect.construct(T,args);}});
  window.__dmRuns=[];if(navigator.locks){const request=navigator.locks.request.bind(navigator.locks);navigator.locks.request=(name,...rest)=>{if(String(name).endsWith(':dm'))window.__dmRuns.push(Date.now());return request(name,...rest);};}});
 const composer='textarea[aria-label="Message LB"]';
 const scale=Number(process.env.CHAT_TIMING_SCALE)||1;
 // Every room/DM send attempt the browser makes, with when it started and how it ended.
 const sends=[],overlaps=[],attemptOf=new WeakMap(),held=[];
 // How the next send requests are answered: fail (every one) / once (the next one) with this status and
 // error; hold (kept unanswered until released); lost (the server gets it, the browser is told 503);
 // mismatch (the server first gets the same client id with other text, then this request).
 const mode={fail:0,once:0,error:'chat_status_unavailable',hold:false,lost:false,mismatch:false,html:false,listDown:false};
 const until=async(test,timeout,label)=>{const end=Date.now()+timeout;while(!await test()){if(Date.now()>end)throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(sends)}`);await new Promise(r=>setTimeout(r,25));}};
 const of=text=>sends.filter(s=>s.body===text);
 const settled=text=>of(text).every(s=>s.endedAt!==null);
 const statuses=text=>of(text).map(s=>s.status);
 const oneId=text=>new Set(of(text).map(s=>s.clientId)).size===1;
 const ready=async()=>{await page.waitForSelector(composer);await page.waitForFunction(c=>Object.keys(document.querySelector(c)).some(k=>k.startsWith('__reactProps')),{},composer);};
 const login=async email=>{await page.goto(`${base}/login?next=%2Fchat`);await page.waitForSelector('#li-email');/* a signed-out chat may be on its own way here */await page.reload({waitUntil:'networkidle0'});for(const [field,value] of [['#li-email',email],['#li-password','demo-only']]){await page.click(field,{clickCount:3});await page.keyboard.press('Backspace');await page.type(field,value);}/* the form remembers the last email */await page.click('button[type="submit"]');await ready();};
 // The session ends without the app's own Sign out (which clears that member's outbox on purpose).
 // The chat is left first, for a plain file of this site that runs none of the app's code, and only then
 // do the cookies and the saved sign-in go. Ended under the open chat, the session's loss made the chat
 // start its own move to the sign-in page (after its next 401) at a moment nobody chose; when that move
 // was under way as the test left the page, Puppeteer's goto never came back and the run timed out.
 const sessionEnds=async()=>{await page.goto(`${base}/chat-icon-192.png`);await page.waitForFunction(()=>location.pathname==='/chat-icon-192.png');
  await page.deleteCookie(...await page.cookies());await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('sb-'))localStorage.removeItem(k);});};
 await login('alice@example.test');
 await page.setRequestInterception(true);
 page.on('request',async r=>{let body=null;try{body=JSON.parse(r.postData()||'null');}catch{}
  // listDown: the DM conversation list cannot be loaded (it comes with the chat's combined updates request).
  if(mode.listDown&&r.method()==='POST'&&new URL(r.url()).pathname==='/api/chat/updates')return void r.respond({status:503,contentType:'application/json',body:JSON.stringify({error:'updates_unavailable'})});
  if(!(r.method()==='POST'&&/\/api\/chat(\/inbox)?$/.test(new URL(r.url()).pathname)&&body?.action==='send'))return void r.continue();
  const attempt={path:new URL(r.url()).pathname,clientId:body.clientId,body:body.body,startedAt:Date.now(),endedAt:null,status:null};
  if(sends.some(s=>s.clientId===attempt.clientId&&s.endedAt===null))overlaps.push(attempt.body);
  sends.push(attempt);attemptOf.set(r,attempt);
  const status=mode.fail||mode.once;
  // html: the answer is a page put in front of the chat (a firewall or challenge page), not the chat's own.
  if(status){mode.once=0;return void r.respond(mode.html?{status,contentType:'text/html',body:'<!doctype html><html><body>Checking your browser before you continue.</body></html>'}:{status,contentType:'application/json',body:JSON.stringify({error:mode.error})});}
  if(mode.hold)return void held.push(r);
  if(mode.lost){mode.lost=false;const real=await fetch(r.url(),{method:'POST',headers:r.headers(),body:r.postData()});attempt.reached=real.status;return void r.respond({status:503,contentType:'application/json',body:JSON.stringify({error:'chat_status_unavailable'})});}
  if(mode.mismatch){mode.mismatch=false;const first=await fetch(r.url(),{method:'POST',headers:r.headers(),body:JSON.stringify({...body,body:`${body.body} (first copy)`})});attempt.first=first.status;}
  void r.continue();});
 const ended=r=>{const attempt=attemptOf.get(r);if(attempt&&attempt.endedAt===null){attempt.status=r.response()?.status()??0;attempt.endedAt=Date.now();}};
 page.on('requestfinished',ended);page.on('requestfailed',ended);
 const release=()=>{for(const r of held.splice(0))void r.continue();};
 // The attempts since `from`: each started after the one before was answered, only "wait" answers (429) before the last, which was accepted.
 const afterHold=(text,from)=>{const since=of(text).slice(from);return since.length>=1&&since.at(-1).status===200&&since.slice(0,-1).every(s=>s.status===429)&&since.every((s,i)=>i===0||s.startedAt>=since[i-1].endedAt);};
 // The server takes one room message per member every 1.5s; where the test's own copy of a send must be
 // accepted, start only once that long has passed since the last accepted room message.
 const roomLimitClear=()=>until(()=>Date.now()-Math.max(0,...sends.filter(s=>s.path==='/api/chat'&&s.status===200).map(s=>s.endedAt))>=1700,5000,'the room rate limit to clear');
 // Failed with `status` (or the server's "too soon" 429) every time until the last attempt, which was accepted.
 const failedThenAccepted=(text,status)=>{const all=statuses(text);return all.length>=2&&all[0]===status&&all.at(-1)===200&&all.slice(0,-1).every(s=>s===status||s===429);};
 const stamp=Date.now().toString(36);
 const send=async text=>{await page.click(composer);await page.type(composer,text);await page.$eval(composer,e=>e.form.requestSubmit());await page.waitForFunction(c=>document.querySelector(c).value==='',{},composer);};
 const outbox=()=>page.evaluate(()=>Object.fromEntries(Object.keys(localStorage).filter(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:')).map(k=>[k,JSON.parse(localStorage.getItem(k))])));
 const stored=async()=>Object.values(await outbox()).flat();
 // A room row for `text`: what it says and which of its send buttons can be pressed.
 const roomRow=text=>page.evaluate(t=>{const el=[...document.querySelectorAll('article')].filter(e=>!e.parentElement.closest('article')).find(e=>e.textContent.includes(t));if(!el)return null;
  const buttons=[...el.querySelectorAll('button')].filter(b=>['Retry','Retry now','Try again','Delete'].includes(b.textContent.trim()));
  return {all:[...el.querySelectorAll('button')].map(b=>b.textContent.trim()),text:el.textContent,failed:el.hasAttribute('data-send-failed'),queued:el.hasAttribute('data-send-queued'),retrying:el.hasAttribute('data-send-retrying'),pending:el.hasAttribute('data-pending'),buttons:buttons.map(b=>b.textContent.trim()),enabled:buttons.filter(b=>!b.disabled).map(b=>b.textContent.trim())};},text);
 const roomCount=text=>page.$$eval('article',(els,t)=>els.filter(e=>!e.parentElement.closest('article')&&e.textContent.includes(t)).length,text);
 const roomIs=(text,test,label,timeout=10000*scale)=>until(async()=>{const row=await roomRow(text);return Boolean(row&&test(row));},timeout,label);
 const waiting=row=>row.queued&&row.text.includes('Waiting to send')&&!row.text.includes('Not sent')&&row.enabled.includes('Retry now')&&row.enabled.includes('Delete');
 const signedOut=row=>row.failed&&row.text.includes('Not sent')&&row.text.includes('Sign in again to send.')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Try again,Delete';
 const delivered=row=>!row.pending&&!row.failed&&!row.queued&&!row.retrying;
 const press=(text,label)=>page.evaluate((t,l)=>{const el=[...document.querySelectorAll('article')].filter(e=>!e.parentElement.closest('article')).find(e=>e.textContent.includes(t));const b=[...el.querySelectorAll('button')].find(b=>b.textContent.trim()===l);if(!b)throw new Error(`${l} is missing`);b.click();},text,label);
 // Everything that can start a delivery, in one go: the button, back online, window focus, tab shown again.
 const everyTrigger=(selector,text)=>page.evaluate((s,t)=>{const el=[...document.querySelectorAll(s)].find(e=>e.textContent.includes(t));[...el.querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry now').click();window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));},selector,text);

 const retryRoomWhenPossible=text=>page.waitForFunction(t=>{const row=[...document.querySelectorAll('article[data-send-queued], article[data-send-retrying]')].find(a=>a.textContent.includes(t));if(!row)return true;const b=[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry now'&&!b.disabled);if(!b)return false;b.click();return true;},{},text);
 const focus=()=>page.evaluate(()=>void window.dispatchEvent(new Event('focus')));
 // A request made now has come back: anything the app started before it is on the list of sends.
 const roundTrip=()=>page.evaluate(()=>fetch('/api/chat/version').then(r=>r.status));
 const clipboard=()=>page.evaluate(()=>navigator.clipboard.readText());

 // R1: a refused room message (400) is still "Not sent" after a reload, is never sent again, and goes when deleted.
 const refused=`Kept refused ${stamp}`;mode.once=400;mode.error='invalid_message';
 await send(refused);
 const isRefused=row=>row.failed&&row.text.includes('Not sent')&&row.text.includes('This message could not be sent.')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Delete';
 await roomIs(refused,isRefused,'the refused row');mode.error='chat_status_unavailable';
 assert.deepEqual((await stored()).map(i=>[i.body,i.failedReason]),[[refused,'This message could not be sent.']],'the refused message is kept on the device with its reason');
 await page.reload();await ready();
 await roomIs(refused,isRefused,'the refused row after a reload');
 const afterRefused=`After refused ${stamp}`;await send(afterRefused);await roomIs(afterRefused,delivered,'the next message',20000);
 assert.deepEqual(statuses(refused),[400],'the refused message was tried once, also after the reload and the next send');
 assert.equal(await roomCount(refused),1,'the refused row is shown once');
 await press(refused,'Delete');await until(async()=>await roomCount(refused)===0,5000,'the deleted row to go');
 assert.deepEqual(await stored(),[],'deleting it clears it from the device');
 console.log('PASS room: a refused message is still Not sent after a reload, is not sent again and can be deleted');

 // R2: signed out (401). Nothing is lost, nothing more is tried, another member does not get it, and it sends after sign-in.
 const kept=[1,2].map(i=>`Kept signed out ${stamp} ${i}`);mode.fail=401;mode.error='unauthenticated';
 await send(kept[0]);await roomIs(kept[0],signedOut,'the first signed-out row');
 await send(kept[1]);await roomIs(kept[1],signedOut,'the second signed-out row');await roomIs(kept[0],signedOut,'the first signed-out row, still');
 const aliceBox=await outbox(),[aliceKey]=Object.keys(aliceBox);
 assert.deepEqual(aliceBox[aliceKey].map(i=>[i.body,i.failedReason]),kept.map(t=>[t,undefined]),'both are stored, in order, as messages to send');
 const keptIds=aliceBox[aliceKey].map(i=>i.clientId);
 const roomTarget=aliceBox[aliceKey][0].target,memberId=decodeURIComponent(aliceKey.match(/^longboard-chat-outbox-v1:(.+)$/)[1]);
 assert.deepEqual([statuses(kept[0]),statuses(kept[1])],[[401],[]],'after the 401 nothing else was tried');
 // "Try again" while still signed out: one more attempt, and everything is kept.
 await press(kept[0],'Try again');await until(()=>of(kept[0]).length===2&&settled(kept[0]),10000*scale,'the Try again attempt');
 await roomIs(kept[0],signedOut,'the first row after Try again');await roomIs(kept[1],signedOut,'the second row after Try again');
 // The member reloads to sign in (still signed out): the stored messages come back, and are still kept.
 await page.reload();await ready();
 await until(()=>of(kept[0]).length===3&&settled(kept[0]),15000*scale,'the attempt after the reload');
 await roomIs(kept[0],signedOut,'the first row after the reload');await roomIs(kept[1],signedOut,'the second row after the reload');
 assert.deepEqual([statuses(kept[0]),statuses(kept[1])],[[401,401,401],[]],'the 401 stops the whole outbox every time');
 assert.deepEqual((await outbox())[aliceKey].map(i=>i.clientId),keptIds,'both are still on the device, unchanged');
 // A different member signs in on this device: they neither see nor send them.
 mode.fail=0;mode.error='chat_status_unavailable';await sessionEnds();await login('bob@example.test');
 // Their chat is up (the composer names them), and a request made after that has come back: a send started
 // when their outbox loaded would be on the list by now.
 await page.waitForFunction(c=>/Bob/.test(document.querySelector(c)?.placeholder??''),{},composer);await page.evaluate(()=>fetch('/api/chat/version').then(r=>r.status));
 assert.deepEqual([await roomCount(kept[0]),await roomCount(kept[1])],[0,0],'the other member does not see them');
 assert.deepEqual([of(kept[0]).length,of(kept[1]).length],[3,0],'the other member did not send them');
 const bobBox=await outbox();assert.deepEqual(bobBox[aliceKey].map(i=>i.clientId),keptIds,'they stay stored under the first member');assert.deepEqual(Object.keys(bobBox),[aliceKey],'the other member has no outbox of their own');
 // The first member signs in again: both go, in order, once, with the client ids they were typed with.
 await sessionEnds();await login('alice@example.test');
 await roomIs(kept[1],delivered,'the second kept message to be delivered',30000);await roomIs(kept[0],delivered,'the first kept message to be delivered');
 assert.deepEqual([statuses(kept[0]),statuses(kept[1])],[[401,401,401,200],[200]],'each was accepted once after sign-in');
 assert.deepEqual([of(kept[0]).at(-1).clientId,of(kept[1])[0].clientId],keptIds,'with the client ids given when typed');assert.ok(oneId(kept[0]));
 assert.ok(of(kept[0]).at(-1).endedAt<=of(kept[1])[0].startedAt,'in the order typed');
 assert.deepEqual(await stored(),[],'the outbox is empty');
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},kept[1]);
 assert.deepEqual([await roomCount(kept[0]),await roomCount(kept[1])],[1,1],'each is on the server once');
 console.log('PASS room: signed out keeps every message across a reload, another member neither sees nor sends them, and they send after sign-in');

 // R3: the timer, the button, "online" and focus together make ONE request; while it is out, Delete cannot be pressed.
 const single=`One request ${stamp}`;mode.fail=503;
 await send(single);await roomIs(single,waiting,'the waiting row');
 await until(()=>settled(single),5000,'the failed attempts to finish');
 mode.fail=0;mode.hold=true;const before=of(single).length;
 await everyTrigger('article[data-send-queued]',single);
 await until(()=>held.length===1,10000*scale,'the held request');
 await roomIs(single,row=>row.retrying&&row.text.includes('Sending...')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Retry now,Delete'&&row.enabled.length===0,'Sending... with Retry now and Delete both disabled');
 await press(single,'Delete');
 await page.evaluate(()=>{window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('focus'));});
 assert.equal(await roomCount(single),1,'a message in flight cannot be deleted');assert.equal((await stored()).filter(i=>i.body===single).length,1,'and is still on the device');
 assert.equal(of(single).length,before+1,'one request for all the triggers');assert.equal(held.length,1);
 mode.hold=false;release();
 await roomIs(single,delivered,'delivery after the held request',20000);
 // (The server may answer "too soon after your last message" (429) first; the app then asks again, one request at a time.)
 assert.ok(afterHold(single,before),`after the held request: one at a time, accepted once (${statuses(single)})`);assert.deepEqual(overlaps,[],'never two requests out for one message');assert.ok(oneId(single));
 assert.equal(of(single).at(-1).status,200);
 console.log('PASS room: timer, button, online and focus together make one request, and Delete is disabled in flight');

 // R4: the answer is lost after the server took the message. The retry is answered "already have it": delivered once.
 const lost=`Lost answer ${stamp}`;await roomLimitClear();mode.lost=true;
 await send(lost);await until(()=>of(lost).some(s=>s.status===200),15000*scale,'the retry after the lost answer');await roomIs(lost,delivered,'delivery after the lost answer');
 assert.deepEqual((await stored()).filter(i=>i.body===lost),[],'nothing is left to send');
 assert.equal(of(lost)[0].reached,200,'the server took the first attempt');assert.equal(of(lost)[0].status,503);assert.equal(of(lost).at(-1).status,200);assert.ok(oneId(lost));
 assert.equal(await roomCount(lost),1,'shown once');
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},lost);
 assert.equal(await roomCount(lost),1,'stored once on the server');
 console.log('PASS room: a lost answer then a retry ends as delivered once');

 // R5: the server already holds this client id with other text, so the first send arrived: never "Not sent".
 const twice=`Sent before ${stamp}`;await roomLimitClear();mode.mismatch=true;
 await send(twice);
 await until(async()=>settled(twice)&&of(twice).some(s=>s.status===409)&&(await stored()).length===0,20000*scale,'the "already have it" answer');
 await roomIs(`${twice} (first copy)`,delivered,'the message the server holds to be shown',15000);
 assert.equal(of(twice)[0].first,200,'the server took the earlier send');
 assert.equal(await page.$('article[data-send-failed], article[data-send-queued], article[data-send-retrying], article[data-pending]'),null,'no "Not sent", nothing waiting and nothing to retype');
 assert.equal(await roomCount(twice),1,'what the server holds is shown once');assert.ok(oneId(twice));
 console.log('PASS room: an answer that the client id is already taken is treated as delivered, not as Not sent');

 // R6: a paused room (423) keeps the message waiting; it goes when the room is open again.
 const paused=`Paused room ${stamp}`;mode.fail=423;mode.error='chat_paused';
 await send(paused);await roomIs(paused,row=>row.queued&&row.text.includes('This room is paused. Your message will send when it reopens.')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&!row.text.includes('Not sent')&&row.enabled.includes('Delete'),'the waiting row in a paused room, saying the room is paused');
 assert.equal(await page.$('article[data-send-failed]'),null,'a paused room is not "Not sent"');assert.equal((await stored()).filter(i=>i.body===paused&&!i.failedReason).length,1,'it is kept to send');
 await until(()=>settled(paused),5000,'the paused attempts to finish');
 mode.fail=0;mode.error='chat_status_unavailable';
 await retryRoomWhenPossible(paused);
 await roomIs(paused,delivered,'delivery once the room is open',20000);
 assert.ok(failedThenAccepted(paused,423),`423 until open, then accepted once (${statuses(paused)})`);assert.ok(oneId(paused));
 console.log('PASS room: a paused room keeps the message waiting and sends it once open');

 // R7: signed out here (401), then the member is signed in again in another tab, which sends what was kept.
 // This tab leaves signed-out mode by itself, and its later failures wait and retry as normal.
 const elsewhere=`Signed in elsewhere ${stamp}`;await roomLimitClear();mode.fail=401;mode.error='unauthenticated';
 await send(elsewhere);await roomIs(elsewhere,signedOut,'the signed-out row');await until(()=>settled(elsewhere),5000,'the 401 to finish');
 // Coming back to the tab while still signed out: ONE attempt, and everything stays as it was.
 await focus();await until(()=>of(elsewhere).length===2&&settled(elsewhere),10000*scale,'the one attempt on focus');
 await roomIs(elsewhere,signedOut,'the signed-out row after the attempt on focus');await roundTrip();
 assert.deepEqual(statuses(elsewhere),[401,401],'one attempt for the focus, and none by a timer');
 const other=await browser.newPage();await other.goto(`${base}/chat`);await other.waitForSelector(composer);
 await until(async()=>(await stored()).length===0,40000,'the other tab to send what was kept');
 await other.close();await page.bringToFront();
 await until(async()=>{const row=await roomRow(elsewhere);return !row||delivered(row);},15000,'this tab to stop showing it as signed out');
 assert.equal(await page.$('article[data-send-failed]'),null,'nothing says "Sign in again" any more');
 assert.deepEqual(statuses(elsewhere),[401,401],'this tab did not send it again');
 const later=`Failure after sign-in ${stamp}`;await roomLimitClear();mode.fail=503;mode.error='chat_status_unavailable';
 await send(later);await roomIs(later,waiting,'a later failure waiting for the connection, not for a sign-in');
 await until(()=>settled(later),5000,'the 503 to finish');mode.fail=0;
 await roomIs(later,delivered,'the later failure to be retried by itself',40000*scale);
 assert.ok(failedThenAccepted(later,503),`503 then accepted once, with no button pressed (${statuses(later)})`);assert.ok(oneId(later));
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},later);
 assert.deepEqual([await roomCount(elsewhere),await roomCount(later)],[1,1],'each is on the server once');
 console.log('PASS room: signed-out mode ends when another tab has signed in and sent, and later failures retry by themselves');

 // R8: the member is back (the server answers again). The next message typed is held behind the first, and
 // one attempt on focus sends both, in the order typed.
 const back=[1,2].map(i=>`Back after sign-in ${stamp} ${i}`);await roomLimitClear();mode.fail=401;mode.error='unauthenticated';
 await send(back[0]);await roomIs(back[0],signedOut,'the held first message');await until(()=>settled(back[0]),5000,'the 401 to finish');
 mode.fail=0;mode.error='chat_status_unavailable';
 await send(back[1]);await roomIs(back[1],signedOut,'the second message, held behind the first');await roundTrip();
 assert.deepEqual([statuses(back[0]),statuses(back[1])],[[401],[]],'the second did not go ahead of the first');
 await focus();
 await roomIs(back[1],delivered,'the second message to be delivered',40000);await roomIs(back[0],delivered,'the first message to be delivered');
 assert.deepEqual([statuses(back[0]).filter(s=>s===200).length,statuses(back[1]).filter(s=>s===200).length],[1,1],'each accepted once');
 assert.ok(of(back[0]).at(-1).status===200&&of(back[0]).at(-1).endedAt<=of(back[1])[0].startedAt,'in the order typed');assert.ok(oneId(back[0])&&oneId(back[1]));
 assert.deepEqual(await stored(),[],'the outbox is empty');
 console.log('PASS room: one attempt on focus ends signed-out mode, and a message typed meanwhile never overtakes the held one');

 // R9: a 403 that is a page (not the chat's own answer) waits and later sends. A 403 from the chat itself is
 // a refusal, and its row gives the text back with "Copy text".
 const walled=`Firewall page ${stamp}`;await roomLimitClear();mode.fail=403;mode.html=true;
 await send(walled);await roomIs(walled,waiting,'the waiting row after a 403 page');
 assert.equal(await page.$('article[data-send-failed]'),null,'a 403 page is not "Not sent"');
 await until(()=>settled(walled),5000,'the 403 attempts to finish');mode.fail=0;mode.html=false;
 await retryRoomWhenPossible(walled);await roomIs(walled,delivered,'delivery once the page is out of the way',20000);
 assert.ok(failedThenAccepted(walled,403),`403 page, then accepted once (${statuses(walled)})`);assert.ok(oneId(walled));
 const own=`Refused by the chat ${stamp}`;await roomLimitClear();mode.once=403;mode.error='read_only_room';
 const refusedRow=row=>row.failed&&row.text.includes('Not sent')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Delete'&&row.all.includes('Copy text');
 await send(own);await roomIs(own,refusedRow,'the refused row with Copy text');mode.error='chat_status_unavailable';
 await page.evaluate(()=>navigator.clipboard.writeText('cleared before Copy text'));await press(own,'Copy text');
 await until(async()=>await clipboard()===own,5000,'the text of the refused message on the clipboard');
 assert.deepEqual(statuses(own),[403]);await press(own,'Delete');await until(async()=>await roomCount(own)===0,5000,'the refused row to go');
 console.log('PASS room: a 403 page waits and sends later; a refusal by the chat is Not sent and gives its text back with Copy text');

 // R10: a message that has waited 24 hours is not dropped: it becomes "Not sent", with its text, and is never sent.
 const aged={kind:'room',target:roomTarget,body:`Waited a day ${stamp}`,clientId:'00000000-0000-4000-8000-0000000000a1',createdAt:new Date(Date.now()-25*60*60*1000).toISOString(),memberId};
 await page.evaluate((k,item)=>localStorage.setItem(k,JSON.stringify([item])),aliceKey,aged);
 await page.reload();await ready();
 await roomIs(aged.body,row=>refusedRow(row)&&row.text.includes('This message was not sent.'),'the day-old message as Not sent');await roundTrip();
 assert.deepEqual((await stored()).map(i=>[i.body,i.failedReason]),[[aged.body,'This message was not sent.']],'it is kept on the device, with its text');
 assert.equal(of(aged.body).length,0,'and is not sent');
 await page.evaluate(()=>navigator.clipboard.writeText('cleared before Copy text'));await press(aged.body,'Copy text');
 await until(async()=>await clipboard()===aged.body,5000,'the text of the day-old message on the clipboard');
 await press(aged.body,'Delete');await until(async()=>await roomCount(aged.body)===0,5000,'the day-old row to go');assert.deepEqual(await stored(),[]);
 console.log('PASS room: a message that waited 24 hours becomes Not sent with its text kept, and can be copied or deleted');

 // R11: the device holds 50. A "Not sent" one gives way to a new message; a waiting one never does, so the
 // 51st waiting message is not taken: it is "Not sent" on screen, with its text.
 mode.fail=503;const capAt=Date.now()-60000;
 const capRefused={kind:'room',target:roomTarget,body:`Cap refused ${stamp}`,clientId:'00000000-0000-4000-8000-0000000000c0',createdAt:new Date(capAt).toISOString(),memberId,failedReason:'This message could not be sent.',failedAt:new Date(capAt).toISOString()};
 const capWaiting=Array.from({length:49},(_,i)=>({kind:'room',target:roomTarget,body:`Cap waiting ${stamp} ${String(i).padStart(2,'0')}.`,clientId:`00000000-0000-4000-8000-0000000001${String(i).padStart(2,'0')}`,createdAt:new Date(capAt+1000+i).toISOString(),memberId}));
 await page.evaluate((k,items)=>localStorage.setItem(k,JSON.stringify(items)),aliceKey,[capRefused,...capWaiting]);
 await page.reload();await ready();await roomIs(capWaiting[48].body,row=>row.queued||row.retrying,'the stored waiting messages');
 const capNew=`Cap new one ${stamp}`;await send(capNew);await roomIs(capNew,row=>row.queued&&!row.failed,'the new message waiting in line');
 let capStored=await stored();
 assert.equal(capStored.length,50);assert.ok(capStored.every(i=>!i.failedReason),'the Not sent one gave way');
 assert.deepEqual(capStored.map(i=>i.clientId),[...capWaiting.map(i=>i.clientId),capStored.at(-1).clientId],'every waiting message is still there, in order');assert.equal(capStored.at(-1).body,capNew);
 const capOver=`Cap one too many ${stamp}`;await send(capOver);
 await roomIs(capOver,row=>row.failed&&row.text.includes('Not sent')&&row.text.includes('Too many messages are waiting to send.')&&row.buttons.join()==='Delete'&&row.all.includes('Copy text'),'the 51st as Not sent, with its text');await roundTrip();
 assert.deepEqual((await stored()).map(i=>i.clientId),capStored.map(i=>i.clientId),'nothing that was waiting was dropped for it');
 assert.deepEqual([of(capNew).length,of(capOver).length],[0,0],'neither went ahead of the ones before it');
 assert.ok(sends.filter(s=>s.body.startsWith(`Cap waiting ${stamp}`)).every(s=>s.body===capWaiting[0].body&&s.status===503),'only the first in line was tried');
 await page.evaluate(k=>localStorage.removeItem(k),aliceKey);mode.fail=0;await page.reload();await ready();
 console.log('PASS room: at the cap a Not sent message gives way, a waiting one never does, and the one too many is Not sent with its text');

 // DMs.
 const conversation=await page.evaluate(async()=>{const list=await(await fetch('/api/chat/inbox')).json();const c=list.conversations.find(c=>c.otherName==='Bob');if(c.status==='pending')await fetch('/api/chat/inbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'accept',target:c.id})});return c.id;});
 const openDm=async()=>{await page.reload();await ready();await page.evaluate(id=>window.dispatchEvent(new CustomEvent('chat-open-dm',{detail:id})),conversation);await page.waitForSelector('#dm-body',{visible:true});
  await page.waitForSelector('section[aria-label="Private conversation"] [aria-label="Loading messages"]',{hidden:true}).catch(()=>{});
  await page.waitForFunction(()=>Object.keys(document.querySelector('#dm-body')).some(k=>k.startsWith('__reactProps'))&&!document.querySelector('#dm-body').disabled);};
 const typeDm=async text=>{await until(async()=>{await page.click('#dm-body');await page.$eval('#dm-body',e=>e.select());await page.keyboard.press('Backspace');await page.type('#dm-body',text);await page.$eval('#dm-body',e=>e.form.requestSubmit());return page.waitForFunction(()=>document.querySelector('#dm-body').value==='',{timeout:1500}).then(()=>true,()=>false);},20000,`the DM "${text}" to be taken`);};
 const dmRow=text=>page.evaluate(t=>{const el=[...document.querySelectorAll('[data-client-id]')].find(e=>e.textContent.includes(t));if(!el)return null;
  const buttons=[...el.querySelectorAll('[role="status"] button')];
  return {text:el.textContent,state:el.getAttribute('data-send-state'),buttons:buttons.map(b=>b.textContent.trim()),enabled:buttons.filter(b=>!b.disabled).map(b=>b.textContent.trim())};},text);
 const dmIs=(text,test,label,timeout=10000*scale)=>until(async()=>{const row=await dmRow(text);return Boolean(row&&test(row));},timeout,label);
 const dmDelivered=(text,timeout=20000)=>until(async()=>!await dmRow(text)&&await page.$$eval('[data-message-id]',(els,t)=>els.filter(e=>e.textContent.includes(t)).length,text)===1,timeout,`the DM "${text}" to be delivered once`);
 const dmServer=text=>page.evaluate(async(id,t)=>{const r=await(await fetch(`/api/chat/inbox?conversation=${id}`)).json();return (r.messages??[]).filter(m=>m.body===t).length;},conversation,text);
 const dmWaiting=row=>row.state==='waiting'&&row.text.includes('Waiting to send')&&!row.text.includes('Not sent')&&row.enabled.includes('Retry now')&&row.enabled.includes('Delete');
 const dmPress=(text,label)=>page.evaluate((t,l)=>{const el=[...document.querySelectorAll('[data-client-id]')].find(e=>e.textContent.includes(t));const b=[...el.querySelectorAll('[role="status"] button')].find(b=>b.textContent.trim()===l);if(!b)throw new Error(`${l} is missing`);b.click();},text,label);
 const retryDmWhenPossible=text=>page.waitForFunction(t=>{const row=[...document.querySelectorAll('[data-client-id]')].find(e=>e.textContent.includes(t));if(!row)return true;const b=[...row.querySelectorAll('[role="status"] button')].find(b=>b.textContent.trim()==='Retry now'&&!b.disabled);if(!b)return false;b.click();return true;},{},text);
 await openDm();

 // D1: the DM route answers 409 for a database error it does not recognise: that is not a refusal, so the DM waits.
 const dmCatch=`DM catch-all ${stamp}`;mode.fail=409;mode.error='Could not update your inbox. Please try again.';
 await typeDm(dmCatch);await dmIs(dmCatch,dmWaiting,'the waiting DM after the catch-all 409');
 assert.equal(await page.$('[data-client-id][data-send-state="failed"]'),null,'the catch-all 409 is not "Not sent"');
 await until(()=>settled(dmCatch),5000,'the 409 attempts to finish');
 mode.fail=0;mode.error='chat_status_unavailable';await retryDmWhenPossible(dmCatch);await dmDelivered(dmCatch);
 assert.ok(failedThenAccepted(dmCatch,409),`409 then accepted once (${statuses(dmCatch)})`);assert.ok(oneId(dmCatch));assert.equal(await dmServer(dmCatch),1);
 console.log('PASS DM: the catch-all 409 keeps the message waiting and it sends once');

 // D2: a refused DM (400) is still "Not sent" after a reload, with Delete only.
 const dmRefused=`DM kept refused ${stamp}`;mode.once=400;mode.error='invalid_message';
 const dmIsRefused=row=>row.state==='failed'&&row.text.includes('Not sent')&&row.text.includes('This message could not be sent.')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Delete';
 await typeDm(dmRefused);await dmIs(dmRefused,dmIsRefused,'the refused DM');mode.error='chat_status_unavailable';
 assert.deepEqual((await stored()).map(i=>[i.kind,i.body,i.failedReason]),[['dm',dmRefused,'This message could not be sent.']],'the refused DM is kept on the device with its reason');
 await openDm();await dmIs(dmRefused,dmIsRefused,'the refused DM after a reload');
 const dmNext=`DM after refused ${stamp}`;await typeDm(dmNext);await dmDelivered(dmNext);
 assert.deepEqual(statuses(dmRefused),[400],'the refused DM was tried once, also after the reload and the next DM');
 await dmPress(dmRefused,'Delete');await until(async()=>!await dmRow(dmRefused),5000,'the deleted DM row to go');
 assert.deepEqual(await stored(),[],'deleting it clears it from the device');assert.equal(await dmServer(dmRefused),0);
 console.log('PASS DM: a refused message is still Not sent after a reload, is not sent again and can be deleted');

 // D3: signed out (401): the DM is kept across a reload and sends with "Try again" once signed in.
 const dmKept=[1,2].map(i=>`DM kept signed out ${stamp} ${i}`);mode.fail=401;mode.error='unauthenticated';
 const dmSignedOut=row=>row.state==='failed'&&row.text.includes('Not sent')&&row.text.includes('Sign in again to send.')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Try again,Delete';
 await typeDm(dmKept[0]);await dmIs(dmKept[0],dmSignedOut,'the signed-out DM');
 await typeDm(dmKept[1]);await dmIs(dmKept[1],dmSignedOut,'the second signed-out DM');
 const dmIds=(await stored()).map(i=>i.clientId);assert.deepEqual((await stored()).map(i=>[i.body,i.failedReason]),dmKept.map(t=>[t,undefined]),'both DMs are stored, in order, as messages to send');
 await openDm();
 await dmIs(dmKept[0],dmSignedOut,'the first signed-out DM after a reload',15000*scale);await dmIs(dmKept[1],dmSignedOut,'the second signed-out DM after a reload',15000*scale);
 assert.ok(statuses(dmKept[0]).concat(statuses(dmKept[1])).every(s=>s===401),'only 401s so far');
 assert.deepEqual((await stored()).map(i=>i.clientId),dmIds,'both DMs are still on the device, unchanged');
 await until(()=>settled(dmKept[0])&&settled(dmKept[1]),5000,'the 401 attempts to finish');
 mode.fail=0;mode.error='chat_status_unavailable';await dmPress(dmKept[0],'Try again');
 await dmDelivered(dmKept[0]);await dmDelivered(dmKept[1]);
 assert.deepEqual([statuses(dmKept[0]).at(-1),statuses(dmKept[1]).at(-1)],[200,200]);assert.deepEqual([statuses(dmKept[0]).filter(s=>s===200).length,statuses(dmKept[1]).filter(s=>s===200).length],[1,1],'each accepted once');
 assert.deepEqual([of(dmKept[0]).at(-1).clientId,of(dmKept[1]).at(-1).clientId],dmIds,'with the client ids given when typed');assert.ok(oneId(dmKept[0])&&oneId(dmKept[1]));
 assert.deepEqual([await dmServer(dmKept[0]),await dmServer(dmKept[1])],[1,1],'each DM is on the server once');assert.deepEqual(await stored(),[]);
 console.log('PASS DM: signed out keeps the messages across a reload and Try again sends them once');

 // D4: one request for every trigger together, and Delete cannot be pressed while it is out.
 const dmSingle=`DM one request ${stamp}`;mode.fail=503;
 await typeDm(dmSingle);await dmIs(dmSingle,dmWaiting,'the waiting DM');await until(()=>settled(dmSingle),5000,'the failed DM attempts to finish');
 mode.fail=0;mode.hold=true;const dmBefore=of(dmSingle).length;
 await everyTrigger('[data-client-id][data-send-state="waiting"]',dmSingle);
 await until(()=>held.length===1,10000*scale,'the held DM request');
 await dmIs(dmSingle,row=>row.state==='sending'&&row.text.includes('Sending...')&&!row.text.includes('Waiting for connection')&&!row.text.includes('Waiting to send')&&row.buttons.join()==='Retry now,Delete'&&row.enabled.length===0,'Sending... with Retry now and Delete both disabled');
 await dmPress(dmSingle,'Delete');await page.evaluate(()=>{window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('focus'));});
 assert.ok(await dmRow(dmSingle),'a DM in flight cannot be deleted');assert.equal((await stored()).filter(i=>i.body===dmSingle).length,1,'and is still on the device');
 assert.equal(of(dmSingle).length,dmBefore+1,'one DM request for all the triggers');
 mode.hold=false;release();await dmDelivered(dmSingle);
 assert.ok(afterHold(dmSingle,dmBefore),`after the held DM request: one at a time, accepted once (${statuses(dmSingle)})`);assert.deepEqual(overlaps,[],'never two requests out for one DM');assert.equal(await dmServer(dmSingle),1);
 console.log('PASS DM: timer, button, online and focus together make one request, and Delete is disabled in flight');

 // D5: a lost answer, then the retry is answered with the stored message: delivered once.
 const dmLost=`DM lost answer ${stamp}`;mode.lost=true;
 await typeDm(dmLost);await until(()=>of(dmLost).some(s=>s.status===200),15000*scale,'the DM retry after the lost answer');await dmDelivered(dmLost);
 assert.equal(of(dmLost)[0].reached,200,'the server took the first DM attempt');assert.equal(of(dmLost)[0].status,503);assert.equal(of(dmLost).at(-1).status,200);assert.ok(oneId(dmLost));assert.equal(await dmServer(dmLost),1,'stored once');
 console.log('PASS DM: a lost answer then a retry ends as delivered once');

 // D6: the server already holds this client id with other text: not "Not sent", the stored message is shown.
 const dmTwice=`DM sent before ${stamp}`;mode.mismatch=true;
 await typeDm(dmTwice);
 await until(async()=>settled(dmTwice)&&of(dmTwice).some(s=>s.status===409)&&!await dmRow(dmTwice),20000*scale,'the DM "already have it" answer');
 assert.equal(of(dmTwice)[0].first,200,'the server took the earlier DM');
 assert.equal(await page.$('[data-client-id]'),null,'no "Not sent" DM, nothing waiting and nothing to retype');assert.deepEqual(await stored(),[]);
 await until(async()=>await page.$$eval('[data-message-id]',(els,t)=>els.filter(e=>e.textContent.includes(t)).length,`${dmTwice} (first copy)`)===1,15000,'the DM the server holds to be shown');
 assert.equal(await dmServer(`${dmTwice} (first copy)`),1);assert.equal(await dmServer(dmTwice),0);
 console.log('PASS DM: an answer that the client id is already taken is treated as delivered, not as Not sent');

 // D7: a waiting DM that cannot be tried here (the conversation list will not load) is kept, and the outbox
 // comes back to it on the normal back-off: it does not spin.
 const orphan={kind:'dm',target:'00000000-0000-4000-8000-00000000d7d7',body:`DM kept for later ${stamp}`,clientId:'00000000-0000-4000-8000-0000000000d7',createdAt:new Date().toISOString(),memberId};
 await page.evaluate((k,item)=>localStorage.setItem(k,JSON.stringify([item])),aliceKey,orphan);
 mode.listDown=true;await page.reload();await ready();
 // Coming back to the window starts the first visit (the inbox may still be starting up: ask until it has).
 await until(async()=>{if(await page.evaluate(()=>window.__dmRuns.length))return true;await focus();return false;},20000*scale,'the first visit to the waiting DM');
 // (Loading the conversation list may start a run of its own; a visit that follows a wait of seconds is the back-off.)
 await until(()=>page.evaluate(()=>window.__dmRuns.some((at,i,all)=>i>0&&at-all[i-1]>=2500)),25000*scale,'a visit to the DM that follows the back-off wait');
 const runs=await page.evaluate(()=>window.__dmRuns);
 assert.ok(runs.length<=5,`it does not spin (${runs.length} runs in ${runs.at(-1)-runs[0]}ms)`);
 assert.deepEqual((await stored()).map(i=>[i.clientId,i.failedReason]),[[orphan.clientId,undefined]],'it is kept as a message to send');
 assert.equal(of(orphan.body).length,0,'and nothing was sent for it');
 console.log('PASS DM: a message that cannot be tried here is kept and revisited on the back-off, without spinning');

 // D8: once the list has loaded and the conversation is not in it, the server is asked, once, and its refusal
 // ends the message: "Not sent" on the device, never "Waiting to send" for ever.
 mode.listDown=false;await page.evaluate(()=>void window.dispatchEvent(new Event('chat-inbox-refresh')));
 await until(async()=>{await focus();return (await stored()).some(i=>i.clientId===orphan.clientId&&i.failedReason);},40000*scale,'the server\'s refusal for a conversation that is gone');
 await roundTrip();
 assert.equal(of(orphan.body).length,1,`the server was asked once (${statuses(orphan.body)})`);assert.ok(statuses(orphan.body)[0]>=400&&statuses(orphan.body)[0]<500);
 assert.equal((await stored())[0].body,orphan.body,'its text is kept');
 await page.evaluate(k=>localStorage.removeItem(k),aliceKey);
 console.log('PASS DM: a message for a conversation that is gone is refused by the server once and kept as Not sent');

 // D9: the conversation closes (this member blocks the other) while a DM waits. Once the list has come from
 // the server again, the DM is "Not sent" with the conversation's own words, its text kept, Delete available.
 await openDm();
 const closed=`DM to a closed conversation ${stamp}`;mode.fail=503;
 await typeDm(closed);await dmIs(closed,dmWaiting,'the waiting DM');
 const act=action=>page.evaluate(async(a,id)=>(await fetch('/api/chat/inbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:a,target:id})})).status,action,conversation);
 assert.equal(await act('block'),200,'the conversation is closed');
 await page.evaluate(()=>void window.dispatchEvent(new Event('chat-inbox-refresh')));
 const blockedReason='You blocked this member. No new messages can be sent.';
 await until(async()=>{await focus();return (await stored()).some(i=>i.body===closed&&i.failedReason===blockedReason);},40000*scale,'the DM to be marked Not sent');
 await until(()=>settled(closed),5000,'the attempts to finish');const closedTries=of(closed).length;
 await focus();await roundTrip();
 assert.equal(of(closed).length,closedTries,'it is not tried again');assert.ok(statuses(closed).every(s=>s===503),'and the server never took it');
 const closedRow=await dmRow(closed);
 assert.ok(closedRow,'its row is still on screen');assert.ok(closedRow.state==='failed'&&closedRow.text.includes(closed)&&closedRow.text.includes('Not sent')&&closedRow.text.includes(blockedReason)&&!closedRow.text.includes('Waiting for connection')&&!closedRow.text.includes('Waiting to send'),closedRow.text);assert.deepEqual(closedRow.enabled,['Delete'],'Delete only, and it can be pressed');
 assert.ok(await page.$('[data-client-id][data-send-state="failed"] [aria-label="Copy message text"]'),'the row offers its text to copy');
 console.log('PASS DM: a waiting message for a conversation that has closed becomes Not sent with the reason, its text kept');
 mode.fail=0;assert.equal(await act('unblock'),200);await page.evaluate(k=>localStorage.removeItem(k),aliceKey);
 await openDm();

 // D10: signed out (401), then back. A DM typed meanwhile is held behind the first; one attempt on focus
 // sends both in order; a later failure waits and retries by itself.
 const dmBack=[1,2].map(i=>`DM back after sign-in ${stamp} ${i}`);mode.fail=401;mode.error='unauthenticated';
 await typeDm(dmBack[0]);await dmIs(dmBack[0],dmSignedOut,'the held first DM');await until(()=>settled(dmBack[0]),5000,'the 401 to finish');
 mode.fail=0;mode.error='chat_status_unavailable';
 await typeDm(dmBack[1]);await dmIs(dmBack[1],dmSignedOut,'the second DM, held behind the first');await roundTrip();
 assert.deepEqual([statuses(dmBack[0]),statuses(dmBack[1])],[[401],[]],'the second DM did not go ahead of the first');
 assert.deepEqual((await stored()).map(i=>[i.body,i.failedReason]),dmBack.map(t=>[t,undefined]),'both are stored, in order, as messages to send');
 await focus();await dmDelivered(dmBack[0]);await dmDelivered(dmBack[1]);
 assert.deepEqual([statuses(dmBack[0]).filter(s=>s===200).length,statuses(dmBack[1]).filter(s=>s===200).length],[1,1],'each DM accepted once');
 assert.ok(of(dmBack[0]).at(-1).status===200&&of(dmBack[0]).at(-1).endedAt<=of(dmBack[1])[0].startedAt,'in the order typed');assert.ok(oneId(dmBack[0])&&oneId(dmBack[1]));
 assert.deepEqual([await dmServer(dmBack[0]),await dmServer(dmBack[1])],[1,1]);
 const dmLater=`DM failure after sign-in ${stamp}`;mode.fail=503;
 await typeDm(dmLater);await dmIs(dmLater,dmWaiting,'a later DM failure waiting for the connection, not for a sign-in');
 await until(()=>settled(dmLater),5000,'the 503 to finish');mode.fail=0;
 await dmDelivered(dmLater,40000*scale);
 assert.ok(failedThenAccepted(dmLater,503),`503 then accepted once, with no button pressed (${statuses(dmLater)})`);assert.ok(oneId(dmLater));assert.equal(await dmServer(dmLater),1);
 console.log('PASS DM: one attempt on focus ends signed-out mode, a DM typed meanwhile never overtakes the held one, and later failures retry by themselves');

 // D11: a 403 that is a page (not the chat's own answer) keeps the DM waiting, and it sends later.
 const dmWalled=`DM firewall page ${stamp}`;mode.fail=403;mode.html=true;
 await typeDm(dmWalled);await dmIs(dmWalled,dmWaiting,'the waiting DM after a 403 page');
 assert.equal(await page.$('[data-client-id][data-send-state="failed"]'),null,'a 403 page is not "Not sent"');
 await until(()=>settled(dmWalled),5000,'the 403 attempts to finish');mode.fail=0;mode.html=false;
 await retryDmWhenPossible(dmWalled);await dmDelivered(dmWalled);
 assert.ok(failedThenAccepted(dmWalled,403),`403 page, then accepted once (${statuses(dmWalled)})`);assert.ok(oneId(dmWalled));assert.equal(await dmServer(dmWalled),1);
 console.log('PASS DM: a 403 page keeps the message waiting and it sends once');

 assert.deepEqual(overlaps,[],'never two requests out for one message');
 assert.deepEqual(errors,[]);
 console.log('PASS chat outbox keep');
}catch(e){const p=(await browser.pages()).at(-1);if(p&&process.env.FAILSHOT)await p.screenshot({path:process.env.FAILSHOT}).catch(()=>{});throw e;}finally{await browser.close();}
