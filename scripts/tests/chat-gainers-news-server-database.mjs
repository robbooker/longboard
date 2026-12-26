// Gainers press releases from the server job: database check on the full migration chain from the
// mobile fixture (synthetic data). The server's save never marks a ticker read for the day (so the
// desktop's DilutionTracker read still happens), saves each release once, gives a linkless desktop
// copy its link, and its copy goes when the desktop saves the release with a link of its own; the
// job's list takes kind 'news'; members can't call any of it; the rollback and the migration again.
// Usage: node scripts/tests/chat-gainers-news-server-database.mjs
import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.slice(0,source.indexOf('function user(p)'))+`
export {db,people};`;
const target=new URL(`.chat-gainers-news-server-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db;try{({db}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
let checks=0;const eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;};
const up=await readFile(`${root}supabase/migrations/20270208120000_chat_gainers_news_server.sql`,'utf8');
const down=await readFile(`${root}supabase/rollbacks/20270208120000_chat_gainers_news_server.down.sql`,'utf8');
const DAY='2026-11-09';
const at=h=>new Date(Date.now()-h*3_600_000).toISOString();
const srv=(id,h,title,source='GlobeNewswire')=>({key:`srv:${id.padEnd(16,'0')}`,published_at:typeof h==='string'?h:at(h),source,title,url:`https://wire.example.test/${id}`});
const server=(ticker,items)=>db.query(`select public.save_chat_gainers_news_server($1,$2::jsonb) n`,[ticker,JSON.stringify(items)]);
const desktop=(ticker,items,day=DAY)=>db.query(`select public.save_chat_gainers_news($1::date,$2,$3::jsonb) n`,[day,ticker,JSON.stringify(items)]);
const drop=async ticker=>(await one(`select public.chat_gainers_news_drop_server_copies($1) n`,[ticker])).n;
const checked=async()=>(await db.query(`select ticker from chat_gainers_news_checked($1::date)`,[DAY])).rows.map(r=>r.ticker);
const rows=async ticker=>(await db.query(`select item_key,title,source,url from chat_gainers_news where ticker=$1 order by published_at desc,item_key`,[ticker])).rows.map(r=>[r.item_key,r.title,r.source,r.url]);

// The server saves; the day is NOT marked read, so the desktop is still asked for it.
eq((await server('AAA',[srv('a1',2,'Alpha Corp Announces a Thing'),srv('a2',30,'Alpha Corp Reports Results')])).rows[0].n,2,'two saved');
eq(await checked(),[],'a server save never marks the ticker read');
eq((await server('AAA',[])).rows[0].n,0,'an empty server read saves nothing');
eq(await checked(),[],'an empty server read never marks the ticker read');
eq((await one(`select count(*)::int n from chat_gainers_news_checks`)).n,0,'no row in the checks table at all');
// The same read again changes nothing; a changed headline is updated in place.
eq((await server('AAA',[srv('a1',2,'Alpha Corp Announces a Thing')])).rows[0].n<=1,true,'the same release is one row');
eq((await rows('AAA')).length,2,'still two rows');
// Past 45 days is forgotten.
await server('AAA',[srv('a9',24*60,'Alpha Corp Old News')]);
eq((await rows('AAA')).length,2,'past 45 days forgotten');

// Desktop first with a link of its own, then the server: the server's copy is not added.
const t1=at(3);
await desktop('BBB',[{key:'dt:bbbb1111',published_at:t1,source:'ACCESS Newswire',title:'Beta Inc. Signs Agreement',url:'https://dilution.news/bbbb1111'}]);
eq(await checked(),['BBB'],'the desktop read marks the day, as before');
eq((await server('BBB',[srv('b1',t1,'Beta Inc. Signs Agreement','Other Wire')])).rows[0].n,0,'already there: not added');
eq(await rows('BBB'),[['dt:bbbb1111','Beta Inc. Signs Agreement','ACCESS Newswire','https://dilution.news/bbbb1111']],'the desktop row is untouched');

// Desktop first without a link (the redesigned News tab), then the server: one row, now with the link.
const t2=at(4);
await desktop('CCC',[{key:'dt:pr_cccc0000cccc0000cccc0000',published_at:t2,source:'',title:'Gamma Ltd Wins Contract Worth $10 Million',url:''}]);
eq((await server('CCC',[srv('c1',t2,'Gamma Ltd Wins Contract Worth $10 Million')])).rows[0].n,1,'the linkless copy took the link');
eq(await rows('CCC'),[['dt:pr_cccc0000cccc0000cccc0000','Gamma Ltd Wins Contract Worth $10 Million','GlobeNewswire','https://wire.example.test/c1']],'one row: the desktop row with the server link and wire');

// Server first, then the desktop without a link: the desktop item is skipped (the existing rule), one row.
const t3=at(5);
await server('DDD',[srv('d1',t3,'Delta Co Announces Positive Phase 2 Data')]);
await desktop('DDD',[{key:'dt:pr_dddd0000dddd0000dddd0000',published_at:t3,source:'',title:'Delta Co Announces Positive Phase 2 Data',url:''}]);
eq(await drop('DDD'),0,'nothing to drop: the server row is the only copy');
eq((await rows('DDD')).map(r=>r[0]),['srv:d100000000000000'],'one row, with its link');
eq((await checked()).includes('DDD'),true,'and the desktop read still marked the day');

// Server first, then the desktop with its own link: both rows for a moment, then the server copy goes.
const t4=at(6);
await server('EEE',[srv('e1',t4,'Epsilon Corp Prices Offering'),srv('e2',20,'Epsilon Corp Other News')]);
await desktop('EEE',[{key:'dt:eeee1111',published_at:t4,source:'Business Wire',title:'Epsilon Corp Prices Offering',url:'https://dilution.news/eeee1111'}]);
eq((await rows('EEE')).length,3,'two copies until the clean-up');
eq(await drop('EEE'),1,'the server copy of the release the desktop has is dropped');
eq((await rows('EEE')).map(r=>r[0]),['dt:eeee1111','srv:e200000000000000'],'the desktop row, and the release only the server found');
eq(await drop('EEE'),0,'dropping again changes nothing');

// Bad input is refused whole.
await assert.rejects(server('bad ticker',[]),/invalid_news_ticker/);checks++;
await assert.rejects(server('AAA',[{...srv('fa1',1,'X'),key:'dt:notmine'}]),/invalid_news_item/);checks++;
await assert.rejects(server('AAA',[{...srv('fa2',1,'X'),url:''}]),/invalid_news_item/);checks++;
await assert.rejects(server('AAA',[{...srv('fa3',1,'X'),url:'javascript:alert(1)'}]),/invalid_news_item/);checks++;
await assert.rejects(server('AAA',[{...srv('fa4',1,''),title:''}]),/check/);checks++;

// The job's own list takes kind 'news' (and still refuses anything else).
await db.query(`insert into chat_gainers_lookup_work(day,kind,ticker,tries) values($1,'news','AAA',1)`,[DAY]);
eq((await one(`select tries from chat_gainers_lookup_work where day=$1 and kind='news' and ticker='AAA'`,[DAY])).tries,1,"kind 'news' is taken");
await assert.rejects(db.query(`insert into chat_gainers_lookup_work(day,kind,ticker) values($1,'other','AAA')`,[DAY]),/check/);checks++;

// Members never call the functions.
await db.exec(`set role authenticated`);
await assert.rejects(server('AAA',[]),/permission denied/);checks++;
await assert.rejects(drop('AAA'),/permission denied/);checks++;
await db.exec(`reset role`);

// Rollback, then the migration again (twice: it is safe to run twice).
await db.exec(down);
eq((await one(`select to_regproc('public.save_chat_gainers_news_server(text,jsonb)') a,to_regproc('public.chat_gainers_news_drop_server_copies(text)') b`)),{a:null,b:null},'rolled back');
await assert.rejects(db.query(`insert into chat_gainers_lookup_work(day,kind,ticker) values($1,'news','ZZZ')`,[DAY]),/check/);checks++;
eq((await rows('DDD')).length,1,'saved releases stay after a rollback');
await db.exec(up+'\n-- again');
await db.exec(up+'\n-- and again');
eq((await server('FFF',[srv('f1',1,'Phi Corp News')])).rows[0].n,1,'re-applies and saves');
console.log(`chat-gainers-news-server database: ${checks} checks passed`);
process.exit(0);
