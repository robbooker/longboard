import {readFileSync} from "node:fs";
import {NextRequest} from "next/server";
import {it,expect,vi,afterEach,beforeEach} from "vitest";
import {GET,POST} from "@/app/api/chat/rockwell-journal/route";
import {GET as cron} from "@/app/api/cron/rockwell-journal/route";
import {GET as quotes} from "@/app/api/chat/rockwell-journal/quotes/route";
import {GET as chart} from "@/app/api/chat/rockwell-journal/chart/route";
import {POST as listen} from "@/app/api/chat/rockwell-journal/listen/route";
const m=vi.hoisted(()=>({auth:vi.fn(),rpc:vi.fn(),from:vi.fn(),polygon:vi.fn(),origin:vi.fn(),after:vi.fn(),read:vi.fn(),transcribe:vi.fn()}));
vi.mock("next/server",async original=>({...await original<typeof import("next/server")>(),after:m.after}));
vi.mock("@/lib/chatAuth",()=>({requireChatUser:m.auth}));
vi.mock("@/lib/chatAdmin",()=>({createChatAdminClient:()=>m,requestOriginAllowed:m.origin}));
vi.mock("@/lib/rockwell/readTrade",()=>({readTrade:m.read}));
vi.mock("@/lib/chatTranscription",()=>({transcribeVoice:m.transcribe}));
vi.mock("@/lib/polygon-api",()=>({polygonFetch:m.polygon}));
const req=(payload?:unknown)=>new NextRequest("https://fixture.test/api/chat/rockwell-journal?symbol=BBBB",{headers:{authorization:"Bearer fixture"},...(payload?{method:"POST",body:JSON.stringify(payload)}:{})});
const auth=(admin=false,shortscout=false)=>m.auth.mockResolvedValue({ok:true,user:{id:"actor",role:admin?"admin":"user"},access:{admin,shortscout}});
const query={select:vi.fn().mockReturnThis(),is:vi.fn().mockReturnThis(),order:vi.fn().mockReturnThis(),range:vi.fn(),in:vi.fn().mockReturnThis(),lte:vi.fn().mockReturnThis()};
beforeEach(()=>{
  vi.clearAllMocks();auth();m.origin.mockReturnValue(true);m.from.mockReturnValue(query);query.range.mockResolvedValue({data:[]});
});
afterEach(()=>{vi.useRealTimers();vi.unstubAllEnvs();});
it("hides every route and checks every write",async()=>{
  for(const handler of [GET,POST,quotes,chart,listen])expect((await handler(req())).status).toBe(404);
  auth(false,true);
  expect((await POST(req())).status).toBe(404);
  expect((await listen(req())).status).toBe(404);
  auth(true);m.origin.mockReturnValue(false);
  expect((await POST(req())).status).toBe(403);
  expect((await listen(req())).status).toBe(403);
  expect(m.from).not.toHaveBeenCalled();expect(m.rpc).not.toHaveBeenCalled();
});
it("selects no bars and only admins can read transcripts",async()=>{
  auth(false,true);
  expect((await GET(req())).status).toBe(200);
  expect(query.select.mock.calls[0][0]).not.toMatch(/raw_transcript|chart_bars|\*/);
  auth(true);
  expect((await GET(req())).status).toBe(200);
  expect(query.select.mock.calls[2][0]).toContain("raw_transcript");
});
it("uses only stored symbols for prices",async()=>{
  auth(false,true);query.range.mockResolvedValueOnce({data:[{symbol:"AAAA"}]});
  m.polygon.mockResolvedValueOnce({tickers:[]});
  await quotes(req());
  expect(m.polygon).toHaveBeenCalledWith(expect.stringMatching(/tickers=AAAA$/));
  expect(query.in).toHaveBeenCalledWith("status",["planned","open","assigned"]);
});
it("passes stable client keys, schedules one chart and surfaces conflicts",async()=>{
  auth(true);
  const add={action:"add",words:"",key:"00000000-0000-4000-8000-000000000001",fields:{symbol:"AAAA",premium:0,contracts:1,
    strike:10,expiration:"2026-12-31",meeting_date:"2026-12-29",earnings_trade:false,roi_percent:null,notes:""}};
  m.rpc.mockResolvedValueOnce({data:[{id:100,version:1}]}).mockResolvedValueOnce({data:[{id:100,version:1,retry:true}]});
  expect((await POST(req(add))).status).toBe(200);
  expect((await POST(req(add))).status).toBe(200);
  expect(m.rpc.mock.calls[0]).toEqual(m.rpc.mock.calls[1]);
  expect(m.after).toHaveBeenCalledTimes(1);
  m.rpc.mockResolvedValueOnce({error:{message:"journal_conflict"}});
  expect((await POST(req({action:"remove",rows:[{id:100,version:1}]}))).status).toBe(409);
  expect((await POST(req({...add,action:"settle"}))).status).toBe(400);
});
it("adds speech to prior words with a journal hint, without persisting a draft",async()=>{
  auth(true);
  query.range.mockResolvedValueOnce({data:[{symbol:"AAAA",company:"Alba Widgets"}]});
  m.transcribe.mockResolvedValueOnce("more words");
  m.read.mockResolvedValueOnce({trades:[]});
  const form=new FormData();
  form.set("words","earlier");
  form.set("file",new Blob(["sample"],{type:"audio/webm"}));
  const response=await listen(new NextRequest("https://fixture.test/listen",{method:"POST",body:form}));
  expect(await response.json()).toEqual({words:"earlier\nmore words",trades:[]});
  expect(m.transcribe.mock.calls[0][3]).toContain("AAAA Alba Widgets");
  expect(m.read.mock.calls[0][0].symbols).toEqual([{symbol:"AAAA",company:"Alba Widgets"}]);
  expect(m.rpc).not.toHaveBeenCalled();
});
it("keeps typed words available for manual review when parsing fails",async()=>{
  auth(true);
  m.read.mockRejectedValueOnce(Error("unavailable"));
  const form=new FormData();
  form.set("text","typed sample");
  const response=await listen(new NextRequest("https://fixture.test/listen",{method:"POST",body:form}));
  expect(await response.json()).toMatchObject({words:"typed sample",trades:[],error:expect.any(String)});
  expect(m.transcribe).not.toHaveBeenCalled();
  expect(m.rpc).not.toHaveBeenCalled();
});
it("reads typed additions as JSON without sending audio",async()=>{
  auth(true);
  m.read.mockResolvedValueOnce({trades:[]});
  const response=await listen(new NextRequest("https://fixture.test/listen",{
    method:"POST",headers:{"content-type":"application/json"},body:JSON.stringify({words:"first",text:"second"})
  }));
  expect(await response.json()).toEqual({words:"first\nsecond",trades:[]});
  expect(m.transcribe).not.toHaveBeenCalled();
});
it("rejects unsafe meeting links and passes selected sale lots atomically",async()=>{
  auth(true);
  const recording={action:"recording",meeting_date:"2026-12-29",updated_at:null,recording_url:"http://fixture.invalid/"};
  expect((await POST(req(recording))).status).toBe(400);
  const sell={action:"sell",date:"2026-12-29",price:2.5,notes:"sample",rows:[{id:4,version:2},{id:5,version:1}]};
  m.rpc.mockResolvedValueOnce({data:[]});
  expect((await POST(req(sell))).status).toBe(200);
  expect(m.rpc).toHaveBeenCalledTimes(1);
  expect(m.rpc.mock.calls[0][1].command).toEqual(sell);
});
it("settles eligible sessions only with exact unadjusted data and previous version",async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-24T18:15Z"));
  expect((await cron(req())).status).toBe(401);
  vi.stubEnv("CRON_SECRET","fixture");
  const row={symbol:"AAAA",strike:10,id:101,version:3,expiration:"2026-12-24"};
  query.range.mockResolvedValueOnce({data:[row,{...row,expiration:"2026-12-25"},{...row,expiration:"2026-12-23"},{...row,expiration:"2026-12-22"}]});
  m.polygon.mockResolvedValueOnce({symbol:"AAAA",from:row.expiration,close:10}).mockRejectedValueOnce(Error()).mockResolvedValueOnce({symbol:"AAAA",from:"2026-12-21",close:11});
  m.rpc.mockResolvedValueOnce({});
  expect(await (await cron(req())).json()).toEqual({settled:1,failed:0,waiting:2});
  expect(query.is).toHaveBeenCalledWith("deleted_at",null);
  expect(query.is).toHaveBeenCalledWith("settlement_source",null);
  expect(query.in).toHaveBeenCalledWith("status",["planned","open"]);
  expect(m.polygon.mock.calls[0][0]).toContain("/2026-12-24?adjusted=false");
  expect(m.rpc).toHaveBeenCalledTimes(1);
  expect(m.rpc.mock.calls[0][1].command).toMatchObject({status:"assigned",rows:[{id:101,version:3}]});
});
it("settles a call by its own rule and explains what stops one",async()=>{
  vi.useFakeTimers();vi.setSystemTime(new Date("2026-12-24T18:15Z"));vi.stubEnv("CRON_SECRET","fixture");
  const row={side:"call",symbol:"AAAA",strike:10,id:101,version:3,expiration:"2026-12-24"};
  query.range.mockResolvedValueOnce({data:[row,{...row,id:102,strike:10.5}]});
  m.polygon.mockResolvedValueOnce({symbol:"AAAA",from:row.expiration,close:10.5});
  m.rpc.mockResolvedValue({});
  expect(await (await cron(req())).json()).toEqual({settled:2,failed:0,waiting:0});
  expect(m.rpc.mock.calls.map(c=>c[1].command.status)).toEqual(["called","expired"]);
  auth(true);
  const called={action:"called",date:"2026-12-23",rows:[{id:101,version:3}]};
  for(const [message,words] of [["journal_uncovered","100 for each contract"],["journal_undo","Undo this result first"]]){
    m.rpc.mockResolvedValueOnce({error:{message,code:"23514"}});
    const response=await POST(req(called));
    expect(response.status).toBe(400);
    expect((await response.json()).error).toContain(words);
  }
  expect(m.rpc.mock.lastCall![1].command).toEqual(called);
  expect((await POST(req({...called,date:undefined}))).status).toBe(400);
});
it("reports a closing price that is still missing the next morning",async()=>{
  vi.useFakeTimers();vi.stubEnv("CRON_SECRET","fixture");
  const row={symbol:"AAAA",strike:10,id:101,version:3,expiration:"2026-12-23"};
  m.polygon.mockResolvedValue({});
  for(const [now,status] of [["2026-12-23T23:30Z",200],["2026-12-24T13:30Z",503]] as const){
    vi.setSystemTime(new Date(now));
    query.range.mockResolvedValueOnce({data:[row]});
    expect((await cron(req())).status).toBe(status);
  }
  expect(m.rpc).not.toHaveBeenCalled();
});
it("refuses an expiration on a day the market is closed",async()=>{
  auth(true);
  const fields={symbol:"AAAA",premium:1,contracts:1,strike:10,expiration:"2027-01-01",meeting_date:"2026-12-29",earnings_trade:false,roi_percent:null,notes:""};
  expect((await POST(req({action:"add",words:"",key:"00000000-0000-4000-8000-000000000001",fields}))).status).toBe(400);
  expect(m.rpc).not.toHaveBeenCalled();
});
it("locks edits, restricts privileges and audits in the mutation function",()=>{
  const sql=readFileSync("supabase/migrations/20270222120000_rockwell_journal.sql","utf8");
  expect(sql.match(/enable row level security/g)).toHaveLength(3);
  for(const clause of ["security definer","for update","on conflict(client_key) do nothing","old_row.version is distinct from","insert into public.rockwell_journal_log","from public, anon, authenticated","to service_role"])expect(sql).toContain(clause);
  expect(sql).not.toMatch(/create policy|chat_accounts|auth\./i);
});
