// Gainers press releases from the server job: database check on the full migration chain from the
// mobile fixture (synthetic data). The server's save never marks a ticker read for the day (so the
// desktop's DilutionTracker read still happens), never changes a row the desktop saved, leaves each
// release as exactly ONE row whatever order the server and the desktop (linkless or linked) arrive in,
// and a news story ('srvn:') is never the headline under an alert; the job's list takes kind 'news';
// members can't call any of it; the rollback and the migration again.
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
const minuteUp=await readFile(`${root}supabase/migrations/20270220120000_chat_gainers_news_same_minute.sql`,'utf8');
const minuteDown=await readFile(`${root}supabase/rollbacks/20270220120000_chat_gainers_news_same_minute.down.sql`,'utf8');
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

// Desktop first without a link (the redesigned News tab), then the server: the desktop's row is not
// touched and no second row is added. Then the desktop saves the same release in the old layout, with
// a link: still exactly one row (the review's case A).
const t2=at(4);
const G='Gamma Ltd Wins Contract Worth $10 Million';
await desktop('CCC',[{key:'dt:pr_cccc0000cccc0000cccc0000',published_at:t2,source:'',title:G,url:''}]);
eq((await server('CCC',[srv('c1',t2,G)])).rows[0].n,0,'already there: not added');
eq(await rows('CCC'),[['dt:pr_cccc0000cccc0000cccc0000',G,'','']],'the linkless desktop row is exactly as the desktop saved it');
await desktop('CCC',[{key:'dt:cccc1111',published_at:t2,source:'GlobeNewswire',title:G,url:'https://dilution.news/cccc1111'}]);
await drop('CCC');
eq(await rows('CCC'),[['dt:cccc1111',G,'GlobeNewswire','https://dilution.news/cccc1111']],'A: linkless desktop, server, linked desktop: one row');
// The same three in the other orders: always one row.
const orders={
 'server, linkless desktop, linked desktop':['s','l','d'],
 'server, linked desktop, linkless desktop':['s','d','l'],
 'linked desktop, server, linkless desktop':['d','s','l'],
 'linked desktop, linkless desktop, server':['d','l','s'],
 'linkless desktop, linked desktop, server':['l','d','s'],
 'linkless desktop, server (twice), linked desktop':['l','s','s','d'],
};
let n=0;
for(const [name,order] of Object.entries(orders)){
 const ticker=`O${String.fromCharCode(65+n++)}`,when=at(7),title=`Order Corp ${n} Announces Something Material`;
 for(const step of order){
  if(step==='s') await server(ticker,[srv(`0${n}`,when,title)]);
  if(step==='l') await desktop(ticker,[{key:`dt:pr_${String(n).padStart(24,'0')}`,published_at:when,source:'',title,url:''}]);
  if(step==='d') await desktop(ticker,[{key:`dt:d${n}d${n}d${n}`,published_at:when,source:'ACCESS Newswire',title,url:`https://dilution.news/d${n}d${n}d${n}`}]);
  if(step!=='s') await drop(ticker); // the facts route runs the clean-up after every desktop read
 }
 const got=await rows(ticker);
 eq([got.length,got[0][0]],[1,`dt:d${n}d${n}d${n}`],`A: ${name}: one row, the desktop's linked one`);
}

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

