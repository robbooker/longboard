-- Rob Booker TV (tv.robbooker.com): views and like / dislike per episode.
--
--  * tv_viewers: one row per anonymous device (its id is the random UUID the server keeps in an
--    httpOnly cookie), plus the chat account id when the request was signed in, so taste can be
--    tied to a person later. member_id has NO foreign key on purpose (it stays out of the
--    account-merge machinery); it is a plain uuid that may point at a merged-away account.
--    Viewer rows are only created by tv_stats() (the page's first request, which also sets the
--    cookie). Views and reactions need a viewer that already exists: an unknown id is refused
--    ({"error": "unknown_viewer"}) and writes nothing, so made-up ids cannot add counts.
--  * Every view and reaction also stores ip_hash: a keyed HMAC-SHA256 of the client address made by
--    the server (lib/tv/server.ts tvIpHash). Raw addresses are never stored.
--  * tv_views: a view is recorded once playback has passed 5 seconds, at most one per episode per
--    6 hours for the same viewer AND at most one per episode per 6 hours for the same ip_hash
--    (tv_record_view() checks under per-address and per-viewer locks).
--  * tv_reactions: like (1) or dislike (-1) per viewer per episode; clearing deletes the row.
--    At most 3 likes and 3 dislikes per ip_hash per episode are counted; further ones are stored
--    for that viewer (so their own button stays pressed) with counted = false and never added to
--    a total. Dislikes are stored for recommendations later and are never shown publicly.
--  * tv_episode_counts: running totals per episode (views, counted likes, counted dislikes), kept
--    by triggers on tv_views and tv_reactions (so they also follow deletes and the cascade from
--    tv_viewers). tv_stats() reads the totals from here instead of counting every row.
--  * All tables: RLS on with no policies; only service_role (the app's server routes under
--    /api/tv) can read or write, and only through these tables and functions.
--  * Episode slugs are checked against the site's content module by the routes; the database only
--    checks their shape.
--
-- Rollback: supabase/rollbacks/20270110120000_tv_views_likes.down.sql

create table public.tv_viewers(
 id uuid primary key default gen_random_uuid(),
 created_at timestamptz not null default now(),
 member_id uuid
);
create index tv_viewers_member_idx on public.tv_viewers(member_id) where member_id is not null;

