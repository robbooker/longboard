import {NextRequest} from "next/server";
import {createChatAdminClient} from "@/lib/chatAdmin";
import {polygonFetch} from "@/lib/polygon-api";
import {json,change,table,pages,unavailable} from "@/lib/rockwell/server";
import {ended,nyDay} from "@/lib/rockwell/calendar";
import {settlement,type Trade} from "@/lib/rockwell/journal";
export const maxDuration=300;
export async function GET(req:NextRequest){
  const secret=process.env.CRON_SECRET;
  if(!secret || req.headers.get("authorization")!=="Bearer "+secret) return json({},401);
  const db=createChatAdminClient();
  if(!db) return unavailable();
  const now=new Date();
  const due=await pages<Trade>((a,b)=>db.from(table).select("id,version,side,symbol,expiration,strike")
    .is("deleted_at",null).is("settlement_source",null).in("status",["planned","open"])
    .lte("expiration",nyDay(now)).order("expiration").order("id").range(a,b));
  let settled=0,failed=0,waiting=0;
  const prices=new Map<string,number|undefined>();
  for(const t of due){
    if(!ended(t.expiration,now)) continue;
    const path="/v1/open-close/"+t.symbol+"/"+t.expiration+"?adjusted=false";
    if(!prices.has(path)){
      const quote=await polygonFetch<{from:string;symbol:string;close:number}>(path).catch(()=>null);
      prices.set(path,quote?.from===t.expiration && quote.symbol===t.symbol && Number.isFinite(quote.close) && quote.close>0 ? quote.close:undefined);
    }
    const price=prices.get(path);
    if(price==null){
      // The first evening it may simply be early. By the next morning somebody should know.
      if(t.expiration<nyDay(now)) waiting++;
      continue;
    }
    const {error}=await change(db,"cron",{action:"settle",rows:[{id:t.id,version:t.version}],price,status:settlement(t.side,t.strike,price)});
    if(!error) settled++;
    else if(!error.message.includes("journal_conflict")) failed++;
  }
  return json({settled,failed,waiting},failed||waiting?503:200);
}
