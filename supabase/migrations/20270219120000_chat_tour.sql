begin;
set local lock_timeout = '5s';

alter table public.chat_activity_preferences
  add column if not exists tour_seen_at timestamptz,
  add column if not exists tour_result text check (tour_result in ('done','skipped'));

-- One small read even when the account has no preferences yet.
create or replace function public.read_chat_tour(p_account uuid) returns jsonb
language sql stable security invoker set search_path = '' as $$
  select jsonb_build_object('created_at', a.created_at, 'tour_seen_at', p.tour_seen_at, 'tour_result', p.tour_result)
    from public.chat_accounts a left join public.chat_activity_preferences p on p.account_id = a.id
    where a.id = p_account;
$$;

-- A conflicting insert waits for the other writer, then tests the current row under lock.
create or replace function public.save_chat_tour(p_account uuid, p_result text) returns jsonb
language plpgsql security invoker set search_path = '' as $$
declare saved text;
begin
  if p_result = 'shown' then
    insert into public.chat_activity_preferences as prefs (account_id, tour_seen_at)
      values (p_account, now())
      on conflict (account_id) do update set tour_seen_at = excluded.tour_seen_at
      where prefs.tour_seen_at is null and prefs.tour_result is null;
    return jsonb_build_object('first', found);
  end if;
  if p_result is null or p_result not in ('done','skipped') then
    raise exception 'Invalid tour result';
  end if;
  insert into public.chat_activity_preferences as prefs (account_id, tour_seen_at, tour_result)
    values (p_account, now(), p_result)
    on conflict (account_id) do update set
      tour_seen_at = coalesce(prefs.tour_seen_at, excluded.tour_seen_at),
      tour_result = case when prefs.tour_result = 'done' then 'done' else excluded.tour_result end
    returning tour_result into saved;
  return jsonb_build_object('result', saved);
end;
$$;

revoke all on function public.read_chat_tour(uuid), public.save_chat_tour(uuid,text) from public, anon, authenticated;
grant execute on function public.read_chat_tour(uuid), public.save_chat_tour(uuid,text) to service_role;
commit;
