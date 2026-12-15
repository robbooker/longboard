// OFFLINE-OUTBOX: messages typed with no connection wait on the device and send, once and in
// order, when the signal returns. Run against the isolated chat-mobile-fixture.mjs with
// `next dev --port 3204` (see docs/chat-mobile-replies.md). SHOTS=<dir> also saves phone screenshots.
import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
const base='http://localhost:3204',shots=process.env.SHOTS;
const browser=await puppeteer.launch({executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
try{
 const page=await browser.newPage();await page.setViewport({width:390,height:844});
 const errors=[];page.on('pageerror',e=>errors.push(e.message));
 // next dev reloads the page when a hot update can't be fetched (as happens offline); keep its
 // update socket closed so only the app's own behaviour is under test.
 await page.evaluateOnNewDocument(()=>{const Real=window.WebSocket;window.WebSocket=new Proxy(Real,{construct(T,args){if(String(args[0]).includes('/_next/webpack-hmr')){const fake=new EventTarget();Object.assign(fake,{readyState:0,send(){},close(){},url:String(args[0])});return fake;}return Reflect.construct(T,args);}});});
 const composer='textarea[aria-label="Message LB"]';
 // Every room/DM send attempt the browser makes, by clientId, with when it started and how it ended.
 const sends=[];let dropSends=false;let failOnce=0;let failSends=0;let failError='chat_status_unavailable';
 // A second attempt for a message that starts while an earlier one is unanswered is never allowed.
 const overlaps=[];const attemptOf=new WeakMap();
 const scale=Number(process.env.CHAT_TIMING_SCALE)||1;
 const until=async(test,timeout,label)=>{const end=Date.now()+timeout;while(!test()){if(Date.now()>end)throw new Error(`Timed out waiting for ${label}: ${JSON.stringify(sends)}`);await new Promise(r=>setTimeout(r,25));}};
 const settled=()=>sends.every(s=>s.endedAt!==null);
 // What must hold for one message after it was retried: one clientId, never two attempts at once,
 // every attempt before the last one failed, and the server took it exactly once.
 const assertRetried=(label,min)=>{
  assert.ok(sends.length>=min,`${label}: at least ${min} attempts (${sends.length})`);
  assert.equal(new Set(sends.map(s=>s.clientId)).size,1,`${label}: every attempt reuses the same clientId`);
  assert.deepEqual(overlaps,[],`${label}: never two attempts in flight for one message`);
  assert.ok(settled(),`${label}: no attempt left unanswered`);
  for(let i=1;i<sends.length;i++)assert.ok(sends[i].startedAt>=sends[i-1].endedAt,`${label}: attempt ${i+1} started after attempt ${i} was answered`);
  assert.deepEqual(sends.filter(s=>s.status>=200&&s.status<300).map(s=>sends.indexOf(s)),[sends.length-1],`${label}: only the last attempt succeeded, once (${sends.map(s=>s.status)})`);
 };
 const ready=async()=>{await page.waitForSelector(composer);await page.waitForFunction(c=>Object.keys(document.querySelector(c)).some(k=>k.startsWith('__reactProps')),{},composer);};
 await page.goto(`${base}/login?next=%2Fchat`);await page.waitForSelector('#li-email');await page.reload({waitUntil:'networkidle0'});
 await page.type('#li-email','alice@example.test');await page.type('#li-password','demo-only');await page.click('button[type="submit"]');
 await ready();
 await page.setRequestInterception(true);
 page.on('request',r=>{let body=null;try{body=JSON.parse(r.postData()||'null');}catch{}
  if(r.method()==='POST'&&/\/api\/chat(\/inbox)?$/.test(new URL(r.url()).pathname)&&body?.action==='send'){
   const attempt={path:new URL(r.url()).pathname,clientId:body.clientId,body:body.body,startedAt:Date.now(),endedAt:null,status:null};
   if(sends.some(s=>s.clientId===attempt.clientId&&s.endedAt===null))overlaps.push(attempt.clientId);
   sends.push(attempt);attemptOf.set(r,attempt);
   if(dropSends)return void r.abort('internetdisconnected');
   const status=failSends||failOnce;
   if(status){failOnce=0;return void r.respond({status,contentType:'application/json',body:JSON.stringify({error:failError})});}}
  void r.continue();});
 const ended=r=>{const attempt=attemptOf.get(r);if(attempt&&attempt.endedAt===null){attempt.status=r.response()?.status()??0;attempt.endedAt=Date.now();}};
 page.on('requestfinished',ended);page.on('requestfailed',ended);
 const memberKey=await page.evaluate(()=>Object.keys(localStorage).find(k=>k.startsWith('longboard-chat-outbox-v1:'))??null);
 assert.equal(memberKey,null,'nothing queued at the start');
 const send=async text=>{await page.click(composer);await page.type(composer,text);await page.$eval(composer,e=>e.form.requestSubmit());await page.waitForFunction(c=>document.querySelector(c).value==='',{},composer);};
 const roomOrder=texts=>page.$$eval('article',(els,texts)=>els.filter(e=>!e.parentElement.closest('article')).flatMap(e=>texts.filter(t=>e.textContent.includes(t))),texts);

 // A: airplane mode -> type 3 messages -> they wait -> reconnect -> all 3 appear once, in order.
 const stamp=Date.now().toString(36),texts=[1,2,3].map(i=>`Offline ${stamp} number ${i}`);
 // #420: the Look section's swatches are fetched the first time Profile settings opens, so open it once while online.
 if(shots){await page.evaluate(()=>window.dispatchEvent(new CustomEvent('chat-open-profile-settings',{detail:'look'})));await page.waitForSelector('dialog[open] button[data-look="light"]');await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true});}
 await page.setOfflineMode(true);
 await page.waitForSelector('[data-chat-offline]');
 for(const [i,t] of texts.entries()){
  await send(t);
  if(i===1&&shots){
   await page.waitForFunction(()=>document.querySelectorAll('article[data-send-queued]').length===2);await new Promise(r=>setTimeout(r,400));
   await page.screenshot({path:`${shots}/outbox-room-dark.png`});
   // #420: the themes are in Profile settings (its Look section).
   await page.evaluate(()=>window.dispatchEvent(new CustomEvent('chat-open-profile-settings',{detail:'look'})));await page.waitForSelector('dialog[open] button[data-look="light"]');
   await page.click('dialog[open] button[data-look="light"]');
   await page.keyboard.press('Escape');await page.waitForFunction(()=>document.querySelector('main[data-theme]')?.dataset.theme==='light');await page.evaluate(()=>document.activeElement?.blur());await new Promise(r=>setTimeout(r,400));
   await page.screenshot({path:`${shots}/outbox-room-light.png`});
   await page.evaluate(()=>window.dispatchEvent(new CustomEvent('chat-open-profile-settings',{detail:'look'})));await page.waitForSelector('dialog[open] button[data-look="dark"]');
   await page.click('dialog[open] button[data-look="dark"]');
   await page.keyboard.press('Escape');
  }
 }
 await page.waitForFunction(()=>document.querySelectorAll('article[data-send-queued]').length===3);
 assert.deepEqual(await page.$$eval('article[data-send-queued]',els=>els.map(e=>e.querySelector('[data-send-waiting] p').textContent.trim())),Array(3).fill('Waiting for connection. It will send when you’re back online.'));
 assert.deepEqual(await roomOrder(texts),texts,'queued in the order typed');
 const stored=await page.evaluate(()=>{const k=Object.keys(localStorage).find(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:'));return k?JSON.parse(localStorage.getItem(k)):[];});
 assert.deepEqual(stored.map(i=>i.body),texts,'kept on the device');assert.ok(stored.every(i=>i.kind==='room'&&i.target==='main'&&i.clientId&&i.memberId));
 assert.equal(sends.length,0,'nothing tried while offline');
 await page.setOfflineMode(false);
 await page.waitForFunction(()=>!document.querySelector('article[data-send-queued], article[data-pending]'),{timeout:20000});
 assert.deepEqual(await roomOrder(texts),texts,'all three appear once, in order');
 assert.deepEqual([...new Set(sends.map(s=>s.clientId))],stored.map(i=>i.clientId),'sent in order with the clientIds given when typed');
 assert.equal(sends.length,3,'each sent once (queued sends are spaced to the room rate limit)');
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:'))),false,'outbox emptied');
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},texts[2]);
 assert.deepEqual(await roomOrder(texts),texts,'after reload: still exactly once, in order');
 console.log('PASS room: 3 offline messages wait, then send once in order on reconnect');

 // B: the connection drops mid-send (online flag still true) -> it waits, survives a reload, sends later.
 sends.length=0;dropSends=true;const lost=`Lost signal ${stamp}`;
 await send(lost);
 await page.waitForSelector('article[data-send-queued]');
 assert.equal(await page.$('article[data-send-failed]'),null,'a connection drop is not "Not sent"');
 await page.reload();await ready();
 await page.waitForFunction(t=>[...document.querySelectorAll('article[data-send-queued]')].some(e=>e.textContent.includes(t)),{},lost);
 const lostIds=new Set(sends.map(s=>s.clientId));assert.equal(lostIds.size,1,'every attempt reuses one clientId');
 dropSends=false;await page.evaluate(()=>window.dispatchEvent(new Event('online')));
 await page.waitForFunction(()=>!document.querySelector('article[data-send-queued], article[data-pending]'),{timeout:20000});
 assert.equal((await roomOrder([lost])).length,1,'shown once');
 assert.equal(new Set(sends.map(s=>s.clientId)).size,1,'still the same clientId');
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},lost);
 assert.equal((await roomOrder([lost])).length,1,'stored once on the server');
 console.log('PASS room: dropped send waits, is restored after reload, and sends once');

 // A waiting room row for `text` that says so and offers an enabled "Retry now".
 const roomWaiting=text=>page.waitForFunction(t=>{const el=[...document.querySelectorAll('article[data-send-queued]')].find(e=>e.textContent.includes(t));if(!el)return false;
  const btn=[...el.querySelectorAll('button')].find(b=>b.textContent?.trim()==='Retry now');
  return (el.querySelector('[data-send-waiting] p')?.textContent??'').includes('Waiting for connection')&&btn?.tagName==='BUTTON'&&!btn.disabled;},{timeout:10000*scale},text);
 const roomDelivered=(text,timeout)=>page.waitForFunction(t=>!document.querySelector('article[data-send-queued], article[data-send-retrying], article[data-send-failed], article[data-pending]')&&document.body.textContent.includes(t),{timeout},text);

 // B2: the server answers 503 for as long as we say. The row waits with "Retry now", the timer
 // retries by itself after the first back-off step, and pressing the button sends it at once.
 sends.length=0;failSends=503;const retryNowText=`Retry now ${stamp}`;
 await send(retryNowText);
 await roomWaiting(retryNowText);
 assert.equal(await page.$('article[data-send-failed]'),null,'a 503 is not "Not sent"');
 await until(()=>sends.length>=2&&settled(),8000*scale,'the first automatic room retry');
 assert.ok(sends[1].startedAt-sends[0].endedAt>=2500,`the automatic retry waits for its back-off (${sends[1].startedAt-sends[0].endedAt}ms)`);
 await roomWaiting(retryNowText);
 // The next automatic retry is at least 8s after the last failure, so an attempt well inside that is the button's.
 const roomBefore=sends.length,roomLastFailure=sends.at(-1).endedAt;assert.equal(roomBefore,2,'two failed attempts so far');
 failSends=0;
 await page.$$eval('article[data-send-queued]',(els,t)=>{const btn=[...els.find(e=>e.textContent.includes(t)).querySelectorAll('button')].find(b=>b.textContent?.trim()==='Retry now');if(!btn)throw new Error('Retry now button missing');btn.click();},retryNowText);
 await until(()=>sends.length>roomBefore,6000,'the Retry now attempt');
 assert.ok(sends[roomBefore].startedAt-roomLastFailure<6000,'Retry now sends at once, ahead of the 8s timer');
 await roomDelivered(retryNowText,20000);
 assert.equal((await roomOrder([retryNowText])).length,1,'delivered once in UI');
 assertRetried('room Retry now',3);
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:'))),false,'outbox emptied after Retry now');
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},retryNowText);
 assert.equal((await roomOrder([retryNowText])).length,1,'stored once on the server after Retry now');
 assertRetried('room Retry now, after reload',3);
 console.log('PASS room: temporary failure shows Waiting for connection with Retry now and delivers once');

 // B3: one 503, then nobody touches anything: the timer delivers it within about 6 seconds.
 sends.length=0;failOnce=503;const autoText=`Auto retry ${stamp}`;
 await send(autoText);const autoSentAt=Date.now();
 await roomWaiting(autoText);
 await roomDelivered(autoText,6000*scale);
 assert.ok(Date.now()-autoSentAt<=6000*scale+1000,'delivered by the timer within about 6 seconds');
 assert.equal((await roomOrder([autoText])).length,1,'automatic retry delivered once in UI');
 assertRetried('room automatic retry',2);assert.equal(sends[0].status,503);
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},autoText);
 assert.equal((await roomOrder([autoText])).length,1,'stored once on the server after the automatic retry');
 assertRetried('room automatic retry, after reload',2);
 console.log('PASS room: a message that failed once is delivered by the automatic retry, once');

 // B4: the server refuses a message for good (400) on its first attempt. It is "Not sent" with the reason and
 // Delete only, nothing is kept for a retry, and the next message goes through.
 sends.length=0;failOnce=400;failError='invalid_message';const refusedText=`Refused ${stamp}`;
 await send(refusedText);
 await page.waitForFunction(t=>[...document.querySelectorAll('article[data-send-failed]')].some(e=>e.textContent.includes(t)),{},refusedText);failError='chat_status_unavailable';
 const refused=await page.$$eval('article[data-send-failed]',(els,t)=>{const el=els.find(e=>e.textContent.includes(t));return {text:el.textContent,buttons:[...el.querySelectorAll('button')].map(b=>b.textContent.trim()).filter(b=>['Retry','Retry now','Try again','Delete'].includes(b))};},refusedText);
 assert.ok(refused.text.includes('Not sent')&&refused.text.includes('This message could not be sent.'),`refused row says why: ${refused.text}`);
 assert.deepEqual(refused.buttons,['Delete'],'a refused message offers Delete and no retry');
 assert.equal(await page.$('article[data-send-queued], article[data-send-retrying]'),null,'a refused message does not wait for a retry');
 // It is kept on the device, marked as refused (so "Not sent" survives a reload: chat-outbox-keep-browser.mjs), never as a message to send.
 assert.deepEqual(await page.evaluate(()=>Object.keys(localStorage).filter(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:')).flatMap(k=>JSON.parse(localStorage.getItem(k))).map(i=>[i.body,i.failedReason])),[[refusedText,'This message could not be sent.']],'a refused message is kept as refused, not for a retry');
 assert.equal(sends.length,1,'a refused message is tried once');assert.equal(sends[0].status,400);
 const afterRefusal=`After refusal ${stamp}`;await until(()=>Date.now()-sends[0].endedAt>=0&&settled(),1000,'the refusal');
 await send(afterRefusal);await page.waitForFunction(t=>[...document.querySelectorAll('article:not([data-pending])')].some(e=>e.textContent.includes(t)),{timeout:20000},afterRefusal);
 assert.equal(sends.filter(s=>s.body===refusedText).length,1,'the refused message was never sent again');
 await page.$$eval('article[data-send-failed]',(els,t)=>[...els.find(e=>e.textContent.includes(t)).querySelectorAll('button')].find(b=>b.textContent.trim()==='Delete').click(),refusedText);
 await page.waitForFunction(t=>![...document.querySelectorAll('article')].some(e=>e.textContent.includes(t)),{},refusedText);
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:'))),false,'Delete clears it from the device');
 await page.reload();await ready();await page.waitForFunction(t=>document.body.textContent.includes(t),{},afterRefusal);
 assert.equal((await roomOrder([refusedText])).length,0,'the refused message is not on the server');assert.equal((await roomOrder([afterRefusal])).length,1,'the next message was stored once');
 console.log('PASS room: a refused message is Not sent with Delete only, is not retried and does not block the next one');

 // C: DMs typed offline wait and send in order.
 const conversation=await page.evaluate(async()=>{const list=await(await fetch('/api/chat/inbox')).json();const c=list.conversations.find(c=>c.otherName==='Bob');if(c.status==='pending')await fetch('/api/chat/inbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'accept',target:c.id})});return c.id;});
 await page.reload();await ready();
 await page.evaluate(id=>window.dispatchEvent(new CustomEvent('chat-open-dm',{detail:id})),conversation);
 await page.waitForSelector('#dm-body',{visible:true});
 await page.waitForSelector('section[aria-label="Private conversation"] [aria-label="Loading messages"]',{hidden:true}).catch(()=>{});
 await new Promise(r=>setTimeout(r,800));
 await page.waitForFunction(()=>Object.keys(document.querySelector('#dm-body')).some(k=>k.startsWith('__reactProps')));
 sends.length=0;const dms=[1,2].map(i=>`DM offline ${stamp} ${i}`);
 await page.setOfflineMode(true);
 for(const t of dms){await page.click('#dm-body');await page.type('#dm-body',t);await page.$eval('#dm-body',e=>e.form.requestSubmit());await page.waitForFunction(()=>document.querySelector('#dm-body').value==='');}
 await page.waitForFunction(()=>document.querySelectorAll('[data-send-state="waiting"]').length===2);
 assert.ok((await page.$eval('[data-send-state="waiting"]',e=>e.textContent)).includes('Waiting for connection'));
 assert.equal(sends.length,0);
 await page.setOfflineMode(false);
 await page.waitForFunction(()=>!document.querySelector('[data-client-id]'),{timeout:20000});
 const dmOrder=await page.$$eval('[data-message-id]',(els,dms)=>els.flatMap(e=>dms.filter(t=>e.textContent.includes(t))),dms);
 assert.deepEqual(dmOrder,dms,'DMs appear once, in order');
 assert.equal(new Set(sends.map(s=>s.clientId)).size,2);assert.equal(sends.length,2,'each DM sent once');
 assert.deepEqual(sends.map(s=>s.body),dms);
 console.log('PASS DM: offline messages wait, then send once in order');

 const typeDm=async text=>{await page.click('#dm-body');await page.type('#dm-body',text);await page.$eval('#dm-body',e=>e.form.requestSubmit());await page.waitForFunction(()=>document.querySelector('#dm-body').value==='');};
 const dmWaiting=text=>page.waitForFunction(t=>{const el=[...document.querySelectorAll('[data-client-id][data-send-state="waiting"]')].find(e=>e.textContent.includes(t));if(!el)return false;
  const btn=[...el.querySelectorAll('button')].find(b=>b.textContent?.trim()==='Retry now');
  return el.textContent.includes('Waiting for connection')&&btn?.tagName==='BUTTON'&&!btn.disabled;},{timeout:10000*scale},text);
 const dmDelivered=(text,timeout)=>page.waitForFunction(t=>!document.querySelector('[data-client-id]')&&[...document.querySelectorAll('[data-message-id]')].some(e=>e.textContent.includes(t)),{timeout},text);
 const dmCount=text=>page.$$eval('[data-message-id]',(els,t)=>els.filter(e=>e.textContent.includes(t)).length,text);
 // What the server holds for this conversation, asked directly.
 const dmStored=text=>page.evaluate(async(id,t)=>{const r=await(await fetch(`/api/chat/inbox?conversation=${id}`)).json();return (r.messages??[]).filter(m=>m.body===t).length;},conversation,text);

 // C2: as B2, for a DM.
 sends.length=0;failSends=503;const dmRetryText=`DM retry now ${stamp}`;
 await typeDm(dmRetryText);
 await dmWaiting(dmRetryText);
 assert.equal(await page.$('[data-client-id][data-send-state="failed"]'),null,'a DM 503 is not "Not sent"');
 await until(()=>sends.length>=2&&settled(),8000*scale,'the first automatic DM retry');
 assert.ok(sends[1].startedAt-sends[0].endedAt>=2500,`the automatic DM retry waits for its back-off (${sends[1].startedAt-sends[0].endedAt}ms)`);
 await dmWaiting(dmRetryText);
 const dmBefore=sends.length,dmLastFailure=sends.at(-1).endedAt;assert.equal(dmBefore,2,'two failed DM attempts so far');
 failSends=0;
 await page.$$eval('[data-client-id][data-send-state="waiting"]',(els,t)=>{const btn=[...els.find(e=>e.textContent.includes(t)).querySelectorAll('button')].find(b=>b.textContent?.trim()==='Retry now');if(!btn)throw new Error('DM Retry now button missing');btn.click();},dmRetryText);
 await until(()=>sends.length>dmBefore,6000,'the DM Retry now attempt');
 assert.ok(sends[dmBefore].startedAt-dmLastFailure<6000,'DM Retry now sends at once, ahead of the 8s timer');
 await dmDelivered(dmRetryText,20000);
 assert.equal(await dmCount(dmRetryText),1,'DM delivered once');
 assert.equal(await dmStored(dmRetryText),1,'DM stored once on the server after Retry now');
 assertRetried('DM Retry now',3);
 console.log('PASS DM: temporary failure shows Waiting for connection with Retry now and delivers once');

 // C3: as B3, for a DM.
 sends.length=0;failOnce=503;const dmAutoText=`DM auto retry ${stamp}`;
 await typeDm(dmAutoText);const dmAutoSentAt=Date.now();
 await dmWaiting(dmAutoText);
 await dmDelivered(dmAutoText,6000*scale);
 assert.ok(Date.now()-dmAutoSentAt<=6000*scale+1000,'DM delivered by the timer within about 6 seconds');
 assert.equal(await dmCount(dmAutoText),1,'automatic retry delivered the DM once');
 assert.equal(await dmStored(dmAutoText),1,'DM stored once on the server after the automatic retry');
 assertRetried('DM automatic retry',2);assert.equal(sends[0].status,503);
 assert.equal(await page.evaluate(()=>Object.keys(localStorage).some(k=>k.startsWith('longboard-chat-outbox-v1:')&&!k.includes(':lock:'))),false,'outbox emptied after the DM retries');
 console.log('PASS DM: a message that failed once is delivered by the automatic retry, once');

 assert.deepEqual(errors,[]);
 console.log('PASS chat offline outbox');
}catch(e){const p=(await browser.pages()).at(-1);if(p&&process.env.FAILSHOT)await p.screenshot({path:process.env.FAILSHOT}).catch(()=>{});throw e;}finally{await browser.close();}
