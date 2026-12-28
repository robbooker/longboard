// #663 "Let members arrange the sidebar; start groups folded; mark the row they are on", on this test's
// own ports (localhost:3663, database 127.0.0.1:54863). Synthetic data only. It runs with the real
// default (the manifest's 'sidebarFolded' preset). As Alice, on a computer and a phone:
//  a. nothing saved: the sections are in the standard order, and nothing is stored;
//  c. every group starts folded except the one holding the room on screen, whose row has
//     aria-current="page" and the shared highlight; the same for a page and for an open DM;
//  d. a folded heading shows its unread total (a room group) and the DM heading its own count;
//  e. a list saved before this change (the older folds key) is kept exactly: its folded groups stay
//     folded, every other group stays open; a group folded by hand stays folded after a reload even
//     when it holds the room on screen;
//  b. Arrange sidebar (the row at the foot of the list and the ••• menu) moves sections with its
//     Move up / Move down buttons, by mouse and by keyboard; the order survives a reload, is each
//     person's own, and "Back to the standard order" restores it; a phone uses the same buttons.
// ARRANGE_SHOTS=<dir> saves screenshots.
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3663',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54863';
for(const url of [base,fixture])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const shots=process.env.ARRANGE_SHOTS;
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
const sql=(text,args=[],broadcast)=>control('sql',{sql:text,args,broadcast});
const {people:[alice,bob]}=await control('identity');
const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']}),errors=[];
const desktop={width:1280,height:1000,isMobile:false,hasTouch:false},phone={width:390,height:844,isMobile:true,hasTouch:true};
const pause=ms=>new Promise(r=>setTimeout(r,ms));
// The Next dev badge is hidden: these pictures also go out with the What's New note.
const shot=async(p,name)=>{if(shots){await p.addStyleTag({content:'nextjs-portal{display:none!important}'});await pause(500);await p.screenshot({path:`${shots}/${name}.png`});}};
const nav='#chat-room-navigation';
const fold=group=>`${nav} [data-sidebar-fold="${group}"]`;
const roomRow=room=>`${nav} a[href^="/chat?room=${room}"]`;
const visibleCount=(p,sel)=>p.$$eval(sel,es=>es.filter(e=>e.checkVisibility()).length);
const expanded=async(p,group)=>{await p.waitForSelector(fold(group));return p.$eval(fold(group),e=>e.getAttribute('aria-expanded'));};
const waitExpanded=(p,group,value)=>p.waitForFunction((sel,v)=>document.querySelector(sel)?.getAttribute('aria-expanded')===v,{},fold(group),String(value));
const groupsOf=p=>p.$$eval(`${nav} [data-sidebar-fold]`,es=>es.filter(e=>e.checkVisibility()).map(e=>e.getAttribute('data-sidebar-fold')));
const refresh=p=>p.evaluate(()=>window.dispatchEvent(new Event('chat-activity-refresh')));
const say=(room,body)=>sql("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Bob',$2,$3) returning *",[bob.member.id,body,room],'longboard_chat_messages');
const stored=(p,key)=>p.evaluate(key=>localStorage.getItem(key),key);
// The sections on screen, top to bottom: each fold heading by its group, plus the rows and buttons without one.
const sectionsOf=p=>p.evaluate(nav=>{
 const marks=[...document.querySelectorAll(`${nav} [data-sidebar-fold]`)].map(e=>[e.getAttribute('data-sidebar-fold'),e]);
 const top=document.querySelector(`${nav} > a[href^="/chat?room=whats-new"]`),search=[...document.querySelectorAll(`${nav} > button[aria-pressed]`)].find(e=>e.textContent.trim()==='Search');
 if(top)marks.push(['top',top]);if(search)marks.push(['search',search]);
 return marks.filter(([,e])=>e.checkVisibility()).sort((a,b)=>a[1].getBoundingClientRect().top-b[1].getBoundingClientRect().top).map(([name])=>name);
},nav);
const STANDARD=['golive','pinned','top','lb','ss','ic','club','rockwell','options','gainers','community','free','admin','apps','pages','more','dms'];
const arrangeList=p=>p.$$eval(`${nav} [data-sidebar-arrange] li`,es=>es.map(e=>e.getAttribute('data-arrange-section')));
const moveButton=(id,dir)=>`${nav} [data-arrange-move="${id}:${dir}"]`;
// The Pages heading arrives with the page list, a moment after the rooms: wait for it too.
async function open(p,url,group='lb'){await p.goto(base+url);for(const g of [group,'pages','dms'])await p.waitForSelector(fold(g),{visible:true,timeout:60000});await pause(600);}

