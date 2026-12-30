import {after,NextRequest} from "next/server";
import {journalRoute,table,json,pages,command,change,chart,unavailable} from "@/lib/rockwell/server";

const columns="id,version,created_at,side,called_by,symbol,meeting_date,strike,expiration,premium,contracts,status,earnings_trade,roi_percent,put_exit_price,close_price,closed_at,close_notes,locked_profit,profit_locked_price,profit_locked_at,settlement_source,notes";
export function GET(req:NextRequest){
  return journalRoute(req,false,async ({db,admin,actor})=>{
    const [trades,meetings]=await Promise.all([
      pages((a,b)=>db.from(table).select(columns+(admin?",raw_transcript":"")).is("deleted_at",null).order("id").range(a,b)),
      pages((a,b)=>db.from("rockwell_journal_meetings").select("meeting_date,recording_url,updated_at").order("meeting_date").range(a,b))
    ]);
    return json({trades,meetings,admin,user:admin?actor:undefined});
  });
}
export function POST(req:NextRequest){
  return journalRoute(req,true,async ({db,actor})=>{
    const parsed=command.safeParse(await req.json().catch(()=>null));
    if(!parsed.success) return json({error:"Check the dates, amounts and other fields."},400);
    const {data,error}=await change(db,actor,parsed.data);
    if(error){
      if(error.message.includes("journal_conflict")) return json({error:"Someone changed this entry. Reload to check the latest version."},409);
      if(error.message.includes("journal_uncovered")) return json({error:"An open call needs its shares: 100 for each contract, from the day after their put expires. Check the shares held and the calls still open."},400);
      if(error.message.includes("journal_undo")) return json({error:"Undo this result first, then change it."},400);
      if(error.message.includes("journal_date")) return json({error:"That day hasn't come yet."},400);
      return error.code==="23514"?json({error:"Check the dates and amounts for this trade."},400):unavailable();
    }
    if(parsed.data.action==="add" && data?.[0] && !data[0].retry){
      after(async()=>{await chart(db,actor,data[0].id,true).catch(()=>null);});
    }
    return json({rows:data});
  });
}
