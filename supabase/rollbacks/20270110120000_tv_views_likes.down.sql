-- Rollback for 20270110120000_tv_views_likes.sql: drops Rob Booker TV's view and like / dislike
-- tables, totals and functions. Note: this forgets every recorded view and reaction; export the
-- four tables first if they must be kept.
drop function if exists public.tv_stats(uuid, uuid, uuid);
drop function if exists public.tv_set_reaction(uuid, uuid, text, text, smallint);
drop function if exists public.tv_record_view(uuid, uuid, text, text);
drop function if exists public.tv_known_viewer(uuid, uuid);
-- The first version's functions (before the address checks), in case that one was applied.
drop function if exists public.tv_stats(uuid);
drop function if exists public.tv_set_reaction(uuid, uuid, text, smallint);
drop function if exists public.tv_record_view(uuid, uuid, text);
drop function if exists public.tv_touch_viewer(uuid, uuid);
drop table if exists public.tv_reactions;
drop table if exists public.tv_views;
drop table if exists public.tv_viewers;
drop table if exists public.tv_episode_counts;
drop function if exists public.tv_reactions_count_trigger();
drop function if exists public.tv_views_count_trigger();
drop function if exists public.tv_bump_counts(text, int, int, int);
