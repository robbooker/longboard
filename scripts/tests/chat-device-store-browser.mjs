// DEVICE-STORE: recent chat kept on the device (IndexedDB) draws a room at once on a phone, before
// the server answers, then the server's copy replaces it (edits, deletions, new messages; no
// duplicates). A room tapped before the unread counts are in draws from the device as soon as they
// say nothing is unread, however long the server takes. Rooms with unread messages wait for the
// server's landing spot. Another member signing in on the same browser never sees the first member's
// copy, and "Sign out of chat" deletes it.
// Actual production UI/API/current SQL; exclusively synthetic local accounts/data.
import assert from 'node:assert/strict';
import { signIn as sharedSignIn } from './browser-login.mjs';
import puppeteer from 'puppeteer';
const base=process.env.CHAT_TEST_URL||'http://localhost:3393',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54593';
for(const url of [base,fixture])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});const text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
const sql=(sql,args=[])=>control('sql',{sql,args});
const identity=await control('identity'),{people:[alice,bob]}=identity;
await sql("update profiles set role='user' where id=$1",[alice.id]);
const seed=async(room,label)=>sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug,created_at) select $1,$1,'Bob','Device '||$2||' '||n,$3,now()+n*interval '1 millisecond' from generate_series(1,80)n returning *",[bob.member.id,label,room]);
const social=await seed('social','social'),main=await seed('main','main');
const mark=(account,room,seq)=>sql('insert into chat_room_reads(account_id,room_slug,through_seq) values($1,$2,$3) on conflict(account_id,room_slug) do update set through_seq=excluded.through_seq',[account,room,seq]);
const latest=async room=>(await sql('select max(unread_seq) s from longboard_chat_messages where room_slug=$1',[room]))[0].s;
await mark(alice.id,'social',await latest('social'));await mark(alice.id,'main',await latest('main'));
const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
const scale=Number(process.env.CHAT_TIMING_SCALE)||1;
const errors=[];const pause=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(check,what,ms=15000)=>{for(let waited=0;;waited+=100){const v=await check();if(v)return v;assert(waited<ms*scale,`timed out: ${what}`);await pause(100);}};
const stays=async(check,what,ms=1000)=>{for(let waited=0;waited<ms;waited+=150){assert(await check(),`did not stay so: ${what}`);await pause(150);}};
const DB='longboard-chat-device-v1';
const stored=p=>p.evaluate(async DB=>{if(!(await indexedDB.databases()).some(d=>d.name===DB))return null;return new Promise((resolve,reject)=>{const q=indexedDB.open(DB);q.onsuccess=()=>{const db=q.result;if(!db.objectStoreNames.contains('rows')){db.close();resolve([]);return;}const g=db.transaction('rows').objectStore('rows').getAll();g.onsuccess=()=>{db.close();resolve(g.result);};g.onerror=()=>reject(g.error);};q.onerror=()=>reject(q.error);});},DB);
const storedRow=async(p,key)=>until(async()=>(await stored(p))?.find(r=>r.key===key),'not kept on the device: '+key,15000);
const log=label=>`[role="log"][aria-label="${label} messages"]`;
const shown=(p,label,timeout=15000*scale)=>p.waitForSelector(`${log(label)}:not([data-positioning]) [id^="chat-message-"]`,{visible:true,timeout});
const texts=(p,label)=>p.$$eval(`${log(label)} article[id^="chat-message-"]`,rows=>rows.map(r=>({id:r.id,text:r.textContent})));
// The gap as the member sees it: read in a frame, after the chat's own layout watcher has run (a resize
// observer made in that frame is the youngest, so it is called last) and just before the frame is painted.
// A plain read at any moment can land between a change to the list and that frame: when the kept page's
// older rows are added above the first screenful, the list is 1,500px from its end until the chat puts
// it back in the same frame, before anything is painted. That moment is never on screen.
const paintedGap=(p,label)=>p.$eval(log(label),e=>new Promise(resolve=>{const probe=document.createElement('div');probe.style.cssText='position:fixed;left:-10px;top:0;width:1px;height:1px;pointer-events:none';document.body.append(probe);
 requestAnimationFrame(()=>{const seen=new ResizeObserver(()=>{seen.disconnect();probe.remove();resolve(Math.round(e.scrollHeight-e.clientHeight-e.scrollTop));});seen.observe(probe);});}));
