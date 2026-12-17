-- Rob Booker TV (tv.robbooker.com): email subscribers for new episodes, with double opt-in.
--
--  * tv_subscribers: one row per email address (stored trimmed and lower-cased, unique). A sign-up
--    makes the row 'pending' and emails a confirm link; the link's random token is never stored,
--    only its sha256 (confirm_token_hash). The link works for 7 days from confirm_sent_at
--    (the app passes the 7 days in). Confirming makes the row 'confirmed'.
--    A pending (or unsubscribed) address gets another confirm email at most once per cooldown
--    (10 minutes, passed in by the app); each new email replaces the token, so only the newest
--    confirm link works. A confirmed address is never emailed again by a sign-up.
--  * unsubscribe_token_hash: sha256 of the subscriber's unsubscribe token. The token itself is a
--    keyed HMAC of the row id made by the server (lib/tv/subscribe.ts), so every email can carry the
--    same working link without storing it. Unsubscribing makes the row 'unsubscribed' (kept, never
--    deleted, so the address is not emailed again unless it signs up again) and clears the confirm
--    token.
--  * tv_subscriber_sends: one row per subscriber per episode email (unique), claimed BEFORE the email
--    is sent, so nobody gets the same episode twice even if the sending script runs again. A failed
--    send is marked 'failed' and may be claimed again; a send that never finished stays 'sending'
--    and is never retried by itself.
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
create index tv_subscribers_confirm_sent_idx on public.tv_subscribers(confirm_sent_at) where confirm_sent_at is not null;
create index tv_subscribers_confirmed_idx on public.tv_subscribers(created_at) where status = 'confirmed';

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
alter table public.tv_subscriber_sends enable row level security;
revoke all on public.tv_subscribers from public, anon, authenticated, service_role;
revoke all on public.tv_subscriber_sends from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.tv_subscribers to service_role;
grant select, insert, update, delete on public.tv_subscriber_sends to service_role;

-- ---- Sign-up ----

-- A sign-up for p_email. Makes the row when it is new (with the id and unsubscribe hash the app
-- made for it), then decides whether a confirm email goes now: never for a confirmed address, and
-- not when one went less than p_cooldown_seconds ago. When one goes, the row becomes 'pending' with
-- the new confirm token's hash and confirm_sent_at = now().
-- Returns {"id", "send": bool, "sent_at", "previous_sent_at", "unsubscribe_token_hash"}.
create or replace function public.tv_subscribe_request(
  p_email text, p_source text, p_new_id uuid, p_unsubscribe_hash text, p_confirm_hash text, p_cooldown_seconds int
)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v public.tv_subscribers%rowtype;
  v_now timestamptz := now();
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
  if p_cooldown_seconds is null or p_cooldown_seconds < 0 then
    raise exception 'tv_bad_cooldown';
  end if;
  insert into public.tv_subscribers(id, email, source, unsubscribe_token_hash)
  values (p_new_id, p_email, p_source, p_unsubscribe_hash)
  on conflict (email) do nothing;
  select * into v from public.tv_subscribers where email = p_email for update;
  if v.status = 'confirmed'
     or (v.confirm_sent_at is not null and v.confirm_sent_at > v_now - make_interval(secs => p_cooldown_seconds)) then
    return jsonb_build_object('id', v.id, 'send', false, 'sent_at', null, 'previous_sent_at', v.confirm_sent_at,
      'unsubscribe_token_hash', v.unsubscribe_token_hash);
  end if;
  update public.tv_subscribers
     set status = 'pending', confirm_token_hash = p_confirm_hash, confirm_sent_at = v_now, updated_at = v_now
   where id = v.id;
  return jsonb_build_object('id', v.id, 'send', true, 'sent_at', v_now, 'previous_sent_at', v.confirm_sent_at,
    'unsubscribe_token_hash', v.unsubscribe_token_hash);
end;
$$;

-- The confirm email could not be sent: put confirm_sent_at back (only if no later sign-up moved it),
-- so the person can try again at once.
create or replace function public.tv_subscribe_release(p_id uuid, p_sent_at timestamptz, p_previous_sent_at timestamptz)
returns void
language sql security definer set search_path = '' as $$
  update public.tv_subscribers
     set confirm_sent_at = p_previous_sent_at, updated_at = now()
   where id = p_id and confirm_sent_at = p_sent_at and status = 'pending';
$$;

-- ---- Confirm ----

-- The confirm link: 'confirmed' (also when it already was), 'expired' (older than p_ttl_seconds),
-- or 'invalid' (no such token: never made, replaced by a newer email, or unsubscribed since).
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

revoke all on function public.tv_subscribe_request(text, text, uuid, text, text, int) from public, anon, authenticated;
revoke all on function public.tv_subscribe_release(uuid, timestamptz, timestamptz) from public, anon, authenticated;
revoke all on function public.tv_subscribe_confirm(text, int) from public, anon, authenticated;
revoke all on function public.tv_unsubscribe(text) from public, anon, authenticated;
revoke all on function public.tv_claim_episode_send(uuid, text) from public, anon, authenticated;
revoke all on function public.tv_finish_episode_send(uuid, text, boolean, text) from public, anon, authenticated;
grant execute on function public.tv_subscribe_request(text, text, uuid, text, text, int) to service_role;
grant execute on function public.tv_subscribe_release(uuid, timestamptz, timestamptz) to service_role;
grant execute on function public.tv_subscribe_confirm(text, int) to service_role;
grant execute on function public.tv_unsubscribe(text) to service_role;
grant execute on function public.tv_claim_episode_send(uuid, text) to service_role;
grant execute on function public.tv_finish_episode_send(uuid, text, boolean, text) to service_role;
