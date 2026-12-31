import {beforeEach,describe,it,expect,vi} from 'vitest';
import {NextRequest} from 'next/server';
const mock=vi.hoisted(()=>({auth:vi.fn(),origin:vi.fn(),rpc:vi.fn(),from:vi.fn(),send:vi.fn()}));
vi.mock('@/lib/chatAuth',()=>({requireChatUser:mock.auth}));vi.mock('@/lib/chatAdmin',()=>({requestOriginAllowed:mock.origin,createChatAdminClient:()=>({rpc:mock.rpc,from:mock.from})}));
vi.mock('@/lib/chatPush',async importOriginal=>({...await importOriginal<object>(),sendChatPush:mock.send}));
import {GET,POST,DELETE,PATCH} from '@/app/api/chat/push/route';import {POST as testPush} from '@/app/api/chat/push/test/route';
const actor='00000000-0000-4000-8000-000000000001';
const req=(body:unknown)=>new NextRequest('https://www.longboardai.com/api/chat/push',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify(body)});
beforeEach(()=>{vi.clearAllMocks();mock.origin.mockReturnValue(true);mock.auth.mockResolvedValue({ok:true,user:{id:actor}});process.env.CHAT_PUSH_PUBLIC_KEY='public';process.env.CHAT_PUSH_PRIVATE_KEY='private';process.env.CHAT_PUSH_SUBJECT='mailto:owner@example.com';});
describe('push HTTP authorization',()=>{
 it('rejects mutations from other origins before auth or DB',async()=>{mock.origin.mockReturnValue(false);expect((await POST(req({}))).status).toBe(403);expect(mock.auth).not.toHaveBeenCalled();});
 it('rejects switched accounts for all mutations before DB',async()=>{for(const handler of [POST,DELETE,PATCH,testPush])expect((await handler(req({accountId:'other',endpoint:'https://web.push.apple.com/test'}))).status).toBe(409);expect(mock.rpc).not.toHaveBeenCalled();expect(mock.from).not.toHaveBeenCalled();});
 it('requires authentication for public VAPID configuration',async()=>{mock.auth.mockResolvedValue({ok:false,status:401,error:'unauthenticated'});expect((await GET(new NextRequest('https://www.longboardai.com/api/chat/push'))).status).toBe(401);});
 it('never sends a test to an unowned device or a rate-limited device',async()=>{mock.rpc.mockResolvedValue({data:null,error:null});expect((await testPush(req({accountId:actor,endpoint:'https://web.push.apple.com/test'}))).status).toBe(429);expect(mock.send).not.toHaveBeenCalled();expect(mock.rpc).toHaveBeenCalledWith('test_chat_push_subscription',{actor,p_endpoint:'https://web.push.apple.com/test'});});
 it('deletes only the authenticated account endpoint',async()=>{const eq=vi.fn();eq.mockReturnValue({eq});eq.mockImplementationOnce(()=>({eq}));eq.mockImplementationOnce(()=>Promise.resolve({error:null}));mock.from.mockReturnValue({delete:()=>({eq})});expect((await DELETE(req({accountId:actor,endpoint:'https://web.push.apple.com/test'}))).status).toBe(200);expect(eq.mock.calls).toEqual([['account_id',actor],['endpoint','https://web.push.apple.com/test']]);});
});

describe('device preview preferences',()=>{
 it('rejects invalid modes without any DB mutation',async()=>{expect((await PATCH(req({accountId:actor,endpoint:'https://web.push.apple.com/test',preview:'all'}))).status).toBe(400);expect(mock.rpc).not.toHaveBeenCalled();});
 it('requires an owned endpoint and cannot create a subscription',async()=>{mock.rpc.mockResolvedValue({data:false,error:null});expect((await PATCH(req({accountId:actor,endpoint:'https://web.push.apple.com/test',preview:'message'}))).status).toBe(404);expect(mock.rpc).toHaveBeenCalledWith('set_chat_push_preview',{actor,p_endpoint:'https://web.push.apple.com/test',p_preview:'message'});});
 it('saves explicit per-device choice',async()=>{mock.rpc.mockResolvedValue({data:true,error:null});const response=await PATCH(req({accountId:actor,endpoint:'https://web.push.apple.com/test',preview:'sender'}));expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,preview:'sender'});});
 it('blocks cross-origin preview changes',async()=>{mock.origin.mockReturnValue(false);expect((await PATCH(req({}))).status).toBe(403);expect(mock.rpc).not.toHaveBeenCalled();});
});