// The same release worded differently by the two sources, at the same minute: one row, the desktop's.
const t6=at(8),near=new Date(Date.parse(t6)+45_000).toISOString(),later=new Date(Date.parse(t6)+61_000).toISOString();
const reworded=[{key:'dt:pr_666600006666000066660000',published_at:t6,source:'',title:'Announces Board and Management Changes',url:''}];
await desktop('SMA',reworded);
eq((await server('SMA',[srv('61a',near,'Sigma Holdings Limited Announces Appointment of Chief Executive Officer')])).rows[0].n,0,'desktop first: the reworded server copy is not added');
// Server first: both stay. The clean-up goes by headline alone, so it can never take the wrong one.
await server('SMB',[srv('61b',near,'Sigma Holdings Limited Announces Appointment of Chief Executive Officer')]);
await desktop('SMB',reworded);
eq(await drop('SMB'),0,'server first: the clean-up does not guess');
// More than a minute apart and worded differently: two releases. A story is still compared by headline only.
eq((await server('SMA',[srv('62a',later,'Sigma Holdings Limited Prices Offering')])).rows[0].n,1,'61 seconds apart: another release');
eq(await drop('SMA'),0,'and it stays');
eq((await server('SMA',[{key:'srvn:63a0000000000000',published_at:t6,source:'Benzinga',title:'Why Sigma Is Up',url:'https://stories.example.test/63a'}])).rows[0].n,1,'a story at the same minute is not a release');
eq(await drop('SMA'),0,'and the clean-up leaves it');
// Two different releases in one minute (common at 8:00 AM) are never taken for one.
const results='Sigma Reports Third Quarter Results',offering='Sigma Announces $20 Million Registered Direct Offering';
const deskRow=(id,title,url='')=>({key:url?`dt:${id}`:`dt:pr_${id.padEnd(24,'0')}`,published_at:t6,source:'',title,url});
eq((await server('SMC',[srv('64a',t6,results),srv('64b',t6,offering)])).rows[0].n,2,'two server releases at one minute stay two');
// The desktop has one of the two: the other is still added, whichever comes first.
await desktop('SME',[deskRow('66a',results)]);
eq((await server('SME',[srv('66a',t6,results),srv('66b',t6,offering)])).rows[0].n,1,'the release only the server found is added');
eq((await rows('SME')).map(r=>r[1]).sort(),[offering,results],'both releases, each once');
eq((await server('SME',[srv('66a',t6,results),srv('66b',t6,offering)])).rows[0].n,0,'and the next read changes nothing');
// Whatever order the two sources report in, and however often, every release either of them reported is
// there afterwards. The desktop's clean-up runs after each of its reads, as the facts route does it.
{
 const both=[srv('70a',t6,results),srv('70b',t6,offering)];
 const steps={
  s2:t=>server(t,both),
  s1:t=>server(t,[both[0]]),
  l1:t=>desktop(t,[deskRow('70c',results)]),
  l2:t=>desktop(t,[deskRow('70c',results),deskRow('70d',offering)]),
  d1:t=>desktop(t,[deskRow('70e',results,'https://dilution.news/70e')]),
 };
 const reports={s2:[results,offering],s1:[results],l1:[results],l2:[results,offering],d1:[results]};
 const names=Object.keys(steps),lost=[];
 let count=0;
 for(let code=0;code<names.length**4;code++){
  const order=[0,1,2,3].map(i=>names[Math.floor(code/names.length**i)%names.length]);
  const ticker=`Q${[2,1,0].map(i=>String.fromCharCode(65+Math.floor(count/26**i)%26)).join('')}`;
  count++;
  for(const step of order){await steps[step](ticker);if(!step.startsWith('s')) await drop(ticker);}
  const have=(await rows(ticker)).map(r=>r[1]);
  const want=[...new Set(order.flatMap(step=>reports[step]))];
  if(want.some(title=>!have.includes(title))) lost.push(order.join(' > '));
 }
 eq([count,lost],[625,[]],'no order of reads loses a release');
}
// The desktop has two, the server one of neither headline: which one it is can't be told, so it stays.
await desktop('SMH',[deskRow('69a',results),deskRow('69b','Announces Board and Management Changes')]);
eq((await server('SMH',[srv('69c',t6,'Sigma Holdings Limited Announces Appointment of Chief Executive Officer')])).rows[0].n,1,'unclear: kept');
// Its own rollback brings the headline-only save back. Applying it again removes a double of the first
// evening, and leaves any later one.
await db.exec(minuteDown);
const ceo='Sigma Holdings Limited Announces Appointment of Chief Executive Officer';
for(const [ticker,saved] of [['SMI','2026-12-28 23:20:00+00'],['SMJ','2026-12-28 23:25:00+00']]){
 await desktop(ticker,reworded);
 eq((await server(ticker,[srv('65a',t6,ceo)])).rows[0].n,1,'rolled back: added beside it, as before');
 await db.query(`update chat_gainers_news set created_at=$2 where ticker=$1 and item_key like 'srv:%'`,[ticker,saved]);
}
// (The fixture skips SQL it has already run, so a re-run needs a comment of its own.)
await db.exec(minuteUp+'\n-- again');
eq((await rows('SMI')).map(r=>r[1]),[reworded[0].title],"applied: the first evening's double goes");
eq((await rows('SMJ')).length,2,'a later one is left alone');
await db.exec(minuteUp+'\n-- and again');

