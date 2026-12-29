// #378 the Terminal theme, against the fixture on this test's own ports (localhost:3388, database
// 127.0.0.1:54388). Synthetic members, messages and gainers alerts only; Polygon is the Gainers Table's
// fake (chat-gainers-table-preload.mjs).
//  - the chat settings menu lists Terminal with the other themes; picking it switches the chat at once,
//    is remembered on this device (storage and cookie) and comes back from the server after a reload;
//  - everything is in the monospace stack (Rob's JetBrainsMono Nerd Font first, then the JetBrains Mono
//    web font, which this build serves); section headings are spaced capitals; corners are 2-3px;
//  - key text passes WCAG AA contrast on the panel;
//  - the room, the Gainers Table and the FAQ render in it on a computer and on a phone with no sideways
//    page scroll;
//  - the Dark theme is untouched (still the system font);
//  - DMs keep a dark background in Terminal, like a room (#407);
//  - the theme is saved to the member's account, and another browser signing in as them gets it (#407).
//  - #464 Paper Terminal: listed after Terminal; picking it switches the chat to Terminal's fonts and
//    shapes on light salmon paper (key text WCAG AA on it), saves it to the account, device and cookie,
//    and it survives a reload (the server draws it on the first paint); the Gainers Table and a phone
//    render in it with no sideways scroll.
//  - Paper Mono: listed after Paper Terminal; its font file is not downloaded in any other theme, and is once it is
//    picked; the chat is then in the Paper Mono family on light paper with dark ink (text at least 7:1,
//    labels, links and errors at least 4.5:1), saved to the account, device and cookie; the server draws
//    it on the first paint; the Gainers Table and a phone render in it with no sideways scroll.
//  - Clean: listed after Paper Mono; picking it downloads no font and switches the chat to a white panel on a pale
//    page in the device's own font (key text WCAG AA), with a 12px panel, the room you are in as a
//    filled blue row and the message box a pill with a blue edge and soft ring while typed in; saved
//    to the account, device and cookie; the server draws it on the first paint; the Gainers Table and
//    a phone render in it with no sideways scroll.
//  - Juniper and Linden: listed last, in that order. Juniper downloads no font (the app's own sans); a
//    white page, a 20px panel, the room you are in as a pale row with a dark outline, the message box
//    a rounded box with a dark edge while typed in, plain table headings. Linden downloads its font
//    once it is picked (and no other theme does); a white panel on a cool grey page, an 8px panel, the
//    room you are in as a white card with violet words, the message box with a violet edge and soft
//    ring, small capital table headings. Each: key text WCAG AA, saved to the account, device and
//    cookie, drawn by the server on the first paint, no sideways scroll on the table or a phone.
// CHAT_SHOT_DIR saves t378-before-desktop.png (Dark), t378-picker.png, t378-desktop.png,
// t378-desktop-gainers.png and t378-phone.png, and t464-picker.png, t464-desktop.png,
// t464-desktop-gainers.png and t464-phone.png (Paper Terminal), and paper-mono-picker.png,
// paper-mono-desktop.png, paper-mono-gainers.png and paper-mono-phone.png (Paper Mono), and
// clean-picker.png, clean-desktop.png, clean-gainers.png and clean-phone.png (Clean), and
// <theme>-picker.png, <theme>-desktop.png, <theme>-gainers.png, <theme>-phone.png and
// <theme>-phone-gainers.png for Juniper and Linden.
import assert from 'node:assert/strict';
import path from 'node:path';
import {mkdir} from 'node:fs/promises';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3388',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54388';
for(const url of [base,fixture])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const shots=process.env.CHAT_SHOT_DIR || process.env.SCREENS;
if(shots)await mkdir(shots,{recursive:true});
const shot=async(page,name)=>{if(!shots)return;await page.evaluate(()=>document.querySelectorAll('nextjs-portal').forEach(e=>e.remove()));await page.screenshot({path:path.join(shots,name)});};
const control=async(p,body={})=>{const r=await fetch(fixture+'/test/'+p,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
const sql=(text,args=[])=>control('sql',{sql:text,args});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const STACK=/^"JetBrainsMono Nerd Font", "JetBrainsMono NF", "JetBrains Mono"/;

// Three of today's gainers for the table (the fake snapshot knows AEHL, NEWT and FRSH).
// #525: up to ten minutes old and all today in New York, which run-browser-tests.mjs sees to by pinning this test to 9:00 AM there (clock in browser-manifest.mjs).
let source=Date.now()%1e9; // unique message ids, so the test can run twice against one fixture
const ago=s=>new Date(Date.now()-s*1000).toISOString();
for(const [sym,secondsAgo,vol] of [['AEHL',600,300000],['NEWT',300,450000],['FRSH',120,2000000]])
  await sql(`select public.ingest_chat_gainers_alert('-100',$1,$2::timestamptz,$3)`,[source++,ago(secondsAgo),`🚨 ${sym} (+44.0%)\nPrice: $2.50\nVolume: ${vol.toLocaleString('en-US')}\nMarket Cap: 12.5M`]);

const visible=sel=>[...document.querySelectorAll(sel)].find(e=>e.checkVisibility());
const theme=page=>page.$eval('main[data-theme]',m=>m.dataset.theme);
const overflow=page=>page.evaluate(()=>document.documentElement.scrollWidth-innerWidth);
// The family of each surface's text: the page, a message, the composer, a button, a sidebar heading.
const fonts=page=>page.evaluate(()=>{
  const at=sel=>{const e=[...document.querySelectorAll(sel)].find(x=>x.checkVisibility());return e?getComputedStyle(e).fontFamily:null;};
  return {page:at('main[data-theme]'),message:at('main[data-theme] article'),composer:at('textarea[aria-label^="Message "]'),button:at('header[data-dm] button'),heading:at('#chat-room-navigation [class*="navHeading"]')};
});
// WCAG contrast of a few text colours against the panel they sit on.
const contrast=page=>page.evaluate(()=>{
  const rgb=c=>c.match(/[\d.]+/g).slice(0,3).map(Number);
  const lum=c=>{const [r,g,b]=rgb(c).map(v=>{v/=255;return v<=0.03928?v/12.92:((v+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
  const ratio=(a,b)=>{const [x,y]=[lum(a),lum(b)].sort((p,q)=>q-p);return (x+0.05)/(y+0.05);};
  const panel=getComputedStyle(document.querySelector('main[data-theme]')).getPropertyValue('--chat-panel').trim();
  const probe=document.createElement('i');document.body.append(probe);
  const colour=v=>{probe.style.color=v;return getComputedStyle(probe).color;};
  const bg=colour(panel),out={};
  for(const name of ['--chat-text','--chat-muted','--chat-palm','--chat-error'])out[name]=ratio(colour(getComputedStyle(document.querySelector('main[data-theme]')).getPropertyValue(name).trim()),bg);
  probe.remove();return out;
});

const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox']});
const desktop={width:1280,height:860,isMobile:false,hasTouch:false},phone={width:390,height:844,isMobile:true,hasTouch:true};
const openPage=async(page,attr)=>{
  await page.waitForFunction(a=>{const e=[...document.querySelectorAll(`a[${a}]`)].find(x=>x.checkVisibility());return e&&Object.keys(e).some(k=>k.startsWith('__reactProps$'));},{timeout:60000},attr);
  await (await page.evaluateHandle(a=>[...document.querySelectorAll(`a[${a}]`)].find(x=>x.checkVisibility()),attr)).click();
};
try{
 // A computer, starting in Dark.
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(desktop);
  await context.setCookie({name:'longboard-chat-theme',value:'dark',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{if(!localStorage.getItem('longboard-public-chat-theme-v1'))localStorage.setItem('longboard-public-chat-theme-v1','dark');}catch{}});
  await signIn(page,base,'alice@example.test');
  assert.equal(await theme(page),'dark');
  const dark=await fonts(page);
  assert.doesNotMatch(dark.composer,/JetBrains/,'Dark keeps its own font');
  await sleep(800);await shot(page,'t378-before-desktop.png');

  // The theme picker (#420: the Look section of Profile settings, reached from the chat menu) lists
  // Terminal; picking it switches the chat at once.
  await page.waitForFunction(()=>{const b=document.querySelector('header[data-dm] button[aria-label^="Chat settings"]');return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000});
  await page.click('header[data-dm] button[aria-label^="Chat settings"]');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours'),{timeout:30000});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours').click());
  await page.waitForSelector('dialog[open] [role="group"][aria-label="Chat theme"] button',{visible:true,timeout:60000});
  const options=await page.$$eval('dialog[open] [role="group"][aria-label="Chat theme"] button',bs=>bs.map(b=>b.textContent.trim()));
  assert.deepEqual(options,['Dark','Light','Blade Runner','Terminal','Paper Terminal','Paper Mono','Clean','Juniper','Linden','Rowan','Alder'],'every member can pick Terminal');
  const savedToAccount=page.waitForResponse(r=>r.url().endsWith('/api/chat/theme')&&r.request().method()==='POST',{timeout:15000});
  await page.click('dialog[open] button[data-look="terminal"]');
  // #407: the choice is saved to the account (shortly after, without holding up the screen).
  assert.equal((await savedToAccount).status(),200);
  assert.deepEqual((await sql("select p.theme from public.chat_activity_preferences p join public.profiles u on u.id=p.account_id where u.email='alice@example.test'")),[{theme:'terminal'}]);
  await page.waitForFunction(()=>document.querySelector('main[data-theme]').dataset.theme==='terminal');
  assert.deepEqual(await page.$$eval('dialog[open] [data-look][aria-pressed="true"]',bs=>bs.map(b=>b.dataset.look)),['terminal']);
  // The dialog and its swatch buttons wear Terminal too (its font, its square corners).
  assert.match(await page.$eval('dialog[open] button[data-look="terminal"]',b=>getComputedStyle(b).fontFamily),STACK,'the picker follows Terminal');
  await sleep(500);await shot(page,'t378-picker.png');
  assert.equal(await page.evaluate(()=>localStorage.getItem('longboard-public-chat-theme-v1')),'terminal');
  assert.ok((await context.cookies(`${base}/chat`)).some(c=>c.name==='longboard-chat-theme'&&c.value==='terminal'),'cookie for the first paint');
  await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true});

  // Monospace everywhere, served as a web font when the Nerd Font isn't installed.
  const f=await fonts(page);
  for(const [where,family] of Object.entries(f))assert.match(family??'',STACK,`${where}: ${family}`);
  const faces=await page.evaluate(async()=>(await document.fonts.load('400 14px "JetBrains Mono"')).length);
  assert.ok(faces>0,'the JetBrains Mono web font loads');
  // Small spaced capitals for headings, square-ish corners on the panel and the composer.
  const look=await page.evaluate(()=>{const h=[...document.querySelectorAll('#chat-room-navigation [class*="navHeading"]')].find(e=>e.checkVisibility()),cs=h&&getComputedStyle(h);
   const r=s=>parseFloat(getComputedStyle(document.querySelector(s)).borderTopLeftRadius);
   return {transform:cs?.textTransform,spacing:parseFloat(cs?.letterSpacing),shell:r('main[data-theme] [class*="shell"]'),composer:r('textarea[aria-label^="Message "]')};});
  assert.equal(look.transform,'uppercase');assert.ok(look.spacing>0,'spaced');
  assert.ok(look.shell<=3&&look.composer<=3,`corners ${JSON.stringify(look)}`);
  const c=await contrast(page);
  for(const [name,ratio] of Object.entries(c))assert.ok(ratio>=4.5,`${name} ${ratio.toFixed(2)}:1 on the panel`);
  assert.ok((await overflow(page))<=0,'no sideways scroll');
  await sleep(600);await shot(page,'t378-desktop.png');
  // #407: DMs stay dark in Terminal, like the rooms (their message blocks take these colours).
  const dm=await page.evaluate(()=>{const m=getComputedStyle(document.querySelector('main[data-theme]')),probe=document.createElement('i');document.body.append(probe);
   const lum=v=>{probe.style.color=v;const [r,g,b]=getComputedStyle(probe).color.match(/[\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
   const out={received:lum(m.getPropertyValue('--chat-dm-received-bg').trim()),text:lum(m.getPropertyValue('--chat-dm-received-text').trim())};probe.remove();return out;});
  assert.ok(dm.received<0.05&&dm.text>0.6,`Terminal DMs: dark blocks, light text ${JSON.stringify(dm)}`);

  // The Gainers Table in Terminal.
  await openPage(page,'data-chat-gainers-table');
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:30000});
  assert.match(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).fontFamily),STACK);
  assert.equal(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).textTransform),'uppercase');
  assert.deepEqual(await page.$$eval('[data-gainers-row]',r=>r.map(x=>x.dataset.gainersRow)),['FRSH','NEWT','AEHL']);
  assert.ok((await overflow(page))<=0);
  await sleep(500);await shot(page,'t378-desktop-gainers.png');

  // The FAQ in Terminal.
  await openPage(page,'data-chat-faq');
  await page.waitForFunction(()=>[...document.querySelectorAll('[data-faq-page] h2')].some(e=>e.checkVisibility()),{timeout:30000});
  assert.match(await page.evaluate(()=>getComputedStyle([...document.querySelectorAll('[data-faq-page] h2')].find(e=>e.checkVisibility())).fontFamily),STACK);
  assert.ok((await overflow(page))<=0);

  // Remembered: the server renders Terminal on the next visit.
  // The session's cookies with the theme cookie the chat just wrote (the test's own starting one aside).
  const jar=(await context.cookies(`${base}/chat`)).filter(k=>k.name!=='longboard-chat-theme');
  const html=await (await fetch(`${base}/chat?room=main`,{headers:{cookie:[...jar.map(k=>`${k.name}=${k.value}`),'longboard-chat-theme=terminal'].join('; ')}})).text();
  assert.ok(/<main[^>]*data-theme="terminal"/.test(html),'the server draws Terminal on the first paint');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // #407: another browser (its own copy says Light) signs in as the same member and gets Terminal from the account.
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(desktop);
  await context.setCookie({name:'longboard-chat-theme',value:'light',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{if(!sessionStorage.getItem('t407'))localStorage.setItem('longboard-public-chat-theme-v1','light');sessionStorage.setItem('t407','1');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  await page.waitForFunction(()=>document.querySelector('main[data-theme]')?.dataset.theme==='terminal',{timeout:30000});
  await page.waitForFunction(()=>localStorage.getItem('longboard-public-chat-theme-v1')==='terminal');
  assert.ok((await context.cookies(`${base}/chat`)).some(c=>c.name==='longboard-chat-theme'&&c.value==='terminal'),'the device copy is refreshed for the next first paint');
  // Quad and Six follow the same account theme.
  await page.goto(`${base}/chat/quad`,{waitUntil:'domcontentloaded'});
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('body [data-theme]')];return e.length>1&&e.every(x=>x.dataset.theme==='terminal');},{timeout:90000});
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // A phone, already in Terminal.
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(phone);
  await context.setCookie({name:'longboard-chat-theme',value:'terminal',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{localStorage.setItem('longboard-public-chat-theme-v1','terminal');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  assert.equal(await theme(page),'terminal');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:30000});
  const f=await fonts(page);
  for(const where of ['page','message','composer'])assert.match(f[where]??'',STACK,`phone ${where}: ${f[where]}`);
  assert.ok((await overflow(page))<=0,'room: no sideways scroll on a phone');
  await sleep(600);await shot(page,'t378-phone.png');
  for(const id of ['gainers-table','faq']){
   await page.goto(`${base}/chat?page=${id}`,{waitUntil:'domcontentloaded'});
   await page.waitForSelector(id==='faq'?'[data-faq-page] h2':'[data-gainers-row]',{visible:true,timeout:60000});
   assert.equal(await theme(page),'terminal');
   assert.ok((await overflow(page))<=0,`${id}: no sideways scroll on a phone`);
  }
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // #464 Paper Terminal: a computer, starting in Terminal (the account's theme from above).
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(desktop);
  await context.setCookie({name:'longboard-chat-theme',value:'terminal',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{if(!sessionStorage.getItem('t464'))localStorage.setItem('longboard-public-chat-theme-v1','terminal');sessionStorage.setItem('t464','1');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  await page.waitForFunction(()=>document.querySelector('main[data-theme]')?.dataset.theme==='terminal',{timeout:30000});
  await page.waitForFunction(()=>{const b=document.querySelector('header[data-dm] button[aria-label^="Chat settings"]');return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000});
  await page.click('header[data-dm] button[aria-label^="Chat settings"]');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours'),{timeout:30000});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours').click());
  await page.waitForSelector('dialog[open] button[data-look="paper-terminal"]',{visible:true,timeout:60000});
  assert.equal(await page.$eval('dialog[open] button[data-look="paper-terminal"]',b=>b.textContent.trim()),'Paper Terminal');
  const savedToAccount=page.waitForResponse(r=>r.url().endsWith('/api/chat/theme')&&r.request().method()==='POST',{timeout:15000});
  await page.click('dialog[open] button[data-look="paper-terminal"]');
  await page.waitForFunction(()=>document.querySelector('main[data-theme]').dataset.theme==='paper-terminal');
  assert.equal((await savedToAccount).status(),200,'the account takes Paper Terminal (migration 20261116120000)');
  assert.deepEqual((await sql("select p.theme from public.chat_activity_preferences p join public.profiles u on u.id=p.account_id where u.email='alice@example.test'")),[{theme:'paper-terminal'}]);
  assert.deepEqual(await page.$$eval('dialog[open] [data-look][aria-pressed="true"]',bs=>bs.map(b=>b.dataset.look)),['paper-terminal']);
  assert.match(await page.$eval('dialog[open] button[data-look="paper-terminal"]',b=>getComputedStyle(b).fontFamily),STACK,'the picker follows Paper Terminal');
  await sleep(500);await shot(page,'t464-picker.png');
  assert.equal(await page.evaluate(()=>localStorage.getItem('longboard-public-chat-theme-v1')),'paper-terminal');
  assert.ok((await context.cookies(`${base}/chat`)).some(c=>c.name==='longboard-chat-theme'&&c.value==='paper-terminal'),'cookie for the first paint');
  await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true});
  // Terminal's fonts, headings and corners, on light paper with dark ink.
  const paperLook=async()=>{
   const f=await fonts(page);
   for(const [where,family] of Object.entries(f))assert.match(family??'',STACK,`Paper Terminal ${where}: ${family}`);
   const paper=await page.evaluate(()=>{const lum=c=>{const [r,g,b]=c.match(/[\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
    const shell=document.querySelector('main[data-theme] [class*="shell"]'),article=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());
    return {panel:lum(getComputedStyle(document.querySelector('main[data-theme]')).getPropertyValue('--chat-panel').trim().replace(/^#(..)(..)(..)$/,(m,r,g,b)=>`rgb(${parseInt(r,16)},${parseInt(g,16)},${parseInt(b,16)})`)),
     text:article?lum(getComputedStyle(article).color):null,shell:parseFloat(getComputedStyle(shell).borderTopLeftRadius)};});
   assert.ok(paper.panel>0.8,`light paper ${JSON.stringify(paper)}`);
   assert.ok(paper.text!==null&&paper.text<0.05,`dark ink ${JSON.stringify(paper)}`);
   assert.ok(paper.shell<=3,`square-ish corners ${JSON.stringify(paper)}`);
   const c=await contrast(page);
   for(const [name,ratio] of Object.entries(c))assert.ok(ratio>=4.5,`Paper Terminal ${name} ${ratio.toFixed(2)}:1 on the panel`);
   assert.ok((await overflow(page))<=0,'no sideways scroll');
  };
  await paperLook();
  await sleep(600);await shot(page,'t464-desktop.png');
  // It survives a reload: the server draws it on the first paint, and the page keeps it.
  // (Without the test's own starting cookie on "/", which a member's browser never has.)
  await context.deleteCookie(...(await context.cookies()).filter(c=>c.name==='longboard-chat-theme'&&c.path==='/'));
  assert.deepEqual((await context.cookies(`${base}/chat`)).filter(c=>c.name==='longboard-chat-theme').map(c=>c.value),['paper-terminal']);
  const firstPaint=page.waitForResponse(r=>new URL(r.url()).pathname==='/chat'&&r.request().resourceType()==='document',{timeout:60000});
  await page.reload({waitUntil:'domcontentloaded'});
  assert.match(await (await firstPaint).text(),/<main[^>]*data-theme="paper-terminal"/,'the server draws Paper Terminal on the first paint');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:60000});
  await sleep(1500);
  assert.equal(await theme(page),'paper-terminal','still Paper Terminal after the reload');
  await paperLook();
  // The Gainers Table in Paper Terminal.
  await openPage(page,'data-chat-gainers-table');
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:30000});
  assert.match(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).fontFamily),STACK);
  assert.equal(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).textTransform),'uppercase');
  assert.ok((await overflow(page))<=0);
  await sleep(500);await shot(page,'t464-desktop-gainers.png');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // #464 A phone, already in Paper Terminal.
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(phone);
  await context.setCookie({name:'longboard-chat-theme',value:'paper-terminal',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{localStorage.setItem('longboard-public-chat-theme-v1','paper-terminal');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  assert.equal(await theme(page),'paper-terminal');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:30000});
  const f=await fonts(page);
  for(const where of ['page','message','composer'])assert.match(f[where]??'',STACK,`phone ${where}: ${f[where]}`);
  assert.ok((await overflow(page))<=0,'room: no sideways scroll on a phone');
  await sleep(600);await shot(page,'t464-phone.png');
  await page.goto(`${base}/chat?page=gainers-table`,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:60000});
  assert.equal(await theme(page),'paper-terminal');
  assert.ok((await overflow(page))<=0,'gainers-table: no sideways scroll on a phone');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // Paper Mono: a computer, starting in Paper Terminal (the account's theme from above).
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  // Every font file the page downloads, by address.
  const fontFiles=[];page.on('response',r=>{if(r.request().resourceType()==='font')fontFiles.push(new URL(r.url()).pathname);});
  const paperFiles=()=>fontFiles.filter(f=>/PaperMono/i.test(f));
  const PAPER=/^"Paper Mono", ui-monospace/;
  await page.setViewport(desktop);
  await context.setCookie({name:'longboard-chat-theme',value:'paper-terminal',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{if(!sessionStorage.getItem('tpm'))localStorage.setItem('longboard-public-chat-theme-v1','paper-terminal');sessionStorage.setItem('tpm','1');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  await page.waitForFunction(()=>document.querySelector('main[data-theme]')?.dataset.theme==='paper-terminal',{timeout:30000});
  await page.waitForFunction(()=>{const b=document.querySelector('header[data-dm] button[aria-label^="Chat settings"]');return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000});
  await page.click('header[data-dm] button[aria-label^="Chat settings"]');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours'),{timeout:30000});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours').click());
  await page.waitForSelector('dialog[open] button[data-look="paper-mono"]',{visible:true,timeout:60000});
  assert.equal(await page.$eval('dialog[open] button[data-look="paper-mono"]',b=>b.textContent.trim()),'Paper Mono');
  // Not picked yet: the page has no rule for the font and has not downloaded the file, even with
  // the picker and its Paper Mono swatch on screen.
  await page.evaluate(()=>document.fonts.ready);await sleep(1000);
  assert.deepEqual(paperFiles(),[],'no Paper Mono file is downloaded in another theme');
  assert.equal(await page.evaluate(()=>[...document.fonts].filter(f=>/Paper Mono/.test(f.family)).length+document.querySelectorAll('style[data-chat-paper-font]').length),0,'the font is not even declared in another theme');
  assert.doesNotMatch(await page.$eval('textarea[aria-label^="Message "]',e=>getComputedStyle(e).fontFamily),/Paper Mono/);
  const savedToAccount=page.waitForResponse(r=>r.url().endsWith('/api/chat/theme')&&r.request().method()==='POST',{timeout:15000});
  await page.click('dialog[open] button[data-look="paper-mono"]');
  await page.waitForFunction(()=>document.querySelector('main[data-theme]').dataset.theme==='paper-mono');
  assert.equal((await savedToAccount).status(),200,'the account takes Paper Mono (migration 20270127120000)');
  assert.deepEqual((await sql("select p.theme from public.chat_activity_preferences p join public.profiles u on u.id=p.account_id where u.email='alice@example.test'")),[{theme:'paper-mono'}]);
  assert.deepEqual(await page.$$eval('dialog[open] [data-look][aria-pressed="true"]',bs=>bs.map(b=>b.dataset.look)),['paper-mono']);
  assert.match(await page.$eval('dialog[open] button[data-look="paper-mono"]',b=>getComputedStyle(b).fontFamily),PAPER,'the picker follows Paper Mono');
  // Picked: now the file is downloaded (once), and the text is drawn in it.
  await page.waitForFunction(()=>[...document.fonts].some(f=>/Paper Mono/.test(f.family)&&f.status==='loaded'),{timeout:30000});
  assert.deepEqual(paperFiles(),['/fonts/paper-mono/PaperMono-var.woff2'],'one Paper Mono file after picking it');
  assert.equal(await page.evaluate(()=>document.querySelectorAll('style[data-chat-paper-font]').length),1,'its rule is on the page once');
  assert.ok(await page.evaluate(()=>document.fonts.check('400 14px "Paper Mono"')),'Paper Mono is ready to draw');
  await sleep(500);await shot(page,'paper-mono-picker.png');
  assert.equal(await page.evaluate(()=>localStorage.getItem('longboard-public-chat-theme-v1')),'paper-mono');
  assert.ok((await context.cookies(`${base}/chat`)).some(c=>c.name==='longboard-chat-theme'&&c.value==='paper-mono'),'cookie for the first paint');
  await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true});
  const paperMonoLook=async()=>{
   const f=await fonts(page);
   for(const [where,family] of Object.entries(f))assert.match(family??'',PAPER,`Paper Mono ${where}: ${family}`);
   const paper=await page.evaluate(()=>{const lum=c=>{const [r,g,b]=c.match(/[\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
    const shell=document.querySelector('main[data-theme] [class*="shell"]'),article=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());
    return {panel:lum(getComputedStyle(document.querySelector('main[data-theme]')).getPropertyValue('--chat-panel').trim().replace(/^#(..)(..)(..)$/,(m,r,g,b)=>`rgb(${parseInt(r,16)},${parseInt(g,16)},${parseInt(b,16)})`)),
     text:article?lum(getComputedStyle(article).color):null,shell:parseFloat(getComputedStyle(shell).borderTopLeftRadius),shadow:getComputedStyle(shell).boxShadow};});
   assert.ok(paper.panel>0.8,`light paper ${JSON.stringify(paper)}`);
   assert.ok(paper.text!==null&&paper.text<0.05,`dark ink ${JSON.stringify(paper)}`);
   assert.ok(paper.shell<=3,`square-ish corners ${JSON.stringify(paper)}`);
   assert.equal(paper.shadow,'none','a ruled edge, no shadow');
   const c=await contrast(page);
   assert.ok(c['--chat-text']>=7,`Paper Mono text ${c['--chat-text'].toFixed(2)}:1 on the panel`);
   for(const [name,ratio] of Object.entries(c))assert.ok(ratio>=4.5,`Paper Mono ${name} ${ratio.toFixed(2)}:1 on the panel`);
   assert.ok((await overflow(page))<=0,'no sideways scroll');
  };
  await paperMonoLook();
  await sleep(600);await shot(page,'paper-mono-desktop.png');
  // It survives a reload: the server draws it on the first paint, and the page keeps it.
  await context.deleteCookie(...(await context.cookies()).filter(c=>c.name==='longboard-chat-theme'&&c.path==='/'));
  assert.deepEqual((await context.cookies(`${base}/chat`)).filter(c=>c.name==='longboard-chat-theme').map(c=>c.value),['paper-mono']);
  const firstPaint=page.waitForResponse(r=>new URL(r.url()).pathname==='/chat'&&r.request().resourceType()==='document',{timeout:60000});
  await page.reload({waitUntil:'domcontentloaded'});
  assert.match(await (await firstPaint).text(),/<main[^>]*data-theme="paper-mono"/,'the server draws Paper Mono on the first paint');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:60000});
  await sleep(1500);
  assert.equal(await theme(page),'paper-mono','still Paper Mono after the reload');
  await paperMonoLook();
  // The Gainers Table in Paper Mono: fixed-width figures, spaced capital headings.
  await openPage(page,'data-chat-gainers-table');
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:30000});
  assert.match(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).fontFamily),PAPER);
  assert.equal(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).textTransform),'uppercase');
  assert.ok((await overflow(page))<=0);
  await sleep(500);await shot(page,'paper-mono-gainers.png');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // Paper Mono on a phone, already picked.
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(phone);
  await context.setCookie({name:'longboard-chat-theme',value:'paper-mono',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{localStorage.setItem('longboard-public-chat-theme-v1','paper-mono');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  assert.equal(await theme(page),'paper-mono');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:30000});
  const f=await fonts(page);
  for(const where of ['page','message','composer'])assert.match(f[where]??'',/^"Paper Mono", ui-monospace/,`phone ${where}: ${f[where]}`);
  assert.ok((await overflow(page))<=0,'room: no sideways scroll on a phone');
  await sleep(600);await shot(page,'paper-mono-phone.png');
  await page.goto(`${base}/chat?page=gainers-table`,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:60000});
  assert.equal(await theme(page),'paper-mono');
  assert.ok((await overflow(page))<=0,'gainers-table: no sideways scroll on a phone');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // Clean: a light, rounded look in the device's own font. Picked in Profile settings, from Paper Mono
 // (what Alice's account holds by now).
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const fontFiles=[];page.on('response',r=>{if(r.request().resourceType()==='font')fontFiles.push(new URL(r.url()).pathname);});
  await page.setViewport(desktop);
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  await page.waitForFunction(()=>document.querySelector('main[data-theme]')?.dataset.theme==='paper-mono',{timeout:30000});
  await page.waitForFunction(()=>{const b=document.querySelector('header[data-dm] button[aria-label^="Chat settings"]');return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000});
  await page.click('header[data-dm] button[aria-label^="Chat settings"]');
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours'),{timeout:30000});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours').click());
  await page.waitForSelector('dialog[open] button[data-look="clean"]',{visible:true,timeout:60000});
  assert.equal(await page.$eval('dialog[open] button[data-look="clean"]',b=>b.textContent.trim()),'Clean');
  assert.deepEqual(await page.$$eval('dialog[open] [role="group"][aria-label="Chat theme"] button',bs=>bs.map(b=>b.dataset.look).slice(5)),['paper-mono','clean','juniper','linden','rowan','alder'],'Clean is listed after Paper Mono, before the two looks added later');
  await page.evaluate(()=>document.fonts.ready);
  const filesBefore=fontFiles.length;
  const savedToAccount=page.waitForResponse(r=>r.url().endsWith('/api/chat/theme')&&r.request().method()==='POST',{timeout:15000});
  await page.click('dialog[open] button[data-look="clean"]');
  await page.waitForFunction(()=>document.querySelector('main[data-theme]').dataset.theme==='clean');
  assert.equal((await savedToAccount).status(),200,'the account takes Clean (migration 20270209120000)');
  assert.deepEqual((await sql("select p.theme from public.chat_activity_preferences p join public.profiles u on u.id=p.account_id where u.email='alice@example.test'")),[{theme:'clean'}]);
  assert.deepEqual(await page.$$eval('dialog[open] [data-look][aria-pressed="true"]',bs=>bs.map(b=>b.dataset.look)),['clean']);
  await sleep(500);await shot(page,'clean-picker.png');
  assert.equal(await page.evaluate(()=>localStorage.getItem('longboard-public-chat-theme-v1')),'clean');
  assert.ok((await context.cookies(`${base}/chat`)).some(c=>c.name==='longboard-chat-theme'&&c.value==='clean'),'cookie for the first paint');
  await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true});
  await page.evaluate(()=>document.fonts.ready);await sleep(500);
  assert.equal(fontFiles.length,filesBefore,`Clean downloads no font (${fontFiles.slice(filesBefore)})`);
  const TINT='rgb(11, 99, 206)';
  const cleanLook=async()=>{
   const f=await fonts(page);
   for(const where of ['page','message','composer'])assert.match(f[where]??'',/"SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif$/,`Clean ${where}: ${f[where]}`);
   for(const [where,family] of Object.entries(f))assert.doesNotMatch(family??'',/mono|JetBrains/i,`Clean ${where} is not monospace: ${family}`);
   const clean=await page.evaluate(()=>{const lum=c=>{const [r,g,b]=c.match(/[\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
    const main=document.querySelector('main[data-theme]'),shell=main.querySelector('[class*="shell"]'),article=[...main.querySelectorAll('article')].find(x=>x.checkVisibility());
    const here=[...document.querySelectorAll('#chat-room-navigation a[aria-current="page"]')].find(x=>x.checkVisibility()),send=getComputedStyle(shell);
    return {page:lum(getComputedStyle(main).backgroundColor),panel:lum(send.backgroundColor),text:article?lum(getComputedStyle(article).color):null,shell:send.borderTopLeftRadius,
     here:here?{fill:getComputedStyle(here).backgroundColor,words:getComputedStyle(here).color,radius:getComputedStyle(here).borderTopLeftRadius}:null};});
   assert.ok(clean.panel>0.95&&clean.page>0.8&&clean.page<clean.panel,`a white panel on a pale page ${JSON.stringify(clean)}`);
   assert.ok(clean.text!==null&&clean.text<0.05,`dark ink ${JSON.stringify(clean)}`);
   assert.equal(clean.shell,'12px',`a 12px panel ${JSON.stringify(clean)}`);
   assert.deepEqual(clean.here,{fill:TINT,words:'rgb(255, 255, 255)',radius:'8px'},'the room you are in is a filled blue row with white words');
   const c=await contrast(page);
   for(const [name,ratio] of Object.entries(c))assert.ok(ratio>=4.5,`Clean ${name} ${ratio.toFixed(2)}:1 on the panel`);
   assert.ok((await overflow(page))<=0,'no sideways scroll');
  };
  await cleanLook();
  // The message box while it is typed in: the blue edge and the soft ring, on a fully rounded box.
  await page.click('textarea[aria-label^="Message "]');await page.keyboard.type('Looks clean');await sleep(300);
  const box=await page.$eval('textarea[aria-label^="Message "]',e=>{const c=getComputedStyle(e.parentElement);return {edge:c.borderTopColor,ring:c.boxShadow,radius:parseFloat(c.borderTopLeftRadius),height:e.parentElement.getBoundingClientRect().height};});
  assert.equal(box.edge,TINT,`the message box's blue edge ${JSON.stringify(box)}`);
  assert.match(box.ring,/rgba\(11, 99, 206, 0\.3\) 0px 0px 0px 3px/,`and its soft ring ${JSON.stringify(box)}`);
  assert.ok(box.radius>=box.height/2-1,`a pill ${JSON.stringify(box)}`);
  await sleep(300);await shot(page,'clean-desktop.png');
  // It survives a reload: the server draws it on the first paint, and the page keeps it.
  await context.deleteCookie(...(await context.cookies()).filter(c=>c.name==='longboard-chat-theme'&&c.path==='/'));
  assert.deepEqual((await context.cookies(`${base}/chat`)).filter(c=>c.name==='longboard-chat-theme').map(c=>c.value),['clean']);
  const firstPaint=page.waitForResponse(r=>new URL(r.url()).pathname==='/chat'&&r.request().resourceType()==='document',{timeout:60000});
  await page.reload({waitUntil:'domcontentloaded'});
  assert.match(await (await firstPaint).text(),/<main[^>]*data-theme="clean"/,'the server draws Clean on the first paint');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:60000});
  await sleep(1500);
  assert.equal(await theme(page),'clean','still Clean after the reload');
  await cleanLook();
  // The Gainers Table in Clean: its light look (gains in green, losses in red, on white).
  await openPage(page,'data-chat-gainers-table');
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:30000});
  assert.equal(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).textTransform),'none','plain headings, not the monospace themes\' capitals');
  assert.ok((await overflow(page))<=0);
  await sleep(500);await shot(page,'clean-gainers.png');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // Clean on a phone, already picked.
 {
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  await page.setViewport(phone);
  await context.setCookie({name:'longboard-chat-theme',value:'clean',domain:'localhost',path:'/'});
  await page.evaluateOnNewDocument(()=>{try{localStorage.setItem('longboard-public-chat-theme-v1','clean');}catch{}});
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  assert.equal(await theme(page),'clean');
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:30000});
  const f=await fonts(page);
  for(const where of ['page','message','composer'])assert.match(f[where]??'',/"SF Pro Text", "Segoe UI", Inter, system-ui, sans-serif$/,`phone ${where}: ${f[where]}`);
  assert.ok((await overflow(page))<=0,'room: no sideways scroll on a phone');
  await sleep(600);await shot(page,'clean-phone.png');
  await page.goto(`${base}/chat?page=gainers-table`,{waitUntil:'domcontentloaded'});
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:60000});
  assert.equal(await theme(page),'clean');
  assert.ok((await overflow(page))<=0,'gainers-table: no sideways scroll on a phone');
  assert.deepEqual(errors,[]);
  await context.close();
 }
 // Juniper and Linden: two more light looks, picked in Profile settings one after the other (Alice's
 // account holds Clean by now). Each brings its own font, and only once it is picked.
 for(const L of [
  {id:'juniper',label:'Juniper',from:'clean',font:'Juniper Figtree',file:'/fonts/figtree/Figtree-var-latin.woff2',rule:'data-chat-juniper-font',shell:'20px',heading:'none',
   here:{fill:'rgb(247, 247, 247)',words:'rgb(34, 34, 34)',mark:/^rgb\(34, 34, 34\) 0px 0px 0px 2px inset$/},
   box:{edge:'rgb(34, 34, 34)',ring:/^rgb\(34, 34, 34\) 0px 0px 0px 1px, rgba\(0, 0, 0, 0\.1\) 0px 4px 14px 0px$/,radius:999},
   page:l=>l.page>0.95&&l.panel>0.95,pageSays:'a white panel on a white page'},
  {id:'linden',label:'Linden',from:'juniper',font:'Linden Inter',file:'/fonts/inter/Inter-var-latin.woff2',rule:'data-chat-linden-font',shell:'8px',heading:'uppercase',
   here:{fill:'rgb(255, 255, 255)',words:'rgb(58, 73, 212)',mark:/rgba\(52, 62, 92, 0\.09\) 0px 0px 0px 1px/},
   box:{edge:'rgb(75, 95, 230)',ring:/^rgba\(75, 95, 230, 0\.22\) 0px 0px 0px 4px$/,radius:8},
   page:l=>l.panel>0.95&&l.page>0.85&&l.page<l.panel,pageSays:'a white panel on a cool grey page'},
  {id:'rowan',label:'Rowan',from:'linden',font:'Rowan Inter',file:'/fonts/inter/Inter-var-latin.woff2',rule:'data-chat-rowan-font',shell:'8px',heading:'none',
   here:{fill:'rgb(27, 28, 31)',words:'rgb(247, 248, 248)',mark:/rgb\(41, 42, 46\) 0px 0px 0px 1px inset/},
   box:{edge:'rgb(94, 106, 210)',ring:/^rgba\(94, 106, 210, 0\.22\) 0px 0px 0px 3px$/,radius:8},
   page:l=>l.page<0.02&&l.panel<0.02,pageSays:'a dark conversation on a dark page'},
  {id:'alder',label:'Alder',from:'rowan',font:'Alder Roboto',file:'/fonts/roboto/Roboto-var-latin.woff2',rule:'data-chat-alder-font',shell:'0px',heading:'none',
   here:{fill:'rgb(227, 242, 253)',words:'rgb(13, 71, 161)',mark:/^rgb\(21, 101, 192\) 3px 0px 0px 0px inset$/},
   box:{edge:'rgb(21, 101, 192)',ring:/^rgb\(21, 101, 192\) 0px 0px 0px 1px$/,radius:4},
   page:l=>l.page>0.9&&l.panel===l.page,pageSays:'a light grey page and shell behind white cards'},
 ]){
  const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
  page.on('pageerror',e=>errors.push(e.message));
  const fontFiles=[];page.on('response',r=>{if(r.request().resourceType()==='font')fontFiles.push(new URL(r.url()).pathname);});
  const ownFiles=()=>fontFiles.filter(f=>f===L.file);
  await page.setViewport(desktop);
  await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
  await page.waitForFunction(t=>document.querySelector('main[data-theme]')?.dataset.theme===t,{timeout:30000},L.from);
  // In Juniper the button moves from the room's header to the top bar once the bar has loaded: use that one.
  const settings=(L.from==='juniper'?'[data-juniper-bar]':'header[data-dm]')+' button[aria-label^="Chat settings"]';
  await page.waitForFunction(q=>{const b=document.querySelector(q);return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000},settings);
  await page.click(settings);
  await page.waitForFunction(()=>[...document.querySelectorAll('button')].some(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours'),{timeout:30000});
  await page.evaluate(()=>[...document.querySelectorAll('button')].find(b=>b.checkVisibility()&&b.textContent.trim()==='Themes and colours').click());
  const button=`dialog[open] button[data-look="${L.id}"]`;
  await page.waitForSelector(button,{visible:true,timeout:60000});
  assert.equal(await page.$eval(button,b=>b.textContent.trim()),L.label);
  assert.deepEqual(await page.$$eval('dialog[open] [role="group"][aria-label="Chat theme"] button',bs=>bs.map(b=>b.dataset.look).slice(-4)),['juniper','linden','rowan','alder'],'the four newest looks are listed last');
  // Eleven themes sit three to a row.
  const rows=await page.$$eval('dialog[open] [role="group"][aria-label="Chat theme"] button',bs=>{const tops=bs.map(b=>Math.round(b.getBoundingClientRect().top));return [...new Set(tops)].map(t=>tops.filter(x=>x===t).length);});
  assert.deepEqual(rows,[3,3,3,2],`the theme grid ${rows}`);
  await page.evaluate(()=>document.fonts.ready);await sleep(300);
  if(L.id==='rowan'){
   assert.equal(await page.$('style[data-chat-rowan-font]'),null);
   assert.equal(ownFiles().length,1,'Linden already uses the Inter file');
  }else assert.deepEqual(ownFiles(),[],`${L.from} does not download ${L.label}'s font`);
  const savedToAccount=page.waitForResponse(r=>r.url().endsWith('/api/chat/theme')&&r.request().method()==='POST',{timeout:15000});
  await page.click(button);
  await page.waitForFunction(t=>document.querySelector('main[data-theme]').dataset.theme===t,{},L.id);
  assert.equal((await savedToAccount).status(),200,`the account takes ${L.label} (migration 20270210120000)`);
  assert.deepEqual((await sql("select p.theme from public.chat_activity_preferences p join public.profiles u on u.id=p.account_id where u.email='alice@example.test'")),[{theme:L.id}]);
  assert.deepEqual(await page.$$eval('dialog[open] [data-look][aria-pressed="true"]',bs=>bs.map(b=>b.dataset.look)),[L.id]);
  await sleep(500);await shot(page,`${L.id}-picker.png`);
  assert.equal(await page.evaluate(()=>localStorage.getItem('longboard-public-chat-theme-v1')),L.id);
  assert.ok((await context.cookies(`${base}/chat`)).some(c=>c.name==='longboard-chat-theme'&&c.value===L.id),'cookie for the first paint');
  await page.keyboard.press('Escape');await page.waitForSelector('dialog[open]',{hidden:true});
  await page.waitForFunction(f=>[...document.fonts].some(x=>x.family.replaceAll('"','')===f&&x.status==='loaded'),{timeout:15000},L.font);
  await page.evaluate(()=>document.fonts.ready);await sleep(500);
  // Rowan and Linden share one Inter file: opening Rowan from Linden may ask for it once more (from the browser's own store).
  assert.ok(L.id==='rowan'?[1,2].includes(ownFiles().length):ownFiles().length===1,`${L.label}: its font file ${fontFiles}`);
  if(L.id==='juniper')assert.ok(!fontFiles.includes('/fonts/inter/Inter-var-latin.woff2'),`Juniper does not download Linden's font ${fontFiles}`);
  assert.equal(await page.evaluate(a=>document.querySelectorAll(`style[${a}]`).length,L.rule),1,`${L.label}: the font rule`);
  const look=async()=>{
   const f=await fonts(page);
   for(const where of ['page','message','composer']){
    assert.ok((f[where]??'').startsWith(`"${L.font}", `),`${L.label} ${where}: ${f[where]}`);
   }
   for(const [where,family] of Object.entries(f))assert.doesNotMatch(family??'',/mono|JetBrains/i,`${L.label} ${where} is not monospace: ${family}`);
   const l=await page.evaluate(()=>{const lum=c=>{const [r,g,b]=c.match(/[\d.]+/g).slice(0,3).map(Number).map(x=>{x/=255;return x<=0.03928?x/12.92:((x+0.055)/1.055)**2.4;});return 0.2126*r+0.7152*g+0.0722*b;};
    const main=document.querySelector('main[data-theme]'),shell=main.querySelector('[class*="shell"]'),article=[...main.querySelectorAll('article')].find(x=>x.checkVisibility());
    const here=[...document.querySelectorAll('#chat-room-navigation a[aria-current="page"]')].find(x=>x.checkVisibility()),card=getComputedStyle(shell);
    return {page:lum(getComputedStyle(main).backgroundColor),panel:lum(card.backgroundColor),text:article?lum(getComputedStyle(article).color):null,shell:card.borderTopLeftRadius,
     here:here?{fill:getComputedStyle(here).backgroundColor,words:getComputedStyle(here).color,mark:getComputedStyle(here).boxShadow}:null};});
   assert.ok(L.page(l),`${L.pageSays} ${JSON.stringify(l)}`);
   assert.ok(l.text!==null&&(L.id==='rowan'?l.text>0.5:l.text<0.05),`dark ink ${JSON.stringify(l)}`);
   assert.equal(l.shell,L.shell,`a ${L.shell} panel ${JSON.stringify(l)}`);
   assert.ok(l.here,'the room you are in is marked');
   assert.equal(l.here.fill,L.here.fill,`the room you are in: its fill ${JSON.stringify(l.here)}`);
   assert.equal(l.here.words,L.here.words,`its words ${JSON.stringify(l.here)}`);
   assert.match(l.here.mark,L.here.mark,`its mark ${JSON.stringify(l.here)}`);
   const c=await contrast(page);
   for(const [name,ratio] of Object.entries(c))assert.ok(ratio>=4.5,`${L.label} ${name} ${ratio.toFixed(2)}:1 on the panel`);
   assert.ok((await overflow(page))<=0,'no sideways scroll');
  };
  await look();
  if(L.id==='alder'){
   await page.waitForSelector('[data-juniper-bar="Single"]',{visible:true});
   assert.equal(await page.$eval('[data-juniper-bar]',e=>getComputedStyle(e).backgroundColor),'rgb(21, 101, 192)');
   assert.equal(await page.$eval('[data-juniper-logo] i',e=>e.textContent.trim()),'BA');
   assert.equal(await page.$eval('main[data-theme] [class*="chat"] > header[data-dm]',e=>getComputedStyle(e).backgroundColor),'rgb(255, 255, 255)');
   assert.ok(fontFiles.includes('/fonts/roboto/RobotoMono-var-latin.woff2'));
  }
  // The message box while it is typed in: the look's own edge and ring, on its own corners.
  await page.click('textarea[aria-label^="Message "]');await page.keyboard.type(`Looks like ${L.label}`);await sleep(300);
  const box=await page.$eval('textarea[aria-label^="Message "]',(e,theme)=>{const c=getComputedStyle(theme==="juniper"?e.parentElement.parentElement:e.parentElement);return {edge:c.borderTopColor,ring:c.boxShadow,radius:parseFloat(c.borderTopLeftRadius)};},L.id);
  assert.equal(box.edge,L.box.edge,`the message box's edge ${JSON.stringify(box)}`);
  assert.match(box.ring,L.box.ring,`and its ring ${JSON.stringify(box)}`);
  assert.equal(box.radius,L.box.radius,`and its corners ${JSON.stringify(box)}`);
  await sleep(300);await shot(page,`${L.id}-desktop.png`);
  // It survives a reload: the server draws it on the first paint, and the page keeps it.
  await context.deleteCookie(...(await context.cookies()).filter(c=>c.name==='longboard-chat-theme'&&c.path==='/'));
  assert.deepEqual((await context.cookies(`${base}/chat`)).filter(c=>c.name==='longboard-chat-theme').map(c=>c.value),[L.id]);
  const firstPaint=page.waitForResponse(r=>new URL(r.url()).pathname==='/chat'&&r.request().resourceType()==='document',{timeout:60000});
  await page.reload({waitUntil:'domcontentloaded'});
  assert.match(await (await firstPaint).text(),new RegExp(`<main[^>]*data-theme="${L.id}"`),`the server draws ${L.label} on the first paint`);
  await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:60000});
  await page.waitForFunction(f=>[...document.fonts].some(x=>x.family.replaceAll('"','')===f&&x.status==='loaded'),{timeout:15000},L.font);
  await sleep(1500);
  assert.equal(await theme(page),L.id,`still ${L.label} after the reload`);
  await look();
  // The Gainers Table: its light look, with this look's headings.
  if(['juniper','rowan'].includes(L.id))await page.waitForSelector('#chat-room-navigation:not([inert])',{visible:true});
  await openPage(page,'data-chat-gainers-table');
  await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:30000});
  assert.equal(await page.$eval('[data-gainers-table] thead th',th=>getComputedStyle(th).textTransform),L.heading,`${L.label}: table headings`);
  assert.ok((await overflow(page))<=0);
  await sleep(500);await shot(page,`${L.id}-gainers.png`);
  // A direct message: the face beside a name is small and square, in the looks that show one.
  if(L.id!=='linden'){
   const dm='#chat-room-navigation:not([inert]) [data-dm-list] button[data-active]';
   await page.waitForSelector(dm,{visible:true,timeout:30000});await page.$eval(dm,b=>b.click());
   await page.waitForSelector('article[data-message-id] [data-avatar]',{visible:true,timeout:30000});
   const faces=await page.$$eval('article[data-message-id]:not([data-continued]) [data-avatar]',es=>es.filter(e=>e.checkVisibility()).map(e=>[e.offsetWidth,e.offsetHeight]));
   assert.ok(faces.length&&faces.every(([w,h])=>w===h&&w>=20&&w<=46),`${L.label}: faces in a direct message ${JSON.stringify(faces)}`);
   await sleep(500);await shot(page,`${L.id}-dm.png`);
  }
  assert.deepEqual(errors,[]);
  await context.close();
  // On a phone, already picked.
  {
   const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
   page.on('pageerror',e=>errors.push(e.message));
   await page.setViewport(phone);
   await context.setCookie({name:'longboard-chat-theme',value:L.id,domain:'localhost',path:'/'});
   await page.evaluateOnNewDocument(t=>{try{localStorage.setItem('longboard-public-chat-theme-v1',t);}catch{}},L.id);
   await signIn(page,base,'alice@example.test',{next:'/chat?room=main'});
   assert.equal(await theme(page),L.id);
   await page.waitForFunction(()=>{const e=[...document.querySelectorAll('main[data-theme] article')].find(x=>x.checkVisibility());return !!e;},{timeout:30000});
   const f=await fonts(page);
   for(const [where,family] of Object.entries(f))assert.doesNotMatch(family??'',/mono|JetBrains/i,`phone ${where} is not monospace: ${family}`);
   assert.ok((await overflow(page))<=0,'room: no sideways scroll on a phone');
   if(L.id==='alder'){
    await page.waitForSelector('header[data-phone="true"]',{timeout:30000});
    assert.equal(await page.$eval('header[data-phone="true"]',e=>getComputedStyle(e).backgroundColor),'rgb(21, 101, 192)');
    assert.equal(await page.$eval('textarea[aria-label^="Message "]',e=>getComputedStyle(e.parentElement).borderRadius),'28px');
   }
   await sleep(600);await shot(page,`${L.id}-phone.png`);
   await page.goto(`${base}/chat?page=gainers-table`,{waitUntil:'domcontentloaded'});
   await page.waitForSelector('[data-gainers-row]',{visible:true,timeout:60000});
   assert.equal(await theme(page),L.id);
   assert.ok((await overflow(page))<=0,'gainers-table: no sideways scroll on a phone');
   await sleep(600);await shot(page,`${L.id}-phone-gainers.png`);
   assert.deepEqual(errors,[]);
   await context.close();
  }
 }
 console.log('chat-terminal-theme: ok');
}finally{await browser.close();}
