import {useEffect,useRef,useState} from "react";
import {credit,estimatedRate,position,type Trade,type Terms} from "@/lib/rockwell/journal";
import type {Reading} from "@/lib/rockwell/readTrade";
import type {Market} from "@/lib/rockwell/market";
import {day,Dialog,Impact,money,reference,request,today,type Write} from "./common";
import Mic from "./Mic";
import s from "./Journal.module.css";

const labels={symbol:"Stock",strike:"Strike",expiration:"Expires",premium:"Premium per share",contracts:"Contracts",meeting_date:"Meeting date",roi_percent:"Yearly rate (%)",earnings_trade:"Earnings trade",notes:"Notes"};
type Field=keyof typeof labels;
type Values=Record<Field,string>;
type Heard=Reading&{market:Market};
type Card={key:string;values:Values;manual:Partial<Values>;heard?:Heard;saved?:boolean};
type Draft={words:string;text:string;cards:Card[]};
const empty:Draft={words:"",text:"",cards:[]};
function card(t?:Trade|Heard,old?:Card):Card{
  if(old?.saved)return old;
  const values={
    symbol:t?.symbol??"",strike:String(t?.strike??""),premium:String(t?.premium??""),expiration:t?.expiration??"",
    contracts:String(t?.contracts??1),earnings_trade:t?.earnings_trade?"yes":"no",roi_percent:String(t?.roi_percent??""),
    meeting_date:t&&"meeting_date" in t?t.meeting_date:today(),notes:t?.notes??"",...old?.manual
  };
  return {key:old?.key??crypto.randomUUID(),manual:old?.manual??{},values,heard:t&&"market" in t?t:undefined};
}
// A later sentence may cause the reader to change the order of the puts.
// Match unchanged terms before falling back to the original reading order.
function mergeCards(trades:Heard[],cards:Card[]){
  const remaining=new Set(cards);
  const matches=trades.map(t=>{
    const match=cards.find(c=>remaining.has(c)&&c.heard?.symbol===t.symbol&&
      c.heard.strike===t.strike&&c.heard.expiration===t.expiration);
    if(match) remaining.delete(match);
    return match;
  });
  const next=trades.map((t,i)=>{
    const match=matches[i]??[...remaining].find(c=>c.heard?.symbol===t.symbol)??[...remaining][0];
    if(match) remaining.delete(match);
    return card(t,match);
  });
  return next.length||cards.length?[...next,...remaining]:[card()];
}
function terms(v:Values):Terms|null{
  if(!/^[A-Z][A-Z.\-]{0,9}$/.test(v.symbol)||!(+v.strike>0)||!v.expiration||!v.meeting_date||v.expiration<v.meeting_date||
     !v.premium||+v.premium<0||!Number.isInteger(+v.contracts)||+v.contracts<1||+v.contracts>1000)return null;
  return {...v,strike:+v.strike,contracts:+v.contracts,premium:+v.premium,earnings_trade:v.earnings_trade==="yes",roi_percent:v.roi_percent?+v.roi_percent:null};
}
function Fields({c,update,rows,edit}:{c:Card;update:(patch:Partial<Values>)=>void;rows:Trade[];edit?:Trade}){
  const {values:v,heard:h}=c;
  const trade=terms(v);
  const market=h?.market;
  const same=h&&v.symbol===h.symbol&&+v.strike===h.strike&&v.expiration===h.expiration;
  function issue(field:Field){
    if(!v[field] && !["notes","roi_percent"].includes(field)) return "Please fill this in.";
    if(field==="expiration"&&v.expiration<v.meeting_date) return "Expires before the meeting.";
    if(field==="premium"&&same&&market?.warning&&!c.manual.premium) return market.warning;
    if(field==="strike"&&same&&market?.found===false) return "No such contract. Check the strike and expiration.";
    if(field==="symbol" && !/^[A-Z][A-Z.\-]{0,9}$/.test(v.symbol)) return "Check the stock symbol.";
    if(field==="strike" && +v.strike<=0) return "Enter a positive strike.";
    if(field==="premium" && +v.premium<0) return "Enter zero or more.";
    if(field==="contracts" && (!Number.isInteger(+v.contracts)||+v.contracts<1||+v.contracts>1000)) return "Use 1 to 1,000 whole contracts.";
    if(!h||field==="meeting_date"||field==="notes"||field in c.manual) return "";
    const reason=h.unsure.find(u=>u.field===field)?.reason;
    if(field==="premium"&&reason&&h.evidence.premium&&h.premium!=null&&market?.option!=null&&same)
      return "I heard “"+h.evidence.premium+"”. I wrote "+money(h.premium)+". This put last traded at "+money(market.option)+". "+reason;
    return reason??"";
  }
  const keys=Object.keys(labels) as Field[];
  const first=keys.find(k=>issue(k));
  const root=useRef<HTMLDivElement>(null);
  useEffect(()=>{
    const el=root.current;
    if(el && el.closest("dialog")?.querySelector("[data-fields]")===el)
      el.querySelector<HTMLElement>("[data-check],input")?.focus();
  },[]);
  return <div ref={root} data-fields>
    <h3>{trade?"Sell "+trade.contracts+" "+trade.symbol+" "+money(trade.strike)+" put"+(trade.contracts===1?"":"s")+", expires "+day(trade.expiration,true)+", for "+money(trade.premium)+".":v.symbol&&+v.strike>0&&v.expiration&&!v.premium?v.symbol+" "+money(+v.strike)+" put, expires "+day(v.expiration,true)+". What does it pay?":"Check the trade details"}</h3>
    {h?.company&&v.symbol===h.symbol&&<p>{h.company}</p>}
    {h?.unsure.filter(u=>u.field==="company").map((u,i)=><p className={s.check} key={i}>{u.reason}</p>)}
    <div className={s.fields}>
      {keys.map(k=>{
        const props={"aria-label":labels[k],"data-check":first===k?"true":undefined,value:v[k],
          placeholder:k==="roi_percent"&&trade?"About "+Math.round(estimatedRate(trade.strike,trade.premium,v.meeting_date,trade.expiration)):undefined,
          onChange:(e:{target:{value:string}})=>update({[k]:k==="symbol"?e.target.value.toUpperCase():e.target.value})};
        return <label key={k}>{labels[k]}
          {k==="notes"?<textarea {...props} rows={4}/>:k==="earnings_trade"?<select {...props}><option value="yes">Yes</option><option value="no">No</option></select>:
            <input {...props} inputMode={["strike","premium","roi_percent"].includes(k)?"decimal":undefined} type={k==="symbol"?"text":k==="meeting_date"||k==="expiration"?"date":"number"} step={k==="contracts"?1:"any"}/>}
          {issue(k)&&<small className={s.check}>{issue(k)}</small>}
          {k==="premium"&&!v.premium&&same&&market?.option!=null&&<button onClick={e=>{e.preventDefault();update({premium:String(market.option)});}}>Use the last trade, {money(market.option)}</button>}
        </label>;
      })}
    </div>
    {market&&same&&<div>
      <p>{market.price?v.symbol+" is at "+money(market.price)+". ":"Price not available. "}
        {market.option?"This put last traded at "+money(market.option)+".":market.found?"Contract found.":market.found===false?"No such contract.":"Contract check unavailable."}</p>
      {market.choices?.map(o=><button key={o.expiration+":"+o.strike} onClick={()=>update({expiration:o.expiration,strike:String(o.strike)})}>{money(o.strike)} · {day(o.expiration)}</button>)}
    </div>}
    {h&&!same&&<p>Market check applies only to the original terms.</p>}
    {trade&&<><h3>You collect {money(credit(trade))}</h3>
      {(!edit||edit.status==="open"||edit.status==="planned")&&<Impact p={position(rows.filter(r=>r.id!==edit?.id),v.symbol)} puts={[trade]}/>}</>}
  </div>;
}

