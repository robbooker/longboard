// #387 DilutionTracker press releases: database check on the full migration chain from the mobile
// fixture (synthetic data). Saving a read stores each release once (by DilutionTracker's id),
// marks the ticker read for that Eastern day only, forgets releases past 45 days; the feed's read
// returns the asked-for tickers newest first; members can't touch either table or the functions;
// the rollback and the migration re-applying.
// Usage: node scripts/tests/chat-gainers-news-database.mjs
import assert from 'node:assert/strict';
import {readFile,writeFile,unlink} from 'node:fs/promises';
const root=new URL('../../',import.meta.url).pathname;
let source=await readFile(new URL('chat-mobile-fixture.mjs',import.meta.url),'utf8');
source=source.slice(0,source.indexOf('function user(p)'))+`
export {db,people};`;
const target=new URL(`.chat-gainers-news-db-${process.pid}.mjs`,import.meta.url);
await writeFile(target,source);
let db;try{({db}=await import(target.href));}finally{await unlink(target);}
const one=async(sql,args=[])=>(await db.query(sql,args)).rows[0];
let checks=0;const eq=(a,b,m)=>{assert.deepEqual(a,b,m);checks++;};
const up=await readFile(`${root}supabase/migrations/20261108180000_chat_gainers_news.sql`,'utf8');
const down=await readFile(`${root}supabase/rollbacks/20261108180000_chat_gainers_news.down.sql`,'utf8');
const up561=await readFile(`${root}supabase/migrations/20261202130000_chat_gainers_news_no_url.sql`,'utf8');
const down561=await readFile(`${root}supabase/rollbacks/20261202130000_chat_gainers_news_no_url.down.sql`,'utf8');
const hoursAgo=h=>new Date(Date.now()-h*3_600_000).toISOString();
const item=(key,h,title=`Release ${key}`,source='ACCESS Newswire')=>({key:`dt:${key}`,published_at:hoursAgo(h),source,title,url:`https://dilution.news/${key}`});
const save=(day,ticker,items)=>db.query(`select public.save_chat_gainers_news($1::date,$2,$3::jsonb) n`,[day,ticker,JSON.stringify(items)]);
const checked=async day=>(await db.query(`select ticker from chat_gainers_news_checked($1::date)`,[day])).rows.map(r=>r.ticker);
const feed=async(tickers,sinceH=24*30)=>(await db.query(`select ticker,item_key,source,title from chat_gainers_news_for($1::text[],$2::timestamptz)`,[tickers,hoursAgo(sinceH)])).rows;

eq(await checked('2026-11-09'),[],'nothing read yet');
eq((await save('2026-11-09','SMX',[item('a1',2),item('a2',30),item('a3',24*60)])).rows[0].n,3,'three saved');
eq(await checked('2026-11-09'),['SMX'],'SMX read today');
eq(await checked('2026-11-10'),[],'the next day starts fresh');
eq((await one(`select count(*)::int n from chat_gainers_news where ticker='SMX'`)).n,2,'past 45 days forgotten');
// The same release read again changes nothing new; a renamed headline is updated in place.
await save('2026-11-09','SMX',[item('a1',2,'Release a1 (updated)')]);
eq((await feed(['SMX'])).map(r=>[r.item_key,r.title]),[['dt:a1','Release a1 (updated)'],['dt:a2','Release a2']],'once each, newest first');
// A read with no releases still marks the day.
eq((await save('2026-11-09','NONE',[])).rows[0].n,0,'empty read');
eq(await checked('2026-11-09'),['NONE','SMX'],'empty read counts');
eq((await one(`select items from chat_gainers_news_checks where day='2026-11-09' and ticker='NONE'`)).items,0,'0 items noted');
await save('2026-11-09','AEHL',[item('b1',5,'Antelope news','GlobeNewswire')]);
eq((await feed(['SMX','AEHL'])).map(r=>[r.ticker,r.item_key,r.source]),[['SMX','dt:a1','ACCESS Newswire'],['AEHL','dt:b1','GlobeNewswire'],['SMX','dt:a2','ACCESS Newswire']],'across tickers, newest first');
eq((await feed(['AEHL'])).length,1,'only the asked-for tickers');
eq((await feed(['SMX'],10)).map(r=>r.item_key),['dt:a1'],'since a time');
await assert.rejects(save('2026-11-09','bad ticker',[]),/check/);checks++;
await assert.rejects(save('2026-11-09','SMX',[{...item('c1',1),url:'javascript:alert(1)'}]),/check/);checks++;
await assert.rejects(save('2026-11-09','SMX',[{...item('c2',1),title:''}]),/check/);checks++;

