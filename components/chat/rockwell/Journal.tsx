"use client";
import {useCallback,useEffect,useRef,useState,type ReactNode} from "react";
import {breakEven,credit,difference,finished,finishedTotals,meetingTotals,pending,portfolio,rate,result,resultDate,shares,type Quotes,type Trade} from "@/lib/rockwell/journal";
import {CallImpact,Chart,day,Dialog,Gain,Impact,money,outcome,reference,request,today} from "./common";
import {ended} from "@/lib/rockwell/calendar";
import Entry from "./Entry";
import {Icon} from "./Mic";
import type {Values} from "@/lib/rockwell/cards";
import s from "./Journal.module.css";

type Meeting={meeting_date:string;recording_url:string|null;updated_at:string};
type Data={trades:Trade[];meetings:Meeting[];admin:boolean;user?:string};
type Action={action:"sell"|"buyback"|"remove"|"assigned"|"called"|"expired"|"reopen";lots:Trade[]};
const address=()=>{
  const q=new URLSearchParams(location.search);
  return {view:q.get("view")||"Portfolio",item:q.get("item"),detail:q.get("trade")};
};
function Sort({fields,selected,change}:{fields:string[];selected:number[];change:(value:number[])=>void}){
  const sort=(selected[0]+1)*selected[1];
  return <label className={s.sort}>Sort by
    <select value={sort} onChange={e=>{
      const n=+e.target.value;
      change([Math.abs(n)-1,n<0?-1:1]);
    }}>
      <option value={0}>Default</option>
      {fields.flatMap((field,i)=>[1,-1].map(d=><option key={(i+1)*d} value={(i+1)*d}>{field} {d>0?"↑":"↓"}</option>))}
    </select>
  </label>;
}
function compare(a:(number|string|null|undefined)[],b:typeof a,[i,dir]:number[]){
  const x=a[i],y=b[i];
  if(x==null||y==null)return Number(x==null)-Number(y==null);
  return dir*(typeof x==="string"?x.localeCompare(String(y)):x-Number(y));
}
// The headings show once above a wide list. A narrow list names each value in its own row instead.
function Head({labels}:{labels:string[]}){
  return <div className={s.head} aria-hidden>{labels.map(l=><span key={l}>{l}</span>)}</div>;
}
function Line({labels,values,open,toggle,children}:{labels:string[];values:ReactNode[];open:boolean;toggle:()=>void;children:ReactNode}){
  return <article>
    <button className={s.line} onClick={toggle} aria-expanded={open}>
      {values.map((v,i)=><span key={labels[i]}><small>{labels[i]}</small>{v}</span>)}
    </button>
    {open&&<div className={s.detail}>{children}</div>}
  </article>;
}