export default function Entry({user,rows,edit,write,close}:{user:string;rows:Trade[];edit?:Trade;write:Write;close:()=>void}){
  const storage="rockwell-draft:"+user;
  const [draft,set]=useState<Draft>(()=>{
    if(edit)return {...empty,cards:[card(edit)]};
    try{return JSON.parse(localStorage.getItem(storage)||"null")??empty;}catch{return empty;}
  });
  const {words,cards,text}=draft;
  const [capture,show]=useState(!cards.length&&!edit);
  const [typing,type]=useState(!!text);
  const [busy,wait]=useState("");
  const [recording,active]=useState(false);
  const [error,fail]=useState("");
  const [confirm,ask]=useState("");
  const stopMic=useRef<(()=>void)|null>(null);
  const [duplicate,warn]=useState("");
  const listening=useRef<AbortController|null>(null);
  const alive=useRef(true);
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;listening.current?.abort();};
  },[]);
  const dirty=!!(text||words||recording||busy||cards.some(c=>!c.saved&&(!edit||Object.keys(c.manual).length)));
  function store(next:Draft){
    set(next);
    if(!edit)try{
      if(next===empty)localStorage.removeItem(storage);
      else localStorage.setItem(storage,JSON.stringify(next));
    }catch{fail("This device couldn't keep a draft.");}
  }
  function reset(){
    store(empty);show(true);type(false);ask("");warn("");fail("");
  }
  function update(i:number,patch:Partial<Values>){
    warn("");
    store({...draft,cards:cards.map((c,j)=>i!==j?c:{...c,values:{...c.values,...patch},manual:{...c.manual,...patch}})});
  }
  async function listen(blob?:Blob){
    if(!alive.current)return;
    fail("");wait("listen");warn("");
    const controller=new AbortController();
    listening.current=controller;
    const form=new FormData();
    form.set("words",words);
    if(blob)form.set("file",blob);else form.set("text",text);
    try{
      const data=await request<{words:string;trades:Heard[];error?:string}>("/listen",{method:"POST",body:form,signal:controller.signal});
      if(controller.signal.aborted)return;
      const next=mergeCards(data.trades,cards);
      if(data.error)fail(data.error);
      store({words:data.words,text:"",cards:next});
      show(false);type(false);
    }catch(e){
      if(!controller.signal.aborted){fail((e as Error).message);type(true);}
    }finally{listening.current=null;wait("");}
  }
  async function save(c:Card){
    const fields=terms(c.values);
    if(!fields||busy)return;
    if(duplicate!==c.key&&rows.some(t=>t.id!==edit?.id&&t.symbol===fields.symbol&&t.meeting_date===fields.meeting_date&&t.strike===fields.strike&&t.expiration===fields.expiration)){
      warn(c.key);return;
    }
    wait(c.key);fail("");
    try{
      await write(edit?{action:"edit",fields,rows:[reference(edit)]}:{action:"add",fields:{...fields,company:fields.symbol===c.heard?.symbol?c.heard.company:null},words,key:c.key});
      const next=cards.map(t=>t===c?{...c,saved:true}:t);
      if(next.every(t=>t.saved)){store(empty);close();}
      else store({...draft,cards:next});
    }catch(e){fail((e as Error).message);}finally{wait("");}
  }
  return <Dialog title={edit?"Edit trade":"Add a trade"} close={()=>{
    if(recording)stopMic.current?.();
    if(!busy||busy==="listen")dirty?ask("close"):close();
  }}>
    {confirm?<div><h3>Discard unsaved changes?</h3><button onClick={()=>{listening.current?.abort();reset();if(confirm==="close")close();}}>Discard</button>
      <button onClick={()=>ask("")}>Keep editing</button></div>:<>
      {error&&<p role="alert">{error}</p>}
      {busy==="listen"?<div role="status" className={s.skeleton}>Filling it in...</div>:capture?<div>
        {!typing&&<Mic stopFromPanel={stopMic} send={listen} active={active} refused={()=>{fail("Allow microphone access in your browser’s site settings, or type below.");type(true);}}/>}
        {!recording&&(typing?<><label>Trade details<textarea value={text} rows={5} onChange={e=>store({...draft,text:e.target.value})}/></label>
          <button disabled={!text.trim()} onClick={()=>listen()}>Fill it in</button>
          <button onClick={()=>{store({...draft,cards:cards.length?cards:[card()],words:[words,text].filter(Boolean).join("\n"),text:""});show(false);}}>Enter fields by hand</button>
          <button disabled={!!text} onClick={()=>type(false)}>Use microphone</button></>:<button className={s.link} onClick={()=>type(true)}>Type instead</button>)}
        {!recording&&cards.length>0&&<button disabled={!!text} onClick={()=>show(false)}>Back to review</button>}
      </div>:<>
        {cards.map((c,i)=>c.saved?<p key={c.key}>{c.values.symbol} saved</p>:<section key={c.key} inert={!!busy}>
          <Fields c={c} rows={rows} edit={edit} update={patch=>update(i,patch)}/>
          {(words||edit?.raw_transcript)&&<details><summary>Words as heard</summary><p>{words||edit?.raw_transcript}</p>
            {c.heard&&Object.entries(c.heard.evidence).map(([k,v])=>v&&<p key={k}>{labels[k as Field]} · {v}</p>)}</details>}
          {duplicate===c.key&&<p role="alert">This meeting already has that stock, strike and expiration. Save another?</p>}
          <button className={s.primary} disabled={!!busy||!terms(c.values)} onClick={()=>save(c)}>{busy===c.key?"Saving...":duplicate===c.key?"Save anyway":edit?"Save changes":"Save trade"}</button>
        </section>)}
        {!edit&&<><button disabled={!!busy} onClick={()=>show(true)}>Add more</button><button disabled={!!busy} onClick={()=>ask("reset")}>Start over</button></>}
      </>}
    </>}
  </Dialog>;
}
