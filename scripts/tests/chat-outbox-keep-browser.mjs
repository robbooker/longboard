// OUTBOX-KEEP: a message that could not be sent is never lost. Signed out (401): every waiting message
// stays on the device across a reload, is not sent or shown for another member, and goes once the same
// member is back. A refused message stays "Not sent" across a reload. A paused room (423) and the DM
// route's catch-all 409 wait. A lost answer ends as delivered once; an answer that says the client id is
// already taken is not "Not sent". One message never has two requests out, and cannot be deleted in flight.
// Run against the isolated chat-mobile-fixture.mjs with `next dev --port 3479`.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
const base='http://localhost:3479';
const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
try{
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
 const mode={fail:0,once:0,error:'chat_status_unavailable',hold:false,lost:false,mismatch:false};
 const until=async(test,timeout,label)=>{const end=Date.now()+timeout;while(!await test()){if(Date.now()>end)throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(sends)}`);await new Promise(r=>setTimeout(r,25));}};
 const of=text=>sends.filter(s=>s.body===text);
 const settled=text=>of(text).every(s=>s.endedAt!==null);
 const statuses=text=>of(text).map(s=>s.status);
 const oneId=text=>new Set(of(text).map(s=>s.clientId)).size===1;
 const ready=async()=>{await page.waitForSelector(composer);await page.waitForFunction(c=>Object.keys(document.querySelector(c)).some(k=>k.startsWith('__reactProps')),{},composer);};
 const login=async email=>{await page.goto(`${base}/login?next=%2Fchat`);await page.waitForSelector('#li-email');/* a signed-out chat may be on its own way here */await page.reload({waitUntil:'networkidle0'});for(const [field,value] of [['#li-email',email],['#li-password','demo-only']]){await page.click(field,{clickCount:3});await page.keyboard.press('Backspace');await page.type(field,value);}/* the form remembers the last email */await page.click('button[type="submit"]');await ready();};
 // The session ends without the app's own Sign out (which clears that member's outbox on purpose).
 const sessionEnds=async()=>{await page.deleteCookie(...await page.cookies());await page.evaluate(()=>{for(const k of Object.keys(localStorage))if(k.startsWith('sb-'))localStorage.removeItem(k);});
  // Leave the chat first, so its own move to the sign-in page cannot cut across the next one.
  await page.goto('about:blank').catch(()=>{});await page.waitForFunction(()=>location.href==='about:blank');};
 await login('alice@example.test');
 await page.setRequestInterception(true);
 page.on('request',async r=>{let body=null;try{body=JSON.parse(r.postData()||'null');}catch{}
  if(!(r.method()==='POST'&&/\/api\/chat(\/inbox)?$/.test(new URL(r.url()).pathname)&&body?.action==='send'))return void r.continue();
  const attempt={path:new URL(r.url()).pathname,clientId:body.clientId,body:body.body,startedAt:Date.now(),endedAt:null,status:null};
  if(sends.some(s=>s.clientId===attempt.clientId&&s.endedAt===null))overlaps.push(attempt.body);
  sends.push(attempt);attemptOf.set(r,attempt);
  const status=mode.fail||mode.once;
  if(status){mode.once=0;return void r.respond({status,contentType:'application/json',body:JSON.stringify({error:mode.error})});}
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
  return {text:el.textContent,failed:el.hasAttribute('data-send-failed'),queued:el.hasAttribute('data-send-queued'),retrying:el.hasAttribute('data-send-retrying'),pending:el.hasAttribute('data-pending'),buttons:buttons.map(b=>b.textContent.trim()),enabled:buttons.filter(b=>!b.disabled).map(b=>b.textContent.trim())};},text);
 const roomCount=text=>page.$$eval('article',(els,t)=>els.filter(e=>!e.parentElement.closest('article')&&e.textContent.includes(t)).length,text);
 const roomIs=(text,test,label,timeout=10000*scale)=>until(async()=>{const row=await roomRow(text);return Boolean(row&&test(row));},timeout,label);
 const waiting=row=>row.queued&&row.text.includes('Waiting for connection')&&!row.text.includes('Not sent')&&row.enabled.includes('Retry now')&&row.enabled.includes('Delete');
 const signedOut=row=>row.failed&&row.text.includes('Not sent')&&row.text.includes('Sign in again to send.')&&!row.text.includes('Waiting for connection')&&row.buttons.join()==='Try again,Delete';
 const delivered=row=>!row.pending&&!row.failed&&!row.queued&&!row.retrying;
 const press=(text,label)=>page.evaluate((t,l)=>{const el=[...document.querySelectorAll('article')].filter(e=>!e.parentElement.closest('article')).find(e=>e.textContent.includes(t));const b=[...el.querySelectorAll('button')].find(b=>b.textContent.trim()===l);if(!b)throw new Error(`${l} is missing`);b.click();},text,label);
 // Everything that can start a delivery, in one go: the button, back online, window focus, tab shown again.
 const everyTrigger=(selector,text)=>page.evaluate((s,t)=>{const el=[...document.querySelectorAll(s)].find(e=>e.textContent.includes(t));[...el.querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry now').click();window.dispatchEvent(new Event('online'));window.dispatchEvent(new Event('focus'));document.dispatchEvent(new Event('visibilitychange'));window.dispatchEvent(new Event('focus'));},selector,text);

 // R1: a refused room message (400) is still "Not sent" after a reload, is never sent again, and goes when deleted.
 const refused=`Kept refused ${stamp}`;mode.once=400;mode.error='invalid_message';
 await send(refused);
 const isRefused=row=>row.failed&&row.text.includes('Not sent')&&row.text.includes('This message could not be sent.')&&!row.text.includes('Waiting for connection')&&row.buttons.join()==='Delete';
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
 await roomIs(single,row=>row.retrying&&row.text.includes('Sending...')&&!row.text.includes('Waiting for connection')&&row.buttons.join()==='Retry now,Delete'&&row.enabled.length===0,'Sending... with Retry now and Delete both disabled');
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
 await send(paused);await roomIs(paused,waiting,'the waiting row in a paused room');
 assert.equal(await page.$('article[data-send-failed]'),null,'a paused room is not "Not sent"');assert.equal((await stored()).filter(i=>i.body===paused&&!i.failedReason).length,1,'it is kept to send');
 await until(()=>settled(paused),5000,'the paused attempts to finish');
 mode.fail=0;mode.error='chat_status_unavailable';
 await page.waitForFunction(t=>{const row=[...document.querySelectorAll('article[data-send-queued], article[data-send-retrying]')].find(a=>a.textContent.includes(t));if(!row)return true;const b=[...row.querySelectorAll('button')].find(b=>b.textContent.trim()==='Retry now'&&!b.disabled);if(!b)return false;b.click();return true;},{},paused);
 await roomIs(paused,delivered,'delivery once the room is open',20000);
 assert.ok(failedThenAccepted(paused,423),`423 until open, then accepted once (${statuses(paused)})`);assert.ok(oneId(paused));
 console.log('PASS room: a paused room keeps the message waiting and sends it once open');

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
 const dmWaiting=row=>row.state==='waiting'&&row.text.includes('Waiting for connection')&&!row.text.includes('Not sent')&&row.enabled.includes('Retry now')&&row.enabled.includes('Delete');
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
 const dmIsRefused=row=>row.state==='failed'&&row.text.includes('Not sent')&&row.text.includes('This message could not be sent.')&&!row.text.includes('Waiting for connection')&&row.buttons.join()==='Delete';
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
 const dmSignedOut=row=>row.state==='failed'&&row.text.includes('Not sent')&&row.text.includes('Sign in again to send.')&&!row.text.includes('Waiting for connection')&&row.buttons.join()==='Try again,Delete';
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
 await dmIs(dmSingle,row=>row.state==='sending'&&row.text.includes('Sending...')&&!row.text.includes('Waiting for connection')&&row.buttons.join()==='Retry now,Delete'&&row.enabled.length===0,'Sending... with Retry now and Delete both disabled');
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

 // D7: a waiting DM that cannot be tried here (its conversation is not in this member's list) is kept, and the
 // outbox comes back to it on the normal back-off: it does not spin.
 const [,memberId]=aliceKey.match(/^longboard-chat-outbox-v1:(.+)$/);
 const orphan={kind:'dm',target:'00000000-0000-4000-8000-00000000d7d7',body:`DM kept for later ${stamp}`,clientId:'00000000-0000-4000-8000-0000000000d7',createdAt:new Date().toISOString(),memberId:decodeURIComponent(memberId)};
 await page.evaluate((k,item)=>localStorage.setItem(k,JSON.stringify([item])),aliceKey,orphan);
 await openDm();
 // (Loading the conversation list may start a run of its own; a visit that follows a wait of seconds is the back-off.)
 await until(()=>page.evaluate(()=>window.__dmRuns.some((at,i,all)=>i>0&&at-all[i-1]>=2500)),25000*scale,'a visit to the DM that follows the back-off wait');
 const runs=await page.evaluate(()=>window.__dmRuns);
 assert.ok(runs.length<=5,`it does not spin (${runs.length} runs in ${runs.at(-1)-runs[0]}ms)`);
 assert.deepEqual((await stored()).map(i=>[i.clientId,i.failedReason]),[[orphan.clientId,undefined]],'it is kept as a message to send');
 assert.equal(of(orphan.body).length,0,'and nothing was sent for it');
 await page.evaluate(k=>localStorage.removeItem(k),aliceKey);
 console.log('PASS DM: a message that cannot be tried here is kept and revisited on the back-off, without spinning');

 assert.deepEqual(overlaps,[],'never two requests out for one message');
 assert.deepEqual(errors,[]);
 console.log('PASS chat outbox keep');
}catch(e){const p=(await browser.pages()).at(-1);if(p&&process.env.FAILSHOT)await p.screenshot({path:process.env.FAILSHOT}).catch(()=>{});throw e;}finally{await browser.close();}
