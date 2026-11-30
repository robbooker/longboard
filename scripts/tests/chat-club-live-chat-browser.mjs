// #562 Booker Stock Club: members chat while a webinar is live in the room (localhost:3562,
// database 127.0.0.1:54762). No real LiveKit is reached and no real key exists here: the server's
// LiveKit calls go to this test's own stand-in on 127.0.0.1:54633 (the manifest's `livekit` preset),
// and LiveKit's webhooks are sent by the test, signed with the manifest's made-up key and secret.
// Synthetic members and messages only. Alice is a chat admin, Bob a member.
//  - no webinar: Bob has no message box in the club (the footer says chat opens during a webinar)
//    and the server refuses his post;
//  - the broadcast starts: Bob's message box appears without a reload, with no file or poll
//    buttons; his post reaches Alice; the server refuses a file from him; he edits his own post;
//  - Alice (admin) removes Bob's post, and is refused on the live notice (a bot's post);
//  - the broadcast stops: Bob's message box goes away by itself and the server refuses him again.
// CHAT_SHOT_DIR saves club-before-webinar.png, club-live-chat.png, club-after-webinar.png.
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import http from 'node:http';
import {AccessToken} from 'livekit-server-sdk';
import puppeteer from 'puppeteer';
import {signIn} from './browser-login.mjs';
const base=process.env.CHAT_TEST_URL||'http://localhost:3562',fixture=process.env.CHAT_FIXTURE_URL||'http://127.0.0.1:54762',STUB='http://127.0.0.1:54633';
for(const url of [base,fixture,STUB])assert(['localhost','127.0.0.1'].includes(new URL(url).hostname));
const shots=process.env.CHAT_SHOT_DIR,scale=Number(process.env.CHAT_TIMING_SCALE||1);
const control=async(path,body={})=>{const r=await fetch(fixture+'/test/'+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)}),text=await r.text();assert.equal(r.status,200,text);return JSON.parse(text);};
const sql=(text,args=[])=>control('sql',{sql:text,args});
const sleep=ms=>new Promise(r=>setTimeout(r,ms));
const until=async(check,what,ms=30000)=>{for(let waited=0;;waited+=200){const value=await check();if(value)return value;assert(waited<ms*scale,`timed out: ${what}`);await sleep(200);}};

// The stand-in LiveKit: Twirp over JSON, as livekit-server-sdk speaks it. One ingress per room.
const lk={rooms:new Map()};
const ns=ms=>String(BigInt(ms)*1000000n);
const info=(room,i)=>({ingress_id:i.id,name:room,stream_key:i.key,url:'rtmps://fake-livekit.example.test/x',input_type:'RTMP_INPUT',room_name:room,participant_identity:'stage-broadcast',reusable:true,
 state:{status:i.publishing?'ENDPOINT_PUBLISHING':'ENDPOINT_INACTIVE',room_id:'RM_fake',...(i.startedAt?{started_at:ns(i.startedAt)}:{}),...(i.endedAt?{ended_at:ns(i.endedAt)}:{})}});
const stub=http.createServer(async(req,res)=>{
 const chunks=[];for await(const c of req)chunks.push(c);const body=chunks.length?JSON.parse(Buffer.concat(chunks).toString('utf8')||'{}'):{};
 const send=(value,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(value));};
 const call=req.url.replace('/twirp/livekit.',''),room=body.room_name??body.roomName??body.room;
 if(call==='Ingress/ListIngress')return send({items:[...lk.rooms].filter(([name])=>!room||name===room).map(([name,i])=>info(name,i))});
 if(call==='Ingress/CreateIngress'){const i={id:`IN_fake_${lk.rooms.size+1}`,key:`FAKE-STREAM-KEY-for-tests-only-${lk.rooms.size+1}`,publishing:false};lk.rooms.set(room,i);return send(info(room,i));}
 if(call==='RoomService/ListRooms')return send({rooms:[]});
 if(call==='RoomService/DeleteRoom')return send({});
 return send({code:'unimplemented',msg:call},501);
});
await new Promise(r=>stub.listen(54633,'127.0.0.1',r));
const WEBHOOK_KEY='APIsyntheticNeverReal',WEBHOOK_SECRET='synthetic-livekit-secret-never-a-production-secret';
let webhookNumber=0;
const webhook=async(event,room)=>{const body=JSON.stringify({event,id:`EV_club_chat_${++webhookNumber}`,room:{name:`chat-${room}`}}),signer=new AccessToken(WEBHOOK_KEY,WEBHOOK_SECRET);
 signer.sha256=createHash('sha256').update(body).digest('base64');
 const r=await fetch(base+'/api/chat/stage/livekit-webhook',{method:'POST',headers:{'content-type':'application/webhook+json',authorization:await signer.toJwt()},body});assert.equal(r.status,200,`webhook ${event}`);};
