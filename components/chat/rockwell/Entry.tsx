import {useEffect,useRef,useState} from "react";
import {credit,estimatedRate,pending,position,type Trade,type Terms} from "@/lib/rockwell/journal";
import {marketClosed,tradingDay} from "@/lib/rockwell/calendar";
import {card,mergeCards,type Card,type Field,type Heard,type Values} from "@/lib/rockwell/cards";
import {CallImpact,day,Dialog,Impact,money,reference,request,today,type Write} from "./common";
import Mic from "./Mic";
import s from "./Journal.module.css";

const labels:Record<Field,string>={symbol:"Stock",side:"Put or call",strike:"Strike",expiration:"Expires",premium:"Premium per share",contracts:"Contracts",meeting_date:"Meeting date",roi_percent:"Yearly rate (%)",earnings_trade:"Earnings trade",notes:"Notes"};
type Draft={words:string;text:string;cards:Card[]};
const empty:Draft={words:"",text:"",cards:[]};
const sideOf=(v:Values)=>v.side==="call"?"call":"put";
// A draft from before calls existed holds only puts.
const upgrade=(d:Draft):Draft=>({...d,cards:d.cards.map(c=>({...c,values:{...c.values,side:c.values.side??"put"},heard:c.heard&&{...c.heard,side:c.heard.side??"put"}}))});
/** Every contract needs 100 shares that no other open call uses. The server decides: this may be a save it already has. */
function uncovered(v:Values,rows:Trade[],edit?:Trade){
  if(sideOf(v)==="put"||!v.symbol||(edit&&!pending(edit)))return "";
  const {count,room}=position(rows.filter(r=>r.id!==edit?.id),v.symbol);
  const free=room(v.expiration||"9999-12-31");
  if(+v.contracts<=free)return "";
  return !count?"You don't hold "+v.symbol+" shares.":free<=0?"No "+v.symbol+" shares are free for it. Check the open calls and the date.":"Your shares cover "+free+" more contract"+(free===1?"":"s")+".";
}
function terms(v:Values):Terms|null{
  if(!/^[A-Z][A-Z.\-]{0,9}$/.test(v.symbol)||!(+v.strike>0)||!v.expiration||!v.meeting_date||v.expiration<v.meeting_date||marketClosed(v.expiration)||
     !v.premium||+v.premium<0||!Number.isInteger(+v.contracts)||+v.contracts<1||+v.contracts>1000)return null;
  return {...v,side:sideOf(v),strike:+v.strike,contracts:+v.contracts,premium:+v.premium,earnings_trade:v.earnings_trade==="yes",roi_percent:v.roi_percent?+v.roi_percent:null};
}
function Fields({c,update,rows,edit}:{c:Card;update:(patch:Partial<Values>)=>void;rows:Trade[];edit?:Trade}){
  const {values:v,heard:h}=c;
  const side=sideOf(v);
  const trade=terms(v);
  const short=uncovered(v,rows,edit);
  const market=h?.market;
  const same=h&&v.symbol===h.symbol&&side===h.side&&+v.strike===h.strike&&v.expiration===h.expiration;
  function issue(field:Field){
    if(!v[field] && !["notes","roi_percent"].includes(field)) return "Please fill this in.";
    if(field==="expiration"&&v.expiration<v.meeting_date) return "Expires before the meeting.";
    if(field==="expiration"&&marketClosed(v.expiration)) return "The market is closed that day.";
    if(field==="premium"&&same&&market?.warning&&!c.manual.premium) return market.warning;
    if(field==="strike"&&same&&market?.found===false) return "No such contract. Check the strike and expiration.";
    if(field==="symbol" && !/^[A-Z][A-Z.\-]{0,9}$/.test(v.symbol)) return "Check the stock symbol.";
    if(field==="strike" && +v.strike<=0) return "Enter a positive strike.";
    if(field==="premium" && +v.premium<0) return "Enter zero or more.";
    if(field==="contracts"&&short) return short;
    if(field==="contracts" && (!Number.isInteger(+v.contracts)||+v.contracts<1||+v.contracts>1000)) return "Use 1 to 1,000 whole contracts.";
    if(!h||field==="meeting_date"||field==="notes"||field in c.manual) return "";
    const reason=h.unsure.find(u=>u.field===field)?.reason;
    if(field==="premium"&&reason&&h.evidence.premium&&h.premium!=null&&market?.option!=null&&same)
      return "I heard “"+h.evidence.premium+"”. I wrote "+money(h.premium)+". This "+side+" last traded at "+money(market.option)+". "+reason;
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
    <h3>{trade?"Sell "+trade.contracts+" "+trade.symbol+" "+money(trade.strike)+" "+side+(trade.contracts===1?"":"s")+", expires "+day(trade.expiration,true)+", for "+money(trade.premium)+".":v.symbol&&+v.strike>0&&v.expiration&&!v.premium?v.symbol+" "+money(+v.strike)+" "+side+", expires "+day(v.expiration,true)+". What does it pay?":"Check the trade details"}</h3>
    {h?.company&&v.symbol===h.symbol&&<p>{h.company}</p>}
    {h?.unsure.filter(u=>u.field==="company").map((u,i)=><p className={s.check} key={i}>{u.reason}</p>)}
    <div className={s.fields}>
      {keys.map(k=>{
        const props={"aria-label":labels[k],"data-check":first===k?"true":undefined,value:v[k],
          placeholder:k==="roi_percent"&&trade?"About "+Math.round(estimatedRate(trade.strike,trade.premium,v.meeting_date,trade.expiration)):undefined,
          onChange:(e:{target:{value:string}})=>update({[k]:k==="symbol"?e.target.value.toUpperCase():e.target.value})};
        return <label key={k}>{labels[k]}
          {k==="notes"?<textarea {...props} rows={4}/>:k==="side"?<select {...props} value={side}><option value="put">Put</option><option value="call">Call on shares you own</option></select>:k==="earnings_trade"?<select {...props}><option value="yes">Yes</option><option value="no">No</option></select>:
            <input {...props} inputMode={["strike","premium","roi_percent"].includes(k)?"decimal":undefined} type={k==="symbol"?"text":k==="meeting_date"||k==="expiration"?"date":"number"} step={k==="contracts"?1:"any"}/>}
          {issue(k)&&<small className={s.check}>{issue(k)}</small>}
          {k==="premium"&&!v.premium&&same&&market?.option!=null&&<button onClick={e=>{e.preventDefault();update({premium:String(market.option)});}}>Use the last trade, {money(market.option)}</button>}
          {k==="expiration"&&v.expiration&&marketClosed(v.expiration)&&<button onClick={e=>{e.preventDefault();update({expiration:tradingDay(v.expiration)});}}>Use {day(tradingDay(v.expiration))}</button>}
        </label>;
      })}
    </div>
    {market&&same&&<div>
      <p>{market.price?v.symbol+" is at "+money(market.price)+". ":"Price not available. "}
        {market.option?"This "+side+" last traded at "+money(market.option)+".":market.found?"Contract found.":market.found===false?"No such contract.":"Contract check unavailable."}</p>
      {market.choices?.map(o=><button key={o.expiration+":"+o.strike} onClick={()=>update({expiration:o.expiration,strike:String(o.strike)})}>{money(o.strike)} · {day(o.expiration)}</button>)}
    </div>}
    {h&&!same&&<p>Market check applies only to the original terms.</p>}
    {trade&&<><h3>You collect {money(credit(trade))}</h3>
      {(!edit||pending(edit))&&!short&&(side==="call"?<CallImpact p={position(rows.filter(r=>r.id!==edit?.id),v.symbol)} call={trade}/>:
        <Impact p={position(rows.filter(r=>r.id!==edit?.id),v.symbol)} puts={[trade]}/>)}</>}
  </div>;
}

export default function Entry({user,rows,edit,start,write,close}:{user:string;rows:Trade[];edit?:Trade;start?:Partial<Values>;write:Write;close:()=>void}){
  const storage="rockwell-draft:"+user;
  const [draft,set]=useState<Draft>(()=>{
    if(edit)return {...empty,cards:[card(today(),edit)]};
    let kept=empty;
    try{kept=upgrade(JSON.parse(localStorage.getItem(storage)||"null")??empty);}catch{/* Start empty. */}
    if(!start)return kept;
    const blank=card(today());
    return {...kept,cards:[{...blank,values:{...blank.values,...start},manual:{symbol:start.symbol,side:start.side}},...kept.cards]};
  });
  const {words,cards,text}=draft;
  // Opened and closed again without a change: nothing to ask about.
  const [untouched]=useState(start&&cards.length===1?cards[0]:undefined);
  const [capture,show]=useState(!cards.length&&!edit);
  const [typing,type]=useState(!!text);
  const [busy,wait]=useState("");
  const [recording,active]=useState(false);
  const [error,fail]=useState("");
  const [confirm,ask]=useState("");
  const stopMic=useRef<(()=>void)|null>(null);
  const [duplicate,warn]=useState("");
  // A recording that could not be read stays here, so nothing has to be said twice.
  const [unsent,keep]=useState<Blob>();
  const listening=useRef<AbortController|null>(null);
  const alive=useRef(true);
  useEffect(()=>{
    alive.current=true;
    return ()=>{alive.current=false;listening.current?.abort();};
  },[]);
  const dirty=!!(text||words||recording||busy||unsent||cards.some(c=>!c.saved&&c!==untouched&&(!edit||Object.keys(c.manual).length)));
  function store(next:Draft){
    set(next);
    if(!edit)try{
      if(next===empty)localStorage.removeItem(storage);
      else localStorage.setItem(storage,JSON.stringify(next));
    }catch{fail("This device couldn't keep a draft.");}
  }
  function reset(){
    store(empty);keep(undefined);show(true);type(false);ask("");warn("");fail("");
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
      const next=mergeCards(data.trades,cards,today());
      if(data.error)fail(data.error);
      store({words:data.words,text:"",cards:next});
      keep(undefined);show(false);type(false);
    }catch(e){
      if(!controller.signal.aborted){fail((e as Error).message);if(blob)keep(blob);type(true);}
    }finally{listening.current=null;wait("");}
  }
  async function save(c:Card){
    const fields=terms(c.values);
    if(!fields||busy)return;
    if(duplicate!==c.key&&rows.some(t=>t.id!==edit?.id&&t.symbol===fields.symbol&&t.side===fields.side&&t.meeting_date===fields.meeting_date&&t.strike===fields.strike&&t.expiration===fields.expiration)){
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
        {unsent&&!recording&&<button className={s.primary} disabled={!!text} onClick={()=>listen(unsent)}>Send the recording again</button>}
        {!typing&&<Mic stopFromPanel={stopMic} send={listen} active={active} refused={()=>{fail("Allow microphone access in your browser’s site settings, or type below.");type(true);}}/>}
        {!recording&&(typing?<><label>Trade details<textarea value={text} rows={5} onChange={e=>store({...draft,text:e.target.value})}/></label>
          <button disabled={!text.trim()} onClick={()=>listen()}>Fill it in</button>
          <button onClick={()=>{store({...draft,cards:cards.length?cards:[card(today())],words:[words,text].filter(Boolean).join("\n"),text:""});show(false);}}>Enter fields by hand</button>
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
