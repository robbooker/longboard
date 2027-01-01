-- Directory labels have no grant mappings. No sign-in, billing or mail code reads this table.
set local lock_timeout = '5s';
insert into public.member_products(key,name) values
 ('longboard-boardroom','Longboard Boardroom'), ('ss-mastermind','SS Mastermind') on conflict(key) do nothing;

create table public.member_person_products (
 person_id uuid not null references public.member_people(id) on delete cascade,
 product_key text not null references public.member_products(key)
   check (product_key in ('longboard-boardroom','ss-mastermind')),
 created_at timestamptz not null default now(),
 primary key(person_id,product_key)
);
alter table public.member_person_products enable row level security;
revoke all on public.member_person_products from public,anon,authenticated,service_role;
grant select on public.member_person_products to service_role;

-- Only the directory writer may use the system identity. Keep the FK for human actors.
alter table public.chat_member_manager_log alter column actor_user_id drop not null;
alter table public.chat_member_manager_log drop constraint if exists member_directory_actor;
alter table public.chat_member_manager_log add constraint member_directory_actor check
 (actor_user_id is not null or (actor_email is not distinct from 'System' and
  action in ('tag_add','tag_remove') and metadata @> '{"directory":true}'));

-- Preserve even the no_purchase response for previously unknown addresses.
alter table public.member_people add column directory_created boolean not null default false;
-- On re-apply recover provenance from retained creation records.
update public.member_people p set directory_created=true where exists (
 select from public.chat_member_manager_log l where l.target_person_id=p.id
 and l.metadata @> '{"directory":true,"created":true}'
);
create or replace function public.member_open_chat_session(p_email text,p_session_hash text,p_expires_at timestamptz) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare person public.member_people; account uuid;
begin
 if p_session_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid_session'; end if;
 select * into person from public.member_people where email=lower(btrim(p_email)) for update;
 if not found or (person.directory_created and person.chat_account_id is null
   and not exists(select from public.member_entitlements where person_id=person.id)
   and not exists(select from public.member_purchases where person_id=person.id)) then return jsonb_build_object('status','no_purchase'); end if;
 if exists(select 1 from public.profiles where lower(btrim(email))=person.email) then
  return jsonb_build_object('status','longboard_account');
 end if;
 if cardinality(public.member_email_entitlements(person.email))=0 then return jsonb_build_object('status','no_access'); end if;
 account:=person.chat_account_id;
 if account is null then
  insert into public.chat_accounts default values returning id into account;
  update public.member_people set chat_account_id=account,linked_at=now(),updated_at=now() where id=person.id;
 end if;
 insert into public.chat_sessions(token_hash,account_id,expires_at) values(p_session_hash,account,p_expires_at);
 return jsonb_build_object('status','ok','account',account,
  'member',exists(select 1 from public.longboard_chat_members m where m.user_id=account));
end $$;

