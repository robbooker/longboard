create or replace function public.member_welcome_claim(p_person uuid,p_mode text) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare r public.member_people;
begin
 if p_mode not in ('first','admin') then raise exception 'invalid_mode'; end if;
 update public.member_people set welcome_status='pending',welcome_attempts=welcome_attempts+1,welcome_error=null,
  welcome_updated_at=now(),updated_at=now()
 where id=p_person and (p_mode='admin' or welcome_status is null)
 returning * into r;
 if r.id is null then return null; end if;
 return to_jsonb(r);
end $$;
drop function public.member_search_product(text,text,integer);
create or replace function public.member_open_chat_session(p_email text,p_session_hash text,p_expires_at timestamptz) returns jsonb
language plpgsql security invoker set search_path='' as $$
declare person public.member_people; account uuid;
begin
 if p_session_hash !~ '^[0-9a-f]{64}$' then raise exception 'invalid_session'; end if;
 select * into person from public.member_people where email=lower(btrim(p_email)) for update;
 if not found then return jsonb_build_object('status','no_purchase'); end if;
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
drop trigger member_sync_boardroom on public.user_tags;
drop function public.member_sync_boardroom(),public.member_load_master_list(boolean),
 public.member_set_product(text,text,boolean,uuid,text,text);
drop view public.member_boardroom_sources,public.member_directory_products;
drop table public.member_person_products;
alter table public.member_people drop column directory_created;
-- Retain people and audit history. Never cascade a catalog deletion into access or purchases.
delete from public.member_products c where key in ('longboard-boardroom','ss-mastermind')
 and not exists(select from public.member_entitlements where product_key=c.key)
 and not exists(select from public.member_purchases where product_key=c.key)
 and not exists(select from public.member_product_entitlements where product_key=c.key)
 and not exists(select from public.member_product_stripe_ids where product_key=c.key);
do $$ begin
 if not exists(select from public.chat_member_manager_log where actor_user_id is null) then
  alter table public.chat_member_manager_log drop constraint member_directory_actor;
  alter table public.chat_member_manager_log alter column actor_user_id set not null;
 end if;
end $$;
