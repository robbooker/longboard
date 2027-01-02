set local lock_timeout = '5s';
do $check$
begin
 if to_regclass('public.chat_profile_merges') is not null then
  if exists(select from public.chat_profile_merges m join public.chat_profile_merge_log e on e.merge_id=m.id
    where m.undone_at is null and e.table_name='public.chat_shortscout_membership_links' and e.op='insert')
   then raise exception 'undo active code joins first'; end if;
 end if;
end $check$;

-- Preserve existing signatures, grants and unrelated changes. Fail on unexpected bodies.
do $patch$
declare r record; src text; fn regprocedure;
begin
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
  if strpos(src,r.replacement)>0 then execute replace(src,r.replacement,r.original); end if;
 end loop;
end $patch$;
drop function if exists public.chat_join_code_account(uuid,uuid);
drop function if exists public.chat_code_binding(uuid);
