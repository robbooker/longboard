set local lock_timeout = '5s';

-- The merge log is private. Expose only the same binding fields as chat_shortscout_binding.
-- Omit cached tier and verification time so neither legacy nor offline fallback can
-- grant rooms without a current authorization. This is one profile, not a separate inbox.
create function public.chat_code_binding(p_account uuid) returns jsonb
language plpgsql stable security definer set search_path='' as $$
begin
 if to_regclass('public.chat_profile_merges') is null or to_regprocedure('public.member_closed_session(text,text[],jsonb,text)') is null then return null; end if;
 return (
  select jsonb_build_object('subject',l.subject,'source_account_id',l.source_account_id,
    'bridged',false,'code_join',true,'binding_version',l.source_account_id::text||':'||l.updated_at::text)
  from public.chat_shortscout_membership_links l
  join public.chat_profile_merges m on m.lb_account_id=l.lb_account_id and m.source_account_id=l.source_account_id
  join public.member_people p on p.chat_account_id=l.lb_account_id and p.shortscout_id=l.subject
  join public.chat_accounts a on a.id=l.lb_account_id
  join public.chat_accounts s on s.id=l.source_account_id
  join public.chat_provider_identities i on (i.provider,i.subject,i.account_id)=(l.provider,l.subject,l.source_account_id)
  where l.lb_account_id=p_account and l.revoked_at is null and m.undone_at is null
    and a.longboard_user_id is null and s.longboard_user_id is null
    and not exists(select from public.chat_bot_accounts where account_id in (a.id,s.id))
 );
end $$;
revoke all on function public.chat_code_binding(uuid) from public,anon,authenticated;
grant execute on function public.chat_code_binding(uuid) to service_role;

-- The merge body is copied at install time. Later changes to chat_merge_linked_profile
-- must also be applied to chat_join_code_account.
-- Only this operator entry point can create the link. Require both expected account IDs.
do $install$
declare src text; start_at int; tail_at int;
begin
 src:=case
  when to_regclass('public.chat_profile_merges') is null then 'chat_profile_merges'
  when to_regclass('public.member_people') is null then 'member_people'
  when to_regclass('public.chat_shortscout_membership_links') is null then 'chat_shortscout_membership_links'
  when to_regprocedure('public.chat_merge_linked_profile(uuid)') is null then 'chat_merge_linked_profile'
  when to_regprocedure('public.member_closed_session(text,text[],jsonb,text)') is null then 'member_closed_session'
  when to_regclass('public.chat_member_managers') is null then 'chat_member_managers'
 end;
 if src is not null then
  raise notice 'chat_join_code_account not installed: missing %',src;
  return;
 end if;
 src:=pg_get_functiondef('public.chat_merge_linked_profile(uuid)'::regprocedure);
 start_at:=strpos(src,'select * into l from public.chat_shortscout_membership_links');
 tail_at:=strpos(src,'ss:=l.source_account_id;');
 if start_at=0 or tail_at<=start_at or strpos(src,'chat_merge_linked_profile(p_lb_account uuid)')=0
  then raise exception 'unexpected profile merge definition'; end if;
 src:=replace(left(src,start_at-1),'chat_merge_linked_profile(p_lb_account uuid)',
  'chat_join_code_account(p_lb_account uuid, p_source uuid)')||$guards$
 declare person public.member_people;
 begin
  if exists(select from (values
    ('public.chat_shortscout_binding(uuid)','chat_code_binding'),
    ('public.member_closed_session(text,text[],jsonb,text)','chat_code_binding'),
    ('public.begin_chat_shortscout_renewal(uuid,text)','code_join'),
    ('public.consume_chat_login(text,text,text,uuid,text)','chat_code_binding')
   ) patch(signature,fragment)
   where coalesce(strpos(pg_get_functiondef(to_regprocedure(patch.signature)),patch.fragment),0)=0)
   then raise exception 'join_patches_missing'; end if;
  select * into person from public.member_people where chat_account_id=p_lb_account for update;
  if not found or person.shortscout_id is null or p_source is null or p_source=p_lb_account
   then raise exception 'join_identity_mismatch'; end if;
  perform pg_advisory_xact_lock(hashtextextended('chat-provider:shortscout:'||person.shortscout_id::text,0));
  perform from public.chat_accounts where id in (p_lb_account,p_source) order by id for update;
  perform from public.chat_provider_identities where provider='shortscout' and subject=person.shortscout_id and account_id=p_source for update;
  if not found or exists(select from public.chat_provider_identities where account_id=p_lb_account)
   or exists(select from public.member_people where chat_account_id=p_source)
   then raise exception 'join_identity_mismatch'; end if;
  if exists(select from public.chat_bot_accounts where account_id in (p_lb_account,p_source)) then raise exception 'merge_bot_account'; end if;
  if exists(select from public.chat_member_managers where user_id in (p_lb_account,p_source))
   or exists(select from public.profiles where id in (p_lb_account,p_source) or lower(btrim(email))=person.email)
   or exists(select from public.chat_accounts where id in (p_lb_account,p_source) and longboard_user_id is not null)
   then raise exception 'join_privileged_or_longboard'; end if;
  if exists(select from public.chat_shortscout_membership_links where lb_account_id in (p_lb_account,p_source)
    or source_account_id in (p_lb_account,p_source) or subject=person.shortscout_id)
   or exists(select from public.chat_profile_merges where undone_at is null and
    (lb_account_id in (p_lb_account,p_source) or source_account_id in (p_lb_account,p_source)))
   then raise exception 'join_already_linked'; end if;
  if to_regclass('public.chat_agents') is not null then
   if exists(select from public.chat_agents where owner_id=p_source) then raise exception 'join_source_owns_bot'; end if;
  end if;
  if to_regclass('public.chat_ai_codes') is not null then
   if exists(select from public.chat_ai_codes where account_id=p_source) then raise exception 'join_source_owns_bot'; end if;
  end if;
  insert into public.chat_shortscout_membership_links(lb_account_id,source_account_id,subject)
   values(p_lb_account,p_source,person.shortscout_id) returning * into l;
 end;
 $guards$||substr(src,tail_at);
 if strpos(src,'returning * into m;')=0 then raise exception 'missing merge record'; end if;
 src:=overlay(src placing $log$
 insert into public.chat_profile_merge_log(merge_id,table_name,op,row_data)
 values(m.id,'public.chat_shortscout_membership_links','insert',to_jsonb(l));
 -- Refresh normally, but preserve the old counter timestamps for exact undo.
 if to_regclass('public.chat_activity_counters') is not null then
  perform public.chat_merge_delete(m.id,'public.chat_activity_counters',format('account_id in (%L,%L)',p_lb_account,p_source));
 end if;
 $log$ from strpos(src,'returning * into m;')+length('returning * into m;') for 0);
 if strpos(src,'update public.chat_profile_merges set rows_moved')=0 then raise exception 'missing counter refresh'; end if;
 src:=replace(src,'update public.chat_profile_merges set rows_moved',$counters$
 if to_regclass('public.chat_activity_counters') is not null then
  insert into public.chat_profile_merge_log(merge_id,table_name,op,row_data)
  select m.id,'public.chat_activity_counters','insert',to_jsonb(t)
  from public.chat_activity_counters t where t.account_id in (p_lb_account,p_source);
 end if;
 update public.chat_profile_merges set rows_moved$counters$);
 execute src;
 revoke all on function public.chat_join_code_account(uuid,uuid) from public,anon,authenticated,service_role;