export default function Journal(){
  const [data,set]=useState<Data>();
  const [quotes,price]=useState<Quotes>({});
  const [error,fail]=useState("");
  const [offline,offlineSet]=useState(!navigator.onLine);
  const [route,move]=useState(address);
  const {view,item,detail}=route;
  const [entry,edit]=useState<Trade|"new"|{call:Partial<Values>}>();
  const [resume,setResume]=useState(false);
  useEffect(()=>{
    if(!data?.admin||entry) return;
    try{setResume(!!localStorage.getItem("rockwell-draft:"+data.user));}catch{setResume(false);}
  },[data,entry]);
  const [action,act]=useState<Action>();
  const [recording,record]=useState<Meeting>();
  const [undo,offer]=useState<{id:number;version:number}>();
  const [working,wait]=useState(false);
  const [problem,problemSet]=useState("");
  const [filter,search]=useState("");
  const [sort,order]=useState([-1,1]);
  const [doneSort,doneOrder]=useState([-1,1]);
  const [putSort,putOrder]=useState([-1,1]);
  const generation=useRef(0);
  const load=useCallback(async()=>{
    const n=++generation.current;
    try{
      const d=await request<Data>();
      if(n===generation.current){set(d);fail("");}
    }catch(e){if(n===generation.current)fail((e as Error).message);}
  },[]);
  useEffect(()=>{
    const pop=()=>move(address());
    const connection=()=>{offlineSet(!navigator.onLine);if(navigator.onLine)void load();};
    window.addEventListener("popstate",pop);
    window.addEventListener("online",connection);
    window.addEventListener("offline",connection);
    void load();
    return ()=>{
      window.removeEventListener("popstate",pop);
      window.removeEventListener("online",connection);
      window.removeEventListener("offline",connection);
    };
  },[load]);
  useEffect(()=>{
    if(!data)return;
    let live=true;
    const update=()=>request<Quotes>("/quotes").then(q=>{if(live)price(q);}).catch(()=>{if(live)price({});});
    void update();
    const timer=setInterval(update,30000);
    return ()=>{live=false;clearInterval(timer);};
  },[data]);
  function go(next:string,id?:string,trade?:string){
    const url=new URL(location.href);
    url.searchParams.set("view",next);
    if(id)url.searchParams.set("item",id);else url.searchParams.delete("item");
    if(trade)url.searchParams.set("trade",trade);else url.searchParams.delete("trade");
    history.pushState({...history.state},"",url);move(address());
  }
  async function write(command:unknown){
    const res=await request<{rows:{id:number;version:number}[]}>("",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)});
    await load();
    if((command as {action:string}).action==="remove")offer(res.rows[0]);
  }
  async function submit(form:FormData){
    if(working)return;
    wait(true);problemSet("");
    try{
      if(recording){
        await write({action:"recording",meeting_date:recording.meeting_date,updated_at:recording.updated_at||null,recording_url:form.get("url")||null});
      }else if(action){
        const selected=action.lots.filter(t=>action.action!=="sell"||form.has(String(t.id)));
        if(!selected.length)throw Error("Select at least one lot.");
        await write({action:action.action,rows:selected.map(reference),price:Number(form.get("price")),date:form.get("date"),notes:form.get("notes")});
      }else if(undo){await write({action:"undo",rows:[undo]});offer(undefined);}
      act(undefined);record(undefined);
    }catch(e){problemSet((e as Error).message);}finally{wait(false);}
  }
  const rows=data?.trades??[];
  const admin=data?.admin;
  const book=portfolio(rows,quotes);
  const dates=Array.from(new Set([...rows,...data?.meetings??[]].map(t=>t.meeting_date))).sort().reverse();
  const date=item&&dates.includes(item)?item:dates[0];
  const meeting=data?.meetings.find(m=>m.meeting_date===date);
  const trades=rows.filter(t=>t.meeting_date===date);
  const totals=meetingTotals(trades);
  const meetingResults=finishedTotals(trades);
  const labels={sell:"Sell shares",buyback:"Bought it back",remove:"Remove",assigned:"I was assigned",called:"Shares were called away",expired:"It expired",reopen:"Undo this result"};
  function tool(action:Action["action"],lots:Trade[]){
    return admin&&<button key={action} onClick={()=>{problemSet("");act({action,lots});}}>{labels[action]}</button>;
  }
  const moment=(time:number)=>new Date(time).toLocaleString("en-US",{month:"short",day:"numeric",hour:"numeric",minute:"2-digit"});
  const newest=Math.max(0,...Object.values(quotes).map(q=>q.time));
  function quote(symbol:string){
    const q=quotes[symbol];
    return <span title={q&&moment(q.time)}>{money(q?.price)}</span>;
  }
  function info(t:Trade){
    const r=result(t);
    // Shares an open call may take can't be sold or undone from under it.
    const promised=t.status==="assigned"&&!book.positions.find(p=>p.symbol===t.symbol)!.spare(t);
    return <>
      <p>{day(t.meeting_date)} · {t.contracts} × {money(t.strike)} {t.side} · {day(t.expiration)} · {outcome(t)} {r!=null&&<Gain n={r}/>}</p>
      <p>{money(t.premium)} per share · {money(credit(t))} credit · {t.side==="call"?money(difference(t.strike,-t.premium))+" a share if called away":money(breakEven(t))+" break-even"} · {t.roi_percent==null?"about "+Math.round(rate(t)):rate(t)}% a year {t.earnings_trade&&" · Earnings trade"}</p>
      {t.profit_locked_price!=null&&<p>Expiration close · {money(t.profit_locked_price)}</p>}
      {t.closed_at&&<p>{day(t.closed_at)} · {t.status==="called"?shares(t)+" shares sold at "+money(t.strike):<>{money(t.close_price??t.put_exit_price)} · {t.called_by?"Taken by a call. To undo it, undo the call.":t.close_notes}</>}</p>}
      <p>{t.notes}</p>
      {admin&&<div><button onClick={()=>edit(t)}>Edit</button>
        {pending(t)&&<>{tool("buyback",[t])}{t.expiration<=today()&&tool("expired",[t])}{tool(t.side==="call"?"called":"assigned",[t])}</>}
        {t.status==="assigned"&&!promised&&tool("sell",[t])}{!pending(t)&&!t.called_by&&!promised&&tool("reopen",[t])}{t.status!=="called"&&!t.called_by&&!promised&&tool("remove",[t])}{promised&&<p>An open call needs these shares.</p>}</div>}
      <Chart trade={t}/>
    </>;
  }
  const heldColumns=["Stock","Gain or loss","Break-even","Price now","Shares","Cost basis"];
  const putColumns=["Stock","Strike","Expires","Premium","Price now","Distance"];
  const meetingColumns=["Stock","Result","Strike","Premium","Expires","Earnings trade"];
  const doneColumns=["Stock","Result","Ended","Meeting","Finished","Running total"];
  
  const selected=(t:Trade)=>detail===String(t.id);
  const toggle=(t:Trade)=>go(view,item??undefined,selected(t)?undefined:String(t.id));
  const held=book.held.sort((a,b)=>sort[0]<0?Math.abs(b.gain??0)-Math.abs(a.gain??0):
    compare([a.symbol,a.gain,a.even,a.price,a.count,a.basis],[b.symbol,b.gain,b.even,b.price,b.count,b.basis],sort));
  const openList=(list:Trade[])=>list.sort((a,b)=>putSort[0]<0?a.expiration.localeCompare(b.expiration):compare(putKeys(a),putKeys(b),putSort)).map(t=>{
    const p=book.positions.find(p=>p.symbol===t.symbol)!;
    const gap=p.price==null?null:difference(p.price,t.strike);
    return <Line key={t.id} labels={putColumns} open={selected(t)} toggle={()=>toggle(t)}
      values={[t.symbol,money(t.strike),day(t.expiration),money(t.premium),quote(t.symbol),ended(t.expiration,new Date())?"Waiting for the closing price":gap==null?"Price not available":gap===0?"At strike":money(Math.abs(gap))+(gap>0?" above":" below")]}>
      {t.side==="call"?<CallImpact p={p} call={t}/>:<><Impact p={p} puts={[t]}/>{p.puts.length>1&&<><h3>All {p.symbol} puts together</h3><Impact p={p} puts={p.puts}/></>}</>}{info(t)}
    </Line>;
  });
  const putKeys=(t:Trade)=>{
    const v=quotes[t.symbol]?.price;
    return [t.symbol,t.strike,t.expiration,t.premium,v,v==null?null:difference(v,t.strike)];
  };
  const results=book.results.filter(({t})=>t.symbol.includes(filter.trim().toUpperCase())).sort((a,b)=>doneSort[0]<0?
    resultDate(b.t).localeCompare(resultDate(a.t))||b.t.id-a.t.id:
    compare([a.t.symbol,a.amount,outcome(a.t),a.t.meeting_date,resultDate(a.t),a.running],[b.t.symbol,b.amount,outcome(b.t),b.t.meeting_date,resultDate(b.t),b.running],doneSort));
  const completed=finishedTotals(results.map(r=>r.t));
  const sale=action?.action==="sell";
  return <div className={s.page} tabIndex={0} data-journal><div className={s.sheet}>
    <h1 className={s.srOnly}>Rockwell Journal</h1>
    <div className={s.tabs}>{["Portfolio","Meetings","Finished"].map(v=><button key={v} aria-current={view===v?"page":undefined} onClick={()=>go(v)}>{v}</button>)}
      {admin&&<button className={s.add} aria-label="Add a trade" onClick={()=>edit("new")}><Icon/><span>Add a trade</span></button>}
    </div>
    <div className={s.body}>
    {admin&&resume&&!entry&&<button onClick={()=>edit("new")}>Resume unsaved draft</button>}
    {offline&&<p role="status">You’re offline. Prices may be out of date.</p>}
    {error&&<p role="alert">{error} <button onClick={()=>load()}>Retry</button></p>}
    {admin&&undo&&<aside role="status">Trade removed. <button disabled={working} onClick={()=>submit(new FormData())}>Undo</button></aside>}
    {problem&&!action&&!recording&&<p role="alert">{problem}</p>}
    {!data?!error&&<p role="status">Opening journal...</p>:view==="Meetings"?<>
      <h2>Meetings</h2>
      {!date?<p>No meetings yet.</p>:<>
        <label>Meeting <select value={date} onChange={e=>go(view,e.target.value)}>{dates.map(d=><option key={d} value={d}>{day(d)}</option>)}</select></label>
        {meeting?.recording_url&&<a href={meeting.recording_url} target="_blank" rel="noreferrer">Watch recording ↗</a>}
        {admin&&<button onClick={()=>{problemSet("");record(meeting??{meeting_date:date,recording_url:null,updated_at:""});}}>Recording link</button>}
        <h3>Premium {money(totals.credit)} · Capital needed {money(totals.capital)}</h3>
        <p>{trades.length} trades · {trades.filter(finished).length} finished · <Gain n={meetingResults.total}/></p>
        {trades.length>0&&<Head labels={meetingColumns}/>}
        {trades.map(t=><Line key={t.id} labels={meetingColumns}
          values={[t.symbol,result(t)!=null?<Gain key="result" n={result(t)}/>:outcome(t),money(t.strike),money(t.premium),day(t.expiration),t.earnings_trade?"Yes":"No"]}
          open={selected(t)} toggle={()=>toggle(t)}>
          {!finished(t)&&<p>Price now · {quote(t.symbol)}</p>}
          {info(t)}
        </Line>)}
      </>}
    </>:view==="Finished"?<>
      <header><h2>Finished</h2><Sort key="finished" fields={doneColumns} selected={doneSort} change={doneOrder}/></header>
      <label>Search by stock<input type="search" value={filter} onChange={e=>search(e.target.value)}/></label>
      {results.length>0&&<>
        <div className={s.totals}>
          <div>Total result ({results.length})<Gain n={completed.total}/></div>
          <div>Puts ({completed.puts})<Gain n={completed.putsResult}/></div>
          <div>Calls ({completed.calls})<Gain n={completed.callsResult}/></div>
          <div>Shares sold ({completed.sold})<Gain n={completed.salesResult}/></div>
        </div>
        <p>Running totals include every stock through each result date.</p>
      </>}
      {results.length>0&&<Head labels={doneColumns}/>}
      {!results.length&&<p>{filter?"No matching trades.":"No finished trades yet."}</p>}
      {results.map(({t,amount,running})=><Line key={t.id} labels={doneColumns} open={selected(t)} toggle={()=>toggle(t)}
        values={[t.symbol,<Gain key="gain" n={amount}/>,outcome(t),day(t.meeting_date),day(resultDate(t)),<Gain key="total" n={running}/>]}>{info(t)}</Line>)}
    </>:<>
      <div className={s.totals}>
        <div>On shares now<Gain n={book.gain}/></div>
        <div>Kept so far<Gain n={book.kept}/></div>
        <div>Shares held today<strong>{money(book.value)}</strong>{book.heldShares.toLocaleString("en-US")} shares · {book.held.length} stock{book.held.length===1?"":"s"}<br/>{money(book.lotCredit)} in premiums</div>
        <div>Open puts<strong>{book.puts.length}</strong>{book.contracts} contract{book.contracts===1?"":"s"}<br/>{money(book.credit)} credit<br/>{money(book.cash)} cash needed{book.calls.length>0&&<><br/>{book.calls.length} open call{book.calls.length===1?"":"s"}, {money(book.callCredit)} credit</>}</div>
      </div>
      <p>Combined result <Gain n={book.whole}/>{newest>0&&<small>Prices as of {moment(newest)}</small>}</p>
      <header><h2>Open puts</h2><Sort key="puts" fields={putColumns} selected={putSort} change={putOrder}/></header>
      {book.puts.length?<Head labels={putColumns}/>:<p>No open puts.</p>}
      {openList(book.puts)}
      {book.calls.length>0&&<><header><h2>Open calls</h2></header><Head labels={putColumns}/>{openList(book.calls)}</>}
      <header><h2>Shares held</h2><Sort key="held" fields={heldColumns} selected={sort} change={order}/></header>
      {held.length?<Head labels={heldColumns}/>:<p>No shares held.</p>}
      {held.map(p=><Line key={p.symbol} labels={heldColumns} open={item===p.symbol} toggle={()=>go(view,item===p.symbol?undefined:p.symbol)}
        values={[p.symbol,<Gain key="gain" n={p.gain}/>,money(p.even),quote(p.symbol),p.count,money(p.basis)]}>
        {p.lots.some(p.spare)?tool("sell",p.lots.filter(p.spare)):admin&&<p>Open calls need these shares.</p>}
        {admin&&p.free>0&&<button onClick={()=>edit({call:{symbol:p.symbol,side:"call",contracts:String(p.free)}})}>Add a sold call</button>}
        <h3>Lots held</h3>
        {p.lots.map(t=><div key={t.id}><button onClick={()=>toggle(t)} aria-expanded={selected(t)}>{day(t.expiration)} · {shares(t)} shares at {money(breakEven(t))}</button>{selected(t)&&info(t)}</div>)}
        {p.included.length>0&&<h3>Results included in break-even</h3>}
        {p.included.map(t=><p key={t.id}>{day(resultDate(t))} · {outcome(t)} <Gain n={result(t)}/></p>)}
        {p.past.length>0&&<h3>Past results</h3>}
        {p.past.map(t=><p key={t.id}>{day(resultDate(t))} · {money(t.strike)} · {outcome(t)} <Gain n={result(t)}/></p>)}
      </Line>)}
    </>}
    </div>
    {admin&&entry&&<Entry user={data.user!} rows={rows} edit={typeof entry==="object"&&"id" in entry?entry:undefined} start={typeof entry==="object"&&"call" in entry?entry.call:undefined} write={write} close={()=>edit(undefined)}/>}
    {admin&&(action||recording)&&<Dialog title={action?labels[action.action]:"Recording link"} close={()=>{if(!working){act(undefined);record(undefined);problemSet("");}}}>
      <form onSubmit={e=>{e.preventDefault();void submit(new FormData(e.currentTarget));}}>
        {recording?<label>HTTPS recording link<input type="url" pattern="https://.+" name="url" defaultValue={recording.recording_url??""}/></label>:action&&<>
          <h3>{action.lots[0].symbol}</h3>
          {action.lots.map(t=><label key={t.id}>{sale&&<input type="checkbox" name={String(t.id)} defaultChecked/>}
            {day(t.expiration)} · {money(t.strike)} {t.side} · {shares(t)} shares</label>)}
          {action.action==="called"&&<p>The oldest shares are recorded as sold at the strike. The premium stays yours.</p>}
          {(sale||["buyback","called"].includes(action.action))&&<>
            {action.action!=="called"&&<label>Price per share<input name="price" type="number" step=".0001" min="0" required defaultValue={sale?quotes[action.lots[0].symbol]?.price:undefined}/></label>}
            <label>Date<input name="date" type="date" required defaultValue={action.action==="called"&&action.lots[0].expiration<today()?action.lots[0].expiration:today()}/></label>
            {sale&&<label>Sale notes<textarea name="notes"/></label>}
          </>}
        </>}
        {problem&&<p role="alert">{problem}</p>}
        <button className={s.primary} disabled={working}>{working?"Saving...":action?"Confirm "+labels[action.action].toLowerCase():"Save link"}</button>
      </form>
    </Dialog>}
  </div></div>;
}
