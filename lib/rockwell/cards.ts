import type {Trade} from "./journal";
import type {Market} from "./market";
import type {Reading} from "./readTrade";

export type Field="symbol"|"side"|"strike"|"expiration"|"premium"|"contracts"|"earnings_trade"|"roi_percent"|"meeting_date"|"notes";
export type Values=Record<Field,string>;
export type Heard=Reading&{market:Market};
export type Card={key:string;values:Values;manual:Partial<Values>;heard?:Heard;saved?:boolean};

export function card(today:string,t?:Trade|Heard,old?:Card):Card{
  if(old?.saved)return old;
  const values={
    symbol:t?.symbol??"",side:t?.side??"put",strike:String(t?.strike??""),premium:String(t?.premium??""),expiration:t?.expiration??"",
    contracts:String(t?.contracts??1),earnings_trade:t?.earnings_trade?"yes":"no",roi_percent:String(t?.roi_percent??""),
    meeting_date:t&&"meeting_date" in t?t.meeting_date:today,notes:t?.notes??"",...old?.manual
  };
  return {key:old?.key??crypto.randomUUID(),manual:old?.manual??{},values,heard:t&&"market" in t?t:undefined};
}
const same=(c:Card,t:Heard)=>c.values.symbol===t.symbol&&c.values.side===t.side&&Number(c.values.strike)===t.strike&&c.values.expiration===t.expiration;
/** Nothing typed on the card says otherwise. */
const fits=({values:v,manual}:Card,t:Heard)=>(!manual.side||manual.side===t.side)&&(!v.symbol||!t.symbol||v.symbol===t.symbol)&&
  (!v.strike||t.strike==null||Number(v.strike)===t.strike)&&(!v.expiration||!t.expiration||v.expiration===t.expiration);
// A later sentence may cause the reader to change the order of the trades.
// Match unchanged terms before falling back to the original reading order.
export function mergeCards(trades:Heard[],cards:Card[],today:string){
  const remaining=new Set(cards);
  const matches=trades.map(t=>{
    const match=cards.find(c=>remaining.has(c)&&c.heard?.symbol===t.symbol&&c.heard.side===t.side&&
      c.heard.strike===t.strike&&c.heard.expiration===t.expiration);
    if(match) remaining.delete(match);
    return match;
  });
  const next=trades.map((t,i)=>{
    // A saved card, or one filled in by hand, is its own trade. Different words may not disappear into it.
    const left=[...remaining];
    const match=matches[i]??left.find(c=>c.heard&&!c.saved&&c.heard.symbol===t.symbol&&c.heard.side===t.side)
      ??left.find(c=>c.saved?same(c,t):!c.heard&&fits(c,t))
      ??left.find(c=>c.heard&&!c.saved&&c.heard.symbol===t.symbol)??left.find(c=>c.heard&&!c.saved);
    if(match) remaining.delete(match);
    return card(today,t,match);
  });
  return next.length||cards.length?[...next,...remaining]:[card(today)];
}
