-- #580: Hand-given SS Mastermind access ('ss-mastermind' entitlement).
--
-- Introduces a single predicate public.chat_account_has_ss_mastermind(p_account, p_recipient)
-- that is true for a non-bot account with either a verified ShortScout mastermind membership
-- OR an active 'ss-mastermind' entitlement (same account-to-person matching member_account_entitlements
-- uses), and updates the 5 database functions that check for SS Mastermind access to call it:
--   * public.chat_account_has_rockwell
--   * public.chat_account_has_ic
--   * public.chat_account_has_room
--   * public.chat_account_room_recipient_eligible
--   * public.chat_account_rooms
--
-- ShortScout copy, sync, sign-in, and link tables are NOT touched.
-- Rollback: supabase/rollbacks/20261210120000_chat_ss_mastermind_by_hand.down.sql.

do $$
declare
 actual text;
begin
 if to_regprocedure('public.chat_account_has_ss_mastermind(uuid,boolean)') is not null then
  raise exception '20261210120000_chat_ss_mastermind_by_hand: chat_account_has_ss_mastermind already exists';
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_has_rockwell';
 if actual is distinct from 'b63f588797d2942bca0e14bcc6f31cb7' then
  raise exception '20261210120000_chat_ss_mastermind_by_hand: chat_account_has_rockwell is not the expected definition (got %, expected b63f588797d2942bca0e14bcc6f31cb7)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_has_ic';
 if actual is distinct from '0d3e89a6a037c918478447d3bb7eee2b' then
  raise exception '20261210120000_chat_ss_mastermind_by_hand: chat_account_has_ic is not the expected definition (got %, expected 0d3e89a6a037c918478447d3bb7eee2b)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_has_room';
 if actual is distinct from 'ef05a161f0b30d13007ff11832db70a6' then
  raise exception '20261210120000_chat_ss_mastermind_by_hand: chat_account_has_room is not the expected definition (got %, expected ef05a161f0b30d13007ff11832db70a6)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_room_recipient_eligible';
 if actual is distinct from '225bc495f014aec0f7364e68f1b0730f' then
  raise exception '20261210120000_chat_ss_mastermind_by_hand: chat_account_room_recipient_eligible is not the expected definition (got %, expected 225bc495f014aec0f7364e68f1b0730f)', actual;
 end if;

 select md5(pg_get_functiondef(p.oid)) into actual
 from pg_proc p join pg_namespace n on n.oid=p.pronamespace
 where n.nspname='public' and p.proname='chat_account_rooms';
 if actual is distinct from '36ee85517bfb7154cd89f2d2edd8be5d' then
  raise exception '20261210120000_chat_ss_mastermind_by_hand: chat_account_rooms is not the expected definition (got %, expected 36ee85517bfb7154cd89f2d2edd8be5d)', actual;
 end if;
end $$;

create function public.chat_account_has_ss_mastermind(p_account uuid, p_recipient boolean default false)
 returns boolean
 language sql
 stable
 set search_path to ''
as $function$
 select not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account)
  and (
   coalesce(
    case when p_recipient then public.chat_shortscout_recipient_identity(p_account)
         else public.chat_shortscout_identity(p_account) end->>'membership_level',
    ''
   ) = 'mastermind'
   or public.member_account_has_entitlement(p_account,'ss-mastermind')
  );
$function$;
revoke all on function public.chat_account_has_ss_mastermind(uuid,boolean) from public,anon,authenticated;
grant execute on function public.chat_account_has_ss_mastermind(uuid,boolean) to service_role;