const waitGap=(p,label,max=2,timeout=3000*scale)=>p.waitForFunction((sel,m)=>{const e=document.querySelector(sel);return !!e&&Math.round(e.scrollHeight-e.clientHeight-e.scrollTop)<=m;},{timeout},log(label),max);
const hydrated=(p,selector)=>p.waitForFunction(sel=>{const e=[...document.querySelectorAll(sel)].find(x=>x.checkVisibility());return !!e&&Object.keys(e).some(k=>k.startsWith('__reactProps$'));},{timeout:30000*scale},selector);
const visibleEl=(p,selector)=>p.evaluateHandle(sel=>[...document.querySelectorAll(sel)].find(x=>x.checkVisibility())??null,selector);
// #666: the page has the unread counts (data-unread-known on the chat). This used to watch the network
// for an answer from /api/chat/activity, and two things fooled it. The first such answer on a new page
// is to the page's own "I have read this room", not the counts. And that "read" makes the page drop the
// counts answer already on its way and ask again: tapped in that moment, the room's history and the
// second counts read leave in one request, the very one this test holds back, so the counts never
// came, the saved copy (rightly) stayed hidden and the wait at "drawn" ran out.
const countsKnown=async p=>{await p.waitForSelector('main[data-chat-view][data-unread-known]',{timeout:30000*scale});await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));};
async function signIn(p,email){await p.setViewport({width:1440,height:1000});await sharedSignIn(p,base,email,{composer:'textarea[aria-label="Message LB"]',timeout:90000*scale});}
const phone=p=>p.setViewport({width:390,height:844,isMobile:true,hasTouch:true});
async function to(p,slug){
 const back='button[aria-label="Back to all chats"]';
 const link=`nav a[href*="room=${slug}"]:not([data-golive-row])`;
 await hydrated(p,back);
 await (await visibleEl(p,back)).tap();
 await hydrated(p,link);
 // Wait for the phone drawer slide-in to settle inside the viewport before tapping.
 await p.waitForFunction(sel=>{
  const e=[...document.querySelectorAll(sel)].find(x=>x.checkVisibility());
  if(!e)return false;
  const r=e.getBoundingClientRect();
  return r.width>0&&r.height>0&&r.left>=0&&r.right<=window.innerWidth+1;
 },{timeout:15000*scale},link);
 await p.evaluate(()=>new Promise(r=>requestAnimationFrame(()=>requestAnimationFrame(r))));
 await (await visibleEl(p,link)).tap();
}
// Holds this room's history (direct or batched via /api/chat/updates) and opening replies until
// released: whatever shows meanwhile is the device's.
const holds=new WeakMap();
const asksCounts=r=>r.url().includes('/api/chat/updates')&&(r.postData()||'').includes('/api/chat/activity?');
function hold(p,room){let state=holds.get(p);if(!state){state={room:null,held:[],counts:null};holds.set(p,state);p.on('request',r=>{if(r.isInterceptResolutionHandled())return;const u=r.url();const body=r.postData()||'';if(state.room&&(u.includes(`/api/chat/history?room=${state.room}`)||u.includes(`/api/chat/opening?room=${state.room}`)||(u.includes('/api/chat/updates')&&body.includes(`/api/chat/history?room=${state.room}`))))state.held.push(r);else if(state.counts&&asksCounts(r))state.counts.push(r);else r.continue();});}
 if(room)state.room=room;return {get held(){return state.held;},async stop(){state.room=null;for(const r of state.held.splice(0))r.continue();}};}
