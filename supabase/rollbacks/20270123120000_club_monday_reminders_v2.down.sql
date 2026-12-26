-- Rollback for 20270123120000_club_monday_reminders_v2.sql: puts back the first audience function
-- (active 'club-room' only, test-mode purchases included). The session rows are left as they are.
set local lock_timeout = '5s';
create or replace function public.club_monday_reminder_audience()
returns table (person_id uuid, email text, name text)
language sql stable security invoker set search_path = '' as $$
  select distinct p.id, p.email, p.name
  from public.member_entitlements e
  join public.member_people p on p.id = e.person_id
  left join public.member_purchases pu on pu.id = e.purchase_id
  where e.entitlement_key = 'club-room'
    and e.revoked_at is null
    and e.starts_at <= now()
    and (e.ends_at is null or e.ends_at > now())
    and (e.purchase_id is null or (pu.refunded = false and pu.status <> 'refunded' and pu.status not ilike '%disput%'))
    and p.promo_opted_out_at is null
$$;
revoke all on function public.club_monday_reminder_audience() from public, anon, authenticated;
grant execute on function public.club_monday_reminder_audience() to service_role;
