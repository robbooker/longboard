import {useEffect,useLayoutEffect,useRef,useState,type ReactNode} from "react";
import {pending,shares,type Position,type Terms,type Trade} from "@/lib/rockwell/journal";
import type {Bar} from "@/lib/rockwell/server";
import s from "./Journal.module.css";

export const api="/api/chat/rockwell-journal";
export async function request<T>(path="",init?:RequestInit):Promise<T>{
  const r=await fetch(api+path,{cache:"no-store",...init}).catch(()=>null);
  if(!r) throw Error("Connection lost. Try again when you're online.");
  const data=await r.json().catch(()=>null);
  if(!r.ok||!data) throw Error(data?.error||"Couldn't open the journal. Try again.");
  return data;
}
export const reference=({id,version}:Trade)=>({id,version});
export type Write=(command:unknown)=>Promise<void>;
export const today=()=>new Date().toLocaleDateString("sv-SE",{timeZone:"America/New_York"});
export const money=(v?:number|null)=>v==null?"Price not available":Number(v).toLocaleString("en-US",{style:"currency",currency:"USD",maximumFractionDigits:2});
export const day=(d:string,long=false)=>d?new Date(d).toLocaleDateString("en-US",{timeZone:"UTC",weekday:long?"long":"short",month:"short",day:"numeric",year:long?undefined:"numeric"}):"";
export const outcome=(t:Trade)=>pending(t)?"Open "+t.side:t.status==="called"?"Called away":t.status==="assigned"?"Shares held":t.status==="closed"?"Shares sold":t.put_exit_price!=null?(t.side==="call"?"Call bought back":"Bought back"):t.side==="call"?"Call premium kept":"Premium kept";

export function Gain({n}:{n:number|null}){
  if(n==null) return <>Price not available</>;
  return <strong className={n<0?s.loss:n>0?s.gain:undefined}>{n<0?"−":n>0?"+":""}{money(Math.abs(n))}</strong>;
}
const summary=(h:{count:number;basis:number|null;even:number|null})=>h.count?h.count+" shares, basis "+money(h.basis)+", break-even "+money(h.even):"No shares";
export function CallImpact({p,call}:{p:Position;call:Terms}){
  const {expires,called,total}=p.call(call);
  return <div className={s.impact}>
    <b>What this does to your {p.symbol}</b>
    <p>Now · {summary(p)}</p>
    <p>If it expires · {summary(expires)}</p>
    <p>If they are called away · {shares(call)} shares sold at {money(call.strike)}. {called.count?"You keep "+summary(called):<>No shares left, <Gain n={total}/> since you got them</>}</p>
  </div>;
}
export function Impact({p,puts}:{p:Position;puts:Terms[]}){
  const {expires,assigned}=p.scenario(puts);
  return <div className={s.impact}>
    <b>What this does to your {p.symbol}</b>
    <p>Now · {summary(p)}</p>
    <p>{puts.length>1?"If all expire":"If it expires"} · {summary(expires)}</p>
    <p>If you are assigned · {summary(assigned)}</p>
  </div>;
}
export function Dialog({title,close,children}:{title:string;close:()=>void;children:ReactNode}){
  const ref=useRef<HTMLDialogElement>(null);
  // A layout effect closes it while it is still on the page, so the focus goes back to what opened it.
  useLayoutEffect(()=>{
    const dialog=ref.current!;
    dialog.showModal();
    dialog.querySelector<HTMLElement>("[data-check]")?.focus();
    return ()=>{
      dialog.close();
      if(document.activeElement===document.body)document.querySelector<HTMLElement>("[data-journal]")?.focus({preventScroll:true});
    };
  },[]);
  return <dialog ref={ref} className={s.dialog} aria-label={title} onCancel={e=>{e.preventDefault();close();}}
    // A browser may close it on a second Escape without asking. Show it again, with the question.
    onClose={()=>{if(ref.current?.isConnected&&!ref.current.open){ref.current.showModal();close();}}}>
    <header><h2>{title}</h2><button onClick={close}>Close</button></header>{children}
  </dialog>;
}
export function Chart({trade:t}:{trade:Trade}){
  const [bars,set]=useState<Bar[]|null>(null);
  useEffect(()=>{
    let live=true;
    request<{bars:Bar[]|null}>("/chart?id="+t.id).then(d=>{if(live)set(d.bars??[]);}).catch(()=>{if(live)set([]);});
    return ()=>{live=false;};
  },[t.id,t.version]);
  if(!bars?.length) return <p>{bars?"Chart unavailable.":"Loading chart..."}</p>;
  const low=Math.min(t.strike,...bars.map(b=>b.l)),high=Math.max(t.strike,...bars.map(b=>b.h));
  const y=(v:number)=>132-124*(v-low)/(high-low||1);
  const width=600/bars.length;
  return <figure>
    <svg viewBox="0 0 600 140" role="img" aria-label={t.symbol+" four-hour candles, from "+money(bars[0].o)+" to "+money(bars[bars.length-1].c)+", strike "+money(t.strike)}>
      {bars.map((b,i)=><g key={b.t} transform={"translate("+((i+.5)*width)+" 0)"} stroke={b.c>=b.o?"var(--chat-success)":"var(--chat-error)"}>
        <path d={"M0 "+y(b.h)+"V"+y(b.l)}/><path strokeWidth={width*.7} d={"M0 "+y(b.o)+"V"+y(b.c)}/>
      </g>)}
      <path stroke="currentColor" strokeDasharray="5 4" d={"M0 "+y(t.strike)+"H600"}/>
    </svg>
    <figcaption>4-hour candles · dashed line at {money(t.strike)} strike · {shares(t)} shares</figcaption>
  </figure>;
}
