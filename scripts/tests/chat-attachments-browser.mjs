import puppeteer from 'puppeteer';
import assert from 'node:assert/strict';
import {writeFile} from 'node:fs/promises';
const gif=Buffer.from('R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7','base64');
await writeFile('/tmp/chat-test.gif',gif);await writeFile('/tmp/chat-test.pdf','%PDF-1.4\nIsolated document fixture\n%%EOF');await writeFile('/tmp/chat-reject.pdf','%PDF-1.4\nEICAR-STANDARD-ANTIVIRUS-TEST-FILE');await writeFile('/tmp/chat-bad.txt','unsupported');
const browser=await puppeteer.launch({executablePath:'/usr/bin/chromium',headless:true,args:['--no-sandbox']});
try{
 const page=await browser.newPage();const errors=[];page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1440,height:1000});
 await page.goto('http://localhost:3204/login?next=%2Fchat');await page.waitForSelector('#li-email');await page.reload({waitUntil:'networkidle0'});await page.type('#li-email','alice@example.test');await page.type('#li-password','demo-only');await page.click('button[type="submit"]');await page.waitForSelector('textarea[aria-label="Message LB"]');
 // The composer is server-rendered; wait until React has hydrated it before clicking its controls.
 await page.waitForFunction(()=>{const e=document.querySelector('button[aria-label="Add to message"]');return e&&Object.keys(e).some(k=>k.startsWith('__reactProps$'));});
 const clickText=async(text,scope='')=>{for(const h of await page.$$(`${scope} button`)){if((await h.evaluate(e=>e.textContent)).includes(text)){await h.click();return;}}throw Error(`Missing ${text}`);};
 await page.click('button[aria-label="Add to message"]');const chooser=page.waitForFileChooser();await clickText('Attach file');await (await chooser).accept(['/tmp/chat-test.gif','/tmp/chat-test.pdf']);
 // While the malware check runs the draft says so, and sending is already allowed (the send waits for the check).
 await page.waitForFunction(()=>document.querySelector('ul[aria-label="Attachment drafts"]')?.textContent.includes('Checking file'));
 // Read together with the draft state: right after the first "Checking file" the other file can still be
 // uploading, and Send waits for that (CI 39263051719 read it in that moment). Checking must not block it.
 const sendWhileChecking=()=>document.querySelector('ul[aria-label="Attachment drafts"]')?.textContent.includes('Checking file')&&document.querySelector('button[type="submit"][data-state]')?.disabled===false;
 await page.waitForFunction(sendWhileChecking,{timeout:15000}).catch(()=>{});
 assert.equal(await page.$eval('button[type="submit"][data-state]',e=>e.disabled),false,'files being checked do not block send');
 await page.waitForFunction(()=>[...document.querySelectorAll('ul[aria-label="Attachment drafts"] li')].length===2&&[...document.querySelectorAll('ul[aria-label="Attachment drafts"] li')].every(e=>e.textContent.includes('Ready to send')));
 for(const width of [320,390,768,1440]){await page.setViewport({width,height:1000});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);}
 await page.screenshot({path:'/tmp/chat-attachments-draft-desktop.png'});
 // Attachment-only post; bytes travel to storage and then through the real finalizer with the isolated scanner fixture.
 await page.click('button[type="submit"][data-state]');
 await page.waitForSelector('[aria-label="Message attachments"] img');
 await page.waitForFunction(()=>!document.querySelector('ul[aria-label="Attachment drafts"]'));
 const result=await page.evaluate(async()=>{const a=document.querySelector('[aria-label="Message attachments"] a');const r=await fetch(a.href);return {status:r.status,type:r.headers.get('content-type'),size:(await r.arrayBuffer()).byteLength};});assert.equal(result.status,200);assert.equal(result.type,'image/gif');assert.equal(result.size,gif.length);
 // Reload proves IDs/metadata persist and images render from authenticated retrieval.
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('[aria-label="Message attachments"] img');
 await page.evaluate(()=>{const article=document.querySelector('[aria-label="Message attachments"]').closest('article');[...article.querySelectorAll('button')].find(b=>b.textContent.includes('Reply')).click();});
 await page.waitForSelector('aside[aria-label="Comment replies"] #thread-reply');
 const replyInput=await page.$('aside[aria-label="Comment replies"] input[type="file"]');await replyInput.uploadFile('/tmp/chat-test.pdf');
 await page.waitForFunction(()=>document.querySelector('aside ul[aria-label="Attachment drafts"]')?.textContent.includes('Ready to send'));
 await clickText('Send','aside[aria-label="Comment replies"]');await page.waitForFunction(()=>[...document.querySelectorAll('aside [aria-label="Message attachments"]')].length===2);
 await page.setViewport({width:390,height:844});await page.screenshot({path:'/tmp/chat-attachments-thread-mobile.png'});assert.equal(await page.evaluate(()=>document.documentElement.scrollWidth>innerWidth),false);
 await page.click('button[aria-label="Close replies"]');
 let input=await page.$('input[type="file"][aria-label="Attach files"]');await input.uploadFile('/tmp/chat-reject.pdf');await page.waitForFunction(()=>document.querySelector('ul[aria-label="Attachment drafts"]')?.textContent.includes('did not pass'));
 assert.equal(await page.$eval('button[type="submit"][data-state]',e=>e.disabled),true);await page.click('button[aria-label="Remove chat-reject.pdf"]');
 input=await page.$('input[type="file"][aria-label="Attach files"]');await input.uploadFile('/tmp/chat-bad.txt');await page.waitForFunction(()=>document.body.textContent.includes('Choose a PDF, JPEG, PNG, GIF, CSV or WAV voice file.'));
 // Clipboard image is only a draft, never an immediate message.
 await page.evaluate(base64=>{const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'pasted.gif',{type:'image/gif'}));document.querySelector('textarea[aria-label="Message LB"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},gif.toString('base64'));
 await page.waitForFunction(()=>document.querySelector('ul[aria-label="Attachment drafts"]')?.textContent.includes('Ready to send'));
 await page.screenshot({path:'/tmp/chat-attachments-paste-mobile.png'});await page.click('button[aria-label="Remove pasted.gif"]');
 // Unsupported clipboard files show guidance; plain text keeps native paste.
 const textPrevented=await page.evaluate(()=>{const dt=new DataTransfer();dt.setData('text/plain','ordinary text');const event=new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true});document.querySelector('textarea[aria-label="Message LB"]').dispatchEvent(event);return event.defaultPrevented;});
 assert.equal(textPrevented,false);
 await page.evaluate(()=>{const dt=new DataTransfer();dt.items.add(new File(['webp'],'unsupported.webp',{type:'image/webp'}));document.querySelector('textarea[aria-label="Message LB"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));});
 await page.waitForFunction(()=>document.querySelector('[role="alert"]')?.textContent.includes('Paste a JPEG, PNG or GIF'));
 // Simulate a browser exposing only the files list; send the pasted image and
 // verify it survives a reload, rather than merely checking a preview draft.
 await page.evaluate(base64=>{const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'files-only.gif',{type:'image/gif'}));const event=new ClipboardEvent('paste',{bubbles:true,cancelable:true});Object.defineProperty(event,'clipboardData',{value:{items:[],files:dt.files}});document.querySelector('textarea[aria-label="Message LB"]').dispatchEvent(event);},gif.toString('base64'));
 await page.waitForFunction(()=>document.querySelector('ul[aria-label="Attachment drafts"]')?.textContent.includes('Ready to send'));
 await page.click('button[type="submit"][data-state]');
 await page.waitForSelector('[aria-label="Message attachments"] img[alt="files-only.gif"]');
 await page.waitForFunction(()=>!document.querySelector('ul[aria-label="Attachment drafts"]'));
 await page.reload({waitUntil:'domcontentloaded'});await page.waitForSelector('[aria-label="Message attachments"] img[alt="files-only.gif"]');
 await page.evaluate(()=>{const article=document.querySelector('img[alt="files-only.gif"]').closest('article');[...article.querySelectorAll('button')].find(b=>b.textContent.includes('Reply')).click();});
 await page.waitForSelector('#thread-reply');
 await page.evaluate(base64=>{const bytes=Uint8Array.from(atob(base64),c=>c.charCodeAt(0));const dt=new DataTransfer();dt.items.add(new File([bytes],'thread-paste.gif',{type:'image/gif'}));document.querySelector('#thread-reply').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},gif.toString('base64'));
 await page.waitForFunction(()=>document.querySelector('aside ul[aria-label="Attachment drafts"]')?.textContent.includes('Ready to send'));
 await clickText('Send','aside[aria-label="Comment replies"]');
 await page.waitForSelector('aside img[alt="thread-paste.gif"]');
 await page.click('button[aria-label="Close replies"]');
 // Failed uploads remain removable and cannot accidentally be sent.
 await page.setRequestInterception(true);
 const failUpload=request=>request.url().endsWith('/api/chat/attachments')&&request.method()==='POST'?request.respond({status:503,contentType:'application/json',body:JSON.stringify({error:'Upload service unavailable. Please try again.'})}):request.continue();
 page.on('request',failUpload);
 await page.evaluate(base64=>{const dt=new DataTransfer();dt.items.add(new File([Uint8Array.from(atob(base64),c=>c.charCodeAt(0))],'failed-paste.gif',{type:'image/gif'}));document.querySelector('textarea[aria-label="Message LB"]').dispatchEvent(new ClipboardEvent('paste',{clipboardData:dt,bubbles:true,cancelable:true}));},gif.toString('base64'));
 await page.waitForFunction(()=>document.querySelector('ul[aria-label="Attachment drafts"]')?.textContent.includes('Upload service unavailable'));
 assert.equal(await page.$eval('button[type="submit"][data-state]',e=>e.disabled),true);
 await page.click('button[aria-label="Remove failed-paste.gif"]');
 await page.setRequestInterception(false);page.off('request',failUpload);
 assert.deepEqual(errors,[]);console.log('PASS attachment menu, direct upload/scanning state, 320/390/768/1440 layouts, attachment-only send/reload/download, threaded attachment reply, scan rejection, type rejection, clipboard draft/removal and no runtime errors.');
}catch(e){console.error(e);throw e;}finally{await browser.close();}
