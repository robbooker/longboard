// Webinar follow-ups browser test fixture (ports 3621 / 54821): the shared chat fixture plus
// POST /test/sql for seeding and reading webinar rows. Synthetic data only.
import { readFile, writeFile, unlink } from 'node:fs/promises';

const dbPort = process.env.CHAT_FIXTURE_PORT || '54821';
const appPort = process.env.CHAT_APP_PORT || '3621';

const target = new URL(`.chat-webinar-followups-fixture-${process.pid}.mjs`, import.meta.url);
let source = await readFile(new URL('chat-mobile-fixture.mjs', import.meta.url), 'utf8');
source = source.replaceAll('54404', dbPort).replaceAll('3204', appPort);

// supabase-js select lists written with spaces after the commas ("id, first_name").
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