try{
 console.log('Browser',await browser.version());
 const context=await browser.createBrowserContext(),page=await context.newPage();page.on('pageerror',e=>errors.push(e.message));page.setDefaultTimeout(60000);
 await page.setViewport(desktop);
 await signIn(page,base,alice.email,{next:'/chat?room=main',composer:'textarea[aria-label="Message LB"]'});
 await open(page,'/chat?room=main');
 const id=alice.member.id,foldKey='longboard-chat-sidebar-folds:v2:'+id,oldKey='longboard-chat-sidebar-folds:v1:'+id,orderKey='longboard-chat-sidebar-order:v1:'+id;

 // a. Nothing saved: the standard order, and nothing stored.
 const groups=await groupsOf(page);
 for(const group of ['lb','community','dms'])assert(groups.includes(group),`a heading for ${group}: ${groups}`);
 const standard=await sectionsOf(page);
 assert.deepEqual(standard,STANDARD.filter(name=>standard.includes(name)),'the standard order');
 for(const name of ['top','lb','pages','more','dms'])assert(standard.includes(name),`${name} is a section: ${standard}`);
 assert.equal(standard.at(-1),'dms','Direct messages is last, as before');
 for(const key of [foldKey,oldKey,orderKey])assert.equal(await stored(page,key),null,`nothing stored yet under ${key}`);

 // c. Every group starts folded except the one holding the room on screen.
 for(const group of groups)assert.equal(await expanded(page,group),String(group==='lb'),`${group} ${group==='lb'?'open (it holds the room on screen)':'starts folded'}`);
 assert.equal(await page.$eval(roomRow('main'),e=>e.getAttribute('aria-current')),'page','the room on screen is marked');
 assert.equal(await page.$$eval(`${nav} [aria-current="page"]`,es=>es.filter(e=>e.checkVisibility()).length),1,'one row is marked');
 assert.equal(await visibleCount(page,roomRow('social')),0,'rows of a folded group are not drawn');
 // The highlight: a fill and an accent bar, from the theme's own colours.
 const mark=await page.$eval(roomRow('main'),e=>{const s=getComputedStyle(e);return {shadow:s.boxShadow,background:s.backgroundColor,weight:s.fontWeight};});
 assert.match(mark.shadow,/inset/,'accent bar on the current row: '+JSON.stringify(mark));assert.notEqual(mark.background,'rgba(0, 0, 0, 0)');assert.equal(mark.weight,'600');
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true);
 await shot(page,'1-default-dark');

 // d. A folded heading still shows what is unread inside it.
 await say('social','Arrange test: a message while Community is folded');
 let unread=0;for(let i=0;i<80&&!unread;i++){unread=await page.$eval(fold('community'),e=>Number(e.querySelector('[data-fold-unread]')?.getAttribute('data-fold-unread')??0));if(!unread){if(i%10===9)await refresh(page);await pause(250);}}
 assert(unread>=1,'the folded Community heading shows its unread total');assert.equal(await expanded(page,'community'),'false');
 // A DM from Bob: the folded Direct messages heading shows the count.
 const dmSent=await page.evaluate(async target=>{const r=await fetch('/api/chat/inbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({action:'request',target,body:'Arrange test: hello Bob',clientId:crypto.randomUUID()})});return {status:r.status,data:await r.json()};},bob.member.id);
 assert.equal(dmSent.status,200,JSON.stringify(dmSent));
 const bobContext=await browser.createBrowserContext(),bobPage=await bobContext.newPage();bobPage.on('pageerror',e=>errors.push(e.message));await bobPage.setViewport(desktop);
 await signIn(bobPage,base,bob.email,{next:'/chat?room=main',composer:'textarea[aria-label="Message LB"]'});await bobPage.waitForSelector(fold('lb'),{visible:true});
 // Each person's own: Bob's list on the same machine starts folded too, with nothing of Alice's.
 assert.equal(await expanded(bobPage,'lb'),'true');assert.equal(await expanded(bobPage,'community'),'false');
 const bobInbox=await bobPage.evaluate(async()=>(await fetch('/api/chat/inbox')).json());
 const conversation=bobInbox.conversations.find(c=>c.otherName==='Alice');assert(conversation,'Bob sees the request');
 // Whoever was asked accepts (the fixture may hold an earlier request the other way), then Bob writes.
 const inboxPost=(p,body)=>p.evaluate(async body=>{const r=await fetch('/api/chat/inbox',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});return {status:r.status,text:await r.text()};},body);
 for(const p of [bobPage,page])await inboxPost(p,{action:'accept',target:conversation.id});
 const wrote=await inboxPost(bobPage,{action:'send',target:conversation.id,body:'Arrange test: hello Alice',clientId:crypto.randomUUID()});assert.equal(wrote.status,200,wrote.text);
 await page.waitForFunction(sel=>/\d/.test(document.querySelector(sel)?.querySelector('[aria-label$="unread messages or requests"]')?.textContent??''),{timeout:60000},fold('dms'));
 assert.equal(await expanded(page,'dms'),'false','Direct messages is still folded, with its count on the heading');
 assert.equal(await page.$(`${nav} [data-dm-list] button[data-active]`),null,'no DM rows while folded');
 await shot(page,'2-folded-headings-with-unread');

 // c. A page: its group opens and its row is the marked one; the room's group stays as it was for this visit.
 await open(page,'/chat?page=new','pages');
 assert.equal(await expanded(page,'pages'),'true','Pages is open for the page on screen');
 assert.equal(await page.$eval(`${nav} a[data-chat-page="new"]`,e=>e.getAttribute('aria-current')),'page');
 assert.equal(await page.$eval(roomRow('main'),e=>e.getAttribute('aria-current')).catch(()=>null),null,'the room row is not marked while a page is open');
 // The Calendar of Events has its row at the top, not under Pages: Pages stays folded and the row is marked.
 await open(page,'/chat?page=calendar-of-events');
 await page.waitForSelector(`${nav} a[data-chat-page="calendar-of-events"][aria-current="page"]`,{visible:true});
 assert.equal(await expanded(page,'pages'),'false','Pages does not open for a page whose row is elsewhere');
 assert.equal(await page.$$eval(`${nav} [aria-current="page"]`,es=>es.filter(e=>e.checkVisibility()).length),1,'the Calendar row is the one marked');
 // c. An open DM: Direct messages opens and the conversation's row is the marked one, with the same highlight.
 await open(page,`/chat?dm=${conversation.id}`,'dms');
 await page.waitForSelector(`${nav} [data-dm-list] button[aria-current="page"]`,{visible:true});
 assert.equal(await expanded(page,'dms'),'true','Direct messages is open for the conversation on screen');
 const dmMark=await page.$eval(`${nav} [data-dm-list] button[aria-current="page"]`,e=>{const s=getComputedStyle(e);return {shadow:s.boxShadow,background:s.backgroundColor};});
 assert.equal(dmMark.shadow,mark.shadow,'the same accent bar as a room');assert.equal(dmMark.background,mark.background,'the same fill as a room');
 await shot(page,'3-open-dm-marked');
 assert.equal(await stored(page,foldKey),null,'opening for the row on screen saves nothing');

 // The light Paper Mono theme: the same mark, in that theme's colours.
 await open(page,'/chat?room=main');
 await page.evaluate(async()=>{await fetch('/api/chat/theme',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:'paper-mono'})});localStorage.setItem('longboard-public-chat-theme-v1','paper-mono');document.cookie='longboard-chat-theme=paper-mono; Path=/chat; Max-Age=600; SameSite=Lax';});
 await open(page,'/chat?room=main');
 const theme=await page.evaluate(nav=>document.querySelector(nav)?.closest('[data-theme]')?.getAttribute('data-theme'),nav);
 if(theme==='paper-mono'){
  const paper=await page.$eval(roomRow('main'),e=>{const s=getComputedStyle(e);return {shadow:s.boxShadow,background:s.backgroundColor};});
  assert.match(paper.shadow,/inset/,'accent bar in Paper Mono');assert.notEqual(paper.background,'rgba(0, 0, 0, 0)');assert.notEqual(paper.background,mark.background,'Paper Mono uses its own colour');
  await shot(page,'4-default-paper-mono');
 }else console.log('NOTE theme stayed',theme,'(Paper Mono highlight not checked here)');
 await page.evaluate(async()=>{await fetch('/api/chat/theme',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({theme:'dark'})});localStorage.setItem('longboard-public-chat-theme-v1','dark');document.cookie='longboard-chat-theme=dark; Path=/chat; Max-Age=600; SameSite=Lax';});

 // e. A list saved before this change is kept exactly: its folded groups folded, the rest open.
 await page.evaluate((key,value)=>localStorage.setItem(key,value),oldKey,JSON.stringify(['lb','pages']));
 await open(page,'/chat?room=main');
 for(const group of groups)assert.equal(await expanded(page,group),String(!['lb','pages','more'].includes(group)),`${group} as saved before the change`);
 assert.equal(await visibleCount(page,roomRow('main')),0,'LB stays folded, as that person left it, even with its room on screen');
 assert.equal(await page.$eval(fold('lb'),e=>e.getAttribute('data-fold-current')),'true','the folded heading is marked as holding the room on screen');
 assert(await visibleCount(page,roomRow('social'))>0,'Community stays open, as that person left it');
 // A choice made now is kept with the older ones, and wins over the default after a reload.
 await page.click(fold('community'));await waitExpanded(page,'community',false);
 await page.focus(fold('lb'));await page.keyboard.press('Enter');await waitExpanded(page,'lb',true);
 await open(page,'/chat?room=main');
 assert.equal(await expanded(page,'community'),'false');assert.equal(await expanded(page,'lb'),'true');assert.equal(await expanded(page,'pages'),'false');assert.equal(await expanded(page,'dms'),'true');
 const choices=JSON.parse(await stored(page,foldKey));assert(choices.closed.includes('community')&&choices.closed.includes('pages')&&choices.open.includes('lb')&&choices.open.includes('dms'),JSON.stringify(choices));
 // Back to no saved choices: folded by default again; a group folded by hand stays folded with its room on screen.
 await page.evaluate((...keys)=>keys.forEach(key=>localStorage.removeItem(key)),foldKey,oldKey);
 await open(page,'/chat?room=main');assert.equal(await expanded(page,'lb'),'true');assert.equal(await expanded(page,'community'),'false');
 await page.click(fold('lb'));await waitExpanded(page,'lb',false);
 await open(page,'/chat?room=main');assert.equal(await expanded(page,'lb'),'false','a group folded by hand stays folded after a reload');
 await page.click(fold('lb'));await waitExpanded(page,'lb',true);

 // b. Arrange sidebar: the row at the foot of the list opens the panel; the sections are listed in order.
 assert.equal(await page.$(`${nav} [data-sidebar-arrange]`),null,'no panel until asked for');
 await page.click(`${nav} [data-sidebar-arrange-open]`);await page.waitForSelector(`${nav} [data-sidebar-arrange]`,{visible:true});
 assert.equal(await page.evaluate(()=>document.activeElement?.id),'chat-sidebar-arrange-title','the panel takes the focus');
 const listed=await arrangeList(page);
 assert.deepEqual(listed,STANDARD.filter(name=>listed.includes(name)),'the panel lists the sections in the standard order');
 for(const name of standard)assert(listed.includes(name),`${name} can be moved: ${listed}`);
 // Alice has no pins and is no admin: Pinned and Go live draw nothing, so they are not listed.
 assert(!listed.includes('pinned')&&!listed.includes('golive'),'only sections on screen are listed: '+listed);
 assert.equal(await page.$eval(`${nav} [data-arrange-reset]`,e=>e.getAttribute('aria-disabled')),'true','nothing to put back yet');
 assert.equal(await page.$eval(moveButton(listed[0],'up'),e=>e.getAttribute('aria-disabled')),'true');
 assert.equal(await page.$eval(moveButton('dms','down'),e=>e.getAttribute('aria-disabled')),'true');
 await shot(page,'5-arrange-panel');
 // Mouse: Direct messages up one place (above More memberships).
 await page.click(moveButton('dms','up'));
 await page.waitForFunction(sel=>document.querySelector(sel)?.getAttribute('aria-disabled')==='true',{},moveButton('more','down'));
 assert.deepEqual((await arrangeList(page)).slice(-2),['dms','more']);
 assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-arrange-move')),'dms:up','the pressed button keeps the focus');
 // Keyboard: Enter on the same button until Direct messages is first.
 for(let i=0;i<listed.length&&(await arrangeList(page))[0]!=='dms';i++){await page.keyboard.press('Enter');await pause(120);}
 assert.equal((await arrangeList(page))[0],'dms','Direct messages moved to the top by keyboard');
 assert.equal(await page.$eval(moveButton('dms','up'),e=>e.getAttribute('aria-disabled')),'true');
 assert.equal(await page.evaluate(()=>document.activeElement?.getAttribute('data-arrange-move')),'dms:up','focus stays on the button at the end of the list');
 assert.match(await page.$eval(`${nav} [data-sidebar-arrange] [role="status"]`,e=>e.textContent),/Direct messages moved up\. Now 1 of \d+\./);
 const moved=await sectionsOf(page);
 assert.equal(moved[0],'dms','the list itself moved: '+moved);assert.deepEqual(moved.slice(1),standard.filter(name=>name!=='dms'),'every other section keeps its order');
 // Only sections moved: the rows inside a group are as they were.
 const lbRows=await page.$$eval(`${nav} > a[href^="/chat?room="]`,es=>es.filter(e=>e.checkVisibility()).map(e=>e.getAttribute('href')));
 assert(lbRows.indexOf('/chat?room=main')<lbRows.indexOf('/chat?room=lb-announcements'),'rows inside LB keep their order: '+lbRows);
 await shot(page,'6-reordered-dms-first');
 await page.click(`${nav} [data-arrange-done]`);await page.waitForFunction(nav=>!document.querySelector(`${nav} [data-sidebar-arrange]`),{},nav);
 assert.equal(await page.evaluate(()=>document.activeElement?.hasAttribute('data-sidebar-arrange-open')),true,'focus returns to the Arrange row');
 // It survives a reload, and is each person's own.
 await open(page,'/chat?room=main');
 assert.deepEqual(await sectionsOf(page),moved,'the order is kept after a reload');
 // The whole list is stored, so a section Alice cannot see (Go live) keeps its own place.
 const savedOrder=JSON.parse(await stored(page,orderKey));assert(savedOrder.indexOf('dms')<savedOrder.indexOf(moved[1]),'saved under Alice: '+savedOrder);
 // A section that was empty when the list was arranged takes its saved place once it has something: the first
 // pin brings Pinned in right after Direct messages (its standard neighbours follow), and it can be moved then.
 const pin=action=>page.evaluate(async action=>{const r=await fetch('/api/chat/pins',{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify({action,target:{kind:'room',room:'gainers'}})});window.dispatchEvent(new Event('chat-pins-changed'));return r.status;},action);
 assert.equal(await pin('pin'),200);await page.waitForSelector(fold('pinned'),{visible:true});
 // Pinned was never placed by Alice, so it shows in its standard place (first), and can be moved now.
 assert.deepEqual((await sectionsOf(page)).slice(0,3),['pinned','dms',moved[1]],'Pinned appears in its standard place');
 assert.equal(await expanded(page,'pinned'),'false','Pinned starts folded');
 await page.click(`${nav} [data-sidebar-arrange-open]`);await page.waitForSelector(`${nav} [data-sidebar-arrange]`,{visible:true});
 await page.waitForFunction(nav=>[...document.querySelectorAll(`${nav} [data-sidebar-arrange] li`)].some(e=>e.getAttribute('data-arrange-section')==='pinned'),{},nav);
 await page.click(moveButton('pinned','down'));await page.waitForFunction(sel=>document.querySelector(sel)?.getAttribute('aria-disabled')==='true',{},moveButton('dms','up'));
 assert.deepEqual((await sectionsOf(page)).slice(0,3),['dms','pinned',moved[1]]);
 await page.click(`${nav} [data-arrange-done]`);
 // Unpinned, the section is gone from the list and from the panel; pinned again, it is back where Alice put it.
 assert.equal(await pin('unpin'),200);await page.waitForFunction(sel=>!document.querySelector(sel),{},fold('pinned'));
 assert.deepEqual(await sectionsOf(page),moved);
 assert.equal(await pin('pin'),200);await page.waitForSelector(fold('pinned'),{visible:true});
 assert.deepEqual((await sectionsOf(page)).slice(0,3),['dms','pinned',moved[1]],'the saved place of an empty section is remembered');
 assert.equal(await pin('unpin'),200);await page.waitForFunction(sel=>!document.querySelector(sel),{},fold('pinned'));
 await bobPage.reload();await bobPage.waitForSelector(fold('lb'),{visible:true});await pause(600);
 const bobSections=await sectionsOf(bobPage);assert.equal(bobSections.at(-1),'dms',"Bob's list is untouched: "+bobSections);await bobContext.close();
 // The ••• menu opens the same panel; "Back to the standard order" restores the list.
 await (await page.waitForSelector('button[aria-label="Chat settings"]',{visible:true})).click();
 await (await page.waitForSelector('[data-menu-arrange-sidebar]',{visible:true})).click();
 await page.waitForSelector(`${nav} [data-sidebar-arrange]`,{visible:true});
 assert.equal(await page.$eval(`${nav} [data-arrange-reset]`,e=>e.getAttribute('aria-disabled')),null);
 // Asked for again from the menu while it is open: the focus goes to the panel now, and a later room switch
 // (which draws the list anew) does not pull the focus back to it.
 await page.focus(moveButton('dms','down'));
 await (await page.waitForSelector('button[aria-label="Chat settings"]',{visible:true})).click();
 await (await page.waitForSelector('[data-menu-arrange-sidebar]',{visible:true})).click();
 await page.waitForFunction(()=>document.activeElement?.id==='chat-sidebar-arrange-title');
 await page.$eval(roomRow('lb-announcements'),e=>e.click());
 await page.waitForFunction(sel=>[...document.querySelectorAll(sel)].some(e=>e.checkVisibility()&&e.getAttribute('aria-current')==='page'),{},roomRow('lb-announcements'));await pause(1800);
 assert.notEqual(await page.evaluate(()=>document.activeElement?.id),'chat-sidebar-arrange-title','a room switch does not move the focus to the panel');
 await page.waitForSelector(`${nav} [data-sidebar-arrange]`,{visible:true});
 await page.click(`${nav} [data-arrange-reset]`);
 await page.waitForFunction((nav)=>document.querySelector(`${nav} [data-arrange-reset]`)?.getAttribute('aria-disabled')==='true',{},nav);
 assert.deepEqual(await sectionsOf(page),standard,'back to the standard order');assert.equal(await stored(page,orderKey),null,'nothing stored for the standard order');
 await page.click(`${nav} [data-arrange-done]`);
 await open(page,'/chat?room=main');assert.deepEqual(await sectionsOf(page),standard,'still standard after a reload');

 // A phone: the same list and buttons, full-size targets, no sideways scroll.
 // open() waits for the Pages heading too: it arrives with the page list, after the rooms. Without that wait
 // the panel could be opened and a section moved while Pages was still missing, and Direct messages then
 // moved past a different neighbour than the one this step counts on.
 await page.setViewport(phone);await open(page,'/chat');
 const phoneStandard=await sectionsOf(page);assert.equal(phoneStandard.at(-1),'dms');
 await shot(page,'7-phone-default');
 await page.$eval(`${nav} [data-sidebar-arrange-open]`,e=>{e.scrollIntoView();e.click();});await page.waitForSelector(`${nav} [data-sidebar-arrange]`,{visible:true});
 assert(await page.$eval(moveButton('dms','up'),e=>e.getBoundingClientRect().height>=44&&e.getBoundingClientRect().width>=44),'full-size move buttons on a phone');
 const phoneListed=await arrangeList(page);assert(!phoneListed.includes('search'),"a phone's search sits at the top and is not a section");
 await page.tap(moveButton('dms','up'));await page.waitForFunction((nav,n)=>[...document.querySelectorAll(`${nav} [data-sidebar-arrange] li`)].map(e=>e.getAttribute('data-arrange-section')).indexOf('dms')===n,{},nav,phoneListed.length-2);
 const phoneMoved=await sectionsOf(page);assert.equal(phoneMoved.at(-2),'dms','Direct messages moved up on a phone: '+phoneMoved);
 assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no sideways scroll on a phone');
 await shot(page,'8-phone-arrange');
 await page.tap(`${nav} [data-arrange-reset]`);await page.waitForFunction(key=>localStorage.getItem(key)===null,{},orderKey);
 await page.tap(`${nav} [data-arrange-done]`);

 assert.deepEqual(errors,[]);await context.close();
 console.log('PASS sidebar arrange: standard order untouched, groups start folded with the current one open and its row marked (room, page, DM), unread shows on folded headings, earlier saved folds kept, sections move by mouse, keyboard and touch, order kept after reload and per person, standard order restores.');
}finally{await browser.close();}
