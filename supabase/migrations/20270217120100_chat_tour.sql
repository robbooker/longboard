alter table public.chat_activity_preferences
  add column if not exists tour_seen_at timestamptz,
  add column if not exists tour_result text check (tour_result in ('done','skipped'));

-- A new account may have no preferences yet. Keep the first read to one query.
create or replace view public.chat_tour_preferences with (security_invoker = true) as
select a.id as account_id, a.created_at, p.theme, p.palette, p.text_size, p.tour_seen_at, p.tour_result
from public.chat_accounts a left join public.chat_activity_preferences p on p.account_id = a.id;
revoke all on public.chat_tour_preferences from public, anon, authenticated;
grant select on public.chat_tour_preferences to service_role;
