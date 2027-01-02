import { createServer } from 'node:http';
import { readFile } from 'node:fs/promises';
import { PGlite } from '@electric-sql/pglite';
import { vector } from '@electric-sql/pglite-pgvector';
const root=new URL('../../',import.meta.url).pathname;
const db=new PGlite({extensions:{vector}});
// Fixtures built on this one load some later migrations early, which the catch-up below skips,
// or again afterwards, which then does nothing. Only migration-sized SQL is remembered: short
// statements such as each request's role switch (and test controls) must run every time,
// otherwise the session stays on whichever role last switched for real.
const ran=new Set(),exec=db.exec.bind(db);let caughtUp=false;
db.exec=sql=>{if(sql.length<400)return exec(sql);if(caughtUp&&ran.has(sql))return Promise.resolve([]);ran.add(sql);return exec(sql);};
await db.exec(`create role anon; create role authenticated; create role service_role bypassrls;
create schema extensions; create schema auth; create table auth.users(id uuid primary key);
create function auth.uid() returns uuid language sql stable as $$select nullif(current_setting('request.jwt.claim.sub',true),'')::uuid$$;
grant usage on schema auth,public to anon,authenticated,service_role;
create table profiles(id uuid primary key,email text,role text);
create table user_tags(user_id uuid,tag text);
grant select on profiles,user_tags to authenticated,service_role;
alter table profiles enable row level security;
create policy self on profiles for select to authenticated using(id=auth.uid());
alter default privileges in schema public grant all on tables to service_role;
create publication supabase_realtime;`);
for(const file of ['20260827135528_public_chat_guest_room.sql','20260901125001_longboard_chat_admin_buddy.sql','20260915115419_chat_member_direct_messages.sql','20260915204338_chat_social_room.sql','20260915225504_member_chat_search.sql','20260915231144_chat_semantic_search.sql','20260915232125_chat_shortscout_admin_room.sql']) await db.exec(await readFile(`${root}/supabase/migrations/${file}`,'utf8'));
const people=['Alice','Bob','Mallory'].map((name,i)=>({id:`00000000-0000-4000-8000-00000000000${i+1}`,email:`${name.toLowerCase()}@example.test`,name}));
const users=new Map();
for(const p of people){
 await db.query('insert into auth.users values($1)',[p.id]); await db.query("insert into profiles values($1,$2,'user')",[p.id,p.email]);
 const m=(await db.query('select longboard_chat_link_member($1,$2,null) as m',[p.id,p.name])).rows[0].m;
 p.member=m;
 const token=[{alg:'HS256',typ:'JWT'},{sub:p.id,session_id:p.session=crypto.randomUUID(),role:'authenticated',exp:Math.floor(Date.now()/1000)+86400,aud:'authenticated'},'signature'].map((x)=>Buffer.from(typeof x==='string'?x:JSON.stringify(x)).toString('base64url')).join('.');
 p.token=token; users.set(token,p);
 await db.query('insert into longboard_chat_messages(guest_id,member_id,author_label,body) values($1,$1,$2,$3)',[m.id,p.name,p.name==='Bob'?'Happy to compare notes on this morning’s session.':p.name==='Alice'?'Good morning, Longboard!':'Looking forward to the discussion.']);
}
await db.query("update profiles set role='admin' where email='alice@example.test'");
const bobRequest=(await db.query("select longboard_chat_dm_action($1,'request',$2,'Hi Alice! Would you like to compare notes on the morning session?',$3,null) as r",[people[1].id,people[0].member.id,crypto.randomUUID()])).rows[0].r;
for(let i=0;i<80;i++) await db.query("insert into longboard_chat_messages(guest_id,member_id,author_label,body,created_at) values($1,$1,'Bob',$2,now()+($3 * interval '1 second'))",[people[1].member.id,`History message ${i+1}`,i-79]);
await db.query('update longboard_chat_embeddings set embedding=$1',[JSON.stringify([1,...Array(1535).fill(0)])]);
await db.exec(await readFile(`${root}/supabase/migrations/20260916142421_shared_chat_login.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260916160122_chat_message_actions.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260916171034_private_chat_features.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260916174554_chat_feature_notifications.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260916210308_chat_feature_publish_approval.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260917151325_chat_feature_archive.sql`,'utf8'));
await db.query("insert into chat_feature_members values($1,'owner'),($2,'participant')",[people[0].id,people[1].id]);
await db.query("insert into longboard_chat_messages(id,guest_id,member_id,author_label,body) values('20000000-0000-4000-8000-000000000001',$1,$1,'Alice','Reaction tooltip verification message')",[people[0].member.id]);
for(const [i,p] of people.entries()) await db.query("insert into longboard_chat_reactions(message_id,guest_id,active) values('20000000-0000-4000-8000-000000000001',$1,$2)",[p.member.id,i<2]);
const scoutId='00000000-0000-4000-8000-000000000099';
const scoutToken='s'.repeat(43);
await db.query('insert into chat_accounts(id) values($1)',[scoutId]);
await db.query("insert into chat_provider_identities(provider,subject,account_id,membership_level) values('shortscout',$1,$1,'mastermind')",[scoutId]);
const {createHash}=await import('node:crypto');
await db.query("insert into chat_sessions(token_hash,account_id,expires_at) values($1,$2,now()+interval '12 hours')",[createHash('sha256').update(scoutToken).digest('hex'),scoutId]);
const scoutMember=(await db.query("select longboard_chat_link_member($1,'Scout Tester',null) as m",[scoutId])).rows[0].m;
await db.query("insert into longboard_chat_messages(guest_id,member_id,room_slug,author_label,body) values($1,$1,'shortscout','Scout Tester','Welcome to the SS member room.')",[scoutMember.id]);
await db.exec(await readFile(`${root}/supabase/migrations/20260916211649_chat_room_summary_inbox.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260916213912_chat_activity_notifications.sql`,'utf8'));
await db.query("insert into longboard_chat_messages(guest_id,member_id,author_label,body,room_slug) values($1,$1,'Bob','@Alice please check SOCIAL','social')",[people[1].member.id]);
await db.exec(await readFile(`${root}/supabase/migrations/20260917020216_chat_thread_counts.sql`,'utf8'));
await db.exec(`create schema storage;create table storage.buckets(id text primary key,name text,public boolean,file_size_limit bigint,allowed_mime_types text[]);`);
await db.exec(await readFile(`${root}/supabase/migrations/20260917030546_chat_attachments.sql`,'utf8'));
const objects=new Map(),uploadTokens=new Map(),downloadTokens=new Map();
console.log('Isolated chat fixture server on http://127.0.0.1:54404. Test users: alice@example.test, bob@example.test, mallory@example.test; password: demo-only');
await db.exec(await readFile(`${root}/supabase/migrations/20260917135451_chat_announcement_rooms.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260917195530_chat_room_unread.sql`,'utf8'));
await db.exec(await readFile(`${root}/supabase/migrations/20260917201156_chat_feature_priority.sql`,'utf8'));
await db.exec("insert into user_tags(user_id,tag) values('00000000-0000-4000-8000-000000000001','boardroom-cohort-1'),('00000000-0000-4000-8000-000000000002','boardroom-cohort-2'),('00000000-0000-4000-8000-000000000003','boardroom-cohort-3')");
await db.exec(await readFile(`${root}/supabase/migrations/20260917202524_chat_boardroom_access.sql`,'utf8'));
// Sign-in checks the account and its Auth session (P3).
await db.exec(`alter table auth.users add column if not exists deleted_at timestamptz,add column if not exists banned_until timestamptz;
create table if not exists auth.sessions(id uuid primary key,user_id uuid references auth.users on delete cascade,not_after timestamptz);`);
for(const p of people)await db.query('insert into auth.sessions(id,user_id) values($1,$2)',[p.session,p.id]);
// Synthetic Vault interface for the private AI fixture. No external services.
await db.exec(`create schema vault;
create table vault.secrets(id uuid primary key default gen_random_uuid(), name text unique, secret text);
create view vault.decrypted_secrets as select id,name,secret as decrypted_secret from vault.secrets;
create function vault.create_secret(v text,n text) returns uuid language sql as $$
 insert into vault.secrets(name,secret) values(n,v) returning id $$;
create function vault.update_secret(i uuid,v text) returns void language sql as $$
 update vault.secrets set secret=v where id=i $$;`);
