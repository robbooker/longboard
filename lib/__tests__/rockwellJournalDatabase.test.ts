import {readFileSync} from "node:fs";
import {PGlite} from "@electric-sql/pglite";
import {beforeAll,expect,it} from "vitest";
import {nyDay} from "@/lib/rockwell/calendar";

let db:PGlite;
type Row=Record<string,unknown>&{id:number;version:number;status:string};
const later=(days:number)=>new Date(Date.parse(nyDay(new Date()))+days*86400000).toISOString().slice(0,10);
const base={meeting_date:"2026-01-06",symbol:"AAAA",strike:40,expiration:"2026-01-09",premium:.5,contracts:1,earnings_trade:false,roi_percent:null,notes:""};
const change=async(command:unknown)=>(await db.query<{v:{id:number;version:number;retry?:boolean}[]}>(
  "select change_rockwell_journal('actor',$1) v",[JSON.stringify(command)])).rows[0].v;
const read=async(id:number)=>(await db.query<Row>("select *,closed_at::text sold,strike::float s,locked_profit::float l from rockwell_journal_trades where id=$1",[id])).rows[0];
const act=async(id:number,action:string,more={})=>{
  await change({action,rows:[{id,version:(await read(id)).version}],...more});
  return read(id);
};
const add=async(fields={})=>(await change({action:"add",key:crypto.randomUUID(),words:"",fields:{...base,...fields}}))[0].id;
const edit=(id:number,fields={})=>act(id,"edit",{fields:{...base,...fields}});
beforeAll(async()=>{
  db=new PGlite();
  await db.exec("create role anon; create role authenticated; create role service_role;");
  await db.exec(readFileSync("supabase/migrations/20270222120000_rockwell_journal.sql","utf8"));
  await db.exec(readFileSync("supabase/migrations/20270223120000_rockwell_journal_calls.sql","utf8"));
},60000);

it("saves a correction made after a save whose answer was lost",async()=>{
  const key=crypto.randomUUID();
  const save=(strike:number)=>change({action:"add",key,words:"",fields:{...base,strike}});
  const [{id}]=await save(40);
  expect(await save(40)).toEqual([{id,version:1,retry:true}]);
  expect(await save(45)).toEqual([{id,version:2}]);
  expect((await read(id)).s).toBe(45);
  // Someone has worked on it since, so an old screen may not overwrite it.
  await expect(save(50)).rejects.toThrow("journal_conflict");
  expect((await db.query("select 1 from rockwell_journal_trades where client_key=$1",[key])).rows).toHaveLength(1);
});
it("decides a corrected trade again from the closing price it already has",async()=>{
  const id=await add();
  expect((await act(id,"settle",{price:39,status:"assigned"})).status).toBe("assigned");
  expect((await edit(id,{strike:30})).status).toBe("expired");
  expect((await edit(id,{strike:39})).status).toBe("assigned");
  // Notes alone never change a result.
  await db.query("update rockwell_journal_trades set profit_locked_price=39.05 where id=$1",[id]);
  expect((await edit(id,{strike:39,notes:"Longer"})).status).toBe("assigned");
  // The close belongs to that day and that stock.
  expect(await edit(id,{expiration:"2026-01-16"})).toMatchObject({status:"open",settlement_source:null,profit_locked_price:null});
});
it("drops a carried-over result only when the amounts it came from change",async()=>{
  const id=await add();
  await act(id,"settle",{price:50,status:"expired"});
  await db.query("update rockwell_journal_trades set locked_profit=35 where id=$1",[id]);
  expect((await edit(id,{notes:"A longer note"})).l).toBe(35);
  expect((await edit(id,{contracts:10})).l).toBeNull();
  // The same for shares that were sold: their result comes from the strike too.
  const sold=await add();
  await act(sold,"settle",{price:39,status:"assigned"});
  await expect(act(sold,"sell",{price:41,date:"2026-01-08",notes:""})).rejects.toThrow("journal_early");
  await act(sold,"sell",{price:41,date:"2026-01-12",notes:""});
  await db.query("update rockwell_journal_trades set locked_profit=35 where id=$1",[sold]);
  expect(await edit(sold,{strike:42})).toMatchObject({status:"closed",l:null});
});
it("takes back a result or a sale that was entered by mistake",async()=>{
  const id=await add({expiration:later(30)});
  await expect(act(id,"expired")).rejects.toThrow("journal_date");
  expect((await act(id,"assigned")).status).toBe("assigned");
  // Assigned early, and sold before the expiration date.
  await expect(act(id,"sell",{price:41,date:later(2),notes:""})).rejects.toThrow("journal_date");
  expect(await act(id,"sell",{price:41,date:later(0),notes:"Sold"})).toMatchObject({status:"closed",sold:later(0)});
  expect(await act(id,"reopen")).toMatchObject({status:"assigned",close_price:null,sold:null,close_notes:null});
  expect(await act(id,"reopen")).toMatchObject({status:"open",settlement_source:null});
  expect((await act(id,"buyback",{price:.1,date:later(0)})).status).toBe("expired");
  expect(await act(id,"reopen")).toMatchObject({status:"open",put_exit_price:null,sold:null});
  await expect(act(id,"reopen")).rejects.toThrow("journal_conflict");
  expect((await db.query("select action from rockwell_journal_log where trade_id=$1 and action='reopen'",[id])).rows).toHaveLength(3);
});
it("sells every chosen lot or none",async()=>{
  const first=await add(),second=await add();
  await act(first,"assigned");
  const rows=[{id:first,version:2},{id:second,version:1}];
  await expect(change({action:"sell",rows,price:41,date:"2026-02-02",notes:""})).rejects.toThrow("journal_conflict");
  expect((await read(first)).status).toBe("assigned");
});

