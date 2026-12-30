import {polygonFetch} from "@/lib/polygon-api";
import {nyDay} from "./calendar";
import type {Reading} from "./readTrade";
import type {Quotes} from "./journal";
type Snapshot={ticker:string;lastTrade?:{p:number;t:number};day?:{c:number};updated:number};
export async function snapshots(symbols:string[]){
  const quotes:Quotes={};
  if(!symbols.length) return quotes;
  const {tickers}=await polygonFetch<{tickers:Snapshot[]}>("/v2/snapshot/locale/us/markets/stocks/tickers?tickers="+symbols.join(","));
  for(const t of tickers){
    const price=t.lastTrade?.p || t.day?.c;
    const time=(t.lastTrade?.p?t.lastTrade.t:t.updated)/1000000;
    if(symbols.includes(t.ticker)&&price && price>0 && Number.isFinite(time) && time>0) quotes[t.ticker]={price,time};
  }
  return quotes;
}
let cache:{key:string;until:number;value:Promise<Quotes>}|undefined;
export function sharedQuotes(symbols:string[]){
  const key=symbols.sort().join(",");
  if(!cache || cache.key!==key || Date.now()>=cache.until)
    cache={key,until:Date.now()+30000,value:snapshots(symbols).catch(()=>({}))};
  return cache.value;
}
type Contract={ticker:string;expiration_date:string;strike_price:number};
export type Market={price?:number;option?:number;found?:boolean;choices?:{strike:number;expiration:string}[];warning?:string};
const contracts=async(query:string)=>(await polygonFetch<{results:Contract[]}>("/v3/reference/options/contracts?"+query)).results;
async function checkContract(t:Reading):Promise<Market>{
  const {symbol,strike,expiration,premium,side}=t;
  if(!symbol||!strike||!expiration) return {};
  const base="underlying_ticker="+symbol+(expiration<nyDay(new Date())?"&expired=true":"")+"&contract_type="+side+"&expiration_date";
  const [contract]=await contracts(base+"="+expiration+"&strike_price="+strike);
  if(!contract){
    const offset=(n:number)=>new Date(Date.parse(expiration)+n*86400000).toISOString().slice(0,10);
    const monday=-((new Date(expiration).getUTCDay()+6)%7);
    const near=await contracts(base+".gte="+offset(monday)+"&expiration_date.lte="+offset(monday+6)+"&limit=1000").catch(()=>[]);
    const choices=near.sort((a,b)=>Number(b.expiration_date===expiration)-Number(a.expiration_date===expiration)
      ||Math.abs(a.strike_price-strike)-Math.abs(b.strike_price-strike)).slice(0,4)
      .map(c=>({strike:c.strike_price,expiration:c.expiration_date}));
    return {found:false,choices};
  }
  const quote=await polygonFetch<{results:{day?:{close:number};last_trade?:{price:number}}}>("/v3/snapshot/options/"+symbol+"/"+encodeURIComponent(contract.ticker)).catch(()=>null);
  const option=quote?.results?.day?.close || quote?.results?.last_trade?.price;
  const off=option!=null && premium!=null && (premium>option*3||option>premium*3);
  return {found:true,option,warning:off?"Check the premium. I read $"+premium+". This "+side+" last traded at $"+option+".":undefined};
}
export async function marketCheck(t:Reading):Promise<Market>{
  if(!t.symbol) return {};
  // A slow price service must not hold up review after dictation.
  const symbol=t.symbol;
  const partial:Market={};
  const stock=snapshots([symbol]).then(q=>{partial.price=q[symbol]?.price;}).catch(()=>null);
  const option=checkContract(t).then(p=>Object.assign(partial,p)).catch(()=>null);
  let timer:ReturnType<typeof setTimeout>|undefined;
  try {
    const deadline=new Promise<void>(resolve=>{timer=setTimeout(resolve,3500);});
    await Promise.race([Promise.all([stock,option]),deadline]);
    return {...partial};
  } finally {
    clearTimeout(timer);
  }
}
