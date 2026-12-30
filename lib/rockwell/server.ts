import {NextRequest, NextResponse} from "next/server";
import {z} from "zod/v4";
import {requireChatUser} from "@/lib/chatAuth";
import {rockwellRoomAccess} from "@/lib/chatAccess";
import {isChatAdmin} from "@/lib/chatRole";
import {createChatAdminClient,requestOriginAllowed} from "@/lib/chatAdmin";
import {polygonFetch} from "@/lib/polygon-api";
import {marketClosed} from "./calendar";

export const table="rockwell_journal_trades";
export type DB=NonNullable<ReturnType<typeof createChatAdminClient>>;
export const json=(body:unknown,status=200)=>NextResponse.json(body,{status,headers:{"Cache-Control":"private, no-store"}});
export const missing=()=>json({error:"Not found"},404);
export const unavailable=()=>json({error:"The journal is unavailable. Try again."},503);
type Access={db:DB;admin:boolean;actor:string};
export async function journalRoute(req:NextRequest,write:boolean,work:(access:Access)=>Promise<Response>){
  try {
    const auth=await requireChatUser(req,undefined,{fresh:true});
    if(!auth.ok) return auth.status===503 ? unavailable():missing();
    const admin=isChatAdmin(auth);
    if(!admin && (write || !rockwellRoomAccess(auth.access))) return missing();
    if(write && !requestOriginAllowed(req)) return json({error:"Please reopen the journal."},403);
    const db=createChatAdminClient();
    return db ? await work({db,admin,actor:auth.user.id}) : unavailable();
  } catch {return unavailable();}
}
export async function pages<T>(read:(from:number,to:number)=>PromiseLike<{data:unknown;error:unknown}>){
  const rows:T[]=[];
  for(;;){
    const {data,error}=await read(rows.length,rows.length+499);
    if(error || !Array.isArray(data)) throw Error("read");
    rows.push(...data);
    if(data.length<500) return rows;
  }
}
const date=z.iso.date();
const price=z.number().min(0).lt(100000000).refine(n=>Number(n.toFixed(4))===n);
const fields=z.object({
  side:z.enum(["put","call"]).default("put"),
  meeting_date:date,symbol:z.string().regex(/^[A-Z][A-Z.\-]{0,9}$/),company:z.string().max(200).nullable().optional(),
  expiration:date,strike:price.refine(n=>n>0),premium:price,contracts:z.int().min(1).max(1000),
  earnings_trade:z.boolean(),roi_percent:z.number().nullable(),notes:z.string().max(32000)
}).refine(t=>t.expiration>=t.meeting_date&&!marketClosed(t.expiration));
const rows=z.array(z.object({id:z.int().positive(),version:z.int().positive()})).min(1);
export const command=z.discriminatedUnion("action",[
  z.object({action:z.literal("add"),fields,key:z.uuid(),words:z.string().max(32000)}),
  z.object({action:z.literal("edit"),fields,rows:rows.length(1)}),
  z.object({action:z.enum(["expired","assigned","reopen","remove","undo"]),rows:rows.length(1)}),
  z.object({action:z.literal("called"),rows:rows.length(1),date}),
  z.object({action:z.literal("buyback"),rows:rows.length(1),price,date}),
  z.object({action:z.literal("sell"),rows,price,date,notes:z.string().max(32000)}),
  z.object({action:z.literal("recording"),meeting_date:date,updated_at:z.iso.datetime({offset:true}).nullable(),
    recording_url:z.url({protocol:/^https$/}).regex(/^https:\/\/\S+$/).nullable()})
]);
export function change(db:DB,actor:string,payload:unknown){
  return db.rpc("change_rockwell_journal",{actor_id:actor,command:payload});
}
export type Bar={t:number;o:number;c:number;h:number;l:number};
export async function chart(db:DB,actor:string,id:number,tryAgain:boolean){
  const {data:t,error}=await db.from(table).select("id,version,symbol,meeting_date,chart_bars").eq("id",id).is("deleted_at",null).maybeSingle();
  if(error) throw Error("chart");
  if(!t || t.chart_bars || !tryAgain) return t;
  try {
    const from=new Date(Date.parse(t.meeting_date)-65*86400000).toISOString().slice(0,10);
    const {results}=await polygonFetch<{results?:Bar[]}>("/v2/aggs/ticker/"+t.symbol+"/range/4/hour/"+from+"/"+t.meeting_date+"?adjusted=false&sort=asc&limit=50000");
    const bars=results?.filter(b=>[b.t,b.o,b.c,b.h,b.l].every(Number.isFinite));
    if(bars?.length){
      const saved=await change(db,actor,{action:"chart",rows:[{id,version:t.version}],bars});
      if(!saved.error) t.chart_bars=bars;
    }
  } catch { /* Leave empty for the next admin visit. */ }
  return t;
}