end $install$;

-- Preserve existing signatures, grants and unrelated changes. Fail on unexpected bodies.
do $patch$
declare r record; src text; fn regprocedure;
begin
 if to_regprocedure('public.chat_join_code_account(uuid,uuid)') is null then return; end if;
 for r in select * from (values
  ('chat_shortscout_binding(uuid)',$old$begin
 return (
select to_jsonb(i)$old$,$new$declare joined jsonb;
begin
 joined:=public.chat_code_binding(p_account);
 if joined is not null then return joined; end if;
 return (
select to_jsonb(i)$new$),
  ('member_closed_session(text,text[],jsonb,text)',$old$or public.chat_shortscout_binding(target) is not null$old$,$new$or (public.chat_shortscout_binding(target) is not null and public.chat_code_binding(target) is null)$new$),
  ('begin_chat_shortscout_renewal(uuid,text)',$old$if proof.decision='deny' or proof.valid_until>clock_timestamp() then$old$,$new$if binding ? 'code_join' and (proof.decision='allow' and proof.valid_until>clock_timestamp()) is not true
  and cardinality(public.member_account_entitlements(p_account))>0 then
  return jsonb_build_object('mode','absent');
 end if;
 if proof.decision='deny' or proof.valid_until>clock_timestamp() then$new$),
  ('consume_chat_login(text,text,text,uuid,text)',$old$if linked_lb is not null then a:=linked_lb;$old$,$new$if linked_lb is null then
    select l.lb_account_id into linked_lb from public.chat_shortscout_membership_links l
    where l.source_account_id=existing_account and l.subject=r.subject and l.revoked_at is null
      and public.chat_code_binding(l.lb_account_id) is not null;
   end if;
   if linked_lb is not null then a:=linked_lb;$new$)
 ) x(signature,original,replacement) loop
  fn:=to_regprocedure('public.'||r.signature);
  if fn is null then continue; end if;
  src:=pg_get_functiondef(fn);
  if strpos(src,r.original)=0 then raise exception 'unexpected definition for %',fn; end if;
  execute replace(src,r.original,r.replacement);
 end loop;
end $patch$;
