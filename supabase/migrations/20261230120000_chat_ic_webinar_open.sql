-- Thursday webinar moves to 'ic-webinar', open to four groups:
-- IC Short Sellers ('ic'), ShortScout Mastermind, Longboard members, and Longboard Boardroom
-- members (Boardroom members are Longboard members with a public.profiles row).
--
-- Changes ONLY 'ic-webinar' (the other three IC rooms 'ic-chat', 'ic-announcements',
-- 'short-selling-news' keep public.chat_account_has_ic unchanged; bots keep explicit
-- allowed_rooms only; admins stay unchanged):
--   * public.chat_account_has_room
--   * public.chat_account_room_recipient_eligible
--   * public.chat_account_rooms
--   * RLS policy "members read chat messages" on public.longboard_chat_messages (Longboard realtime)
--   * public.chat_webinar_series & public.chat_webinar_dates room_slug check constraints (allow 'ic-webinar')
--
-- Rollback: supabase/rollbacks/20261230120000_chat_ic_webinar_open.down.sql.

do $$
declare
 actual text;
begin
 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_has_room';
 if actual is distinct from '3a2c63d18f6c34ffb941b7667601fc4d' then
  raise exception '20261230120000_chat_ic_webinar_open: chat_account_has_room is not the expected definition (got %, expected 3a2c63d18f6c34ffb941b7667601fc4d)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_room_recipient_eligible';
 if actual is distinct from '327bad4ff8947adc840f9279f4d871dd' then
  raise exception '20261230120000_chat_ic_webinar_open: chat_account_room_recipient_eligible is not the expected definition (got %, expected 327bad4ff8947adc840f9279f4d871dd)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_rooms';
 if actual is distinct from '8c27c1cb3b09442321a267419b79b9dc' then
  raise exception '20261230120000_chat_ic_webinar_open: chat_account_rooms is not the expected definition (got %, expected 8c27c1cb3b09442321a267419b79b9dc)', actual;
 end if;

 select md5(qual) into actual
 from pg_policies
 where schemaname='public' and tablename='longboard_chat_messages' and policyname='members read chat messages';
 if actual is distinct from '4ef553ac42971dabed1ee912e7ac4ada' then
  raise exception '20261230120000_chat_ic_webinar_open: policy "members read chat messages" is not the expected definition (got %, expected 4ef553ac42971dabed1ee912e7ac4ada)', actual;
 end if;

 select md5(pg_get_constraintdef(c.oid)) into actual
 from pg_constraint c
 where c.conrelid='public.chat_webinar_series'::regclass and c.conname='chat_webinar_series_room_slug_check';
 if actual is distinct from 'da0b0081b1a5c8b284130b6bd802eb6e' then
  raise exception '20261230120000_chat_ic_webinar_open: chat_webinar_series_room_slug_check is not the expected definition (got %, expected da0b0081b1a5c8b284130b6bd802eb6e)', actual;
 end if;

 select md5(pg_get_constraintdef(c.oid)) into actual
 from pg_constraint c
 where c.conrelid='public.chat_webinar_dates'::regclass and c.conname='chat_webinar_dates_room_slug_check';
 if actual is distinct from 'da0b0081b1a5c8b284130b6bd802eb6e' then
  raise exception '20261230120000_chat_ic_webinar_open: chat_webinar_dates_room_slug_check is not the expected definition (got %, expected da0b0081b1a5c8b284130b6bd802eb6e)', actual;
 end if;
end $$;