// Then every later migration, so the fixture keeps up with the app.
const {readdir}=await import('node:fs/promises');
// Skipped: promotes one production account, which doesn't exist here.
// Also skipped: the broker key and order switch migrations. Their tables (user_broker_keys,
// app_settings, the Vault) belong to the trading side of the app and are not part of this chat
// fixture; lib/__tests__/brokerKeySecretOwnership.test.ts and appSettingsMemberWrites.test.ts run them.
// And the essays and Boardroom write migrations: the essays index and the Boardroom tables are not
// part of this chat fixture; lib/__tests__/essaysScheduledAdminOnly.test.ts and boardroomMemberWrites.test.ts run them.
// CHAT_FIXTURE_DEFER_MIGRATIONS: comma-separated migration files a test applies itself later
// (after seeding rows the way production had them), through /test/exec.
const productionOnly=['20261002203642_chat_jammie_administrator.sql','20270204120000_broker_key_secret_ownership.sql','20270204120100_app_settings_no_member_writes.sql','20270205120000_essays_scheduled_admin_only.sql','20270205120100_boardroom_member_writes.sql',...(process.env.CHAT_FIXTURE_DEFER_MIGRATIONS||'').split(',').filter(Boolean)];
if(productionOnly.includes('20270214120000_chat_ai_replies.sql'))productionOnly.push('20270217120000_chat_two_bots.sql');
if(productionOnly.includes('20270217120000_chat_two_bots.sql'))productionOnly.push('20270218120000_chat_sol_alerts.sql');
if(productionOnly.includes('20270218120000_chat_sol_alerts.sql'))productionOnly.push('20270226120000_chat_inner_circle_room.sql');
if(productionOnly.includes('20270218120000_chat_sol_alerts.sql'))productionOnly.push('20270303120000_chat_club_postcards.sql');
if(productionOnly.includes('20270303120000_chat_club_postcards.sql'))productionOnly.push('20270304120000_chat_short_seller_postcards.sql');
if(productionOnly.includes('20270216120000_chat_big_news.sql'))productionOnly.push('20270301120000_chat_chart_drawings_alerts.sql');
if(productionOnly.some(f=>['20261111170000_chat_merge_linked_profiles.sql','20261209120000_chat_member_managers.sql','20261109100000_members_stripe.sql','20270224120000_member_product_lists.sql'].includes(f)))productionOnly.push('20270305120000_member_master_list.sql');
if(productionOnly.includes('20270305120000_member_master_list.sql'))productionOnly.push('20270306120000_member_one_sign_in.sql');
if(productionOnly.includes('20270305120000_member_master_list.sql'))productionOnly.push('20270307120000_chat_member_badges.sql');
// The code join edits functions as the two files below leave them: without either, it waits too.
if(['20270306120000_member_one_sign_in.sql','20261019150000_chat_activity_inbox_fast.sql'].some(f=>productionOnly.includes(f)))productionOnly.push('20270308120000_chat_join_code_account.sql');
for(const file of (await readdir(`${root}/supabase/migrations`)).filter(f=>f>'20260917202524_'&&!productionOnly.includes(f)).sort()){
 const sql=await readFile(`${root}/supabase/migrations/${file}`,'utf8');
 if(!ran.has(sql))try{await db.exec(sql);}catch(e){throw Error(`${file}: ${e.message}`);}
}
caughtUp=true;
// The nightly ShortScout copy (A6) has a current answer for every ShortScout identity here.
await db.exec(`create function public.fixture_shortscout_copy() returns trigger language plpgsql as $f$ begin
 if new.provider='shortscout' then insert into public.chat_shortscout_authorization(subject,decision,membership_level,checked_at,valid_until)
  values(new.subject,'allow',coalesce(new.membership_level,'mastermind'),now(),now()+interval '30 days') on conflict(subject) do nothing; end if; return new; end $f$;
create trigger fixture_shortscout_copy after insert on public.chat_provider_identities for each row execute function public.fixture_shortscout_copy();
insert into public.chat_shortscout_authorization(subject,decision,membership_level,checked_at,valid_until)
 select subject,'allow',coalesce(membership_level,'mastermind'),now(),now()+interval '30 days' from public.chat_provider_identities where provider='shortscout' on conflict(subject) do nothing;`);
