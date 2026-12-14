import {describe,it,expect} from 'vitest';
import {readFileSync} from 'node:fs';
import vm from 'node:vm';
import {CHAT_PUSH_ICONS,DEFAULT_CHAT_PUSH_ICON} from '../chatPushIcons';
function worker(){
 const handlers:Record<string,(event:any)=>void>={};const shown:any[]=[];const opened:string[]=[];
 const self={location:{origin:'https://www.longboardai.com'},addEventListener:(name:string,fn:any)=>handlers[name]=fn,registration:{showNotification:async(...args:any[])=>{shown.push(args);}},clients:{claim:async()=>{},matchAll:async()=>[],openWindow:async(url:string)=>{opened.push(url);}},skipWaiting:()=>{}};
 vm.runInNewContext(readFileSync('public/chat-sw.js','utf8'),{self,URL});return {handlers,shown,opened};
}
describe('chat push worker',()=>{
 it('shows generic fallback for malformed payload without a fetch cache',async()=>{const w=worker();let work:Promise<unknown>|undefined;w.handlers.push({data:{json:()=>{throw Error();}},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(w.shown[0][1].body).toBe('You have new chat activity.');expect(w.handlers.fetch).toBeUndefined();});
 it('uses the native title/body with plain-text Unicode bounds and legacy fallback',async()=>{for(const payload of [{title:'Social reply - Luke',body:'Hello'},{title:'<b>DM</b>\u202e - Luke',body:'🦄'.repeat(1001)},{body:'Legacy sender: '+ 'x'.repeat(200)},{title:42,body:null}]){const w=worker();let work:Promise<unknown>|undefined;w.handlers.push({data:{json:()=>payload},waitUntil:(p:Promise<unknown>)=>work=p});await work;const [title,options]=w.shown[0];expect(Array.from(title).length).toBeLessThanOrEqual(64);expect(Array.from(options.body).length).toBeLessThanOrEqual(1000);expect(title).not.toMatch(/[<>\u202e]/);expect(options.body).not.toMatch(/[\ud800-\udfff]/u);expect(options).toMatchObject({icon:'/chat-rb-icon-v1-192.png',badge:'/chat-badge.png',tag:'chat-activity'});if(payload.title==='Social reply - Luke')expect([title,options.body]).toEqual(['Social reply - Luke','Hello']);if(!payload.title||typeof payload.title!=='string')expect(title).toBe('Rob Booker Chat');}});
 it('shows the whole message body with its line breaks, one blank line at most',async()=>{const w=worker();let work:Promise<unknown>|undefined;const body='First paragraph.\n\n\n\nSecond \u202eparagraph.\r\nLast line.';w.handlers.push({data:{json:()=>({title:'DM\n- Luke',body})},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(w.shown[0][0]).toBe('DM - Luke');expect(w.shown[0][1].body).toBe('First paragraph.\n\nSecond paragraph.\nLast line.');const long=worker();long.handlers.push({data:{json:()=>({body:'x'.repeat(1001)})},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(long.shown[0][1].body).toBe('x'.repeat(999)+'…');});
 it('rejects external or non-chat click destinations',async()=>{for(const url of ['https://evil.example/chat','/settings','javascript:alert(1)','//evil.example/chat']){const w=worker();let work:Promise<unknown>|undefined;w.handlers.notificationclick({notification:{close:()=>{},data:{url}},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(w.opened).toEqual(['https://www.longboardai.com/chat']);}});
 it('preserves a conversation URL and opens without replacing another draft',async()=>{const w=worker();let work:Promise<unknown>|undefined;w.handlers.notificationclick({notification:{close:()=>{},data:{url:'/chat?dm=abc'}},waitUntil:(p:Promise<unknown>)=>work=p});await work;expect(w.opened).toEqual(['https://www.longboardai.com/chat?dm=abc']);});
 it('selects the icon from its fixed allow-list and keeps badge unchanged',async()=>{
  for(const [key,iconPath] of Object.entries(CHAT_PUSH_ICONS)){
   const w=worker();let work:Promise<unknown>|undefined;
   w.handlers.push({data:{json:()=>({title:'Booker Stock Club is live now',body:'Live video has started. Tap to watch.',icon:key})},waitUntil:(p:Promise<unknown>)=>work=p});
   await work;
   expect(w.shown[0][1]).toMatchObject({icon:iconPath,badge:'/chat-badge.png'});
  }
  const club=worker();let work:Promise<unknown>|undefined;
  club.handlers.push({data:{json:()=>({title:'Booker Stock Club',body:'Hello',icon:'club'})},waitUntil:(p:Promise<unknown>)=>work=p});
  await work;
  expect(club.shown[0][1]).toMatchObject({icon:'/chat-rb-icon-club-v1-192.png',badge:'/chat-badge.png'});
  for(const badIcon of [undefined,'unknown','/chat-rb-icon-club-v1-192.png','https://evil.example/icon.png','javascript:alert(1)','toString','constructor','__proto__',42,null,true,{},['club']]){
   const w=worker();
   const payload=badIcon===undefined?{title:'Rob Booker Chat',body:'Hello'}:{title:'Rob Booker Chat',body:'Hello',icon:badIcon};
   w.handlers.push({data:{json:()=>payload},waitUntil:(p:Promise<unknown>)=>work=p});
   await work;
   expect(w.shown[0][1]).toMatchObject({icon:DEFAULT_CHAT_PUSH_ICON,badge:'/chat-badge.png'});
  }
 });
});