-- Also keep directory-only addresses out of explicit welcome requests.
create or replace function public.member_welcome_claim(p_person uuid,p_mode text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.member_people;
begin
 if p_mode not in ('first','admin') then raise exception 'invalid_mode'; end if;
 update public.member_people set welcome_status='pending',welcome_attempts=welcome_attempts+1,welcome_error=null,
  welcome_updated_at=now(),updated_at=now()
 where id=p_person and (not directory_created
  or exists(select from public.member_purchases where person_id=p_person)
  or cardinality(public.member_email_entitlements(email))>0)
  and (p_mode='admin' or welcome_status is null)
 returning * into r;
 if r.id is null then return null; end if;
 return to_jsonb(r);
end $$;

-- Shared write path. A missing person is created only on addition. No upsert updates.
create function public.member_set_product(p_email text,p_product text,p_add boolean,
 p_actor uuid,p_actor_email text,p_name text default null) returns uuid
language plpgsql security definer set search_path='' as $$
declare
 addr text := lower(btrim(p_email));
 pid uuid;
 label text;
 actor text := case when p_actor is null then 'System' else p_actor_email end;
begin
 if p_product is null or p_product not in ('longboard-boardroom','ss-mastermind') or p_add is null then
  raise exception 'invalid_product';
 end if;
 if p_add then
  insert into public.member_people(email,name,directory_created) values(addr,nullif(btrim(p_name),''),true)
   on conflict(email) do nothing returning id into pid;
  if found then
   insert into public.chat_member_manager_log(actor_user_id,actor_email,target_person_id,target_email,action,subject,metadata)
    values(p_actor,actor,pid,addr,'tag_add','Directory entry','{"directory":true,"created":true}');
  end if;
 end if;
 select id into pid from public.member_people where email=addr;
 if pid is null then return null; end if;
 select name into label from public.member_products where key=p_product;
 if p_add then
  insert into public.member_person_products(person_id,product_key) values(pid,p_product) on conflict do nothing;
 else
  delete from public.member_person_products where person_id=pid and product_key=p_product;
 end if;
 if found then
  insert into public.chat_member_manager_log(actor_user_id,actor_email,target_person_id,target_email,action,subject,metadata)
   values(p_actor,actor,pid,addr,case when p_add then 'tag_add' else 'tag_remove' end,label,
    jsonb_build_object('directory',true,'product',p_product));
 end if;
 return pid;
end $$;

-- A profile may precede its chat account. Never manufacture a link from an email.
-- A chat name is a nickname, never a person's name, so it isn't used here.
create view public.member_boardroom_sources with (security_invoker=true) as
 select pr.id,lower(btrim(pr.email)) email,
  coalesce(nullif(btrim(to_jsonb(pr)->>'full_name'),''),nullif(btrim(to_jsonb(pr)->>'name'),'')) as name,
  exists(select from public.chat_bot_accounts b where b.account_id in (pr.id,a.id,p.chat_account_id)) as bot,
  exists(select from public.user_tags t where t.user_id=pr.id and t.tag in ('boardroom-cohort-1','boardroom-cohort-2')) as enrolled
 from public.profiles pr
 left join public.chat_accounts a on a.longboard_user_id=pr.id
 left join public.member_people p on p.email=lower(btrim(pr.email));

create function public.member_load_master_list(p_dry_run boolean default true) returns jsonb
language plpgsql security definer set search_path='' as $$
declare
 r record;
 k text;
 board int:=0; mastermind int:=0; overlap int:=0; existing int:=0; tags int:=0;
 bots int:=0; invalid int:=0; missing int:=0;
begin
 -- Group by normalized address before counting or inserting. The query snapshot is
 -- identical in both modes. Only explicit false writes.
 if p_dry_run is false then
  lock table public.member_product_lists in share mode;
  lock table public.member_people,public.member_person_products in share row exclusive mode;
 end if;
 select count(*) into missing from (select distinct user_id from public.user_tags
  where tag in ('boardroom-cohort-1','boardroom-cohort-2')) t
  where not exists(select from public.profiles where id=t.user_id);
 for r in
  with profiles_with_flags as materialized (select * from public.member_boardroom_sources),
  bot_emails as (select distinct email from profiles_with_flags where bot),
  sources as (
   select email,name,bot,true as boardroom from profiles_with_flags where enrolled
   union all
   select lower(btrim(l.email)),pr.name,false,false from public.member_product_lists l
    left join profiles_with_flags pr on pr.email=lower(btrim(l.email)) where product='ss-mastermind'
   union all -- Members whose connected ShortScout login says Mastermind.
   select pr.email,pr.name,pr.bot,false from profiles_with_flags pr
    left join public.chat_provider_identities d on d.account_id=pr.id and d.provider='shortscout'
    left join public.chat_shortscout_membership_links k on k.lb_account_id=pr.id and k.revoked_at is null
    join public.chat_shortscout_authorization z on z.subject=coalesce(d.subject,k.subject)
     and z.decision='allow' and z.membership_level='mastermind'
  ), grouped as (
   select email,max(name) as name,bool_or(boardroom) as lb,bool_or(not boardroom) as ss,bool_or(bot) as bot
   from sources group by email
  )
  select g.*,p.id,exists(select from public.chat_bot_accounts b where b.account_id=p.chat_account_id) or
   g.email in (select email from bot_emails) as linked_bot
  from grouped g left join public.member_people p using(email) order by g.email
 loop
  if r.bot or r.linked_bot then bots:=bots+1; continue; end if;
  if r.email is null or length(r.email)>320 or r.email !~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
   invalid:=invalid+1; continue;
  end if;
  board:=board+r.lb::int; mastermind:=mastermind+r.ss::int;
  overlap:=overlap+(r.lb and r.ss)::int;
  if r.id is not null then existing:=existing+1; end if;
  foreach k in array array['longboard-boardroom','ss-mastermind'] loop
   if (case when k='longboard-boardroom' then r.lb else r.ss end)
     and not exists(select from public.member_person_products where person_id=r.id and product_key=k) then
    tags:=tags+1;
    if p_dry_run is false then perform public.member_set_product(r.email,k,true,null,null,r.name); end if;
   end if;
  end loop;
 end loop;
 return jsonb_build_object('boardroom',board,'mastermind',mastermind,'both',overlap,'already_in_directory',existing,
  'people_to_add',board+mastermind-overlap-existing,'tags_to_add',tags,'skipped',bots+invalid+missing,
  'bots',bots,'invalid_email',invalid,'missing_profile',missing);
end $$;

create function public.member_sync_boardroom() returns trigger
language plpgsql security definer set search_path='' set lock_timeout='250ms' as $$
declare ids uuid[]:='{}'; r record;
begin
 if tg_op <> 'INSERT' and old.tag in ('boardroom-cohort-1','boardroom-cohort-2') then ids:=array_append(ids,old.user_id); end if;
 if tg_op <> 'DELETE' and new.tag in ('boardroom-cohort-1','boardroom-cohort-2') then ids:=array_append(ids,new.user_id); end if;
 if cardinality(ids)=0 then return null; end if;
 for r in select * from public.member_boardroom_sources where id=any(ids) and not bot loop
  if length(r.email)<=320 and r.email ~ '^[^[:space:]@]+@[^[:space:]@]+[.][^[:space:]@]+$' then
   perform public.member_set_product(r.email,'longboard-boardroom',
    exists(select from public.member_boardroom_sources s where s.email=r.email and s.enrolled and not s.bot),
    null,null,r.name);
  end if;
 end loop;
 return null;
exception when others then
 raise warning 'Directory sync skipped (%)',sqlstate;
 return null;
end $$;
create trigger member_sync_boardroom after insert or delete or update of user_id,tag on public.user_tags
 for each row execute function public.member_sync_boardroom();

-- One read model. Computed labels follow grant revocation and expiry immediately,
-- without converting manual room access or connected ShortScout status into permanent tags.
create view public.member_directory_products with (security_invoker=true) as
 with identities as not materialized (
  select p.id, p.chat_account_id as account from public.member_people p where p.chat_account_id is not null
  union select p.id,pr.id from public.member_people p join public.profiles pr on lower(btrim(pr.email))=p.email
  union select p.id,a.longboard_user_id from public.member_people p join public.chat_accounts a
    on a.id=p.chat_account_id where a.longboard_user_id is not null
 ), products as (
  select person_id,product_key,true as tagged from public.member_person_products
  union all
  select e.person_id,coalesce(e.product_key,case when e.entitlement_key='club-room' then 'booker-stock-club'
    else e.entitlement_key end),false
  from public.member_entitlements e where e.revoked_at is null and e.starts_at<=now() and (e.ends_at is null or e.ends_at>now())
  union all
  select i.id,'longboard-boardroom',false from identities i join public.profiles pr on pr.id=i.account
   join public.member_people p on p.email=lower(btrim(pr.email))
   join public.member_person_products t on t.person_id=p.id and t.product_key='longboard-boardroom'
  union all
  select i.id,'ss-mastermind',false from identities i
   left join public.chat_provider_identities d on d.account_id=i.account and d.provider='shortscout'
   left join public.chat_shortscout_membership_links l on l.lb_account_id=i.account and l.revoked_at is null
   join public.chat_shortscout_authorization a on a.subject=coalesce(d.subject,l.subject)
     and a.decision='allow' and a.membership_level='mastermind'
 )
 select x.person_id,x.product_key,bool_or(x.tagged) tagged
 from products x join public.member_products c on c.key=x.product_key
 group by x.person_id,x.product_key;

revoke all on public.member_directory_products,public.member_boardroom_sources from public,anon,authenticated,service_role;
grant select on public.member_directory_products to service_role;
revoke all on function public.member_set_product(text,text,boolean,uuid,text,text),
 public.member_load_master_list(boolean),public.member_sync_boardroom() from public,anon,authenticated,service_role;
grant execute on function public.member_set_product(text,text,boolean,uuid,text,text),
 public.member_load_master_list(boolean) to service_role;

-- Filter before paging, including when the manager hasn't typed a name yet.
create function public.member_search_product(p_product text,p_query text,p_offset integer)
returns table(id uuid,email text,name text,display_name text,lb boolean,ss boolean,email_link boolean,total bigint)
language sql stable security invoker set search_path='' as $$
 select p.id,p.email,p.name,m.display_name,pr.id is not null,
  exists(select from public.chat_provider_identities d where d.account_id=coalesce(p.chat_account_id,pr.id) and d.provider='shortscout')
  or exists(select from public.chat_shortscout_membership_links l where l.lb_account_id=coalesce(p.chat_account_id,pr.id) and l.revoked_at is null),
  not p.directory_created or p.chat_account_id is not null or cardinality(public.member_email_entitlements(p.email))>0,
  count(*) over()
 from public.member_directory_products t join public.member_people p on p.id=t.person_id
 left join (select distinct on (lower(btrim(email))) id,lower(btrim(email)) email from public.profiles
  order by lower(btrim(email)),id) pr on pr.email=p.email
 left join public.longboard_chat_members m on m.user_id=coalesce(p.chat_account_id,pr.id) and m.merged_into is null
 where t.product_key=p_product and not exists(select from public.chat_bot_accounts b where b.account_id in (p.chat_account_id,pr.id))
  and strpos(lower(concat_ws(' ',p.email,p.name,m.display_name)),lower(p_query))>0
 order by p.email limit 25 offset greatest(0,p_offset)
$$;
revoke all on function public.member_search_product(text,text,integer) from public,anon,authenticated;
grant execute on function public.member_search_product(text,text,integer) to service_role;