function user(p){return {id:p.id,email:p.email,role:'authenticated',aud:'authenticated',app_metadata:{provider:'email'},user_metadata:{},created_at:new Date().toISOString()};}
function session(p){return {access_token:p.token,refresh_token:`refresh-${p.id}`,token_type:'bearer',expires_in:86400,user:user(p)};}
const fixtureLinks=new Map();
let queue=Promise.resolve();
createServer((req,res)=>{queue=queue.then(async()=>{
 res.setHeader('Access-Control-Allow-Origin','http://localhost:3204');res.setHeader('Access-Control-Allow-Headers','authorization,apikey,content-type,x-client-info,prefer,accept-profile,content-profile,x-supabase-api-version,x-upsert,cache-control');res.setHeader('Access-Control-Allow-Methods','GET,POST,PUT,PATCH,DELETE,OPTIONS');
 if(req.method==='OPTIONS'){res.writeHead(204);res.end();return;}
 const send=(v,status=200)=>{res.writeHead(status,{'content-type':'application/json'});res.end(JSON.stringify(v));};
 const url=new URL(req.url,'http://localhost');
 if(url.pathname==='/test/scout') {res.writeHead(302,{'Set-Cookie':`lb-chat-session=${scoutToken}; Path=/; HttpOnly; SameSite=Lax`,'Location':'http://localhost:3204/chat?room=shortscout&popout=1'});res.end();return;}
 const chunks=[];for await(const chunk of req)chunks.push(chunk);const bytes=Buffer.concat(chunks);
 const bearer=(req.headers.authorization||'').replace(/^Bearer /,'');const person=users.get(bearer);
 if(url.pathname.startsWith('/storage/v1/')){
  const path=url.pathname.slice('/storage/v1/'.length),service=bearer==='test-service-role';
  const prefix='object/upload/sign/chat-attachments/';
  if(path.startsWith(prefix)){
   const object=path.slice(prefix.length),token=url.searchParams.get('token');
   if(req.method==='POST'&&service){const key=crypto.randomUUID();uploadTokens.set(key,object);return send({url:`/object/upload/sign/chat-attachments/${object}?token=${key}`});}
   if(req.method==='PUT'&&uploadTokens.get(token)===object){if(objects.has(object))return send({message:'exists'},409);objects.set(object,{bytes,mime:req.headers['content-type']});return send({Key:object});}
   return send({message:'Forbidden'},403);
  }
  if(path.startsWith('object/chat-attachments/')&&service&&req.method==='GET'){const object=objects.get(path.slice('object/chat-attachments/'.length));if(!object)return send({message:'Not found'},404);res.writeHead(200,{'content-type':object.mime});return res.end(object.bytes);}
  if(path.startsWith('object/sign/chat-attachments/')&&service){const object=path.slice('object/sign/chat-attachments/'.length),token=crypto.randomUUID();downloadTokens.set(token,object);return send({signedURL:`/object/sign/chat-attachments/${object}?token=${token}`});}
  if(path.startsWith('object/sign/chat-attachments/')&&req.method==='GET'){
   const object=objects.get(downloadTokens.get(url.searchParams.get('token')));if(!object)return send({message:'Not found'},404);res.writeHead(200,{'content-type':object.mime});return res.end(object.bytes);
  }
  if(path.startsWith('object/chat-attachments/')&&service&&req.method==='POST'){const object=path.slice('object/chat-attachments/'.length);if(objects.has(object))return send({message:'exists'},409);objects.set(object,{bytes,mime:req.headers['content-type']});return send({Key:object});}
  if(path==='object/chat-attachments'&&service&&req.method==='DELETE'){for(const key of JSON.parse(bytes.toString()).prefixes)objects.delete(key);return send([]);}
  return send({message:'Storage route unavailable'},404);
 }
 const body=bytes.toString(),payload=body?JSON.parse(body):{};
 if(url.pathname.startsWith('/auth/v1/')){
  if(process.env.CHAT_FIXTURE_ONE_SIGNIN==='on'){
   if(url.pathname.startsWith('/auth/v1/admin/users/')){
    const p=people.find(p=>p.id===url.pathname.split('/').pop());
    return p?send(user(p)):send({},404);
   }
   if(url.pathname.endsWith('/generate_link')){
    const p=people.find(p=>p.email===payload.email);
    if(!p)return send({},404);
    const hash=crypto.randomUUID();
    fixtureLinks.set(hash,p);
    return send({...user(p),hashed_token:hash});
   }
   if(url.pathname.endsWith('/verify')){
    const p=fixtureLinks.get(payload.token_hash);
    fixtureLinks.delete(payload.token_hash);
    return p?send(session(p)):send({},400);
   }
  }
  if(url.pathname.endsWith('/token')) {const p=people.find(p=>p.email===payload.email||`refresh-${p.id}`===payload.refresh_token);return p&&(!payload.password||payload.password==='demo-only')?send(session(p)):send({msg:'Invalid credentials'},400);}
  if(url.pathname.endsWith('/user'))return person?send(user(person)):send({msg:'Not signed in'},401);
  if(url.pathname.endsWith('/logout'))return send({});
 }
 if(!url.pathname.startsWith('/rest/v1/'))return send({},404);
 const role=bearer==='test-service-role'?'service_role':person?'authenticated':'anon';
 const ident=x=>{if(!/^[a-z_][a-z0-9_]*$/.test(x))throw Error('Invalid SQL identifier');return '"'+x+'"';};
 try{
  await db.exec(`reset role;set role ${role}`);await db.query("select set_config('request.jwt.claim.sub',$1,false)",[person?.id||'']);
  let rows;
  if(url.pathname.includes('/rpc/')){
   const fn=url.pathname.split('/').pop();const entries=Object.entries(payload);const args=entries.map(([k],i)=>`${ident(k)} => $${i+1}`).join(',');
   if(['chat_thread_counts','search_longboard_chat','longboard_chat_search_context','search_longboard_chat_semantic','claim_longboard_chat_embeddings'].includes(fn)||(await db.query('select 1 from pg_proc where proname=$1 and proretset',[fn])).rows.length) return send((await db.query(`select * from public.${ident(fn)}(${args})`,entries.map(([,v])=>v))).rows);
   rows=(await db.query(`select to_jsonb(public.${ident(fn)}(${args})) as result`,entries.map(([,v])=>v))).rows;return send(rows[0].result);
  }
  const table=ident(url.pathname.split('/').pop()); const values=[];const bind=v=>{values.push(v);return '$'+values.length;};
  const filters=[];
  for(const [key,value]of url.searchParams){if(['select','limit','offset','order','on_conflict','columns'].includes(key))continue;if(key==='or'){
   // or=(a.eq.1,b.is.null,and(c.lt.2,d.neq.3)) as PostgREST reads it.
   const split=t=>{const parts=[];let depth=0,start=0;for(let i=0;i<t.length;i++){if(t[i]==='(')depth++;else if(t[i]===')')depth--;else if(t[i]===','&&!depth){parts.push(t.slice(start,i));start=i+1;}}return [...parts,t.slice(start)];};
   const cond=part=>{if(part.startsWith('and('))return '('+split(part.slice(4,-1)).map(cond).join(' and ')+')';const [column,op,...rest]=part.split('.'),val=rest.join('.');
    if(op==='is'&&val==='null')return ident(column)+' is null';const sign={eq:'=',neq:'<>',gt:'>',gte:'>=',lt:'<',lte:'<='}[op];if(!sign)throw Error('bad or');return `${ident(column)} ${sign} ${bind(val)}`;};
   filters.push('('+split(value.slice(1,-1)).map(cond).join(' or ')+')');continue;
  }const [op,...rest]=value.split('.');const v=rest.join('.');if(op==='is'&&v==='null'){filters.push(ident(key)+' is null');}else if(op==='in'){filters.push(`${ident(key)} in (${v.slice(1,-1).split(',').map(bind).join(',')})`);}else if(op==='not'&&v.startsWith('in.')){filters.push(`${ident(key)} not in (${v.slice(4,-1).split(',').map(bind).join(',')})`);}else if(['eq','neq','gt','gte','lt','lte'].includes(op)){filters.push(`${ident(key)} ${{eq:'=',neq:'<>',gt:'>',gte:'>=',lt:'<',lte:'<='}[op]} ${bind(v)}`);}else if(op==='cs')filters.push(`${ident(key)} @> ${bind(v)}::uuid[]`);else if(op==='ilike')filters.push(`${ident(key)} ilike ${bind(v)}`);else if(op==='like')filters.push(`${ident(key)} like ${bind(v)}`);else throw Error('Unsupported filter '+op);}
  const where=filters.length?' where '+filters.join(' and '):'';
  const projection=url.searchParams.get('select')||'*';
  const releaseProjection='release:chat_feature_releases(pr_number,head_sha,version,state,approved_at,outcome)';
  const fields=projection.replace(releaseProjection,'release_fixture').split(',').map(x=>x==='*'?'*':x==='release_fixture'&&table==='"chat_feature_requests"'?'(select to_jsonb(r) from public.chat_feature_releases r where r.request_id=chat_feature_requests.id) as release':ident(x)).join(',');let sql;
  if(req.method==='GET'||req.method==='HEAD'){
   sql=`select ${fields} from public.${table}${where}`;
   if(url.searchParams.has('order')){sql+=' order by '+url.searchParams.get('order').split(',').map(x=>{const [col,dir,nulls]=x.split('.');return ident(col)+(dir==='desc'?' desc':' asc')+(nulls==='nullslast'?' nulls last':nulls==='nullsfirst'?' nulls first':'');}).join(',');}
   // PostgREST paging (feature lists page with offset).
   if(url.searchParams.has('offset'))sql+=' offset '+bind(Number(url.searchParams.get('offset')));
   if(url.searchParams.has('limit'))sql+=' limit '+bind(Number(url.searchParams.get('limit')));
  }else if(req.method==='POST'){
   // One row, or several (#503: a list, as supabase-js sends a bulk insert, with its `columns`).
   const list=Array.isArray(payload)?payload:[payload],entries=Object.entries(list[0]);sql=`insert into public.${table}(${entries.map(([k])=>ident(k)).join(',')}) values${list.map(row=>`(${entries.map(([k])=>bind(row[k])).join(',')})`).join(',')}`;
   if(req.headers.prefer?.includes('resolution=ignore-duplicates'))sql+=' on conflict do nothing';
   if(req.headers.prefer?.includes('resolution=merge-duplicates')) {const cols=url.searchParams.get('on_conflict').split(',');sql+=` on conflict(${cols.map(ident).join(',')}) do update set `+entries.filter(([k])=>!cols.includes(k)).map(([k])=>`${ident(k)}=excluded.${ident(k)}`).join(',');}
   sql+=' returning '+fields;
  }else if(req.method==='PATCH'){sql=`update public.${table} set `+Object.entries(payload).map(([key,value])=>ident(key)+'='+bind(value)).join(',')+where+' returning '+fields;}else if(req.method==='DELETE'){sql=`delete from public.${table}${where} returning ${fields}`;}else throw Error('Unsupported method');
  rows=(await db.query(sql,values)).rows;
  if(req.method==='HEAD'){res.writeHead(200,{'content-range':`0-${Math.max(0,rows.length-1)}/${rows.length}`});res.end();return;}
  if(req.headers.accept?.includes('vnd.pgrst.object'))return rows.length===1?send(rows[0]):send({code:'PGRST116',details:`The result contains ${rows.length} rows`,message:'Not a single row'},406);
  send(rows);
 }catch(e){console.error(`fixture ${req.method} ${url.pathname}: ${e.message}`);send({message:e.message,code:e.code||'TEST_ERROR',details:''},400);}finally{await db.exec('reset role');}
}).catch(e=>{console.error(e.message);res.end();});}).listen(54404,'127.0.0.1');
