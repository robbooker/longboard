-- Rob Booker TV (tv.robbooker.com): email subscribers for new episodes, with double opt-in.
--
--  * tv_subscribers: one row per email address (stored trimmed and lower-cased, unique). A sign-up
--    makes the row 'pending' and emails a confirm link; the link's random token is never stored,
--    only its sha256 (confirm_token_hash). The link works for 7 days from confirm_sent_at (the app
--    passes the 7 days in), and only by a POST from the confirm page (mail scanners that open the
--    link confirm nobody). Confirming makes the row 'confirmed'. A confirmed address is never
--    emailed again by a sign-up.
--  * tv_confirm_sends: one row per confirm email claimed, the log behind the limits. A sign-up may
--    send a confirm email only when (all checked under one lock, in tv_subscribe_request):
--      - none went to this address in the last cooldown (10 minutes, passed in),
--      - fewer than the daily limit (3, passed in) went to this address in the last 24 hours,
--      - fewer than the hourly cap (passed in) went to anyone in the last hour.
--    Each new email replaces the confirm token; if the email then fails, tv_subscribe_release puts
--    the earlier token, time and status back and removes the log row, so the earlier link keeps
--    working and the failed try does not count. Log rows older than 2 days are pruned.
--  * unsubscribe_token_hash: sha256 of the subscriber's unsubscribe token. The token itself is a
--    keyed HMAC of the row id made by the server (lib/tv/subscribe.ts), so every email can carry the
--    same working link without storing it. Unsubscribing makes the row 'unsubscribed' (kept, never
--    deleted, so the address is not emailed again unless it signs up again) and clears the confirm
--    token.
--  * tv_subscriber_sends: one row per subscriber per episode email (unique), claimed BEFORE the email
--    is sent, so nobody gets the same episode twice even if the sending script runs again. A failed
--    send is marked 'failed' and may be claimed again; a send that never finished stays 'sending'
--    and is never retried by itself (the script reports them).
--  * No foreign key to chat_accounts (a subscriber is just an address; this stays out of the
--    account-merge machinery).
--  * All tables: RLS on with no policies; only service_role (the app's server routes under
--    /api/tv/subscribe and scripts/tv/send-new-episode.ts) can read or write.
--
-- Rollback: supabase/rollbacks/20270113120000_tv_subscribers.down.sql

create table public.tv_subscribers(
 id uuid primary key default gen_random_uuid(),
 email text not null unique
   check (email = lower(btrim(email)) and length(email) between 3 and 320 and position('@' in email) > 1),
 status text not null default 'pending' check (status in ('pending', 'confirmed', 'unsubscribed')),
 confirm_token_hash text check (confirm_token_hash ~ '^[0-9a-f]{64}$'),
 confirm_sent_at timestamptz,
 confirmed_at timestamptz,
 unsubscribe_token_hash text unique check (unsubscribe_token_hash ~ '^[0-9a-f]{64}$'),
 unsubscribed_at timestamptz,
 source text check (source ~ '^[a-z0-9_-]{1,40}$'),
 created_at timestamptz not null default now(),
 updated_at timestamptz not null default now()
);
create unique index tv_subscribers_confirm_token_idx on public.tv_subscribers(confirm_token_hash) where confirm_token_hash is not null;
create index tv_subscribers_confirmed_idx on public.tv_subscribers(created_at) where status = 'confirmed';

create table public.tv_confirm_sends(
 id bigint generated always as identity primary key,
 subscriber_id uuid not null references public.tv_subscribers(id) on delete cascade,
 sent_at timestamptz not null default now()
);
create index tv_confirm_sends_sent_idx on public.tv_confirm_sends(sent_at);
create index tv_confirm_sends_subscriber_idx on public.tv_confirm_sends(subscriber_id, sent_at);