CREATE OR REPLACE FUNCTION public.chat_account_has_room(p_account uuid, p_room text)
 RETURNS boolean
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 return (
with tier as (select public.chat_shortscout_identity(p_account)->>'membership_level' value) select case
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') or p_room is null then false
 -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
 when p_room='admins' then not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) and exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin')
 -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
 when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account and p_room=any(b.allowed_rooms))
 when exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') then true
 when p_room in ('main','lb-announcements','lb-recordings') then exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
 when p_room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then exists(select 1 from public.profiles where id=p_account)
  or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
  or public.chat_account_has_ss_mastermind(p_account)
  -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers. Read only when the rules above said no.
  or (p_room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
 when p_room in ('rockwell','rockwell-announcements','options-alerts') then public.chat_account_has_rockwell(p_account)
 -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind (public.chat_account_has_ic).
 when p_room in ('ic-chat','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account)
 -- IC Short Sellers Webinar: everyone who has IC Short Sellers PLUS every Longboard member (including Boardroom).
 when p_room='ic-webinar' then public.chat_account_has_ic(p_account) or exists(select 1 from public.profiles where id=p_account)
 -- #549: Public Webinar: every signed-in non-bot with a membership or active entitlement.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account)
 -- #580: a verified mastermind membership (read once above), or SS Mastermind given by hand.
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind') or public.chat_account_has_ss_mastermind(p_account)
 else false end
 );
end
$function$;

CREATE OR REPLACE FUNCTION public.chat_account_room_recipient_eligible(p_account uuid, p_room text)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select case
 when p_room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') or p_room is null then false
 -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
 when p_room='admins' then not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) and exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin')
 -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
 when exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account) then exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account and p_room=any(b.allowed_rooms))
 when exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') then true
 when p_room in ('main','lb-announcements','lb-recordings') then exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
 when p_room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then exists(select 1 from public.profiles where id=p_account)
  or coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','') in ('monthly','annual','lifetime','mastermind')
  or public.chat_account_has_ss_mastermind(p_account,true)
  -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers.
  or (p_room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
 when p_room in ('rockwell','rockwell-announcements','options-alerts') then public.chat_account_has_rockwell(p_account,true)
 -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind. Recipient form of the rule.
 when p_room in ('ic-chat','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account,true)
 -- IC Short Sellers Webinar: recipient form of IC + SS Mastermind + every Longboard member (including Boardroom).
 when p_room='ic-webinar' then public.chat_account_has_ic(p_account,true) or exists(select 1 from public.profiles where id=p_account)
 -- #549: Public Webinar: recipient form of the rule.
 when p_room='public-webinar' then public.chat_account_has_public_webinar(p_account,true)
 -- #580: a verified mastermind membership, or SS Mastermind given by hand.
 when p_room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then coalesce(public.chat_shortscout_recipient_identity(p_account)->>'membership_level','')='mastermind' or public.chat_account_has_ss_mastermind(p_account,true)
 else false end;
$function$;

CREATE OR REPLACE FUNCTION public.chat_account_rooms(p_account uuid, p_rooms text[])
 RETURNS text[]
 LANGUAGE plpgsql
 STABLE
 SET search_path TO ''
 SET plan_cache_mode TO 'force_generic_plan'
AS $function$
begin
 -- The rooms of p_rooms that chat_account_has_room(p_account, room) allows, in order. The same rule
 -- as chat_account_has_room; each fact is read once, and only if a room needs it.
 return (
 with tier as materialized (select public.chat_shortscout_identity(p_account)->>'membership_level' value),
 bot as materialized (select b.allowed_rooms from public.chat_bot_accounts b where b.account_id=p_account),
 admin as materialized (select exists(select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id where a.id=p_account and p.role='admin') yes),
 cohort as materialized (select exists(
  select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
  where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2')) yes),
 profile as materialized (select exists(select 1 from public.profiles where id=p_account) yes),
 -- #580: the SS Mastermind rule (public.chat_account_has_ss_mastermind), read once.
 ss_mastermind as materialized (select public.chat_account_has_ss_mastermind(p_account) yes),
 -- #541: the Rockwell rule (public.chat_account_has_rockwell), read once and only if a Rockwell or Options room is asked for.
 rockwell as materialized (select public.chat_account_has_rockwell(p_account) yes),
 -- #550: the IC Short Sellers rule (public.chat_account_has_ic), read once.
 ic as materialized (select public.chat_account_has_ic(p_account) yes),
 -- #549: the Public Webinar rule (public.chat_account_has_public_webinar), read once.
 public_webinar as materialized (select public.chat_account_has_public_webinar(p_account) yes)
 select coalesce(array(select u.room from unnest(p_rooms) with ordinality u(room,ord) where case
  when u.room not in ('main','social','shortscout','lb-announcements','lb-recordings','ss-announcements','ss-recordings','gainers','whats-new','developers','lb-review','club','runner-watch','admins','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts') or u.room is null then false
  -- #332: only admins, and never a bot, whatever its list says. Checked before every other rule.
  when u.room='admins' then not exists(select 1 from bot) and (select yes from admin)
  -- #330: a bot account has only its listed rooms. Checked before the admin rule, so nothing overrides it.
  when exists(select 1 from bot) then exists(select 1 from bot where u.room=any(bot.allowed_rooms))
  when (select yes from admin) then true
  when u.room in ('main','lb-announcements','lb-recordings') then (select yes from cohort)
  when u.room in ('social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','club-recordings') then (select yes from profile)
   or exists(select 1 from tier where value in ('monthly','annual','lifetime','mastermind'))
   or (select yes from ss_mastermind)
   -- #384: Booker Stock Club members; #597: IC Short Sellers ('ic') also get Gainers. Read only when the rules above said no.
   or (u.room='gainers' and (public.member_account_has_entitlement(p_account,'gainers') or public.member_account_has_entitlement(p_account,'ic')))
   -- #386: the club-room entitlement, or the Gainers rule (also the 'gainers' entitlement).
   -- #537: Webinars and the club's recordings room have exactly the club's rule.
   or (u.room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
  -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
  when u.room in ('rockwell','rockwell-announcements','options-alerts') then (select yes from rockwell)
  -- #550: the three IC Short Sellers rooms kept to IC + SS Mastermind.
  when u.room in ('ic-chat','ic-announcements','short-selling-news') then (select yes from ic)
  -- IC Short Sellers Webinar: IC + SS Mastermind + every Longboard member (including Boardroom).
  when u.room='ic-webinar' then (select yes from ic) or (select yes from profile)
  -- #549: Public Webinar.
  when u.room='public-webinar' then (select yes from public_webinar)
  when u.room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind') or (select yes from ss_mastermind)
  else false end
  order by u.ord),'{}'::text[])
 );
end
$function$;

-- RLS read policy on longboard_chat_messages: add 'ic-webinar' to Longboard members' direct read list.
drop policy "members read chat messages" on public.longboard_chat_messages;
create policy "members read chat messages" on public.longboard_chat_messages for select to authenticated using (
 exists (
  select 1 from public.profiles p
  where p.id = (select auth.uid())
   and (
    (p.role = 'admin' and room_slug = any(array['main','social','shortscout','lb-announcements','ss-announcements','gainers','lb-recordings','ss-recordings','whats-new','developers','admins','lb-review','club','runner-watch','ai-insights','webinars','club-recordings','rockwell','rockwell-announcements','public-webinar','ic-chat','ic-webinar','ic-announcements','short-selling-news','options-alerts']))
    or room_slug = any(array['social','gainers','whats-new','developers','lb-review','club','runner-watch','webinars','public-webinar','ic-webinar'])
    or (room_slug = 'main' and exists (
     select 1 from public.user_tags t
     where t.user_id = p.id and t.tag = any(array['boardroom-cohort-1','boardroom-cohort-2'])
    ))
   )
 )
);

-- Allow 'ic-webinar' in the webinar schedule tables (matches STAGE_ROOMS in lib/chatStageLive.ts).
alter table public.chat_webinar_series
  drop constraint chat_webinar_series_room_slug_check,
  add constraint chat_webinar_series_room_slug_check check (
    room_slug in (
      'main',
      'shortscout',
      'social',
      'developers',
      'lb-review',
      'runner-watch',
      'admins',
      'ai-insights',
      'club',
      'public-webinar',
      'rockwell',
      'ic-chat',
      'ic-webinar'
    )
  );

alter table public.chat_webinar_dates
  drop constraint chat_webinar_dates_room_slug_check,
  add constraint chat_webinar_dates_room_slug_check check (
    room_slug in (
      'main',
      'shortscout',
      'social',
      'developers',
      'lb-review',
      'runner-watch',
      'admins',
      'ai-insights',
      'club',
      'public-webinar',
      'rockwell',
      'ic-chat',
      'ic-webinar'
    )
  );