// Holds the unread counts (the bell's read) until the returned function lets them go.
function holdCounts(p){const state=holds.get(p);state.counts=[];return ()=>{const waiting=state.counts;state.counts=null;for(const r of waiting)r.continue();return waiting.length;};}
// The unread count the page is told for this room (its next answer that has one).
const countTold=(p,room)=>p.waitForResponse(async res=>{if(!asksCounts(res.request())||res.status()!==200)return false;const body=await res.json().catch(()=>null);return (body?.results??[]).some(x=>x.path.startsWith('/api/chat/activity?')&&x.status===200&&x.data.roomMessageCounts?.[room]>0);});
try{
 const context=await browser.createBrowserContext(),p=await context.newPage();p.setDefaultTimeout(30000*scale);p.on('pageerror',e=>errors.push(e.message));
 await p.setRequestInterception(true);hold(p,null);
 await signIn(p,alice.email);await phone(p);
 await p.goto(base+'/chat?room=main');await shown(p,'LB');
 // 1. Visiting a room keeps its newest page on the device (server rows only, this member's).
 await to(p,'social');await shown(p,'Social');
 const kept=await storedRow(p,'room:social');
 assert.ok(kept.owner.endsWith(':'+alice.member.id)&&kept.owner.startsWith(alice.id+':'),kept.owner);
 assert.equal(kept.data.messages.length,80);assert.equal(kept.data.messages.at(-1).body,'Device social 80');
 assert.ok(kept.data.messages.every(m=>!m.pending&&!m.send_client_id),'only confirmed rows');
 await to(p,'main');await shown(p,'LB');await storedRow(p,'room:main');
 console.log('PASS visited rooms are kept on the device for this member: newest page, confirmed rows only.');
 // 2. While away the room changes: an edit, a deletion and a new message (Alice's own, so nothing is unread).
 const [edited,deleted]=[social.at(-2),social.at(-3)];
 await sql("update longboard_chat_messages set body='Device social 79 edited',edited_at=now(),revision=coalesce(revision,0)+1 where id=$1",[edited.id]);
 await sql('update longboard_chat_messages set deleted_at=now() where id=$1',[deleted.id]);
 const [fresh]=await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Alice','Device social 81','social') returning *",[alice.member.id]);
 await mark(alice.id,'social',fresh.unread_seq);
 // A new page: nothing in memory, only the device has SOCIAL.
 await p.goto(base+'/chat?room=main');await shown(p,'LB');
 await p.waitForSelector('main[data-chat-view][data-device-ready]');
 await countsKnown(p);
 let server=hold(p,'social');
 const tapped=Date.now();await to(p,'social');await shown(p,'Social',3000*scale);const drawn=Date.now()-tapped;
 await until(()=>server.held.length>0,'the server has not answered yet',5000);
 let rows=await texts(p,'Social');
 assert.ok(rows.at(-1).text.includes('Device social 80'),'draws the kept page: '+rows.at(-1).text);
 assert.ok(rows.some(r=>r.id==='chat-message-'+deleted.id),'still the kept copy (deleted row not yet known)');
 assert.ok(!rows.some(r=>r.text.includes('Device social 81')));
 await waitGap(p,'Social',2);
 const opened=await paintedGap(p,'Social');assert.ok(opened<=2,'opens at the newest message, gap '+opened);
 await server.stop();
 await p.waitForFunction(s=>[...document.querySelectorAll(s+' article')].some(a=>a.textContent.includes('Device social 81')),{},log('Social'));
 await p.waitForFunction(s=>[...document.querySelectorAll(s+' article')].some(a=>a.textContent.includes('Device social 79 edited')),{},log('Social'));
 rows=await texts(p,'Social');
 assert.equal(new Set(rows.map(r=>r.id)).size,rows.length,'no duplicate rows');
 const gone=rows.find(r=>r.id==='chat-message-'+deleted.id);assert.ok(!gone||!gone.text.includes('Device social 78'),'the deletion applies');
 await waitGap(p,'Social',2);
 const still=await paintedGap(p,'Social');assert.ok(still<=2,'still at the newest message, gap '+still);
 console.log(`PASS after a reload SOCIAL drew from the device in ${drawn} ms (server held), then the server's edit, deletion and new message replaced it with no duplicates.`);
 // 2b. The same, tapped before the unread counts are in (the first moments after the page opens, or a slow
 // connection): the kept copy is ready but waits, since the room may have unread messages. The counts then
 // say it has none, and it shows at once, with the server still not answering for the room.
 await until(async()=>JSON.stringify((await stored(p))?.find(r=>r.key==='room:social')??'').includes('Device social 81'),'the new message is kept on the device');
 await to(p,'main');await shown(p,'LB');
 let releaseCounts=holdCounts(p);
 await p.goto(base+'/chat?room=main');await shown(p,'LB');await p.waitForSelector('main[data-chat-view][data-device-ready]');
 server=hold(p,'social');await to(p,'social');
 await p.waitForSelector(`${log('Social')}[data-positioning] [id^="chat-message-"]`);
 await until(()=>server.held.length>0,'the server has not answered yet',5000);
 await stays(async()=>Boolean(await p.$(`${log('Social')}[data-positioning]`)),'without the counts the room waits',500);
 assert.ok(releaseCounts()>0,'the counts were asked for and held');
 await shown(p,'Social',3000*scale);
 assert.ok(server.held.length>0,'still nothing from the server');
 rows=await texts(p,'Social');assert.ok(rows.at(-1).text.includes('Device social 81'),'the kept page: '+rows.at(-1).text);
 await waitGap(p,'Social',2);
 const answered=p.waitForResponse(r=>r.url().includes('/api/chat/opening?room=social'));await server.stop();await answered;await pause(500);
 rows=await texts(p,'Social');assert.equal(new Set(rows.map(r=>r.id)).size,rows.length,'no duplicate rows');
 await shown(p,'Social');await waitGap(p,'Social',2);
 console.log('PASS a room tapped before the unread counts were in drew from the device once they said nothing is unread (server held).');
 // 3. Unread messages: wait for the server's landing spot (the device can't know it).
 await to(p,'main');await shown(p,'LB');
 const unread=await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) select $1,$1,'Bob','Device unread '||n,'social' from generate_series(1,3)n returning *",[bob.member.id]);
 await p.evaluate(()=>window.dispatchEvent(new Event('chat-activity-refresh')));
 await p.waitForSelector('nav a[href*="room=social"][data-unread]');
 server=hold(p,'social');await to(p,'social');
 await p.waitForSelector(`${log('Social')}[data-positioning]`);
 await until(()=>server.held.length>0,'social opening/history held for unread check',5000);
 await stays(async()=>Boolean(await p.$(`${log('Social')}[data-positioning]`)),'with unread messages the room waits for the server',1000);
 await server.stop();await shown(p,'Social');
 await p.waitForFunction((s,id)=>{const e=document.querySelector(s),r=document.getElementById(id);if(!e||!r)return false;const a=e.getBoundingClientRect(),b=r.getBoundingClientRect();return b.bottom>a.top&&b.top<a.bottom;},{},log('Social'),'chat-message-'+unread[0].id);
 console.log('PASS a room with unread messages waits for the server and lands on the first unread.');
 // 3b. Tapped before the counts are in, and they say there are unread messages: still the server's landing spot.
 await to(p,'main');await shown(p,'LB');await storedRow(p,'room:social');
 await sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) select $1,$1,'Bob','Device later '||n,'social' from generate_series(1,3)n",[bob.member.id]);
 releaseCounts=holdCounts(p);
 await p.goto(base+'/chat?room=main');await shown(p,'LB');await p.waitForSelector('main[data-chat-view][data-device-ready]');
 server=hold(p,'social');await to(p,'social');
 await p.waitForSelector(`${log('Social')}[data-positioning] [id^="chat-message-"]`);
 const told=countTold(p,'social');releaseCounts();await told;
 await stays(async()=>Boolean(await p.$(`${log('Social')}[data-positioning]`)),'late counts with unread messages keep the room waiting for the server',1000);
 await server.stop();await shown(p,'Social');
 console.log('PASS a room tapped before the counts were in, with unread messages, still waits for the server.');

 // 4. Another member on the same browser (the first one's session simply ended): the copy is wiped.
 await to(p,'main');await shown(p,'LB');await storedRow(p,'room:social');
 const client=await p.createCDPSession();await client.send('Network.clearBrowserCookies');
 await signIn(p,bob.email);await phone(p);await p.goto(base+'/chat?room=main');await shown(p,'LB');
 const after=await until(async()=>{const rows=await stored(p)??[];return rows.every(r=>r.owner.startsWith(bob.id+':'))&&!JSON.stringify(rows).includes('Device social 81')?rows:null;},"Alice's copy is wiped for Bob",15000);
 assert.ok(after.every(r=>r.owner.startsWith(bob.id+':')),'only the signed-in member is kept: '+JSON.stringify(after.map(r=>[r.key,r.owner])));
 assert.ok(!JSON.stringify(after).includes('Device social 81'),"Alice's copy is gone");
 server=hold(p,'social');await to(p,'social');
 await p.waitForSelector(log('Social'));
 await until(()=>server.held.length>0,'social opening/history held for Bob',5000);
 await stays(async()=>!(await p.$(`${log('Social')}:not([data-positioning]) [id^="chat-message-"]`)),'nothing to draw for Bob before the server answers',1000);
 await server.stop();await shown(p,'Social');
 console.log("PASS another member signing in on this browser never sees the first member's copy (wiped before reading).");
 await context.close();
 // 5. "Sign out of chat" (a chat login session) deletes the device copy.
 const scout=await browser.createBrowserContext(),s=await scout.newPage();s.setDefaultTimeout(30000*scale);s.on('pageerror',e=>errors.push(e.message));await s.setViewport({width:1440,height:1000});
 // Nothing unread, so the room opens on its newest page (an older unread window is never kept).
 const [{account_id:scoutAccount}]=await sql('select account_id from chat_sessions limit 1');await mark(scoutAccount,'social',await latest('social'));
 await scout.setCookie({name:'lb-chat-session',value:identity.scoutToken,url:base,httpOnly:true});
 await s.goto(base+'/chat?room=social');await shown(s,'Social');await storedRow(s,'room:social');
 await hydrated(s,'button[aria-label="Chat settings"]');
 await s.click('button[aria-label="Chat settings"]');
 await s.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.textContent.trim()==='Sign out of chat'&&b.getBoundingClientRect().width>0));
 await s.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.textContent.trim()==='Sign out of chat').click());
 await s.waitForFunction(()=>location.pathname.includes('login'));
 const left=await until(async()=>{const rows=await stored(s);return rows===null||rows.length===0?rows??[]:null;},'sign-out deleted the device copy',15000);
 assert.ok(left.length===0,'sign-out deleted the device copy: '+JSON.stringify(left.map(r=>r.key)));
 console.log('PASS "Sign out of chat" deletes everything kept on the device.');
 assert.deepEqual(errors,[]);
}finally{await browser.close();}
