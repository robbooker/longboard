// NEON-589 Desk Strip browser test fixture (ports 3589 / 54789). Synthetic data only.
import { readFile, writeFile, unlink } from 'node:fs/promises';

const dbPort = process.env.CHAT_FIXTURE_PORT || '54789';
const appPort = process.env.CHAT_APP_PORT || '3589';

const target = new URL(`.chat-desk-strip-fixture-${process.pid}.mjs`, import.meta.url);
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.replaceAll('54404', dbPort).replaceAll('3204', appPort);

// Match real PostgREST wire format for Postgres `date` columns (YYYY-MM-DD instead of ISO timestamps).
source = source.replace(
  "const send=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};",
  `const fixDates=(v)=>{if(Array.isArray(v))return v.map(fixDates);if(v&&typeof v==='object'&&!(v instanceof Date)){const o={};for(const [k,val] of Object.entries(v)){o[k]=val instanceof Date&&['starts_on','ends_on','on_date'].includes(k)?val.toISOString().slice(0,10):fixDates(val);}return o;}return v;};
  const send=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(fixDates(v)));};`,
);

// Trim select column names and add POST /test/sql for deterministic seeding inside the isolated PGlite DB.
source = source.replace(
  "const ident=x=>{if(!/^[a-z_][a-z0-9_]*$/.test(x))throw Error('Invalid SQL identifier');return '\"'+x+'\"';};",
  "const ident=x=>{const t=x.trim();if(!/^[a-z_][a-z0-9_]*$/.test(t))throw Error('Invalid SQL identifier');return '\"'+t+'\"';};",
);

source = source.replace(
  "if(url.pathname.startsWith('/auth/v1/')){",
  `if(url.pathname==='/test/sql'&&req.method==='POST'){
    try{await db.exec('reset role');const r=await db.query(payload.sql,payload.args||[]);return send({rows:r.rows});}
    catch(e){console.error('fixture /test/sql:',e.message);return send({error:e.message},400);}
    finally{await db.exec('reset role');}
  }
  if(url.pathname.startsWith('/auth/v1/')){`,
);

await writeFile(target, source);
try {
  await import(target.href);
} finally {
  await unlink(target);
}