CREATE OR REPLACE FUNCTION public.chat_account_has_rockwell(p_account uuid, p_recipient boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select (
   -- The LB chat: the 'main' room's rule, copied as it stands in chat_account_has_room.
   exists(
    select 1 from public.chat_accounts a join public.profiles p on p.id=a.longboard_user_id join public.user_tags t on t.user_id=p.id
    where a.id=p_account and t.tag in ('boardroom-cohort-1','boardroom-cohort-2'))
   -- ROCKWELL RULE: "either" chat. For "both", change the OR on the next line to AND
   -- (and || to && on the marked line of rockwellRoomAccess in lib/chatAccess.ts).
   OR
   -- The SS chat: the 'shortscout' room's rule.
   coalesce(case when p_recipient then public.chat_shortscout_recipient_identity(p_account) else public.chat_shortscout_identity(p_account) end->>'membership_level','')='mastermind'
   -- #580: or SS Mastermind given by hand. The verified check stays first, so members with a real
   -- membership never pay for the second lookup.
   or public.chat_account_has_ss_mastermind(p_account,p_recipient)
  )
  -- Or the 'rockwell' entitlement, granted by hand.
  or public.member_account_has_entitlement(p_account,'rockwell');
$function$;

CREATE OR REPLACE FUNCTION public.chat_account_has_ic(p_account uuid, p_recipient boolean DEFAULT false)
 RETURNS boolean
 LANGUAGE sql
 STABLE
 SET search_path TO ''
AS $function$
 select not exists(select 1 from public.chat_bot_accounts b where b.account_id=p_account)
  and (
   'ic' = any(public.member_account_entitlements(p_account))
   or coalesce(
    case when p_recipient then public.chat_shortscout_recipient_identity(p_account)
         else public.chat_shortscout_identity(p_account) end->>'membership_level',
    ''
   ) = 'mastermind'
   -- #580: or SS Mastermind given by hand (the verified check stays first).
   or public.chat_account_has_ss_mastermind(p_account,p_recipient)
  );
$function$;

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
  -- #384: Booker Stock Club members. Read only when the rules above said no.
  or (p_room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
 when p_room in ('rockwell','rockwell-announcements','options-alerts') then public.chat_account_has_rockwell(p_account)
 -- #550: the four IC Short Sellers rooms. One rule for all four, kept in public.chat_account_has_ic.
 when p_room in ('ic-chat','ic-webinar','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account)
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
  -- #384: Booker Stock Club members.
  or (p_room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
  -- #386: Booker Stock Club room: the club-room entitlement, or the Gainers rule (also the 'gainers'
  -- entitlement), so every current Gainers member keeps it.
  -- #537: Webinars and the club's recordings room have exactly the club's rule.
  or (p_room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
 -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
 when p_room in ('rockwell','rockwell-announcements','options-alerts') then public.chat_account_has_rockwell(p_account,true)
 -- #550: the four IC Short Sellers rooms. Recipient form of the rule.
 when p_room in ('ic-chat','ic-webinar','ic-announcements','short-selling-news') then public.chat_account_has_ic(p_account,true)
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
   -- #384: Booker Stock Club members. Read only when the rules above said no.
   or (u.room='gainers' and public.member_account_has_entitlement(p_account,'gainers'))
   -- #386: the club-room entitlement, or the Gainers rule (also the 'gainers' entitlement).
   -- #537: Webinars and the club's recordings room have exactly the club's rule.
   or (u.room in ('club','webinars','club-recordings') and (public.member_account_has_entitlement(p_account,'club-room') or public.member_account_has_entitlement(p_account,'gainers')))
  -- #541: the two Rockwell rooms; #567: The Options Guy Alerts reuses the exact Rockwell rule.
  when u.room in ('rockwell','rockwell-announcements','options-alerts') then (select yes from rockwell)
  -- #550: the four IC Short Sellers rooms. One rule for all four.
  when u.room in ('ic-chat','ic-webinar','ic-announcements','short-selling-news') then (select yes from ic)
  -- #549: Public Webinar.
  when u.room='public-webinar' then (select yes from public_webinar)
  when u.room in ('shortscout','ss-announcements','ss-recordings','ai-insights') then exists(select 1 from tier where value='mastermind') or (select yes from ss_mastermind)
  else false end
  order by u.ord),'{}'::text[])
 );
end
$function$;
