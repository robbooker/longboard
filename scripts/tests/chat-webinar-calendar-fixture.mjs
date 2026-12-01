// #581 Webinar calendar browser test fixture (ports 3581 / 54781). Synthetic data only.
import { readFile, writeFile, unlink } from 'node:fs/promises';

const dbPort = process.env.CHAT_FIXTURE_PORT || '54781';
const appPort = process.env.CHAT_APP_PORT || '3581';

const target = new URL(`.chat-webinar-calendar-fixture-${process.pid}.mjs`, import.meta.url);
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.replaceAll('54404', dbPort).replaceAll('3204', appPort);

// Match real PostgREST wire format for Postgres `date` columns (YYYY-MM-DD instead of Date ISO timestamps).
source = source.replace(
  "const send=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};",
  `const fixDates=(v)=>{if(Array.isArray(v))return v.map(fixDates);if(v&&typeof v==='object'&&!(v instanceof Date)){const o={};for(const [k,val] of Object.entries(v)){o[k]=val instanceof Date&&['starts_on','ends_on','on_date'].includes(k)?val.toISOString().slice(0,10):fixDates(val);}return o;}return v;};
  const send=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(fixDates(v)));};`,
);

await writeFile(target, source);
try {
  await import(target.href);
} finally {
  await unlink(target);
}
