-- Rob Booker TV (tv.robbooker.com): views and like / dislike per episode.
--
--  * tv_viewers: one row per anonymous device (its id is the random UUID the server keeps in an
--    httpOnly cookie), plus the chat account id when the request was signed in, so taste can be
--    tied to a person later. member_id has NO foreign key on purpose (it stays out of the
--    account-merge machinery); it is a plain uuid that may point at a merged-away account.
--  * tv_views: a view is recorded once playback has passed 5 seconds, at most one per viewer per
--    episode per 6 hours (tv_record_view() checks under a per-viewer-per-episode lock).
--  * tv_reactions: like (1) or dislike (-1) per viewer per episode; clearing deletes the row.
--    Dislikes are stored for recommendations later and are never shown publicly.
--  * All three tables: RLS on with no policies; only service_role (the app's server routes under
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
 created_at timestamptz not null default now()
);
create index tv_views_viewer_episode_idx on public.tv_views(viewer_id, episode_slug, created_at desc);
create index tv_views_episode_idx on public.tv_views(episode_slug);

create table public.tv_reactions(
 viewer_id uuid not null references public.tv_viewers(id) on delete cascade,
 episode_slug text not null check (episode_slug ~ '^[a-z0-9][a-z0-9-]{0,79}$'),
 reaction smallint not null check (reaction in (-1, 1)),
 updated_at timestamptz not null default now(),
 primary key (viewer_id, episode_slug)
);
create index tv_reactions_episode_idx on public.tv_reactions(episode_slug, reaction);

alter table public.tv_viewers enable row level security;
alter table public.tv_views enable row level security;
alter table public.tv_reactions enable row level security;
revoke all on public.tv_viewers from public, anon, authenticated, service_role;
revoke all on public.tv_views from public, anon, authenticated, service_role;
revoke all on public.tv_reactions from public, anon, authenticated, service_role;
grant select, insert, update, delete on public.tv_viewers to service_role;
grant select, insert, update, delete on public.tv_views to service_role;
grant select, insert, update, delete on public.tv_reactions to service_role;

-- The viewer row for a cookie id, created on first use. A signed-in request records (or updates)
-- the chat account behind the device; a signed-out one never clears it.
create or replace function public.tv_touch_viewer(p_viewer uuid, p_member uuid)
returns void
language plpgsql security definer set search_path = '' as $$
begin
  if p_viewer is null then
    raise exception 'tv_viewer_required';
  end if;
  insert into public.tv_viewers(id, member_id) values (p_viewer, p_member)
  on conflict (id) do update
    set member_id = coalesce(excluded.member_id, public.tv_viewers.member_id)
    where excluded.member_id is not null
      and public.tv_viewers.member_id is distinct from excluded.member_id;
end;
$$;

-- A view, unless this viewer already has one for this episode in the last 6 hours.
-- Returns {"counted": bool, "views": <episode total>}.
create or replace function public.tv_record_view(p_viewer uuid, p_member uuid, p_slug text)
returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  v_counted boolean := false;
begin
  if p_slug is null or p_slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' then
    raise exception 'tv_bad_episode';
  end if;
  perform public.tv_touch_viewer(p_viewer, p_member);
  -- Two requests for the same viewer and episode at once: the second waits, then sees the first.
  perform pg_advisory_xact_lock(hashtextextended('tv_view:' || p_viewer::text || ':' || p_slug, 0));
  if not exists (
    select 1 from public.tv_views
     where viewer_id = p_viewer and episode_slug = p_slug
       and created_at > now() - interval '6 hours'
  ) then
    insert into public.tv_views(episode_slug, viewer_id) values (p_slug, p_viewer);
    v_counted := true;
  end if;
  return jsonb_build_object(
    'counted', v_counted,
    'views', (select count(*) from public.tv_views where episode_slug = p_slug)
  );
end;
$$;

-- Set (1 or -1) or clear (0) this viewer's reaction to an episode.
-- Returns {"reaction": -1|0|1, "likes": <episode like total>}.
create or replace function public.tv_set_reaction(p_viewer uuid, p_member uuid, p_slug text, p_reaction smallint)
returns jsonb
language plpgsql security definer set search_path = '' as $$
begin
  if p_slug is null or p_slug !~ '^[a-z0-9][a-z0-9-]{0,79}$' then
    raise exception 'tv_bad_episode';
  end if;
  if p_reaction is null or p_reaction not in (-1, 0, 1) then
    raise exception 'tv_bad_reaction';
  end if;
  perform public.tv_touch_viewer(p_viewer, p_member);
  if p_reaction = 0 then
    delete from public.tv_reactions where viewer_id = p_viewer and episode_slug = p_slug;
  else
    insert into public.tv_reactions(viewer_id, episode_slug, reaction) values (p_viewer, p_slug, p_reaction)
    on conflict (viewer_id, episode_slug) do update
      set reaction = excluded.reaction, updated_at = now();
  end if;
  return jsonb_build_object(
    'reaction', p_reaction,
    'likes', (select count(*) from public.tv_reactions where episode_slug = p_slug and reaction = 1)
  );
end;
$$;

-- Views and likes per episode, and this viewer's own reactions (none when p_viewer is null).
-- Dislike totals are not returned. {"views": {slug: n}, "likes": {slug: n}, "mine": {slug: 1|-1}}.
create or replace function public.tv_stats(p_viewer uuid)
returns jsonb
language sql stable security definer set search_path = '' as $$
  select jsonb_build_object(
    'views', coalesce((select jsonb_object_agg(episode_slug, n) from (
      select episode_slug, count(*) as n from public.tv_views group by episode_slug) v), '{}'::jsonb),
    'likes', coalesce((select jsonb_object_agg(episode_slug, n) from (
      select episode_slug, count(*) as n from public.tv_reactions where reaction = 1 group by episode_slug) l), '{}'::jsonb),
    'mine', coalesce((select jsonb_object_agg(episode_slug, reaction) from public.tv_reactions
      where p_viewer is not null and viewer_id = p_viewer), '{}'::jsonb)
  );
$$;

revoke all on function public.tv_touch_viewer(uuid, uuid) from public, anon, authenticated;
revoke all on function public.tv_record_view(uuid, uuid, text) from public, anon, authenticated;
revoke all on function public.tv_set_reaction(uuid, uuid, text, smallint) from public, anon, authenticated;
revoke all on function public.tv_stats(uuid) from public, anon, authenticated;
grant execute on function public.tv_touch_viewer(uuid, uuid) to service_role;
grant execute on function public.tv_record_view(uuid, uuid, text) to service_role;
grant execute on function public.tv_set_reaction(uuid, uuid, text, smallint) to service_role;
grant execute on function public.tv_stats(uuid) to service_role;
