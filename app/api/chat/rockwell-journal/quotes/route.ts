import {NextRequest} from "next/server";
import {journalRoute,table,json,pages} from "@/lib/rockwell/server";
import {sharedQuotes} from "@/lib/rockwell/market";
export function GET(req:NextRequest){
  return journalRoute(req,false,async ({db})=>{
    const rows=await pages<{symbol:string}>((a,b)=>db.from(table).select("symbol").is("deleted_at",null)
      .in("status",["planned","open","assigned"]).order("id").range(a,b));
    return json(await sharedQuotes([...new Set(rows.map(t=>t.symbol))]));
  });
}