// A news story ('srvn:'): saved, replaced by the press release with the same headline, dropped when
// the desktop brings the release, and never the headline under an alert.
const story=(id,h,title)=>({key:`srvn:${id.padEnd(16,'0')}`,published_at:typeof h==='string'?h:at(h),source:'Benzinga',title,url:`https://stories.example.test/${id}`});
const t5=at(0.2);
eq((await server('STO',[story('51',t5,'Story Corp Signs Deal')])).rows[0].n,1,'a story is saved');
eq((await rows('STO')).map(r=>r[0]),['srvn:5100000000000000'],'under a srvn: key');
await server('STO',[srv('52',t5,'Story Corp Signs Deal')]);
eq((await rows('STO')).map(r=>r[0]),['srv:5200000000000000'],'the press release replaces the story with the same headline');
await server('STO',[story('51',t5,'Story Corp Signs Deal')]);
eq((await rows('STO')).length,1,'and the story does not come back beside it');
// Headlines: alerts a few minutes old, today (Eastern).
const day=(await one(`select (now() at time zone 'America/New_York')::date::text d`)).d;
const minutesAgo=m=>new Date(Date.now()-m*60000).toISOString();
let sourceId=9000;
const ingest=async(sym,minutes)=>(await one(`select ingest_chat_gainers_alert('-100',$1,$2::timestamptz,$3) r`,[sourceId++,minutesAgo(minutes),`🚨 ${sym} (+52.60%) 🕒 Pre-Market\n💵 Price: $4.76\n📊 Volume: 1,234,567\n🏦 Market Cap: 18.4M · Float: 3.2M`])).r.messageId;
const headline=async ticker=>(await one(`select public.post_chat_gainers_alert_news($1::date,$2) r`,[day,ticker])).r;
const posted=async ticker=>(await db.query(`select item_key,title from chat_gainers_alert_news where day=$1::date and ticker=$2`,[day,ticker])).rows.map(r=>[r.item_key,r.title]);
// Only a story: no headline.
await ingest('HST',5);
await server('HST',[story('61',minutesAgo(20),'Why HST Is Up Today')]);
eq(await headline('HST'),{posted:false,reason:'no_news'},'C: a story alone is never the headline');
// The desktop's release then posts as it does today, though the story is newer.
await desktop('HST',[{key:'dt:hhhh1111',published_at:minutesAgo(60),source:'Business Wire',title:'HST Announces Results',url:'https://dilution.news/hhhh1111'}],day);
eq((await headline('HST')).posted,true,'C: the desktop release posts');
eq(await posted('HST'),[['dt:hhhh1111','HST Announces Results']],'C: the press release, not the newer story');
// A story newer than an old press release: stale, not the story.
await ingest('HOL',5);
await server('HOL',[srv('71',24*5,'HOL Old Release'),story('72',minutesAgo(10),'HOL Shares Jump')]);
eq(await headline('HOL'),{posted:false,reason:'stale'},'C: the newest press release decides, and it is too old');
// The server's own press release is a headline, once.
const hsr=await ingest('HSR',5);
await server('HSR',[srv('81',minutesAgo(15),'HSR Wins Contract')]);
eq(await headline('HSR'),{posted:true,alertMessageId:hsr},'a server press release is the headline');
await desktop('HSR',[{key:'dt:pr_888800008888000088880000',published_at:minutesAgo(15),source:'',title:'HSR Wins Contract',url:''}],day);
eq((await headline('HSR')).reason,'duplicate','and the desktop read does not post a second one');
eq((await posted('HSR')).length,1,'one headline for the stock');
eq((await rows('HSR')).length,1,'and one row for the release');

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
await assert.rejects(db.query(`select * from public.chat_gainers_news_reworded('AAA')`),/permission denied/);checks++;
await db.exec(`reset role`);

// Rollback (the newer migration first), then the migration again (twice: it is safe to run twice).
await db.exec(minuteDown+'\n-- again');
eq((await one(`select to_regprocedure('public.chat_gainers_news_reworded(text,jsonb)') a`)).a,null,'the helper goes with its rollback');
await db.exec(down);
eq((await one(`select to_regproc('public.save_chat_gainers_news_server(text,jsonb)') a,to_regproc('public.chat_gainers_news_drop_server_copies(text)') b`)),{a:null,b:null},'rolled back');
await assert.rejects(db.query(`insert into chat_gainers_lookup_work(day,kind,ticker) values($1,'news','ZZZ')`,[DAY]),/check/);checks++;
eq((await one(`select count(*)::int n from chat_gainers_news where item_key like 'srv%'`)).n,0,'the server rows go with the rollback');
eq((await rows('BBB')).length,1,'the desktop rows stay');
await ingest('HRB',5);
await db.query(`insert into chat_gainers_news(ticker,item_key,published_at,source,title,url) values('HRB','dt:hrb11111',now()-interval '10 minutes','Business Wire','HRB News','https://dilution.news/hrb11111')`);
eq((await headline('HRB')).posted,true,'the headline function works as before after a rollback');
await db.exec(up+'\n-- again');
await db.exec(up+'\n-- and again');
eq((await server('FFF',[srv('f1',1,'Phi Corp News')])).rows[0].n,1,'re-applies and saves');
console.log(`chat-gainers-news-server database: ${checks} checks passed`);
process.exit(0);
