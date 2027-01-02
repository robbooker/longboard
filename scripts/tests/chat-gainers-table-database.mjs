// #371 Gainers Table database check on the full migration chain from the mobile fixture (synthetic
// data): the seed, which alerts make a row (the 150K rule, no after-hours, that Eastern day only),
// newest first, how a lookup's result is saved (a known value is never replaced by an empty one),
// that members can't read the facts directly, and the rollback then the migration re-applying.
// #412: after-hours alerts count (same 150K rule), last_after_hours, and that migration's rollback.
// #376: and Interactive Brokers' rows (an older file never replaces a newer one), with their rollback.
// #433: any_not_after_hours and after_hours_high (the highest after-hours "Extended Price"), which
// the table route uses to leave off a stock that was below yesterday's close when it alerted; the
// same stocks in the same order as before; and that migration's rollback.
// #466: float_shares and float_checked_at (the float the lookup reads from the DilutionTracker page),
// saved by save_chat_gainers_float (a known float is never replaced by an empty one), at the end of
// chat_gainers_table's rows; the same stocks and columns as before; and that migration's rollback.
// #661: every stock that alerts is listed (no 150K rule): on the chain as it ends, rolled back (the
// rule again, which is what the older migrations' checks below then run against) and re-applied.
// Usage: node scripts/tests/chat-gainers-table-database.mjs
import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.slice(0,source.indexOf('function user(p)'))+`
export {db,people};`;
const target=new URL(`.chat-gainers-table-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db;try{({db}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
let checks=0;const eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;};
const up=await readFile(`${root}supabase/migrations/20261107120000_chat_gainers_facts.sql`,'utf8');
const sharesUp=await readFile(`${root}supabase/migrations/20270308120001_chat_gainers_facts_shares.sql`,'utf8');
const down=await readFile(`${root}supabase/rollbacks/20261107120000_chat_gainers_facts.down.sql`,'utf8');
const ahUp=await readFile(`${root}supabase/migrations/20261110190000_chat_gainers_after_hours.sql`,'utf8');
const ahDown=await readFile(`${root}supabase/rollbacks/20261110190000_chat_gainers_after_hours.down.sql`,'utf8');

// The seed: every saved country, and nothing else yet.
eq((await one('select count(*)::int n from chat_gainers_facts')).n,331,'331 seeded');
eq(await one(`select country,cash_checked_at,inst_own_checked_at from chat_gainers_facts where ticker='AEHL'`),{country:'China',cash_checked_at:null,inst_own_checked_at:null},'country only');

// Alerts, through the live feed's own function. Eastern day 2026-11-06 runs 04:00Z to 05:00Z next day (EST).
let source_id=1;
const alert=(at,body)=>db.query(`select public.ingest_chat_gainers_alert('-100',$1,$2::timestamptz,$3)`,[source_id++,at,body]);
const body=(sym,vol,extra='')=>`🚨 ${sym} (+42.5%)\nPrice: $2.50\nVolume: ${vol.toLocaleString('en-US')}\nMarket Cap: 12.5M${extra}`;
await alert('2026-11-06T13:00:00Z',body('AEHL',90000));
await alert('2026-11-06T14:00:00Z',body('AEHL',400000));
await alert('2026-11-06T15:30:00Z',body('AEHL',120000)); // a later small alert still counts as the latest
await alert('2026-11-06T14:30:00Z',body('NEWT',200000));
await alert('2026-11-06T14:40:00Z',body('SMAL',149999)); // never reaches 150K: listed since #661
const AH='\n🕔 After-Hours';
await alert('2026-11-06T21:30:00Z',body('LATE',9000000,AH)); // #412: after hours only: counts
await alert('2026-11-06T22:00:00Z',body('NEWT',900000,AH)); // #412: after hours, now NEWT's latest
await alert('2026-11-06T15:00:00Z',body('TANH',141261)); // #412: under 150K in regular hours...
await alert('2026-11-06T21:45:00Z',body('TANH',507757,AH)); // ...over it after hours: in, tagged AH
await alert('2026-11-06T21:50:00Z',body('AHSM',149999,AH)); // after hours never reaching 150K: listed since #661
await alert('2026-11-07T06:00:00Z',body('NEXT',500000)); // the next Eastern day
await alert('2026-11-06T03:59:00Z',body('PREV',500000)); // the day before, in Eastern time
await alert('2026-11-06T16:00:00Z',body('BRK.B',300000));
await alert('2026-11-06T16:01:00Z','No ticker here\nVolume: 900,000');
// Dilution is read through the server only. Reservations survive repeated reads of the same ticker.
eq((await one("select relrowsecurity from pg_class where oid='public.chat_gainers_dilution'::regclass")).relrowsecurity,true,'dilution RLS');
eq((await one("select has_table_privilege('authenticated','public.chat_gainers_dilution','select') ok")).ok,false,'private dilution');
eq((await one("select has_function_privilege('anon','public.reserve_gainers_dilution(integer)','execute') ok")).ok,false,'private budget');
for (const allowed of [true,false]) eq((await one('select public.reserve_gainers_dilution(1) ok')).ok,allowed,'daily limit');
await db.exec("begin; insert into public.chat_gainers_facts(ticker) values ('TEST') on conflict do nothing");
await alert('2026-11-07T12:00:00Z',body('TEST',200000));
const queue=async()=> (await db.query("select ticker from public.gainers_dilution_queue('2026-11-07')")).rows.map(r=>r.ticker);
eq((await queue())[0],'TEST','newest eligible alert first');
await db.exec("insert into public.chat_gainers_dilution(ticker,view,status,attempts) values ('TEST','{}','failed',1)");
for (const [attempts,hours] of [[1,1],[2,6],[3,24]]) {
  for(const delta of [-1,1]){
    await db.query("update public.chat_gainers_dilution set attempts=$1, checked_at=now()-make_interval(mins=>$2) where ticker='TEST'",[attempts,60*hours+delta]);
    eq((await queue()).includes('TEST'),delta>0,'retry delay');
  }
}
await db.exec("update chat_gainers_dilution set status='ok', attempts=2, checked_at=now()-interval '2 hours' where ticker='TEST'");
eq((await queue()).includes('TEST'),false,'good row respects retry delay');
await db.exec("update chat_gainers_dilution set attempts=0, reader='capped', checked_at=now() where ticker='TEST'");
eq((await queue()).includes('TEST'),false,'no immediate cap retry');
await db.exec("update chat_gainers_dilution set read_at=now()-interval '24 hours' where ticker='TEST'");
eq((await queue()).includes('TEST'),true,'cap expires next UTC day');
await db.exec("insert into chat_gainers_dilution_daily(day,blocked_until) values ((now() at time zone 'UTC')::date,now()+interval '15 minutes') on conflict(day) do update set blocked_until=excluded.blocked_until");
eq(await queue(),[],'shared block');
eq((await one('select public.reserve_gainers_dilution(1) ok')).ok,false,'pause preserves daily count');
await db.exec("update chat_gainers_dilution_daily set blocked_until=now()-interval '1 second'");
eq((await queue()).includes('TEST'),true,'resume after block');
await db.exec('rollback');
const table=async()=>(await db.query(`select ticker,last_alert_at,alerts,country,cash_usd,not_found,last_after_hours from chat_gainers_table('2026-11-06')`)).rows;
let rows=await table();
eq(Object.keys((await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows[0]).slice(-4),['any_not_after_hours','after_hours_high','float_shares','float_checked_at'],'#433, #466: the migration chain ends with their new columns');
// #661: the chain ends with every stock that alerted that day, whatever its volume.
const allUp=await readFile(`${root}supabase/migrations/20270128120000_chat_gainers_all_alerts.sql`,'utf8');
const allDown=await readFile(`${root}supabase/rollbacks/20270128120000_chat_gainers_all_alerts.down.sql`,'utf8');
const settings=()=>one(`select p.proacl::text acl,p.proconfig::text cfg,p.provolatile::text vol,p.prosecdef def,pg_get_function_result(p.oid) result from pg_proc p where p.oid='public.chat_gainers_table(date)'::regprocedure`);
eq(rows.map(r=>r.ticker),['NEWT','AHSM','TANH','LATE','BRK.B','AEHL','SMAL'],'#661: every stock that alerted that day (small alerts too), newest alert first');
eq(rows.filter(r=>r.ticker==='SMAL'||r.ticker==='AHSM').map(r=>[r.ticker,r.alerts,r.last_after_hours]),[['AHSM',1,true],['SMAL',1,false]],'#661: a stock with one small alert is a row like any other');
const allSettings=await settings();
// #661 rolled back: the 150K rule again, same columns, settings and grants. The older migrations'
// checks below run against that rule; #661 is applied again after them.
await db.exec(allDown);
eq(await settings(),allSettings,'#661 rollback: same columns, settings and grants');
rows=await table();
eq(rows.map(r=>r.ticker),['NEWT','TANH','LATE','BRK.B','AEHL'],'#661 rollback: 150K stocks (after hours too), newest alert first, that day');
eq(rows.map(r=>r.last_after_hours),[true,true,true,false,false],'#412: whether the latest alert was after hours');
eq([rows[0].last_alert_at.toISOString(),rows[0].alerts],['2026-11-06T22:00:00.000Z',2],'NEWT: its after-hours re-alert is the latest and counts');
eq(rows[1].alerts,2,'TANH: both alerts count');
eq(rows[4].last_alert_at.toISOString(),'2026-11-06T15:30:00.000Z','latest alert');
eq(rows[4].alerts,3,'alert count');
eq(rows[4].country,'China','seeded country joined');
eq(rows[0].country,null,'unknown ticker: no facts');
// #412: rolled back, after hours is left out again (and the column is gone); then re-applied.
await db.exec(ahDown);
eq((await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows.map(r=>[r.ticker,'last_after_hours' in r]),[['BRK.B',false],['AEHL',false],['NEWT',false]],'#412 rollback: the old rule');
await db.exec(ahUp+"\n-- again");
eq((await table()).map(r=>r.ticker),['NEWT','TANH','LATE','BRK.B','AEHL'],'#412 re-applies');

// #433: whether a stock alerted outside after hours, and its highest after-hours alert price. The
// bodies are the bot's own layout (em spaces between the figures), with made-up tickers.
const prevUp=await readFile(`${root}supabase/migrations/20261110230000_chat_gainers_above_prev_close.sql`,'utf8');
const prevDown=await readFile(`${root}supabase/rollbacks/20261110230000_chat_gainers_above_prev_close.down.sql`,'utf8');
const extended=(sym,session,price,vol)=>`🚨 ${sym} (+25.91%) ${session}\n🕒 Extended Price: $${price}\u2003(+25.91%)\n💵 Price: $${price}\u2003Open: $5.38\u2003Close: $1.93\n🔺 HOD: $5.49\n📊 Volume: ${vol.toLocaleString('en-US')}\n💼 Market Cap: 26.21M\u2003🧮 EPS: -0.46\n🧪 DilutionTracker`;
const AFTER='🕔 After-Hours',PRE='🕒 Pre-Market';
// The #412 rollback and re-apply above left the function as #412 defined it: apply #433 on top, as
// the chain does (the fixture skips a migration text it has already run, hence the comment added).
await db.exec(prevUp+"\n-- on top");
await alert('2026-11-06T21:14:00Z',extended('AHUP',AFTER,'10.00',1303638)); // after hours only, one alert
await alert('2026-11-06T21:24:00Z',extended('AHDN',AFTER,'2.43',15056022)); // after hours only, twice:
await alert('2026-11-06T21:25:00Z',extended('AHDN',AFTER,'2.72',15130681)); // the highest price counts
await alert('2026-11-06T21:26:00Z',extended('AHDN',AFTER,'2.50',15200000));
await alert('2026-11-06T09:01:00Z',extended('PREM',PRE,'3.55',305698)); // pre-market: not after hours, and its price isn't an after-hours price
await alert('2026-11-06T21:40:00Z',extended('PREM',AFTER,'1,234.50',400000)); // then after hours, with a comma in the price
const gate=async()=>(await db.query(`select ticker,any_not_after_hours,after_hours_high::float8 high,last_after_hours from chat_gainers_table('2026-11-06')`)).rows.map(r=>[r.ticker,r.any_not_after_hours,r.high,r.last_after_hours]);
eq(await gate(),[
 ['NEWT',true,null,true],      // regular hours, then after hours without a price
 ['TANH',true,null,true],
 ['PREM',true,1234.5,true],    // pre-market counts as not after hours; only the after-hours price is kept
 ['LATE',false,null,true],     // after hours only, no price in the alert
 ['AHDN',false,2.72,true],     // after hours only: the highest of 2.43, 2.72 and 2.50
 ['AHUP',false,10,true],
 ['BRK.B',true,null,false],
 ['AEHL',true,null,false],
],'#433: any alert outside after hours, and the highest after-hours alert price');
eq(Object.keys((await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows[0]).slice(-3),['last_after_hours','any_not_after_hours','after_hours_high'],'#433: the new columns are the last two');
{const before=(await table()).map(r=>[r.ticker,r.last_alert_at.toISOString(),r.alerts,r.last_after_hours]);
 await db.exec(prevDown);
 const old=(await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows;
 eq(old.map(r=>[r.ticker,r.last_alert_at.toISOString(),r.alerts,r.last_after_hours]),before,'#433 rollback: the same stocks, order and columns as before it');
 eq(['any_not_after_hours' in old[0],'after_hours_high' in old[0]],[false,false],'#433 rollback: without the two columns');
 await db.exec(prevUp+"\n-- again");
 eq((await gate()).map(r=>r[0]),before.map(r=>r[0]),'#433 re-applies');
 eq(await one(`select p.proacl::text acl,p.proconfig::text cfg,p.provolatile::text vol,p.prosecdef def from pg_proc p where p.oid='public.chat_gainers_table(date)'::regprocedure`),{acl:(await one(`select p.proacl::text acl from pg_proc p where p.oid='public.chat_gainers_borrow_day(date)'::regprocedure`)).acl,cfg:'{"search_path=\\"\\""}',vol:'s',def:false},'#433: same settings and grants (service role only)');}

// Saving a lookup.
const save=(t,c,cash,months,pos,inst,nf=false)=>db.query('select public.save_chat_gainers_facts($1,$2,$3,$4,$5,$6,$7)',[t,c,cash,months,pos,inst,nf]);
await save('NEWT','U.S.',31500000,304.7,false,12.5);
let f=await one(`select * from chat_gainers_facts where ticker='NEWT'`);
eq([f.country,Number(f.cash_usd),Number(f.cash_months_left),f.cash_flow_positive,Number(f.inst_own_pct),f.not_found],['U.S.',31500000,304.7,false,12.5,false],'saved');
assert(f.cash_checked_at&&f.inst_own_checked_at&&f.country_checked_at);checks++;
await save('NEWT','Canada',null,null,false,null);
f=await one(`select * from chat_gainers_facts where ticker='NEWT'`);
eq([f.country,Number(f.cash_usd),Number(f.cash_months_left),Number(f.inst_own_pct)],['U.S.',31500000,304.7,12.5],'country kept; empty never replaces');
await save('NEWT','U.S.',2000000,null,true,13);
f=await one(`select * from chat_gainers_facts where ticker='NEWT'`);
eq([Number(f.cash_usd),f.cash_months_left,f.cash_flow_positive,Number(f.inst_own_pct)],[2000000,null,true,13],'cash flow positive replaces cash, no months');
await save('AEHL','Japan',31500000,304.7,false,0.1);
f=await one(`select * from chat_gainers_facts where ticker='AEHL'`);
eq([f.country,f.country_checked_at.toISOString()],['China','2026-11-05T12:00:00.000Z'],'seeded country and its date kept');
await save('ZZZQ',null,null,null,null,null,true);
eq((await one(`select not_found,country from chat_gainers_facts where ticker='ZZZQ'`)),{not_found:true,country:null},'not found noted');
await save('NEWT',null,null,null,null,null,true);
eq((await one(`select not_found,country from chat_gainers_facts where ticker='NEWT'`)),{not_found:false,country:'U.S.'},'not found never hides known facts');
await assert.rejects(save('bad ticker','x',1,1,false,1),/check/);checks++;
await assert.rejects(save('NEWT','x',-5,1,false,1),/check/);checks++;

// #466: the float. The chain applied it; the #433 checks above re-created #433's function, so roll
// #466 back (dropping its columns) and apply it again on top.
const floatUp=await readFile(`${root}supabase/migrations/20261119120000_chat_gainers_float.sql`,'utf8');
const floatDown=await readFile(`${root}supabase/rollbacks/20261119120000_chat_gainers_float.down.sql`,'utf8');
const saveFloat=(t,n)=>db.query('select public.save_chat_gainers_float($1,$2)',[t,n]);
{await db.exec(floatDown);
 const before=(await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows;
 await db.exec(floatUp+"\n-- on top");
 const cols=async()=>(await db.query(`select ticker,float_shares::float8 fl,float_checked_at from chat_gainers_table('2026-11-06')`)).rows;
 const now=(await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows;
 eq(Object.keys(now[0]).slice(-2),['float_shares','float_checked_at'],'#466: the two float columns are last');
 eq(now.map(r=>{const {float_shares,float_checked_at,...rest}=r;void float_shares;void float_checked_at;return rest;}),before,'#466: the same stocks, order and other columns');
 eq((await cols()).find(r=>r.ticker==='NEWT'),{ticker:'NEWT',fl:null,float_checked_at:null},'#466: never read');
 await saveFloat('NEWT',550000);
 let n=(await cols()).find(r=>r.ticker==='NEWT');
 eq(n.fl,550000,'#466: saved');assert(n.float_checked_at);checks++;
 const firstAt=n.float_checked_at;
 await saveFloat('NEWT',null);
 n=(await one(`select float_shares::float8 fl,float_checked_at,country,cash_usd::float8 cash from chat_gainers_facts where ticker='NEWT'`));
 eq([n.fl,n.country,n.cash],[550000,'U.S.',2000000],'#466: an empty read keeps the known float, and the other facts are untouched');
 assert(n.float_checked_at>=firstAt);checks++;
 await saveFloat('NEWT',12400000);
 eq((await one(`select float_shares::float8 fl from chat_gainers_facts where ticker='NEWT'`)).fl,12400000,'#466: a new float replaces the old');
 await assert.rejects(saveFloat('NEWT',-1),/check/);checks++;
 await assert.rejects(saveFloat('bad ticker',1),/check/);checks++;
 eq(await one(`select p.proacl::text acl,p.proconfig::text cfg,p.provolatile::text vol,p.prosecdef def from pg_proc p where p.oid='public.chat_gainers_table(date)'::regprocedure`),{acl:(await one(`select p.proacl::text acl from pg_proc p where p.oid='public.chat_gainers_borrow_day(date)'::regprocedure`)).acl,cfg:'{"search_path=\\"\\""}',vol:'s',def:false},'#466: same settings and grants (service role only)');
 eq((await one(`select p.proacl::text acl from pg_proc p where p.oid='public.save_chat_gainers_float(text,numeric)'::regprocedure`)).acl,(await one(`select p.proacl::text acl from pg_proc p where p.oid='public.save_chat_gainers_facts(text,text,numeric,numeric,boolean,numeric,boolean)'::regprocedure`)).acl,'#466: the float save has the facts save\'s grants');
 // The postcards migration also dates the float, so it comes off first.
 await db.exec(await readFile(`${root}supabase/rollbacks/20270303120000_chat_club_postcards.down.sql`,'utf8'));
 await db.exec(floatDown+"\n-- again");
 const old=(await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows;
 eq(old,before,'#466 rollback: the same rows and columns as before it');
 eq([(await one(`select to_regprocedure('public.save_chat_gainers_float(text,numeric)') f`)).f,(await one(`select count(*)::int n from information_schema.columns where table_name='chat_gainers_facts' and column_name like 'float%'`)).n],[null,0],'#466 rollback: no float function or columns');
 await db.exec(floatUp+"\n-- again");
 eq((await cols()).find(r=>r.ticker==='NEWT').fl,null,'#466 re-applies (empty)');}

// #661 again, on top of #466 as the chain has it: every stock that alerted, and the saved facts and
// float still joined to their rows.
{const before=(await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows;
 await db.exec(allUp+"\n-- again");
 const now=(await db.query(`select * from chat_gainers_table('2026-11-06')`)).rows;
 eq(now.map(r=>r.ticker),['NEWT','AHSM','TANH','PREM','LATE','AHDN','AHUP','BRK.B','AEHL','SMAL'],'#661 re-applies: every stock that alerted that day, newest alert first');
 eq(now.filter(r=>r.ticker!=='SMAL'&&r.ticker!=='AHSM'),before,'#661: the rows that were there are unchanged');
 eq(await settings(),allSettings,'#661: same columns, settings and grants (service role only)');
 await save('SMAL','Canada',1000000,6,false,3);await saveFloat('SMAL',750000);
 const s=await one(`select country,cash_usd::float8 cash,float_shares::float8 fl,alerts from chat_gainers_table('2026-11-06') where ticker='SMAL'`);
 eq(s,{country:'Canada',cash:1000000,fl:750000,alerts:1},'#661: a small-alert row gets its facts and float like any other');
 eq((await db.query(`select ticker from chat_gainers_table('2026-11-05')`)).rows.map(r=>r.ticker),['PREV'],'#661: still that Eastern day only');}

// #376: Interactive Brokers' rows: saved per ticker, an older file never replaces a newer one.
const ibUp=await readFile(`${root}supabase/migrations/20261108140000_chat_gainers_ib.sql`,'utf8');
const ibDown=await readFile(`${root}supabase/rollbacks/20261108140000_chat_gainers_ib.down.sql`,'utf8');
const ibSave=(at,rows)=>db.query(`select public.save_chat_gainers_ib($1::timestamptz,$2::jsonb) n`,[at,JSON.stringify(rows)]);
const ibRead=async tickers=>(await db.query(`select ticker,fee_pct::float8 fee,available::float8 avail,available_more more,file_time from chat_gainers_ib_for($1::text[])`,[tickers])).rows;
eq((await ibSave('2026-11-06T14:42:10Z',[{ticker:'AEHL',fee_pct:1390.3435,rebate_pct:-1386.4635,available:70000,available_more:false},{ticker:'NEWT',fee_pct:0.25,rebate_pct:3.63,available:10000000,available_more:true},{ticker:'GONE',fee_pct:null,rebate_pct:null,available:0,available_more:false}])).rows[0].n,3,'three saved');
eq((await ibRead(['AEHL','NEWT','GONE','NONE'])).map(r=>[r.ticker,r.fee,r.avail,r.more]),[['AEHL',1390.3435,70000,false],['GONE',null,0,false],['NEWT',0.25,10000000,true]],'read back by ticker');
eq((await ibSave('2026-11-06T14:27:10Z',[{ticker:'AEHL',fee_pct:5,rebate_pct:1,available:5,available_more:false}])).rows[0].n,0,'an older file changes nothing');
eq((await ibRead(['AEHL']))[0].fee,1390.3435,'newer row kept');
await ibSave('2026-11-06T14:57:10Z',[{ticker:'AEHL',fee_pct:1124.1943,rebate_pct:-1120,available:50000,available_more:false}]);
eq((await ibRead(['AEHL'])).map(r=>[r.fee,r.avail,r.file_time.toISOString()]),[[1124.1943,50000,'2026-11-06T14:57:10.000Z']],'a newer file replaces');
await assert.rejects(ibSave('2026-11-06T15:00:00Z',[{ticker:'bad',available:1}]),/check/);checks++;
await assert.rejects(ibSave('2026-11-06T15:00:00Z',[{ticker:'AEHL',available:-1}]),/check/);checks++;
await assert.rejects(ibSave('2026-11-06T15:00:00Z',[{ticker:'AEHL',available:null,available_more:true}]),/check/);checks++;
await assert.rejects(ibSave('2026-11-06T15:00:00Z',{ticker:'AEHL'}),/bad rows/);checks++;

// Members never read the table or call the functions themselves.
await db.exec(`set role authenticated`);
await assert.rejects(db.query('select * from chat_gainers_ib'),/permission denied/);checks++;
await assert.rejects(ibRead(['AEHL']),/permission denied/);checks++;
await assert.rejects(ibSave('2026-11-06T15:00:00Z',[]),/permission denied/);checks++;
await assert.rejects(db.query('select * from chat_gainers_facts'),/permission denied/);checks++;
await assert.rejects(db.query(`select * from chat_gainers_table('2026-11-06')`),/permission denied/);checks++;
await assert.rejects(save('NEWT','x',1,1,false,1),/permission denied/);checks++;
await assert.rejects(saveFloat('NEWT',1),/permission denied/);checks++;
await db.exec(`reset role`);

// Rollback, then the migration again.
await db.exec(ibDown);
eq((await one(`select to_regclass('public.chat_gainers_ib') r`)).r,null,'IB rolled back');
await db.exec(ibUp+"\n-- again");
eq((await one('select count(*)::int n from chat_gainers_ib')).n,0,'IB re-applies');
await db.exec(floatDown+"\n-- before the facts rollback");
await db.exec(down);
eq((await one(`select to_regclass('public.chat_gainers_facts') r`)).r,null,'rolled back');
await db.exec(up+"\n-- again");
await db.exec(sharesUp);
await db.exec(sharesUp);
eq(await one("select shares_outstanding,shares_checked_at from chat_gainers_facts where ticker='AEHL'"),{shares_outstanding:null,shares_checked_at:null},'shares start unknown');
eq((await one('select count(*)::int n from chat_gainers_facts')).n,331,'re-applies');
console.log(`chat-gainers-table database: ${checks} checks passed`);
process.exit(0);
