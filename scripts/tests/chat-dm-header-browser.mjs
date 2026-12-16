import puppeteer from 'puppeteer';
import { signIn } from './browser-login.mjs';
import assert from 'node:assert/strict';
const base='http://localhost:3272',nav='nav[aria-label="Chat rooms"]',pane='section[aria-label="Private conversation"]';
const browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',args:['--no-sandbox']});
const clickText=async(p,text)=>{for(const b of await p.$$('button'))if(await b.evaluate((e,t)=>e.textContent.trim()===t,text)){await b.click();return;}throw Error(text);};
// The DM header's back arrow closes the DM; below 1100px it opens the room navigation, where LB is picked.
async function backToRoom(p){const back='header[data-dm="true"] button[aria-label="Back to all chats"]';assert.equal(await p.$eval(back,e=>e.textContent.includes('LB')),false,'the back arrow has no room name');await p.click(back);if(await p.evaluate(()=>matchMedia('(max-width: 1099px)').matches)){const main='nav[aria-label="Chat rooms"] a[href="/chat?room=main"],nav[aria-label="Chat rooms"] a[href="/chat?room=main&popout=1"]';await p.waitForFunction(()=>{const n=document.querySelector('#chat-room-navigation');return n&&n.getBoundingClientRect().width>0&&n.contains(document.activeElement);});await p.waitForSelector(main,{visible:true});await p.click(main);}await p.waitForSelector('textarea[aria-label="Message LB"]',{visible:true});}
async function select(p){if(await p.$eval(nav,e=>getComputedStyle(e).display==='none'))await p.click('button[aria-label="Open room navigation"]');await p.waitForSelector(`${nav} button[data-active]`,{visible:true});for(const b of await p.$$(`${nav} button[data-active]`))if(await b.evaluate(e=>e.textContent.includes('Bob'))){await b.click();break;}await p.waitForSelector('header[data-dm="true"]');}
try{for(const [width,popout] of [[1440,false],[390,false],[320,true]]){
 console.log('Testing viewport',width);const context=await browser.createBrowserContext(),p=await context.newPage();await p.setViewport({width,height:900});
 await signIn(p,base,'alice@example.test',{composer:'textarea[aria-label="Message LB"]'});await p.waitForNetworkIdle({idleTime:500,timeout:15000}).catch(()=>{});if(popout){await p.goto(base+'/chat?room=main&popout=1');await p.waitForSelector('textarea[aria-label="Message LB"]');await p.waitForNetworkIdle({idleTime:500,timeout:15000}).catch(()=>{});}
 await p.type('textarea[aria-label="Message LB"]','Room draft stays');console.log('select',width);await select(p);console.log('selected',width);
 if(await p.$$eval('button',els=>els.some(e=>e.textContent==='Accept request')))await clickText(p,'Accept request');
 await p.waitForSelector('#dm-body');
 assert.equal(await p.$(`${pane} header`),null);assert.equal(await p.$(`${pane} select[aria-label="Conversation DM sound"]`),null);
 assert.equal(await p.$eval('header[data-dm="true"]',e=>e.textContent.includes('Private conversation')),false);
 const geometry=await p.$eval('header[data-dm="true"]',h=>{const r=h.getBoundingClientRect(),items=[h.querySelector('h1'),h.querySelector('button[aria-label^="Back to"]'),h.querySelector('button[aria-label="Search chat"]'),h.querySelector('button[aria-label^="Chat notifications"]'),h.querySelector('button[aria-label="Chat settings"]')].map(e=>e.getBoundingClientRect());return {height:r.height,contained:items.every(x=>x.top>=r.top&&x.bottom<=r.bottom&&x.right<=r.right),overflow:document.documentElement.scrollWidth>innerWidth};});assert.ok(geometry.height<=76&&geometry.contained&&!geometry.overflow,JSON.stringify(geometry));
 await p.screenshot({path:`/tmp/dm-header-${width}.png`});
 console.log('settings',width);await p.click('button[aria-label="Chat settings"]');await clickText(p,'DM settings');await p.waitForSelector('[data-dm-settings][open] select',{visible:true});await p.select('select[aria-label="Conversation DM sound"]','pulse');assert.equal(await p.$eval('select[aria-label="Conversation DM sound"]',e=>e.value),'pulse');
 const global='[role=dialog][aria-label="Conversation info"] [data-dm-global]';await p.click(global+' input[type=checkbox]');await clickText(p,'Test conversation sound');
 await p.screenshot({path:`/tmp/dm-header-settings-${width}.png`});
 /* SIDEBAR-REST: DM settings are the conversation's info sheet now, on every width. */await p.click('button[aria-label="Close conversation info"]');await p.waitForFunction(()=>!document.querySelector('[role=dialog][aria-label="Conversation info"]'));
 await p.click('button[aria-label^="Chat notifications"]');await p.waitForSelector('section[aria-label="Chat notifications"]');await p.keyboard.press('Escape');
 console.log('back',width);await backToRoom(p);assert.equal(await p.$eval('textarea[aria-label="Message LB"]',e=>e.value),'Room draft stays');
 console.log('select',width);await select(p);console.log('selected',width);await p.click('button[aria-label="Search chat"]');await p.waitForSelector('header[data-dm="false"]');
 await context.close();
}console.log('PASS compact single header at1440/390/320popout, request acceptance, menu-only sound access/test, bell, search and back navigation with preserved room draft');}finally{await browser.close();}