create table public.tv_subscriber_sends(
 id uuid primary key default gen_random_uuid(),
 subscriber_id uuid not null references public.tv_subscribers(id) on delete cascade,
 episode_slug text not null check (episode_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 status text not null default 'sending' check (status in ('sending', 'sent', 'failed')),
 error text check (error is null or length(error) <= 200),
 created_at timestamptz not null default now(),
 sent_at timestamptz,
 unique (subscriber_id, episode_slug)
);
create index tv_subscriber_sends_episode_idx on public.tv_subscriber_sends(episode_slug, status);

alter table public.tv_subscribers enable row level security;
alter table public.tv_confirm_sends enable row level security;
alter table public.tv_subscriber_sends enable row level security;
revoke all on public.tv_subscribers from public, anon, authenticated, service_role;
revoke all on public.tv_confirm_sends from public, anon, authenticated, service_role;
revoke all on public.tv_subscriber_sends from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.tv_subscribers to service_role;
grant select on public.tv_confirm_sends to service_role;
grant select, insert, update, delete on public.tv_subscriber_sends to service_role;

-- ---- Sign-up ----

-- A sign-up for p_email. Makes the row when it is new (with the id and unsubscribe hash the app
-- made for it), then decides whether a confirm email goes now (see the limits above). When one goes,
-- the row becomes 'pending' with the new confirm token's hash and confirm_sent_at = now(), and the
-- send is logged. Returns {"id", "send": bool, "reason", "send_id", "sent_at", "previous_sent_at",
-- "previous_hash", "previous_status", "unsubscribe_token_hash"}; reason is null when send is true,
-- else 'confirmed' | 'cooldown' | 'daily_limit' | 'hourly_cap'.
create or replace function public.tv_subscribe_request(
  p_email text, p_source text, p_new_id uuid, p_unsubscribe_hash text, p_confirm_hash text,
  p_cooldown_seconds int, p_daily_limit int, p_hourly_cap int
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.tv_subscribers%rowtype;
  v_now timestamptz := now();
  v_reason text := null;
  v_send_id bigint;
begin
  if p_email is null or p_email <> lower(btrim(p_email)) or length(p_email) not between 3 and 320 or position('@' in p_email) < 2 then
    raise exception 'tv_bad_email';
  end if;
  if p_confirm_hash is null or p_confirm_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'tv_bad_token';
  end if;
  if p_unsubscribe_hash is null or p_unsubscribe_hash !~ '^[0-9a-f]{64}$' or p_new_id is null then
    raise exception 'tv_bad_token';
  end if;
  if p_cooldown_seconds is null or p_cooldown_seconds < 0 or p_daily_limit is null or p_daily_limit < 0
     or p_hourly_cap is null or p_hourly_cap < 0 then
    raise exception 'tv_bad_limits';
  end if;
  -- One sign-up decision at a time, so the hourly cap is exact (count, then log, never two at once).
  perform pg_advisory_xact_lock(hashtextextended('tv_subscribe_request', 0));
  insert into public.tv_subscribers(id, email, source, unsubscribe_token_hash)
  values (p_new_id, p_email, p_source, p_unsubscribe_hash)
  on conflict (email) do nothing;
  select * into v from public.tv_subscribers where email = p_email for update;
  delete from public.tv_confirm_sends where sent_at < v_now - interval '2 days';
  if v.status = 'confirmed' then
    v_reason := 'confirmed';
  elsif exists (select 1 from public.tv_confirm_sends
                 where subscriber_id = v.id and sent_at > v_now - make_interval(secs => p_cooldown_seconds)) then
    v_reason := 'cooldown';
  elsif (select count(*) from public.tv_confirm_sends
          where subscriber_id = v.id and sent_at > v_now - interval '24 hours') >= p_daily_limit then
    v_reason := 'daily_limit';
  elsif (select count(*) from public.tv_confirm_sends where sent_at > v_now - interval '1 hour') >= p_hourly_cap then
    v_reason := 'hourly_cap';
  end if;
  if v_reason is not null then
    return jsonb_build_object('id', v.id, 'send', false, 'reason', v_reason, 'send_id', null, 'sent_at', null,
      'previous_sent_at', null, 'previous_hash', null, 'previous_status', null,
      'unsubscribe_token_hash', v.unsubscribe_token_hash);
  end if;
  insert into public.tv_confirm_sends(subscriber_id, sent_at) values (v.id, v_now) returning id into v_send_id;
  update public.tv_subscribers
     set status = 'pending', confirm_token_hash = p_confirm_hash, confirm_sent_at = v_now, updated_at = v_now
   where id = v.id;
  return jsonb_build_object('id', v.id, 'send', true, 'reason', null, 'send_id', v_send_id, 'sent_at', v_now,
    'previous_sent_at', v.confirm_sent_at, 'previous_hash', v.confirm_token_hash, 'previous_status', v.status,
    'unsubscribe_token_hash', v.unsubscribe_token_hash);
end;
$$;

-- The confirm email could not be sent: put the earlier token, time and status back (only if no
-- later sign-up moved them on) and drop the log row, so the earlier link still works and the failed
-- try counts against no limit.
create or replace function public.tv_subscribe_release(
  p_id uuid, p_send_id bigint, p_sent_at timestamptz, p_previous_sent_at timestamptz, p_previous_hash text, p_previous_status text
)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_previous_status is not null and p_previous_status not in ('pending', 'unsubscribed') then
    raise exception 'tv_bad_status';
  end if;
  delete from public.tv_confirm_sends where id = p_send_id and subscriber_id = p_id;
  update public.tv_subscribers
     set confirm_sent_at = p_previous_sent_at,
         confirm_token_hash = p_previous_hash,
         status = coalesce(p_previous_status, status),
         updated_at = now()
   where id = p_id and confirm_sent_at = p_sent_at and status = 'pending';
end;
$$;

-- ---- Confirm ----

-- The confirm page's button: 'confirmed' (also when it already was), 'expired' (older than
-- p_ttl_seconds), or 'invalid' (no such token: never made, replaced by a newer email, or
-- unsubscribed since).
create or replace function public.tv_subscribe_confirm(p_confirm_hash text, p_ttl_seconds int)
returns text
language plpgsql security definer set search_path = '' as $$
declare
  v public.tv_subscribers%rowtype;
begin
  if p_confirm_hash is null or p_confirm_hash !~ '^[0-9a-f]{64}$' then
    return 'invalid';
  end if;
  select * into v from public.tv_subscribers where confirm_token_hash = p_confirm_hash for update;
  if not found or v.status = 'unsubscribed' then
    return 'invalid';
  end if;
  if v.status = 'confirmed' then
    return 'confirmed';
  end if;
  if v.confirm_sent_at is null or v.confirm_sent_at <= now() - make_interval(secs => p_ttl_seconds) then
    return 'expired';
  end if;
  update public.tv_subscribers
     set status = 'confirmed', confirmed_at = now(), updated_at = now()
   where id = v.id;
  return 'confirmed';
end;
$$;

-- ---- Unsubscribe ----

-- 'unsubscribed', 'already' or 'not_found'. Keeps the row; clears the confirm token.
create or replace function public.tv_unsubscribe(p_unsubscribe_hash text)
returns text
language plpgsql security definer set search_path = '' as $$
begin
  if p_unsubscribe_hash is null or p_unsubscribe_hash !~ '^[0-9a-f]{64}$' then
    return 'not_found';
  end if;
  update public.tv_subscribers
     set status = 'unsubscribed', unsubscribed_at = now(), confirm_token_hash = null, updated_at = now()
   where unsubscribe_token_hash = p_unsubscribe_hash and status <> 'unsubscribed';
  if found then
    return 'unsubscribed';
  end if;
  return case when exists (select 1 from public.tv_subscribers where unsubscribe_token_hash = p_unsubscribe_hash)
    then 'already' else 'not_found' end;
end;
$$;

-- ---- New-episode emails (scripts/tv/send-new-episode.ts) ----

-- Claim one subscriber's email for one episode before sending: true when this run may send it
-- (the subscriber is confirmed and has no 'sending' or 'sent' row for the episode).
create or replace function public.tv_claim_episode_send(p_subscriber uuid, p_slug text)
returns boolean
language plpgsql security definer set search_path = '' as $$
declare
  v_id uuid;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' then
    raise exception 'tv_bad_episode';
  end if;
  if not exists (select 1 from public.tv_subscribers where id = p_subscriber and status = 'confirmed') then
    return false;
  end if;
  insert into public.tv_subscriber_sends(subscriber_id, episode_slug)
  values (p_subscriber, p_slug)
  on conflict (subscriber_id, episode_slug) do update
    set status = 'sending', error = null, created_at = now(), sent_at = null
    where public.tv_subscriber_sends.status = 'failed'
  returning id into v_id;
  return v_id is not null;
end;
$$;

-- Record how a claimed send went.
create or replace function public.tv_finish_episode_send(p_subscriber uuid, p_slug text, p_ok boolean, p_error text)
returns void
language sql security definer set search_path = '' as $$
  update public.tv_subscriber_sends
     set status = case when p_ok then 'sent' else 'failed' end,
         sent_at = case when p_ok then now() else null end,
         error = case when p_ok then null else left(coalesce(p_error, 'failed'), 200) end
   where subscriber_id = p_subscriber and episode_slug = p_slug and status = 'sending';
$$;

revoke all on function public.tv_subscribe_request(text, text, uuid, text, text, int, int, int) from public, anon, authenticated;
revoke all on function public.tv_subscribe_release(uuid, bigint, timestamptz, timestamptz, text, text) from public, anon, authenticated;
revoke all on function public.tv_subscribe_confirm(text, int) from public, anon, authenticated;
revoke all on function public.tv_unsubscribe(text) from public, anon, authenticated;
revoke all on function public.tv_claim_episode_send(uuid, text) from public, anon, authenticated;
revoke all on function public.tv_finish_episode_send(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.tv_subscribe_request(text, text, uuid, text, text, int, int, int) to service_role;
grant execute on function public.tv_subscribe_release(uuid, bigint, timestamptz, timestamptz, text, text) to service_role;
grant execute on function public.tv_subscribe_confirm(text, int) to service_role;
grant execute on function public.tv_unsubscribe(text) to service_role;
grant execute on function public.tv_claim_episode_send(uuid, text) to service_role;
grant execute on function public.tv_finish_episode_send(uuid, text, boolean, text) to service_role;
