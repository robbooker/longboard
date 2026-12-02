-- #584 Calendar of Events built-in page: puts the webinar calendar in the chat sidebar's Pages section.
--
--  * chat_pages.kind now also allows 'webinar-calendar' (at most one such page).
--  * Ensures exactly one built-in 'webinar-calendar' page exists:
--      - If one already exists, does nothing (idempotent).
--      - Otherwise, if an approved shared links page named 'Calendar of Events' (case-insensitive)
--        exists with zero rows in chat_page_links, converts that row in place (kind='webinar-calendar',
--        built_in=true, slug='calendar-of-events', keeping its position).
--      - Otherwise (no such page, or the existing 'Calendar of Events' links page already has links),
--        inserts a new built-in page named 'Calendar of Events' (slug='calendar-of-events', or a
--        unique fallback slug if 'calendar-of-events' is already taken by another row) at position 50
--        (after Booker Tube at 40).
--
-- Rollback: supabase/rollbacks/20261212120000_chat_page_webinar_calendar.down.sql

-- Widen the kind check constraint safely regardless of its generated name.
do $$
declare v_name text;
begin
 for v_name in
  select c.conname
    from pg_constraint c
   where c.conrelid = 'public.chat_pages'::regclass
     and c.contype = 'c'
     and pg_get_constraintdef(c.oid) like '%my-links%'
     and pg_get_constraintdef(c.oid) not like '%embed_url%'
 loop
  execute format('alter table public.chat_pages drop constraint %I', v_name);
 end loop;
end $$;

alter table public.chat_pages
  add constraint chat_pages_kind_check
  check (kind in ('embed','links','my-links','video-picks','webinar-calendar'));

create unique index if not exists chat_pages_one_webinar_calendar
  on public.chat_pages(kind) where kind = 'webinar-calendar';

do $$
declare
 v_existing_id uuid;
 v_slug text := 'calendar-of-events';
begin
 if exists (select 1 from public.chat_pages where kind = 'webinar-calendar') then
  return;
 end if;

 select p.id
   into v_existing_id
   from public.chat_pages p
  where lower(btrim(p.name)) = 'calendar of events'
    and p.kind = 'links'
    and p.status = 'approved'
    and not exists (select 1 from public.chat_page_links l where l.page_id = p.id)
  order by p.position asc, p.created_at asc
  limit 1;

 if v_existing_id is not null then
  if exists (select 1 from public.chat_pages where slug = v_slug and id <> v_existing_id) then
   v_slug := 'calendar-of-events-webinars';
  end if;
  update public.chat_pages
     set kind = 'webinar-calendar',
         built_in = true,
         slug = v_slug
   where id = v_existing_id;
 else
  if exists (select 1 from public.chat_pages where slug = v_slug) then
   v_slug := 'calendar-of-events-webinars';
  end if;
  insert into public.chat_pages(slug, name, kind, embed_url, position, built_in, status)
  values (v_slug, 'Calendar of Events', 'webinar-calendar', null, 50, true, 'approved');
 end if;
end $$;
