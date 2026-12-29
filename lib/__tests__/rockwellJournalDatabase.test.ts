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
