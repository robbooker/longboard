-- One-time member update emails (first: "My trading indicator is ready for you.", key
-- 'free-willy-2026-12', Liz 12-21). Sent by hand with scripts/members/send-member-update.ts
-- (lib/members/memberUpdates.ts); there is no cron.
--
--  * member_update_sends: one row per (update, person), claimed before the send, so an update
--    never goes twice to the same member. email_hash (sha256 of the lower-cased address) is unique
--    per update too, so two people rows with one address still get one email. status
--    pending -> sent | failed (a failed row is retried by the next run, attempts counts them).
--    click_id is the unguessable id in that email's button link; clicked_at is the first click.
--  * member_update_club_candidates(): every person with an active Booker Stock Club membership (an
--    active 'club-room' entitlement granted by a live, paid (or active subscription), not refunded, not canceled, not
--    disputed 'booker-stock-club' purchase; admin grants without a purchase are left out), with
--    whether they also hold an active Inner Circle ('bsc-inner-circle', same purchase rules) and
--    whether they opted out of promotional email (member_people.promo_opted_out_at, or a webinar
--    unsubscribe on the same address). The app dedupes by address and leaves the opted-out out.
--
-- New objects only; nothing existing changes. RLS on, no policies, service_role only, like the
-- other member tables.
--
-- Rollback: supabase/rollbacks/20270126120000_member_update_sends.down.sql

set local lock_timeout = '5s';

create table public.member_update_sends (
  update_key text not null check (update_key ~ '^[a-z0-9][a-z0-9-]{2,63}$'),
  person_id uuid not null references public.member_people (id) on delete cascade,
  email_hash text not null check (email_hash ~ '^[0-9a-f]{64}$'),
  version text not null check (version in ('club', 'inner-circle')),
  status text not null default 'pending' check (status in ('pending', 'sent', 'failed')),
  error text check (error is null or char_length(error) <= 300),
  attempts integer not null default 1 check (attempts >= 1),
  click_id uuid not null unique default gen_random_uuid(),
  claimed_at timestamptz not null default now(),
  sent_at timestamptz,
  clicked_at timestamptz,
  primary key (update_key, person_id),
  unique (update_key, email_hash)
);

alter table public.member_update_sends enable row level security;
revoke all on public.member_update_sends from public, anon, authenticated;
grant select, insert, update, delete on public.member_update_sends to service_role;

create function public.member_update_club_candidates()
returns table (person_id uuid, email text, name text, inner_circle boolean, opted_out boolean)
language sql stable security invoker set search_path = '' as $$
  with active as (
    select e.person_id, e.entitlement_key
    from public.member_entitlements e
    join public.member_purchases pu on pu.id = e.purchase_id
    where e.entitlement_key in ('club-room', 'bsc-inner-circle')
      and e.revoked_at is null
      and e.starts_at <= now()
      and (e.ends_at is null or e.ends_at > now())
      and pu.product_key = case e.entitlement_key when 'club-room' then 'booker-stock-club' else 'bsc-inner-circle' end
      and pu.livemode = true
      and pu.status in ('paid', 'active')
      and pu.refunded = false
      and pu.canceled = false
  )
  select p.id, p.email, p.name,
    exists (select 1 from active a where a.person_id = p.id and a.entitlement_key = 'bsc-inner-circle'),
    p.promo_opted_out_at is not null
      or exists (select 1 from public.webinar_registrations w where lower(w.email) = lower(p.email) and w.unsubscribed_at is not null)
  from public.member_people p
  where exists (select 1 from active a where a.person_id = p.id and a.entitlement_key = 'club-room')
$$;

revoke all on function public.member_update_club_candidates() from public, anon, authenticated;
grant execute on function public.member_update_club_candidates() to service_role;