describe('new device preview default',()=>{
 const endpoint='https://web.push.apple.com/new';
 const sub={endpoint,keys:{p256dh:'BNcRdreALRFXTkOOUHK1EtK2wtaz5Ry4YfYCA_0QTpQtUbVlUls0VJXg7A8u-Ts1XbjhazAkj7I99e8QcYP7DkM',auth:'tBHItJI5svbpez7KI4CCXg'}};
 function rows(known:boolean,latest:string|null){const calls:unknown[][]=[];mock.from.mockImplementation(()=>{const q:Record<string,unknown>={};for(const m of ['select','eq','neq','order','limit'])q[m]=(...a:unknown[])=>{calls.push([m,...a]);return q;};q.maybeSingle=async()=>calls.some(c=>c[0]==='neq')?{data:latest?{preview_mode:latest}:null,error:null}:{data:known?{id:'x'}:null,error:null};return q;});return calls;}
 it('starts a new device at the account\'s latest preview choice',async()=>{const calls=rows(false,'message');mock.rpc.mockResolvedValue({data:true,error:null});const r=await POST(req({accountId:actor,subscription:sub}));expect(r.status).toBe(200);expect(await r.json()).toEqual({ok:true,preview:'message'});expect(mock.rpc).toHaveBeenLastCalledWith('set_chat_push_preview',{actor,p_endpoint:endpoint,p_preview:'message'});expect(calls).toContainEqual(['neq','endpoint',endpoint]);});
 it('keeps new devices private when no other device chose previews',async()=>{rows(false,'off');mock.rpc.mockResolvedValue({data:null,error:null});expect(await (await POST(req({accountId:actor,subscription:sub}))).json()).toEqual({ok:true,preview:'off'});expect(mock.rpc).not.toHaveBeenCalledWith('set_chat_push_preview',expect.anything());rows(false,null);expect(await (await POST(req({accountId:actor,subscription:sub}))).json()).toEqual({ok:true,preview:'off'});});
 it('never changes the choice on a device that re-saves its subscription',async()=>{rows(true,'message');mock.rpc.mockResolvedValue({data:null,error:null});expect(await (await POST(req({accountId:actor,subscription:sub}))).json()).toEqual({ok:true});expect(mock.rpc).toHaveBeenCalledTimes(1);});
 it('GAINERS-PUSH: saves the per-device Gainers switch only for people who can read Gainers',async()=>{
  const endpoint='https://web.push.apple.com/test';const reader={ok:true,user:{id:actor},access:{longboard:false,shortscout:false,shortscoutMember:true,admin:false}};
  mock.auth.mockResolvedValue(reader);mock.rpc.mockResolvedValue({data:true,error:null});
  let response=await PATCH(req({accountId:actor,endpoint,gainers:true}));expect(response.status).toBe(200);expect(await response.json()).toEqual({ok:true,gainers:true});
  expect(mock.rpc).toHaveBeenCalledWith('set_chat_push_gainers',{actor,p_endpoint:endpoint,p_gainers:true});
  mock.rpc.mockClear();mock.auth.mockResolvedValue({ok:true,user:{id:actor},access:{longboard:false,shortscout:false,admin:false}});
  expect((await PATCH(req({accountId:actor,endpoint,gainers:true}))).status).toBe(403);expect(mock.rpc).not.toHaveBeenCalled();
  mock.rpc.mockResolvedValue({data:true,error:null});expect((await PATCH(req({accountId:actor,endpoint,gainers:false}))).status).toBe(200);
  mock.rpc.mockResolvedValue({data:false,error:null});mock.auth.mockResolvedValue(reader);expect((await PATCH(req({accountId:actor,endpoint,gainers:true}))).status).toBe(404);
  mock.rpc.mockClear();expect((await PATCH(req({accountId:actor,endpoint:'https://evil.example/x',gainers:true}))).status).toBe(400);expect(mock.rpc).not.toHaveBeenCalled();
 });
 it('GAINERS-PUSH: reports the device switch and whether Gainers is offered',async()=>{
  const maybeSingle=vi.fn().mockResolvedValue({data:{id:'s',preview_mode:'off',gainers:true},error:null});const eq=vi.fn(()=>({eq,maybeSingle}));mock.from.mockReturnValue({select:()=>({eq})});
  mock.auth.mockResolvedValue({ok:true,user:{id:actor},access:{longboard:true,boardroom:true,shortscout:false,admin:false}});
  const body=await (await GET(new NextRequest('https://www.longboardai.com/api/chat/push?endpoint='+encodeURIComponent('https://web.push.apple.com/test')))).json();
  expect(body).toMatchObject({subscribed:true,preview:'off',gainers:true,gainersAvailable:true});
 });
 it('GAINERS-PUSH: still reads the device before the migration adds the column',async()=>{
  const columns:string[]=[];const maybeSingle=vi.fn().mockResolvedValueOnce({data:null,error:{code:'42703'}}).mockResolvedValueOnce({data:null,error:{code:'42703',message:'column does not exist'}}).mockResolvedValueOnce({data:{id:'s',preview_mode:'sender'},error:null});const eq=vi.fn(()=>({eq,maybeSingle}));mock.from.mockReturnValue({select:(c:string)=>{columns.push(c);return {eq};}});
  const response=await GET(new NextRequest('https://www.longboardai.com/api/chat/push?endpoint='+encodeURIComponent('https://web.push.apple.com/test')));
  expect(response.status).toBe(200);expect(await response.json()).toMatchObject({subscribed:true,preview:'sender',gainers:false});expect(columns).toEqual(['id,preview_mode,gainers,dm,room,club_pick,chart','id,preview_mode,gainers','id,preview_mode']);
 });
});

