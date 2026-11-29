// #544: Admin CSV attachments in DMs and rooms. Only browser-signed-in admins can upload a CSV;
// anyone who can see the message can download it, always as a forced download (never inline,
// never as a signed storage link).
import {beforeEach,describe,expect,it,vi} from 'vitest';
import {NextRequest} from 'next/server';
import {createHash} from 'node:crypto';
import {GET,POST} from '@/app/api/chat/attachments/[id]/route';
import {GET as list,POST as reserve} from '@/app/api/chat/attachments/route';
import {mediaFromRow} from '@/lib/chatAttachmentMedia';
import {CSV_ADMIN_ONLY_ERROR} from '@/lib/chatAttachmentValidation';
const mocks=vi.hoisted(()=>({auth:vi.fn(),admin:vi.fn(),member:vi.fn(),scan:vi.fn(),origin:vi.fn(),open:vi.fn()}));
vi.mock('@/lib/chatAuth',()=>({requireChatUser:mocks.auth}));
vi.mock('@/lib/chatAdmin',()=>({createChatAdminClient:mocks.admin,requestOriginAllowed:mocks.origin,readPublicRoomState:mocks.open}));
vi.mock('@/lib/chatMembers',()=>({findChatMember:mocks.member,CHAT_UUID:/^[a-f\d-]{36}$/i}));
vi.mock('@/lib/chatMalwareScan',()=>({scanAttachment:mocks.scan,scannerConfigured:()=>true,MalwareScanError:class extends Error{}}));
const id='10000000-0000-4000-8000-000000000044',conversation='20000000-0000-4000-8000-000000000044',adminMember='admin-member',recipient='bob',message='30000000-0000-4000-8000-000000000044';
const csv=new TextEncoder().encode('symbol,entry,stop\r\nAAPL,195.20,190.00\r\n');
const sha=(b:Uint8Array)=>createHash('sha256').update(b).digest('hex');
const adminAuth={ok:true,user:{id:'admin-account',email:'admin@example.test',role:'admin'},access:{longboard:true,boardroom:true,shortscout:false,admin:true},serverSession:false};
const memberAuth={ok:true,user:{id:'member-account',email:'bob@example.test',role:'user'},access:{longboard:true,boardroom:true,shortscout:false,admin:false},serverSession:false};
let tables:Record<string,Record<string,unknown>[]>,storage:Record<string,ReturnType<typeof vi.fn>>,rpc:ReturnType<typeof vi.fn>,stored:Uint8Array;
function builder(table:string){
 const filters:((row:Record<string,unknown>)=>boolean)[]=[];let patch:Record<string,unknown>|null=null;
 const exec=()=>{const rows=(tables[table]??[]).filter(row=>filters.every(filter=>filter(row)));if(patch)for(const row of rows)Object.assign(row,patch);return {data:rows.map(row=>({...row})),error:null};};
 const q={select:()=>q,update:(value:Record<string,unknown>)=>{patch=value;return q;},eq:(key:string,value:unknown)=>{filters.push(row=>row[key]===value);return q;},neq:(key:string,value:unknown)=>{filters.push(row=>row[key]!==value);return q;},is:(key:string,value:unknown)=>{filters.push(row=>(row[key]??null)===value);return q;},in:(key:string,values:unknown[])=>{filters.push(row=>values.includes(row[key]));return q;},contains:(key:string,values:unknown[])=>{filters.push(row=>values.every(value=>(row[key] as unknown[]).includes(value)));return q;},or:(value:string)=>{filters.push(row=>value.split(',').some(part=>{const [key,,match]=part.split('.');return row[key]===match;}));return q;},limit:()=>q,maybeSingle:async()=>({data:exec().data[0]??null,error:null}),then:(resolve:(value:ReturnType<typeof exec>)=>void)=>Promise.resolve(exec()).then(resolve)};
 return q;
}
const ctx={params:Promise.resolve({id})};
const req=(method='GET',query='')=>new NextRequest(`https://example.test/api/chat/attachments/${id}${query}`,{method});
const metadata=(scope:Record<string,string>,filename='trades.csv',mime='text/csv')=>new NextRequest('https://example.test/api/chat/attachments',{method:'POST',body:JSON.stringify({...scope,filename,mime_type:mime,byte_size:csv.length})});
const file=()=>tables.chat_attachments[0];
beforeEach(()=>{
 vi.clearAllMocks();stored=csv.slice();
 mocks.auth.mockResolvedValue(adminAuth);mocks.member.mockResolvedValue({id:adminMember});mocks.origin.mockReturnValue(true);mocks.open.mockResolvedValue({isOpen:true});mocks.scan.mockResolvedValue(undefined);
 tables={
  chat_attachments:[{id,member_id:adminMember,room_slug:null,conversation_id:conversation,dm_message_id:message,status:'attached',object_path:'clean/trades',upload_path:`quarantine/${id}`,filename:'trades.csv',mime_type:'text/csv',byte_size:csv.length,sha256:sha(csv),created_at:new Date().toISOString()}],
  longboard_chat_conversations:[{id:conversation,requester_id:adminMember,recipient_id:recipient,status:'accepted'}],
  longboard_chat_direct_messages:[{id:message,conversation_id:conversation,attachment_ids:[id],deleted_at:null}],
  longboard_chat_messages:[{id:message,room_slug:'main',attachment_ids:[id]}],
  longboard_chat_blocks:[],
 };
 storage={download:vi.fn(async()=>({data:new Blob([stored as BlobPart]),error:null})),upload:vi.fn(async()=>({error:null})),createSignedUrl:vi.fn(async()=>({data:{signedUrl:'https://storage.test/private'},error:null})),createSignedUploadUrl:vi.fn(async()=>({data:{signedUrl:'https://storage.test/quarantine'},error:null}))};
 rpc=vi.fn(async()=>({data:{id,upload_path:`quarantine/${id}`},error:null}));mocks.admin.mockReturnValue({from:builder,rpc,storage:{from:()=>storage}});
});
function expectCsvDownload(response:Response,expectedName='trades.csv'){
 expect(response.status).toBe(200);
 expect(response.headers.get('content-type')).toBe('text/csv');
 expect(response.headers.get('content-disposition')).toBe(`attachment; filename="${expectedName}"; filename*=UTF-8''${expectedName}`);
 expect(response.headers.get('x-content-type-options')).toBe('nosniff');
 expect(response.headers.get('content-security-policy')).toMatch(/^sandbox;/);
 expect(response.headers.get('content-security-policy')).toContain("default-src 'none'");
 expect(response.headers.get('x-download-options')).toBe('noopen');
 expect(response.headers.get('cross-origin-resource-policy')).toBe('same-origin');
 expect(response.headers.get('cache-control')).toBe('private, no-store');
 expect(response.headers.get('location')).toBeNull();
}
describe('CSV uploads are admin-only on the server',()=>{
 it.each(['text/csv','application/csv','application/vnd.ms-excel','text/plain',''])('allows an admin to reserve a CSV in a DM with browser type %j and stores text/csv',async browserMime=>{
  const response=await reserve(metadata({conversationId:conversation},'Trades.CSV',browserMime));
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith('reserve_chat_dm_attachment',expect.objectContaining({mime:'text/csv',name:'Trades.CSV'}));
 });
 it.each(['main','social','lb-announcements','lb-recordings'])('allows an admin to reserve a CSV in room %s and stores text/csv',async room=>{
  const response=await reserve(metadata({room},'watchlist.csv','application/vnd.ms-excel'));
  expect(response.status).toBe(200);
  expect(rpc).toHaveBeenCalledWith('reserve_chat_attachment',expect.objectContaining({room,mime:'text/csv',name:'watchlist.csv'}));
 });
 it('refuses a regular member in both DMs and rooms before reserving anything',async()=>{
  mocks.auth.mockResolvedValue(memberAuth);mocks.member.mockResolvedValue({id:recipient});
  const scopes: Record<string,string>[]=[{conversationId:conversation},{room:'main'},{room:'social'}];
  for(const scope of scopes){
   for(const mime of ['text/csv','application/vnd.ms-excel','text/plain','']){
    const response=await reserve(metadata(scope,'trades.csv',mime));
    expect(response.status).toBe(403);
    expect((await response.json()).error).toBe(CSV_ADMIN_ONLY_ERROR);
   }
  }
  expect(rpc).not.toHaveBeenCalled();expect(storage.createSignedUploadUrl).not.toHaveBeenCalled();
 });
 it('refuses personal API tokens, bots and agents even when owned by an admin',async()=>{
  const nonBrowser=[
   {...adminAuth,apiToken:true},
   {...adminAuth,access:{...adminAuth.access,botRooms:['social']}},
   {...adminAuth,apiToken:true,agent:{id:'agent-1',name:'Helper',ownerId:'admin-account',readRooms:['social'],postRooms:['social'],dm:false,react:false,thread:false,perMinute:10,perDay:100,maxTurns:6}},
  ];
  for(const caller of nonBrowser){
   mocks.auth.mockResolvedValue(caller);
   const response=await reserve(metadata({room:'social'}));
   expect(response.status).toBe(403);
   expect((await response.json()).error).toBe(CSV_ADMIN_ONLY_ERROR);
  }
  expect(rpc).not.toHaveBeenCalled();
 });
 it('maps a database csv_admin_only rejection to 403',async()=>{
  rpc.mockResolvedValueOnce({data:null,error:{message:'csv_admin_only'}});
  const response=await reserve(metadata({conversationId:conversation}));
  expect(response.status).toBe(403);expect((await response.json()).error).toBe(CSV_ADMIN_ONLY_ERROR);
 });
 it('scans valid UTF-8 and UTF-16LE-with-BOM CSVs and saves clean bytes as text/csv',async()=>{
  Object.assign(file(),{status:'pending',object_path:null,sha256:null,dm_message_id:null});
  const response=await POST(req('POST'),ctx);
  expect(response.status).toBe(200);expect(mocks.scan).toHaveBeenCalledWith(csv,'text/csv');
  expect(storage.upload).toHaveBeenCalledWith(expect.stringMatching(/^clean\//),csv,expect.objectContaining({contentType:'text/csv'}));
  expect(file().status).toBe('ready');expect(file().sha256).toBe(sha(csv));

  const utf16=new Uint8Array([0xff,0xfe,0x61,0x00,0x2c,0x00,0x62,0x00]);
  stored=utf16.slice();
  Object.assign(file(),{status:'pending',object_path:null,sha256:null,dm_message_id:null,byte_size:utf16.length});
  const response2=await POST(req('POST'),ctx);
  expect(response2.status).toBe(200);expect(mocks.scan).toHaveBeenCalledWith(utf16,'text/csv');
 });
 it('refuses binary bytes posing as CSV without scanning them',async()=>{
  Object.assign(file(),{status:'pending',object_path:null,sha256:null,dm_message_id:null});
  stored=new Uint8Array([77,90,144,0,3,...csv]);file().byte_size=stored.length;
  const response=await POST(req('POST'),ctx);
  expect(response.status).toBe(400);expect((await response.json()).error).toBe('The file contents do not match its type.');
  expect(mocks.scan).not.toHaveBeenCalled();expect(file().status).toBe('rejected');
 });
 it('refuses finalizing a pending CSV if the caller is no longer an admin',async()=>{
  Object.assign(file(),{status:'pending',object_path:null,sha256:null,dm_message_id:null});
  mocks.auth.mockResolvedValue(memberAuth);
  const response=await POST(req('POST'),ctx);
  expect(response.status).toBe(403);expect((await response.json()).error).toBe(CSV_ADMIN_ONLY_ERROR);
  expect(mocks.scan).not.toHaveBeenCalled();
 });
});
describe('CSV downloads are open to anyone who can see the message and always force download',()=>{
 it('lets a regular member download a CSV shared in a DM or a room, never via signed URL',async()=>{
  mocks.auth.mockResolvedValue(memberAuth);mocks.member.mockResolvedValue({id:recipient});
  const dmResponse=await GET(req(),ctx);expectCsvDownload(dmResponse);
  expect(new Uint8Array(await dmResponse.arrayBuffer())).toEqual(csv);

  Object.assign(file(),{conversation_id:null,dm_message_id:null,room_slug:'main',room_message_id:message});
  const roomResponse=await GET(req(),ctx);expectCsvDownload(roomResponse);
  expect(new Uint8Array(await roomResponse.arrayBuffer())).toEqual(csv);
  expect(storage.createSignedUrl).not.toHaveBeenCalled();
 });
 it('sanitizes tricky CSV filenames in Content-Disposition',async()=>{
  file().filename='Q4 "Trades"; résumé.csv';
  const response=await GET(req(),ctx);
  expect(response.status).toBe(200);
  expect(response.headers.get('content-disposition')).toBe(`attachment; filename="Q4 _Trades__ resume.csv"; filename*=UTF-8''Q4%20%22Trades%22%3B%20r%C3%A9sum%C3%A9.csv`);
 });
 it('forces download on ?preview=1 and refuses ?thumbnail=1 and ?play=1',async()=>{
  expectCsvDownload(await GET(req('GET','?preview=1'),ctx));
  for(const query of ['?thumbnail=1','?play=1']){
   const response=await GET(req('GET',query),ctx);
   expect(response.status).toBe(404);expect(response.headers.get('content-type')).toMatch(/json/);
  }
  expect(storage.createSignedUrl).not.toHaveBeenCalled();
 });
 it('refuses tampered bytes, outsiders and deleted messages',async()=>{
  stored=new TextEncoder().encode('tampered'.padEnd(csv.length,' '));
  expect((await GET(req(),ctx)).status).toBe(503);
  stored=csv.slice();
  mocks.auth.mockResolvedValue(memberAuth);mocks.member.mockResolvedValue({id:'mallory'});
  expect((await GET(req(),ctx)).status).toBe(404);
  mocks.member.mockResolvedValue({id:recipient});tables.longboard_chat_direct_messages[0].deleted_at='now';
  expect((await GET(req(),ctx)).status).toBe(404);
 });
 it('lists CSV as a plain file card with no thumbnail',async()=>{
  mocks.auth.mockResolvedValue(memberAuth);mocks.member.mockResolvedValue({id:recipient});
  const response=await list(new NextRequest(`https://example.test/api/chat/attachments?conversationId=${conversation}&ids=${id}`));
  expect((await response.json()).files).toEqual([expect.objectContaining({id,mime_type:'text/csv',thumbnail_available:false})]);
  expect(mediaFromRow({id,mime_type:'text/csv'})).toEqual({kind:'file'});
 });
});
