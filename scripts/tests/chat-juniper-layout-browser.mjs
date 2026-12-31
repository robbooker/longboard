import { layoutFixture } from './chat-layout-fixture.mjs';
import assert from 'node:assert/strict';
import { join } from 'node:path';
const shots=process.env.CHAT_SHOT_DIR;
await layoutFixture(async ({open, base, visible, errors, rooms, pause, setLive}) => {
 const shot=async(p,name)=>{
 await pause(350);
 assert.equal(await p.evaluate(()=>document.documentElement.scrollWidth<=innerWidth),true,'no page overflow');
 if(shots)await p.screenshot({path:join(shots,'juniper-'+name+'.png')});
 };
 const fontReady=p=>p.waitForFunction(()=>[...document.fonts].some(f=>f.family.includes('Juniper Figtree')&&f.status==='loaded'));
 const start='/chat?room=main',box='textarea[aria-label^="Message "]';
 const once=async page=>{
 const n=await page.evaluate(()=>document.body.innerText.match(/\bon air\b/gi)?.length??0);
 assert.equal(n,1,'one visible On air');
 };
 const centered=async page=>{
 const offset=await page.$eval('[data-juniper-bar] form[role="search"]',el=>{
 const r=el.getBoundingClientRect();return Math.abs(r.x+r.width/2-innerWidth/2);
 });
 assert.ok(offset<=2,'search center offset '+offset);
 };
 const ring=async(page,selector)=>{
 await page.focus(selector);
 const info=await page.$eval(selector,e=>{
 const field=e.parentElement,bar=field.parentElement;
 const inner=[e,field].every(el=>getComputedStyle(el).outlineStyle==='none'&&getComputedStyle(el).boxShadow==='none');
 const outer=getComputedStyle(bar);
 return {inner,border:getComputedStyle(field).borderTopColor,shadow:outer.boxShadow,outline:outer.outlineStyle};
 });
 assert.equal(info.inner,true);
 assert.equal(info.border,'rgba(0, 0, 0, 0)');
 assert.equal(info.outline,'none');
 assert.match(info.shadow,/0px 0px 0px 1px/);
 };
 const flatDm=async page=>{
 const row='article[data-message-id]:has([data-avatar])';
 await visible(page,row);
 assert.ok(await page.$eval(row,el=>getComputedStyle(el).borderTopWidth==='0px'&&getComputedStyle(el).backgroundColor==='rgba(0, 0, 0, 0)'));
 };
 const nav='nav#chat-room-navigation';
 const expand=page=>page.$$eval(nav+' [data-sidebar-fold][aria-expanded="false"]',buttons=>buttons.forEach(b=>b.click()));
 const liveRow=nav+' a[href="/chat?room=shortscout"][data-live]';
 const checkRail=async(page,expected)=>{
 await page.waitForFunction(show=>!!document.querySelector('[data-juniper-rail]')===show,{},expected);
 if(!expected)return;
 assert.ok(await page.$eval('[role="log"][data-photo-set="room"]',e=>e.getBoundingClientRect().width>=640),'room log has 640px');
 assert.ok(await page.evaluate(()=>document.querySelector('[data-news-conversation]').getBoundingClientRect().right<=document.querySelector('[data-juniper-rail]').getBoundingClientRect().left),'the rail never covers the messages');
 };
 // The chat ends at the window's own gutter when there is no rail: no empty gap where one would be.
 const noGap=page=>page.evaluate(()=>innerWidth-document.querySelector('[data-news-conversation]').getBoundingClientRect().right<=47);
 for(const width of [1100,1280,1419,1420,1440,1920]){
 const page=await open(width);
 await page.evaluateOnNewDocument(()=>{
 const observer=new MutationObserver(()=>{
 const main=document.querySelector('main[data-theme="juniper"]');
 if(!main)return;
 observer.disconnect();
 const list=main.querySelector('nav#chat-room-navigation'),chat=main.querySelector('[data-news-conversation]');
 const r=list?.getBoundingClientRect(),c=chat?.getBoundingClientRect();
 window.firstChatWidth=c?.width;
 window.firstNav=!!r&&!list.inert&&r.left===0&&r.width===240&&r.height>0&&r.top===88&&c?.top===r.top&&c.left>=r.right;
 });
 observer.observe(document,{subtree:true,childList:true,attributes:true});
 });
 await page.goto(base+start);
 await visible(page,'[data-juniper-bar]');
 await visible(page,box);
 assert.equal(await page.evaluate(()=>window.firstNav),true,'first layout at '+width);
 assert.equal(await page.$('[data-juniper-strip]'),null);
 await visible(page,nav+':not([inert])');
 await checkRail(page,width>=1420);
 assert.ok(await page.$eval('[data-news-conversation]',e=>e.getBoundingClientRect().width===window.firstChatWidth),'steady chat width at '+width);
 const fold=nav+' [data-sidebar-fold="lb"]';
 await visible(page,fold);
 await page.click(fold);
 await page.waitForSelector(fold+'[aria-expanded="false"]');
 await page.keyboard.press('Enter');
 await page.waitForSelector(fold+'[aria-expanded="true"]');
 await page.keyboard.press('Escape');
 await visible(page,nav+':not([inert]) a[href="/chat?room=main"]');
 if(width===1440){
 await page.focus('[data-chat-column-handle="left"]');
 await page.keyboard.press('ArrowRight');
 await page.keyboard.press('ArrowRight');
 await checkRail(page,false);
 await page.keyboard.press('ArrowLeft');
 await page.keyboard.press('ArrowLeft');
 await checkRail(page,true);
 }
 await page.close();
 }
 // A navbar the member has resized: the rail and the room left for it agree, on opening and after changing rooms.
 for(const [left,width,rail] of [[300,1440,false],[300,1600,true],[200,1400,true]]){
 const page=await open(width);
 await page.evaluateOnNewDocument(w=>{localStorage.setItem('chat-column-widths-v1',JSON.stringify({left:w}));new MutationObserver((_,o)=>{if(!document.documentElement)return;o.disconnect();document.documentElement.style.setProperty('--chat-left-width',w+'px');}).observe(document,{childList:true});},left);
 await page.goto(base+start);
 for(const room of [null,'lb-review','main']){
 if(room){await page.click(nav+' a[href="/chat?room='+room+'"]');await visible(page,nav+' a[href="/chat?room='+room+'"][aria-current="page"]');}
 await visible(page,'[data-news-conversation]');
 await pause(400);
 assert.equal(Math.round(await page.$eval(nav,e=>e.getBoundingClientRect().width)),left);
 await checkRail(page,rail);
 if(!rail)assert.ok(await noGap(page),'no gap beside the chat with a '+left+'px navbar');
 }
 await page.evaluate(()=>localStorage.removeItem('chat-column-widths-v1'));
 await page.close();
 }
 const compact=await open(1099);
 await compact.goto(base+start);
 await visible(compact,'button[aria-label="Open room navigation"]');
 assert.equal(await compact.$('[data-juniper-strip],[data-juniper-bar],[data-juniper-rail]'),null);
 await compact.waitForSelector(nav+'[inert]');
 await compact.waitForSelector(nav,{hidden:true});
 await compact.click('button[aria-label="Open room navigation"]');
 await visible(compact,nav+':not([inert])');
 await compact.keyboard.press('Escape');
 await compact.waitForSelector(nav,{hidden:true});
 await compact.close();
 const p=await open(1440);
 await p.goto(base+start);
 await visible(p,'[data-juniper-logo]');
 assert.equal(await p.$eval('[data-juniper-logo]',e=>e.textContent),'Booker App');
 await visible(p,nav+':not([inert])');
 await fontReady(p);
 await p.waitForFunction(()=>document.querySelector('[data-juniper-gainers]')?.textContent.includes('ABCD'));
 await pause(900);
 assert.equal(await p.$('[data-juniper-watch]'),null);
 setLive('main');
 await p.evaluate(()=>window.dispatchEvent(new CustomEvent('chat-stage-event',{detail:{room:'main'}})));
 await visible(p,'[data-juniper-watch]');
 await once(p);
 await p.waitForSelector('header [data-stage-watch-live]',{hidden:true});
 await p.setViewport({width:1200,height:700});
 await visible(p,'header [data-stage-watch-live]');
 await once(p);
 setLive('shortscout');
 await p.setViewport({width:1600,height:1000});
 await p.goto(base+start);
 await visible(p,'[data-juniper-watch]');
 await checkRail(p,true);
 await visible(p,'[aria-label="Room info"] [data-avatar]');
 assert.equal(await p.$(nav+' a[href^="/chat/studio"]'),null);
 await visible(p,box);
 await expand(p);
 await visible(p,nav+' a[href="/chat?room=lb-review"][data-unread]');
 await p.waitForFunction(()=>document.querySelector('nav#chat-room-navigation [data-dm-list] [aria-label="2 unread messages or requests"]')?.textContent==='2');
 await visible(p,liveRow);
 assert.match(await p.$eval(liveRow,e=>e.innerText),/On air/);
 await once(p);
 await shot(p,'1600');
 await centered(p);
 const gains=await p.$$eval('[data-juniper-gainers] [data-change]',els=>els.map(e=>parseFloat(e.textContent)));
 assert.equal(gains.length,5);
 assert.deepEqual(gains,[...gains].sort((a,b)=>b-a),'the biggest gain comes first');
 assert.equal(await p.evaluate(()=>{
 const r=document.querySelector('[data-juniper-rail] section').getBoundingClientRect();
 return !!document.elementFromPoint(r.x+r.width/2,r.y+60)?.closest('[data-juniper-watch]');
 }),true,'the whole live card opens the broadcast');
 const distance=await p.$eval('article[id^="chat-message-"]:not([data-continued],[data-bot])',row=>{
 const top=name=>row.querySelector('[class*="'+name+'"]').getBoundingClientRect().top;
 return top('bodyBlock')-top('messageIdentity');
 });
 assert.ok(distance>=19&&distance<=30,'name to body distance '+distance);
 await p.setViewport({width:1440,height:1000});
 await ring(p,box);
 await p.type(box,'keep this draft');
 await shot(p,'1440');
 await once(p);
 await centered(p);
 const change=async look=>{
 await p.click('[data-juniper-bar] [aria-label="Chat settings"],header [aria-label="Chat settings"]');
 await visible(p,'#chat-settings-panel');
 await p.evaluate(()=>[...document.querySelectorAll('#chat-settings-panel button')].find(b=>b.textContent.trim()==='Themes and colours').click());
 const tag='dialog[open] [data-look="'+look+'"]';
 await visible(p,tag);
 await p.$eval(tag,e=>e.click());
 await visible(p,'main[data-theme="'+look+'"]');
 await p.keyboard.press('Escape');
 await p.waitForSelector('dialog[open]',{hidden:true});
 assert.equal(await p.$eval(box,e=>e.value),'keep this draft');
 };
 await change('clean');
 assert.equal(await p.$('[data-juniper-strip]'),null);
 await change('juniper');
 await visible(p,'[data-juniper-bar]');
 // Which rooms are live is asked again a moment after the look is drawn, as when the page opens.
 await visible(p,liveRow);
 assert.match(await p.$eval(liveRow,e=>e.innerText),/On air/);
 await p.setViewport({width:1200,height:700});
 await p.waitForSelector('[data-juniper-rail]',{hidden:true});
 await shot(p,'1200');
 await once(p);
 await visible(p,'#chat-room-navigation:not([inert])');
 await expand(p);
 await p.waitForFunction(rooms=>rooms.every(room=>document.querySelector('#chat-room-navigation a[href="/chat?room='+room+'"]')),{},rooms);
 await shot(p,'navbar');
 await p.keyboard.press('Escape');
 const dest='social';
 await p.evaluate(()=>{window.beforeRoomChange=true;});
 await p.click(nav+' a[href="/chat?room='+dest+'"]');
 await p.waitForFunction(dest=>[...document.querySelectorAll('main')].some(m=>m.dataset.room===dest&&m.checkVisibility()),{},dest);
 assert.ok(await p.evaluate(()=>window.beforeRoomChange),'room switched without reloading');
 const bar='main[data-room="'+dest+'"] [data-juniper-bar]';
 await visible(p,bar+' input');
 await p.type(bar+' input','earnings');
 await p.keyboard.press('Enter');
 await p.waitForFunction(()=>[...document.querySelectorAll('section[aria-label="Search chat"] input')].some(e=>e.checkVisibility()&&e.value==='earnings'));
 await visible(p,'main[data-room="'+dest+'"] '+nav+':not([inert])');
 await p.setViewport({width:1920,height:1080});
 await Promise.all([p.waitForNavigation(),p.click(bar+' a[href="/chat/six"]')]);
 await visible(p,'[data-juniper-bar="Six"] a[href="/chat/six"][aria-current]');
 await p.waitForFunction(()=>document.querySelectorAll('section[data-card]').length===6);
 assert.equal(await p.$('[data-juniper-strip]'),null);
 await visible(p,'section[data-card="2"] textarea');
 await visible(p,'section[data-card="2"] article[id^="chat-message-"]');
 await visible(p,'[data-stage-watch-live="shortscout"]');
 await flatDm(p);
 await ring(p,'section[data-card="2"] textarea');
 await shot(p,'six');
 await once(p);
 await centered(p);
 await p.close();
 for(const view of ['Dual','Quad']){
 const cards=await open(1920);
 await cards.evaluateOnNewDocument(()=>localStorage.setItem('rb-chat-dual-v1:test-account',JSON.stringify(['room:main','room:shortscout'])));
 await cards.goto(base+'/chat/'+view.toLowerCase());
 await visible(cards,'[data-juniper-bar="'+view+'"] [aria-current]');
 await visible(cards,'[data-stage-watch-live="shortscout"]');
 await visible(cards,'article[id^="chat-message-"]');
 await ring(cards,box);
 await shot(cards,view.toLowerCase());
 await once(cards);
 await cards.close();
 }
 const dm=await open(1440);
 await dm.goto(base+start);
 await visible(dm,'[data-juniper-watch]');
 const heading=nav+' [data-sidebar-fold="dms"]';
 await visible(dm,heading);
 if(await dm.$(heading+'[aria-expanded="true"]'))await dm.click(heading);
 await dm.waitForSelector(heading+'[aria-expanded="false"]');
 await dm.click(heading);
 await dm.waitForSelector(heading+'[aria-expanded="true"]');
 await dm.click(heading);
 await dm.waitForSelector(heading+'[aria-expanded="false"]');
 await dm.evaluate(()=>window.dispatchEvent(new Event('chat-show-dms')));
 await dm.waitForFunction(()=>document.activeElement?.matches('[data-sidebar-fold="dms"][aria-expanded="true"]'));
 assert.equal(await dm.$('[data-nav-open="true"]'),null);
 const firstDm='#chat-room-navigation:not([inert]) [data-dm-list] button[data-active]';
 await visible(dm,firstDm);
 await dm.click(firstDm);
 await flatDm(dm);
 await checkRail(dm,false);
 await visible(dm,nav+':not([inert])');
 await shot(dm,'dm');
 await dm.close();
 const phone=await open(390);
 await phone.goto(base+start);
 await visible(phone,'[data-juniper-watch]');
 assert.equal(await phone.$('[data-juniper-strip],[data-juniper-rail],[data-juniper-bar]'),null);
 await shot(phone,'390');
 await once(phone);
 await phone.click('button[aria-label="Back to all chats"]');
 await visible(phone,'[data-nav-open="true"] [data-juniper-logo]');
 await shot(phone,'phone-room-list');
 await phone.close();
 for(const name of ['27-rooms','largest-1440']){
 const wide=await open(1440);
 if(name==='largest-1440')await wide.evaluateOnNewDocument(()=>localStorage.setItem('longboard-chat-text-size-v1','xxl'));
 await wide.goto(base+start+(name==='27-rooms'?'&many=1':''));
 await visible(wide,nav+':not([inert])');
 await expand(wide);
 await visible(wide,box);
 if(name==='largest-1440')await visible(wide,'body[data-chat-text-size="xxl"]');
 else {
 await visible(wide,nav+' a[data-juniper-studio][href="/chat/studio?room=main"]');
 await wide.waitForFunction(()=>new Set([...document.querySelectorAll('nav#chat-room-navigation > a[href^="/chat?room="]:not([href*="stage="])')].map(a=>a.href)).size===27);
 }
 await visible(wide,'[data-juniper-watch]');
 await checkRail(wide,true);
 await shot(wide,name);
 await once(wide);
 await wide.close();
 }
 const other=await open(1440,'linden'),requests=[];
 other.on('request',req=>{
 const u=new URL(req.url());
 if(u.pathname==='/api/chat/gainers/table'||(u.pathname==='/api/chat/stage/status'&&u.searchParams.has('rooms'))) requests.push(u.pathname);
 });
 await other.evaluateOnNewDocument(()=>localStorage.removeItem('longboard-chat-text-size-v1'));
 await other.goto(base+start);
 await visible(other,'main[data-theme="linden"] '+box);
 await pause(1300);
 assert.equal(await other.$('[data-juniper-bar],[data-juniper-strip],[data-juniper-rail],[data-juniper-logo],[data-juniper-watch]'),null);
 assert.deepEqual(requests,[]);
 assert.deepEqual(errors,[]);
 console.log('Juniper rooms, DMs, phone, multi-view and isolation checks passed.');
});