// #561: linkless redesigned-layout releases, old->new deduplication, new->old link upgrade,
// and suffix-match headline dedupe (new layout dropping company-name prefix within 60s, >= 20 chars).
const FULL_PR='Sol-Gel Technologies Announces Positive Top-Line Results from Pivotal Phase 3 Clinical Trial';
const SHORT_PR='Announces Positive Top-Line Results from Pivotal Phase 3 Clinical Trial';
const t0=hoursAgo(1);
const t0Plus30s=new Date(Date.parse(t0)+30_000).toISOString();
const t0Minus2h=new Date(Date.parse(t0)-2*3_600_000).toISOString();

// Arrival order 1: linkless first, then linked (different prefix, within 60s) -> linked wins, 1 row.
await save('2026-11-09','SLGL',[{key:'dt:pr_aaaabbbbccccddddeeeeffff',published_at:t0,source:'',title:SHORT_PR,url:''}]);
eq((await feed(['SLGL'])).map(r=>[r.item_key,r.title,r.source]),[['dt:pr_aaaabbbbccccddddeeeeffff',SHORT_PR,'']],'linkless new-layout release saved');
await save('2026-11-09','SLGL',[{key:'dt:old99999',published_at:t0Plus30s,source:'GlobeNewswire',title:FULL_PR,url:'https://dilution.news/old99999'}]);
eq((await feed(['SLGL'])).map(r=>[r.item_key,r.title,r.source]),[['dt:old99999',FULL_PR,'GlobeNewswire']],'suffix match within 60s: linked old-layout upgrades linkless row');

// Arrival order 2: linked already saved, then linkless arrives (different prefix, equal time) -> linked stays, 1 row.
await save('2026-11-10','SLGL',[{key:'dt:pr_aaaabbbbccccddddeeeeffff',published_at:t0Plus30s,source:'',title:SHORT_PR,url:''}]);
eq((await feed(['SLGL'])).map(r=>[r.item_key,r.title,r.source]),[['dt:old99999',FULL_PR,'GlobeNewswire']],'suffix match within 60s: linkless duplicate skipped when linked exists');

// Suffix match 2 hours apart -> TWO separate releases.
await save('2026-11-10','SLGL',[{key:'dt:pr_2hour000000000000000000',published_at:t0Minus2h,source:'',title:SHORT_PR,url:''}]);
eq((await feed(['SLGL'])).length,2,'suffix match 2 hours apart kept as two releases');

// Short common tail (< 20 chars) at the exact same timestamp -> TWO separate releases.
await save('2026-11-10','TAIL',[
 {key:'dt:tailold1',published_at:t0,source:'GlobeNewswire',title:'Acme Corp Financial Results',url:'https://dilution.news/tailold1'},
]);
await save('2026-11-10','TAIL',[
 {key:'dt:pr_tailnew0000000000000000',published_at:t0,source:'',title:'Financial Results',url:''},
]);
eq((await feed(['TAIL'])).length,2,'short common tail (<20 chars) at equal time kept as two releases');

// #561 drift guard refuses when already applied, passes after rollback, and re-applies cleanly.
await assert.rejects(db.exec(`begin;${up561}\n-- guard\n;commit;`),/save_chat_gainers_news is not the expected definition/);checks++;
await db.exec('rollback');
await db.exec(down561);
eq((await one(`select to_regproc('public.chat_gainers_same_news_release(text,timestamptz,text,timestamptz)') f`)).f,null,'561 helper dropped on rollback');
await assert.rejects(save('2026-11-10','SLGL',[{key:'dt:pr_111122223333444455556666',published_at:hoursAgo(1),source:'',title:'No link',url:''}]),/check/);checks++;
await db.exec(up561+'\n-- again561');
await save('2026-11-10','SLGL',[{key:'dt:pr_111122223333444455556666',published_at:hoursAgo(0.5),source:'',title:'Another PR',url:''}]);
eq((await feed(['SLGL'])).length,2,'561 re-applied and saves linkless release');

// Members never read the tables or call the functions themselves.
await db.exec(`set role authenticated`);
await assert.rejects(db.query('select * from chat_gainers_news'),/permission denied/);checks++;
await assert.rejects(db.query('select * from chat_gainers_news_checks'),/permission denied/);checks++;
await assert.rejects(feed(['SMX']),/permission denied/);checks++;
await assert.rejects(checked('2026-11-09'),/permission denied/);checks++;
await assert.rejects(save('2026-11-09','SMX',[]),/permission denied/);checks++;
await db.exec(`reset role`);

// Rollback, then the migration again.
await db.exec(down);
eq((await one(`select to_regclass('public.chat_gainers_news') a,to_regclass('public.chat_gainers_news_checks') b`)),{a:null,b:null},'rolled back');
await db.exec(up+"\n-- again");
eq((await one('select count(*)::int n from chat_gainers_news')).n,0,'re-applies');
console.log(`chat-gainers-news database: ${checks} checks passed`);
process.exit(0);
