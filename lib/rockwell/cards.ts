import type {Trade} from "./journal";
import type {Market} from "./market";
import type {Reading} from "./readTrade";

export type Field="symbol"|"strike"|"expiration"|"premium"|"contracts"|"earnings_trade"|"roi_percent"|"meeting_date"|"notes";
export type Values=Record<Field,string>;
export type Heard=Reading&{market:Market};
export type Card={key:string;values:Values;manual:Partial<Values>;heard?:Heard;saved?:boolean};

export function card(today:string,t?:Trade|Heard,old?:Card):Card{
  if(old?.saved)return old;
  const values={
    symbol:t?.symbol??"",strike:String(t?.strike??""),premium:String(t?.premium??""),expiration:t?.expiration??"",
    contracts:String(t?.contracts??1),earnings_trade:t?.earnings_trade?"yes":"no",roi_percent:String(t?.roi_percent??""),
    meeting_date:t&&"meeting_date" in t?t.meeting_date:today,notes:t?.notes??"",...old?.manual
  };
  return {key:old?.key??crypto.randomUUID(),manual:old?.manual??{},values,heard:t&&"market" in t?t:undefined};
}
// A later sentence may cause the reader to change the order of the puts.
// Match unchanged terms before falling back to the original reading order.
export function mergeCards(trades:Heard[],cards:Card[],today:string){
  const remaining=new Set(cards);
  const matches=trades.map(t=>{
    const match=cards.find(c=>remaining.has(c)&&c.heard?.symbol===t.symbol&&
      c.heard.strike===t.strike&&c.heard.expiration===t.expiration);
    if(match) remaining.delete(match);
    return match;
  });
  const next=trades.map((t,i)=>{
    // A card filled in by hand is its own trade. Only words about the same stock may join it.
    const match=matches[i]??[...remaining].find(c=>(c.heard?.symbol??c.values.symbol)===t.symbol)
      ??[...remaining].find(c=>c.heard||!c.values.symbol||!t.symbol);
    if(match) remaining.delete(match);
    return card(today,t,match);
  });
  return next.length||cards.length?[...next,...remaining]:[card(today)];
}