describe("notification choices", () => {
  const endpoint = "https://web.push.apple.com/device";
  it("keeps the existing Gainers choice before the choices migration", async () => {
    const maybeSingle = vi.fn().mockResolvedValueOnce({ error: { code: "42703" } })
      .mockResolvedValueOnce({ data: { id: "s", gainers: true, preview_mode: "message" } });
    const eq = vi.fn(() => ({ eq, maybeSingle }));
    mock.from.mockReturnValue({ select: () => ({ eq }) });
    const result = await GET(new NextRequest("https://example.test/api/chat/push?endpoint="+encodeURIComponent(endpoint)));
    const body = await result.json();
    expect(body).toMatchObject({ subscribed: true, preview: "message", gainers: true });
    expect(body.choices).toBeUndefined();
  });
  it("only changes one switch for an owned endpoint", async () => {
    for (const kind of ["dm","room","club_pick","chart"]) {
      mock.rpc.mockResolvedValueOnce({ data: false });
      expect((await PATCH(req({ accountId: actor, endpoint, kind, enabled: false }))).status).toBe(404);
      expect(mock.rpc).toHaveBeenLastCalledWith("set_chat_push_choice", {
        actor, p_endpoint: endpoint, p_kind: kind, p_enabled: false,
      });
    }
  });
  it("distinguishes club-only and chart access and refuses invalid switches", async () => {
    mock.auth.mockResolvedValue({ ok:true, user:{ id:actor }, access:{ member:["club-room"] } });
    mock.rpc.mockResolvedValue({ data:true });
    const change = (kind:string, enabled:unknown=true) => PATCH(req({ accountId:actor, endpoint, kind, enabled }));
    expect((await change("chart")).status).toBe(403);
    expect((await change("unknown")).status).toBe(400);
    expect((await change("dm","false")).status).toBe(400);
    expect(mock.rpc).not.toHaveBeenCalled();
    expect((await change("club_pick")).status).toBe(200);
    mock.auth.mockResolvedValue({ ok:true, user:{ id:actor }, access:{ member:["ic"] } });
    expect((await change("club_pick")).status).toBe(403);
    expect((await change("chart")).status).toBe(200);
  });
});