create table public.tv_views(
 id uuid primary key default gen_random_uuid(),
 episode_slug text not null check (episode_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 viewer_id uuid not null references public.tv_viewers(id) on delete cascade,
 ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
 created_at timestamptz not null default now()
);
create index tv_views_viewer_episode_idx on public.tv_views(viewer_id, episode_slug, created_at desc);
create index tv_views_ip_episode_idx on public.tv_views(ip_hash, episode_slug, created_at desc);

create table public.tv_reactions(
 viewer_id uuid not null references public.tv_viewers(id) on delete cascade,
 episode_slug text not null check (episode_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 reaction smallint not null check (reaction in (-1, 1)),
 ip_hash text not null check (ip_hash ~ '^[0-9a-f]{64}$'),
 counted boolean not null default true,
 updated_at timestamptz not null default now(),
 primary key (viewer_id, episode_slug)
);
create index tv_reactions_ip_episode_idx on public.tv_reactions(ip_hash, episode_slug, reaction) where counted;

create table public.tv_episode_counts(
 episode_slug text primary key check (episode_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 views bigint not null default 0 check (views >= 0),
 likes bigint not null default 0 check (likes >= 0),
 dislikes bigint not null default 0 check (dislikes >= 0),
 updated_at timestamptz not null default now()
);

alter table public.tv_viewers enable row level security;
alter table public.tv_views enable row level security;
alter table public.tv_reactions enable row level security;
alter table public.tv_episode_counts enable row level security;
revoke all on public.tv_viewers from public, anon, authenticated, service_role;
revoke all on public.tv_views from public, anon, authenticated, service_role;
revoke all on public.tv_reactions from public, anon, authenticated, service_role;
revoke all on public.tv_episode_counts from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.tv_viewers to service_role;
grant select, insert, update, delete on public.tv_views to service_role;
grant select, insert, update, delete on public.tv_reactions to service_role;
grant select, insert, update, delete on public.tv_episode_counts to service_role;

-- ---- Running totals ----

create or replace function public.tv_bump_counts(p_slug text, p_views int, p_likes int, p_dislikes int)
returns void
language sql security definer set search_path = '' as $$
  insert into public.tv_episode_counts(episode_slug, views, likes, dislikes)
  values (p_slug, greatest(p_views, 0), greatest(p_likes, 0), greatest(p_dislikes, 0))
  on conflict (episode_slug) do update set
    views = greatest(public.tv_episode_counts.views + p_views, 0),
    likes = greatest(public.tv_episode_counts.likes + p_likes, 0),
    dislikes = greatest(public.tv_episode_counts.dislikes + p_dislikes, 0),
    updated_at = now();
$$;

create or replace function public.tv_views_count_trigger()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op = 'INSERT' then
    perform public.tv_bump_counts(new.episode_slug, 1, 0, 0);
  elsif tg_op = 'DELETE' then
    perform public.tv_bump_counts(old.episode_slug, -1, 0, 0);
  elsif old.episode_slug is distinct from new.episode_slug then
    perform public.tv_bump_counts(old.episode_slug, -1, 0, 0);
    perform public.tv_bump_counts(new.episode_slug, 1, 0, 0);
  end if;
  return null;
end;
$$;

create or replace function public.tv_reactions_count_trigger()
returns trigger
language plpgsql security definer set search_path = '' as $$
begin
  if tg_op in ('UPDATE', 'DELETE') and old.counted then
    perform public.tv_bump_counts(old.episode_slug, 0, case when old.reaction = 1 then -1 else 0 end, case when old.reaction = -1 then -1 else 0 end);
  end if;
  if tg_op in ('INSERT', 'UPDATE') and new.counted then
    perform public.tv_bump_counts(new.episode_slug, 0, case when new.reaction = 1 then 1 else 0 end, case when new.reaction = -1 then 1 else 0 end);
  end if;
  return null;
end;
$$;

create trigger tv_views_count after insert or update or delete on public.tv_views
  for each row execute function public.tv_views_count_trigger();
create trigger tv_reactions_count after insert or update or delete on public.tv_reactions
  for each row execute function public.tv_reactions_count_trigger();

-- ---- Viewers ----

-- An existing viewer (true), with the signed-in member noted (a signed-out request never clears it).
create or replace function public.tv_known_viewer(p_viewer uuid, p_member uuid)
returns boolean
language plpgsql security definer set search_path = '' as $$
begin
  if p_viewer is null then
    raise exception 'tv_viewer_required';
  end if;
  if not exists (select 1 from public.tv_viewers where id = p_viewer) then
    return false;
  end if;
  if p_member is not null then
    update public.tv_viewers set member_id = p_member
     where id = p_viewer and member_id is distinct from p_member;
  end if;
  return true;
end;
$$;

-- ---- Views ----

-- A view, unless this viewer, or this address, already has one for this episode in the last
-- 6 hours. Returns {"counted": bool, "views": <episode total>}, or {"error": "unknown_viewer"}.
create or replace function public.tv_record_view(p_viewer uuid, p_member uuid, p_ip_hash text, p_slug text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_counted boolean := false;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' then
    raise exception 'tv_bad_episode';
  end if;
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'tv_bad_ip_hash';
  end if;
  if not public.tv_known_viewer(p_viewer, p_member) then
    return jsonb_build_object('error', 'unknown_viewer');
  end if;
  -- Two requests for the same address or viewer and episode at once: the second waits, then sees
  -- the first. The address lock is always taken first, so two requests never wait on each other.
  perform pg_advisory_xact_lock(hashtextextended('tv_view_ip:' || p_ip_hash || ':' || p_slug, 0));
  perform pg_advisory_xact_lock(hashtextextended('tv_view:' || p_viewer::text || ':' || p_slug, 0));
  if not exists (
    select 1 from public.tv_views
     where viewer_id = p_viewer and episode_slug = p_slug
       and created_at > now() - interval '6 hours'
  ) and not exists (
    select 1 from public.tv_views
     where ip_hash = p_ip_hash and episode_slug = p_slug
       and created_at > now() - interval '6 hours'
  ) then
    insert into public.tv_views(episode_slug, viewer_id, ip_hash) values (p_slug, p_viewer, p_ip_hash);
    v_counted := true;
  end if;
  return jsonb_build_object(
    'counted', v_counted,
    'views', coalesce((select views from public.tv_episode_counts where episode_slug = p_slug), 0)
  );
end;
$$;

-- ---- Reactions ----

-- Set (1 or -1) or clear (0) this viewer's reaction to an episode. At most 3 likes and 3 dislikes
-- per address per episode are counted; more are kept for the viewer but never counted.
-- Returns {"reaction": -1|0|1, "counted": bool, "likes": <episode like total>}, or
-- {"error": "unknown_viewer"}.
create or replace function public.tv_set_reaction(p_viewer uuid, p_member uuid, p_ip_hash text, p_slug text, p_reaction smallint)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_old public.tv_reactions%rowtype;
  v_counted boolean := false;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' then
    raise exception 'tv_bad_episode';
  end if;
  if p_reaction is null or p_reaction not in (-1, 0, 1) then
    raise exception 'tv_bad_reaction';
  end if;
  if p_ip_hash is null or p_ip_hash !~ '^[0-9a-f]{64}$' then
    raise exception 'tv_bad_ip_hash';
  end if;
  if not public.tv_known_viewer(p_viewer, p_member) then
    return jsonb_build_object('error', 'unknown_viewer');
  end if;
  -- One reaction change per address and episode at a time (the 3-per-address count stays exact).
  perform pg_advisory_xact_lock(hashtextextended('tv_react_ip:' || p_ip_hash || ':' || p_slug, 0));
  select * into v_old from public.tv_reactions
   where viewer_id = p_viewer and episode_slug = p_slug
   for update;
  if p_reaction = 0 then
    delete from public.tv_reactions where viewer_id = p_viewer and episode_slug = p_slug;
  elsif found and v_old.reaction = p_reaction then
    -- The same reaction again: nothing changes (it keeps whether it counted).
    v_counted := v_old.counted;
  else
    v_counted := (
      select count(*) from public.tv_reactions
       where ip_hash = p_ip_hash and episode_slug = p_slug and reaction = p_reaction
         and counted and viewer_id <> p_viewer
    ) < 3;
    insert into public.tv_reactions(viewer_id, episode_slug, reaction, ip_hash, counted)
    values (p_viewer, p_slug, p_reaction, p_ip_hash, v_counted)
    on conflict (viewer_id, episode_slug) do update
      set reaction = excluded.reaction, ip_hash = excluded.ip_hash,
          counted = excluded.counted, updated_at = now();
  end if;
  return jsonb_build_object(
    'reaction', p_reaction,
    'counted', v_counted,
    'likes', coalesce((select likes from public.tv_episode_counts where episode_slug = p_slug), 0)
  );
end;
$$;

-- ---- Totals ----

-- Views and likes per episode, and this viewer's own reactions. The only place a viewer row is
-- created: p_viewer is the cookie's id; when it is missing or unknown and p_new_viewer is given,
-- that new viewer is created (the route then sets the cookie). Dislike totals are not returned.
-- {"viewer": uuid|null, "views": {slug: n}, "likes": {slug: n}, "mine": {slug: 1|-1}}.
create or replace function public.tv_stats(p_viewer uuid, p_new_viewer uuid, p_member uuid)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_viewer uuid := null;
begin
  if p_viewer is not null and public.tv_known_viewer(p_viewer, p_member) then
    v_viewer := p_viewer;
  elsif p_new_viewer is not null then
    insert into public.tv_viewers(id, member_id) values (p_new_viewer, p_member)
    on conflict (id) do nothing;
    v_viewer := p_new_viewer;
  end if;
  return jsonb_build_object(
    'viewer', v_viewer,
    'views', coalesce((select jsonb_object_agg(episode_slug, views) from public.tv_episode_counts where views > 0), '{}'::jsonb),
    'likes', coalesce((select jsonb_object_agg(episode_slug, likes) from public.tv_episode_counts where likes > 0), '{}'::jsonb),
    'mine', coalesce((select jsonb_object_agg(episode_slug, reaction) from public.tv_reactions
      where v_viewer is not null and viewer_id = v_viewer), '{}'::jsonb)
  );
end;
$$;

revoke all on function public.tv_bump_counts(text, int, int, int) from public, anon, authenticated, service_role;
revoke all on function public.tv_views_count_trigger() from public, anon, authenticated, service_role;
revoke all on function public.tv_reactions_count_trigger() from public, anon, authenticated, service_role;
revoke all on function public.tv_known_viewer(uuid, uuid) from public, anon, authenticated, service_role;
revoke all on function public.tv_record_view(uuid, uuid, text, text) from public, anon, authenticated;
revoke all on function public.tv_set_reaction(uuid, uuid, text, text, smallint) from public, anon, authenticated;
revoke all on function public.tv_stats(uuid, uuid, uuid) from public, anon, authenticated;
grant execute on function public.tv_record_view(uuid, uuid, text, text) to service_role;
grant execute on function public.tv_set_reaction(uuid, uuid, text, text, smallint) to service_role;
grant execute on function public.tv_stats(uuid, uuid, uuid) to service_role;
