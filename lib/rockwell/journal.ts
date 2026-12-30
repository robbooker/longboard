export type Side = "put" | "call";
export type Terms = {
  side: Side;
  symbol: string; meeting_date: string; expiration: string; strike: number; premium: number;
  contracts: number; earnings_trade: boolean; roi_percent: number | null; notes: string;
};
export type Trade = Terms & {
  id: number; version: number; status: "planned" | "open" | "expired" | "assigned" | "closed" | "called";
  close_price: number | null; closed_at: string | null; close_notes: string | null;
  put_exit_price: number | null; locked_profit: number | null; raw_transcript?: string | null;
  profit_locked_price?: number | null; profit_locked_at?: string | null;
  settlement_source: "manual" | "expiration_close" | null;
  /** Shares sold because a call took them: that call. */
  called_by?: number | null;
  created_at?: string;
};
export type Quotes = Record<string, {price: number; time: number}>;
export const pending = (t: Trade) => t.status === "planned" || t.status === "open";
export const shares = (t: Terms) => t.contracts * 100;
// Keep all four decimals through multiplication, sales and aggregation. Convert only for display.
const ticks = (n: number) => BigInt(Math.round(n * 10000));
const dollars = (n: bigint) => Number(n) / 10000;
const sum = <T>(rows: T[], f: (row: T) => bigint) => rows.reduce((v,t) => v + f(t), BigInt(0));
const creditTicks = (t: Terms) => ticks(t.premium) * BigInt(shares(t));
const capital = (t: Terms) => ticks(t.strike) * BigInt(shares(t));
const cost = (t: Terms) => capital(t) - creditTicks(t);
export const credit = (t: Terms) => dollars(creditTicks(t));
export const difference = (a:number,b:number) => dollars(ticks(a)-ticks(b));
export const breakEven = (t: Terms) => difference(t.strike,t.premium);
export function estimatedRate(strike:number,premium:number,meeting:string,expiration:string) {
  const days=1+(Date.parse(expiration)-Date.parse(meeting))/86400000;
  return premium/strike*36500/days;
}
export const rate = (t: Terms) => t.roi_percent ?? estimatedRate(t.strike,t.premium,t.meeting_date,t.expiration);
export const settlement = (side: Side, strike: number, close: number) =>
  side === "call" ? (close > strike ? "called" : "expired") : close > strike ? "expired" : "assigned";
const isPut = (t: Terms) => t.side === "put";
export function meetingTotals(rows: Terms[]) {
  return {credit: dollars(sum(rows, creditTicks)), capital: dollars(sum(rows.filter(isPut), capital))/2};
}
export const resultDate = (t:Trade) => t.closed_at ?? t.expiration;
function resultTicks(t: Trade) {
  if (t.locked_profit != null) return ticks(t.locked_profit);
  if (t.status === "closed") return ticks(t.close_price!) * BigInt(shares(t)) - cost(t);
  return creditTicks(t) - ticks(t.put_exit_price ?? 0) * BigInt(shares(t));
}
export const finished = (t:Trade) => t.status === "closed" || t.status === "expired" || t.status === "called";
export const result = (t:Trade) => finished(t) ? dollars(resultTicks(t)) : null;