const starts=async room=>{const i=lk.rooms.get(`chat-${room}`);assert(i,`${room} has its key`);Object.assign(i,{publishing:true,startedAt:Date.now()-1500,endedAt:0});await webhook('ingress_started',room);};
const stops=async room=>{Object.assign(lk.rooms.get(`chat-${room}`),{publishing:false,endedAt:Date.now()});await webhook('ingress_ended',room);};

const CLOSED='Booker Stock Club chat opens while a webinar is live.';
const BOX='textarea[aria-label="Message Booker Stock Club"]';
await sql("update profiles set role='admin' where email='alice@example.test'");
await sql("update profiles set role='user' where email='bob@example.test'");
const browser=await puppeteer.launch({headless:true,executablePath:process.env.CHROMIUM_PATH||'/usr/bin/chromium',args:['--no-sandbox','--autoplay-policy=no-user-gesture-required']});
const shot=async(page,name)=>{if(!shots)return;await page.addStyleTag({content:'nextjs-portal{display:none!important}'});await page.screenshot({path:`${shots}/${name}.png`});};
const shown=(page,selector)=>page.evaluate(s=>[...document.querySelectorAll(s)].some(e=>e.checkVisibility()),selector);
const ready=page=>page.waitForFunction(()=>{const b=[...document.querySelectorAll('button[aria-label="Chat settings"]')].find(e=>e.checkVisibility());return b&&Object.keys(b).some(k=>k.startsWith('__reactProps$'));},{timeout:60000*scale});
const newPage=async()=>{const context=await browser.createBrowserContext(),page=await context.newPage(),errors=[];
 page.on('pageerror',e=>errors.push(e.message));
 await page.setViewport({width:1440,height:900});return {page,errors};};
