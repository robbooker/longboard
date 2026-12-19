-- Monday session reminders, Liz's 12-19 revision (follow-up to 20270122120000, already applied).
--
--  * club_monday_reminder_audience(): eligible Booker Stock Club AND Inner Circle members, once
--    each. An active 'club-room' or 'bsc-inner-circle' entitlement (an Inner Circle holder counts
--    even without a club entitlement) whose purchase is live mode (Stripe test-mode purchases are
--    left out), not refunded and not disputed; admin grants (no purchase) count. Members who opted
--    out of promotional email are still left out. Same name, arguments and result columns.
--  * The copy lives in the app (empty session copy = Liz's standing templates), so the new words
--    apply to every week, the pre-approved Monday Dec 21 session included. That week's row is only
--    made sure to use the standing copy and Reminder 02 15 minutes before 8 AM Eastern; its
--    approval stays as it is.
--
-- Rollback: supabase/rollbacks/20270123120000_club_monday_reminders_v2.down.sql

set local lock_timeout = '5s';

create or replace function public.club_monday_reminder_audience()
returns table (person_id uuid, email text, name text)
language sql stable security invoker set search_path = '' as $$
  select distinct p.id, p.email, p.name
  from public.member_entitlements e
  join public.member_people p on p.id = e.person_id
  left join public.member_purchases pu on pu.id = e.purchase_id
  where e.entitlement_key in ('club-room', 'bsc-inner-circle')
    and e.revoked_at is null
    and e.starts_at <= now()
    and (e.ends_at is null or e.ends_at > now())
    and (e.purchase_id is null or (pu.livemode = true and pu.refunded = false and pu.status <> 'refunded' and pu.status not ilike '%disput%'))
    and p.promo_opted_out_at is null
$$;

revoke all on function public.club_monday_reminder_audience() from public, anon, authenticated;
grant execute on function public.club_monday_reminder_audience() to service_role;

update public.club_monday_sessions
set copy = '{}'::jsonb, morning_of_at = '2026-12-21 12:45:00+00', updated_at = now()
where week_of = '2026-12-21' and session_date = '2026-12-21' and session_time = '08:00'
  and (copy <> '{}'::jsonb or morning_of_at <> '2026-12-21 12:45:00+00');