// An early assignment brings the shares before the expiration date.
// The oldest go to a call first, as in change_rockwell_journal. As text, a time keeps every digit it has.
const order = (a:string,b:string) => a<b ? -1 : a>b ? 1 : 0;
const oldest = (a:Trade,b:Trade) => order(a.expiration,b.expiration) || order(a.created_at??"",b.created_at??"") || a.id-b.id;
const contracts = (rows: Trade[]) => rows.reduce((n,t)=>n+t.contracts,0);
const arrived = (t:Trade) => t.closed_at && t.closed_at<t.expiration ? t.closed_at : t.expiration;
function holding(lots: Terms[], earned: bigint) {
  const count = lots.reduce((n,t)=>n+shares(t),0);
  const total = sum(lots,cost);
  return {count, basis: count ? dollars(total)/count : null, even: count ? dollars(total-earned)/count : null};
}
export function position(history: Trade[], symbol: string, price?: number) {
  const rows = history.filter(t=>t.symbol===symbol);
  const lots = rows.filter(t=>t.status==="assigned");
  const open = rows.filter(pending);
  const puts = open.filter(isPut), calls = open.filter(t=>!isPut(t));
  const past = rows.filter(finished).sort((a,b)=>resultDate(a).localeCompare(resultDate(b)) || a.id-b.id);
  // Shares are sold while the market is open and assigned after it closes. Only shares sold on the
  // day they came must have come first.
  const events = rows.filter(t=>t.status==="assigned" || t.status==="closed").flatMap(t=>[
    {t,day:arrived(t),step:t.closed_at && t.closed_at<=t.expiration ? 0 : 2,delta:shares(t)},
    ...(t.closed_at ? [{t,day:t.closed_at,step:1,delta:-shares(t)}] : [])
  ]).sort((a,b)=>a.day.localeCompare(b.day) || a.step-b.step);
  let start = "", count = 0, run = new Set<number>();
  for (const e of events) {
    if (!count) { start=e.day; run=new Set(); }
    count+=e.delta;
    run.add(e.t.id);
  }
  const included = past.filter(t=>count && (t.status==="closed" ? run.has(t.id) :
    t.status==="called" ? rows.some(lot=>lot.called_by===t.id && run.has(lot.id)) : resultDate(t)>start));
  const earned=sum(included,resultTicks);
  const value=price==null ? null : ticks(price)*BigInt(count);
  /** Contracts that could still be sold against the shares, expiring that day. As in rockwell_journal_covered. */
  const room = (day: string, from = lots) => Math.min(...[day,...calls.map(t=>t.expiration).filter(d=>d>day)]
    .map(d=>contracts(from.filter(t=>t.expiration<d))-contracts(calls.filter(t=>t.expiration<=d))));
  /** Whether a lot can go without leaving an open call short. */
  const spare = (lot: Trade) => !calls.length || room("",lots.filter(t=>t.id!==lot.id))>=0;
  const free = room("9999-12-31");
  return {symbol, lots, puts, calls, room, spare, free, past, included, price, ...holding(lots,earned),
    value:value==null?null:dollars(value), gain:value==null?null:dollars(value-sum(lots,cost)),
    scenario(next: Terms[]) {
      return {expires:holding(lots,earned+sum(next,creditTicks)), assigned:holding([...lots,...next],earned)};
    },
    call(t: Terms) {
      // Written out as it would be recorded, so what is shown is what comes.
      const outcome = (rows: Trade[]) => { const {count,basis,even} = position(rows,symbol); return {count,basis,even}; };
      const id = "id" in t ? t.id as number : 0;
      const ended = {...lots[0],...t,id,settlement_source:null,closed_at:null};
      let left = t.contracts, next = 0, sale = BigInt(0);
      const others = history.filter(r=>r.id!==id);
      const after = [...others].sort(oldest).flatMap(lot=>{
        const gone = lot.symbol===symbol && lot.status==="assigned" && lot.expiration<t.expiration ? Math.min(left,lot.contracts) : 0;
        if (!gone) return [lot];
        left -= gone;
        const sold: Trade = {...lot,contracts:gone,status:"closed",closed_at:t.expiration,close_price:t.strike,called_by:id};
        sale += resultTicks(sold);
        return gone<lot.contracts ? [sold,{...lot,id:--next,contracts:lot.contracts-gone}] : [sold];
      });
      return {
        expires: outcome([...others,{...ended,status:"expired"}]),
        called: outcome([...after,{...ended,status:"called",closed_at:t.expiration}]),
        total: dollars(earned+creditTicks(t)+sale)
      };
    }
  };
}
export type Position = ReturnType<typeof position>;
export function finishedTotals(rows: Trade[]) {
  const over = rows.filter(t=>t.status==="expired" || t.status==="called");
  const puts = over.filter(isPut), calls = over.filter(t=>!isPut(t));
  const sold = rows.filter(t=>t.status==="closed");
  const putsResult = sum(puts,resultTicks);
  const callsResult = sum(calls,resultTicks);
  const salesResult = sum(sold,resultTicks);
  return {
    puts: puts.length, calls: calls.length, sold: sold.length,
    putsResult: dollars(putsResult), callsResult: dollars(callsResult), salesResult: dollars(salesResult),
    total: dollars(putsResult+callsResult+salesResult)
  };
}
export function portfolio(rows: Trade[], quotes: Quotes) {
  const positions = Array.from(new Set(rows.map(t=>t.symbol)),s=>position(rows,s,quotes[s]?.price));
  const held=positions.filter(p=>p.count);
  const open=rows.filter(pending);
  const puts=open.filter(isPut), calls=open.filter(t=>!isPut(t));
  const lots=rows.filter(t=>t.status==="assigned");
  const available=held.every(p=>p.price!=null);
  const value=available ? sum(lots,t=>ticks(quotes[t.symbol].price)*BigInt(shares(t))) : null;
  const gain=value==null?null:value-sum(lots,cost);
  let kept=BigInt(0);
  const results=rows.filter(finished).sort((a,b)=>resultDate(a).localeCompare(resultDate(b)) || a.id-b.id)
    .map(t=>{const amount=resultTicks(t); kept+=amount; return {t,amount:dollars(amount),running:dollars(kept)};});
  return {positions,held,puts,calls,results,callCredit:dollars(sum(calls,creditTicks)),
    lotCredit:dollars(sum(lots,creditTicks)),
    heldShares:lots.reduce((n,t)=>n+shares(t),0),
    kept:dollars(kept),gain:gain==null?null:dollars(gain),
    value:value==null?null:dollars(value),whole:gain==null?null:dollars(kept+gain),
    contracts:puts.reduce((n,t)=>n+t.contracts,0),credit:dollars(sum(puts,creditTicks)),cash:dollars(sum(puts,capital))};
}