const held=async(symbol:string,contracts=1,fields={})=>{
  const id=await add({symbol,contracts,...fields});
  await act(id,"settle",{price:39,status:"assigned"});
  return id;
};
const call={side:"call",meeting_date:"2026-01-13",expiration:"2026-01-16",strike:42,premium:.8};
const shares=async(symbol:string)=>(await db.query<Row>(
  "select id::int,status,contracts,called_by::int,close_price::float price,closed_at::text sold from rockwell_journal_trades where symbol=$1 and side='put' and deleted_at is null order by id",[symbol])).rows;
it("logs a call only against shares that are held and not already covered",async()=>{
  await expect(add({...call,symbol:"BBBB"})).rejects.toThrow("journal_uncovered");
  const lot=await held("BBBB");
  const id=await add({...call,symbol:"BBBB"});
  expect(await read(id)).toMatchObject({side:"call",status:"open"});
  await expect(add({...call,symbol:"BBBB",strike:43})).rejects.toThrow("journal_uncovered");
  await expect(edit(id,{...call,symbol:"BBBB",contracts:2})).rejects.toThrow("journal_uncovered");
  // The shares stay while a call is open on them.
  for(const op of ["sell","reopen","remove"])await expect(act(lot,op,{price:41,date:"2026-01-14",notes:""})).rejects.toThrow("journal_uncovered");
  await expect(act(id,"assigned")).rejects.toThrow("side_status");
  // Kept, and the shares are free for the next one.
  expect(await act(id,"settle",{price:42,status:"expired"})).toMatchObject({status:"expired",closed_at:null});
  const next=await add({...call,symbol:"BBBB",strike:43});
  expect(await act(next,"buyback",{price:.2,date:"2026-01-14"})).toMatchObject({status:"expired",sold:"2026-01-14"});
  expect((await act(lot,"sell",{price:41,date:"2026-01-14",notes:""})).status).toBe("closed");
  // Saved without saying which: a put.
  expect((await read(lot)).side).toBe("put");
});
it("sells the oldest shares at the strike when a call takes them, and gives them back",async()=>{
  const old=await held("CCCC",3),newer=await held("CCCC",1,{meeting_date:"2026-01-08"});
  const id=await add({...call,symbol:"CCCC",contracts:2});
  expect(await act(id,"settle",{price:42.5,status:"called"})).toMatchObject({status:"called",sold:"2026-01-16",settlement_source:"expiration_close"});
  const after=await shares("CCCC"),rest=after[2].id;
  expect(after).toEqual([
    {id:old,status:"closed",contracts:2,called_by:id,price:42,sold:"2026-01-16"},
    {id:newer,status:"assigned",contracts:1,called_by:null,price:null,sold:null},
    {id:rest,status:"assigned",contracts:1,called_by:null,price:null,sold:null}]);
  // One result: undone on the call, not on the shares or by a correction.
  for(const [row,op] of [[old,"reopen"],[old,"remove"],[id,"remove"]] as const)await expect(act(row,op)).rejects.toThrow("journal_undo");
  await expect(edit(id,{...call,symbol:"CCCC",contracts:1})).rejects.toThrow("journal_undo");
  await expect(edit(id,{...call,symbol:"CCCC",contracts:2,strike:41})).rejects.toThrow("journal_undo");
  await expect(edit(old,{symbol:"CCCC",contracts:2,expiration:"2026-01-23"})).rejects.toThrow("journal_undo");
  expect(await edit(id,{...call,symbol:"CCCC",contracts:2,premium:.9})).toMatchObject({status:"called",premium:"0.9000"});
  expect(await act(id,"reopen")).toMatchObject({status:"open",sold:null,settlement_source:null,profit_locked_price:null});
  expect((await shares("CCCC")).map(t=>[t.id,t.status,t.contracts,t.called_by])).toEqual([[old,"assigned",2,null],[newer,"assigned",1,null],[rest,"assigned",1,null]]);
  // Called early, by hand. Not on a day before the shares came, or in the future.
  await expect(act(id,"called",{date:"2026-01-08"})).rejects.toThrow();
  await expect(act(id,"called",{date:later(1)})).rejects.toThrow("journal_date");
  expect(await act(id,"called",{date:"2026-01-14"})).toMatchObject({status:"called",sold:"2026-01-14",settlement_source:"manual"});
  const log=(await db.query<{action:string;n:number}>("select action,count(*)::int n from rockwell_journal_log l join rockwell_journal_trades t on t.id=trade_id where t.symbol='CCCC' and action in ('called','split','reopen') group by 1 order by 1")).rows;
  expect(log).toEqual([{action:"called",n:3},{action:"reopen",n:2},{action:"split",n:1}]);
});
it("needs shares that came before the day the call expires, and keeps a split lot in its place",async()=>{
  // Shares come after the close on the 9th: too late for a call that ends that day, however they were assigned.
  const first=await held("EEEE",2,{meeting_date:"2026-01-05"}),second=await held("EEEE",1,{strike:60});
  await expect(add({...call,symbol:"EEEE",meeting_date:"2026-01-06",expiration:"2026-01-09"})).rejects.toThrow("journal_uncovered");
  const byHand=await add({symbol:"FFFF"});
  await act(byHand,"assigned");
  await expect(add({...call,symbol:"FFFF",meeting_date:"2026-01-06",expiration:"2026-01-09"})).rejects.toThrow("journal_uncovered");
  for(const expiration of ["2026-01-16","2026-01-23"]){
    const id=await add({...call,symbol:"EEEE",expiration});
    // The rule for puts does not decide a call: 42.5 is above its strike.
    expect((await act(id,"settle",{price:42.5,status:"expired"})).status).toBe("called");
  }
  expect((await shares("EEEE")).map(t=>[t.id===second,t.status])).toEqual([[false,"closed"],[true,"assigned"],[false,"closed"]]);
  expect((await read(first)).contracts).toBe(1);
});
it("keeps the side when an older screen saves without it",async()=>{
  await held("GGGG");
  const id=await add({...call,symbol:"GGGG"});
  expect(await edit(id,{...call,symbol:"GGGG",side:undefined,notes:"From an old tab"})).toMatchObject({side:"call",notes:"From an old tab"});
  // A save whose answer was lost is still found, though its call now has all the shares.
  const key=crypto.randomUUID();
  await held("HHHH");
  const save=()=>change({action:"add",key,words:"",fields:{...base,...call,symbol:"HHHH"}});
  const [saved]=await save();
  expect(await save()).toEqual([{...saved,retry:true}]);
});
it("decides a corrected call again, and keeps put and call apart once decided",async()=>{
  await held("DDDD");
  const id=await add({...call,symbol:"DDDD"});
  await expect(edit(id,{...call,symbol:"DDDD",side:"put"})).resolves.toMatchObject({side:"put"});
  await edit(id,{...call,symbol:"DDDD"});
  await act(id,"settle",{price:41,status:"expired"});
  await expect(edit(id,{...call,symbol:"DDDD",side:"put"})).rejects.toThrow("journal_undo");
  expect((await edit(id,{...call,symbol:"DDDD",strike:41})).status).toBe("expired");
  // It closed above this strike, so the shares went: the next run settles it.
  expect(await edit(id,{...call,symbol:"DDDD",strike:40})).toMatchObject({status:"open",settlement_source:null});
});
it("can be rolled back while there are no calls",async()=>{
  const down=readFileSync("supabase/rollbacks/20270223120000_rockwell_journal_calls.down.sql","utf8");
  await expect(db.exec(down)).rejects.toThrow("The journal holds calls.");
  await db.exec("rollback");
  const fresh=new PGlite();
  await fresh.exec("create role anon; create role authenticated; create role service_role;");
  for(const file of ["migrations/20270222120000_rockwell_journal","migrations/20270223120000_rockwell_journal_calls","rollbacks/20270223120000_rockwell_journal_calls.down","migrations/20270223120000_rockwell_journal_calls"])
    await fresh.exec(readFileSync("supabase/"+file+".sql","utf8"));
  await fresh.close();
},60000);
