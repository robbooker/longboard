import {requestOriginAllowed} from "@/lib/chatAdmin";
import {NextRequest} from "next/server";
import {journalRoute,json,chart,missing} from "@/lib/rockwell/server";
export function GET(req:NextRequest){
  return journalRoute(req,false,async ({db,actor,admin})=>{
    const id=Number(req.nextUrl.searchParams.get("id"));
    if(!Number.isSafeInteger(id)||id<=0) return missing();
    const row=await chart(db,actor,id,admin && requestOriginAllowed(req));
    return row?json({bars:row.chart_bars}):missing();
  });
}