const api=(page,path,payload)=>page.evaluate(async(p,b)=>{const r=await fetch(p,{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(b)});return {status:r.status,body:await r.json().catch(()=>null)};},path,payload);
const send=(page,body,extra={})=>api(page,'/api/chat',{action:'send',room:'club',body,clientId:crypto.randomUUID(),...extra});
const text=page=>page.evaluate(()=>document.querySelector('main[data-chat-view]')?.innerText.replace(/\s+/g,' ')??'');
const posts=()=>sql("select m.id,m.body,m.deleted_at from longboard_chat_messages m where m.room_slug='club' and m.bot_slug is null order by m.created_at,m.unread_seq");
try{
 const alice=await newPage(),bob=await newPage(),a=alice.page,b=bob.page;
 await signIn(a,base,'alice@example.test',{composer:'textarea[aria-label="Message LB"]',next:'/chat?room=main'});
 await signIn(b,base,'bob@example.test',{composer:'textarea[aria-label="Message LB"]',next:'/chat?room=main'});

 // No webinar: read-only for a member, and the footer says when chat opens.
 await b.goto(`${base}/chat?room=club`);await ready(b);
 await until(async()=>(await text(b)).includes('chat opens here while a webinar is live'),'the footer says when chat opens');
 assert.equal(await shown(b,BOX),false,'a member has no message box with no webinar');
 assert.deepEqual(await send(b,'too early'),{status:403,body:{error:CLOSED}});
 assert.deepEqual(await posts(),[]);
 await shot(b,'club-before-webinar');
 console.log('PASS no webinar: the club is read-only for a member, who is told when chat opens');

 // The broadcast starts: the message box appears by itself.
 await a.goto(`${base}/chat?room=club`);await a.waitForSelector(BOX,{visible:true,timeout:60000*scale});await ready(a);
 assert.equal((await api(a,'/api/chat/stage/live',{room:'club',action:'open'})).status,200);
 await starts('club');
 await until(async()=>(await sql("select count(*)::int n from chat_stage_broadcasts where room_slug='club' and ended_at is null"))[0].n===1,'the broadcast is on record');
 await b.waitForSelector(BOX,{visible:true,timeout:90000*scale});
 assert.equal(await shown(b,'input[type="file"]'),false);
 assert.equal(await b.evaluate(()=>[...document.querySelectorAll('button')].filter(e=>e.checkVisibility()).some(e=>/attach|poll/i.test(e.getAttribute('aria-label')??e.textContent??''))),false,'no file or poll buttons for a member');
 await b.type(BOX,'Good morning from Bob');
 await b.keyboard.press('Enter');
 const [post]=await until(async()=>{const rows=await posts();return rows.length?rows:null;},"Bob's post is stored");
 assert.equal(post.body,'Good morning from Bob');
 await until(async()=>(await text(a)).includes('Good morning from Bob'),"Bob's post reaches Alice without a reload",60000);
 // Words only.
 assert.deepEqual(await send(b,'with a file',{attachmentIds:['00000000-0000-4000-8000-0000000000aa']}),{status:403,body:{error:'files_not_allowed',message:'Files are off in Booker Stock Club chat.'}});
 const edit=await api(b,'/api/chat/message',{action:'edit',room:'club',messageId:post.id,body:'Good morning from Bob (edited)',expectedBody:post.body});
 assert.equal(edit.status,200,JSON.stringify(edit));
 assert.equal((await posts())[0].body,'Good morning from Bob (edited)','the edit is stored');
 const second=await send(b,'What is the stock of the day?');
 assert.equal(second.status,200,JSON.stringify(second));
 // (Sent and edited through the API, so the page is read again for the picture; it still has the box.)
 await b.reload();await ready(b);await b.waitForSelector(BOX,{visible:true,timeout:90000*scale});
 await until(async()=>{const t=await text(b);return t.includes('What is the stock of the day?')&&t.includes('Good morning from Bob (edited)');},'Bob sees both posts');
 await shot(b,'club-live-chat');
 console.log('PASS live: a member chats in the club in words, edits his own post, and files are refused');

 // An admin removes a member's post; never a bot's (the live notice here).
 const notice=(await sql("select id from longboard_chat_messages where room_slug='club' and bot_slug='longboard' order by created_at desc limit 1"))[0].id;
 const refused=await api(a,'/api/chat/message',{action:'delete',room:'club',messageId:notice});
 assert.equal(refused.status,403,`an admin cannot remove a bot's post in the club: ${JSON.stringify(refused)}`);
 const removed=await api(a,'/api/chat/message',{action:'delete',room:'club',messageId:second.body.message.id});
 assert.equal(removed.status,200,JSON.stringify(removed));
 assert.equal((await sql('select count(*)::int n from longboard_chat_messages where id=$1 and deleted_at is null',[second.body.message.id]))[0].n,0,"the member's post is removed");
 assert.equal((await sql('select count(*)::int n from longboard_chat_messages where id=$1 and deleted_at is null',[notice]))[0].n,1,'the notice is still there');
 console.log("PASS an admin removes a member's post, never a bot's");

 // The broadcast stops: read-only again, by itself.
 await stops('club');
 await until(async()=>!(await shown(b,BOX)),"Bob's message box goes away",90000);
 await until(async()=>(await sql("select count(*)::int n from chat_stage_broadcasts where room_slug='club' and ended_at is null"))[0].n===0,'the broadcast is closed',60000);
 assert.deepEqual(await send(b,'after the webinar'),{status:403,body:{error:CLOSED}});
 const late=await api(b,'/api/chat/message',{action:'edit',room:'club',messageId:post.id,body:'late edit',expectedBody:'Good morning from Bob (edited)'});
 assert.deepEqual(late,{status:403,body:{error:CLOSED}});
 await b.reload();await ready(b);
 await until(async()=>(await text(b)).includes('Good morning from Bob (edited)'),'what was said stays in the room');
 assert.equal(await shown(b,BOX),false,'still no message box after a reload');
 assert.equal(await shown(a,BOX),true,'an admin still has the message box');
 await shot(b,'club-after-webinar');
 console.log('PASS the webinar ends: the club is read-only for members again');
 assert.deepEqual([...alice.errors,...bob.errors],[],'no page errors');
 console.log('chat-club-live-chat-browser: ok');
}finally{await browser.close();stub.close();}
